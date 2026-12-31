/**
 * Service for the station values of the Slovenian Environment Agency (ARSO): the national file as the station list,
 * and the file of one station for its reading.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails
 * the tool call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the timeout, the fixed messages, the caches
 * and their keys. `src/utils/arsoObservations.ts` parses.
 *
 * **Why the national file is only the list.** ARSO rewrites it in place, and for some minutes it holds a part of the
 * stations. As a reading it would then hide the nearest station; as a list a small part is refused and one that lacks
 * a station of the committed list (`src/data/arsoStations.ts`) is held for minutes, not hours. The stations that it lacks
 * come from the committed list, which stands in for a list that failed too. A part and a closed station look the same in
 * a list. So a filled-in station whose file gives no reading is set aside for an hour, and the next call has both of its
 * tries for other stations. A committed number that has moved gives no reading either, because the parser of a station's
 * file tests the place, and a list that has the number again is used for it at once. So the
 * station is chosen first, and that needs the elevation of the main answer: the list starts beside the main
 * request, the files wait for the elevation. With none, and when the section has stopped waiting, no file is asked
 * for. When the first station gives no reading, or one that does not fit the main answer, the second one is tried, and no third.
 *
 * **Cache.** The parsed list for 12 hours, or 10 minutes when stations are missing from it; a parsed file for 10 minutes. No age, distance or choice is stored.
 * Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * No coordinate is sent. The station number in a file name shows ARSO roughly which area was asked about. No
 * message or log argument carries a URL, a coordinate or a station.
 */

import { CacheConfig } from '../config/cache.js';
import { ARSO_STATIONS } from '../data/arsoStations.js';
import type { MeasuredReadingsSource, StationInfo, StationReading } from '../types/measuredStation.js';
import {
  ARSO_LIST_MAX_RESPONSE_BYTES,
  ARSO_LIST_UNUSABLE_MESSAGE,
  ARSO_MAX_STATIONS_TRIED,
  ARSO_STATION_MAX_RESPONSE_BYTES,
  ARSO_STATION_UNUSABLE_MESSAGE,
  arsoReading,
  arsoStationParser,
  isArsoStationId,
  parseArsoStations,
  type ArsoValues
} from '../utils/arsoObservations.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { nearestStations } from '../utils/measuredNearby.js';
import { createMeasuredReader, firstStationReading } from '../utils/measuredStationReader.js';

/** The folder of the station values. */
const ARSO_BASE_URL = 'https://meteo.arso.gov.si/uploads/probase/www/observ/surface/text/sl';
const ARSO_LIST_PATH = '/observationAms_si_latest.xml';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const ARSO_REQUEST_TIMEOUT_MS = 5_000;

/** How long a station that ARSO's list lacks is not asked for again after its file gave no reading (project choice). */
export const ARSO_SET_ASIDE_MS = 60 * 60_000;

/** The committed stations that a list lacks. */
function lackingIn(listed: readonly StationInfo[]): StationInfo[] {
  const ids = new Set(listed.map(({ stationId }) => stationId));
  return ARSO_STATIONS.filter(({ stationId }) => !ids.has(stationId));
}

export interface ArsoObservationsServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class ArsoObservationsService implements MeasuredReadingsSource {
  private stations: GarnishJsonReader<StationInfo[]>;
  private values: GarnishJsonReader<ArsoValues>;
  /** Until when a filled-in station is not asked for. Its keys are numbers of the committed list, so it is bounded. */
  private setAsideUntil = new Map<string, number>();

  constructor(config: ArsoObservationsServiceConfig = {}) {
    const { timeout = Math.min(CacheConfig.apiTimeoutMs, ARSO_REQUEST_TIMEOUT_MS), baseUrl = ARSO_BASE_URL } = config;
    const common = {
      service: 'ARSO',
      contact: 'the Slovenian station readings service',
      baseUrl,
      timeoutMs: timeout,
      accept: 'application/xml'
    } as const;
    this.stations = createMeasuredReader({
      ...common,
      label: 'Slovenian station list',
      maxBytes: ARSO_LIST_MAX_RESPONSE_BYTES,
      unusableMessage: ARSO_LIST_UNUSABLE_MESSAGE,
      parse: parseArsoStations
    });
    this.values = createMeasuredReader<ArsoValues>({
      ...common,
      label: 'Slovenian station readings',
      maxBytes: ARSO_STATION_MAX_RESPONSE_BYTES,
      unusableMessage: ARSO_STATION_UNUSABLE_MESSAGE,
      // Every read brings the parser of its own station.
      parse: () => {
        throw new Error(ARSO_STATION_UNUSABLE_MESSAGE);
      }
    });
  }

  /** The stations of ARSO's own list. */
  async getStations(): Promise<StationInfo[]> {
    const ttlFor = (list: StationInfo[]): number =>
      lackingIn(list).length > 0 ? CacheConfig.ttl.measuredReadings : CacheConfig.ttl.measuredStations;
    return this.stations.pull('getStations', 'arso-stations', ttlFor, () =>
      this.stations.read('getStations', ARSO_LIST_PATH, {})
    );
  }

  /** The stations to choose from: ARSO's list, with the committed one for what it lacks. The reader has logged a failure. */
  private async getKnownStations(): Promise<{ stations: StationInfo[]; filledIn: ReadonlySet<StationInfo> }> {
    const listed = await this.getStations().catch((): StationInfo[] => []);
    const now = Date.now();
    const filledIn = lackingIn(listed).filter(({ stationId }) => now >= (this.setAsideUntil.get(stationId) ?? 0));
    return { stations: [...listed, ...filledIn], filledIn: new Set(filledIn) };
  }

  /** The newest values of one listed station. */
  async getValues(station: StationInfo): Promise<ArsoValues> {
    const { stationId, latitude, longitude } = station;
    // It goes into a URL and a key (G5).
    if (!isArsoStationId(stationId)) throw new Error('Slovenian station number is not usable');
    // The parser tests the listed place, so a number that the list has moved is another entry.
    return this.values.pull('getValues', `arso-${stationId}-${latitude}-${longitude}`, CacheConfig.ttl.measuredReadings, () =>
      // The number ends with the underscore of the file name.
      this.values.read('getValues', `/observationAms_${stationId}latest.xml`, {}, arsoStationParser(station))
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
    const { stations, filledIn } = await this.getKnownStations();
    // It may never settle, for example when the caller gave up. Then nothing more is asked.
    const chosen = nearestStations(stations, latitude, longitude, await elevation, ARSO_MAX_STATIONS_TRIED);
    return firstStationReading(
      chosen,
      isOver,
      async (station) => {
        let reading: StationReading | undefined;
        try {
          reading = arsoReading(station, await this.getValues(station), Date.now());
        } finally {
          if (reading === undefined && filledIn.has(station)) this.setAsideUntil.set(station.stationId, Date.now() + ARSO_SET_ASIDE_MS);
        }
        return reading;
      },
      fits
    );
  }
}
