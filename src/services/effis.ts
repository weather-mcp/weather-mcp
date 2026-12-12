/**
 * Service for the keyless Copernicus EFFIS fire danger forecast: one Fire Weather Index
 * value for one 2 dp point and one local date, read from the EFFIS WMS `GetFeatureInfo`
 * answer (an HTML table).
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure
 * here never fails the tool call. This service throws a fixed message and logs once; the
 * section decides to omit itself. No retry.
 *
 * **Three-layer split.** This module fetches. `src/utils/effisFireDanger.ts` builds the
 * request parameters, parses the body and owns the constants and the unusable-response text.
 * The parse runs before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** A `value` and a `masked` answer are cached. An `absent` answer (an empty body)
 * is returned and never cached, so a late forecast shows on the next call. Reads and writes
 * both follow `CacheConfig.enabled`.
 *
 * No message or log argument carries a URL, a coordinate, a date or a raw axios error;
 * logs carry `{ status, code }` only.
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
  EFFIS_MAX_RESPONSE_BYTES,
  EFFIS_UNUSABLE_RESPONSE_TEXT,
  effisPoint,
  effisRequestParams,
  parseEffisFireDanger,
  type EffisParsed
} from '../utils/effisFireDanger.js';

/** Base URL of the EFFIS map server. */
const EFFIS_BASE_URL = 'https://maps.effis.emergency.copernicus.eu';

/** The WMS path on that server. */
const EFFIS_PATH = '/gwis';

/** Per-request cap. A stated failure; the measured cold worst case is far below it. */
export const EFFIS_REQUEST_TIMEOUT_MS = 5_000;

export interface EffisServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class EffisService {
  private client: AxiosInstance;
  private cache: Cache<EffisParsed>;
  private baseUrl: string;
  /** Concurrent same-key pulls join one promise through `sharedPull` only. */
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: EffisServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, EFFIS_REQUEST_TIMEOUT_MS),
      baseUrl = EFFIS_BASE_URL
    } = config;

    this.baseUrl = baseUrl;
    this.cache = new Cache(CacheConfig.maxSize);

    this.client = axios.create({
      timeout,
      headers: {
        'Accept': 'text/html',
        'User-Agent': getUserAgent()
      },
      responseType: 'text',
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: EFFIS_MAX_RESPONSE_BYTES,
      maxBodyLength: EFFIS_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never a URL, a body or a raw axios error. */
  private toEffisError(error: unknown): Error {
    return mapRequestFailure(error, {
      tooLarge: 'EFFIS response too large',
      status: (s) => {
        if (s === 429) {
          return 'EFFIS rate limit exceeded';
        }
        if (s >= 500) {
          return `EFFIS server error (status ${s})`;
        }
        return `EFFIS returned status ${s}`;
      },
      timedOut: 'EFFIS request timed out',
      connect: 'Unable to connect to the EFFIS service',
      unexpected: 'Unknown error occurred while contacting the EFFIS service'
    });
  }

  /** Log a failure once with status and code only, and mark the thrown error as logged. */
  private fail(operation: string, error: unknown, mapped: Error, codeOverride?: string): never {
    const status = isAxiosLikeError(error) ? error.response?.status : undefined;
    const code = codeOverride ?? (isAxiosLikeError(error) ? error.code : undefined);
    logger.warn('EFFIS request failed', {
      service: 'EFFIS',
      operation,
      status,
      code
    });
    markLogged(mapped);
    throw mapped;
  }

  private failRequest(operation: string, error: unknown): never {
    return this.fail(operation, error, this.toEffisError(error));
  }

  /** A 200 answer that is not a usable single-day table. Logged once, never cached. */
  private failUnusable(operation: string, status: number | undefined): never {
    return this.fail(
      operation,
      { response: status === undefined ? undefined : { status } },
      new Error(EFFIS_UNUSABLE_RESPONSE_TEXT),
      'UNUSABLE_BODY'
    );
  }

  private async request(
    latitude: number,
    longitude: number,
    date: string
  ): Promise<EffisParsed> {
    const point = effisPoint(latitude, longitude);
    let response;
    try {
      response = await this.client.get<unknown>(`${this.baseUrl}${EFFIS_PATH}`, {
        params: effisRequestParams(point, date)
      });
    } catch (error) {
      this.failRequest('getFireDanger', error);
    }

    // The parse sits outside the request's try, so it is never mapped as a transport failure.
    // An empty body arrives as '' (G111) and parses to `absent`.
    let parsed: EffisParsed;
    try {
      parsed = parseEffisFireDanger(response.data);
    } catch {
      this.failUnusable('getFireDanger', response.status);
    }
    return parsed;
  }

  /**
   * The fire danger for one point and one local date. `value` and `masked` are cached;
   * `absent` is not, and a failure is never cached.
   */
  async getFireDanger(latitude: number, longitude: number, date: string): Promise<EffisParsed> {
    const point = effisPoint(latitude, longitude);
    // The parts are two numbers and an ISO date: no colon in an untrusted string (G5).
    const cacheKey = Cache.generateKey('effis', 'fwi', point.latitude, point.longitude, date);

    const cached = CacheConfig.enabled ? this.cache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }

    return sharedPull(
      this.inFlight,
      cacheKey,
      async () => {
        const parsed = await this.request(latitude, longitude, date);
        if (CacheConfig.enabled && parsed.state !== 'absent') {
          this.cache.set(cacheKey, parsed, CacheConfig.ttl.effisFireDanger);
        }
        return parsed;
      },
      () => this.failRequest('getFireDanger', budgetTimeoutError())
    );
  }
}
