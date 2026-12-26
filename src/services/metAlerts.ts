/**
 * Service for MET Norway's keyless MetAlerts 2.0 list, published under CC BY 4.0. `get_alerts` reads it
 * for Svalbard and Jan Mayen, which the MeteoAlarm feed for Norway does not cover, and on the mainland beside
 * that feed, which can lack a warning that MET Norway issued.
 *
 * **Contract.** A failure is an error with a fixed text that says it is no all-clear and where to look.
 * It is never an empty list, never cached, and never answered from an older list. There is no retry here.
 *
 * **One national list, no coordinate sent.** It is asked whole and matched to the point on this computer
 * (`src/utils/metAlertsMatch.ts`), so one held list serves every point.
 *
 * **Terms** (read 2026-12-25), as for `metno.ts`: an identifying User-Agent with a contact link, no repeat
 * before `Expires`, conditional requests. So a list is held for 5 minutes, or until a later `Expires`, 30
 * minutes at most, with CACHE_ENABLED=false too. After that it is asked with `If-Modified-Since`.
 *
 * Seen 2026-12-25: `Expires` 50 seconds to 2 minutes after `Date`, no `ETag`, and a `Last-Modified` that
 * is the time at which the list was made, so a conditional request mostly gets a 200.
 */

import axios, { AxiosInstance } from 'axios';
import type { MetAlertsResponse } from '../types/metAlerts.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { expiresLifetimeMs } from '../utils/httpDate.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isAxiosLikeError, mapRequestFailure } from '../utils/fixedTextErrorMapper.js';
import { METALERTS_MAX_FEATURES, readMetAlerts, type MetAlertsList } from '../utils/metAlertsMatch.js';
import { YR_WARNINGS } from '../utils/meteoAlarmArea.js';
import { METNO_USER_AGENT } from './metno.js';

const METALERTS_URL = 'https://api.met.no/weatherapi/metalerts/2.0/current.json';

/**
 * Measured 2026-12-25: 41 KB for the list that is read, so this is about 100 times that. The largest list
 * the service publishes, with 30 days of warnings, was 1.25 MB.
 */
export const METALERTS_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** The validator is in the entry and never on the instance (G43). */
interface HeldList {
  list: MetAlertsList;
  /** `Last-Modified` as served, sent back as `If-Modified-Since`. */
  lastModified?: string;
  /** Epoch ms, local clock. */
  freshUntil: number;
}

export interface MetAlertsServiceConfig {
  timeout?: number;
  /** Injectable clock for the freshness test. */
  now?: () => number;
}

type FailureReason = 'timed out' | 'could not connect' | 'too large' | 'rate limit' | 'not available' | 'unreadable answer';

function failureText(reason: FailureReason): string {
  return `MET Norway's warning list could not be read (${reason}). This is not an all-clear. Official warnings: ${YR_WARNINGS}`;
}

export class MetAlertsService {
  private client: AxiosInstance;
  private cache: Cache<HeldList>;
  private inFlight = new Map<string, Promise<MetAlertsList>>();
  private now: () => number;

  constructor(config: MetAlertsServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, now = () => Date.now() } = config;

    this.now = now;
    this.cache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      timeout,
      headers: { Accept: 'application/json', 'User-Agent': METNO_USER_AGENT },
      maxRedirects: 0,
      maxContentLength: METALERTS_MAX_RESPONSE_BYTES,
      maxBodyLength: METALERTS_MAX_RESPONSE_BYTES,
      // A 304 is the answer to a conditional request, not a failure.
      validateStatus: status => (status >= 200 && status < 300) || status === 304,
      adapter: withRequestDeadline()
    });
  }

  /** Every warning in MET Norway's present list, for the whole country and its sea areas. */
  async getWarnings(): Promise<MetAlertsList> {
    const cacheKey = Cache.generateKey('metalerts', 'current', 'en');

    // Not gated on `CacheConfig.enabled`: the terms limit how soon a request may be repeated.
    const held = this.cache.get(cacheKey);
    if (held && this.now() < held.freshUntil) {
      return held.list;
    }

    return sharedPull(
      this.inFlight,
      cacheKey,
      // With caching off a list that is no longer fresh is not used at all, not even to ask (G169).
      () => this.pull(cacheKey, CacheConfig.enabled ? held : undefined),
      () => this.failRequest(budgetTimeoutError())
    );
  }

  /**
   * One round trip. `held` is a list that is no longer fresh; it is used only when a 304 confirms it, and a
   * 304 confirms it only as the answer to a request that sent its `Last-Modified`.
   */
  private async pull(cacheKey: string, held: HeldList | undefined): Promise<MetAlertsList> {
    const validator = held?.lastModified;
    let response;
    try {
      response = await this.client.get<MetAlertsResponse>(METALERTS_URL, {
        params: { lang: 'en' },
        ...(validator ? { headers: { 'If-Modified-Since': validator } } : {})
      });
    } catch (error) {
      this.failRequest(error);
    }

    if (response.status === 304 && held && validator) {
      return this.store(cacheKey, held, response.headers);
    }

    // Any other 304 says nothing about a list and has none in it, so it is an unreadable answer.
    const list = response.status === 304 ? undefined : readMetAlerts(response.data);
    if (list === undefined) {
      logger.warn('MET Norway warning list not usable', { service: 'MetAlerts', status: response.status });
      throw new Error(failureText('unreadable answer'));
    }
    if (list.trimmed) {
      logger.warn('MET Norway warning list exceeds max entries', {
        service: 'MetAlerts',
        maxEntries: METALERTS_MAX_FEATURES,
        securityEvent: true
      });
    }
    const lastModified: unknown = response.headers?.['last-modified'];
    return this.store(
      cacheKey,
      { list, ...(typeof lastModified === 'string' ? { lastModified } : {}) },
      response.headers
    );
  }

  /**
   * Keep a list that MET Norway has just sent or confirmed. With caching off it is kept only as long as
   * it is fresh. The cap keeps a wrong header from holding a warning list for hours.
   */
  private store(
    cacheKey: string,
    answer: Pick<HeldList, 'list' | 'lastModified'>,
    headers: Record<string, unknown> | undefined
  ): MetAlertsList {
    const now = this.now();
    const freshMs = Math.min(
      Math.max(CacheConfig.ttl.alerts, expiresLifetimeMs(headers?.expires, headers?.date, now)),
      CacheConfig.ttl.metAlertsFreshMax
    );
    const ttlMs = CacheConfig.enabled ? CacheConfig.ttl.metAlerts : freshMs;
    this.cache.set(cacheKey, { list: answer.list, lastModified: answer.lastModified, freshUntil: now + freshMs }, ttlMs);
    return answer.list;
  }

  /** Log status and code only, and answer with the fixed text. */
  private failRequest(error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    const status = failure?.response?.status;
    logger.warn('MET Norway warning list request failed', {
      service: 'MetAlerts',
      ...(status !== undefined ? { status } : {}),
      ...(failure?.code !== undefined ? { code: failure.code } : {}),
      // How MET Norway answers a client that breaks its terms or its limit.
      ...(status === 403 ? { securityEvent: true } : {})
    });
    throw mapRequestFailure(error, {
      tooLarge: failureText('too large'),
      timedOut: failureText('timed out'),
      connect: failureText('could not connect'),
      unexpected: failureText('not available'),
      status: code => failureText(code === 429 ? 'rate limit' : 'not available')
    });
  }
}
