/**
 * Service for the daily station values of Environment and Climate Change Canada (MSC GeoMet, keyless): the national list of
 * climate stations, and the days of one station, one JSON request each.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeouts, the fixed messages, the
 * caches and their keys. `src/utils/ecccDaily.ts` builds the queries, parses and chooses.
 *
 * **Terms** (usage policy, read 2026-12-30): under 86,400 requests a day, only data that is used, an identifying
 * User-Agent, no `no-cache` header, and the source named. So only the fields that are read are asked for. The robots file
 * bars crawlers from `/collections/x/items` and points to that policy, which allows applications.
 *
 * **Cache.** The list for 12 hours, or 10 minutes when an entry of it could not be read. The days for an hour when the
 * range ends in the last 60 days, else for a day. 32 stations' days at most. A failure is never cached.
 *
 * **What is sent:** dates and a station number, never a coordinate. No message or log argument carries a URL, a station
 * or a date.
 */

import { CacheConfig } from '../config/cache.js';
import {
  ECCC_DAILY_LIST_MAX_RESPONSE_BYTES,
  ECCC_DAILY_LIST_UNUSABLE_MESSAGE,
  ECCC_DAILY_MAX_RESPONSE_BYTES,
  ECCC_DAILY_UNUSABLE_MESSAGE,
  ecccDailyParams,
  ecccDaysParser,
  ecccStationParams,
  isEcccClimateId,
  isEcccDailyRange,
  parseEcccDailyStations,
  type EcccDailyRequest,
  type EcccDailyStation,
  type EcccDailyStationList,
  type EcccDay
} from '../utils/ecccDaily.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import { dayOfInstant, isoDayNumber } from '../utils/stationHistoryTable.js';

/** Base URL of the MSC GeoMet OGC API. */
const ECCC_DAILY_BASE_URL = 'https://api.weather.gc.ca';

/** Cap of each request, applied as the smaller of this and the client timeout. 1.4 s was the slowest seen for one station. */
export const ECCC_DAILY_TIMEOUT_MS = 10_000;
/** Most answers of days kept. */
export const ECCC_DAILY_MAX_ANSWERS = 32;
/** A range that ends this many days ago or later can still change. */
export const ECCC_DAILY_RECENT_DAYS = 60;

export interface EcccDailyServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class EcccDailyService {
  private stations: GarnishJsonReader<EcccDailyStationList>;
  private values: GarnishJsonReader<EcccDay[]>;

  constructor(config: EcccDailyServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, baseUrl = ECCC_DAILY_BASE_URL } = config;
    const common = {
      service: 'EcccDaily',
      contact: 'the Canadian station history service',
      baseUrl,
      timeoutMs: Math.min(timeout, ECCC_DAILY_TIMEOUT_MS),
      // A part of an answer (206) is no answer.
      wholeOnly: true
    } as const;
    this.stations = createMeasuredReader<EcccDailyStationList>({
      ...common,
      label: 'Canadian daily station list',
      maxBytes: ECCC_DAILY_LIST_MAX_RESPONSE_BYTES,
      cacheEntries: 1,
      unusableMessage: ECCC_DAILY_LIST_UNUSABLE_MESSAGE,
      parse: parseEcccDailyStations
    });
    this.values = createMeasuredReader<EcccDay[]>({
      ...common,
      label: 'Canadian daily station values',
      maxBytes: ECCC_DAILY_MAX_RESPONSE_BYTES,
      cacheEntries: ECCC_DAILY_MAX_ANSWERS,
      unusableMessage: ECCC_DAILY_UNUSABLE_MESSAGE,
      // Every read brings the parser of its own request.
      parse: () => {
        throw new Error(ECCC_DAILY_UNUSABLE_MESSAGE);
      }
    });
  }

  /** The climate stations of the whole country, closed ones included. */
  async getStations(): Promise<EcccDailyStation[]> {
    const ttlFor = ({ isWhole }: EcccDailyStationList): number => (isWhole ? CacheConfig.ttl.measuredStations : CacheConfig.ttl.measuredReadings);
    const list = await this.stations.pull('getStations', 'eccc-daily-stations', ttlFor, () =>
      this.stations.read('getStations', '/collections/climate-stations/items', ecccStationParams())
    );
    return list.stations;
  }

  /** The days of one station, `YYYY-MM-DD` to `YYYY-MM-DD`, both inclusive. */
  async getDays(request: EcccDailyRequest): Promise<EcccDay[]> {
    const { stationId, startDate, endDate } = request;
    // They go into a URL and a key (G5).
    if (!isEcccClimateId(stationId) || !isEcccDailyRange(startDate, endDate)) throw new Error('Canadian daily station request is not usable');
    const isRecent = (isoDayNumber(endDate) ?? 0) >= dayOfInstant(Date.now()) - ECCC_DAILY_RECENT_DAYS;
    const ttl = isRecent ? CacheConfig.ttl.stationHistoryRecent : CacheConfig.ttl.stationHistoryClosed;
    return this.values.pull('getDays', `eccc-daily-${stationId}-${startDate}-${endDate}`, ttl, () =>
      this.values.read('getDays', '/collections/climate-daily/items', ecccDailyParams(request), ecccDaysParser(request, Date.now))
    );
  }
}
