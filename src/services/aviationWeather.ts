/**
 * Service for the NOAA Aviation Weather Center's data API
 * — https://aviationweather.gov/api/data
 *
 * Keyless JSON, v4, no signup. Documented at 100 req/min with a descriptive
 * User-Agent advised. One client, one retry rule and one error mapper serve
 * every endpoint this file reads:
 *
 *   - `/metar` by bounding box (`get_current_conditions`: `source="metar"`, and as garnish the
 *     airport section below a model answer) and by station (`get_aviation_weather`, garnish: never retried);
 *   - `/taf` by station and by bounding box;
 *   - `/stationinfo` by station;
 *   - `/pirep` by bounding box (garnish: never retried);
 *   - `/sigmet` and `/gairmet` (`fore` 0, 3 and 6): world feeds, one pull
 *     shared by every location (GD1, GD2).
 *
 * The METAR bbox path keeps its own lenient body parser, which its tests
 * lock. The row methods read their rows through `parseRows`, which returns
 * `[]` only for an empty body (the API's 204) or an empty array, and throws
 * on any other shape (G4). The two world feeds read through the stricter
 * `parseFeed`: their body must be a JSON array, because a world feed with no
 * body is not an honest empty: an empty body throws its own fixed message
 * (`EMPTY_FEED_RESPONSE`), any other unusable body the unexpected-response
 * message. Shapes read live 2026-11-28
 * (`.devdocs/plan-aviation-weather-tool-impl.md`, GD1, GD2, GD4 and GD7).
 *
 * Three METAR behaviours were verified live (2026-08-13, see the "Verified
 * API contract" section of `docs/metar-plan.md`) and are load-bearing here:
 *
 *   - Empty and invalid bbox queries return **HTTP 204 with an empty body**
 *     — not an empty JSON array. Calling `.json()`/`JSON.parse` on it
 *     throws, so it must be handled before any parsing is attempted.
 *   - A sustained burst produced **HTTP 502 with an HTML body** from the
 *     Azure gateway fronting the API. Non-2xx responses must never be
 *     parsed as JSON, and the raw body must never reach a thrown error
 *     message. The endpoint recovered on retry, so the existing
 *     retry/backoff pattern is required, not optional.
 *   - Results carry no distance field and are not usefully sorted; nearest-
 *     station selection is entirely client-side (see `src/utils/metarStation.ts`,
 *     a later task).
 */

import axios, { AxiosInstance } from 'axios';
import type {
  AwcStationInfo,
  BoundingBox,
  GAirmetAdvisory,
  MetarObservation,
  PilotReport,
  SigmetAdvisory,
  TafForecast
} from '../types/aviationWeather.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger, redactCoordinatesForLogging } from '../utils/logger.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { VERSION } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { KM_PER_ARC_DEGREE, roundBoxOutward, sphericalCapBoxes } from '../utils/tafForecast.js';
import { MEASURED_REQUEST_RADIUS_KM, measuredPoint } from '../utils/measuredNearby.js';
import { classifySourceFailure, createCircuitBreaker, type CircuitBreaker, type SourceOutcome } from '../utils/circuitBreaker.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import { markLogged } from '../utils/loggedFailure.js';
import { readAirportRow, type AirportRow } from '../utils/airportReport.js';
import { readMetarRow } from '../utils/metarStation.js';
import { backoffFitsToolBudget } from '../utils/toolBudget.js';
import { ApiError, ServiceUnavailableError } from '../errors/ApiError.js';

export interface AviationWeatherServiceConfig {
  baseURL?: string;
  timeout?: number;
  maxRetries?: number;
}

/** Descriptive User-Agent for this service only — does not touch the shared `getUserAgent()`. */
const METAR_USER_AGENT = `weather-mcp/${VERSION} (+https://github.com/weather-mcp/weather-mcp)`;

/** Per-request cap of `getAirportReportsNear`, as of the other measured sections. The smaller of this and the client's applies. */
export const AIRPORT_REPORTS_TIMEOUT_MS = 5_000;

