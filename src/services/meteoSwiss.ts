/**
 * Service for the keyless MeteoSwiss open data (OGD, automatic stations): the station list, the
 * data inventory and one station's daily file for one period. The two lists have a second user, the
 * current values of `meteoSwissCurrent.ts`, on the same instance and cache. Everything is semicolon CSV in
 * Windows-1252 bytes; one daily file holds the high, the low and the precipitation.
 *
 * **Garnish, not contract.** The measured days are an addition to the primary answer, so a failure
 * here never fails the tool call. This service throws a fixed message and logs once; the section
 * decides to omit itself. No retry, a 429 included, and no circuit breaker.
 *
 * **Three-layer split.** This module fetches. `src/utils/meteoSwissObserved.ts` parses the bodies,
 * owns the constants and the unusable-body text, and does the selection. The parse runs outside the
 * request's `try` and before the cache write, so an unusable answer is never cached.
 *
 * **No "no such file" answer.** Unlike SMHI, a 403 or a 404 here is a failure like any other: it is
 * logged, thrown with a fixed text and never cached (a station that opened this year has no
 * `historical` file until the rewrite, and that must not be remembered).
 *
 * **Cache.** The two lists and the files have one cache each. The file cache has a fixed size, not
 * `CACHE_MAX_SIZE`, because a parsed file is up to a few hundred KB. Reads and writes both follow
 * `CacheConfig.enabled`.
 *
 * Every request asks for bytes (`arraybuffer`): axios would otherwise decode them as UTF-8 and
 * spoil the station names. No message or log argument carries a station, a URL, the host or a
 * coordinate; logs carry `{ service, product, status, code }` only.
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
  METEOSWISS_MAX_FILES,
  METEOSWISS_MAX_RESPONSE_BYTES,
  METEOSWISS_RATE_LIMITED_MESSAGE,
  METEOSWISS_UNUSABLE_MESSAGE,
  parseMeteoSwissFile,
  parseMeteoSwissInventory,
  parseMeteoSwissStations,
  type MeteoSwissFile,
  type MeteoSwissInventory,
  type MeteoSwissPeriod,
  type MeteoSwissStation
} from '../utils/meteoSwissObserved.js';

/** Base URL of the MeteoSwiss automatic-station open data. */
const METEOSWISS_BASE_URL = 'https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const METEOSWISS_REQUEST_TIMEOUT_MS = 6_000;

const CONNECT_MESSAGE = 'Unable to connect to the MeteoSwiss service';

/** A code goes into a URL and a cache key, so it is checked before any request (G5). */
const CODE_PATTERN = /^[A-Z0-9]{3}$/;

/** A 200 answer: the body and its status. */
interface MeteoSwissAnswer {
  data: unknown;
  status: number;
}

