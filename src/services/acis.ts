/**
 * Service for interacting with the RCC ACIS (Applied Climate Information
 * System) API — https://data.rcc-acis.org
 *
 * ACIS provides US daily temperature records (record high/low for a given
 * calendar date, and the year each was set) for stations with a sufficiently
 * long period of record. Unlike NCEI, ACIS is **keyless** (no signup, no
 * published rate limits) and **POST-based** (JSON request bodies rather than
 * query strings).
 *
 * Retrieval works in two steps:
 *   1. `findRecordsStation` — find the nearby station with the longest
 *      period of record (preferring "threaded" stitched-record station IDs).
 *   2. `getDailyRecords` — fetch that station's full 366-slot daily
 *      high/low record table in a single call.
 *
 * The service also serves NCEI 1991-2020 daily station normals (`findNormalsStations`,
 * `getNormalsTable`): the same keyless ACIS host, two more POSTs, garnish, no retry. The two
 * station-list POSTs take an optional caller cap; the one-station POSTs keep the 5 s cap.
 *
 * Records are garnish, never load-bearing: this service throws on failure
 * (no station found, malformed response, network error) exactly like NCEI's
 * client, and it is the caller's job — `src/utils/records.ts` — to catch
 * those failures and omit the records line rather than fail the tool call.
 */

import axios, { AxiosInstance } from 'axios';
import type {
  AcisStation,
  AcisStnDataResponse,
  AcisStnMetaResponse,
  DailyRecords,
  DailyRecordSlot,
  DailyRecordValue
} from '../types/acis.js';
import { logger, redactCoordinatesForLogging } from '../utils/logger.js';
import { getUserAgent } from '../utils/version.js';
import { Cache } from '../utils/cache.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { CacheConfig, getHistoricalDataTTL } from '../config/cache.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { sharedPull } from '../utils/sharedPull.js';
import { isNwsCountryCode } from '../utils/nwsJurisdiction.js';
import {
  ACIS_NORMALS_ELEMS,
  ACIS_NORMALS_LIST_ELEMS,
  ACIS_NORMALS_PROBE_DATE,
  ACIS_NORMALS_REQUEST_TIMEOUT_MS,
  ACIS_NORMALS_YEAR,
  buildNormalsBbox,
  parseNormalsStationList,
  parseNormalsTable,
  pickStationId,
  type AcisNormalsCandidate,
  type AcisNormalsTable
} from '../utils/acisNormals.js';
import {
  ACIS_OBSERVED_DAY_ELEMS,
  parseObservedDays,
  parseObservedStationList,
  type AcisObservedCandidate,
  type AcisObservedDay
} from '../utils/acisObserved.js';

export interface AcisServiceConfig {
  baseURL?: string;
  timeout?: number;
}

/** Elements requested from ACIS: daily maximum and minimum temperature. */
const ELEMS = 'maxt,mint';
/** Station metadata fields requested from `/StnMeta`. */
const META_FIELDS = 'name,sids,ll,valid_daterange';
/**
 * The same fields plus `state`, requested only when the point's country is known, so the
 * no-country request body stays exactly `META_FIELDS`.
 */
const META_FIELDS_WITH_STATE = 'name,sids,ll,valid_daterange,state';

/**
 * ACIS `state` values that mark a station as in the US: the 50 state postal codes, `DC`, and
 * the territories `PR`, `VI`, `GU`, `AS`, `MP`.
 *
 * Live `/StnMeta` probe 2026-12-06 (`meta: name,sids,ll,valid_daterange,state`, 0.25° boxes):
 * Detroit MI and ON; Fort Erie NY and ON; Tijuana CA and `'  '` (two spaces) on the Mexican
 * `MXN…` stations; San Juan PR; Honolulu HI; Anchorage AK. Every station in the six boxes carried
 * the key. A Canadian province code is not in this set; a blank Mexican `state` trims to `''`,
 * which is not in it either.
 */
const US_STATION_STATE_CODES: ReadonlySet<string> = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA',
  'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD',
  'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC',
  'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
  'DC', 'PR', 'VI', 'GU', 'AS', 'MP'
]);

/** The records-station country class of a point: US stations, non-US stations, or no filter. */
type RecordsCountryClass = 'us' | 'other';