/** HTTP statuses treated as transient (Azure gateway failures observed live) — the only statuses that trigger a retry. */
const TRANSIENT_STATUSES = new Set([502, 503, 504]);

/** Minimal structural shape of an axios-style error, checked without `any`. */
interface AxiosLikeError {
  response?: {
    status: number;
    data?: unknown;
    headers?: Record<string, string | undefined>;
  };
  code?: string;
  message?: string;
}

function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Clamp a bounding box to valid lat/lon ranges (±90/±180) and guarantee the
 * result is never inverted (`minLon > maxLon`). Latitude never wraps, so an
 * inverted latitude pair after clamping can only mean the input was already
 * bogus and is corrected by swapping. Longitude can wrap at the
 * antimeridian; if independent clamping of `minLon`/`maxLon` would invert
 * the box, this narrows to the western edge rather than emit an inverted
 * bbox. A search over the antimeridian comes as two boxes (`sphericalCapBoxes`).
 */
export function clampBoundingBox(bbox: BoundingBox): BoundingBox {
  let minLat = clamp(bbox.minLat, -90, 90);
  let maxLat = clamp(bbox.maxLat, -90, 90);
  if (minLat > maxLat) {
    [minLat, maxLat] = [maxLat, minLat];
  }

  const minLon = clamp(bbox.minLon, -180, 180);
  let maxLon = clamp(bbox.maxLon, -180, 180);
  if (minLon > maxLon) {
    logger.warn('Clamped METAR bbox would invert; narrowing to a single-longitude line', {
      original: {
        sw: redactCoordinatesForLogging(bbox.minLat, bbox.minLon),
        ne: redactCoordinatesForLogging(bbox.maxLat, bbox.maxLon)
      }
    });
    maxLon = minLon;
  }

  return { minLat, minLon, maxLat, maxLon };
}

/** True if a response body looks like HTML (or otherwise clearly isn't JSON) rather than API data. */
function looksLikeNonJsonBody(data: unknown, contentType?: string): boolean {
  if (contentType && contentType.toLowerCase().includes('text/html')) {
    return true;
  }
  if (typeof data !== 'string') {
    return false;
  }
  const trimmed = data.trim();
  if (trimmed.length === 0) {
    return false;
  }
  return trimmed.startsWith('<') || /<html/i.test(trimmed);
}

/**
 * Build a sanitized, bounded error detail message for a non-2xx response.
 * Never includes the raw response body when that body looks like HTML —
 * a gateway error page must not leak into a thrown error message.
 */
function sanitizedErrorDetail(status: number, data: unknown, contentType?: string): string {
  if (looksLikeNonJsonBody(data, contentType)) {
    return `AviationWeather API returned status ${status}`;
  }
  if (typeof data === 'string' && data.trim().length > 0 && data.length <= 200) {
    return data.trim();
  }
  if (data && typeof data === 'object' && 'message' in data) {
    const message = (data as { message?: unknown }).message;
    if (typeof message === 'string' && message.length > 0 && message.length <= 200) {
      return message;
    }
  }
  return `AviationWeather API returned status ${status}`;
}

/**
 * Response-size cap. Re-measured 2026-11-28 (redirects off, this service's headers, decoded bytes):
 * the largest answer of any request this file builds was a widest-tier TAF box centred on
 * (40, -80), 10° × 13.1°, at 204,022 bytes. A 20° × 10° TAF box over 50–60°N, 0–20°E was 107,267;
 * a 20° × 30° METAR box over 30–50°N, 105–75°W was 131,256; a 6° × 7° PIREP box at `age=3` was
 * 67,857; a station's TAF, METAR or station info was under 2,200. 8 × 204,022 = 1,632,176, under
 * the 2 MiB floor, which therefore holds.
 */
const AVIATIONWEATHER_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** A four-character ICAO identifier, the only station value any `ids=` query carries. */
const STATION_ID_PATTERN = /^[A-Z0-9]{4}$/;

