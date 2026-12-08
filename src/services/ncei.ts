/**
 * Service for interacting with NOAA NCEI (National Centers for Environmental Information)
 * Climate Data Online (CDO) API.
 *
 * Documentation: https://www.ncei.noaa.gov/support/access-data-service-api-user-documentation
 *
 * Provides NOAA 1981–2010 climate normals (CDO `NORMAL_DLY` / `NORMAL_MLY`) for US locations. The CDO API is
 * station-based (not coordinate-based), so retrieval works in three steps:
 *   1. Find nearby stations that carry daily normals (`NORMAL_DLY`) for the coordinate.
 *   2. For the nearest qualifying station, read the daily high/low temperature normals
 *      (`DLY-TMAX-NORMAL`, `DLY-TMIN-NORMAL`) for the requested month/day.
 *   3. Read the monthly precipitation normal (`MLY-PRCP-NORMAL` from `NORMAL_MLY`) and
 *      divide by the number of days in the month to express an average daily value.
 *
 * Normals are keyed to a fixed reference year (2010) in the CDO dataset. Values are
 * requested with `units=standard` so temperatures come back in °F and precipitation in
 * inches. If no nearby station has complete normals, a DataNotFoundError is thrown so the
 * caller can fall back to Open-Meteo computed normals.
 */

import axios, { AxiosInstance } from 'axios';
import type { ClimateNormals } from '../types/openmeteo.js';
import type {
  NCEIDataResponse,
  NCEIStationsResponse,
  NCEIStationWithDistance
} from '../types/ncei.js';
import { NCEI_API_TOKEN } from '../config/api.js';
import { logger, redactCoordinatesForLogging } from '../utils/logger.js';
import { DataNotFoundError, RateLimitError, ServiceUnavailableError } from '../errors/ApiError.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { getUserAgent } from '../utils/version.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { calculateDistance } from '../utils/distance.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { finiteOrNull } from '../utils/finiteSample.js';

export interface NCEIServiceConfig {
  baseURL?: string;
  timeout?: number;
  token?: string;
}

/** CDO dataset identifiers. */
const DATASET_DAILY_NORMALS = 'NORMAL_DLY';
const DATASET_MONTHLY_NORMALS = 'NORMAL_MLY';

/** Reference year used by the CDO normals datasets (non-leap). */
const NORMALS_REFERENCE_YEAR = 2010;

/** Initial station-search half-extent in degrees (~80 km of latitude). */
const STATION_SEARCH_DEGREES = 0.75;
/** Expanded half-extent used if the initial search finds no stations. */
const STATION_SEARCH_DEGREES_WIDE = 1.5;

/** Maximum number of nearest stations to probe for complete normals. */
const MAX_STATION_ATTEMPTS = 4;

/**
 * CDO uses large negative sentinels (e.g. -7777, -9999) for special/missing values.
 * Any genuine °F temperature or inches-precipitation normal is far above this.
 */
const MISSING_VALUE_THRESHOLD = -100;

/**
 * Largest response body the client accepts. Observed on 2026-11-27: 204 bytes
 * (`/datasets`), 717 bytes (`/stations`, five rows) and 3,794 bytes (`/data`,
 * one month of daily normals). 1 MiB is over 250 times the largest.
 */
export const NCEI_MAX_RESPONSE_BYTES = 1024 * 1024;

/** Metres to feet, for a station elevation CDO reports in `METERS`. */
const METERS_PER_FOOT = 0.3048;

/**
 * The station behind a cached result. Private: the caller's distance is computed per
 * call from these coordinates and never cached (a 2 dp cache cell spans ~0.8 km, G7).
 */
interface NceiStationRecord {
  /** The row's `name` when it is a string, else `''`; raw, collapsed at render. */
  name: string;
  /** Both present only when both are finite. */
  latitude?: number;
  longitude?: number;
  /** Only when the row's elevation is finite and its unit is `METERS`. */
  elevationFt?: number;
}

