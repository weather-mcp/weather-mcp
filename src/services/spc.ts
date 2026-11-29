/**
 * Service for the NOAA Storm Prediction Center's categorical convective
 * outlook GeoJSON — https://www.spc.noaa.gov/products/outlook/
 *
 * Keyless, one file per day (`day1otlk_cat.lyr.geojson` to day 3). This is
 * garnish for `get_forecast`: one request per file, no retry, and every
 * failure is a fixed plain `Error` that names neither a URL nor axios text.
 *
 * The whole parsed file is cached, never a point's answer (G6): the same
 * file serves every location. `CACHE_ENABLED` gates both the read and the
 * write (G169); same-key concurrent pulls share one request either way.
 * A body that is not a FeatureCollection is refused before it is cached (G4).
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { markLogged } from '../utils/loggedFailure.js';
import { VERSION } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import {
  SPC_MAX_RESPONSE_BYTES,
  parseSpcCategoricalOutlook,
  type SpcDayOutlook
} from '../utils/spcOutlook.js';

export interface SpcServiceConfig {
  timeout?: number;
}

const SPC_USER_AGENT = `weather-mcp/${VERSION} (+https://github.com/weather-mcp/weather-mcp)`;

/** Minimal structural shape of an axios-style error, checked without `any`. */
interface AxiosLikeError {
  response?: { status: number };
  code?: string;
  message?: string;
}

function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

export class SpcService {
  private client: AxiosInstance;
  private cache: Cache<SpcDayOutlook>;
  private inFlight = new Map<string, Promise<SpcDayOutlook>>();

  constructor(config: SpcServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;
    this.cache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      baseURL: 'https://www.spc.noaa.gov',
      timeout,
      headers: {
        Accept: 'application/geo+json, application/json;q=0.9, */*;q=0.5',
        'User-Agent': SPC_USER_AGENT
      },
      // A 3xx is an error and is never followed.
      maxRedirects: 0,
      maxContentLength: SPC_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never includes a URL, a body, or axios text. */
  private toSpcError(error: unknown): Error {
    if (isAxiosLikeError(error)) {
      // Checked before the `response` branch: an oversize rejection carries no `response`.
      if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
        return new Error('SPC outlook response too large');
      }
      if (error.response) {
        const status = error.response.status;
        if (status >= 300 && status < 400) {
          return new Error('SPC outlook redirected');
        }
        return new Error('SPC outlook is not available');
      }
      if (
        error.code === 'ECONNABORTED' ||
        error.code === 'ETIMEDOUT' ||
        error.code === 'ERR_CANCELED'
      ) {
        return new Error('SPC outlook request timed out');
      }
      if (isConnectionFailureCode(error.code)) {
        return new Error('Unable to connect to the SPC');
      }
    }
    return new Error('SPC outlook is not available');
  }

  private logFailure(error: unknown): void {
    const failure = isAxiosLikeError(error) ? error : undefined;
    // The Error slot stays empty: an axios error carries the URL and the body.
    logger.error('SPC outlook request failed', undefined, {
      service: 'SPC',
      status: failure?.response?.status,
      code: failure?.code
    });
  }

  private async request(day: 1 | 2 | 3): Promise<unknown> {
    try {
      const response = await this.client.get(`/products/outlook/day${day}otlk_cat.lyr.geojson`);
      return response.data;
    } catch (error) {
      this.logFailure(error);
      const failure = this.toSpcError(error);
      markLogged(failure);
      throw failure;
    }
  }

  /**
   * The whole parsed day file. One request, no retry. The parse runs outside
   * the request `catch`, so its refusal keeps its own fixed text, and it runs
   * before `cache.set`, so a refused body is never cached.
   */
  async getDayOutlook(day: 1 | 2 | 3): Promise<SpcDayOutlook> {
    const cacheKey = Cache.generateKey('spc', 'day', String(day));
    const cached = CacheConfig.enabled ? this.cache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    const existing = this.inFlight.get(cacheKey);
    if (existing) {
      return existing;
    }

    const pull = (async (): Promise<SpcDayOutlook> => {
      const body = await this.request(day);
      const outlook = parseSpcCategoricalOutlook(body);
      if (CacheConfig.enabled) {
        this.cache.set(cacheKey, outlook, CacheConfig.ttl.alerts);
      }
      return outlook;
    })().finally(() => {
      this.inFlight.delete(cacheKey);
    });

    this.inFlight.set(cacheKey, pull);
    return pull;
  }
}
