/**
 * Service for the keyless ECCC (Environment and Climate Change Canada) MSC
 * GeoMet OGC API hydrometric collections: the station list and the latest
 * real-time reading per station. It is the Canadian arm of
 * `get_river_conditions`: `auto` selects it for a point whose country resolves
 * to `ca`, and `source: "eccc"` forces it anywhere. There is no cross-fallback.
 *
 * **Contract, not garnish.** This is river-safety output. A failed station or
 * reading call **propagates** with a fixed message. It never degrades to an
 * empty list, because an empty list reads as "no flooding here". A reading call
 * that answers 200 with zero rows is different: that gauge has no current
 * reading, and the answer is a cached `null`.
 *
 * **Three-layer split.** This module fetches. `src/utils/ecccGauges.ts` parses,
 * selects and ages, and owns the constants this file imports. A parser throw
 * (unusable envelope, malformed page, unparsable stamp) happens inside the
 * fetcher, before anything is cached.
 *
 * **G6 and G7.** The station table is cached per query box, parsed and
 * unfiltered; the radius filter and the count run at read time. A reading never
 * enters the station cache, and each reading has its own entry on the reading
 * clock.
 *
 * **Query boxes (R1).** A radius that crosses the antimeridian gives two box
 * slices. Each slice is its own request and its own cache entry; the results
 * merge by station number and the trim flags are ORed.
 *
 * **No retries, no spacer.** The API publishes no rate limit and a retry would
 * add latency to a failure. Errors are plain fixed-message `Error`s, never
 * `ApiError`: `ApiServiceName` is a closed union and this is a peripheral
 * service. No message or log argument carries a URL, a coordinate, a station
 * name or a raw axios error; logs carry `{ status, code }` only.
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { getUserAgent } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import {
  ECCC_READING_FAN_OUT,
  ECCC_STATION_PAGE_LIMIT,
  ecccBoundingBoxes,
  parseEcccLatestReading,
  parseEcccStations,
  type EcccReading,
  type EcccStation,
  type EcccStationPage
} from '../utils/ecccGauges.js';

/** Base URL for both collections this service reads. */
const ECCC_BASE_URL = 'https://api.weather.gc.ca';

/**
 * Transport-level body bound. Measured live 2026-12-03: the largest page is a
 * full 100-station page, 215,000 to 222,000 bytes across the national paging
 * (a 500 km radius at Ottawa: 220,164 bytes); a latest-reading page is about
 * 1.6 KB. 8 x 220,164 = 1,761,312, rounded up to the next 256 KiB.
 */
export const ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES = 7 * 256 * 1024;

/** Minimal structural shape of an axios-style error, checked without `any`. */
interface AxiosLikeError {
  response?: { status: number };
  code?: string;
  message?: string;
}

/**
 * Structural guard rather than `axios.isAxiosError`: unit tests mock the axios
 * module down to `default.create`.
 */
function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

/** The station page, merged across query-box slices. */
export interface EcccStationsResult {
  stations: EcccStation[];
  /** True when any slice was trimmed; the caller must disclose a partial list. */
  truncated: boolean;
}

