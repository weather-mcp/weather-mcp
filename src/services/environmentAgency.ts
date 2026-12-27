/**
 * Service for the keyless UK Environment Agency flood-monitoring API
 * (https://environment.data.gov.uk/flood-monitoring/), which publishes
 * observed 15-minute river levels from a dense real gauge network in England
 * and across the English border, under the Open Government Licence v3.
 *
 * **Routing position.** `get_river_conditions` routes US points to NOAA NWPS
 * and everything else to Open-Meteo Flood (GloFAS). This service is the third
 * arm: `auto` selects it inside the Great Britain routing box once the country
 * code resolves to `gb`, and `source: "ea"` forces it anywhere. There is no
 * cross-fallback — an observed level in metres and a modeled discharge in m³/s
 * are different claims about different quantities.
 *
 * **Contract, not garnish.** This is river-safety output. A failed EA fetch
 * **propagates** with a fixed sanitized message; it must never degrade to an
 * empty gauge list, because an empty gauge list reads as "no flooding here".
 * An HTTP 200 whose body has no usable `items` (a maintenance page, an empty
 * body) is a failed fetch too: it is refused and never cached. An empty `items`
 * array is a real empty answer.
 * The *typical range* alone is garnish **within** that contract: a station
 * whose detail fetch fails or is refused renders its level with no range, with no retry, and
 * the handler states on that gauge that the range could not be retrieved. A
 * station that publishes no range stays silent. The request runs on
 * its own cap (`EA_STATION_DETAIL_TIMEOUT_MS`), so a hung detail fetch cannot
 * hold the answer for the whole tool budget.
 *
 * **G7 — the threshold projection, and why it is the sharpest rule here.**
 * `/id/stations/{ref}?_view=full` returns the 24-hour-stable `stageScale`
 * **and** each measure's 15-minute-volatile `latestReading` in the same
 * response body. Caching that response whole at 24 h would serve a day-old
 * river level as current on a safety-critical surface. So `getStationDetail`
 * caches a **projected object carrying the threshold numbers, the highest level
 * on record with its date, and the class `Coastal` only** — never the raw response
 * and never a spread of it. Nothing this method returns can carry a current reading,
 * by construction rather than by discipline. The record is allowed because it is a
 * past extreme with its own date; a level that passes it within the 24 hours is
 * compared at render (`highestOnRecordLine`). `highestRecent` is stored only when it is above the
 * record and of a later date, as a past extreme with its own date too.
 *
 * The station *list* endpoint is safe to cache at 24 h for the same reason
 * inverted: its `measures` carry `@id`, `qualifier`, `unitName` and `period`
 * but **no** `latestReading` at all (verified live 2026-09-02). Levels come
 * from the separately-cached 15-minute bulk pull, joined on the measure URL.
 *
 * **One national bulk pull, never one request per station.** Measured
 * 2026-09-02: `/data/readings?latest&parameter=level` returns every latest
 * level reading in the network — 4,106 items, 1,305,560 bytes — in a single
 * request costing about the same as the station-list request it accompanies,
 * and one cached copy serves every British query. The geographic filters do
 * not exist: `/id/measures?lat&long&dist` and `/data/readings?latest&lat&long&dist`
 * both answer HTTP 400, "Did not recognize request parameters [dist, lat, long]
 * as valid for this endpoint".
 *
 * **G6 — cache unfiltered, filter at read.** Both the station list and the
 * bulk readings map are cached complete; the `riverName` filter and the
 * per-query selection run at read time in `src/utils/eaGauges.ts`.
 *
 * **Flood warnings at a point.** `getFloodWarnings` reads `/id/floods?lat&long&dist`, which
 * answers with the warnings and alerts whose flood-area polygon lies within `dist` km of the
 * point (EA's own polygon filter; this service never tests containment). Contract, not garnish:
 * every failure propagates with a fixed message. The entry sits on the `alerts` TTL (5 minutes),
 * the request carries no `min-severity` so the cached list is unfiltered (G6), and what is cached
 * is the parsed projection from `parseEaFloods`, never the body (no polygon URLs, no `meta`).
 *
 * **Errors.** Plain fixed-message `Error`s, never `ApiError`: `ApiServiceName`
 * is a closed union and this is a peripheral service. No message or log
 * argument ever carries a URL, a raw axios error or any part of a body: a failed
 * request logs `{ status, code }`, a refused body logs its operation, and dropped
 * entries log their count. The API is keyless, so there is no secret to leak — the house pattern
 * is uniform and cheap to keep.
 */

