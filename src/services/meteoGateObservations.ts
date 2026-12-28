/**
 * Service for the station values of KNMI (Netherlands) and MET Norway through EUMETNET's MeteoGate hub: the station
 * list of the country, the terrain heights of the nearest stations, and the values of one station. One class, built
 * once for each country.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails
 * the tool call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry: the hub's policy says that
 * heavy traffic can end in a disconnection.
 *
 * **Three-layer split.** This module names the sources: the base URLs, the timeout, the caches and their keys.
 * `src/utils/meteoGateObservations.ts` has the facts of the two countries and the fixed messages, and parses.
 *
 * **The station first, then its values.** The list and the heights start beside the main request; the values wait
 * for the elevation of the main answer. With none, and when the section has stopped waiting, nothing more is asked
 * for. When the first station gives no reading, or one that does not fit the main answer, the second one is tried, and no third. The hub answers 404 when a
 * station has nothing in the time asked for: a failure like any other, which the breaker does not count.
 *
 * **Cache.** The parsed list and the terrain heights for 12 hours, the values of a station for 10 minutes. The heights
 * are held with the numbers of their stations and joined by them for each call. No age, distance or choice is
 * stored. Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * **What is sent.** The user's coordinate goes to neither host. The hub gets a station number, which shows it roughly
 * which area was asked about; Open-Meteo gets the places of up to ten stations. No message or log argument carries a
 * URL, a coordinate or a station.
 */

import { CacheConfig } from '../config/cache.js';
import type { MeasuredReadingsSource, StationInfo, StationReading } from '../types/measuredStation.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { nearestStations } from '../utils/measuredNearby.js';
import { createMeasuredReader, firstStationReading } from '../utils/measuredStationReader.js';
import {
  HUB_HEIGHTS_MAX_RESPONSE_BYTES,
  HUB_LIST_MAX_RESPONSE_BYTES,
  HUB_MAX_STATIONS_TRIED,
  HUB_STATION_MAX_RESPONSE_BYTES,
  hubHeightsParser,
  hubHeightsUnusable,
  hubListParser,
  hubListUnusable,
  hubParameterNames,
  hubReading,
  hubShortlist,
  hubSince,
  hubStationParser,
  hubValuesUnusable,
  inHeightOrder,
  isHubStationId,
  withHubHeights,
  type HubCountry,
  type HubHeight,
  type HubValues
} from '../utils/meteoGateObservations.js';

/** The collection of surface observations. */
const HUB_BASE_URL = 'https://api.meteogate.eu/eu-eumetnet-surface-observations/collections/observations';
const LOCATIONS_PATH = '/locations';
/** The terrain model behind the elevation of the main answer. */
const ELEVATION_BASE_URL = 'https://api.open-meteo.com/v1';
const ELEVATION_PATH = '/elevation';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const HUB_REQUEST_TIMEOUT_MS = 5_000;

const MINUTE_MS = 60_000;
/** A station is listed when it gave a temperature in this time. */
const LIST_WINDOW_MS = 180 * MINUTE_MS;

export interface MeteoGateObservationsServiceConfig {
  timeout?: number;
  /** Base URL overrides, so tests can point at a fixture host. */
  baseUrl?: string;
  elevationBaseUrl?: string;
}

export class MeteoGateObservationsService implements MeasuredReadingsSource {
  private stations: GarnishJsonReader<StationInfo[]>;
  private heights: GarnishJsonReader<HubHeight[]>;
  private values: GarnishJsonReader<HubValues | null>;

