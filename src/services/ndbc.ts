/**
 * Service for NOAA NDBC buoy and coastal-station observations: the one
 * `latest_obs.txt` file, the newest row of every reporting station.
 *
 * Keyless. Stated garnish for `get_marine_conditions`: one request per call, no
 * retry, and every failure is a fixed plain `Error` that names no URL, no
 * station id, no coordinate and no axios text. Logs carry `{ service, status,
 * code }` only, through `logger.warn`.
 *
 * - The parsed rows are cached whole for the file's own `max-age` (10 min).
 *   Staleness is never baked into the cached value: the pure selector
 *   (`selectNearestBuoy`, `src/utils/buoyObs.ts`) applies `now` on every call
 *   (G7, G72).
 * - Any non-2xx is a failure, never zero rows: a bad path answers a 404 HTML
 *   page (G4). A 200 body with no `#STN` header, or with data lines and no
 *   usable row, is refused by the parser outside the request `catch`, so it
 *   keeps its own fixed text and is never cached.
 * - A trimmed row set logs a `securityEvent` warn, is returned with
 *   `trimmed: true` and is not cached (G8: the caller renders the part failed).
 * - `CACHE_ENABLED` gates every read and every write (G169); concurrent pulls
 *   share one request either way (G185).
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { VERSION } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import {
  NDBC_MAX_RESPONSE_BYTES,
  NDBC_MAX_ROWS,
  parseLatestObs,
  type LatestObs,
} from '../utils/buoyObs.js';

export interface NdbcServiceConfig {
  timeout?: number;
}

const NDBC_USER_AGENT = `weather-mcp/${VERSION} (+https://github.com/weather-mcp/weather-mcp)`;
const LATEST_OBS_PATH = '/data/latest_obs/latest_obs.txt';

/** Minimal structural shape of an axios-style error, checked without `any`. */
interface AxiosLikeError {
  response?: { status: number };
  code?: string;
  message?: string;
}

function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

export class NdbcService {
  private client: AxiosInstance;
  private cache: Cache<LatestObs>;
  private inFlight = new Map<string, Promise<LatestObs>>();

  constructor(config: NdbcServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;
    this.cache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      baseURL: 'https://www.ndbc.noaa.gov',
      timeout,
      responseType: 'text',
      headers: {
        Accept: 'text/plain',
        'User-Agent': NDBC_USER_AGENT,
      },
      // A 3xx is an error and is never followed.
      maxRedirects: 0,
      maxContentLength: NDBC_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });
  }

  /** Map a request failure to a fixed message. Never includes a URL, a body or axios text. */
  private toNdbcError(error: unknown): Error {
    if (isAxiosLikeError(error)) {
      // Checked before the `response` branch: an oversize rejection carries no `response`.
      if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
        return new Error('NDBC response too large');
      }
      if (error.response) {
        const status = error.response.status;
        if (status >= 300 && status < 400) {
          return new Error('NDBC redirected');
        }
        return new Error('NDBC is not available');
      }
      if (
        error.code === 'ECONNABORTED' ||
        error.code === 'ETIMEDOUT' ||
        error.code === 'ERR_CANCELED'
      ) {
        return new Error('NDBC request timed out');
      }
      if (isConnectionFailureCode(error.code)) {
        return new Error('Unable to connect to NDBC');
      }
    }
    return new Error('NDBC is not available');
  }

  /** One GET, no retry. Any non-2xx (a 404 HTML page included) is a failure, never an empty file. */
  private async request(): Promise<unknown> {
    try {
      const response = await this.client.get(LATEST_OBS_PATH);
      return response.data;
    } catch (error) {
      this.failRequest(error);
    }
  }

  /** Log and map a request failure. Shared by the request catch and the spent-budget answer. */
  private failRequest(error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    logger.warn('NDBC request failed', {
      service: 'NDBC',
      status: failure?.response?.status,
      code: failure?.code,
    });
    throw this.toNdbcError(error);
  }

  /**
   * Every reporting station's newest observation, parsed by header name. The rows are returned as
   * published; the caller selects with `now` (`selectNearestBuoy`), so a cached file's age is
   * judged per call.
   */
  async getLatestObservations(): Promise<LatestObs> {
    const cacheKey = Cache.generateKey('ndbc', 'latest');
    const cached = CacheConfig.enabled ? this.cache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.inFlight,
      cacheKey,
      () =>
        (async (): Promise<LatestObs> => {
        const body = await this.request();
        // Outside the request `catch`: a refused body keeps the parser's fixed text and is never cached.
        // A non-string body cannot come from `responseType: 'text'`; if one arrives it is refused as `''`.
        const obs = parseLatestObs(typeof body === 'string' ? body : '');
        if (obs.trimmed) {
          // G8: the pure parser detects the trim; the service is where it is logged.
          logger.warn('NDBC latest observations trimmed to the row cap', {
            service: 'NDBC',
            maxRows: NDBC_MAX_ROWS,
            securityEvent: true,
          });
          return obs;
        }
        if (CacheConfig.enabled) {
          this.cache.set(cacheKey, obs, CacheConfig.ttl.ndbcLatestObs);
        }
        return obs;
      })(),
      () => this.failRequest(budgetTimeoutError())
    );
  }
}
