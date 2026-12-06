/**
 * Service for the NOAA Space Weather Prediction Center files on
 * `services.swpc.noaa.gov`: the OVATION aurora grid, the planetary Kp forecast, the
 * NOAA scales and the SWPC message log (watches, warnings, alerts and summaries).
 *
 * Keyless. Four global files, so no coordinate and no query parameter is ever sent; the
 * point lookup is local (`utils/spaceWeather.ts`). One request per file, never retried,
 * and every failure is a fixed plain `Error` that names neither a URL nor axios text.
 * Measured 2026-11-30: aurora grid 920,347 B (cap 8 MiB, 9.1x), Kp file 6,905 B (cap
 * 64 KiB, 9.5x), scales file 1,096 B (cap 64 KiB, 60x). Measured 2026-12-05: message log
 * 30,796 B (cap 256 KiB, 8.5x).
 *
 * The parsed value is cached whole (G6), after the parse: a refused body keeps its own
 * error and is never cached (G4). `CACHE_ENABLED` gates both the read and the write
 * (G169). Same-key concurrent pulls share one request either way (G185); the in-flight
 * entry is published synchronously and deleted in `finally` (G20, G113).
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { markLogged } from '../utils/loggedFailure.js';
import { getUserAgent } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { parseSwpcAlerts, type SwpcAlertLog } from '../utils/swpcAlerts.js';
import {
  SwpcShapeError,
  parseOvation,
  parseKpRowsWithSkips,
  parseScales,
  type OvationGrid,
  type KpRow,
  type SwpcScales
} from '../utils/spaceWeather.js';

/** The OVATION grid measured 920,347 B on 2026-11-30; 8 MiB is 9.1x. */
export const SWPC_AURORA_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
/** The Kp file measured 6,905 B (9.5x) and the scales file 1,096 B (60x). */
export const SWPC_PRODUCT_MAX_RESPONSE_BYTES = 64 * 1024;

/**
 * The 30-day message log measured 30,796 B (51 messages) on 2026-12-05; 256 KiB is 8.5x.
 * A storm month can hold more than that (about 430 messages at the measured size); the
 * section then fails to its not-an-all-clear line rather than trimming.
 */
export const SWPC_ALERTS_MAX_RESPONSE_BYTES = 256 * 1024;

const AURORA_PATH = '/json/ovation_aurora_latest.json';
const KP_PATH = '/products/noaa-planetary-k-index-forecast.json';
const SCALES_PATH = '/products/noaa-scales.json';
const ALERTS_PATH = '/products/alerts.json';

type Product = 'aurora grid' | 'Kp index' | 'space weather scales' | 'watches and warnings';

export interface SwpcServiceConfig {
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

/** Map a request failure to a fixed message. Never includes a URL, a body, or axios text. */
function toSwpcError(error: unknown, product: Product): Error {
  if (isAxiosLikeError(error)) {
    // Checked before the `response` branch: an oversize rejection carries no `response`.
    if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
      return new Error(`SWPC ${product} response too large`);
    }
    if (error.response) {
      const status = error.response.status;
      if (status >= 300 && status < 400) {
        return new Error(`SWPC ${product} redirected`);
      }
      if (status === 429) {
        return new Error('SWPC rate limit reached');
      }
      if (status >= 500) {
        return new Error(`SWPC ${product} unavailable (server error)`);
      }
      return new Error(`SWPC ${product} returned status ${status}`);
    }
    // G138: timeouts first, then the connection-failure codes.
    if (
      error.code === 'ECONNABORTED' ||
      error.code === 'ETIMEDOUT' ||
      error.code === 'ERR_CANCELED'
    ) {
      return new Error(`SWPC ${product} request timed out`);
    }
    if (isConnectionFailureCode(error.code)) {
      return new Error('Unable to connect to SWPC');
    }
  }
  return new Error(`SWPC ${product} request failed unexpectedly`);
}

export class SwpcService {
  private client: AxiosInstance;
  private auroraCache: Cache<OvationGrid>;
  private kpCache: Cache<KpRow[]>;
  private scalesCache: Cache<SwpcScales>;
  private alertsCache: Cache<SwpcAlertLog>;
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: SwpcServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;
    this.auroraCache = new Cache(CacheConfig.maxSize);
    this.kpCache = new Cache(CacheConfig.maxSize);
    this.scalesCache = new Cache(CacheConfig.maxSize);
    this.alertsCache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      baseURL: 'https://services.swpc.noaa.gov',
      timeout,
      headers: {
        Accept: 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error and is never followed.
      maxRedirects: 0,
      maxContentLength: SWPC_AURORA_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Log, map and mark a request failure. Shared by the request catch and the spent-budget answer. */
  private failRequest(error: unknown, product: Product): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    // The Error slot stays empty: an axios error carries the URL and the body.
    logger.warn('SWPC request failed', {
      service: 'SWPC',
      product,
      status: failure?.response?.status,
      code: failure?.code
    });
    const mapped = toSwpcError(error, product);
    markLogged(mapped);
    throw mapped;
  }

