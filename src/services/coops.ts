/**
 * Service for NOAA CO-OPS (Tides & Currents): the two station indexes, high/low
 * tide predictions and the latest observed water level.
 *
 * Keyless. Stated garnish for `get_marine_conditions`: one request per call, no
 * retry, and every failure is a fixed plain `Error` that names no URL, no
 * station id, no coordinate and no axios text. Logs carry `{ service, status,
 * code }` only, through `logger.warn`.
 *
 * - The indexes are cached whole, station identity only, never a reading (G7).
 *   A trimmed index, or one that skipped an unreadable row, logs a
 *   `securityEvent` warn, is returned as it is and is not cached (G8: the
 *   caller renders the part failed). The skipped-row warn carries counts only.
 *   The tide and water-level indexes, like the water-temperature index, throw
 *   fixed text uncached on an `error` key, an empty list or a disagreeing `count`.
 * - A datagetter body goes through `classifyCoopsBody` (`src/utils/tides.ts`).
 *   `data`, `no-data` and `datum-unavailable` are answers and are cached for the
 *   product's TTL; `error` and `unusable` throw and are not cached.
 * - CO-OPS refuses a datum with HTTP 400 and a JSON `{ error: { message } }`
 *   body (measured 2026-11-29). A 4xx carrying that envelope (or a plain-text
 *   body naming the datum) is classified before the mapper, so a datum refusal
 *   reaches `datum-unavailable`. A 403 (CO-OPS throttling) and a 429 always go
 *   to the mapper.
 * - `CACHE_ENABLED` gates every read and every write (G169); same-key
 *   concurrent pulls share one request either way (G185).
 * - Water temperature: the `type=watertemp&expand=sensors` index (cached whole with a per-row
 *   sensor state, G6; an error body, an empty list or a disagreeing count throws, uncached) and the `water_temperature` `date=latest` product (own 2,000-row cap, read
 *   by `classifyWaterTempBody`; `data` and `no-data` cached, `error` and `unusable` throw).
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { VERSION } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import {
  COOPS_DATUM_ERROR_PATTERN,
  COOPS_INDEX_MAX_ROWS,
  COOPS_MAX_RESPONSE_BYTES,
  PREDICTIONS_MAX,
  STATION_INDEX_SHAPE_ERROR,
  TIDE_WINDOW_HOURS,
  classifyCoopsBody,
  isIncompleteIndex,
  parseStationIndex,
  stationIndexRefusal,
  type CoopsBodyOutcome,
  type CoopsDatum,
  type StationIndex,
} from '../utils/tides.js';
import {
  WATER_TEMP_INDEX_SHAPE_ERROR,
  WATER_TEMP_MAX_ROWS,
  classifyWaterTempBody,
  parseWaterTempStationIndex,
  waterTempIndexRefusal,
  type WaterTempBodyOutcome,
  type WaterTempStationIndex,
} from '../utils/coopsWaterTemp.js';

export interface CoopsServiceConfig {
  timeout?: number;
}

/** The answers a datagetter call can return. `error` and `unusable` are thrown instead. */
export type CoopsDataOutcome = Exclude<CoopsBodyOutcome, { kind: 'error' } | { kind: 'unusable' }>;

/** The answers a water-temperature datagetter call can return. `error` and `unusable` are thrown instead. */
export type WaterTempDataOutcome = Exclude<WaterTempBodyOutcome, { kind: 'error' } | { kind: 'unusable' }>;

const COOPS_USER_AGENT = `weather-mcp/${VERSION} (+https://github.com/weather-mcp/weather-mcp)`;
const DATAGETTER_PATH = '/api/prod/datagetter';
const STATIONS_PATH = '/mdapi/prod/webapi/stations.json';
/** Index rows and datagetter station ids are short alphanumerics; anything else is never sent. */
const STATION_ID_PATTERN = /^[A-Za-z0-9]{1,16}$/;

/** Minimal structural shape of an axios-style error, checked without `any`. */
interface AxiosLikeError {
  response?: { status: number; data?: unknown };
  code?: string;
  message?: string;
}

function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The body of a non-2xx answer that is a CO-OPS answer rather than a transport failure: a 4xx other
 * than 403/429 whose body is the `{ error: { message } }` envelope, or a string naming the datum.
 * `undefined` sends the error to the mapper.
 */
function coopsAnswerBody(error: unknown): unknown {
  if (!isAxiosLikeError(error) || !error.response) return undefined;
  const { status, data } = error.response;
  if (status < 400 || status >= 500 || status === 403 || status === 429) return undefined;
  if (isPlainObject(data) && isPlainObject(data.error)) return data;
  if (typeof data === 'string' && COOPS_DATUM_ERROR_PATTERN.test(data)) return data;
  return undefined;
}

