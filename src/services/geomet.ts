/**
 * Service for interacting with the MSC GeoMet weather-alerts API
 * (Environment and Climate Change Canada) —
 * https://api.weather.gc.ca/collections/weather-alerts
 *
 * A keyless OGC API Features endpoint. Queried with a small bbox (±0.25°)
 * around a point, `f=json`. Live-verified (2026-08-13, see "MSC GeoMet
 * (Canada)" in `docs/plans/international-alerts-plan.md`): a zero-result bbox
 * returns HTTP 200 with `numberMatched: 0` — the happy empty path, not an
 * error — and `status_en: "ended"` items **remain in the collection**, so
 * expiry filtering is always required at read time (both on a fresh fetch
 * and on a cache hit, since a cached feature can cross its own expiry
 * between fetch and a later read).
 *
 * Completeness: a page is the end of the read only when it carries no `next`
 * link **and** the largest known total is absent or not greater than the
 * distinct features read so far (by GeoJSON `id` and `feature_id`; a repeated
 * row never counts); either signal alone marks the read incomplete. The total
 * is the largest, over every page, of a valid `numberMatched` and, for a page
 * whose `numberReturned` is above the rows it holds, the distinct features read
 * up to and including that page plus its missing rows. A `numberReturned` at or
 * below the rows is ignored. After such a short page the read is complete only
 * if the largest `numberMatched` equals the distinct features read. While incomplete, the next page is requested with
 * the same `bbox` and `offset` = raw rows read so far, repeats included —
 * computed here, never taken from the upstream `next` href — up to
 * `GEOMET_MAX_PAGES` pages, stopping early on a page that adds no features. A
 * read that stops short returns its alerts with an `incomplete` marker and is cached as incomplete, never as
 * complete. Every page passes the same shape check, which also refuses a body
 * with an `error` key; a failed or wrong-shaped page fails the call and caches
 * nothing.
 *
 * Like `acis.ts`, this is not one of the project's original data sources —
 * errors surface as plain, sanitized `Error`s (no `ApiError` union changes).
 */

import axios, { AxiosInstance } from 'axios';
import type {
  GeoMetMarineFeature,
  GeoMetAlertFeature,
  GeoMetAlertList,
  GeoMetAlertProperties,
  GeoMetFeatureCollection,
  GeoMetIncompleteRead
} from '../types/geomet.js';
import { logger, redactCoordinatesForLogging } from '../utils/logger.js';
import { getUserAgent } from '../utils/version.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { Cache } from '../utils/cache.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { CacheConfig } from '../config/cache.js';
import { backoffFitsToolBudget } from '../utils/toolBudget.js';
import { markLogged } from '../utils/loggedFailure.js';
import { KM_PER_ARC_DEGREE, sphericalCapBoxes } from '../utils/tafForecast.js';
import { capInstantMs } from '../utils/capTime.js';
import { MARINE_ZONE_MATCH_KM, readPolygons } from '../utils/ecccMarineZones.js';

export interface GeoMetServiceConfig {
  baseURL?: string;
  timeout?: number;
  maxRetries?: number;
}

/** Half-extent (degrees) of the bbox built around a requested point. */
const BBOX_HALF_EXTENT = 0.25;

/** Values of `status_en` (case-insensitive) that mean the alert record itself is over and must be filtered out. */
const ENDED_STATUS_VALUES = new Set(['ended', 'expired']);

/**
 * Response-size cap. Design sweep 2026-11-27: a `weather-alerts` bbox covering all of Canada was
 * 270,899 decoded bytes (the code asks for ±0.25°). ≥ 8×, rounded up to a multiple of 4 MiB.
 */
const GEOMET_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * Most pages one `getAlerts` read requests: the first page plus at most four more. Measured live
 * 2026-12-08: one request with no `limit` for all of Canada returned all 130 active features in one
 * page (no `next` link), so the default page holds at least 130; with `limit=5` the same box answered
 * `numberMatched 130`, five features and a `next` link. The ±0.25° box holds a handful, so this cap
 * binds only on a much smaller default page or a storm-day surge, and the read is then marked incomplete.
 */
