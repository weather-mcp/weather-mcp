/**
 * Service for interacting with the Open-Meteo APIs
 * Documentation:
 * - Historical Weather: https://open-meteo.com/en/docs/historical-weather-api
 * - Forecast: https://open-meteo.com/en/docs
 * - Geocoding: https://open-meteo.com/en/docs/geocoding-api
 * - Air Quality: https://open-meteo.com/en/docs/air-quality-api
 * - Marine: https://open-meteo.com/en/docs/marine-weather-api
 */

import axios, { AxiosInstance, AxiosError, AxiosResponse } from 'axios';
import type {
  OpenMeteoHistoricalResponse,
  OpenMeteoErrorResponse,
  OpenMeteoForecastResponse,
  OpenMeteoAirQualityResponse,
  OpenMeteoMarineResponse,
  OpenMeteoSeaLevelResponse,
  OpenMeteoFloodResponse,
  OpenMeteoModelComparisonResponse,
  OpenMeteoEnsembleResponse,
  OpenMeteoNowcastResponse,
  OpenMeteoSeasonalResponse,
  ClimateNormals
} from '../types/openmeteo.js';
import { IANAZone } from 'luxon';
import { Cache } from '../utils/cache.js';
import { CacheConfig, getHistoricalDataTTL } from '../config/cache.js';
import { validateLatitude, validateLongitude } from '../utils/validation.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { logger, redactCoordinatesForLogging, describeErrorForLogging, isPiiLoggingEnabled } from '../utils/logger.js';
import { isReusableGrid } from '../utils/riverDischarge.js';
import { dropPastDates, hasReusableTimeAxes, localMidnightsBetween, type PastDaysBody } from '../utils/pastDays.js';
import { clockZoneOfAnswer, isValidTimezone, zoneNameFromCoords } from '../utils/timezone.js';
import { ANSWER_MISMATCH, hasHoursOf, joinPeriods, standardOffsetLabel, type PastPeriod, type PastPeriodsRequest, type PastUtcRequest } from '../utils/pastClock.js';
import { UNREADABLE_TIMES, isReadable } from '../utils/unfinishedDay.js';
import { isWholeHourlyAxis } from '../utils/answerClock.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { markLogged, wasLogged } from '../utils/loggedFailure.js';
import {
  CLIMATE_TREND_DAILY_VARIABLES,
  CLIMATE_TREND_FIRST_YEAR,
  CLIMATE_TREND_MODEL,
  CLIMATE_TREND_RATE_LIMIT_MESSAGE,
  CLIMATE_TREND_TABLE_KIND,
  ClimateTrendShapeError,
  ClimateTrendUnitError,
  getClimateTrendTableCacheKey,
  parseClimateTrendDaily,
  roundCoordinate,
  type AnnualClimateTable,
} from '../utils/climateTrend.js';
import {
  computeNormalsTable,
  getNormalsTableCacheKey,
  isCompleteNormalsResponse,
  NORMALS_TABLE_KIND,
  type NormalsTable
} from '../utils/normals.js';
import type { ArchiveTableStore } from './archiveTableStore.js';
import { getUserAgent } from '../utils/version.js';
import { classifyProbeAnswer, type ServiceProbeResult } from '../utils/serviceStatusProbe.js';
import { UnitPreferences, IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../config/units.js';
import { openMeteoUnitParams } from '../utils/unitFormat.js';
import { SEA_LEVEL_PAST_HOURS, SEA_LEVEL_FORECAST_HOURS } from '../utils/modelledTide.js';
import { COMPARISON_MODELS } from '../utils/modelComparison.js';
import { ENSEMBLE_MODEL, ensembleMembers, memberKey } from '../utils/ensembleSpread.js';
import { isInCamsEuropeBox } from '../utils/airQuality.js';
import {
  classifyNowcastResponse,
  liveQuarterIndices,
  msUntilNextQuarter,
  NOWCAST_REQUEST_QUARTERS,
  QUARTER_MS,
  selectNowcastModel,
  type NowcastModel
} from '../utils/nowcast.js';
import { isSeasonalNotCovered } from '../utils/seasonalOutlook.js';
import {
  AGRI_FORECAST_DAYS,
  AgricultureShapeError,
  AgricultureUnitError,
  SOIL_MOISTURE_LAYERS,
  SOIL_TEMPERATURE_DEPTHS,
  dropForecastDates,
  parseAgriculturalForecast,
  seasonDaysFromArchive,
  type AgriculturalForecast
} from '../utils/agriculture.js';
import type { DegreeDayInput } from '../utils/degreeDays.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { backoffFitsToolBudget, markSkippedBackoff, remainingToolBudgetMs } from '../utils/toolBudget.js';
import {
  RateLimitError,
  ServiceUnavailableError,
  InvalidLocationError,
  DataNotFoundError,
  ApiError,
  isRetryableError
} from '../errors/ApiError.js';

/** Fixed-text mapping of an agriculture parse refusal; any other error propagates unchanged. */
function mapAgricultureRefusal(error: unknown, subject: string): unknown {
  if (error instanceof AgricultureUnitError) {
    return new DataNotFoundError('OpenMeteo', `${subject} is not in the expected units`);
  }
  if (error instanceof AgricultureShapeError) {
    return new DataNotFoundError('OpenMeteo', `${subject} is not usable at this location`);
  }
  return error;
}

/**
 * Compact signature of the unit preferences that affect an Open-Meteo request,
 * used to keep cache entries for different unit systems distinct.
 */
function unitSignature(prefs: UnitPreferences): string {
  return `${prefs.temperature}-${prefs.windSpeed}-${prefs.precipitation}`;
}

/**
 * The nowcast request resolves a 400 as a response instead of rejecting it.
 *
 * The forecast client's response interceptor sends every rejected request
 * through `handleError`, which logs a 400 as a `securityEvent` and throws
 * `InvalidLocationError` before any caller can look at it. A point outside
 * the HRRR / ICON-D2 domain answers 400 with a fixed reason, and that is an
 * expected outcome, not an attack. Resolving the 400 lets `getNowcast`
 * classify it first; every 400 that is not the no-data answer is handed to
 * `handleError` unchanged.
 */
export function nowcastValidateStatus(status: number): boolean {
  return (status >= 200 && status < 300) || status === 400;
}

/** What the count of local midnights reads from a body. Third-party values, so each is checked. */
type MidnightBody = PastDaysBody & { latitude?: unknown; longitude?: unknown; utc_offset_seconds?: unknown; receivedAt?: number };

/** A stored forecast body, whole, and when it arrived (epoch ms). Holds no cut state (G7). */
interface ForecastEntry {
  body: MidnightBody;
  receivedAt: number;
}

/**
 * The zone to count local midnights in. A zone name that Node cannot read (one newer than its zone data) or that
 * names this computer's own zone (`local`) gives the clock of `clockZoneOfAnswer`: the zone at the coordinates, or the
 * body's own offset where that zone has another one. Without an offset the zone can be an hour off near a border,
 * where counting no midnight would keep yesterday for the whole lifetime of the entry. `undefined`, so that nothing is
 * cut, for a body that names no zone, and for such a name without two usable coordinates.
 *
 * `arrivedMs` is when the body arrived, never the instant of a later read: its offset is the one of that moment (G354).
 */
function midnightZone({ timezone, latitude, longitude, utc_offset_seconds }: MidnightBody, arrivedMs: number): unknown {
  if (typeof timezone !== 'string' || timezone === '') return undefined;
  if (IANAZone.isValidZone(timezone)) return timezone;
  if (typeof latitude !== 'number' || !(Math.abs(latitude) <= 90)) return undefined;
  if (typeof longitude !== 'number' || !(Math.abs(longitude) <= 180)) return undefined;
  return clockZoneOfAnswer(timezone, utc_offset_seconds, latitude, longitude, arrivedMs);
}

function isForecastEntry(value: unknown): value is ForecastEntry {
  if (typeof value !== 'object' || value === null) return false;
  const { body, receivedAt } = value as Partial<ForecastEntry>;
  return typeof body === 'object' && body !== null && typeof receivedAt === 'number';
}

/** Outcome of `getNowcast`: the covered series, or a not-covered answer (never an error). */
export type NowcastResult =
  | { status: 'covered'; model: NowcastModel; response: OpenMeteoNowcastResponse }
  | { status: 'not-covered'; model: NowcastModel | null };

/**
 * Bounded 429 posture for the climate-normals archive pull (D3).
 *
 * Open-Meteo weights archive calls by period length, so a full-year normals
 * pull is comparatively expensive; the limit was observed live once and did
 * not reproduce across three consecutive 30-year pulls. One retry is the
 * defensive sizing that matches that evidence — a second 429 propagates to
 * the call site's existing catch, which renders the unavailable note. The
 * pull opts out of the service ladder (`maxRetries: 0`), so this one retry
 * stays the whole budget. A daily or hourly limit (`isLongWindowLimit`)
 * propagates at once, with no retry.
 */
const NORMALS_RETRY_DELAY_MS = 2000;
const NORMALS_RETRY_JITTER_MS = 500;

/** User text for a 429 whose body names Open-Meteo's daily limit for this server. */
export const OPENMETEO_DAILY_LIMIT_MESSAGE =
  "Open-Meteo's daily request limit for this server is reached. It resets at 00:00 UTC.";

/** User text for a 429 whose body names Open-Meteo's hourly limit for this server. */
export const OPENMETEO_HOURLY_LIMIT_MESSAGE =
  "Open-Meteo's hourly request limit for this server is reached. Try again in the next hour.";

/**
 * The 429 `reason` prefixes that name a limit no retry within one call can outlast.
 * Matched exactly (`startsWith`, case-sensitive, no trim); anything else, the
 * per-minute limit included, stays on the retried path.
 */
const LONG_WINDOW_LIMITS: ReadonlyArray<{ prefix: string; message: string }> = [
  { prefix: 'Daily API request limit exceeded', message: OPENMETEO_DAILY_LIMIT_MESSAGE },
  { prefix: 'Hourly API request limit exceeded', message: OPENMETEO_HOURLY_LIMIT_MESSAGE },
];

const longWindowLimits = new WeakSet<object>();

function markLongWindowLimit(error: object): void {
  longWindowLimits.add(error);
}

/**
 * Whether `handleError` marked this error as a daily or hourly Open-Meteo limit.
 * Retry decisions read this mark, never `error.message` (G129). Exported for tests.
 */
export function isLongWindowLimit(error: unknown): boolean {
  return typeof error === 'object' && error !== null && longWindowLimits.has(error);
}

/**
 * Whether a failure the response interceptor already typed is worth another
 * attempt. `handleError` has classified every axios failure by the time a
 * ladder sees it, so this reads the class, never `error.message` — the typed
 * messages ("Rate limit exceeded for Open-Meteo") match no substring the old
 * test looked for, which is why nothing was ever retried (G129). The deadline
 * (`ECONNABORTED`) is the one transient class that is not retried: it has already
 * spent `API_TIMEOUT_MS`, so a second attempt ends past the MCP SDK's 60 s request
 * budget. A connect timeout (`ETIMEDOUT`) is a connection failure and is retried. Twin of `isTransientFailure` in `noaa.ts`, deliberately not shared.
 *
 * A daily or hourly Open-Meteo limit (`isLongWindowLimit`) is not retried: no answer
 * within this call would differ. It stays `isRetryable` for the MET Norway fallback.
 */
function isTransientFailure(error: unknown): boolean {
  if (isLongWindowLimit(error)) return false;
  if (error instanceof ServiceUnavailableError) {
    return error.causeCode !== 'ECONNABORTED';
  }
  return error instanceof Error && isRetryableError(error);
}

/**
 * Response-size cap for the archive client (`get_historical_weather`, climate normals). Design sweep
 * 2026-11-27: daily, 13 variables, 1940-01-01 → 2026-11-20 was 2,298,520 decoded bytes, the widest
 * range the code can request. ≥ 8×, rounded up to a multiple of 4 MiB (2 MiB floor).
 */
const OPENMETEO_ARCHIVE_MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

/**
 * Response-size cap for the forecast, air-quality, marine, flood and ensemble clients. Design sweep
 * 2026-11-27: the largest was a 15-day ECMWF ENS hourly request at 181,605 bytes; a 16-day hourly
 * forecast was 31,339. ≥ 8× the largest gives the 2 MiB floor.
 */
export const OPENMETEO_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** The error for a range that has no data. The text differs between the hourly and the daily form. */
export function noHistoricalDataError(startDate: string, endDate: string, useHourly: boolean): Error {
  return new Error(
    `No historical weather data available for the specified date range (${startDate} to ${endDate}).\n\n` +
    (useHourly
      ? 'This may occur because:\n' +
        '- The newest dates may not be in the archive yet\n' +
        '- The dates are before 1940 (earliest available data)\n\n'
      : '') +
    'Please try adjusting your date range.'
  );
}

/** The fixed user-facing sentence of an oversize answer from any Open-Meteo client. */
const OPENMETEO_TOO_LARGE_MESSAGE = 'Open-Meteo response too large';

/** The `reason` of a 400 for a valid place that the model's grid leaves out, seen 2026-12-31 (marine at 85° S, flood at 75° S). */
const OPENMETEO_NO_DATA_REASON = 'No data is available for this location';
const OPENMETEO_NO_DATA_MESSAGE =
  'Open-Meteo has no data for this place: its model does not cover it. This says nothing about the conditions there.';

const OPENMETEO_HELP_LINKS = [
  'https://open-meteo.com/en/docs',
  'https://github.com/open-meteo/open-meteo/issues'
];

export interface OpenMeteoServiceConfig {
  baseURL?: string;
  forecastURL?: string;
  airQualityURL?: string;
  marineURL?: string;
  floodURL?: string;
  ensembleURL?: string;
  seasonalURL?: string;
  timeout?: number;
  maxRetries?: number;
  /** Persists the 1991-2020 normals table and closed-period climate-trend tables across processes. Absent: memory only. */
  archiveTableStore?: ArchiveTableStore;
}

export class OpenMeteoService {
  private client: AxiosInstance;
  private forecastClient: AxiosInstance;
  private airQualityClient: AxiosInstance;
  private marineClient: AxiosInstance;
  private floodClient: AxiosInstance;
  private ensembleClient: AxiosInstance;
  private seasonalClient: AxiosInstance;
  private maxRetries: number;
  private cache: Cache;
  private archiveTableStore: ArchiveTableStore | undefined;

  /**
   * In-flight climate-normals table pulls, keyed by the table cache key (D3).
   *
   * `include_normals: true` is accepted by both `get_forecast` and
   * `get_current_conditions`, and a client may call the two **concurrently**
   * for the same coordinates — without this map both would miss the
   * (not-yet-populated) cache and each issue a full-year archive pull.
   * (`get_weather_summary` no longer reaches this path: it forwards only its
   * declared keys, and `include_normals` is not one.) Entries are removed once
   * settled, so a rejected pull is never cached and never left behind for the
   * next caller to join.
   */
  private normalsTableInFlight = new Map<string, Promise<NormalsTable>>();

  /** In-flight climate-trend table pulls, keyed by the table cache key; joined only through `sharedPull`. */
  private climateTrendInFlight = new Map<string, Promise<AnnualClimateTable>>();

  constructor(config: OpenMeteoServiceConfig = {}) {
    const {
      baseURL = 'https://archive-api.open-meteo.com/v1',
      forecastURL = 'https://api.open-meteo.com/v1',
      airQualityURL = 'https://air-quality-api.open-meteo.com/v1',
      marineURL = 'https://marine-api.open-meteo.com/v1',
      floodURL = 'https://flood-api.open-meteo.com/v1',
      // The ensemble API is its own subdomain, distinct from the plain
      // forecast host (D3) — a single model's perturbed-member daily
      // aggregates are a different product from both a plain forecast and
      // the multi-model comparison, both of which stay on forecastURL.
      ensembleURL = 'https://ensemble-api.open-meteo.com/v1',
      // The seasonal API (ECMWF SEAS5 monthly anomalies) is its own subdomain.
      seasonalURL = 'https://seasonal-api.open-meteo.com/v1',
      timeout = CacheConfig.apiTimeoutMs,
      maxRetries = 3,
      archiveTableStore
    } = config;

    this.maxRetries = maxRetries;
    this.archiveTableStore = archiveTableStore;
    this.cache = new Cache(CacheConfig.maxSize);

    // Historical weather client
    this.client = axios.create({
      baseURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: OPENMETEO_ARCHIVE_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
      // One climate trend costs about 397 of the 600 calls a minute, so a second try would be refused.
      repeatOnReset: false,
    });

    // Forecast client
    this.forecastClient = axios.create({
      baseURL: forecastURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: OPENMETEO_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    // Air quality client
    this.airQualityClient = axios.create({
      baseURL: airQualityURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: OPENMETEO_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    // Marine client
    this.marineClient = axios.create({
      baseURL: marineURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: OPENMETEO_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    // Flood client (river discharge / GloFAS)
    this.floodClient = axios.create({
      baseURL: floodURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: OPENMETEO_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    // Ensemble client (single-model member spread)
    this.ensembleClient = axios.create({
      baseURL: ensembleURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: OPENMETEO_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    // Seasonal client (SEAS5 monthly anomalies). Byte cap: a live monthly answer for a mid-latitude
    // point (two anomaly series, 7 months) measured 495 bytes on 2026-11-30; the shared 2 MiB cap
    // is far above 8x that.
    this.seasonalClient = axios.create({
      baseURL: seasonalURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: OPENMETEO_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    // Add response interceptor for error handling
    this.client.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );

    this.forecastClient.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );

    this.airQualityClient.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );

    this.marineClient.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );

    this.floodClient.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );

    this.ensembleClient.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );

    this.seasonalClient.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );
  }

  /**
   * Handle API errors with helpful status information. Every transport message is fixed text; a
   * timeout other than the `ECONNABORTED` deadline is unavailability; the body may be JSON `null`;
   * upstream text (`reason`) reaches the log only under `LOG_PII`. No thrown error carries it: a 400 and any
   * other status throw fixed text (G203).
   */
  private async handleError(error: AxiosError): Promise<never> {
    // An oversize answer, checked *before* the `response` branch: the rejection carries no `response`
    // at all, so it would otherwise fall to the generic branch, which is retryable and forwards the raw
    // axios text. Gated on the code *and* the message, so another ERR_BAD_RESPONSE keeps today's path.
    // Not retryable, so `get_forecast` does not fall back to MET Norway on it either (decided at triage).
    if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
      throw new ApiError(
        OPENMETEO_TOO_LARGE_MESSAGE,
        502,
        'OpenMeteo',
        `${OPENMETEO_TOO_LARGE_MESSAGE}: the service answered with more data than this server accepts.`,
        OPENMETEO_HELP_LINKS,
        false
      );
    }

    if (error.response) {
      const status = error.response.status;

      // A 3xx is never followed (`maxRedirects: 0`), so it is a fixed, non-retried error. It is
      // decided before any read of the body, which may be null or a string here.
      if (status >= 300 && status < 400) {
        throw new ApiError(
          `Open-Meteo returned status ${status}`,
          status,
          'OpenMeteo',
          `Open-Meteo returned status ${status}, a redirect this server does not follow.`,
          OPENMETEO_HELP_LINKS,
          false
        );
      }

      const data = (error.response.data ?? {}) as OpenMeteoErrorResponse;
      // Read the upstream text only when it is a non-empty string (see the NOAA twin).
      const upstreamReason = typeof data.reason === 'string' && data.reason !== '' ? data.reason : undefined;

      // Bad request
      if (status === 400) {
        const loggedReason = upstreamReason ?? 'Invalid request parameters';
        logger.warn('Invalid request parameters', {
          service: 'OpenMeteo',
          ...(isPiiLoggingEnabled() ? { reason: loggedReason } : {}),
          securityEvent: true
        });
        const badRequest = new InvalidLocationError(
          'OpenMeteo',
          upstreamReason === OPENMETEO_NO_DATA_REASON ? OPENMETEO_NO_DATA_MESSAGE : `Invalid request parameters\n\nPlease verify:\n` +
          `- Coordinates are valid (latitude: -90 to 90, longitude: -180 to 180)\n` +
          `- Date range is valid (1940 to today)\n` +
          `- Parameters are correctly formatted`
        );
        // This layer logged the failure: a degrading reader skips its own warning.
        markLogged(badRequest);
        throw badRequest;
      }

      // Rate limit error
      if (status === 429) {
        logger.warn('Rate limit exceeded', {
          service: 'OpenMeteo',
          securityEvent: true
        });
        const limit = upstreamReason === undefined
          ? undefined
          : LONG_WINDOW_LIMITS.find(l => upstreamReason.startsWith(l.prefix));
        const rateLimited = limit
          ? new RateLimitError('OpenMeteo', limit.message)
          : new RateLimitError('OpenMeteo');
        if (limit) markLongWindowLimit(rateLimited);
        markLogged(rateLimited);
        throw rateLimited;
      }

      // Server errors
      if (status >= 500) {
        throw new ServiceUnavailableError('OpenMeteo', error);
      }

      // Other errors: fixed user text; the upstream reason reaches the log only under LOG_PII.
      logger.warn('Open-Meteo API error', {
        service: 'OpenMeteo',
        status,
        ...(isPiiLoggingEnabled() && upstreamReason !== undefined ? { reason: upstreamReason } : {})
      });
      throw new ApiError(
        `Open-Meteo API error (${status})`,
        status,
        'OpenMeteo',
        'Request failed',
        [
          'https://open-meteo.com/en/docs',
          'https://github.com/open-meteo/open-meteo/issues'
        ]
      );
    }

    // Network errors
    if (error.code === 'ECONNABORTED') {
      throw new ServiceUnavailableError('OpenMeteo', error);
    }

    // The shared set names "connection failed before any answer"; retry stays this service's own decision
    // (isTransientFailure), and every code in the set is retried because none is ECONNABORTED. A connect
    // timeout (ETIMEDOUT) is placed here too: the set leaves timeouts out on purpose, and it is retried.
    if (error.code === 'ETIMEDOUT' || isConnectionFailureCode(error.code)) {
      throw new ServiceUnavailableError('OpenMeteo', error);
    }

    // Generic error
    throw new ApiError(
      'Open-Meteo API request failed',
      500,
      'OpenMeteo',
      'Request failed before Open-Meteo answered.',
      [
        'https://github.com/open-meteo/open-meteo/issues',
        'https://open-meteo.com/en/docs'
      ],
      true
    );
  }

  /**
   * Run one request attempt, retrying a transient failure (`isTransientFailure`)
   * up to `maxRetries` times with exponential backoff. The error that ends the
   * ladder propagates as the same instance — never wrapped or re-typed.
   *
   * A backoff that the tool budget cannot fit is not taken: the ladder ends with
   * the error it has (`backoffFitsToolBudget`), and the skipped wait is recorded
   * on that error (`markSkippedBackoff`).
   */
  private async withRetry<T>(
    attempt: () => Promise<T>,
    maxRetries: number = this.maxRetries
  ): Promise<T> {
    for (let retries = 0; ; retries++) {
      try {
        return await attempt();
      } catch (error) {
        if (retries >= maxRetries || !isTransientFailure(error)) {
          throw error;
        }
        // Exponential backoff with jitter to prevent thundering herd
        const baseDelay = Math.pow(2, retries) * 1000;
        const delay = baseDelay * (0.5 + Math.random() * 0.5);
        if (!backoffFitsToolBudget(delay)) {
          markSkippedBackoff(error, delay);
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }

  /**
   * Make request through `withRetry`. `timeoutMs`, when given, replaces the client timeout for this request;
   * the deadline seam still clamps it to the tool budget.
   */
  private async makeRequest<T>(
    url: string,
    params: Record<string, string | number>,
    maxRetries?: number,
    timeoutMs?: number
  ): Promise<T> {
    const config = timeoutMs === undefined ? { params } : { params, timeout: timeoutMs };
    return this.withRetry(() => this.client.get<T>(url, config).then(r => r.data), maxRetries);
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
   * Check whether the Open-Meteo archive API answers, and how
   * Performs a lightweight health check by requesting a simple query.
   * Every HTTP status resolves (validateStatus) so the probe reads it itself; the
   * interceptor rewrites rejections, so the catch only records that no answer came.
   * @returns What the probe observed; never rejects
   */
  async checkServiceStatus(): Promise<ServiceProbeResult> {
    const statusPage = 'https://open-meteo.com/en/docs/model-updates';
    try {
      // Use a simple request for a recent date at a known location (London, UK)
      // Using a 1-day range from 30 days ago: a closed day, which the archive always holds
      const testDate = new Date();
      testDate.setDate(testDate.getDate() - 30);
      const dateStr = testDate.toISOString().split('T')[0];

      const response = await this.client.get('/archive', {
        params: {
          latitude: 51.5074,
          longitude: -0.1278,
          start_date: dateStr,
          end_date: dateStr,
          daily: 'temperature_2m_max',
          timezone: 'UTC'
        },
        timeout: 10000, // Shorter timeout for health check
        validateStatus: () => true
      });

      const httpStatus = response.status;
      const outcome = classifyProbeAnswer(httpStatus, response.data);
      let message: string;
      if (outcome === 'empty_body') {
        message = 'Open-Meteo API answered HTTP 200 with an empty body';
      } else if (outcome === 'ok') {
        message = 'Open-Meteo API answered normally (HTTP 200)';
      } else if (outcome === 'rate_limited') {
        logger.warn('Rate limit exceeded', {
          service: 'OpenMeteo',
          securityEvent: true
        });
        message = 'Open-Meteo API answered HTTP 429: it is rate limiting this caller';
      } else {
        message = `Open-Meteo API answered with HTTP ${httpStatus}`;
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
        message: 'No HTTP response from the Open-Meteo API',
        statusPage,
        timestamp: new Date().toISOString()
      };
    }
  }

  /**
   * Get historical weather data for a location
   *
   * @param latitude - Latitude coordinate (-90 to 90)
   * @param longitude - Longitude coordinate (-180 to 180)
   * @param startDate - Start date in ISO format (YYYY-MM-DD)
   * @param endDate - End date in ISO format (YYYY-MM-DD)
   * @param useHourly - Whether to request hourly data (default: true)
   * @param past - How to ask when the range had another UTC offset than today, or its hours end after the UTC
   *   date (`planPastRequest`, `utcHoursOf`);
   *   without it the request is that of `timezone=auto`
   * @returns Historical weather data; with a `utc` plan its times are in UTC
   */
  async getHistoricalWeather(
    latitude: number,
    longitude: number,
    startDate: string,
    endDate: string,
    useHourly: boolean = true,
    prefs: UnitPreferences = IMPERIAL_PREFERENCES,
    past?: PastUtcRequest | PastPeriodsRequest
  ): Promise<OpenMeteoHistoricalResponse> {
    // Validate coordinates (checks for NaN, Infinity, and range)
    validateLatitude(latitude);
    validateLongitude(longitude);

    // Build parameters once
    const params = this.buildHistoricalParams(latitude, longitude, startDate, endDate, useHourly, prefs);
    if (past?.form === 'utc') return this.getHoursInUtc(params, past, startDate, endDate, prefs);
    if (past?.form === 'periods') return this.getDaysInPeriods(params, past.periods, endDate, prefs);

    // Check cache first (if enabled; unit signature keeps imperial/metric distinct)
    if (CacheConfig.enabled) {
      // The series name changes when the list in buildHistoricalParams changes, so an answer stored
      // without the snow depth is never read as "no value".
      const series = useHourly ? 'hourly-snow-depth' : 'daily-snow-depth';
      const cacheKey = Cache.generateKey('openmeteo-historical', latitude, longitude, startDate, endDate, series, unitSignature(prefs));
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as OpenMeteoHistoricalResponse;
      }

      const response = await this.makeRequest<OpenMeteoHistoricalResponse>('/archive', params);
      this.validateResponse(response, startDate, endDate, useHourly);

      // Smart TTL: chosen from the END of the range, since a range that reaches
      // into the correction window still holds days that are being revised. A
      // finished range never expires, so a damaged time list must not be stored.
      if (this.hasStorableAxes(response, 'getHistoricalWeather')) {
        this.cache.set(cacheKey, response, getHistoricalDataTTL(endDate));
      }

      return response;
    }

    // No caching
    const response = await this.makeRequest<OpenMeteoHistoricalResponse>('/archive', params);
    this.validateResponse(response, startDate, endDate, useHourly);
    return response;
  }

  /**
   * The IANA zone that the archive itself uses for a point, or `undefined` when its answer names none that
   * this Node knows. `guessTimezoneFromCoords` is wrong in some areas near a border (Yuma, the Hopi lands,
   * Ceuta), and a range is only moved to another clock on the archive's word. A failed request throws the
   * error of the archive, so `date` must not be after the UTC date. Only a usable name is stored, for the point
   * and not for the date.
   */
  async getArchiveZone(latitude: number, longitude: number, date: string): Promise<string | undefined> {
    validateLatitude(latitude);
    validateLongitude(longitude);
    const cacheKey = Cache.generateKey('openmeteo-archive-zone', latitude, longitude);
    const cached = CacheConfig.enabled ? this.cache.get(cacheKey) : undefined;
    if (cached) return cached as string;

    const response = await this.makeRequest<{ timezone?: unknown } | null>('/archive', {
      latitude, longitude, start_date: date, end_date: date, daily: 'temperature_2m_max', timezone: 'auto'
    });
    const zone = response?.timezone;
    if (typeof zone !== 'string' || !IANAZone.isValidZone(zone)) return undefined;
    if (CacheConfig.enabled) this.cache.set(cacheKey, zone, CacheConfig.ttl.stations);
    return zone;
  }

  /**
   * The hours of a local range as they are in UTC, for `keepLocalDays` to cut. The answer is checked before it
   * is stored: a finished range never expires. `startDate` and `endDate` are the local dates asked for.
   */
  private async getHoursInUtc(
    params: Record<string, string | number>,
    past: PastUtcRequest,
    startDate: string,
    endDate: string,
    prefs: UnitPreferences
  ): Promise<OpenMeteoHistoricalResponse> {
    const cacheKey = Cache.generateKey(
      'openmeteo-historical', params.latitude, params.longitude, past.startDate, past.endDate, 'hourly-snow-depth', unitSignature(prefs), 'GMT'
    );
    const cached = CacheConfig.enabled ? this.cache.get(cacheKey) : undefined;
    if (cached) return cached as OpenMeteoHistoricalResponse;

    const response = await this.makeRequest<OpenMeteoHistoricalResponse>('/archive', {
      ...params, start_date: past.startDate, end_date: past.endDate, timezone: 'GMT'
    });
    if (response?.utc_offset_seconds !== 0) throw new Error(ANSWER_MISMATCH);
    this.validateResponse(response, startDate, endDate, true);
    const times: unknown = response.hourly?.time;
    if (!Array.isArray(times) || !times.every(time => isReadable(time, 'YYYY-MM-DDTHH:MM'))) throw new Error(UNREADABLE_TIMES);
    if (!hasHoursOf(times, past)) throw new Error(ANSWER_MISMATCH);

    if (CacheConfig.enabled && this.hasStorableAxes(response, 'getHistoricalWeather')) {
      this.cache.set(cacheKey, response, getHistoricalDataTTL(endDate));
    }
    return response;
  }

  /**
   * The days of a range, each in the offset that it had. The cache holds the bodies as they came, and only
   * after `joinPeriods` has accepted them; they are joined again at each read (G6).
   */
  private async getDaysInPeriods(
    params: Record<string, string | number>,
    periods: readonly PastPeriod[],
    endDate: string,
    prefs: UnitPreferences
  ): Promise<OpenMeteoHistoricalResponse> {
    // One token for the periods: an offset can hold the separator of the key (G5).
    const cacheKey = Cache.generateKey(
      'openmeteo-historical', params.latitude, params.longitude, 'daily-snow-depth', unitSignature(prefs),
      JSON.stringify(periods.map(p => [p.timezone, p.startDate, p.endDate]))
    );
    const cached = CacheConfig.enabled ? this.cache.get(cacheKey) : undefined;
    if (cached) return joinPeriods(cached as unknown[], periods);

    const bodies = await this.requestPeriods(params, periods);
    const joined = joinPeriods(bodies, periods);
    if (CacheConfig.enabled) this.cache.set(cacheKey, bodies, getHistoricalDataTTL(endDate));
    return joined;
  }

  /**
   * One body for each period, in order, from one request with a list for each of place, dates and offset.
   * The archive answers one period with an object, and more than one with a list.
   */
  private async requestPeriods(
    params: Record<string, string | number>,
    periods: readonly PastPeriod[]
  ): Promise<unknown[]> {
    const list = (value: (period: PastPeriod) => string | number): string => periods.map(value).join(',');
    const answer = await this.makeRequest<unknown>('/archive', {
      ...params,
      latitude: list(() => params.latitude),
      longitude: list(() => params.longitude),
      start_date: list(period => period.startDate),
      end_date: list(period => period.endDate),
      timezone: list(period => period.timezone)
    });
    return Array.isArray(answer) ? answer : [answer];
  }

  /**
   * Build request parameters for historical weather data
   * @private
   */
  private buildHistoricalParams(
    latitude: number,
    longitude: number,
    startDate: string,
    endDate: string,
    useHourly: boolean,
    prefs: UnitPreferences = IMPERIAL_PREFERENCES
  ): Record<string, string | number> {
    const params: Record<string, string | number> = {
      latitude,
      longitude,
      start_date: startDate,
      end_date: endDate,
      ...openMeteoUnitParams(prefs),
      timezone: 'auto'
    };

    // Request appropriate data granularity
    if (useHourly) {
      // Hourly data for detailed observations
      params.hourly = [
        'temperature_2m',
        'relative_humidity_2m',
        'dewpoint_2m',
        'apparent_temperature',
        'precipitation',
        'rain',
        'snowfall',
        'weather_code',
        'pressure_msl',
        'cloud_cover',
        'wind_speed_10m',
        'wind_direction_10m',
        'wind_gusts_10m',
        'snow_depth'
      ].join(',');
    } else {
      // Daily summaries for longer time periods
      params.daily = [
        'temperature_2m_max',
        'temperature_2m_min',
        'temperature_2m_mean',
        'apparent_temperature_max',
        'apparent_temperature_min',
        'precipitation_sum',
        'rain_sum',
        'snowfall_sum',
        'precipitation_hours',
        'weather_code',
        'wind_speed_10m_max',
        'wind_gusts_10m_max',
        'wind_direction_10m_dominant',
        'snow_depth_max'
      ].join(',');
    }

    return params;
  }

  /**
   * Validate that the response contains the expected data
   * @private
   */
  private validateResponse(
    response: OpenMeteoHistoricalResponse,
    startDate: string,
    endDate: string,
    useHourly: boolean
  ): void {
    const times = (useHourly ? response.hourly : response.daily)?.time;
    if (!times || times.length === 0) throw noHistoricalDataError(startDate, endDate, useHourly);
  }

  /**
   * Get weather description from WMO weather code
   * WMO Weather interpretation codes (WW): https://open-meteo.com/en/docs
   */
  getWeatherDescription(code: number): string {
    const weatherCodes: { [key: number]: string } = {
      0: 'Clear sky',
      1: 'Mainly clear',
      2: 'Partly cloudy',
      3: 'Overcast',
      45: 'Foggy',
      48: 'Depositing rime fog',
      51: 'Light drizzle',
      53: 'Moderate drizzle',
      55: 'Dense drizzle',
      56: 'Light freezing drizzle',
      57: 'Dense freezing drizzle',
      61: 'Slight rain',
      63: 'Moderate rain',
      65: 'Heavy rain',
      66: 'Light freezing rain',
      67: 'Heavy freezing rain',
      71: 'Slight snow',
      73: 'Moderate snow',
      75: 'Heavy snow',
      77: 'Snow grains',
      80: 'Slight rain showers',
      81: 'Moderate rain showers',
      82: 'Violent rain showers',
      85: 'Slight snow showers',
      86: 'Heavy snow showers',
      95: 'Thunderstorm',
      96: 'Thunderstorm with slight hail',
      99: 'Thunderstorm with heavy hail'
    };

    return weatherCodes[code] || `Unknown (code: ${code})`;
  }

  /**
   * The cache entry for a body that has just arrived, or `undefined` when it must
   * not be stored. The eight getters whose body can start with the local date
   * store this, never the bare body, and read it back through `readForecastEntry`.
   * Each keeps its own `cache.set`, so the TTL stays visible there. A body with no
   * day list passes through uncut.
   *
   * The clock is read once, here: the same instant answers "did a local midnight
   * pass since the request was sent" and stamps `receivedAt`, so no midnight can
   * fall between the check and the stamp. A body whose time axis the reader cannot
   * cut (`hasStorableAxes` is false) is served once and never stored.
   */
  private storableEntry(sentAt: number, body: MidnightBody, getter: string): ForecastEntry | undefined {
    const receivedAt = Date.now();
    if (localMidnightsBetween(sentAt, receivedAt, midnightZone(body, receivedAt)) > 0) return undefined;
    if (!this.hasStorableAxes(body, getter)) return undefined;
    // The hourly list then finds its clock by the offset, which is the one of this instant (G354).
    if (!isValidTimezone(body.timezone)) body.receivedAt = receivedAt;
    return { body, receivedAt };
  }

  /**
   * Whether a local midnight passed while a forecast request was on its way. Such a
   * body may start with the day that ended in the meantime, and it may arrive after
   * a newer answer was stored, so it is served once and never stored.
   */
  private crossedMidnight(sentAt: number, body: MidnightBody): boolean {
    const arrivedAt = Date.now();
    return localMidnightsBetween(sentAt, arrivedAt, midnightZone(body, arrivedAt)) > 0;
  }

  /**
   * Whether a body's time axes can be cut at read later (forecasts, and past weather
   * that reaches today). When they cannot (an
   * empty or out-of-order axis, an unreadable entry), the body is served once and
   * not stored, and this says so once. The text carries no coordinate, key, URL
   * or upstream text.
   */
  private hasStorableAxes(body: PastDaysBody, getter: string): boolean {
    if (hasReusableTimeAxes(body)) return true;
    logger.warn('Open-Meteo forecast body not cached: unusable time axis', { service: 'OpenMeteo', getter });
    return false;
  }

  /**
   * A stored forecast body without the days that have ended since it arrived.
   * The stored body stays whole and is cut again on every read (G6); with no
   * local midnight between, the same object comes back.
   *
   * `undefined` is a miss: no entry, a value `storableEntry` did not make, or
   * no day left. The caller then asks Open-Meteo again.
   */
  private readForecastEntry<T extends PastDaysBody>(cacheKey: string): T | undefined {
    const entry = this.cache.get(cacheKey);
    if (!isForecastEntry(entry)) return undefined;
    const ended = localMidnightsBetween(entry.receivedAt, Date.now(), midnightZone(entry.body, entry.receivedAt));
    return dropPastDates(entry.body as T, ended);
  }

  /**
   * Get weather forecast from Open-Meteo Forecast API
   *
   * @param latitude - Latitude coordinate (-90 to 90)
   * @param longitude - Longitude coordinate (-180 to 180)
   * @param days - Number of forecast days (1-16, default: 7)
   * @param hourly - Whether to include hourly data (default: false)
   * @returns Weather forecast data
   */
  async getForecast(
    latitude: number,
    longitude: number,
    days: number = 7,
    hourly: boolean = false,
    prefs: UnitPreferences = IMPERIAL_PREFERENCES
  ): Promise<OpenMeteoForecastResponse> {
    // Validate coordinates
    validateLatitude(latitude);
    validateLongitude(longitude);

    // Validate days
    if (days < 1 || days > 16) {
      throw new InvalidLocationError(
        'OpenMeteo',
        'Forecast days must be between 1 and 16'
      );
    }

    // Build parameters
    const params = this.buildForecastParams(latitude, longitude, days, hourly, prefs);

    // Check cache first (unit signature keeps imperial/metric responses distinct)
    if (CacheConfig.enabled) {
      // The hourly name changes when the hourly list changes, so a body without a new series is not served.
      const series = hourly ? 'hourly-snow-levels' : false;
      const cacheKey = Cache.generateKey('openmeteo-forecast', latitude, longitude, days, series, unitSignature(prefs));
      const cached = this.readForecastEntry<OpenMeteoForecastResponse>(cacheKey);
      if (cached) {
        return cached;
      }

      const sentAt = Date.now();
      const response = await this.makeRequestToForecast<OpenMeteoForecastResponse>('/forecast', params);
      this.validateForecastResponse(response, hourly);

      // Cached for CacheConfig.ttl.forecast
      const entry = this.storableEntry(sentAt, response, 'getForecast');
      if (entry) {
        this.cache.set(cacheKey, entry, CacheConfig.ttl.forecast);
      }

      return response;
    }

    // No caching
    const response = await this.makeRequestToForecast<OpenMeteoForecastResponse>('/forecast', params);
    this.validateForecastResponse(response, hourly);
    return response;
  }

  /**
   * Hourly inputs for the forecast's per-day heat-stress and frostbite lines.
   *
   * Garnish: one request, no retry, so a failure adds no latency. Always fixed
   * units (F, mph) whatever the caller's preferences, so the pick needs no
   * conversion and the cache key needs no unit signature.
   *
   * @param latitude - Latitude coordinate (-90 to 90)
   * @param longitude - Longitude coordinate (-180 to 180)
   * @param days - Number of forecast days (1-16)
   */
  async getThermalStressHours(
    latitude: number,
    longitude: number,
    days: number
  ): Promise<OpenMeteoForecastResponse> {
    validateLatitude(latitude);
    validateLongitude(longitude);

    if (days < 1 || days > 16) {
      throw new InvalidLocationError('OpenMeteo', 'Forecast days must be between 1 and 16');
    }

    const params = {
      latitude,
      longitude,
      forecast_days: days,
      timezone: 'auto',
      hourly: 'temperature_2m,relative_humidity_2m,wind_speed_10m,is_day,cloud_cover',
      ...openMeteoUnitParams(IMPERIAL_PREFERENCES)
    };

    const fetchHours = async (): Promise<OpenMeteoForecastResponse> => {
      const response = await this.withRetry(
        () => this.forecastClient.get<OpenMeteoForecastResponse>('/forecast', { params }).then(r => r.data),
        0
      );
      if (!Array.isArray(response?.hourly?.time)) {
        throw new DataNotFoundError('OpenMeteo', 'No hourly data available for the specified location');
      }
      return response;
    };

    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('openmeteo-thermal-hours', latitude, longitude, days);
      const cached = this.readForecastEntry<OpenMeteoForecastResponse>(cacheKey);
      if (cached) {
        return cached;
      }
      const sentAt = Date.now();
      const response = await fetchHours();
      const entry = this.storableEntry(sentAt, response, 'getThermalStressHours');
      if (entry) {
        this.cache.set(cacheKey, entry, CacheConfig.ttl.forecast);
      }
      return response;
    }

    return fetchHours();
  }

  /**
   * Get the daily solar radiation totals for the include_solar section.
   *
   * Garnish: one request, no retry. Own cache key and the forecast TTL. The
   * three daily fields do not depend on any unit parameter, so none is sent
   * and the cache key carries no unit signature.
   *
   * @param latitude - Latitude coordinate (-90 to 90)
   * @param longitude - Longitude coordinate (-180 to 180)
   * @param days - Number of forecast days (1-16)
   */
  async getSolarDaily(
    latitude: number,
    longitude: number,
    days: number
  ): Promise<OpenMeteoForecastResponse> {
    validateLatitude(latitude);
    validateLongitude(longitude);

    if (days < 1 || days > 16) {
      throw new InvalidLocationError('OpenMeteo', 'Forecast days must be between 1 and 16');
    }

    const params = {
      latitude,
      longitude,
      forecast_days: days,
      timezone: 'auto',
      daily: 'shortwave_radiation_sum,sunshine_duration,daylight_duration'
    };

    const fetchSolar = async (): Promise<OpenMeteoForecastResponse> => {
      const response = await this.withRetry(
        () => this.forecastClient.get<OpenMeteoForecastResponse>('/forecast', { params }).then(r => r.data),
        0
      );
      if (!Array.isArray(response?.daily?.time)) {
        throw new DataNotFoundError('OpenMeteo', 'No daily data available for the specified location');
      }
      const unit = response.daily_units?.shortwave_radiation_sum;
      if (unit !== undefined && unit !== 'MJ/m²') {
        throw new DataNotFoundError('OpenMeteo', 'Solar radiation data is not in the expected unit');
      }
      return response;
    };

    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('openmeteo-solar-daily', latitude, longitude, days);
      const cached = this.readForecastEntry<OpenMeteoForecastResponse>(cacheKey);
      if (cached) {
        return cached;
      }
      const sentAt = Date.now();
      const response = await fetchSolar();
      const entry = this.storableEntry(sentAt, response, 'getSolarDaily');
      if (entry) {
        this.cache.set(cacheKey, entry, CacheConfig.ttl.forecast);
      }
      return response;
    }

    return fetchSolar();
  }

  /**
   * Get the ICON agricultural forecast (soil temperature and moisture by depth,
   * ET0, daily extremes and precipitation) for `get_agricultural_weather`.
   *
   * Contract: the request goes through the retry ladder and a refused body
   * fails the call. No unit parameter is sent (the parser requires metric
   * units). The parsed object is cached, never the raw body, so a refused 200
   * is never cached; the key carries no unit signature. It is stored whole with
   * its time of receipt and loses the days that have ended at each read (G6).
   */
  async getAgriculturalForecast(latitude: number, longitude: number): Promise<AgriculturalForecast> {
    validateLatitude(latitude);
    validateLongitude(longitude);

    const params: Record<string, string | number> = {
      latitude,
      longitude,
      models: 'icon_seamless',
      forecast_days: AGRI_FORECAST_DAYS,
      timezone: 'auto',
      daily: 'temperature_2m_max,temperature_2m_min,et0_fao_evapotranspiration,precipitation_sum',
      hourly: [
        ...SOIL_TEMPERATURE_DEPTHS.map(d => `soil_temperature_${d}`),
        ...SOIL_MOISTURE_LAYERS.map(l => `soil_moisture_${l}`)
      ].join(',')
    };

    const fetchForecast = async (): Promise<AgriculturalForecast> => {
      const body = await this.makeRequestToForecast<{ timezone?: unknown }>('/forecast', params);
      try {
        const parsed = parseAgriculturalForecast(body);
        return { ...parsed, received: { at: Date.now(), timezone: body.timezone } };
      } catch (error) {
        throw mapAgricultureRefusal(error, 'Agricultural forecast data');
      }
    };

    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('openmeteo-agriculture', latitude, longitude);
      const stored = this.cache.get(cacheKey) as AgriculturalForecast | undefined;
      if (stored?.received) {
        const { at, timezone } = stored.received;
        const cached = dropForecastDates(stored, localMidnightsBetween(at, Date.now(), midnightZone({ timezone, latitude, longitude }, at)));
        // `undefined` is a forecast with no day left: ask again.
        if (cached) {
          return cached;
        }
      }
      const sentAt = Date.now();
      const parsed = await fetchForecast();
      if (!this.crossedMidnight(sentAt, { timezone: parsed.received?.timezone, latitude, longitude })) {
        this.cache.set(cacheKey, parsed, CacheConfig.ttl.forecast);
      }
      return parsed;
    }

    return fetchForecast();
  }

  /**
   * Get the daily max and min for an agricultural season, one row per date of
   * the inclusive range, from the archive. The request is the one
   * `getHistoricalWeather(..., false, METRIC_PREFERENCES)` sends; the parsed
   * array is cached (never the raw body) on the historical TTL of the range end.
   */
  async getAgriculturalSeasonDays(
    latitude: number,
    longitude: number,
    startDate: string,
    endDate: string
  ): Promise<DegreeDayInput[]> {
    validateLatitude(latitude);
    validateLongitude(longitude);

    const params = this.buildHistoricalParams(latitude, longitude, startDate, endDate, false, METRIC_PREFERENCES);

    const fetchDays = async (): Promise<DegreeDayInput[]> => {
      const body = await this.makeRequest<unknown>('/archive', params);
      try {
        return seasonDaysFromArchive(body, startDate, endDate);
      } catch (error) {
        throw mapAgricultureRefusal(error, 'Agricultural archive data');
      }
    };

    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('openmeteo-agriculture-archive', latitude, longitude, startDate, endDate);
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as DegreeDayInput[];
      }
      const days = await fetchDays();
      this.cache.set(cacheKey, days, getHistoricalDataTTL(endDate));
      return days;
    }

    return fetchDays();
  }

  /**
   * Get current weather conditions from Open-Meteo Forecast API
   *
   * @param latitude - Latitude coordinate (-90 to 90)
   * @param longitude - Longitude coordinate (-180 to 180)
   * @param prefs - Unit preferences (default: imperial)
   * @param includeFireWeather - When true, also request soil moisture in the top two
   *   layers (0-1 cm and 1-3 cm) and vapour-pressure deficit (dryness context beside the
   *   Fosberg Fire Weather Index; the 1-3 cm layer only backs the water-cell test).
   *   Defaults to false so every existing caller's request URL is unchanged. If the
   *   request 400s with these variables attached, the fire variables are treated as
   *   best-effort garnish: the request is retried once without them (see
   *   `fetchCurrentConditions`) rather than failing the whole call.
   * @returns Forecast response populated with current conditions
   */
  async getCurrentConditions(
    latitude: number,
    longitude: number,
    prefs: UnitPreferences = IMPERIAL_PREFERENCES,
    includeFireWeather = false
  ): Promise<OpenMeteoForecastResponse> {
    // Validate coordinates
    validateLatitude(latitude);
    validateLongitude(longitude);

    // Build parameters
    const params = this.buildCurrentParams(latitude, longitude, prefs, includeFireWeather);

    // Check cache first (unit signature keeps imperial/metric responses distinct; the
    // fire-weather flag keeps requests with the extra variables from serving/being served
    // by a cache entry that lacks them)
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey(
        'openmeteo-current',
        latitude,
        longitude,
        unitSignature(prefs),
        includeFireWeather
      );
      // The body holds one day, so after local midnight this is a miss.
      const cached = this.readForecastEntry<OpenMeteoForecastResponse>(cacheKey);
      if (cached) {
        return cached;
      }

      // Noted before both requests: the one without the fire variables counts too.
      const sentAt = Date.now();
      const response = await this.fetchCurrentConditions(
        latitude,
        longitude,
        prefs,
        includeFireWeather,
        params
      );

      // Cache for 15 minutes (current conditions update every 20-60 minutes). If the fire
      // variables were rejected and a garnish-free retry succeeded, the degraded response is
      // cached under this same (includeFireWeather = true) key — a re-request with the flag
      // would 400 on the same variables again.
      const entry = this.storableEntry(sentAt, response, 'getCurrentConditions');
      if (entry) {
        this.cache.set(cacheKey, entry, CacheConfig.ttl.currentConditions);
      }

      return response;
    }

    // No caching
    return this.fetchCurrentConditions(latitude, longitude, prefs, includeFireWeather, params);
  }

  /**
   * Issue the current-conditions request, retrying once without the fire-weather variables
   * if `includeFireWeather` is set and Open-Meteo rejects the request with a 400
   * (`InvalidLocationError`). Fire weather is best-effort garnish (matching the ACIS/NIFC
   * precedent elsewhere in this codebase) — it must never take down the whole call.
   *
   * Only a 400 (`InvalidLocationError`) triggers the retry. Any other error class (rate
   * limit, 5xx, etc.) propagates immediately, since the fire variables were not the cause.
   * If the retry itself also fails, that error propagates — the original 400 was not the
   * garnish's fault, so no further fallback is attempted.
   *
   * @private
   */
  private async fetchCurrentConditions(
    latitude: number,
    longitude: number,
    prefs: UnitPreferences,
    includeFireWeather: boolean,
    params: Record<string, string | number>
  ): Promise<OpenMeteoForecastResponse> {
    try {
      const response = await this.makeRequestToForecast<OpenMeteoForecastResponse>('/forecast', params);
      this.validateCurrentResponse(response);
      return response;
    } catch (error) {
      if (!includeFireWeather || !(error instanceof InvalidLocationError)) {
        throw error;
      }

      logger.warn('Fire-weather variables rejected by Open-Meteo; retrying current conditions without them', {
        service: 'OpenMeteo'
      });

      const fallbackParams = this.buildCurrentParams(latitude, longitude, prefs, false);
      const retryResponse = await this.makeRequestToForecast<OpenMeteoForecastResponse>(
        '/forecast',
        fallbackParams
      );
      this.validateCurrentResponse(retryResponse);
      return retryResponse;
    }
  }

  /**
   * Build request parameters for current conditions data
   *
   * @param includeFireWeather - When true, appends soil moisture at 0-1 cm and 1-3 cm and
   *   vapour-pressure deficit to the `current` variable list. These three variables are
   *   always returned in fixed units (m³/m³ and kPa) — they are not affected by
   *   `openMeteoUnitParams`.
   * @private
   */
  private buildCurrentParams(
    latitude: number,
    longitude: number,
    prefs: UnitPreferences = IMPERIAL_PREFERENCES,
    includeFireWeather = false
  ): Record<string, string | number> {
    const params: Record<string, string | number> = {
      latitude,
      longitude,
      forecast_days: 1,
      ...openMeteoUnitParams(prefs),
      timezone: 'auto'
    };

    const currentVariables = [
      'temperature_2m',
      'relative_humidity_2m',
      'apparent_temperature',
      'dew_point_2m',
      'is_day',
      'precipitation',
      'rain',
      'showers',
      'snowfall',
      'weather_code',
      'cloud_cover',
      'pressure_msl',
      'wind_speed_10m',
      'wind_direction_10m',
      'wind_gusts_10m'
    ];

    if (includeFireWeather) {
      currentVariables.push(
        'soil_moisture_0_to_1cm',
        'soil_moisture_1_to_3cm',
        'vapour_pressure_deficit'
      );
    }

    params.current = currentVariables.join(',');

    params.daily = 'temperature_2m_max,temperature_2m_min';

    return params;
  }

  /**
   * Validate that the current conditions response contains the expected data
   * @private
   */
  private validateCurrentResponse(response: OpenMeteoForecastResponse): void {
    if (!response.current) {
      throw new DataNotFoundError(
        'OpenMeteo',
        'No current conditions data available for the specified location'
      );
    }

    if (!response.current_units) {
      throw new DataNotFoundError(
        'OpenMeteo',
        'No current conditions data available for the specified location'
      );
    }
  }

  /**
   * Build request parameters for forecast data
   * @private
   */
  private buildForecastParams(
    latitude: number,
    longitude: number,
    days: number,
    hourly: boolean,
    prefs: UnitPreferences = IMPERIAL_PREFERENCES
  ): Record<string, string | number> {
    const params: Record<string, string | number> = {
      latitude,
      longitude,
      forecast_days: days,
      ...openMeteoUnitParams(prefs),
      timezone: 'auto'
    };

    // Always include daily data with sunrise/sunset
    params.daily = [
      'weather_code',
      'temperature_2m_max',
      'temperature_2m_min',
      'apparent_temperature_max',
      'apparent_temperature_min',
      'sunrise',
      'sunset',
      'daylight_duration',
      'sunshine_duration',
      'uv_index_max',
      'precipitation_sum',
      'rain_sum',
      'showers_sum',
      'snowfall_sum',
      'precipitation_hours',
      'precipitation_probability_max',
      'wind_speed_10m_max',
      'wind_gusts_10m_max',
      'wind_direction_10m_dominant',
      // Only the daily list prints a word for the day's sky (`dailySky.ts`), so the hourly request stays as it is.
      ...(hourly ? [] : ['cloud_cover_mean'])
    ].join(',');

    // Optionally include hourly data
    if (hourly) {
      params.hourly = [
        'temperature_2m',
        'relative_humidity_2m',
        'dewpoint_2m',
        'apparent_temperature',
        'precipitation_probability',
        'precipitation',
        'rain',
        'showers',
        'snowfall',
        'snow_depth',
        'weather_code',
        'pressure_msl',
        'cloud_cover',
        'visibility',
        'wind_speed_10m',
        'wind_direction_10m',
        'wind_gusts_10m',
        'uv_index',
        'is_day',
        'freezing_level_height',
        'snowfall_height'
      ].join(',');
    }

    return params;
  }

  /**
   * Make request to forecast API through `withRetry`
   * @private
   */
  private async makeRequestToForecast<T>(
    url: string,
    params: Record<string, string | number>
  ): Promise<T> {
    return this.withRetry(() => this.forecastClient.get<T>(url, { params }).then(r => r.data));
  }

  /**
   * Validate that the forecast response contains the expected data
   * @private
   */
  private validateForecastResponse(
    response: OpenMeteoForecastResponse,
    hourly: boolean
  ): void {
    if (hourly && (!response.hourly || !response.hourly.time || response.hourly.time.length === 0)) {
      throw new DataNotFoundError(
        'OpenMeteo',
        'No hourly forecast data available for the specified location'
      );
    }

    if (!response.daily || !response.daily.time || response.daily.time.length === 0) {
      throw new DataNotFoundError(
        'OpenMeteo',
        'No daily forecast data available for the specified location'
      );
    }
  }

  /**
   * Get the 15-minute precipitation nowcast for a point (`get_forecast`,
   * `granularity: "minutely"`).
   *
   * Only HRRR and ICON-D2 publish native 15-minute data; a plain
   * `minutely_15` request interpolates the hourly series everywhere else, so
   * the model is always named. `selectNowcastModel` picks the model worth
   * asking from a superset box (no request outside both); the response decides
   * coverage (G53) — `classifyNowcastResponse` reads it.
   *
   * Fetched in millimetres with no unit params: the render shows bands, never
   * an amount, so the answer is unit-invariant and the key carries no unit
   * signature.
   *
   * Caching: a covered series expires at the next UTC quarter boundary,
   * because its window starts at the request's current quarter; one that was on its way
   * over a boundary is not kept. A not-covered
   * answer is a null sentinel under its own key for
   * `CacheConfig.ttl.nowcastCoverage` (G7: the two never share a key).
   *
   * @param nowMs - Clock injection for tests (default: `Date.now()`)
   */
  async getNowcast(
    latitude: number,
    longitude: number,
    nowMs: number = Date.now()
  ): Promise<NowcastResult> {
    validateLatitude(latitude);
    validateLongitude(longitude);

    const model = selectNowcastModel(latitude, longitude);
    if (model === null) {
      return { status: 'not-covered', model: null };
    }

    // One entry: a body, or a stored null where the model does not cover the point.
    const cacheKey = Cache.generateKey('openmeteo-nowcast-quarters', latitude, longitude, model);

    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey);
      if (cached === null) {
        return { status: 'not-covered', model };
      }
      if (cached !== undefined) {
        return { status: 'covered', model, response: cached as OpenMeteoNowcastResponse };
      }
    }

    const params: Record<string, string | number> = {
      latitude,
      longitude,
      minutely_15: 'precipitation,precipitation_probability',
      forecast_minutely_15: NOWCAST_REQUEST_QUARTERS,
      models: model,
      timezone: 'auto'
    };

    const sentAt = Date.now();
    const response = await this.makeNowcastRequest(params);
    const receivedMs = nowMs + (Date.now() - sentAt);
    const outcome = classifyNowcastResponse(response.status, response.data);
    // Kept only when it came in the quarter in which it was asked for.
    const isKept = CacheConfig.enabled && Math.floor(receivedMs / QUARTER_MS) === Math.floor(nowMs / QUARTER_MS);

    if (outcome === 'covered') {
      const body = response.data as OpenMeteoNowcastResponse;
      if (isKept && liveQuarterIndices(body, receivedMs).length > 0) {
        this.cache.set(cacheKey, body, msUntilNextQuarter(receivedMs));
      }
      return { status: 'covered', model, response: body };
    }

    if (outcome === 'not-covered') {
      // A body in the store is of this quarter, so the model does cover the point.
      if (isKept && !this.cache.get(cacheKey)) {
        this.cache.set(cacheKey, null, CacheConfig.ttl.nowcastCoverage);
      }
      logger.debug('Nowcast model does not cover point', {
        service: 'OpenMeteo',
        model,
        outcome: 'not-covered'
      });
      return { status: 'not-covered', model };
    }

    if (response.status === 400) {
      // Any other 400 is today's error, exactly: same class, message and
      // securityEvent warn. A body that is not a plain
      // object ('' or null — G111) reaches it as {}.
      const data = response.data;
      const safeData = typeof data === 'object' && data !== null && !Array.isArray(data) ? data : {};
      const safeResponse: AxiosResponse = { ...response, data: safeData };
      return this.handleError(
        new AxiosError(
          `Request failed with status code ${response.status}`,
          AxiosError.ERR_BAD_REQUEST,
          response.config,
          response.request,
          safeResponse
        )
      );
    }

    throw new DataNotFoundError(
      'OpenMeteo',
      'No 15-minute forecast data available for the specified location'
    );
  }

  /**
   * Nowcast request through `withRetry`: a 429, a 5xx or a connection failure
   * is retried; a timeout is not (`isTransientFailure`). A 400 resolves
   * (`nowcastValidateStatus`) and is never retried.
   * @private
   */
  private async makeNowcastRequest(
    params: Record<string, string | number>
  ): Promise<AxiosResponse<unknown>> {
    return this.withRetry(() =>
      this.forecastClient.get<unknown>('/forecast', {
        params,
        validateStatus: nowcastValidateStatus
      })
    );
  }

  /**
   * Get a multi-model forecast comparison from the Open-Meteo Forecast API
   * (`get_forecast`'s `compare_models` flag, `docs/multi-model-comparison-plan.md`
   * D3).
   *
   * A distinct method from `getForecast` — not an option on it — because the
   * `models=` parameter changes the shape of every `daily` key (suffixed per
   * model) rather than adding new keys, and the comparison IS the requested
   * product (D7): unlike the fire-weather flag on `getCurrentConditions`,
   * there is no garnish-retry-without-the-extra-params fallback here. A
   * failed request propagates sanitized via `makeRequestToForecast`'s
   * existing error mapping.
   *
   * @param latitude - Latitude coordinate (-90 to 90)
   * @param longitude - Longitude coordinate (-180 to 180)
   * @param days - Number of forecast days (1-16, default: 7)
   * @param prefs - Unit preferences (default: imperial)
   * @returns Multi-model daily comparison data, suffixed per model
   */
  async getModelComparison(
    latitude: number,
    longitude: number,
    days: number = 7,
    prefs: UnitPreferences = IMPERIAL_PREFERENCES
  ): Promise<OpenMeteoModelComparisonResponse> {
    // Validate coordinates
    validateLatitude(latitude);
    validateLongitude(longitude);

    // Validate days (same 1-16 range as getForecast)
    if (days < 1 || days > 16) {
      throw new InvalidLocationError(
        'OpenMeteo',
        'Forecast days must be between 1 and 16'
      );
    }

    // Build parameters
    const params = this.buildModelComparisonParams(latitude, longitude, days, prefs);

    // Check cache first (unit signature keeps imperial/metric responses distinct).
    // Namespace is 'openmeteo-model-comparison' — distinct from 'openmeteo-forecast'
    // so a comparison response can never serve or be served by a plain-forecast
    // cache entry. The model set (COMPARISON_MODELS) is a fixed constant, so it is
    // deliberately NOT a key component; the cache is in-process, so any future
    // change to the set ships with a restart that clears it.
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('openmeteo-model-comparison', latitude, longitude, days, unitSignature(prefs));
      const cached = this.readForecastEntry<OpenMeteoModelComparisonResponse>(cacheKey);
      if (cached) {
        return cached;
      }

      const sentAt = Date.now();
      const response = await this.makeRequestToForecast<OpenMeteoModelComparisonResponse>('/forecast', params);
      this.validateModelComparisonResponse(response);

      // TTL from config, the same entry getForecast reads — see D8.
      const entry = this.storableEntry(sentAt, response, 'getModelComparison');
      if (entry) {
        this.cache.set(cacheKey, entry, CacheConfig.ttl.forecast);
      }

      return response;
    }

    // No caching
    const response = await this.makeRequestToForecast<OpenMeteoModelComparisonResponse>('/forecast', params);
    this.validateModelComparisonResponse(response);
    return response;
  }

  /**
   * Build request parameters for a multi-model comparison request.
   *
   * Deliberately NOT built on top of `buildForecastParams` — that method's
   * 19-variable daily list, multiplied across `COMPARISON_MODELS.length`
   * models, would sextuple response size for variables the comparison view
   * never renders (D3). Requests exactly the six verified daily variables in
   * a fixed order, plus `models=<COMPARISON_MODELS joined>`.
   * @private
   */
  private buildModelComparisonParams(
    latitude: number,
    longitude: number,
    days: number,
    prefs: UnitPreferences = IMPERIAL_PREFERENCES
  ): Record<string, string | number> {
    return {
      latitude,
      longitude,
      forecast_days: days,
      ...openMeteoUnitParams(prefs),
      timezone: 'auto',
      daily: [
        'weather_code',
        'temperature_2m_max',
        'temperature_2m_min',
        'precipitation_sum',
        'precipitation_probability_max',
        'wind_speed_10m_max'
      ].join(','),
      models: COMPARISON_MODELS.join(',')
    };
  }

  /**
   * Validate that a multi-model comparison response contains usable data.
   *
   * Cannot reuse `validateForecastResponse`: with `models=` set to more than
   * one model, `daily.time` is present but the *unsuffixed* keys that
   * validator checks (e.g. plain `temperature_2m_max`) are absent — every key
   * is suffixed per model instead. This validator instead requires
   * non-empty `daily.time` AND at least one `temperature_2m_max_<model>` key
   * present for a model in `COMPARISON_MODELS`.
   *
   * Defensive note (live-verified, design header fact (a)): a request naming
   * exactly ONE model returns UNSUFFIXED keys — our curated list always
   * requests six models, so that shape should never occur here, but this
   * validator fails loudly with `DataNotFoundError` rather than silently
   * mis-parsing if it ever does.
   * @private
   */
  private validateModelComparisonResponse(response: OpenMeteoModelComparisonResponse): void {
    if (!response.daily || !response.daily.time || response.daily.time.length === 0) {
      throw new DataNotFoundError(
        'OpenMeteo',
        'No model comparison data available for the specified location'
      );
    }

    const hasSuffixedTemperatureKey = COMPARISON_MODELS.some(
      model => Array.isArray(response.daily[`temperature_2m_max_${model}`])
    );
    if (!hasSuffixedTemperatureKey) {
      throw new DataNotFoundError(
        'OpenMeteo',
        'No model comparison data available for the specified location'
      );
    }
  }

  /**
   * Get SEAS5 monthly temperature and precipitation anomalies for a point
   * (`get_forecast` `granularity: "seasonal"`). Contract call: a failure
   * propagates with Open-Meteo's fixed sanitized message. Values stay in the
   * upstream's fixed units (K, mm); no unit parameter is sent, so the cache key
   * carries no unit signature. An all-null answer returns `null`, cached under
   * the same key and TTL (G7).
   */
  async getSeasonalAnomalies(
    latitude: number,
    longitude: number
  ): Promise<OpenMeteoSeasonalResponse | null> {
    validateLatitude(latitude);
    validateLongitude(longitude);

    const cacheKey = Cache.generateKey('openmeteo-seasonal', latitude, longitude);
    if (CacheConfig.enabled) {
      // `!== undefined`, never truthy: the not-covered sentinel is a stored null.
      const cached = this.cache.get(cacheKey);
      if (cached !== undefined) {
        return cached as OpenMeteoSeasonalResponse | null;
      }
    }

    const params: Record<string, string | number> = {
      latitude,
      longitude,
      monthly: 'temperature_2m_anomaly,precipitation_anomaly'
    };
    const body = await this.withRetry(() =>
      this.seasonalClient.get<unknown>('/seasonal', { params }).then(r => r.data)
    );

    const monthly = (body as OpenMeteoSeasonalResponse | null | undefined)?.monthly;
    if (typeof body !== 'object' || body === null || typeof monthly !== 'object' || monthly === null) {
      throw new DataNotFoundError('OpenMeteo', 'Seasonal data was not in the expected shape');
    }
    const response = body as OpenMeteoSeasonalResponse;
    const units = response.monthly_units;
    const tUnit = units?.temperature_2m_anomaly;
    const pUnit = units?.precipitation_anomaly;
    if (
      (tUnit !== undefined && tUnit !== 'K' && tUnit !== '°C') ||
      (pUnit !== undefined && pUnit !== 'mm')
    ) {
      throw new DataNotFoundError('OpenMeteo', 'Seasonal data was not in the expected shape');
    }

    const result = isSeasonalNotCovered(response) ? null : response;
    if (CacheConfig.enabled) {
      this.cache.set(cacheKey, result, CacheConfig.ttl.seasonal);
    }
    return result;
  }

  /**
   * Make request to the ensemble API through `withRetry`. Follows
   * `makeRequestToFlood`'s shape exactly — retry/backoff/sanitization are
   * shared via `withRetry` and `handleError`, wired identically for every host client.
   * @private
   */
  private async makeRequestToEnsemble<T>(
    url: string,
    params: Record<string, string | number>
  ): Promise<T> {
    return this.withRetry(() => this.ensembleClient.get<T>(url, { params }).then(r => r.data));
  }

  /**
   * Get a single-model ensemble spread from the Open-Meteo Ensemble API
   * (`get_forecast`'s `ensemble_spread` flag, `docs/ensemble-spread-plan.md`
   * D3). One fixed model (`ENSEMBLE_MODEL`, imported from the pure
   * `ensembleSpread` util — the service imports the constant from the util,
   * never the reverse, mirroring the corrected `compare_models` arrangement).
   *
   * This is **contract, not garnish** (D7): a failed request propagates
   * sanitized via `makeRequestToEnsemble`'s shared error mapping — there is
   * no retry-without-models and no degraded fallback to a plain forecast.
   *
   * @param latitude - Latitude coordinate (-90 to 90)
   * @param longitude - Longitude coordinate (-180 to 180)
   * @param days - Number of forecast days (1-16, default: 7)
   * @param prefs - Unit preferences (default: imperial)
   * @returns Single-model ensemble daily data: one unsuffixed control-run
   *   series plus `_memberNN` perturbed-member series per variable
   */
  async getEnsembleSpread(
    latitude: number,
    longitude: number,
    days: number = 7,
    prefs: UnitPreferences = IMPERIAL_PREFERENCES
  ): Promise<OpenMeteoEnsembleResponse> {
    // Validate coordinates
    validateLatitude(latitude);
    validateLongitude(longitude);

    // Validate days (same 1-16 range as getForecast / getModelComparison)
    if (days < 1 || days > 16) {
      throw new InvalidLocationError(
        'OpenMeteo',
        'Forecast days must be between 1 and 16'
      );
    }

    // Build parameters
    const params = this.buildEnsembleParams(latitude, longitude, days, prefs);

    // Check cache first (unit signature keeps imperial/metric responses distinct).
    // Namespace is 'openmeteo-ensemble' — distinct from 'openmeteo-forecast' and
    // 'openmeteo-model-comparison' so an ensemble response can never serve or be
    // served by either. ENSEMBLE_MODEL is a fixed constant, so it is deliberately
    // NOT a key component (D8); the cache is in-process, so any future change to
    // the model ships with a restart that clears it.
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('openmeteo-ensemble', latitude, longitude, days, unitSignature(prefs));
      const cached = this.readForecastEntry<OpenMeteoEnsembleResponse>(cacheKey);
      if (cached) {
        return cached;
      }

      const sentAt = Date.now();
      const response = await this.makeRequestToEnsemble<OpenMeteoEnsembleResponse>('/ensemble', params);
      this.validateEnsembleResponse(response);

      // TTL from config, matching getModelComparison's D8 pattern.
      const entry = this.storableEntry(sentAt, response, 'getEnsembleSpread');
      if (entry) {
        this.cache.set(cacheKey, entry, CacheConfig.ttl.forecast);
      }

      return response;
    }

    // No caching
    const response = await this.makeRequestToEnsemble<OpenMeteoEnsembleResponse>('/ensemble', params);
    this.validateEnsembleResponse(response);
    return response;
  }

  /**
   * Build request parameters for a single-model ensemble request.
   *
   * Exactly five daily variables, in a fixed order — **never**
   * `precipitation_probability_max`: verified live on the ensemble endpoint
   * (design "Upstream verification" c) to return HTTP 200 with unit
   * `"undefined"` and all-null control *and* member arrays, because
   * probability is *derived from* ensembles rather than published by them —
   * the wet-member fraction the pure module computes from `precipitation_sum`
   * IS the probability product, so requesting the field would only add a
   * useless all-null series to every response.
   * @private
   */
  private buildEnsembleParams(
    latitude: number,
    longitude: number,
    days: number,
    prefs: UnitPreferences = IMPERIAL_PREFERENCES
  ): Record<string, string | number> {
    return {
      latitude,
      longitude,
      daily: [
        'weather_code',
        'temperature_2m_max',
        'temperature_2m_min',
        'precipitation_sum',
        'wind_speed_10m_max'
      ].join(','),
      models: ENSEMBLE_MODEL,
      forecast_days: days,
      timezone: 'auto',
      ...openMeteoUnitParams(prefs)
    };
  }

  /**
   * Validate that a single-model ensemble response contains usable member
   * data.
   *
   * Requires non-empty `daily.time` AND a daily high series of any member.
   * Fails loudly with `DataNotFoundError` rather than mis-parsing on two
   * shapes it must never silently accept (design "Upstream verification" h):
   *
   * 1. A **memberless plain-forecast shape** — only unsuffixed keys, no
   *    `_memberNN` series (e.g. if the ensemble host ever served a plain
   *    forecast response for some request).
   * 2. The **multi-model renamed-suffix shape** — with more than one model
   *    requested, Open-Meteo suffixes member keys with *resolved internal
   *    names* rather than the requested alias (e.g.
   *    `temperature_2m_max_member01_ncep_gefs_seamless` instead of plain
   *    `temperature_2m_max_member01`). This feature requests exactly one
   *    model (`ENSEMBLE_MODEL`), so this shape is unreachable via our fixed
   *    constant — guarded anyway, since a validator that mis-parses instead
   *    of failing loudly is worse than one that's merely defensive.
   * @private
   */
  private validateEnsembleResponse(response: OpenMeteoEnsembleResponse): void {
    if (!response.daily || !response.daily.time || response.daily.time.length === 0) {
      throw new DataNotFoundError(
        'OpenMeteo',
        'No ensemble spread data available for the specified location'
      );
    }

    const { daily } = response;
    if (!ensembleMembers(daily).members.some(member => Array.isArray(daily[memberKey('temperature_2m_max', member)]))) {
      throw new DataNotFoundError(
        'OpenMeteo',
        'No ensemble spread data available for the specified location'
      );
    }
  }

  /**
   * Get air quality data from Open-Meteo Air Quality API
   *
   * @param latitude - Latitude coordinate (-90 to 90)
   * @param longitude - Longitude coordinate (-180 to 180)
   * @param forecast - Whether to include hourly forecast (default: false, returns current only)
   * @param forecastDays - Number of forecast days (1-7, default: 5)
   * @returns Air quality data including AQI, pollutants, and UV index
   */
  async getAirQuality(
    latitude: number,
    longitude: number,
    forecast: boolean = false,
    forecastDays: number = 5
  ): Promise<OpenMeteoAirQualityResponse> {
    // Validate coordinates
    validateLatitude(latitude);
    validateLongitude(longitude);

    // Validate forecast days
    if (forecastDays < 1 || forecastDays > 7) {
      throw new InvalidLocationError(
        'OpenMeteo',
        'Air quality forecast days must be between 1 and 7'
      );
    }

    // Build parameters
    const params = this.buildAirQualityParams(latitude, longitude, forecast, forecastDays);

    // Check cache first
    if (CacheConfig.enabled) {
      // The names in the request follow from the latitude and longitude alone (`isInCamsEuropeBox`), and both are in
      // the key at full precision, so one key never stands for two requests.
      const cacheKey = Cache.generateKey('openmeteo-airquality', latitude, longitude, forecast, forecastDays);
      const cached = this.readForecastEntry<OpenMeteoAirQualityResponse>(cacheKey);
      if (cached) {
        return cached;
      }

      const sentAt = Date.now();
      const response = await this.makeRequestToAirQuality<OpenMeteoAirQualityResponse>('/air-quality', params);
      this.validateAirQualityResponse(response, forecast);

      // Cached for CacheConfig.ttl.airQuality
      // A damaged hour list is served once: the cut at midnight would remove the edge of a gap, and the day would look whole.
      const entry = this.storableEntry(sentAt, response, 'getAirQuality');
      if (entry && response.hourly && !isWholeHourlyAxis(response.hourly.time)) {
        logger.warn('Open-Meteo air quality body not cached: hours are missing', { service: 'OpenMeteo' });
      } else if (entry) {
        this.cache.set(cacheKey, entry, CacheConfig.ttl.airQuality);
      }

      return response;
    }

    // No caching
    const response = await this.makeRequestToAirQuality<OpenMeteoAirQualityResponse>('/air-quality', params);
    this.validateAirQualityResponse(response, forecast);
    return response;
  }

  /**
   * Build request parameters for air quality data
   * @private
   */
  private buildAirQualityParams(
    latitude: number,
    longitude: number,
    forecast: boolean,
    forecastDays: number
  ): Record<string, string | number> {
    const params: Record<string, string | number> = {
      latitude,
      longitude,
      timezone: 'auto'
    };

    // Always include current data
    params.current = [
      'pm10',
      'pm2_5',
      'carbon_monoxide',
      'nitrogen_dioxide',
      'sulphur_dioxide',
      'ozone',
      'aerosol_optical_depth',
      'dust',
      'uv_index',
      'uv_index_clear_sky',
      'ammonia',
      // Pollen (CAMS European model): real values in Europe, all-null elsewhere
      // (HTTP 200 either way — verified live 2026-08-13). Current block only;
      // the hourly fetch stays trimmed to the three variables the forecast
      // formatter reads (v1.13).
      'alder_pollen',
      'birch_pollen',
      'grass_pollen',
      'mugwort_pollen',
      'olive_pollen',
      'ragweed_pollen',
      'european_aqi',
      'european_aqi_pm2_5',
      'european_aqi_pm10',
      'european_aqi_nitrogen_dioxide',
      'european_aqi_ozone',
      'european_aqi_sulphur_dioxide',
      'us_aqi',
      'us_aqi_pm2_5',
      'us_aqi_pm10',
      'us_aqi_nitrogen_dioxide',
      'us_aqi_ozone',
      'us_aqi_sulphur_dioxide',
      'us_aqi_carbon_monoxide',
      // The wildfire part of PM10: CAMS European model only, null elsewhere. Asked for in its box alone, because a
      // name that the source does not know fails the whole request.
      ...(isInCamsEuropeBox(latitude, longitude) ? ['pm10_wildfires'] : [])
    ].join(',');

    // Optionally include hourly forecast data. The forecast formatter reads only
    // the two AQI composites and UV; the raw pollutant series were fetched but
    // never displayed at any detail level, so they are deliberately not requested.
    if (forecast) {
      params.forecast_days = forecastDays;
      params.hourly = [
        'us_aqi',
        'european_aqi',
        'uv_index'
      ].join(',');
    }

    return params;
  }

  /**
   * Make request to air quality API through `withRetry`
   * @private
   */
  private async makeRequestToAirQuality<T>(
    url: string,
    params: Record<string, string | number>
  ): Promise<T> {
    return this.withRetry(() => this.airQualityClient.get<T>(url, { params }).then(r => r.data));
  }

  /**
   * Validate that the air quality response contains the expected data
   * @private
   */
  private validateAirQualityResponse(
    response: OpenMeteoAirQualityResponse,
    forecast: boolean
  ): void {
    if (!response.current || !response.current.time) {
      throw new DataNotFoundError(
        'OpenMeteo',
        'No current air quality data available for the specified location'
      );
    }

    if (forecast && (!response.hourly || !response.hourly.time || response.hourly.time.length === 0)) {
      throw new DataNotFoundError(
        'OpenMeteo',
        'No hourly air quality forecast data available for the specified location'
      );
    }
  }

  /**
   * Get marine conditions data from Open-Meteo Marine API
   *
   * @param latitude - Latitude coordinate (-90 to 90)
   * @param longitude - Longitude coordinate (-180 to 180)
   * @param forecast - Whether to include daily forecast aggregates and the hourly wave height (default: false, returns current only)
   * @param forecastDays - Number of forecast days (1-16, default: 5). The Marine API
   *   accepts up to 16 days (verified live 2026-07-16), but the underlying model's
   *   horizon is typically ~10 days — trailing days beyond that are null-padded.
   * @returns Marine conditions including waves, swell, and currents
   */
  async getMarine(
    latitude: number,
    longitude: number,
    forecast: boolean = false,
    forecastDays: number = 5
  ): Promise<OpenMeteoMarineResponse> {
    // Validate coordinates
    validateLatitude(latitude);
    validateLongitude(longitude);

    // Validate forecast days
    if (forecastDays < 1 || forecastDays > 16) {
      throw new InvalidLocationError(
        'OpenMeteo',
        'Marine forecast days must be between 1 and 16'
      );
    }

    // Build parameters
    const params = this.buildMarineParams(latitude, longitude, forecast, forecastDays);

    // Check cache first
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('openmeteo-marine', latitude, longitude, forecast, forecastDays);
      const cached = this.readForecastEntry<OpenMeteoMarineResponse>(cacheKey);
      if (cached) {
        return cached;
      }

      const sentAt = Date.now();
      const response = await this.makeRequestToMarine<OpenMeteoMarineResponse>('/marine', params);
      this.validateMarineResponse(response, forecast);

      // Cached for CacheConfig.ttl.marine
      const entry = this.storableEntry(sentAt, response, 'getMarine');
      if (entry) {
        this.cache.set(cacheKey, entry, CacheConfig.ttl.marine);
      }

      return response;
    }

    // No caching
    const response = await this.makeRequestToMarine<OpenMeteoMarineResponse>('/marine', params);
    this.validateMarineResponse(response, forecast);
    return response;
  }

  /**
   * Modelled sea level (MSL) and sea surface temperature for the marine tide section.
   *
   * Garnish: one request, no retry, so a failure adds no latency. Own cache key
   * and the marine TTL; the whole response is cached, never a sliced window.
   * A body that is not a plain object throws before any cache write; an all-null
   * 200 is a valid "not covered" answer and is cached.
   *
   * @param latitude - Latitude coordinate (-90 to 90)
   * @param longitude - Longitude coordinate (-180 to 180)
   */
  async getSeaLevelAndTemperature(
    latitude: number,
    longitude: number
  ): Promise<OpenMeteoSeaLevelResponse> {
    validateLatitude(latitude);
    validateLongitude(longitude);

    const params = {
      latitude,
      longitude,
      current: 'sea_surface_temperature',
      hourly: 'sea_level_height_msl',
      timezone: 'GMT',
      past_hours: SEA_LEVEL_PAST_HOURS,
      forecast_hours: SEA_LEVEL_FORECAST_HOURS
    };

    const fetchSeaLevel = async (): Promise<OpenMeteoSeaLevelResponse> => {
      const response: unknown = await this.withRetry(
        () => this.marineClient.get<unknown>('/marine', { params }).then(r => r.data),
        0
      );
      if (response === null || typeof response !== 'object' || Array.isArray(response)) {
        throw new DataNotFoundError('OpenMeteo', 'No sea level data available for the specified location');
      }
      return response as OpenMeteoSeaLevelResponse;
    };

    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('openmeteo-marine-sea-level', latitude, longitude);
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached as OpenMeteoSeaLevelResponse;
      }
      const response = await fetchSeaLevel();
      this.cache.set(cacheKey, response, CacheConfig.ttl.marine);
      return response;
    }

    return fetchSeaLevel();
  }

  /**
   * Build request parameters for marine data. A forecast call also asks for the
   * hourly wave height, which rides in the same request as the daily block.
   * @private
   */
  private buildMarineParams(
    latitude: number,
    longitude: number,
    forecast: boolean,
    forecastDays: number
  ): Record<string, string | number> {
    const params: Record<string, string | number> = {
      latitude,
      longitude,
      timezone: 'auto'
    };

    // Always include current data
    params.current = [
      'wave_height',
      'wave_direction',
      'wave_period',
      'wind_wave_height',
      'wind_wave_direction',
      'wind_wave_period',
      'wind_wave_peak_period',
      'swell_wave_height',
      'swell_wave_direction',
      'swell_wave_period',
      'swell_wave_peak_period',
      'ocean_current_velocity',
      'ocean_current_direction'
    ].join(',');

    // Optionally include daily forecast aggregates
    if (forecast) {
      params.forecast_days = forecastDays;
      params.daily = [
        'wave_height_max',
        'wave_direction_dominant',
        'wave_period_max',
        'wind_wave_height_max',
        'wind_wave_direction_dominant',
        'wind_wave_period_max',
        'wind_wave_peak_period_max',
        'swell_wave_height_max',
        'swell_wave_direction_dominant',
        'swell_wave_period_max',
        'swell_wave_peak_period_max'
      ].join(',');
      params.hourly = 'wave_height';
    }

    return params;
  }

  /**
   * Make request to marine API through `withRetry`
   * @private
   */
  private async makeRequestToMarine<T>(
    url: string,
    params: Record<string, string | number>
  ): Promise<T> {
    return this.withRetry(() => this.marineClient.get<T>(url, { params }).then(r => r.data));
  }

  /**
   * Validate that the marine response contains the expected data
   * @private
   */
  private validateMarineResponse(
    response: OpenMeteoMarineResponse,
    forecast: boolean
  ): void {
    if (!response.current || !response.current.time) {
      throw new DataNotFoundError(
        'OpenMeteo',
        'No current marine conditions data available for the specified location'
      );
    }

    if (forecast && (!response.daily || !response.daily.time || response.daily.time.length === 0)) {
      throw new DataNotFoundError(
        'OpenMeteo',
        'No daily marine forecast data available for the specified location'
      );
    }
  }

  /**
   * Get river discharge data from the Open-Meteo Flood API (GloFAS v4 model)
   *
   * Accepts one or more coordinate pairs in a single request — this is what
   * lets the channel-snapping probe (a 3x3 grid around a target point) fetch
   * its whole neighborhood as one HTTP call instead of nine.
   *
   * Does NOT validate that any returned series is non-null: a location with
   * no river running through its grid cell (ocean, desert) legitimately
   * returns HTTP 200 with null-filled arrays, and that must reach the
   * caller rather than being treated as an error.
   *
   * @param latitudes - Latitude coordinates (-90 to 90), one per point
   * @param longitudes - Longitude coordinates (-180 to 180), one per point,
   *   same length and order as `latitudes`
   * @param forecastDays - Number of forecast days (1-210, default: 7). The
   *   live API accepts up to 366, but 210 is the documented contract.
   * @returns One response per requested coordinate, always as an array —
   *   Open-Meteo returns a bare object for a single-coordinate request and
   *   an array for a multi-point request, and this normalizes both shapes.
   */
  async getRiverDischarge(
    latitudes: number[],
    longitudes: number[],
    forecastDays: number = 7
  ): Promise<OpenMeteoFloodResponse[]> {
    if (latitudes.length === 0 || longitudes.length === 0) {
      throw new InvalidLocationError(
        'OpenMeteo',
        'At least one coordinate pair is required for river discharge lookup'
      );
    }

    if (latitudes.length !== longitudes.length) {
      throw new InvalidLocationError(
        'OpenMeteo',
        'Latitude and longitude arrays must have the same length'
      );
    }

    // Validate every coordinate
    latitudes.forEach(lat => validateLatitude(lat));
    longitudes.forEach(lon => validateLongitude(lon));

    // Validate forecast days
    if (forecastDays < 1 || forecastDays > 210) {
      throw new InvalidLocationError(
        'OpenMeteo',
        'River discharge forecast days must be between 1 and 210'
      );
    }

    // Build parameters
    const params = this.buildFloodParams(latitudes, longitudes, forecastDays);

    // Rounded coordinates for the cache key: 2 decimals stays finer than
    // the 0.05-degree probe pitch, so distinct probe grids never collide.
    const roundedCoords = latitudes
      .map((lat, i) => `${lat.toFixed(2)},${longitudes[i].toFixed(2)}`)
      .join('|');

    // Check cache first
    if (CacheConfig.enabled) {
      const cacheKey = Cache.generateKey('openmeteo-flood', roundedCoords, forecastDays);
      // The reader splits a stored answer by its own clock, so one that lost days is still right. One with no day left
      // is a miss.
      const cached = this.cache.get(cacheKey) as OpenMeteoFloodResponse[] | undefined;
      const sentAt = new Date();
      if (cached && isReusableGrid(cached, latitudes.length, sentAt, sentAt)) {
        return cached;
      }

      const normalized = await this.fetchFloodCells(params, latitudes.length);

      // A damaged answer, or one that crossed a local midnight on its way, is served once and never stored.
      if (isReusableGrid(normalized, latitudes.length, sentAt, new Date())) {
        this.cache.set(cacheKey, normalized, CacheConfig.ttl.floodDischarge);
      }

      return normalized;
    }

    // No caching
    return this.fetchFloodCells(params, latitudes.length);
  }

  /** The cells of one answer. With another number of them than asked for, nobody knows which belongs to which point. */
  private async fetchFloodCells(params: Record<string, string | number>, count: number): Promise<OpenMeteoFloodResponse[]> {
    const response = await this.makeRequestToFlood<OpenMeteoFloodResponse | OpenMeteoFloodResponse[]>('/flood', params);
    const cells = Array.isArray(response) ? response : [response];
    if (cells.length !== count) {
      throw new ServiceUnavailableError('OpenMeteo', new Error('River discharge answer has another number of cells'));
    }
    return cells;
  }

  /**
   * Build request parameters for river discharge data
   * @private
   */
  private buildFloodParams(
    latitudes: number[],
    longitudes: number[],
    forecastDays: number
  ): Record<string, string | number> {
    return {
      latitude: latitudes.join(','),
      longitude: longitudes.join(','),
      daily: [
        'river_discharge',
        'river_discharge_mean',
        'river_discharge_median',
        'river_discharge_max',
        'river_discharge_min',
        'river_discharge_p25',
        'river_discharge_p75'
      ].join(','),
      past_days: 31,
      forecast_days: forecastDays,
      timezone: 'auto'
    };
  }

  /**
   * Make request to flood API through `withRetry`
   * @private
   */
  private async makeRequestToFlood<T>(
    url: string,
    params: Record<string, string | number>
  ): Promise<T> {
    return this.withRetry(() => this.floodClient.get<T>(url, { params }).then(r => r.data));
  }

  /**
   * Get climate normals (1991-2020 averages) for a specific date
   *
   * Backed by a per-location, per-instance **table** (D1): the first call for
   * a given `(lat2dp, lon2dp)` fetches one full year (1991-01-01…2020-12-31)
   * of daily archive data and computes all 366 `"MM-DD"` slots in one pass
   * (`computeNormalsTable`); the table itself — not a per-date result — is
   * what's cached, under `getNormalsTableCacheKey` with TTL
   * `CacheConfig.ttl.normals`. Every subsequent call for the same location,
   * for any date (including the fan-out `get_weather_summary` makes across
   * forecast + current), indexes into the cached table instead of refetching
   * — including when the table's slots are all unavailable (open ocean: the
   * table itself still caches, so a second date at that location makes no
   * second archive pull).
   *
   * @param latitude - Latitude (-90 to 90)
   * @param longitude - Longitude (-180 to 180)
   * @param month - Month (1-12)
   * @param day - Day of month (1-31)
   * @returns Climate normals (30-year averages) in Fahrenheit and inches
   * @throws {InvalidLocationError} If coordinates are invalid
   * @throws {DataNotFoundError} If the requested date's slot has too few
   *   qualifying samples in the 30-year record (open ocean, sparse archive)
   * @throws {ServiceUnavailableError} If Open-Meteo API is unavailable
   */
  async getClimateNormals(
    latitude: number,
    longitude: number,
    month: number,
    day: number
  ): Promise<ClimateNormals> {
    validateLatitude(latitude);
    validateLongitude(longitude);

    const table = await this.getNormalsTable(latitude, longitude);

    const slotKey = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const slot = table[slotKey];

    if (!slot) {
      throw new DataNotFoundError(
        'OpenMeteo',
        `No climate normals available for ${month}/${day} at this location (insufficient samples in the 1991-2020 record)`
      );
    }

    return {
      tempHigh: slot.tempHigh,
      tempLow: slot.tempLow,
      precipitation: slot.precipitation,
      source: 'Open-Meteo',
      month,
      day
    };
  }

  /** Attach (or detach, with `undefined`) the on-disk store for the normals and climate-trend tables. */
  useArchiveTableStore(store: ArchiveTableStore | undefined): void {
    this.archiveTableStore = store;
  }

  /**
   * Get the cached full-year normals table for a location, fetching and
   * computing it on a cache miss. Private — `getClimateNormals` is the
   * public per-date entry point per D1's kept signature.
   * @private
   */
  private async getNormalsTable(latitude: number, longitude: number): Promise<NormalsTable> {
    const cacheKey = getNormalsTableCacheKey(latitude, longitude);
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as NormalsTable | undefined;
      if (cached) {
        const redacted = redactCoordinatesForLogging(latitude, longitude);
        logger.info('Climate normals table cache hit', { ...redacted });
        return cached;
      }
      // Disk read: synchronous, so no await splits it from the return (G20).
      if (this.archiveTableStore) {
        const stored = this.archiveTableStore.read(NORMALS_TABLE_KIND, cacheKey);
        if (stored) {
          this.cache.set(cacheKey, stored, CacheConfig.ttl.normals);
          const redacted = redactCoordinatesForLogging(latitude, longitude);
          logger.info('Climate normals table disk cache hit', { ...redacted });
          return stored;
        }
      }
    }

    // Join a pull already running for this location rather than racing it (D3).
    if (this.normalsTableInFlight.has(cacheKey)) {
      const redacted = redactCoordinatesForLogging(latitude, longitude);
      logger.info('Joining in-flight climate normals table pull', { ...redacted });
    }

    // The helper deletes the entry when the pull settles, so a failed pull
    // leaves nothing behind — the next caller starts a fresh one (A7).
    return sharedPull(
      this.normalsTableInFlight,
      cacheKey,
      () => this.fetchNormalsTable(latitude, longitude, cacheKey),
      () => {
        // No error line here: the pull runs on and its own catch logs a failure once; this caller says only that it stopped waiting.
        logger.info("Climate normals caller's time budget ran out before the table was ready", {
          ...redactCoordinatesForLogging(latitude, longitude)
        });
        throw new ServiceUnavailableError('OpenMeteo', budgetTimeoutError());
      }
    );
  }

  /**
   * Fetch and compute one location's full-year normals table, with a single
   * bounded retry on a rate limit (D3). A second 429 — and every non-429
   * error, immediately — propagates unchanged to the call site's existing
   * catch, so normals stay garnish and never fail the parent response.
   * A backoff that the tool budget cannot fit is not taken: the pull ends with
   * the error it has (`backoffFitsToolBudget`).
   * @private
   */
  private async fetchNormalsTable(
    latitude: number,
    longitude: number,
    cacheKey: string
  ): Promise<NormalsTable> {
    const redacted = redactCoordinatesForLogging(latitude, longitude);
    logger.info('Fetching one full year of historical data for climate normals table', {
      ...redacted
    });

    // Fetch the full 30-year climate normals period (1991-2020) in one pull.
    const params: Record<string, string | number> = {
      latitude,
      longitude,
      start_date: '1991-01-01',
      end_date: '2020-12-31',
      daily: 'temperature_2m_max,temperature_2m_min,precipitation_sum',
      // The days of the place, not UTC days. The zone is that of the cell that the cache key names, and a plain
      // name: `guessTimezoneFromCoords` can answer with a fixed offset of the present clock.
      timezone: standardOffsetLabel(zoneNameFromCoords(roundCoordinate(latitude), roundCoordinate(longitude)))
    };

    try {
      let response: OpenMeteoHistoricalResponse;
      try {
        response = await this.makeRequest<OpenMeteoHistoricalResponse>('/archive', params, 0);
      } catch (error) {
        if (!(error instanceof RateLimitError) || isLongWindowLimit(error)) {
          throw error;
        }

        // Tested before the warn, so the log never claims a retry that does not happen.
        const delay = NORMALS_RETRY_DELAY_MS + Math.random() * NORMALS_RETRY_JITTER_MS;
        if (!backoffFitsToolBudget(delay)) {
          throw error;
        }

        logger.warn('Climate normals archive pull rate-limited, retrying once', {
          ...redacted,
          service: 'OpenMeteo'
        });

        await new Promise(resolve => setTimeout(resolve, delay));

        // A second 429 propagates — one retry is the whole budget.
        response = await this.makeRequest<OpenMeteoHistoricalResponse>('/archive', params, 0);
      }

      const table = computeNormalsTable(response);

      if (CacheConfig.enabled) {
        this.cache.set(cacheKey, table, CacheConfig.ttl.normals);
        // Only a body with the full 1991-2020 axis is worth keeping on disk.
        if (isCompleteNormalsResponse(response)) {
          this.archiveTableStore?.write(NORMALS_TABLE_KIND, cacheKey, table);
        }
      }

      const successRedacted = redactCoordinatesForLogging(latitude, longitude);
      logger.info('Climate normals table computed successfully', { ...successRedacted });

      return table;
    } catch (error) {
      this.logNormalsTableFailure(error);
      throw error;
    }
  }

  /**
   * The ERA5 annual climate table for a location: one archive request for 1950-01-01 through the end
   * of `lastYear`, parsed into complete-year rows before anything is cached. Contract: one attempt, no
   * retry, and every failure propagates with a fixed message.
   */
  async getClimateTrendTable(
    latitude: number,
    longitude: number,
    lastYear: number
  ): Promise<AnnualClimateTable> {
    validateLatitude(latitude);
    validateLongitude(longitude);
    const cacheKey = getClimateTrendTableCacheKey(latitude, longitude, lastYear);
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as AnnualClimateTable | undefined;
      if (cached) {
        logger.debug('Climate trend table cache hit', {
          latitude: roundCoordinate(latitude),
          longitude: roundCoordinate(longitude),
        });
        return cached;
      }
      // Disk read: synchronous, so no await splits it from the return (G20). Only a table that had the
      // finalized TTL is ever written, so its TTL is recomputed the same way here.
      if (this.archiveTableStore) {
        const stored = this.archiveTableStore.read(CLIMATE_TREND_TABLE_KIND, cacheKey);
        // Only what the write guard admits is promoted: this request's year, every year complete.
        // Anything else (a hand-edited file) is a miss, and the fetch below replaces it.
        if (
          stored &&
          stored.lastYear === lastYear &&
          stored.incompleteYears.temperature.length === 0 &&
          stored.incompleteYears.precipitation.length === 0
        ) {
          this.cache.set(cacheKey, stored, getHistoricalDataTTL(`${lastYear}-12-31`));
          logger.info('Climate trend table disk cache hit', {
            latitude: roundCoordinate(latitude),
            longitude: roundCoordinate(longitude),
          });
          return stored;
        }
      }
    }

    return sharedPull(
      this.climateTrendInFlight,
      cacheKey,
      () => this.fetchClimateTrendTable(latitude, longitude, lastYear, cacheKey),
      () => {
        // Not logged here: the pull runs on and its own catch logs a failure once; the dispatch logs this result.
        throw new ServiceUnavailableError('OpenMeteo', budgetTimeoutError());
      }
    );
  }

  /** One archive request, parsed before it is cached. */
  private async fetchClimateTrendTable(
    latitude: number,
    longitude: number,
    lastYear: number,
    cacheKey: string
  ): Promise<AnnualClimateTable> {
    const params: Record<string, string | number> = {
      latitude: roundCoordinate(latitude),
      longitude: roundCoordinate(longitude),
      start_date: `${CLIMATE_TREND_FIRST_YEAR}-01-01`,
      end_date: `${lastYear}-12-31`,
      daily: CLIMATE_TREND_DAILY_VARIABLES.join(','),
      models: CLIMATE_TREND_MODEL,
      timezone: 'GMT',
    };

    try {
      let body: unknown;
      try {
        // A cold 1950→ pull can take longer than the client timeout; one attempt, so let it use the pull's own
        // budget (the seam still clamps).
        const remaining = remainingToolBudgetMs();
        const clientTimeout = this.client.defaults.timeout;
        const timeoutMs =
          remaining !== undefined && typeof clientTimeout === 'number' && remaining > clientTimeout
            ? remaining
            : undefined;
        body = await this.makeRequest<unknown>('/archive', params, 0, timeoutMs);
      } catch (error) {
        if (error instanceof RateLimitError) {
          // handleError already logged the one warn; this only swaps the user text.
          const limited = new RateLimitError('OpenMeteo', CLIMATE_TREND_RATE_LIMIT_MESSAGE);
          markLogged(limited);
          throw limited;
        }
        throw error;
      }

      let table: AnnualClimateTable;
      try {
        table = parseClimateTrendDaily(body, lastYear);
      } catch (error) {
        if (error instanceof ClimateTrendUnitError) {
          throw new DataNotFoundError('OpenMeteo', 'Climate trend data is not in the expected units');
        }
        if (error instanceof ClimateTrendShapeError) {
          throw new DataNotFoundError('OpenMeteo', 'Climate trend data is not usable at this location');
        }
        throw error;
      }

      if (CacheConfig.enabled) {
        const incomplete =
          table.incompleteYears.temperature.length > 0 || table.incompleteYears.precipitation.length > 0;
        const ttl = incomplete ? CacheConfig.ttl.recentHistorical : getHistoricalDataTTL(`${lastYear}-12-31`);
        this.cache.set(cacheKey, table, ttl);
        // Only a table that would be kept forever in memory is kept on disk: every year complete and the
        // last year past the correction window (G236).
        if (!incomplete && ttl === Infinity) {
          this.archiveTableStore?.write(CLIMATE_TREND_TABLE_KIND, cacheKey, table);
        }
      }
      return table;
    } catch (error) {
      this.logClimateTrendFailure(error);
      throw error;
    }
  }

  /** The one log line for a failed climate-trend pull, unless the service already logged it. */
  private logClimateTrendFailure(error: unknown): void {
    if (wasLogged(error)) return;
    logger.error('Failed to fetch climate trend table', undefined, { ...describeErrorForLogging(error) });
  }

  /** The one log line for a failed normals pull, unless the service already logged it; the pull's catch is its only caller. */
  private logNormalsTableFailure(error: unknown): void {
    if (wasLogged(error)) return;
    logger.error('Failed to compute climate normals table', undefined, { ...describeErrorForLogging(error) });
  }
}