/**
 * The records-station country class for a resolved country code, trimmed first. A non-string, empty
 * or whitespace-only code is no country (`undefined`: today's unfiltered pick); a code NWS serves is
 * `'us'`; any other known code is `'other'`. Pure.
 */
function recordsCountryClass(countryCode: string | undefined): RecordsCountryClass | undefined {
  const code = typeof countryCode === 'string' ? countryCode.trim().toLowerCase() : '';
  if (code.length === 0) {
    return undefined;
  }
  return isNwsCountryCode(code) ? 'us' : 'other';
}

/**
 * True when a `/StnMeta` entry is eligible for the class. A station with no string `state` is
 * eligible for neither class; a blank `state` is readable and counts as not in the US.
 */
function stationMatchesCountryClass(station: unknown, cls: RecordsCountryClass): boolean {
  if (!isRecord(station) || typeof station.state !== 'string') {
    return false;
  }
  const inUs = US_STATION_STATE_CODES.has(station.state.trim().toUpperCase());
  return cls === 'us' ? inUs : !inUs;
}

/** Initial station-search half-extent in degrees. */
const STATION_SEARCH_DEGREES = 0.25;
/** Expanded half-extent used if the initial bbox finds no stations. */
const STATION_SEARCH_DEGREES_WIDE = 0.5;

/** Number of leap-calendar day-of-year slots in a full daily records table. */
const DAYS_IN_LEAP_YEAR = 366;

/**
 * Cumulative day count before each month (0-indexed, Jan = index 0) in a
 * **leap** year. Used to index the 366-slot ACIS records table by
 * month/day position rather than by ordinal day, so Feb 29 is a real slot
 * and post-February dates never shift between leap and common years.
 */
const LEAP_YEAR_MONTH_START: readonly number[] = [
  0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335
];

/**
 * Compute the 0-based index of a month/day in the leap-calendar day-of-year
 * table used by `getDailyRecords`. Pure, deterministic, no I/O.
 *
 * Examples: Jan 1 → 0, Feb 29 → 59, Mar 1 → 60 (same index whether or not
 * the *current* year is a leap year — the table is always 366 slots wide),
 * Aug 12 → 224, Dec 31 → 365.
 */
export function dayOfYearIndex(month: number, day: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`Invalid month: ${month}`);
  }
  if (!Number.isInteger(day) || day < 1 || day > 31) {
    throw new RangeError(`Invalid day: ${day}`);
  }
  return LEAP_YEAR_MONTH_START[month - 1] + (day - 1);
}

/**
 * Response-size cap. Design sweep 2026-11-27: a wide `/StnMeta` bounding-box request was 15,596
 * decoded bytes. ≥ 8× that gives the 2 MiB floor.
 */
const ACIS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/**
 * RCC ACIS API client.
 *
 * Provides US daily temperature records (highs/lows by calendar date, with
 * the year each was set). No API key required.
 */
export class AcisService {
  private client: AxiosInstance;
  private cache: Cache<unknown>;
  private readonly normalsTimeoutMs: number;
  private readonly clientTimeoutMs: number;
  private normalsStationsInFlight = new Map<string, Promise<AcisNormalsCandidate[]>>();
  private normalsTableInFlight = new Map<string, Promise<AcisNormalsTable>>();
  private observedStationsInFlight = new Map<string, Promise<AcisObservedCandidate[]>>();
  private observedDaysInFlight = new Map<string, Promise<AcisObservedDay[]>>();

