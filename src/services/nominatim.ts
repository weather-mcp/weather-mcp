/**
 * Reverse client for the Nominatim API, country level only.
 * Documentation: https://nominatim.org/release-docs/latest/api/Reverse/
 *
 * Nominatim is the geocoding service powering OpenStreetMap. This service
 * resolves a coordinate to a country code. Forward (name to coordinates)
 * search lives in `GeocodingService` (`geocoding.ts`), whose Nominatim
 * provider shares this service's request spacer.
 *
 * Usage Policy: https://operations.osmfoundation.org/policies/nominatim/
 * - Maximum 1 request per second
 * - Requires User-Agent header
 * - No bulk geocoding
 *
 * This server enforces the one-per-second limit **per process**, across both
 * of its Nominatim clients (this service and `GeocodingService`'s provider),
 * when the composition root hands them one `RequestSpacer`. Several server
 * processes on one host each honour it separately and together do not.
 * Revisit if a Nominatim 429 or 403 appears on a host running more than one
 * instance.
 */

import axios, { AxiosInstance, AxiosError, AxiosResponse } from 'axios';
import type {
  NominatimErrorResponse,
  NominatimReverseResponse
} from '../types/nominatim.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger, redactCoordinatesForLogging, isPiiLoggingEnabled } from '../utils/logger.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { getUserAgent } from '../utils/version.js';
import { markLogged } from '../utils/loggedFailure.js';
import { RequestSpacer } from '../utils/requestSpacer.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import {
  RateLimitError,
  ServiceUnavailableError,
  InvalidLocationError,
  ApiError
} from '../errors/ApiError.js';

/** 1 request per second (Nominatim usage policy). */
export const NOMINATIM_MIN_INTERVAL_MS = 1000;

/**
 * Response-size cap. Design sweep 2026-11-27: `/search?q=Springfield&limit=50` with address,
 * extra-tag and name details was 34,863 decoded bytes. ≥ 8× that gives the 2 MiB floor.
 */
const NOMINATIM_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** The fixed user-facing sentence of an oversize Nominatim answer. */
const NOMINATIM_TOO_LARGE_MESSAGE = 'Nominatim response too large';

/** The fixed user-facing sentence of a `/reverse` answer whose country code this server cannot read. */
const NOMINATIM_MALFORMED_COUNTRY_MESSAGE = 'Nominatim returned a country code this server cannot read.';

/** A well-formed country code once trimmed and lowercased: ISO 3166-1 alpha-2. */
const COUNTRY_CODE_PATTERN = /^[a-z]{2}$/;

const NOMINATIM_HELP_LINKS = [
  'https://nominatim.org/release-docs/latest/api/Search/',
  'https://wiki.openstreetmap.org/wiki/Nominatim'
];

/**
 * Observer of a `reverseCountry` lookup's rate-limit queue wait. Called at most once,
 * synchronously, with the wait (ms, possibly fractional) the shared spacer assigned to this
 * lookup's request, only when that wait is greater than zero. Never called for a cache hit,
 * a joined in-flight pull or a refused wait. A throw is ignored.
 */
export type QueueWaitObserver = (waitMs: number) => void;

/**
 * What `handleError` reads: an axios error, or the spacer's spent-budget rejection (a plain `Error`
 * with code `ECONNABORTED` and no response).
 */
type NominatimFailure = Error & Pick<AxiosError, 'code' | 'response'>;

/** A value's kind for the malformed-answer warn: never the value itself. */
function describeValueType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Classify a fulfilled `/reverse` body, read as `unknown` (G197: the interceptor sanitizes
 * failures only, so a 200 reaches here with whatever types the upstream sent).
 *
 * - `error` truthy, `address` missing or null, or `country_code` undefined, null or `''`:
 *   no country (`null`), a result.
 * - a `country_code` string that trims and lowercases to two letters: that code.
 * - a body that is not a non-array object (null, undefined, a boolean, a number, a string, an
 *   array), a present `address` that is not a non-array object, or any other
 *   `country_code` (wrong length, digits, whitespace only, a number, an object, a boolean):
 *   malformed. One fixed warn with the value's type only (never the value, never the point),
 *   then a fixed `ServiceUnavailableError`.
 */
