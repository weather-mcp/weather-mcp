/**
 * Service for the station values of the Autonomous Province of Bolzano – South Tyrol (web service `meteo/v1` of its
 * open data portal): the newest value of every sensor, and the station list.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeout, the fixed messages, the
 * caches and their keys. `src/utils/southTyrolObservations.ts` parses and joins.
 *
 * **Cache.** The parsed rows of the province for 10 minutes, the parsed list for 12 hours, or 10 minutes when it may lack
 * some stations. An answer with a status other than 200, such as a part (206), is refused. The join is made for each call
 * and never stored. Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * No coordinate and no station is sent: both requests are for the whole province. No message or log argument carries
 * a URL, a coordinate or a station.
 */

import { CacheConfig } from '../config/cache.js';
import type { MeasuredReadingsSource, StationInfo, StationReading } from '../types/measuredStation.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import {
  SOUTH_TYROL_LIST_UNUSABLE_MESSAGE,
  SOUTH_TYROL_READINGS_MAX_RESPONSE_BYTES,
  SOUTH_TYROL_READINGS_UNUSABLE_MESSAGE,
  SOUTH_TYROL_STATIONS_MAX_RESPONSE_BYTES,
  SOUTH_TYROL_WHOLE_LIST_STATIONS,
  joinSouthTyrolReadings,
  parseSouthTyrolReadings,
  parseSouthTyrolStations,
  type SouthTyrolRow
} from '../utils/southTyrolObservations.js';

/** Base URL of the province's web service. */
const SOUTH_TYROL_BASE_URL = 'https://geoservices.buergernetz.bz.it/services/meteo/v1';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const SOUTH_TYROL_REQUEST_TIMEOUT_MS = 5_000;

export interface SouthTyrolObservationsServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class SouthTyrolObservationsService implements MeasuredReadingsSource {
  private rows: GarnishJsonReader<SouthTyrolRow[]>;
  private stations: GarnishJsonReader<StationInfo[]>;

  constructor(config: SouthTyrolObservationsServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, SOUTH_TYROL_REQUEST_TIMEOUT_MS),
      baseUrl = SOUTH_TYROL_BASE_URL
    } = config;
    const common = {
      service: 'SouthTyrol',
      contact: 'the South Tyrolean station readings service',
      baseUrl,
      timeoutMs: timeout,
      wholeOnly: true
    } as const;
    this.rows = createMeasuredReader({
      ...common,
      label: 'South Tyrolean station readings',
      maxBytes: SOUTH_TYROL_READINGS_MAX_RESPONSE_BYTES,
      unusableMessage: SOUTH_TYROL_READINGS_UNUSABLE_MESSAGE,
      parse: parseSouthTyrolReadings
    });
    this.stations = createMeasuredReader({
      ...common,
      label: 'South Tyrolean station list',
      maxBytes: SOUTH_TYROL_STATIONS_MAX_RESPONSE_BYTES,
      unusableMessage: SOUTH_TYROL_LIST_UNUSABLE_MESSAGE,
      parse: parseSouthTyrolStations
    });
  }

  /** The newest temperature and humidity of every station of the province, with its number only. */
  async getRows(): Promise<SouthTyrolRow[]> {
    return this.rows.pull('getRows', 'southtyrol-readings', CacheConfig.ttl.measuredReadings, () =>
      this.rows.read('getRows', '/sensors', {})
    );
  }

  /** The stations of the province. */
  async getStations(): Promise<StationInfo[]> {
    const ttlFor = (list: StationInfo[]): number =>
      list.length < SOUTH_TYROL_WHOLE_LIST_STATIONS ? CacheConfig.ttl.measuredReadings : CacheConfig.ttl.measuredStations;
    return this.stations.pull('getStations', 'southtyrol-stations', ttlFor, () =>
      this.stations.read('getStations', '/stations', {})
    );
  }

  /** One reading for each station of the province. Both reads start together; the first failure ends it. */
  async getReadingsNear(): Promise<StationReading[]> {
    // `Promise.all` handles every rejection, so a slower one is never unhandled.
    const [rows, stations] = await Promise.all([this.getRows(), this.getStations()]);
    return joinSouthTyrolReadings(rows, stations);
  }
}
