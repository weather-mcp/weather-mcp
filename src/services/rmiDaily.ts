/**
 * Service for the daily station values of the Royal Meteorological Institute of Belgium (RMI, layer `aws:aws_1day`
 * of its open data platform): the station list, and the highs, lows and precipitation of the whole country for a range.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeouts, the fixed messages, the
 * caches and their keys. `src/utils/rmiDaily.ts` builds the query and parses.
 *
 * **Cache.** The list for 12 hours, or 10 minutes when stations are missing from it. The values for an hour when
 * the range ends in the last 60 days, because RMI still validates them, else for a day; 32 answers at most, because a year
 * is 5,500 rows. The parser drops the days that are not over at receipt, before the write. Reads and writes follow
 * `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * No coordinate and no station is sent: two dates only. No message or log argument carries a URL, a station or a date.
 */

import { CacheConfig } from '../config/cache.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import {
  RMI_DAILY_DUE_UTC_HOUR,
  RMI_DAILY_LIST_MAX_RESPONSE_BYTES,
  RMI_DAILY_LIST_UNUSABLE_MESSAGE,
  RMI_DAILY_MAX_RESPONSE_BYTES,
  RMI_DAILY_UNUSABLE_MESSAGE,
  RMI_DAILY_WHOLE_LIST_STATIONS,
  parseRmiDailyStations,
  parseRmiDailyValues,
  rmiDailyParams,
  rmiDailyRequest,
  type RmiDailyStation,
  type RmiDay
} from '../utils/rmiDaily.js';
import { RMI_STATIONS_PARAMS } from '../utils/rmiObservations.js';
import { dayOfInstant, isoDayNumber } from '../utils/stationHistoryTable.js';

/** Base URL of the feature service. */
const RMI_BASE_URL = 'https://opendata.meteo.be/service/aws';
const RMI_PATH = '/ows';

/** Caps of the two requests. Stated failures; applied as the smaller of this and the client timeout. */
export const RMI_DAILY_LIST_TIMEOUT_MS = 6_000;
/** A whole year took 2.4 s. */
export const RMI_DAILY_VALUES_TIMEOUT_MS = 10_000;
/** Most answers with values kept. */
export const RMI_DAILY_MAX_ANSWERS = 32;
/** A range that ended at most this many days ago can still change. */
export const RMI_DAILY_RECENT_DAYS = 60;

export interface RmiDailyServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class RmiDailyService {
  private stations: GarnishJsonReader<RmiDailyStation[]>;
  private values: GarnishJsonReader<Map<string, RmiDay[]>>;

  constructor(config: RmiDailyServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, baseUrl = RMI_BASE_URL } = config;
    const common = { service: 'RMI', contact: 'the Belgian station history service', baseUrl } as const;
    this.stations = createMeasuredReader({
      ...common,
      label: 'Belgian daily station list',
      timeoutMs: Math.min(timeout, RMI_DAILY_LIST_TIMEOUT_MS),
      maxBytes: RMI_DAILY_LIST_MAX_RESPONSE_BYTES,
      unusableMessage: RMI_DAILY_LIST_UNUSABLE_MESSAGE,
      // The clock at receipt, here and below: never that of a later read of the cache.
      parse: (body) => parseRmiDailyStations(body, Date.now())
    });
    this.values = createMeasuredReader({
      ...common,
      label: 'Belgian daily station values',
      timeoutMs: Math.min(timeout, RMI_DAILY_VALUES_TIMEOUT_MS),
      maxBytes: RMI_DAILY_MAX_RESPONSE_BYTES,
      cacheEntries: RMI_DAILY_MAX_ANSWERS,
      unusableMessage: RMI_DAILY_UNUSABLE_MESSAGE,
      parse: (body) => parseRmiDailyValues(body, Date.now())
    });
  }

  /** The open stations of the country with a height. */
  async getStations(): Promise<RmiDailyStation[]> {
    const ttlFor = (stations: RmiDailyStation[]): number =>
      stations.length < RMI_DAILY_WHOLE_LIST_STATIONS ? CacheConfig.ttl.measuredReadings : CacheConfig.ttl.measuredStations;
    return this.stations.pull('getStations', 'rmi-daily-stations', ttlFor, () =>
      this.stations.read('getStations', RMI_PATH, { ...RMI_STATIONS_PARAMS })
    );
  }

  /** The finished days of every station of the country by number, `YYYY-MM-DD` to `YYYY-MM-DD` and some days on each side. */
  async getDays(startDate: string, endDate: string): Promise<Map<string, RmiDay[]>> {
    const request = rmiDailyRequest(startDate, endDate);
    // The dates go into a query and a key (G5).
    if (request === undefined) throw new Error('Belgian daily station request is not usable');
    const isRecent = (isoDayNumber(endDate) ?? 0) >= dayOfInstant(Date.now()) - RMI_DAILY_RECENT_DAYS;
    // An answer from before the hour at which yesterday is due lacks yesterday, so it ends at that hour.
    const ttl = (): number => {
      if (!isRecent) return CacheConfig.ttl.stationHistoryClosed;
      const now = Date.now();
      const untilDueMs = dayOfInstant(now) * 86_400_000 + RMI_DAILY_DUE_UTC_HOUR * 3_600_000 - now;
      return untilDueMs > 0 ? Math.min(CacheConfig.ttl.stationHistoryRecent, untilDueMs) : CacheConfig.ttl.stationHistoryRecent;
    };
    return this.values.pull('getDays', `rmi-daily-${request.firstDate}-${request.lastDate}`, ttl, () =>
      this.values.read('getDays', RMI_PATH, rmiDailyParams(request))
    );
  }
}