/** What the normals cache holds: the normals without a station, and the station record. */
interface NceiCachedNormals {
  normals: ClimateNormals;
  station: NceiStationRecord;
}

/** The fixed user-facing sentence of an oversize answer. */
const NCEI_TOO_LARGE_MESSAGE = 'NCEI response too large';

/** The fixed text of a rejected token. It never carries the token. */
const NCEI_TOKEN_REJECTED_MESSAGE =
  'Invalid or missing API token. Get a free token at https://www.ncdc.noaa.gov/cdo-web/token';

/**
 * CDO refused the configured `NCEI_API_TOKEN`.
 *
 * Its own class so the normals path can tell "the key is wrong" from "the
 * service is down" and say so under the normals: a rejected key is the one
 * garnish failure that must surface, because silence hides a misconfiguration
 * from someone who deliberately configured a key.
 *
 * A subclass of `ServiceUnavailableError`, not of `Error` as the Google and
 * FIRMS key errors are: `NCEI` is inside the closed `ApiServiceName` union, and
 * a rejected token has always been reported as this class.
 *
 * **Live-verified 2026-11-27:** CDO answers a rejected token with HTTP **400**,
 * not 401 or 403. The body is `{"status" : "400", "message" : "The token
 * parameter provided is not valid."}`; a missing token answers 400 with
 * `Token parameter is required.`
 */
export class NceiTokenRejectedError extends ServiceUnavailableError {
  constructor() {
    super('NCEI', NCEI_TOKEN_REJECTED_MESSAGE);
    this.name = 'NceiTokenRejectedError';
  }
}

/** True when a 400 body is CDO refusing the token. The body may be an object or raw text. */
function bodyNamesToken(data: unknown): boolean {
  const text =
    typeof data === 'string'
      ? data
      : typeof data === 'object' && data !== null
        ? (data as { message?: unknown }).message
        : undefined;
  return typeof text === 'string' && /token/i.test(text);
}

/**
 * NCEI Climate Data Online (CDO) Service
 *
 * Provides access to official NOAA climate normals for US locations.
 * Requires API token (free from https://www.ncdc.noaa.gov/cdo-web/token)
 */
export class NCEIService {
  private client: AxiosInstance;
  private token: string | undefined;
  private cache: Cache<unknown>;
  /**
   * Set when CDO refuses the token. The token is read once at startup, so a
   * refused one cannot recover without a restart: later calls throw without a
   * request, and normals never wait on a request that is known to fail.
   */
  private tokenRejected = false;

  constructor(config: NCEIServiceConfig = {}) {
    const {
      baseURL = 'https://www.ncei.noaa.gov/cdo-web/api/v2',
      timeout = 30000,
      token = NCEI_API_TOKEN
    } = config;

    this.token = token;
    this.cache = new Cache(CacheConfig.maxSize);

    this.client = axios.create({
      baseURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // The token rides a header named `token`, which a redirect to another
      // host would carry with it (follow-redirects strips only Authorization,
      // Proxy-Authorization and Cookie). CDO serves these paths directly, so a
      // redirect is never followed: a 3xx is an error and the normals fall back.
      maxRedirects: 0,
      maxContentLength: NCEI_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    // Add token to requests if available
    if (this.token) {
      this.client.defaults.headers.common['token'] = this.token;
    }

    // Add response interceptor for error handling
    this.client.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );
  }

  /**
   * Check if NCEI service is available (token configured)
   */
  isAvailable(): boolean {
    return !!this.token && this.token.trim().length > 0;
  }

  /**
   * Get official NOAA climate normals for a US location.
   *
   * @param latitude - Latitude (US only)
   * @param longitude - Longitude (US only)
   * @param month - Month (1-12)
   * @param day - Day of month (1-31)
   * @returns Climate normals sourced from NCEI
   * @throws {DataNotFoundError} - No token, or no nearby station with complete normals
   * @throws {RateLimitError} - CDO rate limit exceeded
   * @throws {ServiceUnavailableError} - CDO unavailable or invalid token
   */
  async getClimateNormals(
    latitude: number,
    longitude: number,
    month: number,
    day: number
  ): Promise<ClimateNormals> {
    if (!this.isAvailable()) {
      throw new DataNotFoundError(
        'NCEI',
        'NCEI API token not configured. Set NCEI_API_TOKEN environment variable.'
      );
    }

    const redacted = redactCoordinatesForLogging(latitude, longitude);

    // Normals are immutable, so cache indefinitely.
    const cacheKey = Cache.generateKey(
      'ncei-normals',
      latitude.toFixed(2),
      longitude.toFixed(2),
      month,
      day
    );
    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey) as NceiCachedNormals | undefined;
      if (cached) {
        logger.info('NCEI climate normals cache hit', { ...redacted, month, day });
        return withStation(cached, latitude, longitude);
      }
    }