export const GEOMET_MAX_PAGES = 5;

/**
 * Marine zones (`marineweather-realtime`), read live 2026-12-17: the largest answer at a point box was
 * three zones (26 KB). One request asks for at most this many; GeoMet sends a `next` link whenever
 * the rows equal `limit`, so it sits far above any real answer and a `next` link is a refusal (G238).
 * Verified live to leave the answer unchanged (same feature ids as no `limit`).
 */
const GEOMET_MARINE_LIMIT = 100;

/** Cache and request point precision: 2 dp, the cache key's. */
const MARINE_POINT_DECIMALS = 2;

/**
 * Half the diagonal of one 2 dp cell, in kilometres (about 0.79). The request is built around the
 * rounded point the cache key uses, so a hit written for one point of a cell serves every other point
 * of it, and a zone that is 10 km from any of them lies inside the box (R2).
 */
const MARINE_CELL_HALF_DIAGONAL_KM =
  Math.SQRT2 * 0.5 * Math.pow(10, -MARINE_POINT_DECIMALS) * KM_PER_ARC_DEGREE;

/** The radius the marine box encloses: the match radius plus the cell's half-diagonal. */
export const GEOMET_MARINE_REQUEST_RADIUS_KM = MARINE_ZONE_MATCH_KM + MARINE_CELL_HALF_DIAGONAL_KM;

/**
 * Minimal structural shape of an axios-style error, checked without `any`.
 * Deliberately carries no `message` fields: `handleError` never forwards
 * upstream body text or the HTTP client's own text.
 */
interface AxiosLikeError {
  response?: { status: number };
  code?: string;
}

function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

/**
 * A GeoMet failure already classified by `handleError`. `transient` is the
 * retry decision — read by `makeRequest`, decided in exactly one place.
 * A plain `Error` subclass on purpose: GeoMet is outside `ApiServiceName`
 * (CLAUDE.md, Error Handling), so `formatErrorForUser` takes its generic
 * branch and renders `Error: <message>` unchanged.
 */
class GeoMetRequestError extends Error {
  constructor(message: string, public readonly transient: boolean) {
    super(message);
    this.name = 'GeoMetRequestError';
  }
}

/** A JSON object — not `null`, not an array, not a string (G4, G111: `''` is the real empty body). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * True only for the verified collection: an object whose `features` is an
 * array of objects that each carry a `properties` object, and that has no
 * `error` key. An HTML page, a gateway's `{ error }` object, `''`, `null` or a
 * bare array is refused, and so is a collection that also reports an error,
 * whatever the key's value (G4).
 */
function isGeoMetCollection(
  data: unknown
): data is Record<string, unknown> & { features: GeoMetAlertFeature[] } {
  return (
    isPlainObject(data) &&
    !('error' in data) &&
    Array.isArray(data.features) &&
    data.features.every(feature => isPlainObject(feature) && isPlainObject(feature.properties))
  );
}

/**
 * True when a collection page says more follows: `links` is an array holding a plain object whose
 * `rel` is the string `'next'`. Any other `links` value is "no next link". The `href` is never read.
 */
export function hasNextLink(body: Record<string, unknown>): boolean {
  const links = body.links;
  return Array.isArray(links) && links.some(link => isPlainObject(link) && link.rel === 'next');
}

/**
 * A page's `numberMatched`, counted only when it is a finite number; any other value reads as
 * absent (G197). The body is never refused for it.
 */