function classifyReverseAnswer(body: unknown): string | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    logger.warn('Nominatim reverse answer has a malformed body', {
      service: 'Nominatim',
      valueType: describeValueType(body),
      securityEvent: true
    });
    throw new ServiceUnavailableError('Nominatim', NOMINATIM_MALFORMED_COUNTRY_MESSAGE);
  }

  const record = body as { error?: unknown; address?: unknown };
  if (record.error) {
    return null;
  }

  const address = record.address;
  if (address === undefined || address === null) {
    return null;
  }
  if (typeof address !== 'object' || Array.isArray(address)) {
    logger.warn('Nominatim reverse answer has a malformed address', {
      service: 'Nominatim',
      valueType: describeValueType(address),
      securityEvent: true
    });
    throw new ServiceUnavailableError('Nominatim', NOMINATIM_MALFORMED_COUNTRY_MESSAGE);
  }

  const raw = (address as { country_code?: unknown }).country_code;
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  if (typeof raw === 'string') {
    const code = raw.trim().toLowerCase();
    if (COUNTRY_CODE_PATTERN.test(code)) {
      return code;
    }
  }

  logger.warn('Nominatim reverse answer has a malformed country code', {
    service: 'Nominatim',
    valueType: typeof raw,
    securityEvent: true
  });
  throw new ServiceUnavailableError('Nominatim', NOMINATIM_MALFORMED_COUNTRY_MESSAGE);
}

export interface NominatimServiceConfig {
  baseURL?: string;
  timeout?: number;
  /** Request-start budget. Share one instance to share the budget; omitted ⇒ a private one. */
  spacer?: RequestSpacer;
}

export class NominatimService {
  private client: AxiosInstance;
  private cache: Cache;
  private readonly spacer: RequestSpacer;
  // Single-flight: concurrent lookups for one cache key share one request.
  // Entries are deleted in `finally`, so a rejected pull is never kept.
  private readonly reverseInFlight = new Map<string, Promise<string | null>>();

  constructor(config: NominatimServiceConfig = {}) {
    const {
      baseURL = 'https://nominatim.openstreetmap.org',
      timeout = CacheConfig.apiTimeoutMs
    } = config;

    this.cache = new Cache(CacheConfig.maxSize);
    this.spacer = config.spacer ?? new RequestSpacer(NOMINATIM_MIN_INTERVAL_MS);

    this.client = axios.create({
      baseURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: NOMINATIM_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
      // One request a second: a repeat would start outside the spacer.
      repeatOnReset: false,
    });

    // Add response interceptor for error handling
    this.client.interceptors.response.use(
      (response: AxiosResponse) => response,
      (error: AxiosError) => this.handleError(error)
    );
  }

  /**
   * Handle API errors with helpful status information
   * @private
   */
  private async handleError(error: NominatimFailure): Promise<never> {
    // An oversize answer, checked *before* the `response` branch: the rejection carries no `response`,
    // so it would otherwise reach the generic branch and forward the raw axios text. Gated on the code
    // *and* the message, so another ERR_BAD_RESPONSE keeps today's path.
    if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
      throw new ApiError(
        NOMINATIM_TOO_LARGE_MESSAGE,
        502,
        'Nominatim',
        `${NOMINATIM_TOO_LARGE_MESSAGE}: the service answered with more data than this server accepts.`,
        NOMINATIM_HELP_LINKS,
        false
      );
    }

