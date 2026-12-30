/**
 * Service for the daily station values of the Danish Meteorological Institute (DMI, open data): the stations of a
 * range, the daily values of one element at one station, and the hourly measurements that confirm them, one JSON
 * request each. DMI takes one station and one element in a request.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeouts, the fixed messages, the
 * caches and their keys. `src/utils/dmiDaily.ts` builds the queries, parses and chooses.
 *
 * **Cache.** The station list of a range for 12 hours, or 10 minutes when an entry of it cannot be read. The values for an hour when the range ends in the last 60 days,
 * else for a day. The hours are kept as what they make of each day, not as they came. 32 station lists and 32 answers of
 * each kind of value at most. What was asked is in the key. Reads and writes follow `CacheConfig.enabled` (in the
 * reader). A failure is never cached.
 *
 * **What is sent:** dates and station numbers. Never a coordinate. No message or log argument carries a URL, a station
 * or a date.
 */

import { CacheConfig } from '../config/cache.js';
import {
  DMI_DAILY_LIST_MAX_RESPONSE_BYTES,
  DMI_DAILY_LIST_UNUSABLE_MESSAGE,
  DMI_DAILY_MAX_RESPONSE_BYTES,
  DMI_DAILY_UNUSABLE_MESSAGE,
  DMI_HOURLY_MAX_RESPONSE_BYTES,
  DMI_HOURLY_UNUSABLE_MESSAGE,
  dmiDailyParams,
  dmiDailyParser,
  dmiDailyStationParams,
  dmiDailyStationsParser,
  dmiHourlyParams,
  dmiHourlyParser,
  isDmiDailyRange,
  isDmiDailyRequest,
  type DmiDailyRequest,
  type DmiDailyStation,
  type DmiDailyStationList,
  type DmiDayValues
} from '../utils/dmiDaily.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import { dayOfInstant, isoDayNumber } from '../utils/stationHistoryTable.js';

/** Base URL of the open data service. */
const DMI_BASE_URL = 'https://opendataapi.dmi.dk/v2';
const STATIONS_PATH = '/climateData/collections/station/items';
const DAILY_PATH = '/climateData/collections/stationValue/items';
const HOURLY_PATH = '/metObs/collections/observation/items';

/** Cap of one request, applied as the smaller of this and the client timeout. 1.3 s was the slowest seen for a year of hours. */
export const DMI_DAILY_TIMEOUT_MS = 6_000;
/** Most answers of each kind kept. */
export const DMI_DAILY_MAX_ANSWERS = 32;
/** A range that ends this many days ago or later can still change. */
export const DMI_DAILY_RECENT_DAYS = 60;

const REQUEST_UNUSABLE_MESSAGE = 'Danish daily station request is not usable';

export interface DmiDailyServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class DmiDailyService {
  private stations: GarnishJsonReader<DmiDailyStationList>;
  private daily: GarnishJsonReader<DmiDayValues>;
  private hourly: GarnishJsonReader<DmiDayValues>;

  constructor(config: DmiDailyServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, baseUrl = DMI_BASE_URL } = config;
    const common = {
      service: 'DMI',
      contact: 'the Danish station history service',
      baseUrl,
      timeoutMs: Math.min(timeout, DMI_DAILY_TIMEOUT_MS),
      cacheEntries: DMI_DAILY_MAX_ANSWERS
    } as const;
    // Every read brings the parser of its own request.
    const noParser = (message: string) => (): never => {
      throw new Error(message);
    };
    this.stations = createMeasuredReader<DmiDailyStationList>({
      ...common,
      label: 'Danish daily station list',
      maxBytes: DMI_DAILY_LIST_MAX_RESPONSE_BYTES,
      unusableMessage: DMI_DAILY_LIST_UNUSABLE_MESSAGE,
      parse: noParser(DMI_DAILY_LIST_UNUSABLE_MESSAGE)
    });
    this.daily = createMeasuredReader<DmiDayValues>({
      ...common,
      label: 'Danish daily station values',
      maxBytes: DMI_DAILY_MAX_RESPONSE_BYTES,
      unusableMessage: DMI_DAILY_UNUSABLE_MESSAGE,
      parse: noParser(DMI_DAILY_UNUSABLE_MESSAGE)
    });
    this.hourly = createMeasuredReader<DmiDayValues>({
      ...common,
      label: 'Danish hourly station values',
      maxBytes: DMI_HOURLY_MAX_RESPONSE_BYTES,
      unusableMessage: DMI_HOURLY_UNUSABLE_MESSAGE,
      parse: noParser(DMI_HOURLY_UNUSABLE_MESSAGE)
    });
  }

  /** The stations of Denmark and Greenland that worked in a range, `YYYY-MM-DD` to `YYYY-MM-DD`, both inclusive. */
  async getStations(startDate: string, endDate: string): Promise<DmiDailyStation[]> {
    // They go into a URL and a key (G5).
    if (!isDmiDailyRange(startDate, endDate)) throw new Error(REQUEST_UNUSABLE_MESSAGE);
    const ttlFor = ({ isWhole }: DmiDailyStationList): number => (isWhole ? CacheConfig.ttl.measuredStations : CacheConfig.ttl.measuredReadings);
    const list = await this.stations.pull('getStations', `dmi-daily-stations-${startDate}-${endDate}`, ttlFor, () =>
      this.stations.read('getStations', STATIONS_PATH, dmiDailyStationParams(startDate, endDate), dmiDailyStationsParser(startDate, endDate))
    );
    return list.stations;
  }

  /** DMI's daily values. Some of them are estimates: use them only with `confirmedDmiDays`. */
  async getDays(request: DmiDailyRequest): Promise<DmiDayValues> {
    return this.values('getDays', this.daily, DAILY_PATH, request, dmiDailyParams, dmiDailyParser);
  }

  /** What the station's own hourly measurements make of each whole day. */
  async getHours(request: DmiDailyRequest): Promise<DmiDayValues> {
    return this.values('getHours', this.hourly, HOURLY_PATH, request, dmiHourlyParams, dmiHourlyParser);
  }

  private async values(
    operation: string,
    reader: GarnishJsonReader<DmiDayValues>,
    path: string,
    request: DmiDailyRequest,
    paramsOf: (request: DmiDailyRequest) => Record<string, string | number>,
    parserOf: (request: DmiDailyRequest) => (body: unknown) => DmiDayValues
  ): Promise<DmiDayValues> {
    // Its parts go into a URL and a key (G5).
    if (!isDmiDailyRequest(request)) throw new Error(REQUEST_UNUSABLE_MESSAGE);
    const { stationId, country, element, startDate, endDate } = request;
    const isRecent = (isoDayNumber(endDate) ?? 0) >= dayOfInstant(Date.now()) - DMI_DAILY_RECENT_DAYS;
    const ttl = isRecent ? CacheConfig.ttl.stationHistoryRecent : CacheConfig.ttl.stationHistoryClosed;
    return reader.pull(operation, `dmi-daily-${country}-${stationId}-${element}-${startDate}-${endDate}`, ttl, () =>
      reader.read(operation, path, paramsOf(request), parserOf(request))
    );
  }
}
