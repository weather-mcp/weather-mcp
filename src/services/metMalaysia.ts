/**
 * Service for MET Malaysia's district forecasts on data.gov.my: the whole national list in one
 * JSON request (about 1,200 rows, seven days for each of 168 districts).
 *
 * **Garnish, not contract.** The section is an addition to the model forecast, so a failure here
 * never fails the tool call. This service throws a fixed message and logs once; the section
 * decides to omit itself. No retry, a 429 included.
 *
 * **Three-layer split.** This module fetches. `src/utils/malaysiaForecast.ts` builds the request
 * parameters, parses the body and owns the constants and the unusable-response text. The parse
 * runs before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** The parsed national list is cached whole under one key. No date choice or clock is
 * stored: the caller picks the days against its own clock. Reads and writes both follow
 * `CacheConfig.enabled`. A failure is never cached.
 *
 * The method takes no argument, so no coordinate or district can be sent. No message or log
 * argument carries a URL, a host or a district name; logs carry `{ status, code }` only.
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
  MALAYSIA_MAX_RESPONSE_BYTES,
  MALAYSIA_UNUSABLE_MESSAGE,
  malaysiaForecastParams,
  parseMalaysiaForecast,
  type MalaysiaForecastRow
} from '../utils/malaysiaForecast.js';

/** Base URL of the data.gov.my open API. */
const MET_MALAYSIA_BASE_URL = 'https://api.data.gov.my';

/** The forecast path on that host. The final slash is part of the path: without it the host redirects. */
const MET_MALAYSIA_PATH = '/weather/forecast/';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const MET_MALAYSIA_REQUEST_TIMEOUT_MS = 6_000;

export interface MetMalaysiaServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class MetMalaysiaService {
  private client: AxiosInstance;
  private cache: Cache<MalaysiaForecastRow[]>;
  private baseUrl: string;
  /** Concurrent same-key pulls join one promise through `sharedPull` only. */
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: MetMalaysiaServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, MET_MALAYSIA_REQUEST_TIMEOUT_MS),
      baseUrl = MET_MALAYSIA_BASE_URL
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
      maxContentLength: MALAYSIA_MAX_RESPONSE_BYTES,
      maxBodyLength: MALAYSIA_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never a URL, a body or a raw axios error. */
  private toMalaysiaError(error: unknown): Error {
    return mapRequestFailure(error, {
      tooLarge: 'MET Malaysia response too large',
      status: (s) => {
        if (s === 429) {
          return 'MET Malaysia rate limit exceeded';
        }
        if (s >= 500) {
          return `MET Malaysia server error (status ${s})`;
        }
        return `MET Malaysia returned status ${s}`;
      },
      timedOut: 'MET Malaysia request timed out',
      connect: 'Unable to connect to MET Malaysia',
      unexpected: 'Unknown error occurred while contacting MET Malaysia'
    });
  }

  /** Log a failure once with status and code only, and mark the thrown error as logged. */
  private fail(operation: string, error: unknown, mapped: Error, codeOverride?: string): never {
    const status = isAxiosLikeError(error) ? error.response?.status : undefined;
    const code = codeOverride ?? (isAxiosLikeError(error) ? error.code : undefined);
    logger.warn('MET Malaysia request failed', {
      service: 'MetMalaysia',
      operation,
      status,
      code
    });
    markLogged(mapped);
    throw mapped;
  }

  private failRequest(operation: string, error: unknown): never {
    return this.fail(operation, error, this.toMalaysiaError(error));
  }

  /** A 200 answer that is not a usable forecast list. Logged once, never cached. */
  private failUnusable(operation: string, status: number | undefined): never {
    return this.fail(
      operation,
      { response: status === undefined ? undefined : { status } },
      new Error(MALAYSIA_UNUSABLE_MESSAGE),
      'UNUSABLE_BODY'
    );
  }

  private async request(): Promise<MalaysiaForecastRow[]> {
    let response;
    try {
      response = await this.client.get<unknown>(`${this.baseUrl}${MET_MALAYSIA_PATH}`, {
        params: malaysiaForecastParams()
      });
    } catch (error) {
      this.failRequest('getDistrictForecasts', error);
    }

    // The parse sits outside the request's try, so it is never mapped as a transport failure.
    // An empty body arrives as '' (G111) and is refused by the parser.
    let rows: MalaysiaForecastRow[];
    try {
      rows = parseMalaysiaForecast(response.data);
    } catch {
      this.failUnusable('getDistrictForecasts', response.status);
    }
    return rows;
  }

  /**
   * The parsed national forecast list, as the upstream published it. Cached whole under one key;
   * a failure is not. The caller picks its district and days against its own clock.
   */
  async getDistrictForecasts(): Promise<MalaysiaForecastRow[]> {
    const entry = Cache.generateKey('met-malaysia-forecast');

    const cached = CacheConfig.enabled ? this.cache.get(entry) : undefined;
    if (cached !== undefined) {
      return cached;
    }

    return sharedPull(
      this.inFlight,
      entry,
      async () => {
        const rows = await this.request();
        if (CacheConfig.enabled) {
          this.cache.set(entry, rows, CacheConfig.ttl.malaysiaForecast);
        }
        return rows;
      },
      () => this.failRequest('getDistrictForecasts', budgetTimeoutError())
    );
  }
}
