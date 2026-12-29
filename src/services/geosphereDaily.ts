/**
 * Service for the daily station values of GeoSphere Austria (`klima-v2-1d` on the data hub): the national station
 * list, and the highs, lows and precipitation of up to four stations for a range, one JSON request each.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeout, the fixed messages, the
 * caches and their keys. `src/utils/geosphereDaily.ts` builds the request parameters, parses and chooses.
 *
 * **The source limits its requests** (5 a second and 240 an hour, shared with the current readings), so the HTTP seam
 * never sends one of them twice (`repeatOnReset: false`). It refuses a whole request for one unknown station number, so
 * only numbers of the present list are asked for.
 *
 * **A slow answer is for the next call.** A request may take 30 s, but the section waits 12 s. A request that is on its
 * way when the wait ends goes on and fills the cache.
 *
 * **Cache.** The parsed list for 12 hours, or 10 minutes when entries are missing from it. The parsed days for an hour when
 * the range ends in the last 183 days, because GeoSphere's check can take up to 6 months, else for a day; 32 answers at most.
 * What was asked is in the key, because the parser tests the answer against it. Reads and writes follow
 * `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * No coordinate is sent: station numbers and dates only. No message or log argument carries a URL, a station or a date.
 */

import { CacheConfig } from '../config/cache.js';
import { Cache } from '../utils/cache.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  GEOSPHERE_DAILY_LIST_MAX_RESPONSE_BYTES,
  GEOSPHERE_DAILY_LIST_UNUSABLE_MESSAGE,
  GEOSPHERE_DAILY_MAX_RESPONSE_BYTES,
  GEOSPHERE_DAILY_MAX_STATIONS_ASKED,
  GEOSPHERE_DAILY_UNUSABLE_MESSAGE,
  GEOSPHERE_DAILY_WHOLE_LIST_STATIONS,
  geosphereDailyParams,
  geosphereDaysParser,
  isGeosphereStationId,
  parseGeosphereDailyStations,
  type GeosphereDailyList,
  type GeosphereDay
} from '../utils/geosphereDaily.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import { dayOfInstant, isoDayNumber } from '../utils/stationHistoryTable.js';

/** Base URL of the data hub API. */
const GEOSPHERE_BASE_URL = 'https://dataset.api.hub.geosphere.at';

/** The two paths on that host. */
const GEOSPHERE_DAILY_PATH = '/v1/station/historical/klima-v2-1d';
const GEOSPHERE_DAILY_LIST_PATH = `${GEOSPHERE_DAILY_PATH}/metadata`;

/** Per-request cap, applied as the smaller of this and the client timeout. As for the current readings of this source. */
export const GEOSPHERE_DAILY_REQUEST_TIMEOUT_MS = 30_000;
/** Most answers with values kept. */
export const GEOSPHERE_DAILY_MAX_ANSWERS = 32;
/** GeoSphere's check of a value can take up to 6 months. */
export const GEOSPHERE_DAILY_CHECK_DAYS = 183;

export interface GeosphereDailyServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class GeosphereDailyService {
  private stations: GarnishJsonReader<GeosphereDailyList>;
  private values: GarnishJsonReader<Map<string, GeosphereDay[]>>;

  constructor(config: GeosphereDailyServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, GEOSPHERE_DAILY_REQUEST_TIMEOUT_MS),
      baseUrl = GEOSPHERE_BASE_URL
    } = config;
    const common = {
      service: 'GeoSphere',
      contact: 'the Austrian station history service',
      baseUrl,
      timeoutMs: timeout,
      // The source limits its requests, so none is sent twice.
      repeatOnReset: false
    } as const;
    this.stations = createMeasuredReader({
      ...common,
      label: 'Austrian daily station list',
      maxBytes: GEOSPHERE_DAILY_LIST_MAX_RESPONSE_BYTES,
      unusableMessage: GEOSPHERE_DAILY_LIST_UNUSABLE_MESSAGE,
      parse: parseGeosphereDailyStations
    });
    this.values = createMeasuredReader<Map<string, GeosphereDay[]>>({
      ...common,
      label: 'Austrian daily station values',
      maxBytes: GEOSPHERE_DAILY_MAX_RESPONSE_BYTES,
      cacheEntries: GEOSPHERE_DAILY_MAX_ANSWERS,
      unusableMessage: GEOSPHERE_DAILY_UNUSABLE_MESSAGE,
      // Every read brings the parser of its own request.
      parse: () => {
        throw new Error(GEOSPHERE_DAILY_UNUSABLE_MESSAGE);
      }
    });
  }

  /** The stations of the country, past ones included. */
  async getStations(): Promise<GeosphereDailyList> {
    const ttlFor = (list: GeosphereDailyList): number =>
      list.readable < GEOSPHERE_DAILY_WHOLE_LIST_STATIONS
        ? CacheConfig.ttl.measuredReadings
        : CacheConfig.ttl.measuredStations;
    return this.stations.pull('getStations', 'geosphere-daily-stations', ttlFor, () =>
      this.stations.read('getStations', GEOSPHERE_DAILY_LIST_PATH, {})
    );
  }

  /** The days of up to four listed stations by number, `YYYY-MM-DD` to `YYYY-MM-DD`, both inclusive. */
  async getDays(stationIds: readonly string[], startDate: string, endDate: string): Promise<Map<string, GeosphereDay[]>> {
    const endDay = isoDayNumber(endDate);
    const usable =
      stationIds.length > 0 && stationIds.length <= GEOSPHERE_DAILY_MAX_STATIONS_ASKED && stationIds.every(isGeosphereStationId);
    // They go into a URL and a key (G5).
    if (!usable || isoDayNumber(startDate) === undefined || endDay === undefined) {
      throw new Error('Austrian daily station request is not usable');
    }
    const request = { stationIds: [...stationIds].sort(), startDate, endDate };
    const key = Cache.generateKey('geosphere-daily', JSON.stringify([request.stationIds, startDate, endDate]));
    const ttl =
      endDay >= dayOfInstant(Date.now()) - GEOSPHERE_DAILY_CHECK_DAYS
        ? CacheConfig.ttl.stationHistoryRecent
        : CacheConfig.ttl.stationHistoryClosed;
    return this.values.pull('getDays', key, ttl, () =>
      this.values.read('getDays', GEOSPHERE_DAILY_PATH, geosphereDailyParams(request), geosphereDaysParser(request))
    );
  }
}
