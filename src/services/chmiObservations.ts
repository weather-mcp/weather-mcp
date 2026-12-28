/**
 * Service for the 10-minute station values of the Czech Hydrometeorological Institute (CHMI) on its open data
 * server: the station list, the list of what each station measures, and one file for each station and UTC day.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails
 * the tool call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the timeout, the fixed messages, the caches
 * and their keys. `src/utils/chmiObservations.ts` parses and names the day of the files.
 *
 * **Few files.** The values come in one file for each station, so the station is chosen first, and that needs
 * the elevation of the main answer: the two lists start together beside the main request, the file waits for the
 * elevation. With none, and when the section has stopped waiting, no file is asked for. When the first station
 * gives no reading, or one that does not fit the main answer, the second one is tried, and no third. So a call sends four requests at most.
 *
 * **Cache.** Each parsed list for 12 hours, a parsed file for 10 minutes. The day is in the key of a file, so
 * the file of yesterday never answers for today, and not in the keys of the lists. No age, distance or choice is
 * stored. Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * No coordinate is sent. The station number in a file name shows CHMI roughly which area was asked about. No
 * message or log argument carries a URL, a coordinate or a station.
 */

import { CacheConfig } from '../config/cache.js';
import type { MeasuredReadingsSource, StationInfo, StationReading } from '../types/measuredStation.js';
import {
  CHMI_LIST_MAX_RESPONSE_BYTES,
  CHMI_LIST_UNUSABLE_MESSAGE,
  CHMI_MAX_STATIONS_TRIED,
  CHMI_QUANTITIES_MAX_RESPONSE_BYTES,
  CHMI_QUANTITIES_UNUSABLE_MESSAGE,
  CHMI_STATION_MAX_RESPONSE_BYTES,
  CHMI_STATION_UNUSABLE_MESSAGE,
  chmiFileDay,
  chmiReading,
  chmiStationParser,
  isChmiStationId,
  parseChmiQuantities,
  parseChmiStations,
  type ChmiValues
} from '../utils/chmiObservations.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { nearestStations } from '../utils/measuredNearby.js';
import { createMeasuredReader, firstStationReading } from '../utils/measuredStationReader.js';

/** The folder of the current values on the open data server. */
const CHMI_BASE_URL = 'https://opendata.chmi.cz/meteorology/climate/now';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const CHMI_REQUEST_TIMEOUT_MS = 5_000;

export interface ChmiObservationsServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class ChmiObservationsService implements MeasuredReadingsSource {
  private stations: GarnishJsonReader<StationInfo[]>;
  private quantities: GarnishJsonReader<string[]>;
  private values: GarnishJsonReader<ChmiValues>;

  constructor(config: ChmiObservationsServiceConfig = {}) {
    const { timeout = Math.min(CacheConfig.apiTimeoutMs, CHMI_REQUEST_TIMEOUT_MS), baseUrl = CHMI_BASE_URL } = config;
    const common = {
      service: 'CHMI',
      contact: 'the Czech station readings service',
      baseUrl,
      timeoutMs: timeout
    } as const;
    this.stations = createMeasuredReader({
      ...common,
      label: 'Czech station list',
      maxBytes: CHMI_LIST_MAX_RESPONSE_BYTES,
      unusableMessage: CHMI_LIST_UNUSABLE_MESSAGE,
      parse: parseChmiStations
    });
    this.quantities = createMeasuredReader({
      ...common,
      label: 'Czech station quantities',
      maxBytes: CHMI_QUANTITIES_MAX_RESPONSE_BYTES,
      unusableMessage: CHMI_QUANTITIES_UNUSABLE_MESSAGE,
      parse: parseChmiQuantities
    });
    this.values = createMeasuredReader<ChmiValues>({
      ...common,
      label: 'Czech station readings',
      maxBytes: CHMI_STATION_MAX_RESPONSE_BYTES,
      unusableMessage: CHMI_STATION_UNUSABLE_MESSAGE,
      // Every read brings the parser of its own station.
      parse: () => {
        throw new Error(CHMI_STATION_UNUSABLE_MESSAGE);
      }
    });
  }

  /** The stations of the list, with and without a temperature. */
  async getStations(): Promise<StationInfo[]> {
    return this.stations.pull('getStations', 'chmi-stations', CacheConfig.ttl.measuredStations, () =>
      this.stations.read('getStations', `/metadata/meta1-${chmiFileDay(Date.now())}.json`, {})
    );
  }

  /** The numbers of the stations with a 10-minute temperature. */
  async getQuantities(): Promise<string[]> {
    return this.quantities.pull('getQuantities', 'chmi-quantities', CacheConfig.ttl.measuredStations, () =>
      this.quantities.read('getQuantities', `/metadata/meta2-${chmiFileDay(Date.now())}.json`, {})
    );
  }

  /** The values of one station at its newest temperature. */
  async getValues(stationId: string): Promise<ChmiValues> {
    // It goes into a URL and a key (G5).
    if (!isChmiStationId(stationId)) throw new Error('Czech station number is not usable');
    const day = chmiFileDay(Date.now());
    return this.values.pull('getValues', `chmi-${stationId}-${day}`, CacheConfig.ttl.measuredReadings, () =>
      this.values.read('getValues', `/data/10m-${stationId}-${day}.json`, {}, chmiStationParser(stationId))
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
    // `Promise.all` handles every rejection, so a slower one is never unhandled.
    const [stations, numbers] = await Promise.all([this.getStations(), this.getQuantities()]);
    const withTemperature = new Set(numbers);
    const usable = stations.filter((station) => withTemperature.has(station.stationId));
    // It may never settle, for example when the caller gave up. Then nothing more is asked.
    const chosen = nearestStations(usable, latitude, longitude, await elevation, CHMI_MAX_STATIONS_TRIED);
    return firstStationReading(
      chosen,
      isOver,
      async (station) => chmiReading(station, await this.getValues(station.stationId), Date.now()),
      fits
    );
  }
}