    if (error.response) {
      const status = error.response.status;

      // A 3xx is never followed (`maxRedirects: 0`), so it is a fixed error, decided before any read of
      // the body, which may be null or a string here.
      if (status >= 300 && status < 400) {
        throw new ApiError(
          `Nominatim returned status ${status}`,
          status,
          'Nominatim',
          `Nominatim returned status ${status}, a redirect this server does not follow.`,
          NOMINATIM_HELP_LINKS,
          false
        );
      }

      const data = error.response.data as NominatimErrorResponse;

      // Bad request
      if (status === 400) {
        // `data.error` is upstream text about the request and can quote what was sent (the
        // coordinates), so default logs carry only the fixed fields; LOG_PII adds it.
        logger.warn('Invalid request parameters', {
          service: 'Nominatim',
          ...(isPiiLoggingEnabled() ? { error: data.error } : {}),
          securityEvent: true
        });
        const invalid = new InvalidLocationError(
          'Nominatim',
          `${data.error || 'Invalid request parameters'}\n\n` +
          'Please verify:\n' +
          '- Search query is at least 2 characters\n' +
          '- Query contains valid location information'
        );
        // Logged above: a degrading caller reads the mark and does not warn again.
        markLogged(invalid);
        throw invalid;
      }

      // Rate limit error
      if (status === 429) {
        logger.warn('Rate limit exceeded', {
          service: 'Nominatim',
          securityEvent: true
        });
        const limited = new RateLimitError('Nominatim');
        markLogged(limited);
        throw limited;
      }

      // Forbidden - usually indicates missing User-Agent or abuse
      if (status === 403) {
        logger.error('Nominatim access forbidden', undefined, {
          service: 'Nominatim',
          status: 403
        });
        throw new ApiError(
          'Nominatim API access denied',
          403,
          'Nominatim',
          'Access forbidden. This may indicate a policy violation.',
          ['https://operations.osmfoundation.org/policies/nominatim/']
        );
      }

      // Server errors
      if (status >= 500) {
        throw new ServiceUnavailableError('Nominatim', error);
      }

      // Other errors
      throw new ApiError(
        `Nominatim API error (${status})`,
        status,
        'Nominatim',
        data.error || 'Request failed',
        [
          'https://nominatim.org/release-docs/latest/api/Search/',
          'https://wiki.openstreetmap.org/wiki/Nominatim'
        ]
      );
    }

    // Network errors
    if (error.code === 'ECONNABORTED') {
      throw new ServiceUnavailableError('Nominatim', error);
    }

    if (error.code === 'ENOTFOUND' || error.code === 'ECONNREFUSED') {
      throw new ServiceUnavailableError('Nominatim', error);
    }