/** The fixed message of a 200 whose body is neither empty nor a JSON array of objects. */
const UNEXPECTED_RESPONSE = 'AviationWeather API returned an unexpected response';

/** The fixed message of a world feed that answered with no body (a 204, delivered by axios as `''`, G111). */
export const EMPTY_FEED_RESPONSE = 'AviationWeather API returned an empty response';

/**
 * What the request error behind a mapped one says about the source, for the breaker. Read before the mapping, which
 * drops the proxy's mark and the `Retry-After`. Beside the error, as the mark of `loggedFailure.ts` is, so that nothing prints it.
 */
const sourceOutcomes = new WeakMap<object, SourceOutcome>();

/** A cached lookup that may legitimately be `null`, so a cached `null` is never read as a miss. */
interface CachedLookup<T> {
  value: T | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Refuse any station identifier that is not four upper-case letters or digits, before it reaches
 * a cache key or a URL (G5). The handler validates first; this is the service's own check. The
 * message is fixed: it never repeats the value.
 */
function assertStationId(id: string): void {
  if (typeof id !== 'string' || !STATION_ID_PATTERN.test(id)) {
    throw new Error('Invalid station identifier: must be a four-character ICAO identifier');
  }
}

/**
 * Read a row endpoint's body (G4, G111). An empty or whitespace-only string is zero rows: that is
 * the API's 204, which axios delivers as `''`, never `null`. An array is the rows, whatever they are.
 * Anything else is a shape this service did not recognise and throws a fixed, non-retryable
 * error: it is never read as an empty answer.
 */
function parseList(data: unknown): unknown[] {
  if (typeof data === 'string' && data.trim().length === 0) {
    return [];
  }
  if (Array.isArray(data)) {
    return data;
  }
  throw new ApiError(UNEXPECTED_RESPONSE, 502, 'AviationWeather', UNEXPECTED_RESPONSE, [], false);
}

/** `parseList` where one row that is no plain object makes the whole answer one that is not recognised. */
function parseRows<T>(data: unknown): T[] {
  const rows = parseList(data);
  if (rows.every(isPlainObject)) {
    return rows as T[];
  }
  throw new ApiError(UNEXPECTED_RESPONSE, 502, 'AviationWeather', UNEXPECTED_RESPONSE, [], false);
}

/**
 * Read a world feed's body (`/sigmet`, `/gairmet`; G4, G111). Stricter than `parseRows`: the body
 * must be a JSON array of plain objects. An empty or whitespace-only string (a 204, which axios
 * delivers as `''`) throws `EMPTY_FEED_RESPONSE`; an object and a non-JSON string throw the fixed
 * unexpected-response error. Both throw, never `[]`: a world feed that answers with no body has
 * said nothing, not "no hazards". An empty array is returned as `[]`; what an empty feed means is
 * the pure layer's decision.
 */
function parseFeed<T>(data: unknown): T[] {
  if (Array.isArray(data) && data.every(isPlainObject)) {
    return data as T[];
  }
  if (typeof data === 'string' && data.trim().length === 0) {
    throw new ApiError(EMPTY_FEED_RESPONSE, 502, 'AviationWeather', EMPTY_FEED_RESPONSE, [], false);
  }
  throw new ApiError(UNEXPECTED_RESPONSE, 502, 'AviationWeather', UNEXPECTED_RESPONSE, [], false);
}

/** The G-AIRMET forecast hours the service pulls (GD2). */
const GAIRMET_FORECAST_HOURS: ReadonlySet<number> = new Set([0, 3, 6]);

/**
 * True when every item of a G-AIRMET pull shares one `validTime`. A pull holding two is a cycle
 * change in progress (GD2 rule 0): the old snapshot is shrinking while the new one grows, so
 * caching it would hold a partial set past the end of the change. A missing `validTime` counts as
 * a value of its own, so a malformed item also keeps the pull out of the cache.
 */
function holdsOneValidTime(rows: GAirmetAdvisory[]): boolean {
  return new Set(rows.map(row => row.validTime)).size <= 1;
}

/** Format a bounding box as the API's `bbox` query value. */
function bboxParam(bbox: BoundingBox): string {
  return `${bbox.minLat},${bbox.minLon},${bbox.maxLat},${bbox.maxLon}`;
}

/**
 * NOAA Aviation Weather Center data API client. No API key required.
 */
export class AviationWeatherService {
  private client: AxiosInstance;
  private cache: Cache<unknown>;
  private maxRetries: number;
  /** The cap of `getAirportReportsNear`: the client's own timeout when that is shorter. `0` is none to axios. */
  private readonly airportReportsTimeoutMs: number;
  /** In-flight pulls of the world feeds and of `getAirportReportsNear` by cache key, so concurrent callers share one request. */
  private inFlight = new Map<string, Promise<unknown>>();
  /** For `getAirportReportsNear` alone: a contract request never meets it. */
  private airportBreaker: CircuitBreaker | undefined = CIRCUIT_BREAKER.enabled ? createCircuitBreaker(CIRCUIT_BREAKER) : undefined;

