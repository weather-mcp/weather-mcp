/**
 * Service for the keyless PEGELONLINE river gauge list (German Federal Waterways and Shipping
 * Administration, WSV): the stations near one 2 dp point with their current readings, one JSON
 * request.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure
 * here never fails the tool call. This service throws a fixed message and logs once; the
 * section decides to omit itself. No retry.
 *
 * **Three-layer split.** This module fetches. `src/utils/pegelGauges.ts` builds the request
 * parameters, parses the body and owns the constants and the unusable-response text. The parse
 * runs before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** Every parsed list is cached, an empty list included (a point with no gauge is a
 * real answer). Reads and writes both follow `CacheConfig.enabled`. A failure is never cached.
 * Ages are computed at read time from the stored instants.
 *
 * No message or log argument carries a URL, a coordinate or a station name; logs carry
 * `{ status, code }` only.
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { markLogged } from '../utils/loggedFailure.js';
import { getUserAgent } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isAxiosLikeError, mapRequestFailure } from '../utils/fixedTextErrorMapper.js';
import {
  PEGEL_MAX_RESPONSE_BYTES,
  PEGEL_UNUSABLE_MESSAGE,
  parsePegelStations,
  pegelPoint,
  pegelRequestParams,
  type PegelStation
} from '../utils/pegelGauges.js';

/** Base URL of the PEGELONLINE REST API. */
const PEGEL_BASE_URL = 'https://www.pegelonline.wsv.de';

/** The station list path on that host. */
const PEGEL_PATH = '/webservices/rest-api/v2/stations.json';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const PEGEL_REQUEST_TIMEOUT_MS = 5_000;

export interface PegelonlineServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class PegelonlineService {
  private client: AxiosInstance;
  private cache: Cache<PegelStation[]>;
  private baseUrl: string;
  /** Concurrent same-key pulls join one promise through `sharedPull` only. */
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: PegelonlineServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, PEGEL_REQUEST_TIMEOUT_MS),
      baseUrl = PEGEL_BASE_URL
    } = config;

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
      maxContentLength: PEGEL_MAX_RESPONSE_BYTES,
      maxBodyLength: PEGEL_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never a URL, a body or a raw axios error. */
  private toPegelError(error: unknown): Error {
    return mapRequestFailure(error, {
      tooLarge: 'PEGELONLINE response too large',
      status: (s) => {
        if (s === 429) {
          return 'PEGELONLINE rate limit exceeded';
        }
        if (s >= 500) {
          return `PEGELONLINE server error (status ${s})`;
        }
        return `PEGELONLINE returned status ${s}`;
      },
      timedOut: 'PEGELONLINE request timed out',
      connect: 'Unable to connect to the PEGELONLINE service',
      unexpected: 'Unknown error occurred while contacting the PEGELONLINE service'
    });
  }

  /** Log a failure once with status and code only, and mark the thrown error as logged. */
  private fail(operation: string, error: unknown, mapped: Error, codeOverride?: string): never {
    const status = isAxiosLikeError(error) ? error.response?.status : undefined;
    const code = codeOverride ?? (isAxiosLikeError(error) ? error.code : undefined);
    logger.warn('PEGELONLINE request failed', {
      service: 'PEGELONLINE',
      operation,
      status,
      code
    });
    markLogged(mapped);
    throw mapped;
  }

  private failRequest(operation: string, error: unknown): never {
    return this.fail(operation, error, this.toPegelError(error));
  }

  /** A 200 answer that is not a usable station list. Logged once, never cached. */
  private failUnusable(operation: string, status: number | undefined): never {
    return this.fail(
      operation,
      { response: status === undefined ? undefined : { status } },
      new Error(PEGEL_UNUSABLE_MESSAGE),
      'UNUSABLE_BODY'
    );
  }

  private async request(latitude: number, longitude: number): Promise<PegelStation[]> {
    const point = pegelPoint(latitude, longitude);
    let response;
    try {
      response = await this.client.get<unknown>(`${this.baseUrl}${PEGEL_PATH}`, {
        params: pegelRequestParams(point)
      });
    } catch (error) {
      this.failRequest('getStationsNear', error);
    }

    // The parse sits outside the request's try, so it is never mapped as a transport failure.
    // An empty body arrives as '' (G111) and is refused by the parser.
    let stations: PegelStation[];
    try {
      stations = parsePegelStations(response.data);
    } catch {
      this.failUnusable('getStationsNear', response.status);
    }
    return stations;
  }

  /**
   * The stations within the request radius of one point (2 dp), with their readings as the
   * upstream published them. Every parsed list is cached, `[]` included; a failure is not.
   */
  async getStationsNear(latitude: number, longitude: number): Promise<PegelStation[]> {
    const point = pegelPoint(latitude, longitude);
    // The parts are two numbers: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('pegelonline', 'stations', point.latitude, point.longitude);

    const cached = CacheConfig.enabled ? this.cache.get(entry) : undefined;
    if (cached !== undefined) {
      return cached;
    }

    return sharedPull(
      this.inFlight,
      entry,
      async () => {
        const stations = await this.request(latitude, longitude);
        if (CacheConfig.enabled) {
          this.cache.set(entry, stations, CacheConfig.ttl.pegelGauges);
        }
        return stations;
      },
      () => this.failRequest('getStationsNear', budgetTimeoutError())
    );
  }
}
