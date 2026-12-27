/**
 * Service for MET Norway's keyless radar nowcast
 * (https://api.met.no/weatherapi/nowcast/2.0/), published under CC BY 4.0. `get_forecast` asks it for
 * `granularity: "minutely"` in Norway, Sweden, Finland, Åland and Denmark (`src/handlers/nordicNowcast.ts`).
 *
 * **Contract.** A failure is an error with a fixed text; the handler states it above a model answer or as an error
 * result. It is never an empty series, never cached, and never answered from an older series. No retry here.
 *
 * **A missing rate is never dry.** Where no radar reaches, the answer is HTTP 200 with one step and no rate.
 * `readMetnoNowcast` reads `radar_coverage` first. Outside the product's area the answer is a 422 with
 * `X-ErrorClass: Outsidegeographicarea`, which is `no-coverage` too; any other 422 is a failure.
 *
 * **Terms** (read 2026-12-27, last changed 2026-11-05), as for `metno.ts` and `metAlerts.ts`: an identifying
 * User-Agent with a contact link, 4 decimals at most, no repeat before `Expires`, conditional requests, and a
 * 203 means a deprecated version. So a series is held until its `Expires`, 15 minutes at most and 3 minutes
 * without a usable one, with CACHE_ENABLED=false too. After that it is asked with `If-Modified-Since`.
 *
 * Seen 2026-12-27: `Expires` 2 to 3 minutes after `Date`, a `Last-Modified`, no `ETag`, 2.8 KB with `ok`.
 */

import axios, { AxiosInstance } from 'axios';
import type { MetnoNowcastResponse } from '../types/metno.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { expiresLifetimeMs } from '../utils/httpDate.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isAxiosLikeError, mapRequestFailure } from '../utils/fixedTextErrorMapper.js';
import { isRefusedTunnel } from '../utils/circuitBreaker.js';
import { markLogged } from '../utils/loggedFailure.js';
import { readMetnoNowcast, type MetnoNowcast } from '../utils/metnoNowcast.js';
import { METNO_USER_AGENT, roundCoordinate } from './metno.js';

const METNO_NOWCAST_URL = 'https://api.met.no/weatherapi/nowcast/2.0/complete';

/** Measured 2026-12-27: 2.8 KB for 23 steps, so this is about 23 times the largest answer. */
export const METNO_NOWCAST_MAX_RESPONSE_BYTES = 64 * 1024;

/** The radar is asked first, so its time limit leaves the weather model most of the tool budget (55 s). */
export const METNO_NOWCAST_TIMEOUT_MS = Math.min(CacheConfig.apiTimeoutMs, 8_000);

const CONNECT_MESSAGE = 'Unable to connect to MET Norway radar nowcast';

/** The validator is in the entry and never on the instance (G43). */
interface HeldNowcast {
  /** The whole answer as read. Steps and age are tested by the caller, on each call. */
  nowcast: MetnoNowcast;
  /** `Last-Modified` as served, sent back as `If-Modified-Since`. */
  lastModified?: string;
  /** Epoch ms, local clock. */
  freshUntil: number;
}

/** The part of a failed answer that the shared mapper does not read. */
interface WithHeaders {
  headers?: Record<string, unknown>;
}

export class MetnoNowcastService {
  private client: AxiosInstance;
  private cache: Cache<HeldNowcast>;
  private inFlight = new Map<string, Promise<MetnoNowcast>>();

