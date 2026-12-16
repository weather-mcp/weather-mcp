/**
 * Service for the keyless SMHI open data: the station list of one parameter, and one station's
 * daily file for one period. The lists are JSON and the files are semicolon CSV text.
 *
 * **Garnish, not contract.** The measured days are an addition to the primary answer, so a failure
 * here never fails the tool call. This service throws a fixed message and logs once; the section
 * decides to omit itself. No retry, a 429 included, and no circuit breaker.
 *
 * **Three-layer split.** This module fetches. `src/utils/smhiObserved.ts` parses both bodies, owns
 * the constants and the unusable-body text, and does the selection. The parse runs outside the
 * request's `try` and before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** The lists and the files have one cache each. The file cache has a fixed size, not
 * `CACHE_MAX_SIZE`, because a parsed file is a few hundred KB. A 404 on a file means that SMHI has
 * no such file, and it is cached as `null` on the file's own entry. A 404 on a list is a failure.
 * A failure is never cached. Reads and writes both follow `CacheConfig.enabled`.
 *
 * No message or log argument carries a station, a URL, the host or a coordinate; logs carry
 * `{ service, product, status, code }` only.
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
import { isRefusedTunnel } from '../utils/circuitBreaker.js';
import {
  SMHI_MAX_FILES,
  SMHI_MAX_RESPONSE_BYTES,
  SMHI_PARAMETERS,
  SMHI_UNUSABLE_MESSAGE,
  parseSmhiFile,
  parseSmhiStationList,
  type SmhiElement,
  type SmhiFile,
  type SmhiPeriod,
  type SmhiStation
} from '../utils/smhiObserved.js';

/** Base URL of the SMHI meteorological observations API. */
const SMHI_BASE_URL = 'https://opendata-download-metobs.smhi.se/api/version/latest/';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const SMHI_REQUEST_TIMEOUT_MS = 6_000;

/** The elements that have a station list. The low shares the high's stations. */
export type SmhiListElement = 'high' | 'precip';

const CONNECT_MESSAGE = 'Unable to connect to the SMHI service';

/** A 200 answer: the body and its status. */
interface SmhiAnswer {
  data: unknown;
  status: number;
}

