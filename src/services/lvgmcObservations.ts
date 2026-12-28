/**
 * Service for the hourly station values of the Latvian Environment, Geology and Meteorology Centre (LVĢMC) through
 * the API of the national open data portal: the newest readings of the whole country and the station list.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails
 * the tool call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the fixed messages, the
 * caches and their keys. `src/utils/lvgmcObservations.ts` has the two queries, parses and joins.
 *
 * **While the portal reloads a table its API answers 404**, for a minute or so in the hour. That is a failure
 * like any other: no section and one log line. The breaker does not count it.
 *
 * **Cache.** The parsed rows of the country for 10 minutes, the parsed list for 12 hours. The join is made for
 * each call and never stored. Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never
 * cached.
 *
 * No coordinate and no station is sent: both requests are for the whole country. No message or log argument
 * carries a URL, a coordinate or a station.
 */

import { CacheConfig } from '../config/cache.js';
import type { MeasuredReadingsSource, StationInfo, StationReading } from '../types/measuredStation.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  LVGMC_LIST_UNUSABLE_MESSAGE,
  LVGMC_MAX_RESPONSE_BYTES,
  LVGMC_READINGS_PARAMS,
  LVGMC_READINGS_UNUSABLE_MESSAGE,
  LVGMC_STATIONS_PARAMS,
  joinLvgmcReadings,
  parseLvgmcReadings,
  parseLvgmcStations,
  type LvgmcRow
} from '../utils/lvgmcObservations.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';

/** Base URL of the portal's API. */
const LVGMC_BASE_URL = 'https://data.gov.lv/dati/api/3/action';
const LVGMC_PATH = '/datastore_search';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const LVGMC_REQUEST_TIMEOUT_MS = 5_000;

export interface LvgmcObservationsServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class LvgmcObservationsService implements MeasuredReadingsSource {
  private rows: GarnishJsonReader<LvgmcRow[]>;
  private stations: GarnishJsonReader<StationInfo[]>;

  constructor(config: LvgmcObservationsServiceConfig = {}) {
    const { timeout = Math.min(CacheConfig.apiTimeoutMs, LVGMC_REQUEST_TIMEOUT_MS), baseUrl = LVGMC_BASE_URL } = config;
    const common = {
      service: 'LVGMC',
      contact: 'the Latvian station readings service',
      baseUrl,
      timeoutMs: timeout,
      maxBytes: LVGMC_MAX_RESPONSE_BYTES
    } as const;
    this.rows = createMeasuredReader({
      ...common,
      label: 'Latvian station readings',
      unusableMessage: LVGMC_READINGS_UNUSABLE_MESSAGE,
      parse: parseLvgmcReadings
    });
    this.stations = createMeasuredReader({
      ...common,
      label: 'Latvian station list',
      unusableMessage: LVGMC_LIST_UNUSABLE_MESSAGE,
      // The clock at receipt: the dates are tested once, never at a later read of the cache.
      parse: (body) => parseLvgmcStations(body, Date.now())
    });
  }

  /** The newest row of every station of the country, with its number only. */
  async getRows(): Promise<LvgmcRow[]> {
    return this.rows.pull('getRows', 'lvgmc-readings', CacheConfig.ttl.measuredReadings, () =>
      this.rows.read('getRows', LVGMC_PATH, { ...LVGMC_READINGS_PARAMS })
    );
  }

  /** The open stations of the country. */
  async getStations(): Promise<StationInfo[]> {
    return this.stations.pull('getStations', 'lvgmc-stations', CacheConfig.ttl.measuredStations, () =>
      this.stations.read('getStations', LVGMC_PATH, { ...LVGMC_STATIONS_PARAMS })
    );
  }

  /** One reading for each station of the country. Both reads start together; the first failure ends it. */
  async getReadingsNear(): Promise<StationReading[]> {
    // `Promise.all` handles every rejection, so a slower one is never unhandled.
    const [rows, stations] = await Promise.all([this.getRows(), this.getStations()]);
    return joinLvgmcReadings(rows, stations);
  }
}