    // After the cache: a normal fetched before the token was refused is still a normal.
    if (this.tokenRejected) {
      throw new NceiTokenRejectedError();
    }

    // The reference year (2010) is not a leap year, so Feb 29 has no normal.
    const normalsDay = month === 2 && day === 29 ? 28 : day;
    const dailyDate = `${NORMALS_REFERENCE_YEAR}-${pad2(month)}-${pad2(normalsDay)}`;
    const monthlyDate = `${NORMALS_REFERENCE_YEAR}-${pad2(month)}-01`;

    logger.info('Fetching climate normals from NCEI', { ...redacted, month, day });

    const stations = await this.findNearbyStations(latitude, longitude);
    if (stations.length === 0) {
      throw new DataNotFoundError(
        'NCEI',
        'No NCEI normals stations found near this location'
      );
    }

    const daysInMonth = getDaysInMonth(month);

    // Probe nearest stations until one has both daily temperature normals and a
    // monthly precipitation normal, so the result is fully sourced from NCEI.
    for (const station of stations.slice(0, MAX_STATION_ATTEMPTS)) {
      const temps = await this.fetchDailyTemperatureNormals(station.id, dailyDate);
      if (!temps) {
        continue;
      }
      // A finite CDO value can overflow in the rounding multiply. Such a station is skipped
      // exactly as one with a missing value is, before its monthly request is made.
      const tempHigh = finiteOrNull(round1(temps.tmax));
      const tempLow = finiteOrNull(round1(temps.tmin));
      if (tempHigh === null || tempLow === null) {
        continue;
      }

      const monthlyPrecip = await this.fetchMonthlyPrecipitationNormal(station.id, monthlyDate);
      if (monthlyPrecip === null) {
        continue;
      }
      const precipitation = finiteOrNull(round2(monthlyPrecip / daysInMonth));
      if (precipitation === null) {
        continue;
      }

      const normals: ClimateNormals = {
        tempHigh,
        tempLow,
        precipitation,
        source: 'NCEI',
        month,
        day
      };

      logger.info('Resolved NCEI climate normals', {
        ...redacted,
        month,
        day,
        station: station.id,
        distanceKm: Math.round(station.distanceKm)
      });

      const entry: NceiCachedNormals = { normals, station: stationRecord(station) };
      if (CacheConfig.enabled) {
        this.cache.set(cacheKey, entry, CacheConfig.ttl.normals);
      }
      return withStation(entry, latitude, longitude);
    }