export interface SmhiServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class SmhiService {
  private client: AxiosInstance;
  private stationCache: Cache<SmhiStation[]>;
  /** A 404 is `null`: SMHI has no such file. */
  private fileCache: Cache<SmhiFile | null>;
  private baseUrl: string;
  /** Concurrent same-key pulls join one promise through `sharedPull` only. */
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: SmhiServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, SMHI_REQUEST_TIMEOUT_MS),
      baseUrl = SMHI_BASE_URL
    } = config;

    this.baseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    this.stationCache = new Cache(CacheConfig.maxSize);
    this.fileCache = new Cache(SMHI_MAX_FILES);

    this.client = axios.create({
      timeout,
      headers: {
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: SMHI_MAX_RESPONSE_BYTES,
      maxBodyLength: SMHI_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never a URL, a body or a raw axios error. */
  private toSmhiError(error: unknown): Error {
    return mapRequestFailure(error, {
      tooLarge: 'SMHI response too large',
      status: (s) => {
        if (s === 429) {
          return 'SMHI rate limit exceeded';
        }
        if (s >= 500) {
          return `SMHI server error (status ${s})`;
        }
        return `SMHI returned status ${s}`;
      },
      timedOut: 'SMHI request timed out',
      connect: CONNECT_MESSAGE,
      unexpected: 'Unknown error occurred while contacting the SMHI service'
    });
  }

  /** Log a failure once with status and code only, and mark the thrown error as logged. */
  private fail(product: string, status: number | undefined, code: string | undefined, mapped: Error): never {
    logger.warn('SMHI request failed', { service: 'SMHI', product, status, code });
    markLogged(mapped);
    throw mapped;
  }

  private failRequest(product: string, error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    if (failure?.response && isRefusedTunnel(failure.response)) {
      // A proxy's refusal says nothing about SMHI (G266): a connection failure, with no status.
      return this.fail(product, undefined, 'PROXY_REFUSED', new Error(CONNECT_MESSAGE));
    }
    return this.fail(product, failure?.response?.status, failure?.code, this.toSmhiError(error));
  }

  /** A 200 answer that is not a usable body. Logged once, never cached. */
  private failUnusable(product: string, status: number | undefined): never {
    return this.fail(product, status, 'UNUSABLE_BODY', new Error(SMHI_UNUSABLE_MESSAGE));
  }

  /**
   * One GET. A real 404 answers `null` when the caller allows it; every other failure throws.
   * The refused-tunnel test comes before the 404 test, because a proxy can refuse with a 404.
   */
  private async request(product: string, path: string, kind: 'json'): Promise<SmhiAnswer>;
  private async request(product: string, path: string, kind: 'text'): Promise<SmhiAnswer | null>;
  private async request(product: string, path: string, kind: 'json' | 'text'): Promise<SmhiAnswer | null> {
    try {
      const response = await this.client.get<unknown>(`${this.baseUrl}${path}`, {
        headers: { Accept: kind === 'json' ? 'application/json' : 'text/csv, text/plain;q=0.9' },
        ...(kind === 'text' ? { responseType: 'text' as const } : {})
      });
      return { data: response.data, status: response.status };
    } catch (error) {
      const response = isAxiosLikeError(error) ? error.response : undefined;
      if (kind === 'text' && response && !isRefusedTunnel(response) && response.status === 404) {
        return null;
      }
      return this.failRequest(product, error);
    }
  }

  /** The usable stations of one parameter, parsed. Cached; a failure is not. */
  getStations(element: SmhiListElement): Promise<SmhiStation[]> {
    const parameter = SMHI_PARAMETERS[element];
    const entry = Cache.generateKey('smhi-stations', parameter);
    const product = `stations-${element}`;

    const cached = CacheConfig.enabled ? this.stationCache.get(entry) : undefined;
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }

    return sharedPull(
      this.inFlight,
      entry,
      async () => {
        const answer = await this.request(product, `parameter/${parameter}.json`, 'json');
        // The parse sits outside the request's try, so it is never mapped as a transport failure.
        let stations: SmhiStation[];
        try {
          stations = parseSmhiStationList(answer.data);
        } catch {
          return this.failUnusable(product, answer.status);
        }
        if (CacheConfig.enabled) {
          this.stationCache.set(entry, stations, CacheConfig.ttl.smhiStations);
        }
        return stations;
      },
      () => this.failRequest(product, budgetTimeoutError())
    );
  }

  /** One station's file for one period, parsed, or `null` when SMHI has no such file (a 404). */
  getFile(element: SmhiElement, stationId: number, period: SmhiPeriod): Promise<SmhiFile | null> {
    const parameter = SMHI_PARAMETERS[element];
    const product = `${element}-${period === 'corrected-archive' ? 'archive' : 'recent'}`;
    if (!Number.isSafeInteger(stationId) || stationId <= 0) {
      return Promise.reject(new Error(SMHI_UNUSABLE_MESSAGE));
    }
    // Numbers and fixed words only: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('smhi-file', parameter, stationId, period);

    const cached = CacheConfig.enabled ? this.fileCache.get(entry) : undefined;
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }

    return sharedPull(
      this.inFlight,
      entry,
      async () => {
        const answer = await this.request(
          product,
          `parameter/${parameter}/station/${stationId}/period/${period}/data.csv`,
          'text'
        );
        let file: SmhiFile | null = null;
        if (answer !== null) {
          try {
            file = parseSmhiFile(answer.data, element, stationId);
          } catch {
            return this.failUnusable(product, answer.status);
          }
        }
        if (CacheConfig.enabled) {
          this.fileCache.set(
            entry,
            file,
            period === 'corrected-archive' ? CacheConfig.ttl.smhiArchive : CacheConfig.ttl.smhiRecent
          );
        }
        return file;
      },
      () => this.failRequest(product, budgetTimeoutError())
    );
  }
}
