/**
 * Service for interacting with the NOAA Weather API
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import axios, { AxiosInstance, AxiosError } from 'axios';
import type {
  PointsResponse,
  ForecastResponse,
  ObservationResponse,
  ListedStation,
  ObservationCollectionResponse,
  StationCollectionResponse,
  AlertCollectionResponse,
  NOAAErrorResponse,
  NWPSGauge,
  NWPSGaugeList,
  NWPSGaugesResponse,
  NWPSStageFlowResponse,
  NwsProductListResponse,
  NwsProductResponse,
  NwsTextProduct
} from '../types/noaa.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig, getHistoricalDataTTL } from '../config/cache.js';
import { validateLatitude, validateLongitude } from '../utils/validation.js';
import { FormatConstants } from '../config/displayThresholds.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { logger, isPiiLoggingEnabled, describeErrorForLogging } from '../utils/logger.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { markLogged, wasLogged } from '../utils/loggedFailure.js';
import { hasPeriodValue } from '../utils/noaaForecastPeriod.js';
import {
  isUsableStationEntry,
  markNoaaProductFailure,
  noaaEmptyForecastError,
  noaaForecastNotFoundError,
  noNearbyStationError,
  unreadableStationListError
} from '../utils/noaaProductFailure.js';
import { isNwsAlertList, isReadableNwsAlert } from '../utils/nwsAlertList.js';
import { isNwsAlertsPointOutOfBounds } from '../utils/nwsOutOfBounds.js';
import { classifyProbeAnswer, type ServiceProbeResult } from '../utils/serviceStatusProbe.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { isWithinElevationLimit } from '../utils/elevationLimit.js';
import { isUsableObservationMember } from '../utils/observationCore.js';
import {
  OFFICE_STATION_BUDGET_MS,
  OFFICE_STATION_RESERVE_MS,
  nearestOfficeStations,
  parseOfficeStationCodes,
  parseOfficeStations,
  nwsElevationM
} from '../utils/officeStations.js';
import {
  backoffFitsToolBudget,
  markSkippedBackoff,
  remainingToolBudgetMs,
  runWithToolBudget
} from '../utils/toolBudget.js';
import { roundBoxOutward } from '../utils/tafForecast.js';
import {
  RateLimitError,
  ServiceUnavailableError,
  InvalidLocationError,
  DataNotFoundError,
  ApiError,
  isRetryableError
} from '../errors/ApiError.js';

/** A JSON object — not `null`, not an array, not a string (G4: `''` is the real empty body). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A forecast period that says something: an object with a finite temperature. */
function isUsableForecastPeriod(value: unknown): boolean {
  return isPlainObject(value) && typeof value.temperature === 'number' && Number.isFinite(value.temperature);
}

/** A list member carrying every field the river handler reads without a guard. */
function isUsableNWPSGauge(value: unknown): value is NWPSGauge {
  return (
    isPlainObject(value) &&
    typeof value.lid === 'string' &&
    typeof value.name === 'string' &&
    typeof value.latitude === 'number' &&
    Number.isFinite(value.latitude) &&
    typeof value.longitude === 'number' &&
    Number.isFinite(value.longitude) &&
    isPlainObject(value.status)
  );
}

/** Where a gauge that cannot be used stands, or null when its place cannot be read either. */
function placeOfUnusableGauge(member: unknown): { latitude: number; longitude: number } | null {
  if (!isPlainObject(member)) return null;
  const { latitude, longitude } = member;
  return typeof latitude === 'number' && Math.abs(latitude) <= 90 &&
    typeof longitude === 'number' && Math.abs(longitude) <= 180
    ? { latitude, longitude }
    : null;
}

/**
 * The gauges of an NWPS bounding-box answer, or a throw when the body is not that
 * answer (G4). `{ gauges: [] }` is the honest empty list. A body with no array
 * `gauges` (an HTML page, `''`, a gateway's `{ error }`, `gauges: null`) is an
 * upstream failure, and so is a non-empty list with no usable member. An unusable
 * member beside usable ones is dropped with a warning, so that one bad gauge
 * cannot blank the rest; `unusable` on the list keeps its place, so that the
 * answer can count it.
 */
function usableNWPSGauges(data: unknown): NWPSGaugeList {
  if (!isPlainObject(data) || !Array.isArray(data.gauges)) {
    logger.warn('NWPS gauge list has no usable envelope', {
      service: 'NOAA',
      bodyType: Array.isArray(data) ? 'array' : data === null ? 'null' : typeof data,
      securityEvent: true
    });
    throw new ServiceUnavailableError('NOAA');
  }
  const members: unknown[] = data.gauges;
  const usable: NWPSGaugeList = members.filter(isUsableNWPSGauge);
  if (usable.length < members.length) {
    logger.warn('NWPS gauge list has unusable members', {
      service: 'NOAA',
      total: members.length,
      dropped: members.length - usable.length,
      securityEvent: true
    });
    if (usable.length === 0) {
      throw new ServiceUnavailableError('NOAA');
    }
    usable.unusable = members.filter(member => !isUsableNWPSGauge(member)).map(placeOfUnusableGauge);
  }
  return usable;
}

/**
 * Response-size cap for the main `api.weather.gov` client. Design sweep 2026-11-27: the largest decoded
 * body the code can request was `/stations/<id>/observations?limit=500` at 1,955,559 bytes (the code
 * clamps `limit` to 500). The cap is ≥ 8× that, rounded up to a multiple of 4 MiB (2 MiB floor).
 * An answer over it fails as "NOAA response too large" and is not retried.
 */
const NOAA_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/**
 * Response-size cap for the NWPS client. Design sweep 2026-11-27: a 6°×6° `/gauges` bbox list was
 * 490,251 bytes and one gauge's `/stageflow` 473,297. ≥ 8×, rounded up to a multiple of 4 MiB.
 */
const NWPS_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** The fixed user-facing sentence of an oversize answer from either NOAA client. */
const NOAA_TOO_LARGE_MESSAGE = 'NOAA response too large';

/** The office publishes no product of this type: an honest empty list, not a failure (GD1). */
export const NWS_PRODUCT_NOT_PUBLISHED: unique symbol = Symbol('nws-product-not-published');

/** The NWS text products the reader asks for: discussion, hazardous weather outlook, surf zone forecast. */
export type NwsTextProductType = 'AFD' | 'HWO' | 'SRF';