    // Generic error
    throw new ApiError(
      `Nominatim API request failed: ${error.message}`,
      500,
      'Nominatim',
      `Request failed: ${error.message}`,
      [
        'https://nominatim.org/release-docs/latest/api/Search/',
        'https://wiki.openstreetmap.org/wiki/Nominatim'
      ],
      true
    );
  }

  /**
   * Enforce rate limiting (1 request per second as per Nominatim usage policy).
   * The budget is shared with every holder of the same `RequestSpacer`; the
   * slot is reserved synchronously, so concurrent callers start one interval
   * apart.
   * @private
   */
  private async enforceRateLimit(onQueueWait?: QueueWaitObserver): Promise<void> {
    await this.spacer.reserve((waitMs) => {
      logger.info('Rate limiting: waiting before next request', {
        service: 'Nominatim',
        // The spacer's monotonic clock reads fractional ms; log whole ms.
        waitTimeMs: Math.round(waitMs)
      });
      // A caller's timing hint: it may never break the reservation (a throw here would
      // escape `reserve` after the slot is written). The raw wait is passed, not the log value.
      try {
        onQueueWait?.(waitMs);
      } catch {
        // ignored
      }
    });
  }

  /**
   * Resolve the country at a coordinate via Nominatim reverse geocoding
   * (country-level only — `zoom=3`, the privacy-minimal request for this
   * purpose).
   *
   * Open ocean / unresolvable coordinates return HTTP 200 with
   * `{"error": "Unable to geocode"}` — that is a *result* (no country),
   * not a failure, and is cached like any other answer: countries don't
   * move, so a permanent cache applies even to "no country" answers.
   *
   * @param latitude - Latitude
   * @param longitude - Longitude
   * @param onQueueWait - Optional observer of this lookup's rate-limit queue wait; see
   *   `QueueWaitObserver`. A caller that joins another caller's in-flight pull for the
   *   same point has its observer dropped.
   * @returns Lowercased ISO 3166-1 alpha-2 country code (trimmed), or `null` if the
   *   point has no resolvable country (e.g. open ocean). Both are cached.
   * @throws ServiceUnavailableError with a fixed message when the answer is present but
   *   unreadable (a country code that is not two letters, a non-string code, a non-object
   *   `address`, or a body that is not a non-array object). That answer is not cached, so the
   *   next call asks again.
   */
  async reverseCountry(
    latitude: number,
    longitude: number,
    onQueueWait?: QueueWaitObserver
  ): Promise<string | null> {
    // One point, rounded to 4 dp (~11 m), is the cache key, the single-flight key and the
    // request, so the answer stored under a key is the answer for that key's own point,
    // whoever asked first. `+ 0` folds -0 into 0: one key and one request value per point.
    const lat = Number(latitude.toFixed(4)) + 0;
    const lon = Number(longitude.toFixed(4)) + 0;
    const cacheKey = Cache.generateKey('reverse-country', lat.toFixed(4), lon.toFixed(4));

    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey);
      if (cached !== undefined) {
        // The same 4 dp point the request line logs: two values redacted apart could bound the point.
        logger.info('Nominatim reverse-country cache hit', redactCoordinatesForLogging(lat, lon));
        return cached as string | null;
      }
    }

    // No await between this check and the publish below (G20); memo published
    // before the body runs (G113).
    return sharedPull(
      this.reverseInFlight,
      cacheKey,
      () => Promise.resolve().then(() => this.fetchReverseCountry(lat, lon, cacheKey, onQueueWait)),
      () => {
        // handleError's ECONNABORTED answer; a timeout logs nothing.
        throw new ServiceUnavailableError('Nominatim', budgetTimeoutError());
      }
    );
  }

  /**
   * The network half of `reverseCountry`, run once per in-flight key. It receives the
   * 4 dp point `reverseCountry` keyed on, and sends and logs exactly that point.
   * @private
   */
  private async fetchReverseCountry(
    latitude: number,
    longitude: number,
    cacheKey: string,
    onQueueWait?: QueueWaitObserver
  ): Promise<string | null> {
    try {
      await this.enforceRateLimit(onQueueWait);
    } catch (error) {
      // The spacer refuses a wait the tool budget cannot cover with the seam's spent-budget error
      // (a plain Error, code ECONNABORTED); handleError gives it the ServiceUnavailableError a
      // request timeout gets. Anything else (the spacer's injection error) propagates unchanged.
      const spacerError = error as NominatimFailure;
      if (spacerError instanceof Error && spacerError.code === 'ECONNABORTED') {
        return this.handleError(spacerError);
      }
      throw error;
    }

    const params = {
      lat: latitude,
      lon: longitude,
      format: 'jsonv2',
      zoom: 3
    };

    logger.info('Nominatim reverse geocoding request', redactCoordinatesForLogging(latitude, longitude));
    const response = await this.client.get<NominatimReverseResponse>('/reverse', { params });

    // Synchronous, before the cache write: a malformed answer throws here and is never cached (G7).
    const countryCode = classifyReverseAnswer(response.data as unknown);

    if (CacheConfig.enabled) {
      this.cache.set(cacheKey, countryCode, CacheConfig.ttl.reverseCountry);
    }

    return countryCode;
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
}