  constructor(config: AviationWeatherServiceConfig = {}) {
    const {
      baseURL = 'https://aviationweather.gov/api/data',
      timeout = CacheConfig.apiTimeoutMs,
      maxRetries = 3
    } = config;

    this.maxRetries = maxRetries;
    this.airportReportsTimeoutMs = timeout > 0 ? Math.min(timeout, AIRPORT_REPORTS_TIMEOUT_MS) : AIRPORT_REPORTS_TIMEOUT_MS;
    this.cache = new Cache(CacheConfig.maxSize);

    this.client = axios.create({
      baseURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': METAR_USER_AGENT
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: AVIATIONWEATHER_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    this.client.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );
  }

  /**
   * Fetch decoded METAR observations for every station within a bounding
   * box. The box is clamped (never inverted), then rounded outward to 2
   * decimals (`roundBoxOutward`): the AWC answers HTTP 400 to an edge with more
   * than 6 (G184). That one box is both the request and the cache key, so a
   * stored answer holds the whole box of every call that reads it. Returns `[]` for an empty bbox result
   * (HTTP 204) rather than throwing. A row that `readMetarRow` cannot read is `null`,
   * so that the caller knows of it. `retry` is false where an answer is at hand already.
   *
   * Without `hours` the API sends only the newest report of a station, and only when it is about an hour old at most
   * (71 minutes was the oldest of 34 rows, 2026-12-31). With `hours` it sends every report of that time, so a station
   * has several rows, and an answer of `METAR_MAX_ROWS` rows may be cut.
   */
  async getMetarsInBoundingBox(bbox: BoundingBox, retry = true, hours?: number): Promise<(MetarObservation | null)[]> {
    const requestBox = roundBoxOutward(clampBoundingBox(bbox), 2);
    const cacheKey = Cache.generateKey('metar-bbox', bboxParam(requestBox), ...(hours === undefined ? [] : [hours]));

    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as MetarObservation[] | undefined;
      if (cached) {
        // Without the key: the middle of the box is the caller's place.
        logger.info('METAR bbox cache hit');
        return cached;
      }
    }

    const data = await this.makeRequest(
      '/metar',
      {
        bbox: bboxParam(requestBox),
        format: 'json',
        ...(hours === undefined ? {} : { hours: String(hours) })
      },
      retry
    );
    const observations = parseList(data).map(readMetarRow);

    // An answer with a row that cannot be read is not kept, so that the next call sees a repaired one.
    if (CacheConfig.enabled && !observations.includes(null)) {
      this.cache.set(cacheKey, observations, CacheConfig.ttl.metarObservations);
    }

    return observations;
  }

