/**
 * Service for the NOAA Climate Prediction Center ENSO diagnostic discussion page,
 * https://www.cpc.ncep.noaa.gov/products/analysis_monitoring/enso_advisory/ensodisc.shtml
 *
 * Keyless, and a garnish for `get_forecast` `granularity: "seasonal"`: one request, no
 * retry, no request spacer, and every failure is a fixed plain `Error` that names neither
 * a URL nor axios text. The page measured about 13 KB (2026-11-30); the cap is
 * `CPC_MAX_RESPONSE_BYTES` (256 KiB).
 *
 * The raw page text is cached whole (G6) and parsed at read time by `utils/ensoStatus.ts`.
 * `CACHE_ENABLED` gates both the read and the write (G169); same-key concurrent pulls
 * share one request either way (G185). An empty body is refused before it is cached.
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { markLogged } from '../utils/loggedFailure.js';
import { getUserAgent } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { CPC_MAX_RESPONSE_BYTES } from '../utils/ensoStatus.js';

const ENSO_PAGE_PATH = '/products/analysis_monitoring/enso_advisory/ensodisc.shtml';

export interface CpcServiceConfig {
  timeout?: number;
}

/** Minimal structural shape of an axios-style error, checked without `any`. */
interface AxiosLikeError {
  response?: { status: number };
  code?: string;
  message?: string;
}

function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

export class CpcService {
  private client: AxiosInstance;
  private cache: Cache<string>;
  private inFlight = new Map<string, Promise<string>>();

  constructor(config: CpcServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;
    this.cache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      baseURL: 'https://www.cpc.ncep.noaa.gov',
      timeout,
      headers: {
        Accept: 'text/html, */*;q=0.5',
        'User-Agent': getUserAgent()
      },
      responseType: 'text',
      // A 3xx is an error and is never followed.
      maxRedirects: 0,
      maxContentLength: CPC_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never includes a URL, a body, or axios text. */
  private toCpcError(error: unknown): Error {
    if (isAxiosLikeError(error)) {
      // Checked before the `response` branch: an oversize rejection carries no `response`.
      if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
        return new Error('CPC ENSO page response too large');
      }
      if (error.response) {
        const status = error.response.status;
        if (status >= 300 && status < 400) {
          return new Error('CPC ENSO page redirected');
        }
        return new Error(`CPC ENSO page returned status ${status}`);
      }
      // G138: timeouts first, then the connection-failure codes.
      if (
        error.code === 'ECONNABORTED' ||
        error.code === 'ETIMEDOUT' ||
        error.code === 'ERR_CANCELED'
      ) {
        return new Error('CPC ENSO page request timed out');
      }
      if (isConnectionFailureCode(error.code)) {
        return new Error('Unable to connect to the CPC');
      }
    }
    return new Error('CPC ENSO page unreachable');
  }

  /** Log, map and mark a request failure. Shared by the request catch and the spent-budget answer. */
  private failRequest(error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    // The Error slot stays empty: an axios error carries the URL and the body.
    logger.warn('CPC ENSO page request failed', {
      service: 'CPC',
      status: failure?.response?.status,
      code: failure?.code
    });
    const mapped = this.toCpcError(error);
    markLogged(mapped);
    throw mapped;
  }

  private async request(): Promise<string> {
    let data: unknown;
    try {
      const response = await this.client.get(ENSO_PAGE_PATH);
      data = response.data;
    } catch (error) {
      this.failRequest(error);
    }
    // G111: axios hands an empty body over as '', not null.
    if (typeof data !== 'string' || data === '') {
      logger.warn('CPC ENSO page request failed', { service: 'CPC', status: 200, code: 'EMPTY' });
      const empty = new Error('CPC ENSO page was empty');
      markLogged(empty);
      throw empty;
    }
    return data;
  }

  /** The raw page text. One request, no retry; an empty or failed pull is never cached. */
  async getEnsoDiscussionPage(): Promise<string> {
    const cacheKey = Cache.generateKey('cpc-enso-page');
    const cached = CacheConfig.enabled ? this.cache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.inFlight,
      cacheKey,
      () =>
        (async (): Promise<string> => {
          const body = await this.request();
          if (CacheConfig.enabled) {
            this.cache.set(cacheKey, body, CacheConfig.ttl.ensoStatus);
          }
          return body;
        })(),
      () => this.failRequest(budgetTimeoutError())
    );
  }
}
