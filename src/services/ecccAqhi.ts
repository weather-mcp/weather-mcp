/**
 * Service for the keyless ECCC (Environment and Climate Change Canada) MSC
 * GeoMet OGC API Air Quality Health Index collections: the community list, the
 * latest observation per community and the latest period forecast per community.
 * It feeds the `## Air Quality Health Index (Canada)` section of
 * `get_air_quality`.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so
 * a failure here never fails the tool call. This service still throws a fixed
 * message and logs once; the section decides to omit itself.
 *
 * **Three-layer split.** This module fetches. `src/utils/ecccAqhi.ts` parses,
 * selects and classifies, and owns the constants and the unusable-response text
 * this file imports. A validation throw happens inside the fetcher, before
 * anything is cached (a malformed body is never cached).
 *
 * **G6, G7.** The community list is cached parsed and unfiltered under one key;
 * the radius filter and the nearest pick run at read time. An observation or a
 * forecast is cached as the validated raw body, so the age classification (fresh
 * or stale) runs at read time against the clock and is never frozen into an
 * entry. An honest empty page (zero features, no contradicting count) is a valid
 * body and is cached; a thrown failure never is.
 *
 * **No retries, no spacer.** A retry would add latency to a failure. Errors are
 * plain fixed-message `Error`s, never `ApiError` (`ApiServiceName` is a closed
 * union). No message or log argument carries a URL, a coordinate, a community
 * name or a raw axios error; logs carry `{ status, code }` only.
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { markLogged } from '../utils/loggedFailure.js';
import { getUserAgent } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import {
  AQHI_STATION_LIST_LIMIT,
  AQHI_UNUSABLE_MESSAGE,
  assertAqhiCommunityEnvelope,
  assertAqhiObservationBody,
  assertAqhiForecastBody,
  parseAqhiStations,
  type AqhiCommunity
} from '../utils/ecccAqhi.js';

/** Base URL for the three collections this service reads (same host as the hydrometric client). */
const ECCC_BASE_URL = 'https://api.weather.gc.ca';

/**
 * Transport-level body bound (decoded bytes). The largest answer is the community
 * list with `properties=` cut to two fields: 23,768 bytes live (134 communities).
 * 8 x 23,768 = 190,144, rounded up to the next 256 KiB step: 262,144.
 */
export const ECCC_AQHI_MAX_RESPONSE_BYTES = 256 * 1024;

/**
 * Per-request cap. A stated failure, not a correctness bound: the section's own
 * wait is the real bound. Measured worst cold latency is far below it.
 */
export const ECCC_AQHI_REQUEST_TIMEOUT_MS = 5_000;

/** Minimal structural shape of an axios-style error, checked without `any`. */
interface AxiosLikeError {
  response?: { status: number };
  code?: string;
  message?: string;
}

/** Structural guard rather than `axios.isAxiosError`: unit tests mock axios down to `default.create`. */
function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

export interface EcccAqhiServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

/** The parsed, unfiltered community list and the count of rows dropped as malformed. */
export interface AqhiStationList {
  stations: AqhiCommunity[];
  dropped: number;
}

