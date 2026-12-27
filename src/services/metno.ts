/**
 * Service for MET Norway's keyless Locationforecast API
 * (https://api.met.no/weatherapi/locationforecast/2.0/), published under
 * CC BY 4.0.
 *
 * **Routing position.** This is not a source a caller can ask for. It is
 * reached only when Open-Meteo fails *transiently* on an `auto`-routed non-US
 * `get_forecast`, and there is no `source: "metno"` to request — the tool's
 * schema is unchanged.
 *
 * **Classification — garnish wearing a contract's clothes, and it is garnish.**
 * A met.no failure does **not** propagate: the *original Open-Meteo error*
 * propagates, untouched, exactly as today. That is the only honest posture,
 * because met.no's success adds a forecast and its failure restores the current
 * behaviour — it can never manufacture an all-clear, and there is no coverage
 * claim for it to falsify. Two consequences ride on it:
 *
 * - **No retry layer on this path, anywhere.** By the time the fallback fires,
 *   the caller has already waited out Open-Meteo's own attempts. On an `auto`
 *   cascade met.no starts `METNO_BUDGET_RESERVE_MS` (`forecastHandler.ts`)
 *   before the tool budget ends if NOAA or Open-Meteo has not produced its core
 *   forecast, and runs beside it. `getForecast` is a shared pull on its own
 *   fresh budget, so a losing pull can outlive the call: only the caller's wait
 *   is bounded. The sections of `get_weather_summary` run beside each other, so
 *   none spends the time of another; the steps before them (the place, the
 *   banner) do. The budget is one request. A 403 in particular is never retried: met.no's ToS warns
 *   that sites exceeding its limit are throttled, and retrying a throttle is
 *   how a throttle becomes a block.
 * - **No met.no error text ever reaches the user.** Every message below is
 *   fixed, pre-written, and read only by the handler deciding whether the
 *   fallback worked. The user sees Open-Meteo's message.
 *
 * **Terms of service, all five obligations, none of them cosmetic.**
 * An identifying User-Agent carrying contact information; no repeat request
 * before the `Expires` time of the last answer, nor within the 3 hours its
 * Locationforecast page asks for outside the Nordic region; conditional requests;
 * coordinates truncated to four decimals; and a request rate well inside the
 * published ceiling. Excess coordinate precision is a documented 403 cause, so
 * the truncation below is a correctness requirement rather than tidiness.
 *
 * **Errors are plain fixed-message `Error`s, never `ApiError`.**
 * `ApiServiceName` is a closed union and this is a peripheral service, so the
 * union is not edited. The API is keyless, so there is no secret to leak — the
 * house pattern is uniform and cheap to keep, and since none of these messages
 * reaches a user a detailed one would buy nothing and risk something.
 *
 * Live shapes verified 2026-09-11 (and 2026-12-19: `Expires` was 3 to 32 minutes
 * after `Date`, on a 304 too): `Last-Modified` and `Expires` are published
 * and **no `ETag`** is, so the conditional request is `If-Modified-Since` and
 * nothing in this repo's JMA precedent transfers but its structure.
 */

import axios, { AxiosInstance } from 'axios';
import type { MetnoForecastResponse } from '../types/metno.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { VERSION } from '../utils/version.js';
import {
  METNO_MAX_RESPONSE_BYTES,
  aggregateMetnoDaily,
} from '../utils/metnoParse.js';
import type { MetnoDailyAggregate } from '../utils/metnoParse.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { expiresLifetimeMs, parseHttpDateMs } from '../utils/httpDate.js';
import { addCalendarDays, localDateOf, localMidnightsBetween } from '../utils/pastDays.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isAxiosLikeError, mapRequestFailure, type FixedFailureTexts } from '../utils/fixedTextErrorMapper.js';

/** The one endpoint this service reads. */
const METNO_FORECAST_URL = 'https://api.met.no/weatherapi/locationforecast/2.0/complete';

/**
 * Descriptive User-Agent for this service, `metAlerts.ts` and `metnoNowcast.ts` only, per the METAR
 * precedent — does not touch the shared `getUserAgent()`.
 *
 * met.no's ToS: *"All requests must (if possible) include an identifying User
 * Agent-string (UA) in the request where we can find contact information. If we
 * cannot contact you in case of problems, you risk being blocked without
 * warning."* The shared helper returns a bare `weather-mcp/<version>` with no
 * contact at all, which would satisfy neither half of that sentence.
 */