  /**
   * The newest report of each airport within 26 km of the 2 dp point, for the section below a model answer. Garnish: one
   * attempt with a cap of its own, and a source that keeps failing rests. A stored answer is given also then. A row that
   * cannot be read keeps its station and time, so that an older report does not take its place. One without them makes
   * the whole answer a failure: it is not kept, and it counts for the breaker.
   *
   * Two boxes at the date line, one after the other: when the first fails, the second is not asked, so one call has one
   * failure and one log line. Calls for one box share its request, so an older answer never replaces a newer one.
   */
  async getAirportReportsNear(latitude: number, longitude: number): Promise<AirportRow[]> {
    const point = measuredPoint(latitude, longitude);
    const boxes = sphericalCapBoxes(point.latitude, point.longitude, MEASURED_REQUEST_RADIUS_KM / KM_PER_ARC_DEGREE);
    const rows: AirportRow[] = [];
    for (const box of boxes) rows.push(...(await this.airportBox(bboxParam(roundBoxOutward(clampBoundingBox(box), 2)))));
    return rows;
  }

  /** One box from the cache, from the request on its way, or from a new one. A key of its own: `source: "metar"` keeps other rows. */
  private async airportBox(bbox: string): Promise<AirportRow[]> {
    const cacheKey = Cache.generateKey('airport-reports', bbox);
    const cached = CacheConfig.enabled ? (this.cache.get(cacheKey) as AirportRow[] | undefined) : undefined;
    return cached ?? sharedPull(this.inFlight, cacheKey, () => this.pullAirportBox(bbox, cacheKey), () => {
      // The caller's time is over. That says nothing about the source, so the breaker does not hear of it.
      throw budgetTimeoutError();
    });
  }

  private async pullAirportBox(bbox: string, cacheKey: string): Promise<AirportRow[]> {
    // No await between the permit and the request (G20), and every way out settles it.
    const permit = this.airportBreaker?.acquire();
    if (permit === null) {
      logger.debug('Optional source request skipped', { service: 'AirportReports' });
      const skipped = new Error('Airport reports request skipped: the source is resting');
      markLogged(skipped);
      throw skipped;
    }
    const settle = (outcome: SourceOutcome): void => {
      const state = permit && this.airportBreaker?.settle(permit, outcome);
      if (state === 'opened' && outcome.kind === 'failure') {
        logger.warn('Optional source resting after repeated failures', {
          service: 'AirportReports',
          state,
          failure: outcome.failure,
          restMs: this.airportBreaker?.currentRestMs()
        });
      } else if (state === 'recovered') {
        logger.info('Optional source answering again', { service: 'AirportReports', state });
      }
    };

    let data: unknown;
    try {
      data = await this.makeRequest('/metar', { bbox, format: 'json' }, false, 0, this.airportReportsTimeoutMs);
    } catch (error) {
      settle((typeof error === 'object' && error !== null ? sourceOutcomes.get(error) : undefined) ?? { kind: 'neutral' });
      throw error;
    }
    try {
      const rows = parseList(data).map(readAirportRow);
      if (!rows.every(row => row !== null)) throw new Error('Airport reports with a row of no known station or time');
      // As above: not kept with a row that cannot be read.
      if (CacheConfig.enabled && rows.every(row => row.report !== null)) {
        this.cache.set(cacheKey, rows, CacheConfig.ttl.metarObservations);
      }
      settle({ kind: 'success' });
      return rows;
    } catch (error) {
      settle({ kind: 'failure', failure: 'payload' });
      throw error;
    }
  }

  /**
   * Station metadata for one ICAO identifier, or `null` when the API knows no such station (its
   * 204). Contract: retried. A found station is cached for `aviationStationInfo`; a station that
   * is not found is not cached, so a newly listed one is seen at once.
   */
  async getStationInfo(id: string): Promise<AwcStationInfo | null> {
    assertStationId(id);
    const cacheKey = Cache.generateKey('avwx-stationinfo', id);

    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as AwcStationInfo | undefined;
      if (cached !== undefined) {
        return cached;
      }
    }

    const data = await this.makeRequest('/stationinfo', { ids: id, format: 'json' }, true);
    const station = parseRows<AwcStationInfo>(data).find(row => row.icaoId === id) ?? null;

    if (station !== null && CacheConfig.enabled) {
      this.cache.set(cacheKey, station, CacheConfig.ttl.aviationStationInfo);
    }

