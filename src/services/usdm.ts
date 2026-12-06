/**
 * Service for the US Drought Monitor county statistics and the Census
 * geographies county lookup that feeds them.
 *
 * Keyless. Stated garnish for the fire-weather drought line: one request per
 * call, no retry, and every failure is a fixed plain `Error` that names no URL,
 * no coordinate, no FIPS and no axios text. Logs carry `{ service, status,
 * code }` only, through `logger.warn`, and the thrown error is marked
 * (`markLogged`) so the degrading resolver does not warn a second time.
 *
 * - Two clients, one per host (GD13). The Census request carries the coordinate
 *   rounded to 4 dp; the USDM request carries only the county FIPS.
 * - USDM answers CSV unless it is sent `Accept: application/json`. Both
 *   clients ask for text and the parsers read the string, so the body is
 *   never branched on its `Content-Type`.
 * - A Census answer with no county is the not-covered `null`, cached like a hit
 *   (read back with `!== undefined`). A refused body is parsed outside the
 *   request `catch`, keeps the parser's fixed text and is never cached.
 * - `CACHE_ENABLED` gates every read and write (G169); concurrent pulls of one
 *   key share one request either way (G185).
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
  CENSUS_GEOGRAPHIES_MAX_RESPONSE_BYTES,
  USDM_MAX_RESPONSE_BYTES,
  parseCensusCountyFips,
  parseUsdmCountyRows,
  usdmQueryDates,
} from '../utils/droughtMonitor.js';
import type { UsdmCountyRow } from '../types/usdm.js';

export interface UsdmServiceConfig {
  timeout?: number;
}

const USDM_USER_AGENT = `weather-mcp/${VERSION} (+https://github.com/weather-mcp/weather-mcp)`;
const CENSUS_PATH = '/geographies/coordinates';
const USDM_PATH = '/CountyStatistics/GetDroughtSeverityStatisticsByAreaPercent';
const FIPS_PATTERN = /^\d{5}$/;

type UpstreamName = 'Census' | 'USDM';

/** The fixed prefix of each host's error texts. */
const LABELS: Record<UpstreamName, string> = {
  Census: 'Census county lookup',
  USDM: 'US Drought Monitor',
};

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
function toUsdmError(service: UpstreamName, error: unknown): Error {
  const label = LABELS[service];
  if (isAxiosLikeError(error)) {
    // Checked before the `response` branch: an oversize rejection carries no `response`.
    if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
      return new Error(`${label} response too large`);
    }
    if (error.response) {
      const status = error.response.status;
      if (status >= 300 && status < 400) {
        return new Error(`${label} redirected`);
      }
      return new Error(`${label} returned status ${status}`);
    }
    if (
      error.code === 'ECONNABORTED' ||
      error.code === 'ETIMEDOUT' ||
      error.code === 'ERR_CANCELED'
    ) {
      return new Error(`${label} request timed out`);
    }
    if (isConnectionFailureCode(error.code)) {
      return new Error(`Unable to connect to ${label}`);
    }
  }
  return new Error(`${label} request failed unexpectedly`);
}

export class UsdmService {
  private censusClient: AxiosInstance;
  private usdmClient: AxiosInstance;
  private countyCache: Cache<string | null>;
  private rowsCache: Cache<UsdmCountyRow[]>;
  private inFlightCounty = new Map<string, Promise<string | null>>();
  private inFlightRows = new Map<string, Promise<UsdmCountyRow[]>>();

  constructor(config: UsdmServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;
    this.countyCache = new Cache(CacheConfig.maxSize);
    this.rowsCache = new Cache(CacheConfig.maxSize);
    this.censusClient = axios.create({
      baseURL: 'https://geocoding.geo.census.gov/geocoder',
      timeout,
      responseType: 'text',
      headers: {
        Accept: 'application/json',
        'User-Agent': USDM_USER_AGENT,
      },
      // A 3xx is an error and is never followed.
      maxRedirects: 0,
      maxContentLength: CENSUS_GEOGRAPHIES_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });
    this.usdmClient = axios.create({
      baseURL: 'https://usdmdataservices.unl.edu/api',
      timeout,
      responseType: 'text',
      headers: {
        // Without this header USDM answers CSV.
        Accept: 'application/json',
        'User-Agent': USDM_USER_AGENT,
      },
      maxRedirects: 0,
      maxContentLength: USDM_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });
  }

  /** One GET, no retry. Warns once, then throws a marked fixed error. */
  private async request(
    client: AxiosInstance,
    service: UpstreamName,
    path: string,
    params: Record<string, string>
  ): Promise<unknown> {
    try {
      const response = await client.get(path, { params });
      return response.data;
    } catch (error) {
      this.failRequest(service, error);
    }
  }

  /** Log, map and mark a request failure. Shared by the request catch and the spent-budget answer. */
  private failRequest(service: UpstreamName, error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    logger.warn(service === 'Census' ? 'Census county lookup failed' : 'USDM request failed', {
      service,
      status: failure?.response?.status,
      code: failure?.code,
    });
    const mapped = toUsdmError(service, error);
    markLogged(mapped);
    throw mapped;
  }

  /**
   * The county FIPS at a point, or `null` when the Census answers with no
   * county (the not-covered answer, cached). The coordinate is rounded to 4 dp
   * before it is sent or used in a key.
   */
  async getCountyFips(latitude: number, longitude: number): Promise<string | null> {
    const y = latitude.toFixed(4);
    const x = longitude.toFixed(4);
    const cacheKey = Cache.generateKey('census-county', y, x);
    const cached = CacheConfig.enabled ? this.countyCache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.inFlightCounty,
      cacheKey,
      () =>
        (async (): Promise<string | null> => {
          const body = await this.request(this.censusClient, 'Census', CENSUS_PATH, {
            x,
            y,
            benchmark: 'Public_AR_Current',
            vintage: 'Current_Current',
            layers: 'Counties',
            format: 'json',
          });
          // Outside the request `catch`: a refused body keeps the parser's fixed text and is never cached.
          const fips = parseCensusCountyFips(typeof body === 'string' ? body : '');
          if (CacheConfig.enabled) {
            this.countyCache.set(cacheKey, fips, CacheConfig.ttl.countyLookup);
          }
          return fips;
        })(),
      () => this.failRequest('Census', budgetTimeoutError())
    );
  }

  /**
   * The county's USDM rows for the 35-day window ending today (UTC), as
   * published (the caller summarises with `now`). An empty array is a county
   * USDM does not publish, not a failure.
   */
  async getCountyRows(fips: string, nowMs: number): Promise<UsdmCountyRow[]> {
    if (!FIPS_PATTERN.test(fips)) {
      throw new Error('US Drought Monitor county code was not valid');
    }
    const { startdate, enddate, enddateIso } = usdmQueryDates(nowMs);
    const cacheKey = Cache.generateKey('usdm-county', fips, enddateIso);
    const cached = CacheConfig.enabled ? this.rowsCache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.inFlightRows,
      cacheKey,
      () =>
        (async (): Promise<UsdmCountyRow[]> => {
          const body = await this.request(this.usdmClient, 'USDM', USDM_PATH, {
            aoi: fips,
            startdate,
            enddate,
            statisticsType: '1',
          });
          const rows = parseUsdmCountyRows(typeof body === 'string' ? body : '');
          if (CacheConfig.enabled) {
            this.rowsCache.set(cacheKey, rows, CacheConfig.ttl.droughtMonitor);
          }
          return rows;
        })(),
      () => this.failRequest('USDM', budgetTimeoutError())
    );
  }
}