  constructor() {
    this.cache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      timeout: METNO_NOWCAST_TIMEOUT_MS,
      headers: { Accept: 'application/json', 'User-Agent': METNO_USER_AGENT },
      maxRedirects: 0,
      maxContentLength: METNO_NOWCAST_MAX_RESPONSE_BYTES,
      maxBodyLength: METNO_NOWCAST_MAX_RESPONSE_BYTES,
      // A 304 is the answer to a conditional request, not a failure.
      validateStatus: status => (status >= 200 && status < 300) || status === 304,
      adapter: withRequestDeadline()
    });
  }

  /** The radar nowcast at a point, whole: the caller drops ended steps and tests the age (`selectNowcastSteps`). */
  async getNowcast(latitude: number, longitude: number): Promise<MetnoNowcast> {
    // One rounded pair for the request and the key. More than 4 decimals gets a 403.
    const lat = roundCoordinate(latitude);
    const lon = roundCoordinate(longitude);
    const cacheKey = Cache.generateKey('metno-nowcast', lat, lon);

    // Not gated on `CacheConfig.enabled`: the terms limit how soon a request may be repeated (G169).
    const held = this.cache.get(cacheKey);
    if (held && Date.now() < held.freshUntil) {
      return held.nowcast;
    }

    return sharedPull(
      this.inFlight,
      cacheKey,
      // With caching off an answer that is no longer fresh is not used at all, not even to ask.
      () => this.pull(cacheKey, lat, lon, CacheConfig.enabled ? held : undefined),
      () => this.failRequest(budgetTimeoutError())
    );
  }

  /**
   * One round trip. `held` is an answer that is no longer fresh; it is used only when a 304 confirms it, and a
   * 304 confirms it only as the answer to a request that sent its `Last-Modified`.
   */
  private async pull(cacheKey: string, lat: number, lon: number, held: HeldNowcast | undefined): Promise<MetnoNowcast> {
    const validator = held?.lastModified;
    let response;
    try {
      response = await this.client.get<MetnoNowcastResponse>(METNO_NOWCAST_URL, {
        params: { lat, lon },
        ...(validator ? { headers: { 'If-Modified-Since': validator } } : {})
      });
    } catch (error) {
      if (isOutsideArea(error)) {
        return this.store(cacheKey, { nowcast: { status: 'no-coverage' } }, undefined);
      }
      this.failRequest(error);
    }

    if (response.status === 304) {
      if (held && validator) {
        return this.store(cacheKey, held, response.headers);
      }
      // Nothing was asked about a held answer, so a 304 has nothing in it.
      return this.failUnreadable(response.status);
    }
    if (response.status === 203) {
      logger.warn('MET Norway radar nowcast answered from a deprecated version', { service: 'MetNoNowcast', status: 203 });
    }

    let nowcast: MetnoNowcast;
    try {
      nowcast = readMetnoNowcast(response.data);
    } catch {
      return this.failUnreadable(response.status);
    }
    const lastModified: unknown = response.headers?.['last-modified'];
    return this.store(
      cacheKey,
      { nowcast, ...(typeof lastModified === 'string' ? { lastModified } : {}) },
      response.headers
    );
  }

  /**
   * Keep an answer that MET Norway has just sent or confirmed. With caching off it is kept only as long as it is
   * fresh. The cap keeps a wrong header from holding a nowcast for hours.
   */
  private store(
    cacheKey: string,
    answer: Pick<HeldNowcast, 'nowcast' | 'lastModified'>,
    headers: Record<string, unknown> | undefined
  ): MetnoNowcast {
    const now = Date.now();
    const freshMs = Math.min(
      expiresLifetimeMs(headers?.expires, headers?.date, now) || CacheConfig.ttl.metnoNowcastDefault,
      CacheConfig.ttl.metnoNowcastFreshMax
    );
    const ttlMs = CacheConfig.enabled ? CacheConfig.ttl.metnoNowcast : freshMs;
    this.cache.set(
      cacheKey,
      { nowcast: answer.nowcast, lastModified: answer.lastModified, freshUntil: now + freshMs },
      ttlMs
    );
    return answer.nowcast;
  }

  /** Log a failure once with status and code only, and mark the thrown error as logged. */
  private fail(status: number | undefined, code: string | undefined, error: Error): never {
    logger.warn('MET Norway radar nowcast request failed', {
      service: 'MetNoNowcast',
      ...(status !== undefined ? { status } : {}),
      ...(code !== undefined ? { code } : {}),
      // How MET Norway answers a client that breaks its terms or its limit. Never retried.
      ...(status === 403 ? { securityEvent: true } : {})
    });
    markLogged(error);
    throw error;
  }

  private failUnreadable(status: number): never {
    return this.fail(status, 'UNUSABLE_BODY', new Error('MET Norway radar nowcast answer is not usable'));
  }

  private failRequest(error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    if (failure?.response && isRefusedTunnel(failure.response)) {
      // A proxy's refusal says nothing about MET Norway (G266): a connection failure, with no status.
      return this.fail(undefined, 'PROXY_REFUSED', new Error(CONNECT_MESSAGE));
    }
    return this.fail(
      failure?.response?.status,
      failure?.code,
      mapRequestFailure(error, {
        tooLarge: 'MET Norway radar nowcast response too large',
        timedOut: 'MET Norway radar nowcast request timed out',
        connect: CONNECT_MESSAGE,
        unexpected: 'MET Norway radar nowcast request failed',
        status: code =>
          code === 429
            ? 'MET Norway radar nowcast rate limit exceeded'
            : `MET Norway radar nowcast is not available (status ${code})`
      })
    );
  }
}

/** True for MET Norway's own 422 for a point outside the product's area. */
function isOutsideArea(error: unknown): boolean {
  const response = isAxiosLikeError(error) ? error.response : undefined;
  if (response?.status !== 422 || isRefusedTunnel(response)) return false;
  const errorClass = (response as WithHeaders).headers?.['x-errorclass'];
  return typeof errorClass === 'string' && errorClass.toLowerCase() === 'outsidegeographicarea';
}
