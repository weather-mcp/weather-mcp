/**
 * Service for the daily station values of the Estonian Environment Agency (Keskkonnaagentuur), from its open data interface:
 * the stations, and the highs and lows or the precipitation of one of them, one request each.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeouts, the fixed messages, the
 * caches and their keys. `src/utils/estonianDaily.ts` builds the queries, parses and chooses.
 *
 * **Cache.** The station list for 12 hours, or 10 minutes when a row of it cannot be read. The values for an hour when the
 * range ends in the last 60 days, because amounts are corrected in the next month, else for a day; an answer with no row for
 * 10 minutes. 32 answers of values at most. What was asked is in the key. Reads and writes follow `CacheConfig.enabled` (in
 * the reader). A failure is never cached.
 *
 * **What is sent:** a station code, years and months. Never a coordinate. No message or log argument carries a URL, a
 * station or a date.
 */

import { CacheConfig } from '../config/cache.js';
import {
  ESTONIAN_DAILY_LIST_MAX_RESPONSE_BYTES,
  ESTONIAN_DAILY_LIST_UNUSABLE_MESSAGE,
  ESTONIAN_DAILY_MAX_RESPONSE_BYTES,
  ESTONIAN_DAILY_STATION_PARAMS,
  ESTONIAN_DAILY_UNUSABLE_MESSAGE,
  estonianDailyParams,
  estonianDaysParser,
  isEstonianDailyRange,
  isEstonianStationId,
  parseEstonianDailyStations,
  type EstonianDailyRequest,
  type EstonianDailyStation,
  type EstonianDailyStationList
} from '../utils/estonianDaily.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import { dayOfInstant, isoDayNumber, type StationHistoryDay } from '../utils/stationHistoryTable.js';

/** Base URL of the interface. */
const ESTONIAN_DATA_URL = 'https://keskkonnaandmed.envir.ee';

/** Cap of the station list, applied as the smaller of this and the client timeout. 0.8 s was the slowest seen. */
export const ESTONIAN_DAILY_LIST_TIMEOUT_MS = 6_000;
/** Cap of the values, applied the same way. A year of high and low took under 1 s, all years since 2009 took 1.7 s. */
export const ESTONIAN_DAILY_TIMEOUT_MS = 10_000;
/** Most answers with values kept. */
export const ESTONIAN_DAILY_MAX_ANSWERS = 32;
/** A range that ends this many days ago or later can still change. */
export const ESTONIAN_DAILY_RECENT_DAYS = 60;

const REQUEST_UNUSABLE_MESSAGE = 'Estonian daily station request is not usable';

export interface EstonianDailyServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class EstonianDailyService {
  private stations: GarnishJsonReader<EstonianDailyStationList>;
  private values: GarnishJsonReader<StationHistoryDay[]>;

  constructor(config: EstonianDailyServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, baseUrl = ESTONIAN_DATA_URL } = config;
    const common = {
      service: 'Keskkonnaagentuur',
      contact: 'the Estonian station history service',
      baseUrl,
      cacheEntries: ESTONIAN_DAILY_MAX_ANSWERS,
      // The interface answers 206 with a part of the rows when it knows that there are more.
      wholeOnly: true
    } as const;
    this.stations = createMeasuredReader<EstonianDailyStationList>({
      ...common,
      label: 'Estonian daily station list',
      timeoutMs: Math.min(timeout, ESTONIAN_DAILY_LIST_TIMEOUT_MS),
      maxBytes: ESTONIAN_DAILY_LIST_MAX_RESPONSE_BYTES,
      unusableMessage: ESTONIAN_DAILY_LIST_UNUSABLE_MESSAGE,
      parse: parseEstonianDailyStations
    });
    this.values = createMeasuredReader<StationHistoryDay[]>({
      ...common,
      label: 'Estonian daily station values',
      timeoutMs: Math.min(timeout, ESTONIAN_DAILY_TIMEOUT_MS),
      maxBytes: ESTONIAN_DAILY_MAX_RESPONSE_BYTES,
      unusableMessage: ESTONIAN_DAILY_UNUSABLE_MESSAGE,
      // Every read brings the parser of its own request.
      parse: () => {
        throw new Error(ESTONIAN_DAILY_UNUSABLE_MESSAGE);
      }
    });
  }

  /** All stations with their places. */
  async getStations(): Promise<EstonianDailyStation[]> {
    const ttlFor = ({ isWhole }: EstonianDailyStationList): number => (isWhole ? CacheConfig.ttl.measuredStations : CacheConfig.ttl.measuredReadings);
    const list = await this.stations.pull('getStations', 'estonian-daily-stations', ttlFor, () =>
      this.stations.read('getStations', '/f_kliima_jaam_vaatlus', { ...ESTONIAN_DAILY_STATION_PARAMS })
    );
    return list.stations;
  }

  /** The days of one station with values of one product, both ends inclusive. */
  async getDays(request: EstonianDailyRequest): Promise<StationHistoryDay[]> {
    const { stationId, product, startDate, endDate } = request;
    // They go into a URL and a key (G5).
    if (!isEstonianStationId(stationId) || !isEstonianDailyRange(startDate, endDate)) throw new Error(REQUEST_UNUSABLE_MESSAGE);
    const isRecent = (isoDayNumber(endDate) ?? 0) >= dayOfInstant(Date.now()) - ESTONIAN_DAILY_RECENT_DAYS;
    const settled = isRecent ? CacheConfig.ttl.stationHistoryRecent : CacheConfig.ttl.stationHistoryClosed;
    const ttlFor = (days: StationHistoryDay[]): number => (days.length > 0 ? settled : CacheConfig.ttl.measuredReadings);
    return this.values.pull('getDays', `estonian-daily-${product}-${stationId}-${startDate}-${endDate}`, ttlFor, () =>
      this.values.read('getDays', '/f_kliima_paev', estonianDailyParams(request), estonianDaysParser(request))
    );
  }
}
