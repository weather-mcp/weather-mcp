/**
 * Service for the keyless IMOS / AODN wave buoy layer (Australian Ocean Data Network GeoServer
 * WFS): the national last-7-hours wave readings, one JSON request.
 *
 * **Garnish, not contract.** The part is an addition to the primary answer, so a failure here
 * never fails the tool call. This service throws a fixed message and logs once; the section
 * decides what to say. No retry.
 *
 * **Three-layer split.** This module fetches. `src/utils/imosBuoys.ts` builds the request
 * parameters, parses the body, selects the nearest buoy and owns the constants and the
 * unusable-response text. The parse runs before the cache write, so an unusable answer is never
 * cached.
 *
 * **Cache.** The national parsed rows sit under one key that holds no clock and no place. Each
 * row keeps its own instant; age, staleness and the choice of buoy are computed by the caller on
 * every call. Reads and writes both follow `CacheConfig.enabled`. A failure is never cached.
 *
 * No message or log argument carries a URL, a coordinate, a site or an operator; logs carry
 * `{ service, status, code }` only (and `securityEvent` for a body over the row cap).
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { markLogged } from '../utils/loggedFailure.js';
import { getUserAgent } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isAxiosLikeError, mapRequestFailure } from '../utils/fixedTextErrorMapper.js';
import {
  IMOS_MAX_RESPONSE_BYTES,
  IMOS_MAX_ROWS,
  IMOS_UNUSABLE_MESSAGE,
  imosRequestParams,
  parseImosWaves,
  type ImosWaveRow
} from '../utils/imosBuoys.js';

/** Base URL of the AODN GeoServer. */
const IMOS_BASE_URL = 'https://geoserver-123.aodn.org.au';

/** The WFS path on that host. */
const IMOS_PATH = '/geoserver/aodn/ows';

/**
 * Per-request cap, applied as the smaller of this and the client timeout. The server usually answers
 * in 3 to 4 s but at times takes over 10 s to its first byte (4 of 25 requests on 2026-12-12, the
 * longest complete answer 12.5 s), so a 10 s cap stated failures on a working feed. On 2026-12-26 it was
 * slower: 24 requests, median 5.4 s, longest complete answer 24.7 s, one with no byte after 60 s. The
 * section stops its wait at 20 s, and the request goes on to fill the cache. This cap equals the
 * default client timeout, so it binds only when an operator raised that one (G224).
 */
export const IMOS_REQUEST_TIMEOUT_MS = 30_000;

export interface ImosServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

/** True when a 200 body is a feature list over the row cap (the one unusable body that is also a security event). */
function isOverRowCap(body: unknown): boolean {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
  const features = (body as Record<string, unknown>)['features'];
  return Array.isArray(features) && features.length > IMOS_MAX_ROWS;
}

export class ImosService {
  private client: AxiosInstance;
  private cache: Cache<ImosWaveRow[]>;
  private baseUrl: string;
  /** Concurrent same-key pulls join one promise through `sharedPull` only. */
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: ImosServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, IMOS_REQUEST_TIMEOUT_MS),
      baseUrl = IMOS_BASE_URL
    } = config;

    this.baseUrl = baseUrl;
    this.cache = new Cache(CacheConfig.maxSize);

    this.client = axios.create({
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: IMOS_MAX_RESPONSE_BYTES,
      maxBodyLength: IMOS_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never a URL, a body or a raw axios error. */
  private toImosError(error: unknown): Error {
    return mapRequestFailure(error, {
      tooLarge: 'IMOS wave buoy response too large',
      status: (s) => {
        if (s === 429) {
          return 'IMOS wave buoy rate limit exceeded';
        }
        if (s >= 500) {
          return `IMOS wave buoy server error (status ${s})`;
        }
        return `IMOS wave buoy service returned status ${s}`;
      },
      timedOut: 'IMOS wave buoy request timed out',
      connect: 'Unable to connect to the IMOS wave buoy service',
      unexpected: 'Unknown error occurred while contacting the IMOS wave buoy service'
    });
  }

  /** Log a failure once with status and code only, and mark the thrown error as logged. */
  private fail(
    operation: string,
    error: unknown,
    mapped: Error,
    codeOverride?: string,
    securityEvent = false
  ): never {
    const status = isAxiosLikeError(error) ? error.response?.status : undefined;
    const code = codeOverride ?? (isAxiosLikeError(error) ? error.code : undefined);
    const fields: Record<string, unknown> = { service: 'IMOS', operation, status, code };
    if (securityEvent) {
      fields['securityEvent'] = true;
    }
    logger.warn('IMOS wave buoy request failed', fields);
    markLogged(mapped);
    throw mapped;
  }

  private failRequest(operation: string, error: unknown): never {
    return this.fail(operation, error, this.toImosError(error));
  }

  /** A 200 answer that is not a usable wave list. Logged once, never cached. */
  private failUnusable(operation: string, status: number | undefined, overCap: boolean): never {
    return this.fail(
      operation,
      { response: status === undefined ? undefined : { status } },
      new Error(IMOS_UNUSABLE_MESSAGE),
      'UNUSABLE_BODY',
      overCap
    );
  }

  private async request(nowMs: number): Promise<ImosWaveRow[]> {
    let response;
    try {
      response = await this.client.get<unknown>(`${this.baseUrl}${IMOS_PATH}`, {
        params: imosRequestParams(nowMs)
      });
    } catch (error) {
      this.failRequest('getRecentWaves', error);
    }

    // The parse sits outside the request's try, so it is never mapped as a transport failure.
    // An empty body arrives as '' (G111) and an XML exception report as a string; the parser refuses both.
    let rows: ImosWaveRow[];
    try {
      rows = parseImosWaves(response.data);
    } catch {
      this.failUnusable('getRecentWaves', response.status, isOverRowCap(response.data));
    }
    return rows;
  }

  /**
   * Every kept wave row of the last 7 hours, nationally, with each row's own instant. `nowMs`
   * only shapes the request window; it is not part of the cache key, so the caller judges age
   * and staleness against its own clock. A failure is not cached.
   */
  async getRecentWaves(nowMs: number): Promise<ImosWaveRow[]> {
    const entry = Cache.generateKey('imos', 'recent-waves');

    const cached = CacheConfig.enabled ? this.cache.get(entry) : undefined;
    if (cached !== undefined) {
      return cached;
    }

    return sharedPull(
      this.inFlight,
      entry,
      async () => {
        const rows = await this.request(nowMs);
        if (CacheConfig.enabled) {
          this.cache.set(entry, rows, CacheConfig.ttl.imosWaveBuoys);
        }
        return rows;
      },
      () => this.failRequest('getRecentWaves', budgetTimeoutError())
    );
  }
}