export function countedNumberMatched(body: Record<string, unknown>): number | undefined {
  const value = body.numberMatched;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * How many rows an alert page says it returned but does not hold. Only a whole `numberReturned` of 0
 * or more that is above the rows counts; any other value reads as absent (G197), and one at or below
 * the rows means nothing is missing.
 */
function countMissingRows(body: Record<string, unknown>, rows: number): number {
  const returned = body.numberReturned;
  return typeof returned === 'number' && Number.isInteger(returned) && returned >= 0 && returned > rows
    ? returned - rows
    : 0;
}

const MARINE_SHAPE_ERROR = 'GeoMet API returned an unexpected shape';
const MARINE_INCOMPLETE_ERROR = 'GeoMet marine response incomplete';
const MARINE_BOX_ERROR = 'GeoMet marine request box crosses 180°';

/**
 * True when a feature's warning list can be read: object `warnings`, array `locations`, each location an
 * object with an array `events` whose members are objects. Anything else could hide a warning, so it is a
 * refusal, never "no warning" (R3). A feature with no outline the matcher can use is not read, so it is
 * not held to this.
 */
function hasReadableWarnings(properties: Record<string, unknown>): boolean {
  const warnings = properties.warnings;
  if (!isPlainObject(warnings) || !Array.isArray(warnings.locations)) {
    return false;
  }
  return warnings.locations.every(
    location =>
      isPlainObject(location) &&
      Array.isArray(location.events) &&
      location.events.every(event => isPlainObject(event))
  );
}

/** True for a feature the matcher can place: a Polygon or MultiPolygon geometry. */
function hasMatchableOutline(feature: Record<string, unknown>): boolean {
  const geometry = feature.geometry;
  return isPlainObject(geometry) && (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon');
}

/** One page, past the shape check. */
interface GeoMetPage {
  features: GeoMetAlertFeature[];
  numberMatched: number | undefined;
  /** Rows the page counts in `numberReturned` but does not hold; 0 when none. */
  missing: number;
  next: boolean;
}

/** The cached value: the distinct, unfiltered (ended / expiry) features of the whole read and its marker when it stopped short (G6). */
interface GeoMetCachedRead {
  features: GeoMetAlertFeature[];
  incomplete?: GeoMetIncompleteRead;
}

/** Attach a copy of the marker to a filtered list; a complete read stays a plain array. */
function toAlertList(filtered: GeoMetAlertFeature[], incomplete: GeoMetIncompleteRead | undefined): GeoMetAlertList {
  return incomplete ? Object.assign(filtered, { incomplete: { ...incomplete } }) : filtered;
}

/**
 * A feature's identity across pages: its GeoJSON `id` (a non-empty string or a finite number)
 * together with `properties.feature_id` when that is a string. Two rows are the same feature only
 * when both agree. `feature_id` alone is never an identity: it names the warning *area*, and live
 * (2026-12-08) two different alerts in force on one area share it (`fea1-893`: a blowing snow
 * advisory and a snowfall warning), so keying on it would drop a real alert. Live, `id` already
 * ends in the `feature_id`, so the pair adds no dedupe live; it only keeps two rows that share an
 * `id` but name different areas apart. A feature with no usable `id` has no identity and counts as
 * distinct by position.
 */
function featureIdentity(feature: GeoMetAlertFeature): string | undefined {
  const id: unknown = feature.id;
  const usableId = (typeof id === 'string' && id !== '') || (typeof id === 'number' && Number.isFinite(id));
  if (!usableId) {
    return undefined;
  }
  const featureId: unknown = feature.properties.feature_id;
  return JSON.stringify([typeof id, id, typeof featureId === 'string' ? featureId : null]);
}

/** Build a GeoMet `bbox` string ("minLon,minLat,maxLon,maxLat") around a coordinate. */
function buildBbox(latitude: number, longitude: number, halfExtent: number): string {
  const minLon = longitude - halfExtent;
  const minLat = latitude - halfExtent;
  const maxLon = longitude + halfExtent;
  const maxLat = latitude + halfExtent;
  return [minLon, minLat, maxLon, maxLat].join(',');
}

/**
 * True if a feature's `status_en` means the alert record has ended
 * (case-insensitive; observed value is `"ended"`).
 */
function isEndedStatus(statusEn: unknown): boolean {
  // A non-string arrives in a 200 body the shape check passed (G197): it is "not ended", never a throw.
  if (typeof statusEn !== 'string' || statusEn === '') {
    return false;
  }
  return ENDED_STATUS_VALUES.has(statusEn.trim().toLowerCase());
}

/** True if a time names exactly one moment, and that moment is not after `now`. Any other value has not passed. */
function isPast(time: unknown, now: Date): boolean {
  const ms = capInstantMs(time);
  return ms !== undefined && ms <= now.getTime();
}

/**
 * True when the message and its event have both ended. `expiration_datetime` is the end of the message, which can be
 * hours before the end of the event, and Environment Canada can renew it late. An end that cannot be read (damaged, or
 * without a zone) keeps the alert; where no event end is given, the message end decides alone.
 */
function isExpired({ expiration_datetime: message, event_end_datetime: event }: GeoMetAlertProperties, now: Date): boolean {
  return isPast(message, now) && (event === undefined || event === null || isPast(event, now));
}

/**
 * Filter a raw feature list down to alerts that are still active: drops
 * features whose `status_en` means ended/expired, and features whose message
 * and event are both past (`isExpired`). Pure function, no I/O — applied on
 * every `getAlerts` return (fresh fetch or cache hit) so a cached entry
 * never serves a just-expired alert.
 */
export function filterActiveGeoMetAlerts(
  features: GeoMetAlertFeature[],
  now: Date = new Date()
): GeoMetAlertFeature[] {
  return features.filter(feature => {
    const props = feature.properties;
    if (isEndedStatus(props.status_en)) {
      return false;
    }
    if (isExpired(props, now)) {
      return false;
    }
    return true;
  });
}

/**
 * MSC GeoMet (Environment and Climate Change Canada) weather-alerts API
 * client. No API key required.
 */
export class GeoMetService {
  private client: AxiosInstance;
  private cache: Cache<GeoMetCachedRead>;
  private marineCache: Cache<GeoMetMarineFeature[]>;
  private maxRetries: number;

  constructor(config: GeoMetServiceConfig = {}) {
    const {
      baseURL = 'https://api.weather.gc.ca',
      timeout = CacheConfig.apiTimeoutMs,
      maxRetries = 3
    } = config;

    this.maxRetries = maxRetries;
    this.cache = new Cache(CacheConfig.maxSize);
    this.marineCache = new Cache(CacheConfig.maxSize);

    this.client = axios.create({
      baseURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: GEOMET_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    this.client.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );
  }

  /**
   * Fetch currently active weather alerts near a point from MSC GeoMet.
   * Queries a small bbox (±0.25°) around the coordinates and returns only
   * unexpired, non-ended features — expiry filtering is applied both to a
   * fresh fetch and to a cache hit, since raw (unfiltered) results are what
   * gets cached.
   *
   * The read pages until it is complete (no `next` link, and no known total above the distinct
   * features read: a valid `numberMatched`, or the distinct features read plus the rows a page
   * counted in `numberReturned` and did not hold), up to `GEOMET_MAX_PAGES`, with `offset` computed
   * from the raw rows read — never the upstream `next` href. A row whose `id` and `feature_id` were already read
   * together is dropped (first wins), so it renders once and never stands in for an unread feature.
   * A read that stops short (page cap, or a page that adds no features) returns its alerts with
   * `incomplete` attached and is cached as incomplete; a cache hit re-attaches it. A complete read
   * returns a plain array.
   *
   * The deduped set is what is cached: the dedupe depends on the read alone, not on the clock, so
   * unlike the ended / expiry filter (G6) it gives the same answer at every later read, and the
   * cached marker's `read` matches the cached list.
   */
  async getAlerts(latitude: number, longitude: number): Promise<GeoMetAlertList> {
    const redacted = redactCoordinatesForLogging(latitude, longitude);

    const cacheKey = Cache.generateKey(
      'geomet-alerts',
      latitude.toFixed(2),
      longitude.toFixed(2)
    );

    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey);
      if (cached) {
        logger.info('GeoMet alerts cache hit', redacted);
        return toAlertList(filterActiveGeoMetAlerts(cached.features), cached.incomplete);
      }
    }

    const bbox = buildBbox(latitude, longitude, BBOX_HALF_EXTENT);
    // Loop state is local to this call: no shared guard flag (G20).
    // Distinct features, first occurrence wins; `rawRows` counts every row and drives the offset.
    const features: GeoMetAlertFeature[] = [];
    const seen = new Set<string>();
    let rawRows = 0;
    let largestMatched: number | undefined;
    let lastMatched: number | undefined;
    // The largest `numberMatched` alone, and whether any page held fewer rows than it counted.
    let largestCount: number | undefined;
    let anyShortPage = false;
    let pages = 0;
    let complete = false;
    for (;;) {
      // The first page sends no offset, so its URL is unchanged; a later page's offset is the raw count read.
      const page = await this.readPage(bbox, redacted, pages === 0 ? undefined : rawRows);
      pages += 1;
      rawRows += page.features.length;
      for (const feature of page.features) {
        const identity = featureIdentity(feature);
        if (identity !== undefined) {
          if (seen.has(identity)) {
            // A repeated row (overlapping pages) never counts toward `numberMatched` (G238).
            continue;
          }
          seen.add(identity);
        }
        features.push(feature);
      }
      lastMatched = page.numberMatched;
      if (page.numberMatched !== undefined) {
        largestCount = Math.max(largestCount ?? page.numberMatched, page.numberMatched);
        largestMatched = Math.max(largestMatched ?? page.numberMatched, page.numberMatched);
      }
      if (page.missing > 0) {
        // A short page: its missing rows come on top of the distinct features read, this page's
        // included, so this stays after the dedupe above. It only ever raises the total.
        largestMatched = Math.max(largestMatched ?? 0, features.length + page.missing);
        anyShortPage = true;
      }
      complete = !page.next && (largestMatched === undefined || largestMatched <= features.length);
      // Stop on complete, at the page cap, or on a page that added nothing (no progress: the next
      // offset would repeat this request).
      if (complete || pages >= GEOMET_MAX_PAGES || page.features.length === 0) {
        break;
      }
    }

    const read = features.length;
    if (anyShortPage && largestCount !== read) {
      // Rows read after a short page can be other rows than its missing ones, so reaching its total proves
      // nothing. Only a `numberMatched` equal to the distinct features read proves the read whole.
      complete = false;
    }
    const incomplete: GeoMetIncompleteRead | undefined = complete
      ? undefined
      : largestMatched !== undefined && largestMatched > read
        ? { matched: largestMatched, read }
        : { read };

    logger.info('Fetched GeoMet alerts', {
      ...redacted,
      numberMatched: lastMatched ?? read,
      ...(pages > 1 ? { pages } : {})
    });
    if (incomplete) {
      // A read cut short is disclosed on the answer; the service logs it (G8).
      logger.warn('GeoMet alerts read incomplete', {
        ...redacted,
        read,
        ...(incomplete.matched !== undefined ? { matched: incomplete.matched } : {}),
        pages,
        securityEvent: true
      });
    }

    if (CacheConfig.enabled) {
      this.cache.set(cacheKey, incomplete ? { features, incomplete } : { features }, CacheConfig.ttl.alerts);
    }

    return toAlertList(filterActiveGeoMetAlerts(features), incomplete);
  }

  /**
   * Fetch the marine zones (`marineweather-realtime`) whose outline lies within 10 km of a point, as
   * the raw, unfiltered feature list: the box encloses the 10 km circle around the 2 dp point the cache
   * key uses plus that cell's half-diagonal, so the answer is the same for every point of the cell (R2).
   * Matching and warning filtering are the caller's, at every return (G6).
   *
   * Contract path: a body that is not the verified collection, a page with a `next` link, a
   * `numberMatched` above the rows, or a repeated zone id is refused with a fixed text, logged once and
   * marked logged (R10), never cached and never retried; `{ features: [] }` is an honest empty. One
   * request, no paging (G238, I1); transport failures use the alert read's retry ladder.
   */
  async getMarineZones(latitude: number, longitude: number): Promise<GeoMetMarineFeature[]> {
    const redacted = redactCoordinatesForLogging(latitude, longitude);
    const cacheKey = Cache.generateKey(
      'geomet-marine',
      latitude.toFixed(MARINE_POINT_DECIMALS),
      longitude.toFixed(MARINE_POINT_DECIMALS)
    );

    if (CacheConfig.enabled) {
      const cached = this.marineCache.get(cacheKey);
      if (cached) {
        logger.info('GeoMet marine zones cache hit', redacted);
        return cached;
      }
    }

    const centre = {
      lat: Number(latitude.toFixed(MARINE_POINT_DECIMALS)),
      lon: Number(longitude.toFixed(MARINE_POINT_DECIMALS))
    };
    const boxes = sphericalCapBoxes(centre.lat, centre.lon, GEOMET_MARINE_REQUEST_RADIUS_KM / KM_PER_ARC_DEGREE);
    const box = boxes[0];
    if (boxes.length !== 1 || !box) {
      throw this.refuse(MARINE_BOX_ERROR, redacted);
    }
    const bbox = [box.minLon, box.minLat, box.maxLon, box.maxLat].join(',');

    const data: unknown = await this.requestWithRetry('/collections/marineweather-realtime/items', {
      bbox,
      f: 'json',
      limit: GEOMET_MARINE_LIMIT
    });

    if (!isPlainObject(data) || !Array.isArray(data.features) || 'error' in data) {
      throw this.refuse(MARINE_SHAPE_ERROR, redacted);
    }
    const features: unknown[] = data.features;
    const returned = data.numberReturned;
    if (typeof returned === 'number' && Number.isInteger(returned) && returned >= 0 && returned !== features.length) {
      throw this.refuse(MARINE_INCOMPLETE_ERROR, redacted);
    }
    const ids = new Set<string>();
    for (const feature of features) {
      if (!isPlainObject(feature) || !isPlainObject(feature.properties)) {
        throw this.refuse(MARINE_SHAPE_ERROR, redacted);
      }
      if (hasMatchableOutline(feature)) {
        // An outline the matcher cannot read would drop the zone silently and cache an all-clear (G4).
        if (readPolygons(feature.geometry).length === 0 || !hasReadableWarnings(feature.properties)) {
          throw this.refuse(MARINE_SHAPE_ERROR, redacted);
        }
      }
      const id = feature.id;
      if ((typeof id === 'string' && id !== '') || (typeof id === 'number' && Number.isFinite(id))) {
        const key = `${typeof id}:${id}`;
        if (ids.has(key)) {
          throw this.refuse(MARINE_INCOMPLETE_ERROR, redacted);
        }
        ids.add(key);
      }
    }
    const matched = countedNumberMatched(data);
    if (hasNextLink(data) || (matched !== undefined && matched > features.length)) {
      throw this.refuse(MARINE_INCOMPLETE_ERROR, redacted);
    }

    const zones = features as GeoMetMarineFeature[];
    logger.info('Fetched GeoMet marine zones', { ...redacted, count: zones.length });
    if (CacheConfig.enabled) {
      this.marineCache.set(cacheKey, zones, CacheConfig.ttl.alerts);
    }
    return zones;
  }

  /** Log a refused marine read once, mark it logged and return the error to throw (R10). */
  private refuse(message: string, redacted: { lat: number; lon: number }): GeoMetRequestError {
    logger.warn(message, { ...redacted, securityEvent: true });
    const error = new GeoMetRequestError(message, false);
    markLogged(error);
    return error;
  }

  /**
   * Request one page and check its shape. Every page goes through here, so a page that is not the
   * verified collection is an error, never an empty list (G4). Thrown outside `makeRequest`, so it
   * is never retried, and before `cache.set`, so never cached.
   * @private
   */
  private async readPage(
    bbox: string,
    redacted: { lat: number; lon: number },
    offset?: number
  ): Promise<GeoMetPage> {
    const data: unknown = await this.makeRequest(bbox, 0, offset);
    if (!isGeoMetCollection(data)) {
      logger.warn('GeoMet API returned an unexpected shape', { ...redacted, securityEvent: true });
      throw new GeoMetRequestError('GeoMet API returned an unexpected shape', false);
    }
    return {
      features: data.features,
      numberMatched: countedNumberMatched(data),
      missing: countMissingRows(data, data.features.length),
      next: hasNextLink(data)
    };
  }

  /**
   * The alert request: `bbox`, `f=json` and, after the first page, `offset`. Its path and params are
   * the alert read's alone.
   * @private
   */
  private async makeRequest(bbox: string, retries = 0, offset?: number): Promise<GeoMetFeatureCollection> {
    const params: Record<string, string | number> = offset === undefined ? { bbox, f: 'json' } : { bbox, f: 'json', offset };
    return this.requestWithRetry<GeoMetFeatureCollection>('/collections/weather-alerts/items', params, retries);
  }

  /**
   * Request with retry/backoff: a 429, a 5xx or a failed connection is
   * retried up to `maxRetries` times with exponential backoff and jitter; a
   * timeout and any other status are not. The decision is
   * `GeoMetRequestError.transient`, set once in `handleError` — the thrown
   * message is never read. A backoff the tool budget cannot fit is not taken: the ladder ends with the error it holds.
   * A retry keeps the path and params of the request it retries.
   * @private
   */
  private async requestWithRetry<T>(
    path: string,
    params: Record<string, string | number>,
    retries = 0
  ): Promise<T> {
    try {
      const response = await this.client.get<T>(path, { params });
      return response.data;
    } catch (error) {
      if (retries < this.maxRetries && error instanceof GeoMetRequestError && error.transient) {
        const baseDelay = Math.pow(2, retries) * 1000;
        const delay = baseDelay * (0.5 + Math.random() * 0.5);
        if (!backoffFitsToolBudget(delay)) throw error;
        await new Promise(resolve => setTimeout(resolve, delay));
        return this.requestWithRetry<T>(path, params, retries + 1);
      }
      throw error;
    }
  }

  /**
   * Handle API errors. GeoMet has no service literal in `ApiError` (it is
   * not one of the project's original data sources), so errors are
   * surfaced as plain, sanitized `Error`s with fixed, pre-written messages —
   * upstream body text and axios text are never forwarded. Follows
   * `AcisService`'s precedent (`src/services/acis.ts`).
   * @private
   */
  private async handleError(error: unknown): Promise<never> {
    if (isAxiosLikeError(error)) {
      // An oversize answer, before the `response` branch: the rejection carries none. Gated on the code
      // *and* the message, so another ERR_BAD_RESPONSE keeps the generic fixed text below. Contract path:
      // it throws, never an empty alert list.
      const axiosMessage = (error as { message?: unknown }).message;
      if (
        error.code === 'ERR_BAD_RESPONSE' &&
        typeof axiosMessage === 'string' &&
        /maxContentLength/.test(axiosMessage)
      ) {
        throw new GeoMetRequestError('GeoMet response too large', false);
      }

      if (error.response) {
        const status = error.response.status;

        if (status === 429) {
          throw new GeoMetRequestError(`GeoMet API returned status ${status} (rate limit)`, true);
        }
        if (status >= 500) {
          throw new GeoMetRequestError(`GeoMet API returned status ${status} (server error)`, true);
        }
        throw new GeoMetRequestError(`GeoMet API returned status ${status}`, false);
      }

      // Not retried: a timeout has exhausted either its own deadline
      // (API_TIMEOUT_MS, 30 s by default) or the enclosing tool call's
      // remaining budget (`toolBudget.ts`); either way a retry would answer
      // after the client has given up — the v1.34.2 rule for NOAA and
      // Open-Meteo (`isTransientFailure`).
      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        throw new GeoMetRequestError('GeoMet request timed out', false);
      }

      // The retry flag (`true`) is GeoMet's own decision, not the util's.
      if (isConnectionFailureCode(error.code)) {
        throw new GeoMetRequestError('Unable to connect to GeoMet API', true);
      }

      if ((error as { message?: unknown }).message) {
        throw new GeoMetRequestError('GeoMet request failed', false);
      }
    }

    // `isAxiosLikeError` accepts any object, so this rethrow is reached only
    // by an `Error` whose message is empty — there is no text to forward.
    if (error instanceof Error) {
      throw error;
    }

    throw new GeoMetRequestError('Unknown error occurred while contacting GeoMet API', false);
  }
}
