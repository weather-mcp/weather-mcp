/**
 * Service for the daily station values of the Finnish Meteorological Institute (open data WFS): one day of the whole
 * country, which serves as the station list, and the highs, lows and precipitation of up to eight stations for a range,
 * one XML request each.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeouts, the fixed messages, the
 * caches and their keys. `src/utils/fmiDaily.ts` builds the queries, parses and chooses.
 *
 * **Cache.** The national day for 12 hours, or 10 minutes when it is recent and lacks many values. The parsed days for an
 * hour when the range ends in the last 60 days, else for a day. 32 answers of each at most. What was asked is in the key,
 * because the parsers test the answer against it. Reads and writes follow `CacheConfig.enabled` (in the reader). A
 * failure is never cached.
 *
 * **What is sent:** dates, station numbers and one fixed box around the whole country. Never a coordinate of a place. No
 * message or log argument carries a URL, a station or a date.
 */

import { CacheConfig } from '../config/cache.js';
import { Cache } from '../utils/cache.js';
import {
  FMI_DAILY_LIST_MAX_RESPONSE_BYTES,
  FMI_DAILY_LIST_UNUSABLE_MESSAGE,
  FMI_DAILY_MAX_RESPONSE_BYTES,
  FMI_DAILY_MAX_STATIONS_ASKED,
  FMI_DAILY_UNUSABLE_MESSAGE,
  fmiDailyParams,
  fmiDaysParser,
  fmiNationalParams,
  fmiNationalParser,
  fmiStationsQuery,
  isFmiStationId,
  isWholeFmiNationalDay,
  type FmiDay,
  type FmiNationalDay
} from '../utils/fmiDaily.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import { dayOfInstant, isoDayNumber } from '../utils/stationHistoryTable.js';

/** Base URL of the open data service. */
const FMI_BASE_URL = 'https://opendata.fmi.fi';

/** The WFS path on that host. */
const FMI_PATH = '/wfs';

/** Cap of the national day, applied as the smaller of this and the client timeout. 2.4 s was the slowest seen. */
export const FMI_DAILY_LIST_TIMEOUT_MS = 10_000;
/** Cap of the values, applied the same way. */
export const FMI_DAILY_TIMEOUT_MS = 6_000;
/** Most answers of each kind kept. */
export const FMI_DAILY_MAX_ANSWERS = 32;
/** A range that ends this many days ago or later can still change. */
export const FMI_DAILY_RECENT_DAYS = 60;

export interface FmiDailyServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class FmiDailyService {
  private stations: GarnishJsonReader<FmiNationalDay>;
  private values: GarnishJsonReader<Map<string, FmiDay[]>>;

  constructor(config: FmiDailyServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, baseUrl = FMI_BASE_URL } = config;
    const common = {
      service: 'FMI',
      contact: 'the Finnish station history service',
      baseUrl,
      accept: 'text/xml',
      cacheEntries: FMI_DAILY_MAX_ANSWERS
    } as const;
    // Every read brings the parser of its own request.
    const noParser = (message: string) => (): never => {
      throw new Error(message);
    };
    this.stations = createMeasuredReader<FmiNationalDay>({
      ...common,
      label: 'Finnish daily station list',
      timeoutMs: Math.min(timeout, FMI_DAILY_LIST_TIMEOUT_MS),
      maxBytes: FMI_DAILY_LIST_MAX_RESPONSE_BYTES,
      unusableMessage: FMI_DAILY_LIST_UNUSABLE_MESSAGE,
      parse: noParser(FMI_DAILY_LIST_UNUSABLE_MESSAGE)
    });
    this.values = createMeasuredReader<Map<string, FmiDay[]>>({
      ...common,
      label: 'Finnish daily station values',
      timeoutMs: Math.min(timeout, FMI_DAILY_TIMEOUT_MS),
      maxBytes: FMI_DAILY_MAX_RESPONSE_BYTES,
      unusableMessage: FMI_DAILY_UNUSABLE_MESSAGE,
      parse: noParser(FMI_DAILY_UNUSABLE_MESSAGE)
    });
  }

  /** The stations of the whole country on one day, `YYYY-MM-DD`. */
  async getStations(date: string): Promise<FmiNationalDay> {
    // It goes into a URL and a key (G5).
    if (isoDayNumber(date) === undefined) throw new Error('Finnish daily station request is not usable');
    const ttlFor = (national: FmiNationalDay): number =>
      isWholeFmiNationalDay(national, Date.now()) ? CacheConfig.ttl.measuredStations : CacheConfig.ttl.measuredReadings;
    return this.stations.pull('getStations', `fmi-daily-stations-${date}`, ttlFor, () =>
      this.stations.read('getStations', FMI_PATH, fmiNationalParams(date), fmiNationalParser(date))
    );
  }

  /** The days of up to eight stations by number, `YYYY-MM-DD` to `YYYY-MM-DD`, both inclusive. */
  async getDays(stationIds: readonly string[], startDate: string, endDate: string): Promise<Map<string, FmiDay[]>> {
    const startDay = isoDayNumber(startDate);
    const endDay = isoDayNumber(endDate);
    const usable = stationIds.length > 0 && stationIds.length <= FMI_DAILY_MAX_STATIONS_ASKED && stationIds.every(isFmiStationId);
    // They go into a URL and a key (G5).
    if (!usable || startDay === undefined || endDay === undefined || endDay < startDay) {
      throw new Error('Finnish daily station request is not usable');
    }
    const request = { stationIds: [...stationIds].sort(), startDate, endDate };
    const key = Cache.generateKey('fmi-daily', JSON.stringify([request.stationIds, startDate, endDate]));
    const ttl =
      endDay >= dayOfInstant(Date.now()) - FMI_DAILY_RECENT_DAYS
        ? CacheConfig.ttl.stationHistoryRecent
        : CacheConfig.ttl.stationHistoryClosed;
    return this.values.pull('getDays', key, ttl, () =>
      this.values.read('getDays', `${FMI_PATH}?${fmiStationsQuery(request.stationIds)}`, fmiDailyParams(request), fmiDaysParser(request))
    );
  }
}