export const METNO_USER_AGENT = `weather-mcp/${VERSION} (+https://github.com/weather-mcp/weather-mcp)`;

/**
 * How long an aggregate is served with no request to met.no at all, with caching
 * on or off. It is the minimum: an answer whose `Expires` is later is served
 * until then (`store`).
 *
 * This is the **freshness** clock and is deliberately much shorter than `CacheConfig.ttl.metnoForecast`, which is
 * **retention** — how long the parse is kept so a conditional revalidation has
 * something to reuse. Past this interval the entry is revalidated, not
 * discarded.
 */
const METNO_FRESHNESS_MS = CacheConfig.ttl.metnoRepeat;

/** Decimal places every coordinate is reduced to before it reaches a URL or a cache key. */
const METNO_COORDINATE_DECIMALS = 4;

/**
 * What a cache entry holds: the aggregate, its validator, and how long it is
 * served with no request.
 *
 * **The validator lives here and never on the instance.** The MCP SDK starts
 * every `tools/call` on its own promise chain and this service is a
 * module-level singleton, so any `await` is a window in which another request
 * overwrites an instance field — a `lastModified` on `this` would replay one
 * point's validator against another point's URL (G43). There is no `last*` or
 * `current*` field on this class, by construction.
 */
interface CachedForecast {
  /** The aggregate as `aggregateMetnoDaily` built it. Reused verbatim on a 304. */
  result: MetnoDailyAggregate;
  /** `Last-Modified` as served, replayed verbatim as `If-Modified-Since`. */
  lastModified?: string;
  /** Epoch ms, local clock. Set again by every 200 and 304. */
  freshUntil: number;
  /**
   * Epoch ms, local clock, when the aggregate was built from a 200 body. Unlike
   * `freshUntil` a 304 does not move it: the days are those of the last 200, so
   * the midnights to cut are counted from there.
   */
  builtAt: number;
  /**
   * The local date when met.no sent that 200 (`YYYY-MM-DD`, from its `Date` header), or the date
   * of the first day when the header cannot be read. The first sample is not the measure: it is the
   * start of the hour, so an answer sent just after midnight can start on the day that has ended.
   */
  sentDate: string | undefined;
}

export interface MetnoServiceConfig {
  timeout?: number;
  /** Injectable clock, so the freshness and retention clocks are testable without faking timers. */
  now?: () => number;
}

/** MET Norway's fixed failure texts for the shared mapper (G138). */
const METNO_FAILURE_TEXTS: FixedFailureTexts = {
  tooLarge: 'MET Norway forecast response too large',
  timedOut: 'MET Norway forecast request timed out',
  connect: 'Unable to connect to MET Norway',
  unexpected: 'Unknown error occurred while contacting MET Norway',
  status: (status: number): string => {
    if (status === 429) {
      return 'MET Norway forecast rate limit exceeded';
    }
    // **403 is unavailable-or-throttled, never a permanent
    // misconfiguration.** An 8-point sweep in ~5 s once returned 403 on 5
    // of 8 and follow-up probes did not reproduce it; the cause was never
    // isolated, and the design is allowed not to know. What it must not do
    // is treat a 403 as "our request is wrong forever" — it is the same
    // "met.no is not available right now" answer a 5xx gives.
    if (status === 403 || status >= 500) {
      return 'MET Norway forecast is not available';
    }
    return `MET Norway forecast returned status ${status}`;
  },
};

export class MetnoService {
  private client: AxiosInstance;
  private cache: Cache<CachedForecast>;
  private inFlight = new Map<string, Promise<CachedForecast>>();
  private now: () => number;

  constructor(config: MetnoServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, now = () => Date.now() } = config;