/**
 * NWS answered an `/alerts` request with its exact out-of-bounds refusal (`nwsOutOfBounds.ts`): the
 * point is outside the NWS alert area. A coverage answer, not a failure. A plain `Error` with fixed
 * text (no upstream text, URL or coordinate), so it is never retried and never reaches
 * `formatErrorForUser`'s `ApiError` table.
 */
export class NwsAlertsPointOutOfBoundsError extends Error {
  constructor() {
    super('NWS answered that this point is outside its alert area.');
    this.name = 'NwsAlertsPointOutOfBoundsError';
  }
}

/**
 * The cached verdict of an out-of-bounds refusal, under the request's own `alerts` key. Truthy and
 * never a collection; a hit throws a fresh error, so no reader holds a shared cached object (G7).
 */
const NWS_ALERTS_OUT_OF_BOUNDS: unique symbol = Symbol('nws-alerts-out-of-bounds');

const NWS_OFFICE_PATTERN = /^[A-Z]{3}$/;
const NWS_PRODUCT_ID_PATTERN = /^[0-9a-f-]{36}$/i;

/** Fixed, pre-written text for a product answer that is not the verified shape (G4). */
function unusableProductAnswer(): ApiError {
  const message = 'NWS text product answer was not in the expected shape';
  return new ApiError(
    message,
    502,
    'NOAA',
    message,
    ['https://weather-gov.github.io/api/reporting-issues'],
    false
  );
}

/** What `getOfficeStations` found out. */
export interface OfficeStations {
  /** The office's stations near the point, nearest first; empty when there is none or it is not known. */
  stations: ListedStation[];
  /** True when the office's list could not be read whole, so an empty `stations` does not mean "none near". */
  failed: boolean;
}

export interface NOAAServiceConfig {
  userAgent?: string;
  baseURL?: string;
  nwpsBaseURL?: string;
  timeout?: number;
  maxRetries?: number;
}

/**
 * Whether a failure the response interceptor already typed is worth another
 * attempt. `handleError` has classified every axios failure by the time the
 * ladder sees it, so this reads the class, never `error.message` — the typed
 * messages match no substring the old test looked for, so nothing was ever
 * retried (G129). The deadline (`ECONNABORTED`) is not retried: it has already spent
 * `API_TIMEOUT_MS`, so a second attempt ends past the MCP SDK's 60 s budget. A connect
 * timeout (`ETIMEDOUT`) is a connection failure and is retried.
 * Twin of `isTransientFailure` in `openmeteo.ts`, deliberately not shared.
 */
function isTransientFailure(error: unknown): boolean {
  if (error instanceof ServiceUnavailableError) {
    return error.causeCode !== 'ECONNABORTED';
  }
  return error instanceof Error && isRetryableError(error);
}

/**
 * The retry ladder owns its log line (plan-noaa-retry-log-once). Inside a ladder,
 * `handleError` records the warn it would write and does not write it; `withRetry`
 * writes one line when the ladder ends. Outside a ladder (the NWPS calls, the status
 * probe, a direct call) `handleError` writes at once, as before. The store is per
 * ladder, so concurrent ladders never share one (G20).
 */
interface LadderRecord {
  error: unknown;
  message: string;
  metadata: Record<string, unknown>;
}

interface LadderLog {
  records: LadderRecord[];
}

const ladderLog = new AsyncLocalStorage<LadderLog>();

export class NOAAService {
  private client: AxiosInstance;
  private nwpsClient: AxiosInstance; // For NOAA water/river data
  private maxRetries: number;
  private cache: Cache;
  /** How many alert lists had an entry that cannot be read (see `getAlerts`). */
  private damagedAlertLists = 0;
  private productInFlight = new Map<string, Promise<NwsTextProduct | typeof NWS_PRODUCT_NOT_PUBLISHED>>();