  /** One GET, no retry. Warns once, then throws a marked fixed error. */
  private async request(path: string, product: Product, maxContentLength?: number): Promise<unknown> {
    let data: unknown;
    try {
      const response = await this.client.get(
        path,
        maxContentLength === undefined ? undefined : { maxContentLength }
      );
      data = response.data;
    } catch (error) {
      this.failRequest(error, product);
    }
    // G111: axios hands an empty body over as '', not null.
    if (data === '' || data === null || data === undefined) {
      logger.warn('SWPC request failed', { service: 'SWPC', product, status: 200, code: 'EMPTY' });
      const empty = new Error(`SWPC ${product} was empty`);
      markLogged(empty);
      throw empty;
    }
    return data;
  }

  /** Request, parse, then cache: a refused body is logged once, marked, and never cached. */
  private async pull<T>(
    cache: Cache<T>,
    ttlMs: number,
    cacheKey: string,
    path: string,
    product: Product,
    maxContentLength: number | undefined,
    parse: (body: unknown) => T
  ): Promise<T> {
    const cached = CacheConfig.enabled ? cache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.inFlight,
      cacheKey,
      () =>
        (async (): Promise<T> => {
          const body = await this.request(path, product, maxContentLength);
          let parsed: T;
          try {
            parsed = parse(body);
          } catch (error) {
            if (error instanceof SwpcShapeError) {
              logger.warn('SWPC request failed', { service: 'SWPC', product, code: 'SHAPE' });
              markLogged(error);
            }
            throw error;
          }
          if (CacheConfig.enabled) {
            cache.set(cacheKey, parsed, ttlMs);
          }
          return parsed;
        })(),
      () => this.failRequest(budgetTimeoutError(), product)
    );
  }

  /** The OVATION aurora grid, parsed whole. */
  async getAuroraGrid(): Promise<OvationGrid> {
    return this.pull(
      this.auroraCache,
      CacheConfig.ttl.swpcAurora,
      Cache.generateKey('swpc', 'aurora'),
      AURORA_PATH,
      'aurora grid',
      undefined,
      parseOvation
    );
  }

  /** The planetary Kp rows (observed, estimated and predicted). */
  async getKpRows(): Promise<KpRow[]> {
    return this.pull(
      this.kpCache,
      CacheConfig.ttl.swpcKp,
      Cache.generateKey('swpc', 'kp'),
      KP_PATH,
      'Kp index',
      SWPC_PRODUCT_MAX_RESPONSE_BYTES,
      (body) => {
        const { rows, skipped } = parseKpRowsWithSkips(body);
        if (skipped > 0) {
          logger.warn('SWPC Kp rows skipped', { service: 'SWPC', product: 'Kp index', skipped });
        }
        return rows;
      }
    );
  }

  /** The NOAA scales, classified by shape. */
  async getScales(): Promise<SwpcScales> {
    return this.pull(
      this.scalesCache,
      CacheConfig.ttl.swpcScales,
      Cache.generateKey('swpc', 'scales'),
      SCALES_PATH,
      'space weather scales',
      SWPC_PRODUCT_MAX_RESPONSE_BYTES,
      parseScales
    );
  }

  /** The 30-day SWPC message log, parsed and cached whole; the in-effect view is computed per call. */
  async getAlerts(): Promise<SwpcAlertLog> {
    return this.pull(
      this.alertsCache,
      CacheConfig.ttl.swpcAlerts,
      Cache.generateKey('swpc', 'alerts'),
      ALERTS_PATH,
      'watches and warnings',
      SWPC_ALERTS_MAX_RESPONSE_BYTES,
      (body) => {
        const log = parseSwpcAlerts(body);
        if (log.ignored > 0) {
          logger.warn('SWPC alerts messages ignored', {
            service: 'SWPC',
            product: 'watches and warnings',
            ignored: log.ignored
          });
        }
        return log;
      }
    );
  }
}