    this.now = now;
    this.cache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      timeout,
      headers: {
        Accept: 'application/json',
        'User-Agent': METNO_USER_AGENT,
      },
      // A 3xx is an error and is never followed.
      maxRedirects: 0,
      // Applies to the decompressed body. Measured live 2026-09-11 at Oslo,
      // Tokyo and Denver: 93,237 bytes was the largest of the three, so this
      // cap sits about 21x above an observed figure rather than at a default.
      maxContentLength: METNO_MAX_RESPONSE_BYTES,
      maxBodyLength: METNO_MAX_RESPONSE_BYTES,
      // A 304 must reach us as a value, not as an exception — it is the
      // success case for a revalidation. Without this line the whole
      // conditional-request design is dead code.
      validateStatus: status => (status >= 200 && status < 300) || status === 304,
      adapter: withRequestDeadline(),
    });
  }

  /**
   * The daily aggregate for one point. met.no is not asked again before
   * `METNO_FRESHNESS_MS` has passed, nor before the `Expires` time of its last
   * answer. After that the entry is revalidated conditionally, or with caching
   * off the request is a plain one.
   *
   * @param latitude Latitude in degrees.
   * @param longitude Longitude in degrees.
   * @param timezone IANA zone (or fixed-offset zone) the days are bucketed in.
   *   met.no publishes UTC timestamps and no timezone of its own, so the caller
   *   names the zone and the render site discloses which one it used.
   */
  async getForecast(
    latitude: number,
    longitude: number,
    timezone: string
  ): Promise<MetnoDailyAggregate> {
    // Truncate once, at the top, and use the truncated pair for **both** the
    // request and the cache key. A key built from the untruncated pair would
    // store one answer under unboundedly many keys and defeat the very cache
    // met.no's ToS is asking for.
    const lat = roundCoordinate(latitude);
    const lon = roundCoordinate(longitude);

    // Components are passed separately, never pre-joined: `Cache.generateKey`
    // joins with an unescaped `:` (G5). The first four are literals and
    // numbers; `timezone` is the only string and it is last, so a colon inside
    // it cannot shift the boundary of any earlier component.
    const cacheKey = Cache.generateKey('metno', 'forecast', lat, lon, timezone);

    // The read is not gated on `CacheConfig.enabled`. It is a deliberate exception
    // to CACHE_ENABLED=false (Dan, 2026-12-18), as in `metAlerts.ts`: met.no limits how soon
    // a request may be repeated, so `store` holds an answer for that time, and
    // no longer, with caching off too.
    const held = this.cache.get(cacheKey);
    if (held && this.now() < held.freshUntil) {
      return this.cutEnded(held);
    }
    // With caching off a stale entry is no entry: no If-Modified-Since is sent.
    const cached = CacheConfig.enabled ? held : undefined;

    // The cut is outside the shared pull and reads the clock after it, so each
    // caller cuts for its own time (G195).
    const pulled = await sharedPull(
      this.inFlight,
      cacheKey,
      () => this.pull(cacheKey, lat, lon, timezone, cached),
      () => this.failRequest(budgetTimeoutError())
    );
    return this.cutEnded(pulled);
  }

  /**
   * The aggregate for return, without the local days that have ended. Today is
   * the date met.no sent the answer plus the midnights since it was built here,
   * so a wrong clock on this computer does not remove a good day. The stored
   * entry stays whole, and `completeDayCount` is counted again from the days left
   * (G6). Nothing left returns the aggregate uncut. `pastDaysDropped` counts only
   * days that ended while the answer was stored.
   */
  private cutEnded(entry: CachedForecast): MetnoDailyAggregate {
    const { result } = entry;
    const gone = localMidnightsBetween(entry.builtAt, this.now(), result.timezone);
    const today = entry.sentDate === undefined ? undefined : addCalendarDays(entry.sentDate, gone);
    if (today === undefined) return result;
    const days = result.days.filter(day => day.date >= today);
    if (days.length === 0 || days.length === result.days.length) return result;
    const pastDaysDropped = Math.min(gone, result.days.length - days.length);
    return {
      ...result,
      days,
      completeDayCount: days.filter(day => day.complete).length,
      ...(pastDaysDropped > 0 ? { pastDaysDropped } : {}),
    };
  }

  /** Log and map a request failure. Shared by the request catch and the spent-budget answer. */
  private failRequest(error: unknown): never {
    this.logFailure(error);
    throw this.toMetnoError(error);
  }

  /** One upstream round trip, including the 304 paths. `cached` is always undefined with caching off. */
  private async pull(
    cacheKey: string,
    lat: number,
    lon: number,
    timezone: string,
    cached: CachedForecast | undefined
  ): Promise<CachedForecast> {
    let response;
    try {
      response = await this.client.get<MetnoForecastResponse>(METNO_FORECAST_URL, {
        params: { lat, lon },
        ...(cached?.lastModified
          ? { headers: { 'If-Modified-Since': cached.lastModified } }
          : {}),
      });
    } catch (error) {
      this.failRequest(error);
    }

    // A 304 with nothing to serve. `validateStatus` admits 304 because a
    // revalidation's success case *is* a 304 with zero bytes — but that depends
    // on holding a cached aggregate to reuse, and here there is none. No
    // `If-Modified-Since` was sent on this pull (the header above is
    // conditional on `cached?.lastModified`), so a conforming origin cannot
    // answer 304 at all; an intermediary can. Falling through would hand an
    // empty body to the aggregator and report "carries no timeseries" — a true
    // description of our own empty object and a false one of what happened.
    //
    // This is the v1.27.1 bug, shipped one release ago: it must never become an
    // empty result.
    if (response.status === 304 && !cached) {
      logger.error('MET Norway request failed', undefined, {
        service: 'MetNo',
        operation: 'forecast',
        status: 304,
      });
      throw new Error('MET Norway forecast revalidation returned no content');
    }

    // 304: met.no says the aggregate we hold is current. Zero bytes, no
    // re-aggregation — only the freshness stamp moves.
    if (response.status === 304 && cached) {
      return this.store(cacheKey, cached, response.headers);
    }

    const result = aggregateMetnoDaily(response.data ?? {}, timezone);

    const lastModified = response.headers?.['last-modified'];
    return this.store(
      cacheKey,
      {
        result,
        builtAt: this.now(),
        sentDate: localDateOf(parseHttpDateMs(response.headers?.date), timezone) ?? result.days[0]?.date,
        ...(typeof lastModified === 'string' ? { lastModified } : {})
      },
      response.headers
    );
  }

  /**
   * Keep an answer that met.no has just sent or confirmed.
   *
   * Fresh for `METNO_FRESHNESS_MS` or until `Expires`, whichever is later.
   * Caching on keeps it for `ttl.metnoForecast`, so that a 304 has something to
   * reuse; caching off drops it when it is no longer fresh. `ttl.metnoForecast`
   * is also the cap on the lifetime, so a wrong header cannot freeze a forecast
   * for days.
   */
  private store(
    cacheKey: string,
    answer: Pick<CachedForecast, 'result' | 'lastModified' | 'builtAt' | 'sentDate'>,
    headers: Record<string, unknown> | undefined
  ): CachedForecast {
    const now = this.now();
    const retentionMs = CacheConfig.ttl.metnoForecast;
    const lifetimeMs = Math.min(expiresLifetimeMs(headers?.expires, headers?.date, now), retentionMs);
    const freshMs = Math.max(METNO_FRESHNESS_MS, lifetimeMs);
    const entry: CachedForecast = { ...answer, freshUntil: now + freshMs };
    const ttlMs = CacheConfig.enabled ? retentionMs : freshMs;
    this.cache.set(cacheKey, entry, ttlMs);
    return entry;
  }

  /**
   * Map a request failure to a fixed message. Never includes a URL, a response
   * body, a coordinate, or a raw axios error.
   */
  private toMetnoError(error: unknown): Error {
    return mapRequestFailure(error, METNO_FAILURE_TEXTS);
  }

  /**
   * Log a failure with status and code only.
   *
   * The `Error` slot is deliberately left empty: the logger renders the message
   * and stack of whatever it is handed, and an axios error carries the request
   * URL — which here carries the caller's coordinates.
   */
  private logFailure(error: unknown): void {
    const failure = isAxiosLikeError(error) ? error : undefined;
    const status = failure?.response?.status;
    logger.warn('MET Norway request failed', {
      service: 'MetNo',
      operation: 'forecast',
      ...(status !== undefined ? { status } : {}),
      ...(failure?.code !== undefined ? { code: failure.code } : {}),
      // A 403 here is the throttling signal met.no's ToS warns about, and it is
      // the one status worth noticing in a log sweep.
      ...(status === 403 ? { securityEvent: true } : {}),
    });
  }
}

/**
 * A coordinate reduced to met.no's published precision limit.
 *
 * Four decimals is ~11 m, and excess precision is a documented 403 cause. It is
 * also already this handler's display precision — `formatOpenMeteoForecast`
 * renders `latitude.toFixed(4)` — so nothing about the rendered location moves.
 */
export function roundCoordinate(value: number): number {
  return Number(value.toFixed(METNO_COORDINATE_DECIMALS));
}