  constructor(config: AcisServiceConfig = {}) {
    const {
      baseURL = 'https://data.rcc-acis.org',
      timeout = CacheConfig.apiTimeoutMs
    } = config;

    this.cache = new Cache(CacheConfig.maxSize);
    this.normalsTimeoutMs = Math.min(timeout, ACIS_NORMALS_REQUEST_TIMEOUT_MS);
    this.clientTimeoutMs = timeout;

    this.client = axios.create({
      baseURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: ACIS_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    this.client.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );
  }

  /**
   * Find the best nearby station carrying daily maxt/mint records, preferring
   * the longest period of record and, among ties, a "threaded" (stitched)
   * station identifier. Widens the search bbox once if the initial extent
   * finds no stations.
   *
   * When the point's country is known, only stations in the same country class are candidates:
   * a country NWS serves keeps stations whose ACIS `state` is a US state, DC or territory code;
   * any other country keeps the rest. A station with no readable `state` is then ineligible.
   * No country keeps today's unfiltered pick, request body and cache key.
   *
   * @param countryCode - The resolved country code, or undefined for raw coordinates.
   * @throws {Error} If no station with a usable period of record is found.
   */
  async findRecordsStation(
    latitude: number,
    longitude: number,
    countryCode?: string
  ): Promise<AcisStation> {
    const redacted = redactCoordinatesForLogging(latitude, longitude);
    const cls = recordsCountryClass(countryCode);

    // Station identity barely changes; cache hard (30 days, per D4). The class is a fixed
    // literal token (no `:`, never upstream text, G5), appended only when a country is known,
    // so the no-country key is unchanged. The cached value is the pick for (point, class) and
    // nothing in it is time-filtered, so caching after the filter is correct here (G6).
    const cacheKey = cls === undefined
      ? Cache.generateKey('acis-station', latitude.toFixed(2), longitude.toFixed(2))
      : Cache.generateKey('acis-station', latitude.toFixed(2), longitude.toFixed(2), cls);
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as AcisStation | undefined;
      if (cached) {
        logger.info('ACIS records station cache hit', redacted);
        return cached;
      }
    }

    for (const halfExtent of [STATION_SEARCH_DEGREES, STATION_SEARCH_DEGREES_WIDE]) {
      const bbox = buildBbox(latitude, longitude, halfExtent);

      const response = await this.client.post<AcisStnMetaResponse>('/StnMeta', {
        bbox,
        elems: ELEMS,
        meta: cls === undefined ? META_FIELDS : META_FIELDS_WITH_STATE
      });

      // The body is `unknown` until narrowed: a 200 passes the interceptor untouched, so a
      // wrong shape here would otherwise reach the parser as a typed value and throw a
      // native TypeError whose engine text the records warn would log.
      const meta: unknown = response.data?.meta;
      if (meta !== undefined && meta !== null && !Array.isArray(meta)) {
        throw new Error('Malformed ACIS StnMeta response');
      }
      const listed: unknown[] = meta ?? [];
      const stations = cls === undefined
        ? listed
        : listed.filter(station => stationMatchesCountryClass(station, cls));
      if (stations.length === 0) {
        continue;
      }

      const best = selectBestStation(stations);
      if (best) {
        logger.info('Resolved ACIS records station', {
          ...redacted,
          station: best.id,
          porStartYear: best.porStartYear,
          porEndYear: best.porEndYear,
          ...(cls === undefined ? {} : { countryClass: cls })
        });

        if (CacheConfig.enabled) {
          this.cache.set(cacheKey, best, CacheConfig.ttl.recordsStation);
        }
        return best;
      }
    }

    throw new Error('No ACIS station with a usable period of record found near this location');
  }

  /**
   * Fetch a station's full 366-slot daily high/low temperature record table
   * in a single call. Station name and period-of-record start year are
   * passed through from `findRecordsStation` (already known — no second
   * metadata request needed) and packaged into the returned `DailyRecords`.
   *
   * @throws {Error} If the response is missing or malformed.
   */
  async getDailyRecords(
    stationId: string,
    stationName: string,
    porStartYear: number
  ): Promise<DailyRecords> {
    // Records change at most when a record is broken; cache hard (7 days, per D4).
    const cacheKey = Cache.generateKey('acis-records', stationId);
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as DailyRecords | undefined;
      if (cached) {
        logger.info('ACIS daily records cache hit', { station: stationId });
        return cached;
      }
    }

    const response = await this.client.post<AcisStnDataResponse>('/StnData', {
      sid: stationId,
      sdate: 'por',
      edate: 'por',
      elems: [
        {
          name: 'maxt',
          interval: 'dly',
          duration: 'dly',
          smry: { reduce: 'max', add: 'date' },
          smry_only: 1,
          groupby: 'year'
        },
        {
          name: 'mint',
          interval: 'dly',
          duration: 'dly',
          smry: { reduce: 'min', add: 'date' },
          smry_only: 1,
          groupby: 'year'
        }
      ],
      meta: 'sids'
    });

    assertReplyStation(response.data, stationId);

    const smry = response.data?.smry;
    if (
      !smry ||
      !Array.isArray(smry) ||
      smry.length < 2 ||
      !Array.isArray(smry[0]) ||
      !Array.isArray(smry[1]) ||
      smry[0].length !== DAYS_IN_LEAP_YEAR ||
      smry[1].length !== DAYS_IN_LEAP_YEAR
    ) {
      throw new Error('Malformed ACIS StnData response');
    }