  constructor(config: NOAAServiceConfig = {}) {
    const {
      userAgent = '(weather-mcp, contact@example.com)',
      baseURL = 'https://api.weather.gov',
      nwpsBaseURL = 'https://api.water.noaa.gov/nwps/v1',
      timeout = CacheConfig.apiTimeoutMs,
      maxRetries = 3
    } = config;

    this.maxRetries = maxRetries;
    this.cache = new Cache(CacheConfig.maxSize);

    // Main NOAA Weather API client
    this.client = axios.create({
      baseURL,
      timeout,
      headers: {
        'User-Agent': userAgent,
        'Accept': 'application/geo+json'
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: NOAA_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    // NWPS (National Water Prediction Service) client for river gauges
    this.nwpsClient = axios.create({
      baseURL: nwpsBaseURL,
      timeout,
      headers: {
        'User-Agent': userAgent,
        'Accept': 'application/json'
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: NWPS_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    // Add response interceptor for error handling
    this.client.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );

    this.nwpsClient.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );
  }

  /**
   * Handle API errors with retry logic and helpful status information. Every transport message is
   * fixed text; a timeout other than the `ECONNABORTED` deadline is unavailability; the body may be
   * JSON `null`; upstream text (`detail`) reaches the log only under `LOG_PII`. The thrown errors never carry it:
   * a 404 and any other 4xx throw fixed text, the same text as a body with no `detail`.
   */
  private async handleError(error: AxiosError): Promise<never> {
    // An oversize answer, checked *before* the `response` branch: the rejection carries no `response`
    // at all, so it would otherwise fall to the generic branch, which is retryable and forwards the raw
    // axios text. Gated on the code *and* the message, so another ERR_BAD_RESPONSE keeps today's path.
    if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
      throw new ApiError(
        NOAA_TOO_LARGE_MESSAGE,
        502,
        'NOAA',
        `${NOAA_TOO_LARGE_MESSAGE}: the service answered with more data than this server accepts.`,
        ['https://weather-gov.github.io/api/reporting-issues'],
        false
      );
    }

    if (error.response) {
      const status = error.response.status;

      // A 3xx is never followed (`maxRedirects: 0`), so it is a fixed, non-retried error. It is
      // decided before any read of the body.
      if (status >= 300 && status < 400) {
        throw new ApiError(
          `NOAA returned status ${status}`,
          status,
          'NOAA',
          `NOAA returned status ${status}, a redirect this server does not follow.`,
          ['https://weather-gov.github.io/api/reporting-issues'],
          false
        );
      }

      const data = (error.response.data ?? {}) as NOAAErrorResponse;
      // Read the upstream text only when it is a non-empty string: a present field of another type
      // would otherwise throw TypeError on coercion and replace the mapped error.
      const upstreamText =
        (typeof data.detail === 'string' && data.detail !== '' ? data.detail : undefined) ??
        (typeof data.title === 'string' && data.title !== '' ? data.title : undefined);

      // NWS's exact out-of-bounds refusal on an alerts request is a coverage answer, not a failure:
      // no warn is written or recorded, so the ladder flushes nothing. Classified on the raw body,
      // not the `?? {}` coercion above, so an empty body is never mistaken for an object.
      if (isNwsAlertsPointOutOfBounds(error.config?.url, status, error.response.data)) {
        throw new NwsAlertsPointOutOfBoundsError();
      }

      // Rate limit error - suggest retry
      if (status === 429) {
        const rateLimited = new RateLimitError('NOAA');
        this.warnOrRecord(rateLimited, 'Rate limit exceeded', {
          service: 'NOAA',
          securityEvent: true
        });
        throw rateLimited;
      }

      // 404 errors - location not found
      if (status === 404) {
        if (isPiiLoggingEnabled() && upstreamText !== undefined) {
          logger.info('NOAA answered not found', { service: 'NOAA', status: 404, detail: upstreamText });
        }
        throw new DataNotFoundError(
          'NOAA',
          `Location not found\n\n` +
          `This location may be outside NOAA's coverage area (US only).`
        );
      }

      // Other client errors
      if (status >= 400 && status < 500) {
        const rejected = new InvalidLocationError('NOAA', 'Invalid request');
        this.warnOrRecord(rejected, 'Invalid request parameters', {
          service: 'NOAA',
          status,
          ...(isPiiLoggingEnabled() ? { detail: upstreamText } : {}),
          securityEvent: true
        });
        throw rejected;
      }

      // Server errors
      if (status >= 500) {
        throw new ServiceUnavailableError('NOAA', error);
      }
    }

    // Network errors
    if (error.code === 'ECONNABORTED') {
      throw new ServiceUnavailableError('NOAA', error);
    }

    // The shared set names "connection failed before any answer"; retry stays this service's own decision
    // (isTransientFailure), and every code in the set is retried because none is ECONNABORTED. A connect
    // timeout (ETIMEDOUT) is placed here too: the set leaves timeouts out on purpose, and it is retried.
    if (error.code === 'ETIMEDOUT' || isConnectionFailureCode(error.code)) {
      throw new ServiceUnavailableError('NOAA', error);
    }

    // Generic error
    throw new ApiError(
      'NOAA API request failed',
      500,
      'NOAA',
      'Request failed before NOAA answered.',
      ['https://weather-gov.github.io/api/reporting-issues'],
      true
    );
  }

  /**
   * Inside a retry ladder, record the warn for `withRetry` to write; outside one,
   * write it now and mark the error as logged (`loggedFailure.ts`).
   */
  private warnOrRecord(error: unknown, message: string, metadata: Record<string, unknown>): void {
    const log = ladderLog.getStore();
    if (log) {
      log.records.push({ error, message, metadata });
      return;
    }
    logger.warn(message, metadata);
    markLogged(error);
  }

  /**
   * Run one request attempt, retrying a transient failure (`isTransientFailure`)
   * up to `maxRetries` times with exponential backoff. The error that ends the
   * ladder propagates as the same instance — never wrapped or re-typed.
   *
   * **One log line per ladder.** Each attempt runs inside `ladderLog`, so
   * `handleError` records its warn rather than writing it: a 429 on a non-final
   * attempt is not yet a failure the caller sees. When the ladder ends, the last
   * record is written once — with `attempts` when there was more than one, and
   * `recovered: true` when the request then succeeded. The escaping error is marked
   * only when that record is its own. The write, the mark and the throw are one
   * synchronous run (G20), and the flush reads the local `log`, never the store,
   * because this `catch` runs after `run` has returned (G171).
   *
   * A backoff that the tool budget cannot fit is not taken: the ladder ends with
   * the error it has (`backoffFitsToolBudget`), through the same flush, and the
   * skipped wait is recorded on that error (`markSkippedBackoff`).
   */
  private async withRetry<T>(
    attempt: () => Promise<T>,
    maxRetries: number = this.maxRetries
  ): Promise<T> {
    const log: LadderLog = { records: [] };
    // The ladder's one exit flush: write the last record once and mark the escaping error
    // when the record is its own. Called synchronously right before `throw` (G20, G171).
    const flushOnFailure = (error: unknown, attempts: number): void => {
      const last = log.records[log.records.length - 1];
      if (last) {
        logger.warn(last.message, attempts > 1 ? { ...last.metadata, attempts } : last.metadata);
        if (last.error === error) {
          markLogged(error);
        }
      }
    };
    for (let retries = 0; ; retries++) {
      try {
        const result = await ladderLog.run(log, attempt);
        const last = log.records[log.records.length - 1];
        if (last) {
          logger.warn(last.message, { ...last.metadata, attempts: retries + 1, recovered: true });
        }
        return result;
      } catch (error) {
        if (retries >= maxRetries || !isTransientFailure(error)) {
          flushOnFailure(error, retries + 1);
          throw error;
        }
        // Exponential backoff with jitter to prevent thundering herd
        const baseDelay = Math.pow(2, retries) * 1000;
        const delay = baseDelay * (0.5 + Math.random() * 0.5);
        if (!backoffFitsToolBudget(delay)) {
          markSkippedBackoff(error, delay);
          flushOnFailure(error, retries + 1);
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }

  /**
   * Make request through `withRetry`
   */
  private async makeRequest<T>(
    url: string,
    maxRetries?: number
  ): Promise<T> {
    return this.withRetry(() => this.client.get<T>(url).then(r => r.data), maxRetries);
  }

  /**
   * A request made after the point resolved: the grid forecast, the hourly forecast, the station
   * list or a station's observations. A failure is marked (`markNoaaProductFailure`) and rethrown as
   * the same object, so a fallback arm can tell it from a coverage rejection. Never used for the
   * point lookup. `maxRetries` is forwarded as given; `undefined` keeps the service's own count.
   */
  private async productRequest<T>(url: string, maxRetries?: number): Promise<T> {
    try {
      return await this.makeRequest<T>(url, maxRetries);
    } catch (error) {
      markNoaaProductFailure(error);
      throw error;
    }
  }

  /**
   * The grid forecast or the hourly forecast. An HTTP 200 whose body holds no usable period
   * (`isUsableForecastPeriod`), or no value that can be printed (`hasPeriodValue`), is a failed product, not an empty forecast: it is logged once here,
   * marked as a NOAA product failure and thrown, so it never reaches the cache and the next call
   * asks again. The check runs after the retry ladder, so it is never retried. A 404 of the request becomes
   * `noaaForecastNotFoundError`, a new object: the point has resolved, so the text about NOAA's coverage would be
   * wrong. Every other failure is rethrown as it is.
   */
  private async forecastRequest(url: string, product: 'daily' | 'hourly'): Promise<ForecastResponse> {
    let body: unknown;
    try {
      body = await this.productRequest<unknown>(url);
    } catch (error) {
      throw error instanceof DataNotFoundError ? noaaForecastNotFoundError() : error;
    }
    const properties = isPlainObject(body) ? body.properties : undefined;
    const periods = isPlainObject(properties) ? properties.periods : undefined;
    // No view of the hourly forecast prints the long text
    const view = { prose: product === 'daily', rainChance: true };
    if (Array.isArray(periods) && periods.some(isUsableForecastPeriod) && periods.some(period => hasPeriodValue(period, view))) {
      return body as ForecastResponse;
    }
    logger.warn('NOAA forecast has no usable period; not cached', {
      service: 'NOAA',
      product,
      entries: Array.isArray(periods) ? periods.length : null,
      securityEvent: true
    });
    const error = noaaEmptyForecastError();
    markLogged(error);
    throw error;
  }

  /**
   * Get cache statistics
   */
  getCacheStats() {
    return this.cache.getStats();
  }

  /**
   * Clear the cache
   */
  clearCache(): void {
    this.cache.clear();
  }

  /**
   * Check whether the NOAA API answers, and how
   * Performs a lightweight health check by requesting a well-known endpoint.
   * Every HTTP status resolves (validateStatus) so the probe reads it itself; the
   * interceptor rewrites rejections, so the catch only records that no answer came.
   * @returns What the probe observed; never rejects
   */
  async checkServiceStatus(): Promise<ServiceProbeResult> {
    const statusPage = 'https://weather-gov.github.io/api/planned-outages';
    try {
      // Use a simple, well-known location (US mainland center) for health check
      const response = await this.client.get('/points/39.8283,-98.5795', {
        timeout: 10000, // Shorter timeout for health check
        validateStatus: () => true
      });

      const httpStatus = response.status;
      const outcome = classifyProbeAnswer(httpStatus, response.data);
      let message: string;
      if (outcome === 'empty_body') {
        message = 'NOAA Weather API answered HTTP 200 with an empty body';
      } else if (outcome === 'ok') {
        message = 'NOAA Weather API answered normally (HTTP 200)';
      } else if (outcome === 'rate_limited') {
        logger.warn('Rate limit exceeded', {
          service: 'NOAA',
          securityEvent: true
        });
        message = 'NOAA Weather API answered HTTP 429: it is rate limiting this caller';
      } else {
        message = `NOAA Weather API answered with HTTP ${httpStatus}`;
      }

      return {
        operational: outcome === 'ok',
        outcome,
        httpStatus,
        message,
        statusPage,
        timestamp: new Date().toISOString()
      };
    } catch {
      return {
        operational: false,
        outcome: 'no_response',
        message: 'No HTTP response from the NOAA Weather API',
        statusPage,
        timestamp: new Date().toISOString()
      };
    }
  }

  /**
   * Convert lat/lon coordinates to NWS grid information
   * This is the first step for getting forecast or observation data
   */
  async getPointData(latitude: number, longitude: number, maxRetries?: number): Promise<PointsResponse> {
    // Validate coordinates (checks for NaN, Infinity, and range)
    validateLatitude(latitude);
    validateLongitude(longitude);

    // Check cache first (if enabled)
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('points', latitude.toFixed(4), longitude.toFixed(4));
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as PointsResponse;
      }

      const url = `/points/${latitude.toFixed(4)},${longitude.toFixed(4)}`;
      const result = await this.makeRequest<PointsResponse>(url, maxRetries);

      // Cache with infinite TTL (grid coordinates never change)
      this.cache.set(cacheKey, result, CacheConfig.ttl.gridCoordinates);
      return result;
    }

    const url = `/points/${latitude.toFixed(4)},${longitude.toFixed(4)}`;
    return this.makeRequest<PointsResponse>(url, maxRetries);
  }

  /**
   * Get forecast for a location using grid coordinates
   */
  async getForecast(office: string, gridX: number, gridY: number, units: 'us' | 'si' = 'us'): Promise<ForecastResponse> {
    const url = `/gridpoints/${office}/${gridX},${gridY}/forecast?units=${units}`;

    // Check cache first (if enabled; units in the key keeps us/si distinct)
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('forecast', office, gridX, gridY, units);
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as ForecastResponse;
      }

      const result = await this.forecastRequest(url, 'daily');

      // Cache with forecast TTL (2 hours)
      this.cache.set(cacheKey, result, CacheConfig.ttl.forecast);
      return result;
    }

    return this.forecastRequest(url, 'daily');
  }

  /**
   * Get hourly forecast for a location using grid coordinates
   */
  async getHourlyForecast(office: string, gridX: number, gridY: number, units: 'us' | 'si' = 'us'): Promise<ForecastResponse> {
    const url = `/gridpoints/${office}/${gridX},${gridY}/forecast/hourly?units=${units}`;

    // Check cache first (if enabled; units in the key keeps us/si distinct)
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('hourly-forecast', office, gridX, gridY, units);
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as ForecastResponse;
      }

      const result = await this.forecastRequest(url, 'hourly');

      // Cache with forecast TTL (2 hours) - hourly forecasts update at same rate as daily
      this.cache.set(cacheKey, result, CacheConfig.ttl.forecast);
      return result;
    }

    return this.forecastRequest(url, 'hourly');
  }

