/**
 * Service for the keyless ECCC (Environment and Climate Change Canada) MSC
 * GeoMet OGC API hydrometric collections: the national station list and the
 * latest real-time reading per station. It is the Canadian arm of
 * `get_river_conditions`: `auto` selects it for a point whose country resolves
 * to `ca`, and `source: "eccc"` forces it anywhere. There is no cross-fallback.
 *
 * **Contract, not garnish.** This is river-safety output. A failed station
 * call **propagates** with a fixed message, and so do the reading calls when no
 * station gives a reading. It never degrades to an empty list, because an empty
 * list reads as "no flooding here". One failed reading beside a good one is
 * handed on as `ECCC_UNREAD`, so the handler names that station. A reading call
 * that answers 200 with zero rows is different: that gauge has no current
 * reading, and the answer is a cached `null`.
 *
 * **Three-layer split.** This module fetches. `src/utils/ecccGauges.ts` parses,
 * selects and ages, and owns the constants this file imports. A parser throw
 * (unusable envelope, malformed page, unparsable stamp) happens inside the
 * fetcher, before anything is cached.
 *
 * **G6, G7 and G8.** The national list of active real-time stations is fetched
 * in one request and cached whole, parsed and unfiltered, under one key (the
 * SNOTEL pattern). The radius filter, the nearest selection and the count run
 * at read time over every station, so no box, page order or trim can hide the
 * nearest station. A list the upstream reports as incomplete carries no
 * stations, and the handler names none. A reading never enters the station
 * cache, and each reading has its own entry on the reading clock.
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
import { isAxiosLikeError, mapRequestFailure } from '../utils/fixedTextErrorMapper.js';
import {
  ECCC_READING_FAN_OUT,
  ECCC_STATION_LIST_LIMIT,
  ECCC_STATION_PROPERTIES,
  parseEcccLatestReading,
  parseEcccStations,
  ECCC_UNREAD,
  hasMeasurement,
  hasUsableReadingTime,
  type EcccReading,
  type EcccReadingResult,
  type EcccStationList
} from '../utils/ecccGauges.js';

/** The text of a 429, after which no further reading is asked for. */
const RATE_LIMITED = 'ECCC hydrometric rate limit exceeded';

/** Base URL for both collections this service reads. */
const ECCC_BASE_URL = 'https://api.weather.gc.ca';

/**
 * Transport-level body bound (decoded bytes). Measured live 2026-12-03: the
 * largest answer is the national station list with `properties=` cut to the
 * four parsed fields, 2,627 stations in 653,962 bytes (about 104 KB gzipped on
 * the wire); a latest-reading page is about 1.6 KB. 8 x 653,962 = 5,231,696,
 * rounded up to the next 256 KiB: 5,242,880 (5 MiB). A full
 * `ECCC_STATION_LIST_LIMIT` list at the measured 249 bytes a row would be about
 * 2.5 MB, inside the bound.
 */