export class EcccAqhiService {
  private client: AxiosInstance;
  private cache: Cache<unknown>;
  private baseUrl: string;
  /** Concurrent same-key pulls join one promise through `sharedPull` only (G185). */
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: EcccAqhiServiceConfig = {}) {
    const { timeout = ECCC_AQHI_REQUEST_TIMEOUT_MS, baseUrl = ECCC_BASE_URL } = config;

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
      maxContentLength: ECCC_AQHI_MAX_RESPONSE_BYTES,
      maxBodyLength: ECCC_AQHI_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never a URL, a body or a raw axios error. */
  private toAqhiError(error: unknown): Error {
    if (isAxiosLikeError(error)) {
      // Before the `response` branch: an oversize rejection carries no `response`.
      if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
        return new Error('ECCC AQHI response too large');
      }

      if (error.response) {
        const status = error.response.status;
        if (status === 429) {
          return new Error('ECCC AQHI rate limit exceeded');
        }
        if (status >= 500) {
          return new Error(`ECCC AQHI server error (status ${status})`);
        }
        return new Error(`ECCC AQHI returned status ${status}`);
      }

      // Timeouts first and separately; the shared connection set excludes them (G138).
      if (
        error.code === 'ECONNABORTED' ||
        error.code === 'ETIMEDOUT' ||
        error.code === 'ERR_CANCELED'
      ) {
        return new Error('ECCC AQHI request timed out');
      }

      if (isConnectionFailureCode(error.code)) {
        return new Error('Unable to connect to the ECCC AQHI API');
      }
    }

    return new Error('Unknown error occurred while contacting the ECCC AQHI API');
  }

  /** Log a failure once with status and code only, and mark the thrown error as logged. */
  private fail(operation: string, error: unknown, mapped: Error, codeOverride?: string): never {
    const status = isAxiosLikeError(error) ? error.response?.status : undefined;
    const code = codeOverride ?? (isAxiosLikeError(error) ? error.code : undefined);
    logger.warn('ECCC AQHI request failed', {
      service: 'EcccAqhi',
      operation,
      status,
      code
    });
    markLogged(mapped);
    throw mapped;
  }

  private failRequest(operation: string, error: unknown): never {
    return this.fail(operation, error, this.toAqhiError(error));
  }

  /** A 200 answer that is not a usable body. Logged once, never cached. */
  private failUnusable(operation: string, status: number | undefined): never {
    return this.fail(operation, { response: status === undefined ? undefined : { status } }, new Error(AQHI_UNUSABLE_MESSAGE), 'UNUSABLE_BODY');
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

  /**
   * Every AQHI community in the network, in one request, parsed and
   * **unfiltered by distance**, cached whole (G6). Rows dropped as malformed are
   * counted and warned once per fetch.
   */
  getStations(): Promise<AqhiStationList> {
    const cacheKey = Cache.generateKey('eccc-aqhi', 'stations');

    return this.pull(cacheKey, CacheConfig.ttl.aqhiStations, async () => {
      let response;
      try {
        response = await this.client.get<unknown>(`${this.baseUrl}/collections/aqhi-stations/items`, {
          params: {
            f: 'json',
            limit: AQHI_STATION_LIST_LIMIT,
            properties: 'location_id,location_name_en'
          }
        });
      } catch (error) {
        this.failRequest('getStations', error);
      }

      let list: AqhiStationList;
      try {
        // An empty body arrives as '' (G111) and is unusable here.
        list = parseAqhiStations(response.data);
      } catch {
        this.failUnusable('getStations', response.status);
      }

      if (list.dropped > 0) {
        logger.warn('ECCC AQHI station list had malformed rows', {
          service: 'EcccAqhi',
          dropped: list.dropped,
          securityEvent: true
        });
      }
      return list;
    }, 'getStations');
  }

  /**
   * One community-scoped request: fetch, validate the envelope before the cache
   * write, return the raw validated body. A zero-feature page with no
   * contradicting count is an honest empty and is returned (and cached).
   */
  private communityPull(
    cacheKey: string,
    ttlMs: number,
    path: string,
    params: Record<string, unknown>,
    operation: string,
    locationId: string,
    assertBody: (body: unknown, locationId: string) => void
  ): Promise<unknown> {
    return this.pull<unknown>(cacheKey, ttlMs, async () => {
      let response;
      try {
        response = await this.client.get<unknown>(`${this.baseUrl}${path}`, { params });
      } catch (error) {
        this.failRequest(operation, error);
      }

      try {
        assertAqhiCommunityEnvelope(response.data);
        // Structural validation before the cache write (G7); age is judged at read time.
        assertBody(response.data, locationId);
      } catch {
        this.failUnusable(operation, response.status);
      }
      return response.data;
    }, operation);
  }

  /** The latest observation page for one community (validated raw body; classify at read time). */
  getLatestObservation(locationId: string): Promise<unknown> {
    return this.communityPull(
      Cache.generateKey('eccc-aqhi', 'observation', locationId),
      CacheConfig.ttl.aqhiObservation,
      '/collections/aqhi-observations-realtime/items',
      { f: 'json', location_id: locationId, latest: true },
      'getLatestObservation',
      locationId,
      assertAqhiObservationBody
    );
  }

  /**
   * The latest period-forecast page for one community. No `properties=`: the
   * upstream answers 400 on the nested object.
   */
  getLatestPeriodForecast(locationId: string): Promise<unknown> {
    return this.communityPull(
      Cache.generateKey('eccc-aqhi', 'forecast', locationId),
      CacheConfig.ttl.aqhiForecast,
      '/collections/aqhi-forecasts-realtime/items',
      {
        f: 'json',
        location_id: locationId,
        aqhi_type: 'AQHI-Forecast-Period',
        sortby: '-publication_datetime',
        limit: 1
      },
      'getLatestPeriodForecast',
      locationId,
      assertAqhiForecastBody
    );
  }
}