  constructor(
    private readonly country: HubCountry,
    config: MeteoGateObservationsServiceConfig = {}
  ) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, HUB_REQUEST_TIMEOUT_MS),
      baseUrl = HUB_BASE_URL,
      elevationBaseUrl = ELEVATION_BASE_URL
    } = config;
    const { adjective, service } = country;
    const common = { service, contact: `the ${adjective} station readings service`, timeoutMs: timeout } as const;
    this.stations = createMeasuredReader({
      ...common,
      baseUrl,
      label: `${adjective} station list`,
      maxBytes: HUB_LIST_MAX_RESPONSE_BYTES,
      unusableMessage: hubListUnusable(country),
      parse: hubListParser(country)
    });
    this.heights = createMeasuredReader<HubHeight[]>({
      ...common,
      baseUrl: elevationBaseUrl,
      label: `${adjective} station heights`,
      maxBytes: HUB_HEIGHTS_MAX_RESPONSE_BYTES,
      unusableMessage: hubHeightsUnusable(country),
      // Every read brings the parser of its own stations.
      parse: () => {
        throw new Error(hubHeightsUnusable(country));
      }
    });
    this.values = createMeasuredReader<HubValues | null>({
      ...common,
      baseUrl,
      label: `${adjective} station readings`,
      maxBytes: HUB_STATION_MAX_RESPONSE_BYTES,
      unusableMessage: hubValuesUnusable(country),
      // Every read brings the parser of its own station.
      parse: () => {
        throw new Error(hubValuesUnusable(country));
      }
    });
  }

  /** The stations of the country that gave a temperature in the last three hours. */
  async getStations(): Promise<StationInfo[]> {
    const { bbox, keyPrefix, temperature } = this.country;
    return this.stations.pull('getStations', `${keyPrefix}-stations`, CacheConfig.ttl.measuredStations, () =>
      this.stations.read('getStations', LOCATIONS_PATH, {
        bbox,
        'parameter-name': temperature,
        datetime: hubSince(Date.now(), LIST_WINDOW_MS)
      })
    );
  }

  /** The terrain heights at some listed stations, each with the number of its station. */
  async getHeights(stations: readonly StationInfo[]): Promise<HubHeight[]> {
    // One order for the key, the request and the parser. The places are in the key: a moved station is another entry.
    const ordered = inHeightOrder(stations);
    const key = JSON.stringify(ordered.map(({ stationId, latitude, longitude }) => [stationId, latitude, longitude]));
    return this.heights.pull('getHeights', `${this.country.keyPrefix}-heights-${key}`, CacheConfig.ttl.measuredStations, () =>
      this.heights.read(
        'getHeights',
        ELEVATION_PATH,
        {
          latitude: ordered.map(({ latitude }) => latitude).join(','),
          longitude: ordered.map(({ longitude }) => longitude).join(',')
        },
        hubHeightsParser(this.country, ordered)
      )
    );
  }

  /** The newest values of one listed station, or `null` when it gave no temperature. */
  async getValues(station: StationInfo): Promise<HubValues | null> {
    const { country } = this;
    const { stationId, latitude, longitude } = station;
    // It goes into a URL and a key (G5).
    if (!isHubStationId(country, stationId)) throw new Error(`${country.adjective} station number is not usable`);
    // The parser tests the listed place, so a number that the list has moved is another entry.
    const key = `${country.keyPrefix}-${stationId}-${latitude}-${longitude}`;
    return this.values.pull('getValues', key, CacheConfig.ttl.measuredReadings, () =>
      this.values.read(
        'getValues',
        `${LOCATIONS_PATH}/${stationId}`,
        {
          'parameter-name': hubParameterNames(country),
          datetime: hubSince(Date.now(), country.maxAgeMs + 10 * MINUTE_MS)
        },
        hubStationParser(country, station)
      )
    );
  }

  /** The reading of the nearest suitable station, or of the second one, or `[]`. */
  async getReadingsNear(
    latitude: number,
    longitude: number,
    isOver?: () => boolean,
    elevation?: Promise<unknown>,
    fits?: (temperatureC: number) => boolean
  ): Promise<StationReading[]> {
    const near = hubShortlist(await this.getStations(), latitude, longitude);
    if (near.length === 0 || isOver?.()) return [];
    const stations = withHubHeights(near, await this.getHeights(near));
    // It may never settle, for example when the caller gave up. Then nothing more is asked.
    const chosen = nearestStations(stations, latitude, longitude, await elevation, HUB_MAX_STATIONS_TRIED);
    return firstStationReading(
      chosen,
      isOver,
      async (station) => hubReading(this.country, station, await this.getValues(station), Date.now()),
      fits
    );
  }
}