    const days: DailyRecordSlot[] = [];
    for (let i = 0; i < DAYS_IN_LEAP_YEAR; i++) {
      days.push({
        high: parseSmryEntry(smry[0][i]),
        low: parseSmryEntry(smry[1][i])
      });
    }

    const records: DailyRecords = { stationName, porStartYear, days };

    if (CacheConfig.enabled) {
      this.cache.set(cacheKey, records, CacheConfig.ttl.records);
    }
    return records;
  }

  private validListCap(capMs: number | undefined): capMs is number {
    return capMs !== undefined && Number.isFinite(capMs) && capMs > 0;
  }

  /**
   * The `/MultiStnData` request cap: a finite positive caller cap, never above the client's own
   * timeout; otherwise the 5 s normals cap. The request deadline still clamps to the tool budget.
   */
  private listTimeoutMs(capMs: number | undefined): number {
    return this.validListCap(capMs)
      ? Math.min(capMs, this.clientTimeoutMs)
      : this.normalsTimeoutMs;
  }

  /**
   * The qualifying NCEI-normals stations in the box around the rounded point (both temperature
   * normals published). The whole list is cached, an empty one included: an empty list is the
   * none-here answer. The nearest is picked by the caller from its exact coordinate (G6).
   *
   * `listTimeoutMs` is the caller's cap on the request in ms (trailing, optional); `undefined`
   * or an invalid value keeps the 5 s normals cap. A valid cap also bounds this caller's wait.
   *
   * @throws {Error} Fixed text on any failure; never cached, never retried.
   */
  async findNormalsStations(
    latitude: number,
    longitude: number,
    listTimeoutMs?: number
  ): Promise<AcisNormalsCandidate[]> {
    const lat2 = latitude.toFixed(2);
    const lon2 = longitude.toFixed(2);
    const cacheKey = Cache.generateKey('acis-normals-stations', lat2, lon2);
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as AcisNormalsCandidate[] | undefined;
      if (cached !== undefined) {
        return cached;
      }
    }

    const waitLimit: [] | [number] = this.validListCap(listTimeoutMs)
      ? [this.listTimeoutMs(listTimeoutMs)]
      : [];
    return sharedPull(
      this.normalsStationsInFlight,
      cacheKey,
      async () => {
        // The box is built around the rounded coordinate, so the entry is a function of its key.
        const response = await this.client.post<unknown>(
          '/MultiStnData',
          {
            bbox: buildNormalsBbox(Number(lat2), Number(lon2)),
            date: ACIS_NORMALS_PROBE_DATE,
            elems: ACIS_NORMALS_LIST_ELEMS,
            meta: 'name,sids,ll,elev'
          },
          { timeout: this.listTimeoutMs(listTimeoutMs) }
        );
        // Live probe 2026-12-04: an empty box answers {"data":[]} (none-here); an `error` body is a fault.
        const stations = parseNormalsStationList(response.data);
        logger.info('Resolved ACIS normals stations', {
          ...redactCoordinatesForLogging(latitude, longitude),
          count: stations.length
        });
        if (CacheConfig.enabled) {
          this.cache.set(cacheKey, stations, CacheConfig.ttl.normals);
        }
        return stations;
      },
      () => {
        throw new Error('ACIS request timed out');
      },
      ...waitLimit
    );
  }

  /**
   * One station's whole 366-slot normals table (leap-year calendar). The caller slices the date
   * at read time (G6).
   *
   * @throws {Error} Fixed text on any failure; never cached, never retried.
   */
  async getNormalsTable(stationId: string): Promise<AcisNormalsTable> {
    const cacheKey = Cache.generateKey('acis-normals-table', stationId);
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as AcisNormalsTable | undefined;
      if (cached !== undefined) {
        return cached;
      }
    }

    return sharedPull(
      this.normalsTableInFlight,
      cacheKey,
      async () => {
        const response = await this.client.post<unknown>(
          '/StnData',
          {
            sid: stationId,
            sdate: `${ACIS_NORMALS_YEAR}-01-01`,
            edate: `${ACIS_NORMALS_YEAR}-12-31`,
            elems: ACIS_NORMALS_ELEMS,
            meta: 'sids'
          },
          { timeout: this.normalsTimeoutMs }
        );
        assertReplyStation(response.data, stationId);
        const table = parseNormalsTable(response.data);
        logger.info('Fetched ACIS normals table', { station: stationId });
        if (CacheConfig.enabled) {
          this.cache.set(cacheKey, table, CacheConfig.ttl.normals);
        }
        return table;
      },
      () => {
        throw new Error('ACIS request timed out');
      }
    );
  }

  /**
   * The stations in the box around the rounded point, each with its count of reported maximum
   * temperatures and precipitation amounts over the range. The whole list is cached, an empty one
   * included; the nearest qualifying station is picked by the caller from its exact coordinate
   * (G6). The cache entry is a reading (counts), so it takes the range's TTL (G7).
   * `listTimeoutMs` is the caller's cap on the request in ms (trailing, optional); `undefined`
   * or an invalid value keeps the 5 s normals cap. A valid cap also bounds this caller's wait.
   *
   * @throws {Error} Fixed text on any failure; never cached, never retried.
   */
  async findObservedStations(
    latitude: number,
    longitude: number,
    start: string,
    end: string,
    listTimeoutMs?: number
  ): Promise<AcisObservedCandidate[]> {
    const lat2 = latitude.toFixed(2);
    const lon2 = longitude.toFixed(2);
    const cacheKey = Cache.generateKey('acis-observed-stations', lat2, lon2, start, end);
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as AcisObservedCandidate[] | undefined;
      if (cached !== undefined) {
        return cached;
      }
    }

    const waitLimit: [] | [number] = this.validListCap(listTimeoutMs)
      ? [this.listTimeoutMs(listTimeoutMs)]
      : [];
    return sharedPull(
      this.observedStationsInFlight,
      cacheKey,
      async () => {
        // Live MultiStnData rejects `smry: 'cnt'`; `cnt_ge_-99` counts every numeric maxt and
        // `cnt_ge_0` counts every numeric pcpn, trace included.
        const response = await this.client.post<unknown>(
          '/MultiStnData',
          {
            bbox: buildNormalsBbox(Number(lat2), Number(lon2)),
            sdate: start,
            edate: end,
            elems: [
              { name: 'maxt', smry: 'cnt_ge_-99', smry_only: 1 },
              { name: 'pcpn', smry: 'cnt_ge_0', smry_only: 1 }
            ],
            meta: 'name,sids,ll,elev'
          },
          { timeout: this.listTimeoutMs(listTimeoutMs) }
        );
        const stations = parseObservedStationList(response.data);
        logger.info('Resolved ACIS observed stations', {
          ...redactCoordinatesForLogging(latitude, longitude),
          count: stations.length
        });
        if (CacheConfig.enabled) {
          this.cache.set(cacheKey, stations, getHistoricalDataTTL(end));
        }
        return stations;
      },
      () => {
        throw new Error('ACIS request timed out');
      },
      ...waitLimit
    );
  }

  /**
   * One station's daily rows for the range (`maxt, mint, pcpn, snow, snwd`), each cell with the hour of its
   * reading. `sid` is upstream text, so the key carries it inside one JSON token (G5).
   *
   * @throws {Error} Fixed text on any failure; never cached, never retried.
   */
  async getObservedDays(sid: string, start: string, end: string): Promise<AcisObservedDay[]> {
    const cacheKey = Cache.generateKey('acis-observed-days', JSON.stringify([sid, start, end]));
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as AcisObservedDay[] | undefined;
      if (cached !== undefined) {
        return cached;
      }
    }

    return sharedPull(
      this.observedDaysInFlight,
      cacheKey,
      async () => {
        const response = await this.client.post<unknown>(
          '/StnData',
          { sid, sdate: start, edate: end, elems: ACIS_OBSERVED_DAY_ELEMS, meta: 'sids' },
          { timeout: this.normalsTimeoutMs }
        );
        assertReplyStation(response.data, sid);
        const days = parseObservedDays(response.data, start, end);
        logger.info('Fetched ACIS observed days', { count: days.length });
        if (CacheConfig.enabled) {
          this.cache.set(cacheKey, days, getHistoricalDataTTL(end));
        }
        return days;
      },
      () => {
        throw new Error('ACIS request timed out');
      }
    );
  }

  /**
   * Handle API errors. ACIS has no service literal in `ApiError` (it is not
   * one of the project's original data sources), so errors are surfaced as
   * plain `Error`s — this is fine because records are garnish: every caller
   * of this service catches failures and omits the records line rather than
   * propagating them (see `src/utils/records.ts`).
   *
   * Every message is fixed text, or fixed text plus the numeric HTTP status.
   * The response body and the axios message are never copied: the records
   * line logs `error.message` at every `LOG_LEVEL`, and the live transport
   * classifier matches exact strings.
   * @private
   */
  private async handleError(error: unknown): Promise<never> {
    if (isAxiosLikeError(error)) {
      // An oversize answer, before the `response` branch. Gated on the code *and* the message.
      if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
        throw new Error('ACIS response too large');
      }

      if (error.response) {
        // The status alone decides the text, for a 3xx (never followed, `maxRedirects: 0`) and every
        // other status alike. The body is never read.
        throw new Error(`ACIS API returned status ${error.response.status}`);
      }

      // Timeouts first: the shared connection-failure set leaves them out on purpose.
      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        throw new Error('ACIS request timed out');
      }

      if (isConnectionFailureCode(error.code)) {
        throw new Error('Unable to connect to ACIS API');
      }

      throw new Error('ACIS request failed');
    }

    throw new Error('Unknown error occurred while contacting ACIS');
  }
}