export const ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES = 20 * 256 * 1024;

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
    return mapRequestFailure(error, {
      tooLarge: 'ECCC hydrometric response too large',
      status: (s) => {
        if (s === 429) {
          return RATE_LIMITED;
        }
        if (s >= 500) {
          return `ECCC hydrometric server error (status ${s})`;
        }
        return `ECCC hydrometric returned status ${s}`;
      },
      timedOut: 'ECCC hydrometric request timed out',
      connect: 'Unable to connect to the ECCC hydrometric API',
      unexpected: 'Unknown error occurred while contacting the ECCC hydrometric API',
    });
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
   * that throws writes nothing, so a failure is never cached, nor is a value that
   * `mayKeep` refuses.
   */
  private async pull<T>(
    cacheKey: string,
    ttlMs: number | ((value: T) => number),
    fetcher: () => Promise<T>,
    operation: string,
    mayKeep: (value: T) => boolean = () => true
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
          if (CacheConfig.enabled && mayKeep(value)) {
            this.cache.set(cacheKey, value, typeof ttlMs === 'function' ? ttlMs(value) : ttlMs);
          }
          return value;
        })(),
      () => this.failRequest(operation, budgetTimeoutError())
    );
  }

  /**
   * Every active real-time station in the network, in one request, parsed,
   * **unfiltered by distance** and cached whole (G6). The radius filter, the
   * nearest selection and the count run at read time (`selectNearestStations`).
   * An incomplete list is flagged, carries no stations (G8) and is logged. Rows
   * that could not be read are logged once per fetch, as a count with no row
   * content; the count is cached with the list, so every later answer has it.
   * Such a list is kept only as long as a reading, so that a corrected one is
   * seen soon and a missing station does not stay missing for a day.
   */
  getStations(): Promise<EcccStationList> {
    const cacheKey = Cache.generateKey('eccc', 'stations');

    const ttlFor = (list: EcccStationList): number =>
      (list.unreadableRows ?? 0) > 0 ? CacheConfig.ttl.ecccReading : CacheConfig.ttl.ecccStations;

    return this.pull(cacheKey, ttlFor, async () => {
      let response;
      try {
        response = await this.client.get<unknown>(`${this.baseUrl}/collections/hydrometric-stations/items`, {
          params: {
            f: 'json',
            STATUS_EN: 'Active',
            REAL_TIME: 1,
            properties: ECCC_STATION_PROPERTIES.join(','),
            limit: ECCC_STATION_LIST_LIMIT
          }
        });
      } catch (error) {
        this.failRequest('getStations', error);
      }

      let list: EcccStationList;
      try {
        // An empty body arrives as '' (G111) and is an unusable envelope here (G4).
        list = parseEcccStations(response.data);
      } catch (error) {
        logger.error('ECCC hydrometric request failed', undefined, {
          service: 'EcccHydrometric',
          operation: 'getStations',
          status: response.status,
          code: 'UNUSABLE_BODY'
        });
        throw error;
      }

      if (list.truncated) {
        logger.warn('ECCC hydrometric station list is incomplete', {
          service: 'EcccHydrometric',
          limit: ECCC_STATION_LIST_LIMIT,
          securityEvent: true
        });
      }
      if (list.unreadableRows !== undefined) {
        logger.warn('ECCC hydrometric station list contained unreadable rows', {
          service: 'EcccHydrometric',
          operation: 'getStations',
          unreadable: list.unreadableRows,
          securityEvent: true
        });
      }
      return list;
    }, 'getStations');
  }

  private readingKey(stationNumber: string): string {
    return Cache.generateKey('eccc', 'reading', stationNumber);
  }

  /**
   * The latest reading for one station, or `null` when it has none (cached). One too far ahead of the clock is not
   * kept: the report refuses it now, and from the cache it would turn into a current one a few minutes later.
   */
  private getLatestReading(stationNumber: string): Promise<EcccReading | null> {
    const cacheKey = this.readingKey(stationNumber);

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
    }, 'getLatestReadings', (reading) => reading === null || hasUsableReadingTime(reading.observedAt, new Date()));
  }

  /**
   * The latest reading per station, fanned out `ECCC_READING_FAN_OUT` at a time
   * in the order given. A station with no reading maps to `null`, one whose call
   * failed to `ECCC_UNREAD`. When a call failed and no station has a level or a
   * discharge, the first failure rejects the request (contract).
   *
   * After a chunk with no answer at all, or a 429, no more is asked: of the stations
   * that are left, those in the cache are given from there, and the others are
   * `ECCC_UNREAD` too.
   */
  async getLatestReadings(stationNumbers: readonly string[]): Promise<Map<string, EcccReadingResult>> {
    const unique = [...new Set(stationNumbers)];
    const readings = new Map<string, EcccReadingResult>(unique.map((number) => [number, ECCC_UNREAD]));
    const failures: unknown[] = [];

    for (let i = 0; i < unique.length; i += ECCC_READING_FAN_OUT) {
      const chunk = unique.slice(i, i + ECCC_READING_FAN_OUT);
      const results = await Promise.allSettled(chunk.map((number) => this.getLatestReading(number)));
      const failed: unknown[] = [];
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          readings.set(chunk[index], result.value);
        } else {
          failed.push(result.reason);
        }
      });
      failures.push(...failed);
      if (failed.length === chunk.length || failed.some((error) => error instanceof Error && error.message === RATE_LIMITED)) {
        for (const number of CacheConfig.enabled ? unique.slice(i + ECCC_READING_FAN_OUT) : []) {
          const cached = this.cache.get(this.readingKey(number)) as EcccReading | null | undefined;
          if (cached !== undefined) readings.set(number, cached);
        }
        break;
      }
    }
    if (failures.length > 0 && ![...readings.values()].some(hasMeasurement)) {
      throw failures[0];
    }
    return readings;
  }
}