export interface MeteoSwissServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class MeteoSwissService {
  private client: AxiosInstance;
  /** The parsed station list and the parsed inventory, under their own keys. */
  private listCache: Cache<unknown>;
  private fileCache: Cache<MeteoSwissFile>;
  private baseUrl: string;
  /** Concurrent same-key pulls join one promise through `sharedPull` only. */
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: MeteoSwissServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, METEOSWISS_REQUEST_TIMEOUT_MS),
      baseUrl = METEOSWISS_BASE_URL
    } = config;

    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.listCache = new Cache(CacheConfig.maxSize);
    this.fileCache = new Cache(METEOSWISS_MAX_FILES);

    this.client = axios.create({
      timeout,
      headers: {
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: METEOSWISS_MAX_RESPONSE_BYTES,
      maxBodyLength: METEOSWISS_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never a URL, a body or a raw axios error. */
  private toMeteoSwissError(error: unknown): Error {
    return mapRequestFailure(error, {
      tooLarge: 'MeteoSwiss response too large',
      status: (s) => {
        if (s === 429) {
          return METEOSWISS_RATE_LIMITED_MESSAGE;
        }
        if (s >= 500) {
          return `MeteoSwiss server error (status ${s})`;
        }
        return `MeteoSwiss returned status ${s}`;
      },
      timedOut: 'MeteoSwiss request timed out',
      connect: CONNECT_MESSAGE,
      unexpected: 'Unknown error occurred while contacting the MeteoSwiss service'
    });
  }

  /** Log a failure once with status and code only, and mark the thrown error as logged. */
  private fail(product: string, status: number | undefined, code: string | undefined, mapped: Error): never {
    logger.warn('MeteoSwiss request failed', { service: 'MeteoSwiss', product, status, code });
    markLogged(mapped);
    throw mapped;
  }

  private failRequest(product: string, error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    if (failure?.response && isRefusedTunnel(failure.response)) {
      // A proxy's refusal says nothing about MeteoSwiss (G266): a connection failure, with no status.
      return this.fail(product, undefined, 'PROXY_REFUSED', new Error(CONNECT_MESSAGE));
    }
    return this.fail(product, failure?.response?.status, failure?.code, this.toMeteoSwissError(error));
  }

  /** A 200 answer that is not a usable body. Logged once, never cached. */
  private failUnusable(product: string, status: number | undefined): never {
    return this.fail(product, status, 'UNUSABLE_BODY', new Error(METEOSWISS_UNUSABLE_MESSAGE));
  }

  /** One GET for bytes. Every failure, a 403 and a 404 included, throws. */
  private async request(product: string, url: string): Promise<MeteoSwissAnswer> {
    try {
      const response = await this.client.get<unknown>(url, {
        headers: { Accept: 'text/csv, text/plain;q=0.9' },
        responseType: 'arraybuffer'
      });
      return { data: response.data, status: response.status };
    } catch (error) {
      return this.failRequest(product, error);
    }
  }

  /** One list, parsed and cached under its own key. A failure is not cached. */
  private getList<T>(
    kind: 'stations' | 'inventory',
    path: string,
    parse: (body: unknown) => T
  ): Promise<T> {
    const entry = Cache.generateKey('meteoswiss-list', kind);

    const cached = CacheConfig.enabled ? this.listCache.get(entry) : undefined;
    if (cached !== undefined) {
      return Promise.resolve(cached as T);
    }

    return sharedPull(
      this.inFlight,
      entry,
      async () => {
        const answer = await this.request(kind, `${this.baseUrl}/${path}`);
        // The parse sits outside the request's try, so it is never mapped as a transport failure.
        let parsed: T;
        try {
          parsed = parse(answer.data);
        } catch {
          return this.failUnusable(kind, answer.status);
        }
        if (CacheConfig.enabled) {
          this.listCache.set(entry, parsed, CacheConfig.ttl.meteoSwissLists);
        }
        return parsed;
      },
      () => this.failRequest(kind, budgetTimeoutError())
    );
  }

  /** The usable stations of the national list, parsed. */
  getStations(): Promise<MeteoSwissStation[]> {
    return this.getList('stations', 'ogd-smn_meta_stations.csv', parseMeteoSwissStations);
  }

  /** The data inventory of the owner's stations, parsed. */
  getInventory(): Promise<MeteoSwissInventory> {
    return this.getList('inventory', 'ogd-smn_meta_datainventory.csv', parseMeteoSwissInventory);
  }

  /**
   * One station's daily file for one period, parsed. With `cachedOnly`, for a caller that has met a 429,
   * no request is sent: a file that is not in the cache rejects with the text of the 429, marked as
   * logged because the refusal itself was.
   */
  getFile(code: string, period: MeteoSwissPeriod, cachedOnly = false): Promise<MeteoSwissFile> {
    if (typeof code !== 'string' || !CODE_PATTERN.test(code) || (period !== 'historical' && period !== 'recent')) {
      return Promise.reject(new Error(METEOSWISS_UNUSABLE_MESSAGE));
    }
    // Three capital letters or digits and a fixed word: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('meteoswiss-file', code, period);

    const cached = CacheConfig.enabled ? this.fileCache.get(entry) : undefined;
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }

    if (cachedOnly) {
      const refused = new Error(METEOSWISS_RATE_LIMITED_MESSAGE);
      markLogged(refused);
      return Promise.reject(refused);
    }

    const lower = code.toLowerCase();
    return sharedPull(
      this.inFlight,
      entry,
      async () => {
        const answer = await this.request(period, `${this.baseUrl}/${lower}/ogd-smn_${lower}_d_${period}.csv`);
        let file: MeteoSwissFile;
        try {
          file = parseMeteoSwissFile(answer.data, code);
        } catch {
          return this.failUnusable(period, answer.status);
        }
        if (CacheConfig.enabled) {
          this.fileCache.set(
            entry,
            file,
            period === 'historical' ? CacheConfig.ttl.meteoSwissHistorical : CacheConfig.ttl.meteoSwissRecent
          );
        }
        return file;
      },
      () => this.failRequest(period, budgetTimeoutError())
    );
  }
}
