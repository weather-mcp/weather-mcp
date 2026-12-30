/**
 * Service for the daily station values of the Slovenian Environment Agency (ARSO), from the archive on its website: the
 * stations of a range, and the highs, lows and precipitation of up to two of them, one request each. The archive has no
 * documented interface: these are the requests of ARSO's own archive page.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeouts, the fixed messages, the
 * caches and their keys. `src/utils/arsoDaily.ts` builds the queries, parses and chooses.
 *
 * **Cache.** The station list of a range for 12 hours, or 10 minutes when an entry of it cannot be read. The values for an hour when the range ends in the last 60 days,
 * because many stations send theirs once a month, else for a day. 32 answers of each at most. What was asked is in the
 * key. Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * **What is sent:** dates and station numbers. Never a coordinate. No message or log argument carries a URL, a station
 * or a date.
 */

import { CacheConfig } from '../config/cache.js';
import {
  ARSO_DAILY_LIST_MAX_RESPONSE_BYTES,
  ARSO_DAILY_LIST_UNUSABLE_MESSAGE,
  ARSO_DAILY_MAX_RESPONSE_BYTES,
  ARSO_DAILY_STATIONS_ASKED,
  ARSO_DAILY_UNUSABLE_MESSAGE,
  arsoDailyParams,
  arsoDailyStationParams,
  arsoDaysParser,
  isArsoArchiveId,
  isArsoDailyRange,
  parseArsoDailyStations,
  type ArsoDailyStation,
  type ArsoDailyStationList
} from '../utils/arsoDaily.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import { dayOfInstant, isoDayNumber, type StationHistoryDay } from '../utils/stationHistoryTable.js';

/** Base URL of the archive. */
const ARSO_ARCHIVE_URL = 'https://meteo.arso.gov.si/webmet/archive';

/** Cap of the station list, applied as the smaller of this and the client timeout. 0.6 s was the slowest seen. */
export const ARSO_DAILY_LIST_TIMEOUT_MS = 5_000;
/**
 * Cap of the values, applied the same way. A year took 1.5 to 9.4 s. It is longer than the wait of the section, so that a
 * late answer still fills the cache for the next call.
 */
export const ARSO_DAILY_TIMEOUT_MS = 20_000;
/** Most answers of each kind kept. */
export const ARSO_DAILY_MAX_ANSWERS = 32;
/** A range that ends this many days ago or later can still change. */
export const ARSO_DAILY_RECENT_DAYS = 60;

const REQUEST_UNUSABLE_MESSAGE = 'Slovenian daily station request is not usable';

export interface ArsoDailyServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class ArsoDailyService {
  private stations: GarnishJsonReader<ArsoDailyStationList>;
  private values: GarnishJsonReader<Map<string, StationHistoryDay[]>>;

  constructor(config: ArsoDailyServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, baseUrl = ARSO_ARCHIVE_URL } = config;
    const common = {
      service: 'ARSO',
      contact: 'the Slovenian station history service',
      baseUrl,
      accept: 'text/xml',
      cacheEntries: ARSO_DAILY_MAX_ANSWERS
    } as const;
    this.stations = createMeasuredReader<ArsoDailyStationList>({
      ...common,
      label: 'Slovenian daily station list',
      timeoutMs: Math.min(timeout, ARSO_DAILY_LIST_TIMEOUT_MS),
      maxBytes: ARSO_DAILY_LIST_MAX_RESPONSE_BYTES,
      unusableMessage: ARSO_DAILY_LIST_UNUSABLE_MESSAGE,
      parse: parseArsoDailyStations
    });
    this.values = createMeasuredReader<Map<string, StationHistoryDay[]>>({
      ...common,
      label: 'Slovenian daily station values',
      timeoutMs: Math.min(timeout, ARSO_DAILY_TIMEOUT_MS),
      maxBytes: ARSO_DAILY_MAX_RESPONSE_BYTES,
      unusableMessage: ARSO_DAILY_UNUSABLE_MESSAGE,
      // Every read brings the parser of its own request.
      parse: () => {
        throw new Error(ARSO_DAILY_UNUSABLE_MESSAGE);
      }
    });
  }

  /** The stations that worked in a range, `YYYY-MM-DD` to `YYYY-MM-DD`, both inclusive. */
  async getStations(startDate: string, endDate: string): Promise<ArsoDailyStation[]> {
    // They go into a URL and a key (G5).
    if (!isArsoDailyRange(startDate, endDate)) throw new Error(REQUEST_UNUSABLE_MESSAGE);
    const ttlFor = ({ isWhole }: ArsoDailyStationList): number => (isWhole ? CacheConfig.ttl.measuredStations : CacheConfig.ttl.measuredReadings);
    const list = await this.stations.pull('getStations', `arso-daily-stations-${startDate}-${endDate}`, ttlFor, () =>
      this.stations.read('getStations', '/locations.xml', arsoDailyStationParams(startDate, endDate))
    );
    return list.stations;
  }

  /** The days of one or two stations by number, `YYYY-MM-DD` to `YYYY-MM-DD`, both inclusive. */
  async getDays(stationIds: readonly string[], startDate: string, endDate: string): Promise<Map<string, StationHistoryDay[]>> {
    const isUsable = stationIds.length > 0 && stationIds.length <= ARSO_DAILY_STATIONS_ASKED && stationIds.every(isArsoArchiveId);
    // They go into a URL and a key (G5).
    if (!isUsable || !isArsoDailyRange(startDate, endDate)) throw new Error(REQUEST_UNUSABLE_MESSAGE);
    const request = { stationIds: [...stationIds].sort(), startDate, endDate };
    const isRecent = (isoDayNumber(endDate) ?? 0) >= dayOfInstant(Date.now()) - ARSO_DAILY_RECENT_DAYS;
    const ttl = isRecent ? CacheConfig.ttl.stationHistoryRecent : CacheConfig.ttl.stationHistoryClosed;
    return this.values.pull('getDays', `arso-daily-${request.stationIds.join('-')}-${startDate}-${endDate}`, ttl, () =>
      this.values.read('getDays', '/data.xml', arsoDailyParams(request), arsoDaysParser(request))
    );
  }
}