export interface EcccHydrometricServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class EcccHydrometricService {
  private client: AxiosInstance;
  private cache: Cache<unknown>;
  private baseUrl: string;
  /** Concurrent same-key pulls join one promise through `sharedPull` only (G185). */
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: EcccHydrometricServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, baseUrl = ECCC_BASE_URL } = config;

    this.baseUrl = baseUrl;
    this.cache = new Cache(CacheConfig.maxSize);

    this.client = axios.create({
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES,
      maxBodyLength: ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never a URL, a body or a raw axios error. */
  private toEcccError(error: unknown): Error {
    if (isAxiosLikeError(error)) {
      // Before the `response` branch: an oversize rejection carries no `response`.
      if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
        return new Error('ECCC hydrometric response too large');
      }

      if (error.response) {
        const status = error.response.status;
        if (status === 429) {
          return new Error('ECCC hydrometric rate limit exceeded');
        }
        if (status >= 500) {
          return new Error(`ECCC hydrometric server error (status ${status})`);
        }
        return new Error(`ECCC hydrometric returned status ${status}`);
      }

      // Timeouts first and separately; the shared connection set excludes them (G138).
      if (
        error.code === 'ECONNABORTED' ||
        error.code === 'ETIMEDOUT' ||
        error.code === 'ERR_CANCELED'
      ) {
        return new Error('ECCC hydrometric request timed out');
      }

      if (isConnectionFailureCode(error.code)) {
        return new Error('Unable to connect to the ECCC hydrometric API');
      }
    }

    return new Error('Unknown error occurred while contacting the ECCC hydrometric API');
  }

  /** Log a failure with status and code only. The error argument is `undefined` on purpose. */
  private logFailure(operation: string, error: unknown): void {
    const status = isAxiosLikeError(error) ? error.response?.status : undefined;
    const code = isAxiosLikeError(error) ? error.code : undefined;
    logger.error('ECCC hydrometric request failed', undefined, {
      service: 'EcccHydrometric',
      operation,
      status,
      code
    });
  }

  private failRequest(operation: string, error: unknown): never {
    this.logFailure(operation, error);
    throw this.toEcccError(error);
  }

  /**
   * Cache-then-in-flight-then-fetch. `CACHE_ENABLED=false` bypasses the cache on
   * read and write (G169); same-key callers still share one request. A fetcher
   * that throws writes nothing, so a failure is never cached.
   */
  private async pull<T>(
    cacheKey: string,
    ttlMs: number,
    fetcher: () => Promise<T>,
    operation: string
  ): Promise<T> {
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

  /** One station page for one box slice, parsed and unfiltered (G6). */
  private getStationPage(bbox: string): Promise<EcccStationPage> {
    const cacheKey = Cache.generateKey('eccc', 'stations', bbox);

    return this.pull(cacheKey, CacheConfig.ttl.ecccStations, async () => {
      let response;
      try {
        response = await this.client.get<unknown>(`${this.baseUrl}/collections/hydrometric-stations/items`, {
          params: {
            f: 'json',
            bbox,
            STATUS_EN: 'Active',
            REAL_TIME: 1,
            limit: ECCC_STATION_PAGE_LIMIT
          }
        });
      } catch (error) {
        this.failRequest('getStationsNear', error);
      }

      let page: EcccStationPage;
      try {
        // An empty body arrives as '' (G111) and is an unusable envelope here (G4).
        page = parseEcccStations(response.data);
      } catch (error) {
        logger.error('ECCC hydrometric request failed', undefined, {
          service: 'EcccHydrometric',
          operation: 'getStationsNear',
          status: response.status,
          code: 'UNUSABLE_BODY'
        });
        throw error;
      }

      if (page.truncated) {
        logger.warn('ECCC hydrometric station page exceeds the page limit', {
          service: 'EcccHydrometric',
          count: page.stations.length,
          limit: ECCC_STATION_PAGE_LIMIT,
          securityEvent: true
        });
      }
      return page;
    }, 'getStationsNear');
  }

  /**
   * Every active real-time station in the query box(es) for a radius,
   * **unfiltered by distance**. The radius filter and the count run at read
   * time (`selectNearestStations`). Slices merge by station number and the trim
   * flags are ORed (R1).
   */
  async getStationsNear(
    latitude: number,
    longitude: number,
    radiusKm: number
  ): Promise<EcccStationsResult> {
    const boxes = ecccBoundingBoxes(latitude, longitude, radiusKm);
    const pages = await Promise.all(boxes.map((bbox) => this.getStationPage(bbox)));

    const merged = new Map<string, EcccStation>();
    let truncated = false;
    for (const page of pages) {
      truncated = truncated || page.truncated;
      for (const station of page.stations) {
        if (!merged.has(station.stationNumber)) {
          merged.set(station.stationNumber, station);
        }
      }
    }
    return { stations: [...merged.values()], truncated };
  }

  /** The latest reading for one station, or `null` when it has none (cached). */
  private getLatestReading(stationNumber: string): Promise<EcccReading | null> {
    const cacheKey = Cache.generateKey('eccc', 'reading', stationNumber);

    return this.pull(cacheKey, CacheConfig.ttl.ecccReading, async () => {
      let response;
      try {
        response = await this.client.get<unknown>(`${this.baseUrl}/collections/hydrometric-realtime/items`, {
          params: {
            f: 'json',
            STATION_NUMBER: stationNumber,
            sortby: '-DATETIME',
            limit: 1
          }
        });
      } catch (error) {
        this.failRequest('getLatestReadings', error);
      }

      try {
        return parseEcccLatestReading(response.data, stationNumber);
      } catch (error) {
        logger.error('ECCC hydrometric request failed', undefined, {
          service: 'EcccHydrometric',
          operation: 'getLatestReadings',
          status: response.status,
          code: 'UNUSABLE_BODY'
        });
        throw error;
      }
    }, 'getLatestReadings');
  }

  /**
   * The latest reading per station, fanned out `ECCC_READING_FAN_OUT` at a time
   * in the order given. A rejection from any call rejects the whole request
   * (contract); a station with no reading maps to `null`.
   */
  async getLatestReadings(stationNumbers: readonly string[]): Promise<Map<string, EcccReading | null>> {
    const unique = [...new Set(stationNumbers)];
    const readings = new Map<string, EcccReading | null>();

    for (let i = 0; i < unique.length; i += ECCC_READING_FAN_OUT) {
      const chunk = unique.slice(i, i + ECCC_READING_FAN_OUT);
      const results = await Promise.all(chunk.map((number) => this.getLatestReading(number)));
      chunk.forEach((number, index) => readings.set(number, results[index]));
    }
    return readings;
  }
}