/** Minimal structural shape of an axios-style error, checked without `any`. */
interface AxiosLikeError {
  response?: { status: number };
  code?: string;
  message?: string;
}

function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

/** Build an ACIS `bbox` string ("west,south,east,north") around a coordinate. */
function buildBbox(latitude: number, longitude: number, halfExtent: number): string {
  const west = longitude - halfExtent;
  const south = latitude - halfExtent;
  const east = longitude + halfExtent;
  const north = latitude + halfExtent;
  return [west, south, east, north].join(',');
}

/** The id part of an ACIS sid: the text before the first space (`"USW00094846 6"` → `"USW00094846"`). */
function sidIdPart(sid: string): string {
  const space = sid.indexOf(' ');
  return space === -1 ? sid : sid.slice(0, space);
}

/**
 * Refuse a `/StnData` reply that names a station other than the one requested (G208): the
 * request's own `sid` does not prove which station answered. Compares id parts exactly, so the
 * type suffix on either side is ignored. A reply with no readable `meta.sids` array is accepted,
 * so one upstream shape change cannot turn every station section off. Pure; fixed text, no sid.
 *
 * @throws {Error} `ACIS station mismatch` when `meta.sids` is an array with no matching entry, or
 *   when the requested sid has an empty id part (`''`, or a leading space) and the reply carries
 *   a readable `meta.sids`: an empty id never proves which station answered.
 */