    throw new DataNotFoundError(
      'NCEI',
      'No NCEI station with complete normals found near this location'
    );
  }

  /**
   * Find stations carrying daily normals near a coordinate, sorted by distance.
   * Expands the search extent once if the initial bounding box is empty.
   */
  private async findNearbyStations(
    latitude: number,
    longitude: number
  ): Promise<NCEIStationWithDistance[]> {
    for (const halfExtent of [STATION_SEARCH_DEGREES, STATION_SEARCH_DEGREES_WIDE]) {
      // CDO extent format is "minlat,minlng,maxlat,maxlng" (south,west,north,east).
      const extent = [
        latitude - halfExtent,
        longitude - halfExtent,
        latitude + halfExtent,
        longitude + halfExtent
      ].join(',');

      const response = await this.client.get<NCEIStationsResponse>('/stations', {
        params: {
          datasetid: DATASET_DAILY_NORMALS,
          extent,
          limit: 50
        }
      });

      // Third-party JSON: every row is narrowed here (G197). A non-object row, a row with
      // no string id, or one without finite coordinates is skipped, so no NaN distance
      // reaches the sort.
      const rows: unknown = response.data?.results;
      const stations: NCEIStationWithDistance[] = [];
      if (Array.isArray(rows)) {
        for (const row of rows as unknown[]) {
          const station = narrowStationRow(row, latitude, longitude);
          if (station) {
            stations.push(station);
          }
        }
      }
      if (stations.length > 0) {
        return stations.sort((a, b) => a.distanceKm - b.distanceKm);
      }
    }

    return [];
  }

  /**
   * Read daily high/low temperature normals (°F) for a station on a given date.
   * Returns null if either value is missing.
   */
  private async fetchDailyTemperatureNormals(
    stationId: string,
    date: string
  ): Promise<{ tmax: number; tmin: number } | null> {
    const response = await this.client.get<NCEIDataResponse>('/data', {
      params: {
        datasetid: DATASET_DAILY_NORMALS,
        stationid: stationId,
        startdate: date,
        enddate: date,
        datatypeid: ['DLY-TMAX-NORMAL', 'DLY-TMIN-NORMAL'],
        units: 'standard',
        limit: 10
      }
    });

    const results = response.data?.results ?? [];
    const tmax = results.find(r => r.datatype === 'DLY-TMAX-NORMAL')?.value;
    const tmin = results.find(r => r.datatype === 'DLY-TMIN-NORMAL')?.value;

    if (!isValidValue(tmax) || !isValidValue(tmin)) {
      return null;
    }
    return { tmax, tmin };
  }

  /**
   * Read the monthly precipitation normal (inches) for a station's month.
   * Returns null if the value is missing.
   */
  private async fetchMonthlyPrecipitationNormal(
    stationId: string,
    monthDate: string
  ): Promise<number | null> {
    const response = await this.client.get<NCEIDataResponse>('/data', {
      params: {
        datasetid: DATASET_MONTHLY_NORMALS,
        stationid: stationId,
        startdate: monthDate,
        enddate: monthDate,
        datatypeid: ['MLY-PRCP-NORMAL'],
        units: 'standard',
        limit: 10
      }
    });

    const value = response.data?.results?.find(r => r.datatype === 'MLY-PRCP-NORMAL')?.value;
    return isValidValue(value) ? value : null;
  }

  /**
   * Handle API errors
   * @private
   */
  private async handleError(error: unknown): Promise<never> {
    const e = error as {
      response?: { status: number; data?: { message?: string } | string };
      message?: string;
      code?: string;
    };
    // An oversize answer, before the `response` branch. Gated on the code *and* the message:
    // `ERR_BAD_RESPONSE` alone also covers a 5xx.
    if (e.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(e.message ?? '')) {
      throw new ServiceUnavailableError('NCEI', NCEI_TOO_LARGE_MESSAGE);
    }

    if (e.response) {
      const status = e.response.status;
      // A 3xx is never followed (`maxRedirects: 0`); decided before any read of the body, and
      // never a token rejection.
      if (status >= 300 && status < 400) {
        throw new ServiceUnavailableError('NCEI', `NCEI API returned status ${status}`);
      }
      const data = e.response.data;
      const message = (typeof data === 'object' && data !== null ? data.message : undefined) || e.message;

      if (status === 429) {
        throw new RateLimitError(
          'NCEI',
          'Rate limit exceeded (5 requests/second or 10,000/day)',
          60
        );
      }

      if (status === 401 || status === 403 || (status === 400 && bodyNamesToken(e.response.data))) {
        this.tokenRejected = true;
        throw new NceiTokenRejectedError();
      }

      if (status === 404) {
        throw new DataNotFoundError('NCEI', message || 'Data not found');
      }

      if (status >= 500) {
        throw new ServiceUnavailableError('NCEI', message || 'Service temporarily unavailable');
      }

      throw new ServiceUnavailableError('NCEI', message);
    }

    if (e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT') {
      // Only the checked transport code rides along (as causeCode), never the axios error
      // itself: its text and config can carry request details (the URL, and the
      // `token` request header that carries the CDO token).
      throw new ServiceUnavailableError('NCEI', 'Request timed out', Object.assign(new Error(), { code: e.code }));
    }

    if (isConnectionFailureCode(e.code)) {
      throw new ServiceUnavailableError('NCEI', 'Unable to connect to NCEI API', Object.assign(new Error(), { code: e.code }));
    }

    throw new ServiceUnavailableError('NCEI', e.message || 'Unknown error occurred');
  }
}

