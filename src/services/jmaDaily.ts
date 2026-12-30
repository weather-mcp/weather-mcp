/**
 * Service for the daily station values of the Japan Meteorological Agency (JMA): one page of its past weather search for
 * one station and month, with the high, the low and the precipitation of each day. The pages are made for people; JMA has
 * no documented interface for days older than a week.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Light on purpose.** JMA states no limit, so the server keeps one of its own: page requests of this process start at
 * least one second apart, whichever call asks, and none is repeated by the HTTP seam. The section asks for six at most.
 *
 * **Three-layer split.** This module names the source: the base URL, the timeout, the fixed messages, the cache and its
 * keys. `src/utils/jmaDaily.ts` builds the query, parses and chooses.
 *
 * **Cache.** A page for an hour when its month ended in the last 60 days or runs still, else for a day. 64 pages at most.
 * **The running day** is on the page too, and a value there would be that of the hours so far. An answer keeps only the days that were over in Japan
 * when its request started, and the key of the running month carries the date there, so after midnight it is asked again.
 * Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * **What is sent:** the numbers of a station and its area, a year and a month. Never a coordinate. No message or log
 * argument carries a URL, a station or a date.
 */

import { CacheConfig } from '../config/cache.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  JMA_DAILY_MAX_RESPONSE_BYTES,
  JMA_DAILY_UNUSABLE_MESSAGE,
  daysOverAt,
  isJmaDailyRequest,
  japaneseDate,
  jmaDailyPage,
  jmaMonthParser,
  type JmaDailyRequest,
  type JmaDay
} from '../utils/jmaDaily.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import { RequestSpacer } from '../utils/requestSpacer.js';
import { dayOfInstant } from '../utils/stationHistoryTable.js';

/** Base URL of the pages. */
const JMA_PAST_WEATHER_URL = 'https://www.data.jma.go.jp/stats/etrn/view';

/** Cap of one page, applied as the smaller of this and the client timeout. 0.7 s was the slowest seen. */
export const JMA_DAILY_TIMEOUT_MS = 6_000;
/** Shortest time between the starts of two requests. */
export const JMA_DAILY_MIN_INTERVAL_MS = 1_000;
/** Most pages kept. */
export const JMA_DAILY_MAX_PAGES_KEPT = 64;
/** A month that ended this many days ago or later can still change. */
export const JMA_DAILY_RECENT_DAYS = 60;

const REQUEST_UNUSABLE_MESSAGE = 'Japanese daily station request is not usable';

export interface JmaDailyServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
  /** Spacing override for tests. */
  minIntervalMs?: number;
}

export class JmaDailyService {
  private pages: GarnishJsonReader<JmaDay[]>;
  private spacer: RequestSpacer;

  constructor(config: JmaDailyServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, baseUrl = JMA_PAST_WEATHER_URL, minIntervalMs = JMA_DAILY_MIN_INTERVAL_MS } = config;
    this.spacer = new RequestSpacer(minIntervalMs);
    this.pages = createMeasuredReader<JmaDay[]>({
      service: 'JmaDaily',
      label: 'Japanese daily station values',
      contact: 'the Japanese station history service',
      baseUrl,
      accept: 'text/html',
      timeoutMs: Math.min(timeout, JMA_DAILY_TIMEOUT_MS),
      maxBytes: JMA_DAILY_MAX_RESPONSE_BYTES,
      // The seam's repeat would start outside the spacing.
      repeatOnReset: false,
      cacheEntries: JMA_DAILY_MAX_PAGES_KEPT,
      unusableMessage: JMA_DAILY_UNUSABLE_MESSAGE,
      // Every read brings the parser of its own request.
      parse: () => {
        throw new Error(JMA_DAILY_UNUSABLE_MESSAGE);
      }
    });
  }

  /** The days of one station and month that are over in Japan. */
  async getMonth(request: JmaDailyRequest): Promise<JmaDay[]> {
    // They go into a URL and a key (G5).
    if (!isJmaDailyRequest(request)) throw new Error(REQUEST_UNUSABLE_MESSAGE);
    const { stationId, area, month } = request;
    const now = Date.now();
    const [year, monthNumber] = month.split('-').map(Number) as [number, number];
    const lastDay = dayOfInstant(Date.UTC(year, monthNumber, 0));
    const isRecent = lastDay >= dayOfInstant(now) - JMA_DAILY_RECENT_DAYS;
    const ttl = isRecent ? CacheConfig.ttl.stationHistoryRecent : CacheConfig.ttl.stationHistoryClosed;
    const { path, params } = jmaDailyPage(request);
    const today = japaneseDate(now);
    const asOf = month === today.slice(0, 7) ? `-until-${today}` : '';
    return this.pages.pull('getMonth', `jma-daily-${area}-${stationId}-${month}${asOf}`, ttl, async () => {
      await this.spacer.reserve();
      const startedAt = Date.now();
      const parse = jmaMonthParser(request);
      return this.pages.read('getMonth', path, params, (body) => daysOverAt(parse(body), startedAt));
    });
  }
}