import axios, { AxiosInstance } from 'axios';
import type {
  EABulkReadingItem,
  EAStageScale,
  EAStation
} from '../types/environmentAgency.js';
import { Cache } from '../utils/cache.js';
import { capInstantMs } from '../utils/capTime.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { getUserAgent } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { markLogged } from '../utils/loggedFailure.js';
import { isAxiosLikeError, mapRequestFailure } from '../utils/fixedTextErrorMapper.js';
import { parseEaFloods, EA_FLOOD_MATCH_DIST_KM, type EaFloodList } from '../utils/eaFloodWarnings.js';
import {
  filterStationsWithRiverName,
  hasImpossiblePosition,
  hasUnreadableRiverName,
  readHighestOnRecord,
  selectStationsWithinRadius
} from '../utils/eaGauges.js';

/** Base URL for every flood-monitoring endpoint this service reads. */
const EA_BASE_URL = 'https://environment.data.gov.uk/flood-monitoring';

/**
 * Cap on the station-detail request (`/id/stations/{ref}?_view=full`), the
 * typical-range garnish, in ms.
 *
 * Basis: measured 2026-12-05 (evidence
 * `.devdocs/reports/row-222-ea-detail-probe-2026-12-05/`): cold 8.2-14.9 s
 * single, 9.4-14.9 s at the 5-wide fan-out, warm 0.41-0.45 s. A cold York
 * call on 2026-12-05 then saw 2 of 5 fan-out requests run past 20 s, so the cap
 * is 30 s, the default `API_TIMEOUT_MS` (Dan, rev 2): at default settings the
 * request waits exactly as long as before, and the cap binds only when
 * `API_TIMEOUT_MS` is raised (up to 120 s). The gain at default is the stated
 * not-retrieved line, not a shorter wait. Rejected: 20 s (the first build, a
 * 1.34x margin that the live read broke) and 5 s (the ACIS cap; every cold call
 * would fail it).
 *
 * Latency: for forced EA (`source: "ea"`) with coordinates, the bulk readings
 * request takes at most `API_TIMEOUT_MS` and this request at most this cap after
 * it. Routing on `auto` or `city_name` adds its own lookups to that. The tool
 * budget still bounds the whole wait; no race timer or reserve is added.
 *
 * G200: at default settings this moves no deadline; with a raised
 * `API_TIMEOUT_MS` it moves this one earlier, to 30 s. The only
 * caller's catch is the handler's garnish catch, which never propagates, so a
 * cut request degrades to a missing range, never to an error. The effective
 * value is `Math.min(configured timeout, cap)`: the cap only ever shortens.
 */
export const EA_STATION_DETAIL_TIMEOUT_MS = 30_000;

/**
 * Transport-level body bound, shared by every request of this service. At least 8 times the largest
 * answer measured on 2026-12-23: 3,505,490 bytes, the station list at the 500 km maximum radius. (The
 * bulk readings were 1,323,443 bytes.) A larger body is refused, never cut.
 */
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

/**
 * Defence-in-depth caps on the parsed arrays. A cap that trims a set must never quietly change what
 * the user is told (G8).
 *
 * `MAX_STATIONS`: the whole list is needed, because the Agency does not sort it by distance. Measured
 * 2026-12-23: 972 stations at 100 km, 3,062 at 200 km, 3,622 at 500 km, and 4,253 level stations in
 * all. A list over the cap keeps **no** station: a part of it can name neither the nearest gauges nor
 * their count.
 *
 * `MAX_READINGS`: 4,161 live. Over the cap the first ones are kept, so a listed gauge can miss its
 * level, and the report says so.
 */
const MAX_STATIONS = 10_000;
const MAX_READINGS = 25000;

/** One latest reading, reduced to the two fields the render path uses. */
export interface EALatestReading {
  /** ISO 8601 observation time, as published. Empty when none was sent beside a value that is not a number. */
  dateTime: string;
  /** Level in the measure's own `unitName`. `NaN` means that a value was sent and is not a number. */
  value: number;
}

/**
 * The **only** thing `getStationDetail` returns, and therefore the only thing
 * that reaches the 24-hour `eaStationDetail` cache entry. It is a projection,
 * not a subset view of the response: there is no reading field on this type to
 * populate, so a future edit cannot accidentally cache one (G7). `highestOnRecord` is
 * a past extreme with its own date, not a reading.
 */