/** A finite number, else undefined. */
function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Narrow one `/stations` row from `unknown`. Null for a non-object row, a row without a
 * string id, or a row whose latitude or longitude is not a finite number.
 */
function narrowStationRow(
  row: unknown,
  latitude: number,
  longitude: number
): NCEIStationWithDistance | null {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    return null;
  }
  const r = row as Record<string, unknown>;
  const id = r.id;
  const stationLat = finiteNumber(r.latitude);
  const stationLon = finiteNumber(r.longitude);
  if (typeof id !== 'string' || stationLat === undefined || stationLon === undefined) {
    return null;
  }
  if (Math.abs(stationLat) > 90 || Math.abs(stationLon) > 180) {
    return null;
  }
  const distanceKm = calculateDistance(latitude, longitude, stationLat, stationLon);
  if (!Number.isFinite(distanceKm)) {
    return null;
  }
  return {
    id,
    latitude: stationLat,
    longitude: stationLon,
    name: r.name,
    elevation: r.elevation,
    elevationUnit: r.elevationUnit,
    distanceKm
  };
}

/** The private station record cached beside the normals. */
function stationRecord(station: NCEIStationWithDistance): NceiStationRecord {
  const record: NceiStationRecord = {
    name: typeof station.name === 'string' ? station.name : ''
  };
  const stationLat = finiteNumber(station.latitude);
  const stationLon = finiteNumber(station.longitude);
  if (stationLat !== undefined && stationLon !== undefined) {
    record.latitude = stationLat;
    record.longitude = stationLon;
  }
  const elevation = finiteNumber(station.elevation);
  if (elevation !== undefined && station.elevationUnit === 'METERS') {
    const elevationFt = finiteOrNull(elevation / METERS_PER_FOOT);
    if (elevationFt !== null) {
      record.elevationFt = elevationFt;
    }
  }
  return record;
}

/**
 * A fresh result for this caller: the cached normals plus a `station` whose distance is
 * measured from the caller's point. The cached entry is never mutated (G7). No `station`
 * when the record has no coordinates.
 */
function withStation(entry: NceiCachedNormals, latitude: number, longitude: number): ClimateNormals {
  const normals: ClimateNormals = { ...entry.normals };
  const { name, latitude: stationLat, longitude: stationLon, elevationFt } = entry.station;
  if (stationLat === undefined || stationLon === undefined) {
    return normals;
  }
  const distanceKm = finiteOrNull(calculateDistance(latitude, longitude, stationLat, stationLon));
  if (distanceKm === null) {
    return normals;
  }
  normals.station =
    elevationFt === undefined ? { name, distanceKm } : { name, distanceKm, elevationFt };
  return normals;
}

/** Zero-pad a 1-2 digit number to two characters. */
function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Days in a given month, using the (non-leap) normals reference year. */
function getDaysInMonth(month: number): number {
  return new Date(NORMALS_REFERENCE_YEAR, month, 0).getDate();
}

/** A CDO value is valid if present and above the missing-value sentinel range. */
function isValidValue(value: number | undefined): value is number {
  return typeof value === 'number' && value > MISSING_VALUE_THRESHOLD;
}

/** Round to one decimal place. */
function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Round to two decimal places. */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