/** `20261129 05:00` — the UTC hour containing `ms`, floored by writing `:00`, as CO-OPS `begin_date` wants it (GD5). */
function formatBeginHour(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:00`;
}

export class CoopsService {
  private client: AxiosInstance;
  private indexCache: Cache<StationIndex>;
  private dataCache: Cache<CoopsDataOutcome>;
  private indexInFlight = new Map<string, Promise<StationIndex>>();
  private dataInFlight = new Map<string, Promise<CoopsDataOutcome>>();
  private waterTempIndexCache: Cache<WaterTempStationIndex>;
  private waterTempCache: Cache<WaterTempDataOutcome>;
  private waterTempIndexInFlight = new Map<string, Promise<WaterTempStationIndex>>();
  private waterTempInFlight = new Map<string, Promise<WaterTempDataOutcome>>();

  constructor(config: CoopsServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;
    this.indexCache = new Cache(CacheConfig.maxSize);
    this.dataCache = new Cache(CacheConfig.maxSize);
    this.waterTempIndexCache = new Cache(CacheConfig.maxSize);
    this.waterTempCache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      baseURL: 'https://api.tidesandcurrents.noaa.gov',
      timeout,
      headers: {
        Accept: 'application/json',
        'User-Agent': COOPS_USER_AGENT,
      },
      // A 3xx is an error and is never followed.
      maxRedirects: 0,
      maxContentLength: COOPS_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });
  }

  /** Map a request failure to a fixed message. Never includes a URL, a body, a station id or axios text. */
  private toCoopsError(error: unknown): Error {
    if (isAxiosLikeError(error)) {
      // Checked before the `response` branch: an oversize rejection carries no `response`.
      if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
        return new Error('CO-OPS response too large');
      }
      if (error.response) {
        const status = error.response.status;
        if (status >= 300 && status < 400) {
          return new Error('CO-OPS redirected');
        }
        if (status === 403) {
          return new Error('CO-OPS throttled');
        }
        return new Error('CO-OPS is not available');
      }
      if (
        error.code === 'ECONNABORTED' ||
        error.code === 'ETIMEDOUT' ||
        error.code === 'ERR_CANCELED'
      ) {
        return new Error('CO-OPS request timed out');
      }
      if (isConnectionFailureCode(error.code)) {
        return new Error('Unable to connect to CO-OPS');
      }
    }
    return new Error('CO-OPS is not available');
  }

  private logFailure(error: unknown): void {
    const failure = isAxiosLikeError(error) ? error : undefined;
    logger.warn('CO-OPS request failed', {
      service: 'CO-OPS',
      status: failure?.response?.status,
      code: failure?.code,
    });
  }

  /** One GET, no retry. Resolves with the body, or a CO-OPS error body (see `coopsAnswerBody`). */
  private async request(path: string, params: Record<string, string>): Promise<unknown> {
    try {
      const response = await this.client.get(path, { params });
      return response.data;
    } catch (error) {
      const answer = coopsAnswerBody(error);
      if (answer !== undefined) {
        return answer;
      }
      this.failRequest(error);
    }
  }

  /** Log and map a request failure. Shared by the request catch and the spent-budget answer. */
  private failRequest(error: unknown): never {
    this.logFailure(error);
    throw this.toCoopsError(error);
  }

  /** The tide-prediction station index (`type=tidepredictions`), 3,502 rows measured. */
  async getTideStations(): Promise<StationIndex> {
    return this.getIndex('tidepredictions');
  }

  /** The water-level station index (`type=waterlevels`), carrying `greatlakes`. */
  async getWaterLevelStations(): Promise<StationIndex> {
    return this.getIndex('waterlevels');
  }

  private async getIndex(type: 'tidepredictions' | 'waterlevels'): Promise<StationIndex> {
    const cacheKey = Cache.generateKey('coops', 'stations', type);
    const cached = CacheConfig.enabled ? this.indexCache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.indexInFlight,
      cacheKey,
      () =>
        (async (): Promise<StationIndex> => {
          const body = await this.request(STATIONS_PATH, { type });
          // The refusal and the parse both sit outside the request `catch`: a refused envelope (a 4xx
          // error body included), an empty list or a disagreeing count keeps its own fixed text, is a
          // failure rather than a coverage miss, and is never cached.
          const refusal = stationIndexRefusal(body);
          if (refusal !== null) {
            logger.warn('CO-OPS station index refused', { service: 'CO-OPS', reason: refusal });
            throw new Error(STATION_INDEX_SHAPE_ERROR);
          }
          const index = parseStationIndex(body);
          if (index.trimmed) {
            // G8: the pure parser detects the trim; the service is where it is logged.
            logger.warn('CO-OPS station index trimmed to the row cap', {
              service: 'CO-OPS',
              maxRows: COOPS_INDEX_MAX_ROWS,
              securityEvent: true,
            });
          }
          if (index.dropped !== undefined) {
            logger.warn('CO-OPS station index skipped unreadable rows', { service: 'CO-OPS', dropped: index.dropped, rows: index.stations.length + index.dropped, securityEvent: true });
          }
          // G8: an incomplete index (trimmed or with a skipped row) is returned, never cached.
          if (isIncompleteIndex(index)) {
            return index;
          }
          if (CacheConfig.enabled) {
            this.indexCache.set(cacheKey, index, CacheConfig.ttl.tideStationIndex);
          }
          return index;
        })(),
      () => this.failRequest(budgetTimeoutError())
    );
  }

  /**
   * High and low tides for `stationId` over the 48 h starting at the UTC hour containing `beginUtcMs`
   * (GD5): `interval=hilo`, `datum=MLLW`, feet, GMT.
   */
  async getTidePredictions(stationId: string, beginUtcMs: number): Promise<CoopsDataOutcome> {
    const id = this.checkStationId(stationId);
    const beginHour = formatBeginHour(beginUtcMs);
    const cacheKey = Cache.generateKey('coops', 'pred', id, beginHour);
    const cached = CacheConfig.enabled ? this.dataCache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.dataInFlight,
      cacheKey,
      () =>
        (async (): Promise<CoopsDataOutcome> => {
          const body = await this.request(DATAGETTER_PATH, {
            product: 'predictions',
            interval: 'hilo',
            begin_date: beginHour,
            // One hour more than the window: `begin_date` is floored to the hour, so a plain 48 would
            // stop up to 59 minutes short of `now + 48 h` (diff-review codex-M1). The render still
            // filters to exactly [now, now + 48 h).
            range: String(TIDE_WINDOW_HOURS + 1),
            station: id,
            datum: 'MLLW',
            units: 'english',
            time_zone: 'gmt',
            format: 'json',
            application: 'weather-mcp',
          });
          const outcome = this.acceptOutcome(classifyCoopsBody(body));
          if (CacheConfig.enabled) {
            this.dataCache.set(cacheKey, outcome, CacheConfig.ttl.tidePredictions);
          }
          return outcome;
        })(),
      () => this.failRequest(budgetTimeoutError())
    );
  }

  /** The latest observed water level for `stationId` at `datum` (`MLLW`, or `LWD` on the Great Lakes; GD4). */
  async getLatestWaterLevel(stationId: string, datum: CoopsDatum): Promise<CoopsDataOutcome> {
    const id = this.checkStationId(stationId);
    const cacheKey = Cache.generateKey('coops', 'wl', id, datum);
    const cached = CacheConfig.enabled ? this.dataCache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.dataInFlight,
      cacheKey,
      () =>
        (async (): Promise<CoopsDataOutcome> => {
          const body = await this.request(DATAGETTER_PATH, {
            product: 'water_level',
            date: 'latest',
            station: id,
            datum,
            units: 'english',
            time_zone: 'gmt',
            format: 'json',
            application: 'weather-mcp',
          });
          const outcome = this.acceptOutcome(classifyCoopsBody(body));
          if (CacheConfig.enabled) {
            this.dataCache.set(cacheKey, outcome, CacheConfig.ttl.waterLevelLatest);
          }
          return outcome;
        })(),
      () => this.failRequest(budgetTimeoutError())
    );
  }

  /**
   * The water-temperature station index (`type=watertemp&expand=sensors`), cached whole with each
   * row's sensor state (G6). A trimmed index, or one that skipped an unreadable row, is returned
   * uncached (G8). A body with an `error` key, an empty list or a `count` that differs from the list
   * throws fixed text, uncached.
   */
  async getWaterTempStations(): Promise<WaterTempStationIndex> {
    const cacheKey = Cache.generateKey('coops', 'stations', 'watertemp');
    const cached = CacheConfig.enabled ? this.waterTempIndexCache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.waterTempIndexInFlight,
      cacheKey,
      () =>
        (async (): Promise<WaterTempStationIndex> => {
          const body = await this.request(STATIONS_PATH, { type: 'watertemp', expand: 'sensors' });
          // Before the parse and the cache write: an error envelope (a 4xx body included), an empty
          // list or a disagreeing count is a failure, never a coverage miss, and is not cached.
          const refusal = waterTempIndexRefusal(body);
          if (refusal !== null) {
            logger.warn('CO-OPS water-temperature index refused', { service: 'CO-OPS', reason: refusal });
            throw new Error(WATER_TEMP_INDEX_SHAPE_ERROR);
          }
          const index = parseWaterTempStationIndex(body);
          if (index.trimmed) {
            logger.warn('CO-OPS station index trimmed to the row cap', {
              service: 'CO-OPS',
              maxRows: COOPS_INDEX_MAX_ROWS,
              securityEvent: true,
            });
          }
          if (index.dropped !== undefined) {
            logger.warn('CO-OPS station index skipped unreadable rows', { service: 'CO-OPS', dropped: index.dropped, rows: index.stations.length + index.dropped, securityEvent: true });
          }
          if (isIncompleteIndex(index)) {
            return index;
          }
          if (
            index.stations.length > 0 &&
            index.stations.every((s) => s.waterTempSensor === 'unknown')
          ) {
            logger.warn('CO-OPS water-temperature index carries no sensor state; using it unfiltered', {
              service: 'CO-OPS',
            });
          }
          if (CacheConfig.enabled) {
            this.waterTempIndexCache.set(cacheKey, index, CacheConfig.ttl.tideStationIndex);
          }
          return index;
        })(),
      () => this.failRequest(budgetTimeoutError())
    );
  }

  /** The latest observed water temperature for `stationId` (`product=water_temperature`, metric, GMT, no datum). */
  async getLatestWaterTemperature(stationId: string): Promise<WaterTempDataOutcome> {
    const id = this.checkStationId(stationId);
    const cacheKey = Cache.generateKey('coops', 'wt', id);
    const cached = CacheConfig.enabled ? this.waterTempCache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.waterTempInFlight,
      cacheKey,
      () =>
        (async (): Promise<WaterTempDataOutcome> => {
          const body = await this.request(DATAGETTER_PATH, {
            product: 'water_temperature',
            date: 'latest',
            station: id,
            units: 'metric',
            time_zone: 'gmt',
            format: 'json',
            application: 'weather-mcp',
          });
          const outcome = this.acceptWaterTempOutcome(classifyWaterTempBody(body, id));
          if (CacheConfig.enabled) {
            this.waterTempCache.set(cacheKey, outcome, CacheConfig.ttl.waterLevelLatest);
          }
          return outcome;
        })(),
      () => this.failRequest(budgetTimeoutError())
    );
  }

  private checkStationId(stationId: string): string {
    if (!STATION_ID_PATTERN.test(stationId)) {
      throw new Error('CO-OPS station id is not valid');
    }
    return stationId;
  }

  /** Pass an answer through; throw (fixed text, uncached) for an `error` or `unusable` body. */
  private acceptOutcome(outcome: CoopsBodyOutcome): CoopsDataOutcome {
    if (outcome.kind === 'error') {
      logger.warn('CO-OPS answered with an error', { service: 'CO-OPS' });
      throw new Error('CO-OPS answered with an error');
    }
    if (outcome.kind === 'unusable') {
      if (outcome.reason === 'trimmed') {
        // R1 / G8: the pure classifier refuses an over-cap array; the service logs it.
        logger.warn('CO-OPS data array exceeds the entry cap', {
          service: 'CO-OPS',
          maxEntries: PREDICTIONS_MAX,
          securityEvent: true,
        });
      } else {
        logger.warn('CO-OPS answer was not in the expected shape', {
          service: 'CO-OPS',
          reason: outcome.reason,
        });
      }
      throw new Error('CO-OPS answer was not in the expected shape');
    }
    return outcome;
  }

  /** As `acceptOutcome`, for the water-temperature body: throw (fixed text, uncached) for `error` and `unusable`. */
  private acceptWaterTempOutcome(outcome: WaterTempBodyOutcome): WaterTempDataOutcome {
    if (outcome.kind === 'error') {
      logger.warn('CO-OPS answered with an error', { service: 'CO-OPS' });
      throw new Error('CO-OPS answered with an error');
    }
    if (outcome.kind === 'unusable') {
      if (outcome.reason === 'trimmed') {
        logger.warn('CO-OPS data array exceeds the entry cap', {
          service: 'CO-OPS',
          maxEntries: WATER_TEMP_MAX_ROWS,
          securityEvent: true,
        });
      } else {
        logger.warn('CO-OPS answer was not in the expected shape', {
          service: 'CO-OPS',
          reason: outcome.reason,
        });
      }
      throw new Error('CO-OPS answer was not in the expected shape');
    }
    return outcome;
  }
}