export interface EAStationThresholds {
  /**
   * The Agency classes the station as `Coastal`: its level is coastal or substantially influenced by tides.
   * The key is absent for every other station, never `false`.
   */
  coastal?: true;
  /** Datum the stage is measured against, metres. */
  datum?: number;
  /** Top of the gauge's published typical range, metres. */
  typicalRangeHigh?: number;
  /** Bottom of the gauge's published typical range, metres. */
  typicalRangeLow?: number;
  /** Top of the gauge's published scale, metres. */
  scaleMax?: number;
  /**
   * The highest level on record at the station's `Stage` measure: a past extreme with its own date, never a current
   * reading. Absent when the Agency's own numbers contradict it (`readHighestOnRecord`).
   */
  highestOnRecord?: { value: number; date: string; openedYear?: number; laterHigher?: { value: number; date: string } };
}

/** Every station the Agency sent, or none when it sent more than this server reads. */
export interface EAStationsResult {
  /** Empty when `truncated`. */
  stations: EAStation[];
  /**
   * True when the list was over `MAX_STATIONS`. The caller must say that it can name no gauge; it
   * must never read the empty list as "no station here".
   */
  truncated: boolean;
  /**
   * How many entries of the list could not be read and were dropped, one of which may be a river
   * gauge. Absent when there were none, and for a list over the limit, which names no gauge.
   */
  unreadable?: number;
}

/** Latest-readings map (keyed by measure URL) plus whether the cap trimmed it. */
export interface EALatestReadingsResult {
  readings: Map<string, EALatestReading>;
  /** True when `MAX_READINGS` trimmed the parsed list: a listed gauge may miss its level, and the caller must say so. */
  truncated: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether the first of two times keeps an unusable reading in the answer for longer. The newer one
 * does, because a reading is dropped once it is 6 hours old, also from a cached list. A time that
 * names no moment never gets old, so it comes before every other.
 */
function outlasts(dateTime: string, other: string): boolean {
  return (capInstantMs(dateTime) ?? Infinity) > (capInstantMs(other) ?? Infinity);
}

/** What `readItems` accepts beyond an array that holds at least one object, or none at all. */
interface ReadItemsOptions<T> {
  /** Accept one bare object as `items`, as a single-resource fetch sends it. */
  acceptSingleObject?: boolean;
  /** An entry for which this is `true` counts as unreadable, as one that is not an object does. */
  isUnreadable?: (entry: T) => boolean;
  /**
   * Asked only when unreadable entries were dropped: whether the readable ones
   * can still carry the answer. `false` refuses the body.
   */
  usableAfterDrop?: (entries: T[]) => boolean;
  /** Told how many entries were dropped, when some were and the body is not refused. */
  onDropped?: (count: number) => void;
}

export interface EnvironmentAgencyServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class EnvironmentAgencyService {
  private client: AxiosInstance;
  private cache: Cache<unknown>;
  private baseUrl: string;
  /** Timeout for the station-detail request: the configured one, capped. */
  private readonly detailTimeoutMs: number;
  /**
   * Concurrent same-key pulls collapse onto one promise, deleted in `finally`
   * so a rejected pull is neither cached nor left behind for the next caller.
   */
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: EnvironmentAgencyServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, baseUrl = EA_BASE_URL } = config;

    this.baseUrl = baseUrl;
    this.detailTimeoutMs = Math.min(timeout, EA_STATION_DETAIL_TIMEOUT_MS);
    this.cache = new Cache(CacheConfig.maxSize);