export function assertReplyStation(data: unknown, requestedSid: string): void {
  if (!isRecord(data) || !isRecord(data.meta) || !Array.isArray(data.meta.sids)) {
    return;
  }
  const wanted = sidIdPart(requestedSid);
  if (wanted === '') {
    throw new Error('ACIS station mismatch');
  }
  const sids: unknown[] = data.meta.sids;
  if (sids.some(sid => typeof sid === 'string' && sidIdPart(sid) === wanted)) {
    return;
  }
  throw new Error('ACIS station mismatch');
}

/** A station identifier is "threaded" (stitched, longest-continuous-record) if it contains "thr". */
function isThreadedSid(sid: string): boolean {
  return /thr/i.test(sid);
}

/** A plain JSON object, narrowed from `unknown`. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The string elements of a `sids` value, or an empty list when it is not an array. */
function readSids(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((sid): sid is string => typeof sid === 'string') : [];
}

/**
 * Compute a station's period-of-record start year and length (in days) from
 * its `valid_daterange` ranges (one pair per requested elem). Uses the
 * earliest start and latest end across all ranges.
 *
 * A pair is used only when both items are strings that parse as dates; any
 * other pair is skipped. The string test matters beyond type safety:
 * `new Date(null)` is the epoch, so an unchecked `null` start would rank the
 * station as having records since 1970.
 */
