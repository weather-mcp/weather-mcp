/**
 * Service for the current values of MeteoSwiss's automatic stations: one national CSV file, joined with the
 * station list and the inventory of `MeteoSwissService`, which `get_historical_weather` uses too.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails
 * the tool call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the fixed messages,
 * the cache and its key. `src/utils/meteoSwissCurrent.ts` parses the file and joins it.
 *
 * **The two lists are not read here.** They come from the one `MeteoSwissService` of the server, with its own
 * cache of 24 hours, its own time limit and its own log line.
 *
 * **Cache.** The parsed rows of the whole country under one key for 10 minutes. The join is made for each call
 * and never stored. Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * No coordinate is sent: every request is for a whole file. No message or log argument carries a URL, a
 * coordinate or a station.
 */

import { CacheConfig } from '../config/cache.js';
import type { MeasuredReadingsSource, StationReading } from '../types/measuredStation.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import {
  METEOSWISS_CURRENT_MAX_RESPONSE_BYTES,
  METEOSWISS_CURRENT_UNUSABLE_MESSAGE,
  joinMeteoSwissCurrent,
  parseMeteoSwissCurrent,
  type MeteoSwissCurrentRow
} from '../utils/meteoSwissCurrent.js';
import type { MeteoSwissService } from './meteoSwiss.js';

/** Base URL of the federal geodata host. */
const METEOSWISS_CURRENT_BASE_URL = 'https://data.geo.admin.ch';
const METEOSWISS_CURRENT_PATH = '/ch.meteoschweiz.messwerte-aktuell/VQHA80.csv';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const METEOSWISS_CURRENT_REQUEST_TIMEOUT_MS = 5_000;

export interface MeteoSwissCurrentServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class MeteoSwissCurrentService implements MeasuredReadingsSource {
  private rows: GarnishJsonReader<MeteoSwissCurrentRow[]>;

  constructor(
    private lists: Pick<MeteoSwissService, 'getStations' | 'getInventory'>,
    config: MeteoSwissCurrentServiceConfig = {}
  ) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, METEOSWISS_CURRENT_REQUEST_TIMEOUT_MS),
      baseUrl = METEOSWISS_CURRENT_BASE_URL
    } = config;
    this.rows = createMeasuredReader({
      service: 'MeteoSwiss',
      contact: 'the Swiss station readings service',
      baseUrl,
      timeoutMs: timeout,
      label: 'Swiss station readings',
      maxBytes: METEOSWISS_CURRENT_MAX_RESPONSE_BYTES,
      accept: 'text/csv, text/plain;q=0.9',
      responseType: 'arraybuffer',
      unusableMessage: METEOSWISS_CURRENT_UNUSABLE_MESSAGE,
      parse: parseMeteoSwissCurrent
    });
  }

  /** The newest row of every station of the country, with its code only. */
  async getRows(): Promise<MeteoSwissCurrentRow[]> {
    return this.rows.pull('getRows', 'meteoswiss-current', CacheConfig.ttl.measuredReadings, () =>
      this.rows.read('getRows', METEOSWISS_CURRENT_PATH, {})
    );
  }

  /** One reading for each station of the country. The three reads start together; the first failure ends it. */
  async getReadingsNear(): Promise<StationReading[]> {
    // `Promise.all` handles every rejection, so a slower one is never unhandled.
    const [rows, stations, inventory] = await Promise.all([
      this.getRows(),
      this.lists.getStations(),
      this.lists.getInventory()
    ]);
    return joinMeteoSwissCurrent(rows, stations, inventory);
  }
}
