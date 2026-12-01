/**
 * Service for two NOAA Storm Prediction Center products on one host:
 *  - the categorical convective outlook GeoJSON, https://www.spc.noaa.gov/products/outlook/
 *    (`day1otlk_cat.lyr.geojson` to day 3), garnish for `get_forecast`;
 *  - the filtered local storm report CSV, https://www.spc.noaa.gov/climo/reports/
 *    (`YYMMDD_rpts_filtered.csv`, one file per report day), garnish for
 *    `get_historical_weather`.
 *
 * Keyless. Both are garnish: one request per file, no retry, and every
 * failure is a fixed plain `Error` that names neither a URL nor axios text.
 * The report cache is separate and fixed at 64 entries (a parsed day is up to
 * 5,000 rows); a 404 for a report day is an answer (`not-published`), cached.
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
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import {
  STORM_REPORT_MAX_ROWS,
  parseStormReportCsv,
  stormReportTtlMs,
  type StormReportFile
} from '../utils/stormReports.js';
import {
  SPC_MAX_RESPONSE_BYTES,
  parseSpcCategoricalOutlook,
  type SpcDayOutlook
} from '../utils/spcOutlook.js';

export type StormReportDayResult =
  | { status: 'published'; file: StormReportFile }
  | { status: 'not-published' };

/** A parsed report day is up to ~5,000 rows, so this cache has a fixed, small size (not CACHE_MAX_SIZE). */
const STORM_REPORT_CACHE_SIZE = 64;

type SpcProduct = 'outlook' | 'storm reports';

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

/** Internal marker for an HTTP 404 on a report day; never escapes the service. */
class StormReportNotPublished extends Error {}

export class SpcService {
  private client: AxiosInstance;
  private cache: Cache<SpcDayOutlook>;
  private inFlight = new Map<string, Promise<SpcDayOutlook>>();
  private reportCache: Cache<StormReportDayResult>;
  private reportInFlight = new Map<string, Promise<StormReportDayResult>>();

  constructor(config: SpcServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;
    this.cache = new Cache(CacheConfig.maxSize);
    this.reportCache = new Cache(STORM_REPORT_CACHE_SIZE);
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
  private toSpcError(error: unknown, product: SpcProduct = 'outlook'): Error {
    const verb = product === 'outlook' ? 'is' : 'are';
    if (isAxiosLikeError(error)) {
      // Checked before the `response` branch: an oversize rejection carries no `response`.
      if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
        return new Error(`SPC ${product} response too large`);
      }
      if (error.response) {
        const status = error.response.status;
        if (status >= 300 && status < 400) {
          return new Error(`SPC ${product} redirected`);
        }
        return new Error(`SPC ${product} ${verb} not available`);
      }
      if (
        error.code === 'ECONNABORTED' ||
        error.code === 'ETIMEDOUT' ||
        error.code === 'ERR_CANCELED'
      ) {
        return new Error(`SPC ${product} request timed out`);
      }
      if (isConnectionFailureCode(error.code)) {
        return new Error('Unable to connect to the SPC');
      }
    }
    return new Error(`SPC ${product} ${verb} not available`);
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
      this.failRequest(error);
    }
  }

  /** Log, map and mark an outlook failure. Shared by the request catch and the spent-budget answer. */
  private failRequest(error: unknown): never {
    this.logFailure(error);
    const failure = this.toSpcError(error);
    markLogged(failure);
    throw failure;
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
    return sharedPull(
      this.inFlight,
      cacheKey,
      () =>
        (async (): Promise<SpcDayOutlook> => {
          const body = await this.request(day);
          const outlook = parseSpcCategoricalOutlook(body);
          if (CacheConfig.enabled) {
            this.cache.set(cacheKey, outlook, CacheConfig.ttl.alerts);
          }
          return outlook;
        })(),
      () => this.failRequest(budgetTimeoutError())
    );
  }

  private async requestReports(reportDay: string): Promise<string> {
    const yymmdd = reportDay.slice(2, 4) + reportDay.slice(5, 7) + reportDay.slice(8, 10);
    try {
      const response = await this.client.get(`/climo/reports/${yymmdd}_rpts_filtered.csv`, {
        responseType: 'text',
        headers: { Accept: 'text/csv, text/plain;q=0.9, */*;q=0.5' }
      });
      return response.data as string;
    } catch (error) {
      if (isAxiosLikeError(error) && error.response?.status === 404) {
        throw new StormReportNotPublished();
      }
      this.failReportsRequest(error);
    }
  }

  /** Log, map and mark a storm-reports failure (a 404 is handled before). Shared with the spent-budget answer. */
  private failReportsRequest(error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    logger.warn('SPC storm reports request failed', {
      service: 'SPC',
      status: failure?.response?.status,
      code: failure?.code
    });
    const mapped = this.toSpcError(error, 'storm reports');
    markLogged(mapped);
    throw mapped;
  }

  /**
   * One SPC report-day file, parsed whole (never a point's slice). One request,
   * no retry. A 404 is `not-published`, returned and cached. The parse runs
   * outside the request `catch` and before `cache.set`, so a refused body keeps
   * its own fixed text and is never cached.
   */
  async getStormReports(reportDay: string, nowMs: number = Date.now()): Promise<StormReportDayResult> {
    if (typeof reportDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(reportDay)) {
      throw new Error('SPC storm reports date is invalid');
    }
    const cacheKey = Cache.generateKey('spc', 'reports', reportDay);
    const cached = CacheConfig.enabled ? this.reportCache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.reportInFlight,
      cacheKey,
      () =>
        (async (): Promise<StormReportDayResult> => {
          let result: StormReportDayResult;
          try {
            const body = await this.requestReports(reportDay);
            const file = parseStormReportCsv(body);
            if (file.trimmed) {
              logger.warn('SPC storm report file exceeds the row cap', {
                service: 'SPC',
                maxRows: STORM_REPORT_MAX_ROWS,
                securityEvent: true
              });
            }
            result = { status: 'published', file };
          } catch (error) {
            if (error instanceof StormReportNotPublished) {
              result = { status: 'not-published' };
            } else {
              throw error;
            }
          }
          if (CacheConfig.enabled) {
            this.reportCache.set(
              cacheKey,
              result,
              stormReportTtlMs(
                reportDay,
                nowMs,
                CacheConfig.ttl.stormReportsFinal,
                CacheConfig.ttl.stormReportsFilling
              )
            );
          }
          return result;
        })(),
      () => this.failReportsRequest(budgetTimeoutError())
    );
  }
}