function computePeriodOfRecord(
  ranges: unknown
): { startYear: number; endYear: number; lengthDays: number } | null {
  if (!Array.isArray(ranges) || ranges.length === 0) {
    return null;
  }

  let minStart: Date | null = null;
  let maxEnd: Date | null = null;

  for (const pair of ranges) {
    if (!Array.isArray(pair)) {
      continue;
    }
    const [startStr, endStr]: unknown[] = pair;
    if (typeof startStr !== 'string' || typeof endStr !== 'string') {
      continue;
    }
    const start = new Date(startStr);
    const end = new Date(endStr);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      continue;
    }
    if (start > end) {
      continue;
    }
    if (!minStart || start < minStart) {
      minStart = start;
    }
    if (!maxEnd || end > maxEnd) {
      maxEnd = end;
    }
  }

  if (!minStart || !maxEnd) {
    return null;
  }

  const lengthDays = (maxEnd.getTime() - minStart.getTime()) / (24 * 60 * 60 * 1000);
  return { startYear: minStart.getUTCFullYear(), endYear: maxEnd.getUTCFullYear(), lengthDays };
}

/** `ll` is `[lon, lat]`; both coordinates are copied only when both are finite and in range. */
function readStationCoordinates(ll: unknown): { latitude?: number; longitude?: number } {
  if (!Array.isArray(ll)) {
    return {};
  }
  const [lon, lat]: unknown[] = ll;
  if (typeof lon === 'number' && typeof lat === 'number' && Number.isFinite(lon) && Number.isFinite(lat) &&
    Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    return { latitude: lat, longitude: lon };
  }
  return {};
}

/**
 * Select the best station candidate from a `/StnMeta` result set: longest
 * period of record first, preferring a threaded station id as a tiebreaker.
 * An entry that is not an object, or has no usable date range or station id,
 * is skipped. A name that is not a string becomes `''`: no render reads it,
 * so it must not cost a station its records.
 */
function selectBestStation(stations: unknown[]): AcisStation | null {
  interface Candidate {
    id: string;
    name: string;
    porStartYear: number;
    porEndYear: number;
    latitude?: number;
    longitude?: number;
    porLengthDays: number;
    threaded: boolean;
  }

  const candidates: Candidate[] = [];
  for (const station of stations) {
    if (!isRecord(station)) {
      continue;
    }
    const sids = readSids(station.sids);
    const id = pickStationId(sids);
    const record = computePeriodOfRecord(station.valid_daterange);
    if (!id || !record) {
      continue;
    }
    candidates.push({
      id,
      name: typeof station.name === 'string' ? station.name : '',
      porStartYear: record.startYear,
      porEndYear: record.endYear,
      ...readStationCoordinates(station.ll),
      porLengthDays: record.lengthDays,
      threaded: sids.some(isThreadedSid)
    });
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => {
    if (b.porLengthDays !== a.porLengthDays) {
      return b.porLengthDays - a.porLengthDays;
    }
    return Number(b.threaded) - Number(a.threaded);
  });

  const best = candidates[0];
  return {
    id: best.id,
    name: best.name,
    porStartYear: best.porStartYear,
    porEndYear: best.porEndYear,
    ...(best.latitude === undefined || best.longitude === undefined
      ? {}
      : { latitude: best.latitude, longitude: best.longitude })
  };
}

/**
 * Parse a single ACIS `[value, date]` smry entry into a record value, or
 * `undefined` if unusable. The entry is `unknown`: anything but an array
 * whose value and date are usable strings gives `undefined`, as "M" does.
 */
function parseSmryEntry(entry: unknown): DailyRecordValue | undefined {
  if (!Array.isArray(entry)) {
    return undefined;
  }
  const [rawValue, rawDate]: unknown[] = entry;
  const value = parseAcisNumber(rawValue);
  if (value === undefined) {
    return undefined;
  }
  const year = parseAcisYear(rawDate);
  if (year === undefined) {
    return undefined;
  }
  return { value, year };
}

/** ACIS values arrive as strings: a plain number, "M" (missing), or "T" (trace). Anything else is unusable. */
function parseAcisNumber(raw: unknown): number | undefined {
  if (typeof raw !== 'string' || raw === 'M' || raw === 'T' || raw.trim() === '') {
    return undefined;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/** Extract the 4-digit year from an ACIS date string ("1977-08-12"). Anything but a string is unusable. */
function parseAcisYear(raw: unknown): number | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const match = /^(\d{4})-/.exec(raw);
  if (!match) {
    return undefined;
  }
  const year = Number(match[1]);
  return Number.isFinite(year) ? year : undefined;
}