    this.client = axios.create({
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: MAX_RESPONSE_BYTES,
      maxBodyLength: MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });
  }

  /**
   * Map a request failure to a fixed message. Never includes a URL, a response
   * body, or a raw axios error.
   */
  private toEAError(error: unknown): Error {
    return mapRequestFailure(error, {
      tooLarge: 'Environment Agency flood-monitoring response too large',
      status: (s) => {
        if (s === 429) {
          return 'Environment Agency flood-monitoring rate limit exceeded';
        }
        if (s >= 500) {
          return `Environment Agency flood-monitoring server error (status ${s})`;
        }
        return `Environment Agency flood-monitoring returned status ${s}`;
      },
      timedOut: 'Environment Agency flood-monitoring request timed out',
      connect: 'Unable to connect to the Environment Agency flood-monitoring API',
      unexpected: 'Unknown error occurred while contacting the Environment Agency flood-monitoring API',
    });
  }

  /** Log a failure with status/code only — never a URL, a body, or a message. */
  private logFailure(operation: string, error: unknown): void {
    const status = isAxiosLikeError(error) ? error.response?.status : undefined;
    const code = isAxiosLikeError(error) ? error.code : undefined;
    // The second argument is deliberately `undefined`. `logger.error` renders the
    // `Error` it is given, and an axios error carries the request URL and the
    // response body — exactly what this service must never log.
    logger.error('Environment Agency request failed', undefined, {
      service: 'EnvironmentAgency',
      operation,
      status,
      code
    });
  }

  /** Log and map a request failure. Shared by each fetcher's catch and the spent-budget answer. */
  private failRequest(operation: string, error: unknown): never {
    this.logFailure(operation, error);
    throw this.toEAError(error);
  }

  /**
   * The readable entries of a 200 body, or a refusal with a fixed message.
   *
   * A body with no `items` is not an empty list: a maintenance page read as one
   * would say that no gauges exist. An entry that is not an object, or that
   * `isUnreadable` names, is dropped and counted; a list whose entries are all unreadable is refused.
   *
   * Call it inside the pull, so a refusal is never cached, and outside the
   * request's `try`, whose catch would replace the message.
   */
  private readItems<T extends object>(
    operation: string,
    body: unknown,
    options: ReadItemsOptions<T> = {}
  ): T[] {
    const items = isPlainObject(body) ? body.items : undefined;

    let entries: unknown[];
    if (Array.isArray(items)) {
      entries = items;
    } else if (options.acceptSingleObject && isPlainObject(items)) {
      entries = [items];
    } else {
      this.refuseBody(operation);
    }

    const usable = (entries.filter(isPlainObject) as T[]).filter((entry) => !options.isUnreadable?.(entry));
    const unreadable = entries.length - usable.length;
    if (unreadable > 0) {
      if (usable.length === 0 || options.usableAfterDrop?.(usable) === false) {
        this.refuseBody(operation);
      }
      options.onDropped?.(unreadable);
      logger.warn('Environment Agency response contained unreadable entries', {
        service: 'EnvironmentAgency',
        operation,
        unreadable
      });
    }
    return usable;
  }

  /** Log and throw the refusal of an unusable 200 body. Carries no part of the body. */
  private refuseBody(operation: string): never {
    logger.warn('Environment Agency response not usable', {
      service: 'EnvironmentAgency',
      operation,
      securityEvent: true
    });
    throw new Error('Environment Agency flood-monitoring response is not usable');
  }

  /**
   * Cache-then-in-flight-then-fetch. The single-flight map is keyed by the same
   * cache key, so N concurrent callers make one request; the entry is removed in
   * `finally`, so a rejection is retried rather than remembered.
   */
  private async pull<T>(
    cacheKey: string,
    ttlMs: number,
    fetcher: () => Promise<T>,
    operation: string
  ): Promise<T> {
    // CACHE_ENABLED=false bypasses the cache on read and write; the in-flight
    // map still collapses concurrent same-key callers onto one request.
    const cached = CacheConfig.enabled ? this.cache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached as T;
    }

    return sharedPull(
      this.inFlight,
      cacheKey,
      () =>
        (async (): Promise<T> => {
          const value = await fetcher();
          if (CacheConfig.enabled) {
            this.cache.set(cacheKey, value, ttlMs);
          }
          return value;
        })(),
      () => this.failRequest(operation, budgetTimeoutError())
    );
  }

  /**
   * Every level-monitoring station within `distKm` of a point, **unfiltered**.
   * The Agency answers for a square, so stations from its corners are in the list.
   * The radius filter and the `riverName` filter that establishes the tool's
   * coverage claim run at read time, not here (G6).
   *
   * Cached at the 24-hour `stations` TTL, which is safe because this endpoint's
   * `measures` carry no `latestReading` — levels come from the 15-minute bulk
   * pull instead.
   */
  async getStationsNear(
    latitude: number,
    longitude: number,
    distKm: number
  ): Promise<EAStationsResult> {
    const cacheKey = Cache.generateKey('ea', 'stations', latitude, longitude, distKm);

    return this.pull(cacheKey, CacheConfig.ttl.stations, async () => {
      let response;
      try {
        response = await this.client.get<unknown>(`${this.baseUrl}/id/stations`, {
          params: {
            lat: latitude,
            long: longitude,
            dist: distKm,
            parameter: 'level'
          }
        });
      } catch (error) {
        this.failRequest('getStationsNear', error);
      }

      let unreadable = 0;
      const parsed = this.readItems<EAStation>('getStationsNear', response.data, {
        onDropped: (count) => {
          unreadable = count;
        },
        // The first may be a river gauge that would pass for a station with no river; the
        // second is near the point by the Agency's own search, so it is not "outside the radius".
        isUnreadable: (station) =>
          hasUnreadableRiverName(station) || hasImpossiblePosition(station, latitude, longitude, distKm),
        // A list with no river gauge inside the radius reads as "none here". A list with
        // unreadable entries cannot support that: one of them may be such a gauge (G4). So
        // this asks what the reader of the list will ask. A gauge with no position counts,
        // as it does there. A list over the limit names no gauge at all, so its check stays
        // on the river name. This only checks; the list is still returned unfiltered (G6).
        usableAfterDrop: (stations) => {
          const eligible =
            stations.length > MAX_STATIONS
              ? stations
              : selectStationsWithinRadius(stations, latitude, longitude, distKm).stations.map(({ station }) => station);
          return filterStationsWithRiverName(eligible).length > 0;
        }
      });
      const truncated = parsed.length > MAX_STATIONS;
      if (truncated) {
        logger.warn('Environment Agency station list exceeds max entries', {
          service: 'EnvironmentAgency',
          length: parsed.length,
          maxEntries: MAX_STATIONS,
          securityEvent: true
        });
      }

      if (truncated) return { stations: [], truncated };
      return { stations: parsed, truncated, ...(unreadable > 0 ? { unreadable } : {}) };
    }, 'getStationsNear');
  }

  /**
   * The national bulk latest-level pull, cached whole and keyed by measure URL.
   *
   * One request serves every British query for the life of the 15-minute entry.
   * The map's key is the measure `@id`, which is exactly the value a station's
   * `measures[].@id` carries — verified live 2026-09-02, so the join is an
   * equality on a published identifier rather than a parsed convention.
   */
  async getLatestLevelReadings(): Promise<EALatestReadingsResult> {
    const cacheKey = Cache.generateKey('ea', 'readings-latest');

    return this.pull(cacheKey, CacheConfig.ttl.eaLatestReadings, async () => {
      let response;
      try {
        response = await this.client.get<unknown>(`${this.baseUrl}/data/readings`, {
          params: {
            latest: '',
            parameter: 'level'
          }
        });
      } catch (error) {
        this.failRequest('getLatestLevelReadings', error);
      }

      const parsed = this.readItems<EABulkReadingItem>('getLatestLevelReadings', response.data);
      const truncated = parsed.length > MAX_READINGS;
      if (truncated) {
        logger.warn('Environment Agency bulk readings exceed max entries', {
          service: 'EnvironmentAgency',
          length: parsed.length,
          maxEntries: MAX_READINGS,
          securityEvent: true
        });
      }

      const bounded = truncated ? parsed.slice(0, MAX_READINGS) : parsed;
      const readings = new Map<string, EALatestReading>();
      for (const item of bounded) {
        // Guard on `!= null`, not `!== undefined`: JSON null survives the
        // stricter check and then coerces to 0 in arithmetic, which here would
        // be a fabricated river level of zero.
        if (typeof item.measure !== 'string' || item.value == null) {
          continue;
        }
        if (typeof item.value === 'number') {
          if (typeof item.dateTime === 'string' && Number.isFinite(item.value)) {
            readings.set(item.measure, { dateTime: item.dateTime, value: item.value });
          }
        } else if (typeof item.value === 'string' || Array.isArray(item.value)) {
          // Sent, but not a number (two boreholes send a list, 2026-12-25). Kept as NaN, so the gauge is
          // not called "not currently reported". Never converted, and never in the place of a number.
          // A time that is not a text is kept as an empty one: it names no moment, and none is made up.
          const sent = { dateTime: typeof item.dateTime === 'string' ? item.dateTime : '', value: NaN };
          const kept = readings.get(item.measure);
          if (kept === undefined || (Number.isNaN(kept.value) && outlasts(sent.dateTime, kept.dateTime))) {
            readings.set(item.measure, sent);
          }
        }
      }

      return { readings, truncated };
    }, 'getLatestLevelReadings');
  }

  /**
   * The published typical range of one station, its highest level on record and whether the Agency
   * classes it as `Coastal`, and **nothing else**.
   *
   * The upstream response also carries every measure's `latestReading`. That is
   * deliberately dropped here rather than returned and ignored by the caller:
   * this method's return type has no field a reading could occupy, so the
   * 24-hour cache entry cannot hold one (G7).
   *
   * `stageScale` is `string | object` across the two endpoints — a URL on the
   * station list, an object here. It is narrowed on `typeof === 'object'`; a
   * string yields no range rather than throwing.
   *
   * `type` is one class URL or an array of them. The class is the end of the URL, `/Coastal`.
   *
   * Returns `null` when the station has neither a usable `stageScale` nor the class. That is a
   * legitimate answer, not a failure: the caller renders the level without a
   * range. A station with the class and no range gives `{ coastal: true }`.
   */
  async getStationDetail(stationReference: string): Promise<EAStationThresholds | null> {
    const cacheKey = Cache.generateKey('ea', 'station', stationReference);

    return this.pull(cacheKey, CacheConfig.ttl.eaStationDetail, async () => {
      let response;
      try {
        response = await this.client.get<unknown>(
          `${this.baseUrl}/id/stations/${encodeURIComponent(stationReference)}`,
          { params: { _view: 'full' }, timeout: this.detailTimeoutMs }
        );
      } catch (error) {
        this.failRequest('getStationDetail', error);
      }

      const [station] = this.readItems<EAStation>('getStationDetail', response.data, {
        acceptSingleObject: true
      });
      const type: unknown = station?.type;
      const classes: unknown[] = Array.isArray(type) ? type : [type];
      const coastal = classes.some((url) => typeof url === 'string' && url.endsWith('/Coastal'));
      const classOnly: EAStationThresholds | null = coastal ? { coastal } : null;
      const stageScale = station?.stageScale;

      // The list endpoint sends a URL string here; only `?_view=full` inlines
      // the object. A string is not a range and must not throw.
      if (typeof stageScale !== 'object' || stageScale === null) {
        return classOnly;
      }

      const scale = stageScale as EAStageScale;
      const thresholds: EAStationThresholds = {
        datum: numberOrUndefined(scale.datum),
        typicalRangeHigh: numberOrUndefined(scale.typicalRangeHigh),
        typicalRangeLow: numberOrUndefined(scale.typicalRangeLow),
        scaleMax: numberOrUndefined(scale.scaleMax)
      };

      // Nothing usable published — say so, rather than caching an empty shell
      // that reads as "a range exists and is blank".
      if (
        thresholds.typicalRangeHigh === undefined &&
        thresholds.typicalRangeLow === undefined
      ) {
        return classOnly;
      }

      const highestOnRecord = readHighestOnRecord(station);
      if (highestOnRecord !== undefined) {
        thresholds.highestOnRecord = highestOnRecord;
      }

      return coastal ? { ...thresholds, coastal } : thresholds;
    }, 'getStationDetail');
  }

  /**
   * The flood warnings and alerts whose flood area lies within `EA_FLOOD_MATCH_DIST_KM` of a
   * point, as the parsed, unfiltered projection (G6: level 4 is dropped at read, not here).
   *
   * Coordinates are rounded once to 4 dp; the same numbers go into the request and the key.
   * No retry. Every rejection has already been logged here, so each is marked (`markLogged`).
   */
  async getFloodWarnings(latitude: number, longitude: number): Promise<EaFloodList> {
    const lat = Math.round(latitude * 1e4) / 1e4;
    const long = Math.round(longitude * 1e4) / 1e4;
    const cacheKey = Cache.generateKey('ea', 'floods', lat, long, EA_FLOOD_MATCH_DIST_KM);

    try {
      return await this.pull(cacheKey, CacheConfig.ttl.alerts, async () => {
        let response;
        try {
          response = await this.client.get<unknown>(`${this.baseUrl}/id/floods`, {
            params: { lat, long, dist: EA_FLOOD_MATCH_DIST_KM }
          });
        } catch (error) {
          this.failRequest('getFloodWarnings', error);
        }

        let list: EaFloodList;
        try {
          list = parseEaFloods(response.data);
        } catch {
          logger.warn('Environment Agency flood warnings response not usable', {
            service: 'EnvironmentAgency',
            operation: 'getFloodWarnings',
            securityEvent: true
          });
          throw new Error('Environment Agency flood warnings response is not usable');
        }

        if (list.unreadable > 0) {
          logger.warn('Environment Agency flood warnings contained unreadable entries', {
            service: 'EnvironmentAgency',
            operation: 'getFloodWarnings',
            unreadable: list.unreadable
          });
        }
        return list;
      }, 'getFloodWarnings');
    } catch (error) {
      markLogged(error);
      throw error;
    }
  }
}

/**
 * A finite number, or `undefined`. JSON `null` survives `!== undefined` and
 * then coerces to 0 in arithmetic and conversion, so it is rejected here
 * rather than at each of the four call sites above.
 */
function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
