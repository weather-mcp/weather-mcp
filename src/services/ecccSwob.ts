/**
 * Service for ECCC's real-time surface weather observations (SWOB) on the MSC GeoMet OGC API:
 * the hourly station rows inside a box around one 2 dp point, one JSON request.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure
 * here never fails the tool call. This service throws a fixed message and logs once; the
 * section decides to omit itself. No retry.
 *
 * **Three-layer split.** This module fetches. `src/utils/swobReadings.ts` builds the request
 * parameters, parses the body and owns the constants and the unusable-response text. The parse
 * runs before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** The parsed rows are cached under the 2 dp point, an empty list included (a point
 * with no station is a real answer). No age, choice or clock is stored: the caller judges age
 * and picks the station against its own clock. Reads and writes both follow
 * `CacheConfig.enabled`. A failure is never cached.
 *
 * No message or log argument carries a URL, a coordinate or a station name; logs carry
 * `{ status, code }` only.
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
  SWOB_MAX_RESPONSE_BYTES,
  SWOB_UNUSABLE_MESSAGE,
  parseSwobRows,
  swobPoint,
  swobRequestParams,
  type SwobRow
} from '../utils/swobReadings.js';

/** Base URL of the MSC GeoMet OGC API. */
const SWOB_BASE_URL = 'https://api.weather.gc.ca';

/** The observation collection's item path on that host. */
const SWOB_PATH = '/collections/swob-realtime/items';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const SWOB_REQUEST_TIMEOUT_MS = 5_000;

export interface EcccSwobServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class EcccSwobService {
  private client: AxiosInstance;
  private cache: Cache<SwobRow[]>;
  private baseUrl: string;
  /** Concurrent same-key pulls join one promise through `sharedPull` only. */
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: EcccSwobServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, SWOB_REQUEST_TIMEOUT_MS),
      baseUrl = SWOB_BASE_URL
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
      maxContentLength: SWOB_MAX_RESPONSE_BYTES,
      maxBodyLength: SWOB_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never a URL, a body or a raw axios error. */
  private toSwobError(error: unknown): Error {
    return mapRequestFailure(error, {
      tooLarge: 'ECCC station readings response too large',
      status: (s) => {
        if (s === 429) {
          return 'ECCC station readings rate limit exceeded';
        }
        if (s >= 500) {
          return `ECCC station readings server error (status ${s})`;
        }
        return `ECCC station readings returned status ${s}`;
      },
      timedOut: 'ECCC station readings request timed out',
      connect: 'Unable to connect to the ECCC station readings API',
      unexpected: 'Unknown error occurred while contacting the ECCC station readings API'
    });
  }

  /** Log a failure once with status and code only, and mark the thrown error as logged. */
  private fail(operation: string, error: unknown, mapped: Error, codeOverride?: string): never {
    const status = isAxiosLikeError(error) ? error.response?.status : undefined;
    const code = codeOverride ?? (isAxiosLikeError(error) ? error.code : undefined);
    logger.warn('ECCC station readings request failed', {
      service: 'EcccSwob',
      operation,
      status,
      code
    });
    markLogged(mapped);
    throw mapped;
  }

  private failRequest(operation: string, error: unknown): never {
    return this.fail(operation, error, this.toSwobError(error));
  }

  /** A 200 answer that is not a usable observation list. Logged once, never cached. */
  private failUnusable(operation: string, status: number | undefined): never {
    return this.fail(
      operation,
      { response: status === undefined ? undefined : { status } },
      new Error(SWOB_UNUSABLE_MESSAGE),
      'UNUSABLE_BODY'
    );
  }

  private async request(latitude: number, longitude: number): Promise<SwobRow[]> {
    const point = swobPoint(latitude, longitude);
    let response;
    try {
      // The window start is the clock at send time; it is never part of the cache key.
      response = await this.client.get<unknown>(`${this.baseUrl}${SWOB_PATH}`, {
        params: swobRequestParams(point, Date.now())
      });
    } catch (error) {
      this.failRequest('getReadingsNear', error);
    }

    // The parse sits outside the request's try, so it is never mapped as a transport failure.
    // An empty body arrives as '' (G111) and is refused by the parser.
    let rows: SwobRow[];
    try {
      rows = parseSwobRows(response.data);
    } catch {
      this.failUnusable('getReadingsNear', response.status);
    }
    return rows;
  }

  /**
   * The parsed hourly rows near one point (2 dp), as the upstream published them. Every parsed
   * list is cached, `[]` included; a failure is not.
   */
  async getReadingsNear(latitude: number, longitude: number): Promise<SwobRow[]> {
    const point = swobPoint(latitude, longitude);
    // The parts are two numbers: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('eccc-swob', point.latitude, point.longitude);

    const cached = CacheConfig.enabled ? this.cache.get(entry) : undefined;
    if (cached !== undefined) {
      return cached;
    }

    return sharedPull(
      this.inFlight,
      entry,
      async () => {
        const rows = await this.request(latitude, longitude);
        if (CacheConfig.enabled) {
          this.cache.set(entry, rows, CacheConfig.ttl.swobReadings);
        }
        return rows;
      },
      () => this.failRequest('getReadingsNear', budgetTimeoutError())
    );
  }
}