  /**
   * Get gridpoint data for a location using grid coordinates
   * Contains detailed forecast data including fire weather indices
   */
  async getGridpointData(office: string, gridX: number, gridY: number, maxRetries?: number): Promise<import('../types/noaa.js').GridpointResponse> {
    // Check cache first (if enabled)
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('gridpoint', office, gridX, gridY);
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as import('../types/noaa.js').GridpointResponse;
      }

      const url = `/gridpoints/${office}/${gridX},${gridY}`;
      const result = await this.makeRequest<import('../types/noaa.js').GridpointResponse>(url, maxRetries);

      // Cache with forecast TTL (2 hours)
      this.cache.set(cacheKey, result, CacheConfig.ttl.forecast);
      return result;
    }

    const url = `/gridpoints/${office}/${gridX},${gridY}`;
    return this.makeRequest<import('../types/noaa.js').GridpointResponse>(url, maxRetries);
  }

  /**
   * Get gridpoint data for a location using lat/lon (convenience method)
   * This combines getPointData and getGridpointData
   */
  async getGridpointDataByCoordinates(latitude: number, longitude: number, maxRetries?: number): Promise<import('../types/noaa.js').GridpointResponse> {
    const pointData = await this.getPointData(latitude, longitude, maxRetries);
    const { gridId, gridX, gridY } = pointData.properties;
    return this.getGridpointData(gridId, gridX, gridY, maxRetries);
  }

  /**
   * Set only on the stand-in of `get_weather_summary`, never on the client itself. The section of current conditions
   * hands over the note on its station's height, and the summary reads it when all sections have ended: the forecast
   * section can still be reading the height of the point.
   */
  takeHeightNote?: (note: () => string) => void;

  /**
   * The height of the point's forecast cell in metres, from the forecast and gridpoint answers that are in the cache.
   * `null` when there is none, and when two of them differ by more than 1 m: one of them may stand in the same answer.
   * It makes no request and is not counted as a cache hit or miss.
   */
  getKnownElevationM(latitude: number, longitude: number): number | null {
    if (!CacheConfig.enabled) return null;
    const point = this.cache.peek(Cache.generateKey('points', latitude.toFixed(4), longitude.toFixed(4))) as
      PointsResponse | undefined;
    if (point === undefined) return null;
    const { gridId, gridX, gridY } = point.properties;
    const cell = [gridId, gridX, gridY] as const;
    const held = [
      Cache.generateKey('gridpoint', ...cell),
      ...['forecast', 'hourly-forecast'].flatMap(kind => ['us', 'si'].map(units => Cache.generateKey(kind, ...cell, units)))
    ].map(key => this.cache.peek(key) as { properties?: { elevation?: unknown } } | undefined);
    const heights = held.map(answer => nwsElevationM(answer?.properties?.elevation)).filter(height => height !== null);
    return heights.length > 0 && isWithinElevationLimit(Math.max(...heights), Math.min(...heights), 1) ? heights[0] : null;
  }

  /**
   * Get nearest observation stations for a location.
   *
   * Asks the canonical `/gridpoints/{wfo}/{x},{y}/stations` URL, built from the point's grid. NWS
   * answers the shorthand `/points/{lat},{lon}/stations` with a 301 to that URL, and this client
   * never follows a redirect (`maxRedirects: 0`), so the shorthand would fail every US
   * current-conditions request. The `/points` answer is cached with no expiry, so after a point's
   * first request this costs nothing extra. A station-list failure is marked
   * (`markNoaaProductFailure`), because the point has resolved; a `/points` failure is not.
   *
   * NWS answers 200 with an empty list for some points it covers. That list is returned as it is and
   * kept 15 minutes, not 24 hours, so a repair is seen soon. Any other 200 with no usable station is
   * damaged: it rejects with a marked error. A list with some unusable entries is returned without
   * them, with `nearestUnusable` set when the first one was among them. Neither damaged answer is cached, so the next call asks again.
   */
  async getStations(latitude: number, longitude: number, maxRetries?: number): Promise<StationCollectionResponse> {
    const cacheKey = Cache.generateKey('stations', latitude.toFixed(4), longitude.toFixed(4));
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as StationCollectionResponse;
      }
    }

    const pointData = await this.getPointData(latitude, longitude, maxRetries);
    const { gridId, gridX, gridY } = pointData.properties;
    const url = `/gridpoints/${gridId}/${gridX},${gridY}/stations`;
    const body = await this.productRequest<StationCollectionResponse>(url, maxRetries);

    // The body is NWS's, whatever its declared type (G197)
    const features = (body as { features?: unknown } | null | undefined)?.features;
    if (!Array.isArray(features)) {
      logger.warn('NOAA station list has no features array; not cached', { service: 'NOAA' });
      throw unreadableStationListError();
    }
    const usable = (features as unknown[]).filter(isUsableStationEntry);
    if (usable.length < features.length) {
      logger.warn('NOAA station list has unusable entries; not cached', {
        service: 'NOAA',
        entries: features.length,
        unusable: features.length - usable.length
      });
      if (usable.length === 0) {
        throw unreadableStationListError();
      }
      // A copy that is never cached, so the flag cannot outlive this answer
      return isUsableStationEntry(features[0])
        ? { ...body, features: usable }
        : { ...body, features: usable, nearestUnusable: true };
    }

    if (CacheConfig.enabled) {
      // Stations TTL (24 hours - stations rarely change); an empty list is a fault, so 15 minutes
      this.cache.set(
        cacheKey,
        body,
        usable.length === 0 ? CacheConfig.ttl.currentConditions : CacheConfig.ttl.stations
      );
    }
    return body;
  }

  /**
   * The stations of the point's forecast office within 25 km, nearest first, for a point whose own
   * station list is empty.
   *
   * Two small requests, `/offices/{cwa}` and `/stations?id=…`, and the parsed list of the office is
   * kept 24 hours under the office's code. Distances are worked out for each call. A garnish step in
   * front of a contract: it never rejects, never retries, takes at most 6 s in all, and is skipped
   * when that would leave the caller's fallback short of time (`OFFICE_STATION_RESERVE_MS`;
   * a caller with no fallback passes 0). A failure is one log line with no place, office or station in it. An answer with members that
   * cannot be read gives the others, is not kept, and counts as failed when none of them is near.
   */
  async getOfficeStations(
    latitude: number,
    longitude: number,
    fallbackReserveMs: number = OFFICE_STATION_RESERVE_MS
  ): Promise<OfficeStations> {
    const remaining = remainingToolBudgetMs();
    const budgetMs = remaining === undefined
      ? OFFICE_STATION_BUDGET_MS
      : Math.min(OFFICE_STATION_BUDGET_MS, remaining - fallbackReserveMs);
    if (budgetMs <= 0) {
      return this.officeStationsFailed({ reason: 'no time left' });
    }
    try {
      return await runWithToolBudget(budgetMs, () => this.readOfficeStations(latitude, longitude));
    } catch (error) {
      return wasLogged(error)
        ? { stations: [], failed: true }
        : this.officeStationsFailed(describeErrorForLogging(error));
    }
  }

  private officeStationsFailed(why: Record<string, unknown>): OfficeStations {
    logger.info('NWS office stations not available', { service: 'NOAA', ...why });
    return { stations: [], failed: true };
  }

  private async readOfficeStations(latitude: number, longitude: number): Promise<OfficeStations> {
    // A cache hit after `getStations`, unless the cache is off
    const pointData: unknown = await this.getPointData(latitude, longitude, 0);
    const properties = isPlainObject(pointData) ? pointData.properties : undefined;
    const office = isPlainObject(properties) ? properties.cwa : undefined;
    if (typeof office !== 'string' || !NWS_OFFICE_PATTERN.test(office)) {
      // No office to ask, so no list failed
      logger.info('NWS point names no forecast office', { service: 'NOAA' });
      return { stations: [], failed: false };
    }

    const cacheKey = Cache.generateKey('office-stations', office);
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as ListedStation[] | undefined;
      if (cached) {
        return { stations: nearestOfficeStations(cached, latitude, longitude), failed: false };
      }
    }

    // Not `productRequest`: an error here says nothing about the product that the caller asked for
    const codes = parseOfficeStationCodes(await this.makeRequest<unknown>(`/offices/${office}`, 0));
    if (codes === null) {
      return this.officeStationsFailed({ reason: 'office answer not usable' });
    }
    const read = parseOfficeStations(
      await this.makeRequest<unknown>(`/stations?id=${codes.items.join(',')}`, 0),
      codes.items
    );
    if (read === null) {
      return this.officeStationsFailed({ reason: 'station answer not usable' });
    }

    const stations = nearestOfficeStations(read.items, latitude, longitude);
    if (!codes.complete || !read.complete) {
      logger.info('NWS office stations not read whole; not cached', { service: 'NOAA', near: stations.length });
      return { stations, failed: stations.length === 0 };
    }
    if (CacheConfig.enabled) {
      this.cache.set(cacheKey, read.items, CacheConfig.ttl.stations);
    }
    return { stations, failed: false };
  }

  /**
   * Get the latest observation from a station
   */
  async getLatestObservation(stationId: string): Promise<ObservationResponse> {
    // Check cache first (if enabled)
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('latest-observation', stationId);
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as ObservationResponse;
      }

      const url = `/stations/${stationId}/observations/latest`;
      const result = await this.makeRequest<ObservationResponse>(url);

      // Cache with current conditions TTL (15 minutes)
      this.cache.set(cacheKey, result, CacheConfig.ttl.currentConditions);
      return result;
    }

    const url = `/stations/${stationId}/observations/latest`;
    return this.makeRequest<ObservationResponse>(url);
  }

  /**
   * Get observations from a station within a time range. `maxRetries` left out keeps the service's own count.
   */
  async getObservations(
    stationId: string,
    startTime?: Date,
    endTime?: Date,
    limit?: number,
    maxRetries?: number
  ): Promise<ObservationCollectionResponse> {
    // Validate date range if both dates are provided
    if (startTime && endTime) {
      if (startTime > endTime) {
        throw new Error(`Invalid date range: start date (${startTime.toISOString()}) must be before end date (${endTime.toISOString()})`);
      }
    }

    // Validate dates are not in the future
    const now = new Date();
    if (startTime && startTime > now) {
      throw new Error(`Start date (${startTime.toISOString()}) cannot be in the future`);
    }
    if (endTime && endTime > now) {
      throw new Error(`End date (${endTime.toISOString()}) cannot be in the future`);
    }

    let url = `/stations/${stationId}/observations`;

    const params = new URLSearchParams();
    if (startTime) {
      params.append('start', startTime.toISOString());
    }
    if (endTime) {
      params.append('end', endTime.toISOString());
    }
    if (limit) {
      // NOAA refuses a higher limit than its own maximum
      const validLimit = Math.max(1, Math.min(limit, FormatConstants.maxNoaaObservations));
      params.append('limit', validLimit.toString());
    }

    if (params.toString()) {
      url += `?${params.toString()}`;
    }

    // Check cache first (if enabled)
    if (CacheConfig.enabled) {
      const isRecentList = !startTime && !endTime;
      const cacheKey = isRecentList
        ? Cache.generateKey('observations-recent', stationId, limit)
        : Cache.generateKey('observations', stationId, startTime?.toISOString(), endTime?.toISOString(), limit);
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as ObservationCollectionResponse;
      }

      const result = await this.productRequest<ObservationCollectionResponse>(url, maxRetries);

      // A list with no range is "the latest N" (the nulled-latest fallback), so it ages on
      // the observations/latest clock; a ranged query keeps the history rule, from its END
      // (a query with no end is open-ended to now and never final)
      const ttl = isRecentList
        ? CacheConfig.ttl.currentConditions
        : (endTime ? getHistoricalDataTTL(endTime) : CacheConfig.ttl.recentHistorical);
      // A list is cached only when every member is one the reader can read (G7). A body with no
      // features array is not an answer, and a list with an unusable member would fail its reader
      // for the whole TTL: hold nothing, so the next call asks again
      const features = (result as { features?: unknown } | null | undefined)?.features;
      if (!Array.isArray(features)) {
        logger.warn('NOAA observation list has no features array; not cached', {
          service: 'NOAA',
          ranged: !isRecentList
        });
      } else {
        const unusable = (features as unknown[]).filter((member) => !isUsableObservationMember(member)).length;
        if (unusable > 0) {
          logger.warn('NOAA observation list has unusable members; not cached', {
            service: 'NOAA',
            ranged: !isRecentList,
            unusable
          });
        } else {
          this.cache.set(cacheKey, result, ttl);
        }
      }
      return result;
    }

    return this.productRequest<ObservationCollectionResponse>(url, maxRetries);
  }

  /**
   * Get historical observations for a location (convenience method)
   */
  async getHistoricalObservations(
    latitude: number,
    longitude: number,
    startTime: Date,
    endTime: Date,
    limit?: number
  ): Promise<ObservationCollectionResponse> {
    // Validate date range
    if (startTime > endTime) {
      throw new Error(`Invalid date range: start date (${startTime.toISOString()}) must be before end date (${endTime.toISOString()})`);
    }

    // Validate dates are not in the future
    const now = new Date();
    if (startTime > now) {
      throw new Error(`Start date (${startTime.toISOString()}) cannot be in the future`);
    }
    if (endTime > now) {
      throw new Error(`End date (${endTime.toISOString()}) cannot be in the future`);
    }

    const stations = await this.getStations(latitude, longitude);

    if (stations.features.length === 0) {
      throw noNearbyStationError();
    }
    // The rows name no station and no distance, so a farther one must not stand in unsaid
    if (stations.nearestUnusable) {
      throw unreadableStationListError();
    }

    // Get observations from the nearest station
    const stationId = stations.features[0].properties.stationIdentifier;
    return this.getObservations(stationId, startTime, endTime, limit);
  }

  /**
   * Get active weather alerts for a location
   * @param latitude Latitude coordinate
   * @param longitude Longitude coordinate
   * @param activeOnly Whether to filter to only active alerts (default: true)
   * @param maxRetries Overrides the service's retry count; garnish callers pass 0
   * @returns Collection of weather alerts
   *
   * A point NWS refuses as out of bounds rejects with `NwsAlertsPointOutOfBoundsError`, logged once
   * at info and marked (`loggedFailure.ts`), and the verdict is cached on the `alerts` TTL.
   *
   * A body that is no alert list rejects with a marked `ServiceUnavailableError`. A list with an entry that
   * cannot be read is returned whole, and the caller must count that entry. Neither is ever cached.
   */
  async getAlerts(
    latitude: number,
    longitude: number,
    activeOnly: boolean = true,
    maxRetries?: number
  ): Promise<AlertCollectionResponse> {
    // Validate coordinates (checks for NaN, Infinity, and range)
    validateLatitude(latitude);
    validateLongitude(longitude);

    // Check cache first (if enabled)
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey(
        'alerts',
        latitude.toFixed(4),
        longitude.toFixed(4),
        activeOnly ? 'active' : 'all'
      );
      const cached = this.cache.get(cacheKey);
      if (cached === NWS_ALERTS_OUT_OF_BOUNDS) {
        // The cached verdict: a fresh, marked error, with no request and no log line.
        const refused = new NwsAlertsPointOutOfBoundsError();
        markLogged(refused);
        throw refused;
      }
      if (cached) {
        return cached as AlertCollectionResponse;
      }

      // Query alerts using point parameter
      const url = activeOnly
        ? `/alerts/active?point=${latitude.toFixed(4)},${longitude.toFixed(4)}`
        : `/alerts?point=${latitude.toFixed(4)},${longitude.toFixed(4)}`;

      const damagedBefore = this.damagedAlertLists;
      let result: AlertCollectionResponse;
      try {
        result = await this.alertsRequest(url, maxRetries);
      } catch (error) {
        if (error instanceof NwsAlertsPointOutOfBoundsError) {
          this.noteAlertsOutOfBounds(error);
          // A collection an overlapping request cached meanwhile wins: a late refusal must not
          // replace a warning already received. Neither must it follow a list that was not cached
          // because an entry of it is damaged. Read and write in one synchronous run (G20).
          if (this.cache.get(cacheKey) === undefined && this.damagedAlertLists === damagedBefore) {
            this.cache.set(cacheKey, NWS_ALERTS_OUT_OF_BOUNDS, CacheConfig.ttl.alerts);
          }
        }
        throw error;
      }

      // A list with a damaged entry is not kept, so the next call asks again. It is an answer of NWS for
      // this point all the same, so it ends a refusal that an overlapping request cached.
      if (!result.features.every(isReadableNwsAlert)) {
        if (this.cache.get(cacheKey) === NWS_ALERTS_OUT_OF_BOUNDS) {
          this.cache.delete(cacheKey);
        }
        return result;
      }

      // Cache with alerts TTL (5 minutes - alerts can change rapidly)
      this.cache.set(cacheKey, result, CacheConfig.ttl.alerts);
      return result;
    }

    // Query alerts using point parameter
    const url = activeOnly
      ? `/alerts/active?point=${latitude.toFixed(4)},${longitude.toFixed(4)}`
      : `/alerts?point=${latitude.toFixed(4)},${longitude.toFixed(4)}`;

    try {
      return await this.alertsRequest(url, maxRetries);
    } catch (error) {
      if (error instanceof NwsAlertsPointOutOfBoundsError) {
        this.noteAlertsOutOfBounds(error);
      }
      throw error;
    }
  }

  /**
   * One alerts request. The body is checked after the retry ladder, so a 200 with a damaged body is asked
   * once and logged once: counts only, never the URL or upstream text.
   */
  private async alertsRequest(url: string, maxRetries?: number): Promise<AlertCollectionResponse> {
    const body = await this.makeRequest<unknown>(url, maxRetries);
    if (!isNwsAlertList(body)) {
      logger.warn('NWS answered an alerts request with no alert list; not cached', {
        service: 'NOAA',
        entries: null,
        securityEvent: true
      });
      const error = new ServiceUnavailableError(
        'NOAA',
        'NWS answered, but its alert list could not be read. This is not an all-clear.'
      );
      markLogged(error);
      throw error;
    }
    const unreadable = body.features.filter(entry => !isReadableNwsAlert(entry)).length;
    if (unreadable > 0) {
      this.damagedAlertLists++;
      logger.warn('NWS alert list has entries that cannot be read; not cached', {
        service: 'NOAA',
        entries: body.features.length,
        unreadable,
        securityEvent: true
      });
    }
    return body;
  }

  /**
   * The one log line of an out-of-bounds refusal: info, no coordinate, URL or upstream text (it is a
   * coverage answer, not a security event), then the mark, so the banner's catch writes nothing.
   */
  private noteAlertsOutOfBounds(error: NwsAlertsPointOutOfBoundsError): void {
    logger.info('NWS alerts: point is outside the NWS alert area', { service: 'NOAA', status: 400 });
    markLogged(error);
  }

  /**
   * NWPS (National Water Prediction Service) Methods for River Gauges
   */

  /**
   * Get a specific river gauge by its NWSLI identifier
   * @param lid 5-character NWSLI identifier (e.g., "LOLT2")
   * @returns River gauge data with current conditions and flood stages
   */
  async getNWPSGauge(lid: string): Promise<NWPSGauge> {
    // Check cache first (if enabled)
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('nwps-gauge', lid);
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as NWPSGauge;
      }

      const response = await this.nwpsClient.get<NWPSGauge>(`/gauges/${lid}`);
      const result = response.data;

      // Flood-stage thresholds and crests are gauge metadata, revised ~annually.
      this.cache.set(cacheKey, result, CacheConfig.ttl.nwpsGaugeDetail);
      return result;
    }

    const response = await this.nwpsClient.get<NWPSGauge>(`/gauges/${lid}`);
    return response.data;
  }

  /**
   * Get stage/flow time series data for a specific gauge
   * @param lid 5-character NWSLI identifier
   * @returns Time series of stage and flow data
   */
  async getNWPSStageFlow(lid: string): Promise<NWPSStageFlowResponse> {
    // Check cache first (if enabled)
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('nwps-stageflow', lid);
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as NWPSStageFlowResponse;
      }

      const response = await this.nwpsClient.get<NWPSStageFlowResponse>(`/gauges/${lid}/stageflow`);
      const result = response.data;

      // Per-refresh readings: the same status clock as the bounding-box list.
      this.cache.set(cacheKey, result, CacheConfig.ttl.nwpsGaugeStatus);
      return result;
    }

    const response = await this.nwpsClient.get<NWPSStageFlowResponse>(`/gauges/${lid}/stageflow`);
    return response.data;
  }

  /**
   * Get NWPS river gauges within a bounding box
   * The list carries each gauge's live observed and forecast status, so it is
   * cached on the status clock. A failure propagates with the error handleError
   * mapped; there is no fallback (the whole-catalogue pull was removed, RF-27).
   *
   * The box is rounded outward to 2 decimal places once, and the cache key and the
   * request both use the rounded edges. They must match: callers whose boxes round
   * to the same key share one answer, so that answer has to cover all of their
   * boxes. The list can therefore hold gauges just outside the caller's box; the
   * caller filters by distance.
   * @param west Western longitude boundary
   * @param south Southern latitude boundary
   * @param east Eastern longitude boundary
   * @param north Northern latitude boundary
   * @returns The usable gauges within the rounded bounding box, with the places of the others in `unusable`
   */
  async getNWPSGaugesInBoundingBox(
    west: number,
    south: number,
    east: number,
    north: number
  ): Promise<NWPSGaugeList> {
    // Validate bounding box
    validateLongitude(west);
    validateLongitude(east);
    validateLatitude(south);
    validateLatitude(north);

    if (west >= east) {
      throw new Error('Invalid bounding box: west longitude must be less than east longitude');
    }
    if (south >= north) {
      throw new Error('Invalid bounding box: south latitude must be less than north latitude');
    }

    // One rounded box for the key and the request, so the key never names a
    // box other than the one that was asked for.
    const box = roundBoxOutward({ minLat: south, minLon: west, maxLat: north, maxLon: east }, 2);

    // Check cache first (if enabled)
    const bboxKey = `${box.minLon.toFixed(2)},${box.minLat.toFixed(2)},${box.maxLon.toFixed(2)},${box.maxLat.toFixed(2)}`;
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('nwps-gauges-bbox', bboxKey);
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as NWPSGaugeList;
      }
    }

    // NWPS API supports bounding box queries via query parameters.
    // The endpoint requires bbox.{xmin,ymin,xmax,ymax} plus an srid; without
    // them it ignores the filter and returns the entire ~13MB gauge catalog.
    const params = {
      'bbox.xmin': box.minLon.toString(),
      'bbox.ymin': box.minLat.toString(),
      'bbox.xmax': box.maxLon.toString(),
      'bbox.ymax': box.maxLat.toString(),
      srid: 'EPSG_4326'
    };

    const response = await this.nwpsClient.get<NWPSGaugesResponse>('/gauges', { params });
    const result = usableNWPSGauges(response.data);

    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('nwps-gauges-bbox', bboxKey);
      this.cache.set(cacheKey, result, CacheConfig.ttl.nwpsGaugeStatus);
    }

    return result;
  }

  /**
   * The newest text product (AFD, HWO or SRF) of one forecast office (GD1). Two requests, neither retried
   * (G132): the office's list, then the newest member. `/latest` is not used: it answers HTTP 500 for
   * an office with no product, which cannot be told from a failure. An empty list is the typed
   * not-published sentinel; a missing or wrong-shaped envelope throws (G4). The resolved answer,
   * sentinel included, is cached for `alerts`; a failure never is. Same-key pulls share one request;
   * dedupe stays on when the cache is disabled (G169).
   */
  async getLatestTextProduct(
    productType: NwsTextProductType,
    office: string
  ): Promise<NwsTextProduct | typeof NWS_PRODUCT_NOT_PUBLISHED> {
    if (productType !== 'AFD' && productType !== 'HWO' && productType !== 'SRF') {
      throw new Error('Invalid NWS product type: must be AFD, HWO or SRF');
    }
    if (typeof office !== 'string' || !NWS_OFFICE_PATTERN.test(office)) {
      throw new Error('Invalid NWS office: must be three upper-case letters');
    }

    const cacheKey = Cache.generateKey('nws-product', productType, office);
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as NwsTextProduct | typeof NWS_PRODUCT_NOT_PUBLISHED | undefined;
      if (cached !== undefined) {
        return cached;
      }
    }

    return sharedPull(
      this.productInFlight,
      cacheKey,
      () =>
        (async () => {
          const result = await this.pullLatestTextProduct(productType, office);
          if (CacheConfig.enabled) {
            this.cache.set(cacheKey, result, CacheConfig.ttl.alerts);
          }
          return result;
        })(),
      () => {
        // handleError's ECONNABORTED answer; a timeout logs nothing.
        throw new ServiceUnavailableError('NOAA', budgetTimeoutError());
      }
    );
  }

  private async pullLatestTextProduct(
    productType: NwsTextProductType,
    office: string
  ): Promise<NwsTextProduct | typeof NWS_PRODUCT_NOT_PUBLISHED> {
    const list = await this.makeRequest<unknown>(`/products/types/${productType}/locations/${office}`, 0);
    if (!isPlainObject(list) || !Array.isArray((list as NwsProductListResponse)['@graph'])) {
      throw unusableProductAnswer();
    }
    const items = (list as NwsProductListResponse)['@graph'] as unknown[];
    if (items.length === 0) {
      return NWS_PRODUCT_NOT_PUBLISHED;
    }

    // Order is not trusted: the greatest parsed issuanceTime wins; an unusable member is skipped.
    let newestId: string | undefined;
    let newestTime = '';
    let newestMs = -Infinity;
    for (const item of items) {
      if (!isPlainObject(item) || typeof item.id !== 'string' || !NWS_PRODUCT_ID_PATTERN.test(item.id)) {
        continue;
      }
      const ms = typeof item.issuanceTime === 'string' ? Date.parse(item.issuanceTime) : NaN;
      if (Number.isFinite(ms) && ms > newestMs) {
        newestMs = ms;
        newestId = item.id;
        newestTime = item.issuanceTime as string;
      }
    }
    if (newestId === undefined) {
      throw unusableProductAnswer();
    }

    const product = await this.makeRequest<unknown>(`/products/${newestId}`, 0);
    if (!isPlainObject(product)) {
      throw unusableProductAnswer();
    }
    const body = product as NwsProductResponse;
    if (typeof body.productText !== 'string' || body.productText.trim() === '') {
      throw unusableProductAnswer();
    }
    return {
      id: newestId,
      issuanceTime: newestTime,
      productText: body.productText
    };
  }
}