    return station;
  }

  /**
   * The current TAF for one ICAO identifier, or `null` when the station issues none (the API
   * answers `[]` for some and 204 for others). Contract: retried. Both answers are cached for
   * `aviationTaf`, the `null` in a `{ value }` envelope.
   */
  async getTafByStation(id: string): Promise<TafForecast | null> {
    assertStationId(id);
    const cacheKey = Cache.generateKey('avwx-taf-id', id);

    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as CachedLookup<TafForecast> | undefined;
      if (cached !== undefined) {
        return cached.value;
      }
    }

    const data = await this.makeRequest('/taf', { ids: id, format: 'json' }, true);
    const taf = parseRows<TafForecast>(data).find(row => row.icaoId === id) ?? null;

    if (CacheConfig.enabled) {
      const entry: CachedLookup<TafForecast> = { value: taf };
      this.cache.set(cacheKey, entry, CacheConfig.ttl.aviationTaf);
    }

    return taf;
  }

  /**
   * Every TAF issued for an airport inside a bounding box. The box is clamped (never inverted)
   * before the request and is the cache key too. Contract: retried. `[]` for an empty
   * box (the API's 204).
   */
  async getTafsInBoundingBox(bbox: BoundingBox): Promise<TafForecast[]> {
    const clamped = clampBoundingBox(bbox);
    const cacheKey = Cache.generateKey(
      'avwx-taf-bbox',
      bboxParam(clamped)
    );

    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as TafForecast[] | undefined;
      if (cached !== undefined) {
        return cached;
      }
    }

    const data = await this.makeRequest('/taf', { bbox: bboxParam(clamped), format: 'json' }, true);
    const tafs = parseRows<TafForecast>(data);

    if (CacheConfig.enabled) {
      this.cache.set(cacheKey, tafs, CacheConfig.ttl.aviationTaf);
    }

    return tafs;
  }

  /**
   * The latest METAR of one ICAO identifier, or `null` when it has none (the API's 204). Garnish
   * (the TAF airport's observation): never retried, so an outage adds one attempt, not a ladder
   * (G132). Cached for `metarObservations`, the `null` in a `{ value }` envelope.
   */
  async getMetarByStation(id: string): Promise<MetarObservation | null> {
    assertStationId(id);
    const cacheKey = Cache.generateKey('avwx-metar-id', id);

    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as CachedLookup<MetarObservation> | undefined;
      if (cached !== undefined) {
        return cached.value;
      }
    }

    const data = await this.makeRequest('/metar', { ids: id, format: 'json' }, false);
    const metar = parseRows<MetarObservation>(data).find(row => row.icaoId === id) ?? null;

    if (CacheConfig.enabled) {
      const entry: CachedLookup<MetarObservation> = { value: metar };
      this.cache.set(cacheKey, entry, CacheConfig.ttl.metarObservations);
    }

    return metar;
  }

  /**
   * Pilot reports inside a bounding box, at most `ageHours` old. Garnish: never retried (G132).
   * The box is clamped and is, with the age, the cache key; cached for `alerts`.
   * `[]` for an empty box (the API's 204).
   */
  async getPirepsInBoundingBox(bbox: BoundingBox, ageHours: number): Promise<PilotReport[]> {
    const clamped = clampBoundingBox(bbox);
    const cacheKey = Cache.generateKey(
      'avwx-pirep-bbox',
      bboxParam(clamped),
      ageHours
    );

    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as PilotReport[] | undefined;
      if (cached !== undefined) {
        return cached;
      }
    }

    const data = await this.makeRequest(
      '/pirep',
      { bbox: bboxParam(clamped), age: String(ageHours), format: 'json' },
      false
    );
    const reports = parseRows<PilotReport>(data);

    if (CacheConfig.enabled) {
      this.cache.set(cacheKey, reports, CacheConfig.ttl.alerts);
    }

    return reports;
  }

  /**
   * Every SIGMET the API publishes, US domestic and international (`/sigmet`; GD1). Contract:
   * retried. The complete, unfiltered array is cached for `alerts` (G6): no time filter, no
   * containment filter, no count. `[]` only for an empty JSON array; any other non-array body
   * throws (G4).
   */
  async getSigmets(): Promise<SigmetAdvisory[]> {
    return this.pullFeed<SigmetAdvisory>(
      Cache.generateKey('avwx-sigmet'),
      '/sigmet',
      { format: 'json' },
      () => true
    );
  }

  /**
   * Every G-AIRMET of one forecast hour (`/gairmet?fore=`; GD2). Contract: retried. The complete,
   * unfiltered array is cached for `alerts` (G6), except a pull that holds more than one distinct
   * `validTime`: that is a cycle change in progress, and it is returned uncached (GD2 rule 0). That
   * check is the only read of the rows the service makes; it stores no filtered view.
   */
  async getGAirmets(forecastHour: 0 | 3 | 6): Promise<GAirmetAdvisory[]> {
    if (!GAIRMET_FORECAST_HOURS.has(forecastHour)) {
      throw new Error('Invalid G-AIRMET forecast hour: must be 0, 3 or 6');
    }
    return this.pullFeed<GAirmetAdvisory>(
      Cache.generateKey('avwx-gairmet', forecastHour),
      '/gairmet',
      { format: 'json', fore: String(forecastHour) },
      holdsOneValidTime
    );
  }

  /**
   * One world-feed pull: cache, then same-key in-flight dedupe, then one retried request read
   * through `parseFeed`. The in-flight entry is deleted in `finally`, so a rejected pull is neither
   * cached nor left behind. Dedupe stays on when the cache is disabled (G169); every cache read and
   * write is gated on `CacheConfig.enabled`. `cacheable` sees the complete rows and only decides
   * whether they are stored; it never changes them.
   */
  private async pullFeed<T>(
    cacheKey: string,
    path: string,
    params: Record<string, string>,
    cacheable: (rows: T[]) => boolean
  ): Promise<T[]> {
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as T[] | undefined;
      if (cached !== undefined) {
        return cached;
      }
    }

    return sharedPull(
      this.inFlight,
      cacheKey,
      () =>
        (async () => {
          const data = await this.makeRequest(path, params, true);
          const rows = parseFeed<T>(data);
          if (CacheConfig.enabled && cacheable(rows)) {
            this.cache.set(cacheKey, rows, CacheConfig.ttl.alerts);
          }
          return rows;
        })(),
      () => {
        // The interceptor's timeout answer, built from the same synthetic error. Nothing is logged.
        throw new ServiceUnavailableError(
          'AviationWeather',
          'AviationWeather API request timed out',
          budgetTimeoutError()
        );
      }
    );
  }

  /**
   * Request with retry/backoff, mirroring `NOAAService.makeRequest`.
   * A 502/503/504 or a failed connection is retried up to `maxRetries`
   * times with jittered backoff. A timeout is **not** retried: it has
   * exhausted either its own `API_TIMEOUT_MS` (30 s by default) or the
   * enclosing tool call's remaining budget (`toolBudget.ts`), so a retry
   * would answer after the client gave
   * up (the v1.34.2 rule, `isTransientFailure` in `noaa.ts` and
   * `openmeteo.ts`). The loop reads `causeCode`, never the message. A 204
   * resolves normally (axios treats it as success) and never reaches this
   * catch block; other 4xx/5xx statuses are mapped to a non-retryable
   * `ApiError` and are not retried.
   *
   * `retry: false` rethrows the first failure at once. Garnish callers (the station METAR, the
   * PIREP box) pass it, so an outage costs them one attempt, never the ladder (G132).
   * A backoff the tool budget cannot fit is not taken: the ladder ends with the error it holds.
   * @private
   */
  private async makeRequest(
    path: string,
    params: Record<string, string>,
    retry: boolean,
    retries = 0,
    timeoutMs?: number
  ): Promise<unknown> {
    try {
      const response = await this.client.get(path, timeoutMs === undefined ? { params } : { params, timeout: timeoutMs });
      return response.data;
    } catch (error) {
      if (!retry) {
        throw error;
      }
      const transient =
        error instanceof ServiceUnavailableError &&
        error.causeCode !== 'ECONNABORTED' &&
        error.causeCode !== 'ETIMEDOUT';
      if (retries < this.maxRetries && transient) {
        const baseDelay = Math.pow(2, retries) * 1000;
        const delay = baseDelay * (0.5 + Math.random() * 0.5);
        if (!backoffFitsToolBudget(delay)) throw error;
        await new Promise(resolve => setTimeout(resolve, delay));
        return this.makeRequest(path, params, retry, retries + 1, timeoutMs);
      }
      throw error;
    }
  }

  /**
   * Map API errors to sanitized, typed errors. Non-2xx bodies that look
   * like HTML (the observed Azure gateway failure page) or otherwise
   * aren't JSON are never included in a thrown message. Only 502/503/504
   * and network-level failures are mapped to `ServiceUnavailableError`;
   * everything else maps to a non-retryable `ApiError`. Network failures
   * carry the axios error as the cause, so `causeCode` is set and
   * `makeRequest` can tell a timeout from a failed connection.
   * @private
   */
  private async handleError(error: unknown): Promise<never> {
    const outcome = classifySourceFailure(error, Date.now());
    try {
      return this.throwMapped(error);
    } catch (mapped) {
      sourceOutcomes.set(mapped as object, outcome);
      throw mapped;
    }
  }

  private throwMapped(error: unknown): never {
    if (isAxiosLikeError(error)) {
      // An oversize answer, before the `response` branch (it carries none). A plain, non-retryable
      // ApiError, never a ServiceUnavailableError: `makeRequest` retries every one of those whose
      // `causeCode` is not a timeout, which would download the body four times (G137). Gated on the
      // code *and* the message, so another ERR_BAD_RESPONSE keeps today's path.
      if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
        throw new ApiError(
          'AviationWeather API response too large',
          502,
          'AviationWeather',
          'AviationWeather API response too large',
          [],
          false
        );
      }

      if (error.response) {
        const { status, data, headers } = error.response;

        // A 3xx is never followed (`maxRedirects: 0`). Decided before the body is read, so no body
        // text is forwarded as `detail`, and before TRANSIENT_STATUSES.
        if (status >= 300 && status < 400) {
          throw new ApiError(
            `AviationWeather API returned status ${status}`,
            status,
            'AviationWeather',
            `AviationWeather API returned status ${status}`,
            [],
            false
          );
        }

        const contentType = headers?.['content-type'];
        const detail = sanitizedErrorDetail(status, data, contentType);

        if (TRANSIENT_STATUSES.has(status)) {
          logger.warn('AviationWeather API returned a transient error', {
            service: 'AviationWeather',
            status,
            securityEvent: true
          });
          const unavailable = new ServiceUnavailableError('AviationWeather', detail);
          markLogged(unavailable);
          throw unavailable;
        }

        logger.warn('AviationWeather API returned a non-retryable error', {
          service: 'AviationWeather',
          status,
          securityEvent: true
        });
        const refused = new ApiError(
          `AviationWeather API request failed with status ${status}`,
          status,
          'AviationWeather',
          detail,
          [],
          false
        );
        markLogged(refused);
        throw refused;
      }

      const cause = error instanceof Error ? error : undefined;

      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        throw new ServiceUnavailableError('AviationWeather', 'AviationWeather API request timed out', cause);
      }

      if (error.code === 'ENOTFOUND' || error.code === 'ECONNREFUSED') {
        throw new ServiceUnavailableError('AviationWeather', 'Unable to connect to AviationWeather API', cause);
      }

      if (error.message) {
        throw new ServiceUnavailableError('AviationWeather', error.message, cause);
      }
    }

    throw new ServiceUnavailableError('AviationWeather', 'Unknown error occurred while contacting AviationWeather API');
  }
}
