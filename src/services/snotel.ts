/**
 * Service for USDA NRCS AWDB SNOTEL: the active-site list and one site's
 * recent daily snow water equivalent and snow depth, with medians.
 *
 * Keyless. Garnish for the current-conditions snowpack section: one request
 * per call, no retry, and every failure is a fixed plain `Error` that names no
 * URL, no station id, no coordinate and no axios text. Only the station triplet
 * is ever sent; the nearest-site pick is local. Logs carry `{ service, status,
 * code }` only, and the thrown error is marked (`markLogged`) so the degrading
 * caller does not warn a second time.
 *
 * - The station list is cached whole (never a point's slice). A site with no
 *   data is cached as a typed `null` sentinel and read back with `!== undefined`.
 * - A refused body is parsed outside the request `catch`, keeps the parser's
 *   fixed text and is never cached.
 * - `CACHE_ENABLED` gates every read and write; concurrent pulls of one key
 *   share one request either way.
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { markLogged } from '../utils/loggedFailure.js';
import { VERSION } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import {
  SNOTEL_MAX_RESPONSE_BYTES,
  SNOTEL_MAX_STATIONS,
  parseSnotelData,
  parseSnotelStations,
  snotelWindow,
} from '../utils/snowpack.js';
import type { SnotelSiteData, SnotelStationList } from '../utils/snowpack.js';

export interface SnotelServiceConfig {
  timeout?: number;
}

const SNOTEL_USER_AGENT = `weather-mcp/${VERSION} (+https://github.com/weather-mcp/weather-mcp)`;
const STATIONS_PATH = '/stations';
const DATA_PATH = '/data';
const TRIPLET_PATTERN = /^\d+:[A-Z]{2}:SNTL$/;

/** Minimal structural shape of an axios-style error, checked without `any`. */
interface AxiosLikeError {
  response?: { status: number };
  code?: string;
  message?: string;
}

function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

/** Map a request failure to a fixed message. Never includes a URL, a body or axios text. */
function toSnotelError(error: unknown): Error {
  if (isAxiosLikeError(error)) {
    // Checked before the `response` branch: an oversize rejection carries no `response`.
    if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
      return new Error('SNOTEL response too large');
    }
    if (error.response) {
      const status = error.response.status;
      if (status >= 300 && status < 400) {
        return new Error('SNOTEL redirected');
      }
      return new Error(`SNOTEL returned status ${status}`);
    }
    if (
      error.code === 'ECONNABORTED' ||
      error.code === 'ETIMEDOUT' ||
      error.code === 'ERR_CANCELED'
    ) {
      return new Error('SNOTEL request timed out');
    }
    if (isConnectionFailureCode(error.code)) {
      return new Error('Unable to connect to SNOTEL');
    }
  }
  return new Error('SNOTEL request failed unexpectedly');
}

export class SnotelService {
  private client: AxiosInstance;
  private stationsCache: Cache<SnotelStationList>;
  private dataCache: Cache<SnotelSiteData | null>;
  private inFlightStations = new Map<string, Promise<SnotelStationList>>();
  private inFlightData = new Map<string, Promise<SnotelSiteData | null>>();

  constructor(config: SnotelServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;
    this.stationsCache = new Cache(CacheConfig.maxSize);
    this.dataCache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      baseURL: 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1',
      timeout,
      headers: {
        Accept: 'application/json',
        'User-Agent': SNOTEL_USER_AGENT,
      },
      // A 3xx is an error and is never followed.
      maxRedirects: 0,
      maxContentLength: SNOTEL_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });
  }

  /** One GET, no retry. Warns once, then throws a marked fixed error. */
  private async request(path: string, params: Record<string, string | boolean>): Promise<unknown> {
    try {
      const response = await this.client.get(path, { params });
      return response.data;
    } catch (error) {
      this.failRequest(error);
    }
  }

  /** Log, map and mark a request failure. Shared by the request catch and the spent-budget answer. */
  private failRequest(error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    logger.warn('SNOTEL request failed', {
      service: 'SNOTEL',
      status: failure?.response?.status,
      code: failure?.code,
    });
    const mapped = toSnotelError(error);
    markLogged(mapped);
    throw mapped;
  }

  /** The active SNOTEL site list, whole. */
  async getStations(): Promise<SnotelStationList> {
    const cacheKey = Cache.generateKey('snotel', 'stations');
    const cached = CacheConfig.enabled ? this.stationsCache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.inFlightStations,
      cacheKey,
      () =>
        (async (): Promise<SnotelStationList> => {
          const body = await this.request(STATIONS_PATH, {
            stationTriplets: '*:*:SNTL',
            activeOnly: true,
          });
          // Outside the request `catch`: a refused body keeps the parser's fixed text and is never cached.
          const list = parseSnotelStations(body);
          if (list.trimmed) {
            logger.warn('SNOTEL station list exceeds the cap', {
              service: 'SNOTEL',
              maxStations: SNOTEL_MAX_STATIONS,
              securityEvent: true,
            });
          }
          if (CacheConfig.enabled) {
            this.stationsCache.set(cacheKey, list, CacheConfig.ttl.snotelStations);
          }
          return list;
        })(),
      () => this.failRequest(budgetTimeoutError())
    );
  }

  /**
   * One site's latest WTEQ and SNWD over the 8-day window ending today (UTC).
   * `undefined` is a site with no data, not a failure.
   */
  async getSiteData(
    triplet: string,
    nowMs: number = Date.now()
  ): Promise<SnotelSiteData | undefined> {
    if (!TRIPLET_PATTERN.test(triplet)) {
      throw new Error('SNOTEL station id is invalid');
    }
    const { beginDate, endDate } = snotelWindow(nowMs);
    // A triplet carries ':', which generateKey joins with unescaped.
    const cacheKey = Cache.generateKey('snotel', 'data', triplet.replaceAll(':', '_'), endDate);
    const cached = CacheConfig.enabled ? this.dataCache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached ?? undefined;
    }
    const pulled = await sharedPull(
      this.inFlightData,
      cacheKey,
      () =>
        (async (): Promise<SnotelSiteData | null> => {
          const body = await this.request(DATA_PATH, {
            stationTriplets: triplet,
            elements: 'WTEQ,SNWD',
            duration: 'DAILY',
            beginDate,
            endDate,
            centralTendencyType: 'MEDIAN',
          });
          const data = parseSnotelData(body, triplet) ?? null;
          if (CacheConfig.enabled) {
            this.dataCache.set(cacheKey, data, CacheConfig.ttl.snotelData);
          }
          return data;
        })(),
      () => this.failRequest(budgetTimeoutError())
    );
    return pulled ?? undefined;
  }
}
