/**
 * Service for the keyless NEA Singapore real-time readings on data.gov.sg: WBGT (heat stress),
 * rainfall, air temperature and relative humidity, and the regional 24-hour PSI and one-hour
 * PM2.5. Each product is one national JSON file.
 *
 * **Garnish, not contract.** The readings are an addition to the primary answer, so a failure
 * here never fails the tool call. This service throws a fixed message and logs once; the
 * section decides to omit itself. No retry, a 429 included.
 *
 * **Three-layer split.** This module fetches. `src/utils/singaporeReadings.ts` parses each file,
 * owns the constants and the unusable-response text, and does the selection;
 * `src/utils/singaporeAirQuality.ts` does the same for the PSI and PM2.5 files. One generic pull
 * serves all six files, so the request, error text, log line, cache gate and single-flight map are
 * one code path. The parse runs before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** One parsed national file per product, each under its own key. The file keeps the
 * instant of its newest record and no age or choice (age and selection are computed at read
 * time from the caller's clock). Reads and writes both follow `CacheConfig.enabled`. A failure
 * is never cached. No coordinate reaches this file and no date is sent. The PSI and PM2.5 files
 * are published hourly, but an item can appear at any minute after the hour, so they share the
 * 5-minute entry rather than an hourly one.
 *
 * No message or log argument carries a URL, the host, a station name or a region; logs carry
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
import {
  parseNeaRegionFile,
  type NeaAirProduct,
  type NeaRegionFeed
} from '../utils/singaporeAirQuality.js';
import {
  NEA_MAX_RESPONSE_BYTES,
  NEA_UNUSABLE_MESSAGE,
  parseNeaStationFeed,
  parseNeaWbgt,
  type NeaFeed,
  type NeaProduct
} from '../utils/singaporeReadings.js';

/** Base URL of the data.gov.sg real-time API. */
const NEA_BASE_URL = 'https://api-open.data.gov.sg';

/** The path prefix of every real-time dataset on that host. */
const NEA_PATH_PREFIX = '/v2/real-time/api/';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const NEA_REQUEST_TIMEOUT_MS = 5_000;

/** Every file this service reads: the four station products and the two regional air products. */
type NeaFile = NeaProduct | NeaAirProduct;

/** The dataset path and query for each file. */
const NEA_ENDPOINTS: Record<NeaFile, { path: string; params?: Record<string, string> }> = {
  wbgt: { path: 'weather', params: { api: 'wbgt' } },
  rainfall: { path: 'rainfall' },
  temperature: { path: 'air-temperature' },
  humidity: { path: 'relative-humidity' },
  psi: { path: 'psi' },
  pm25: { path: 'pm25' }
};

export interface NeaSingaporeServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class NeaSingaporeService {
  private client: AxiosInstance;
  private cache: Cache<NeaFeed>;
  /** The regional PSI and PM2.5 files, in their own typed cache so nothing is cast. */
  private regionCache: Cache<NeaRegionFeed>;
  private baseUrl: string;
  /** Concurrent same-key pulls join one promise through `sharedPull` only. */
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: NeaSingaporeServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, NEA_REQUEST_TIMEOUT_MS),
      baseUrl = NEA_BASE_URL
    } = config;

    this.baseUrl = baseUrl;
    this.cache = new Cache(CacheConfig.maxSize);
    this.regionCache = new Cache(CacheConfig.maxSize);

    this.client = axios.create({
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: NEA_MAX_RESPONSE_BYTES,
      maxBodyLength: NEA_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never a URL, a body or a raw axios error. */
  private toNeaError(error: unknown): Error {
    return mapRequestFailure(error, {
      tooLarge: 'NEA Singapore response too large',
      status: (s) => {
        if (s === 429) {
          return 'NEA Singapore rate limit exceeded';
        }
        if (s >= 500) {
          return `NEA Singapore server error (status ${s})`;
        }
        return `NEA Singapore returned status ${s}`;
      },
      timedOut: 'NEA Singapore request timed out',
      connect: 'Unable to connect to the NEA Singapore service',
      unexpected: 'Unknown error occurred while contacting the NEA Singapore service'
    });
  }

  /** Log a failure once with status and code only, and mark the thrown error as logged. */
  private fail(product: NeaFile, error: unknown, mapped: Error, codeOverride?: string): never {
    const status = isAxiosLikeError(error) ? error.response?.status : undefined;
    const code = codeOverride ?? (isAxiosLikeError(error) ? error.code : undefined);
    logger.warn('NEA Singapore request failed', {
      service: 'NEA',
      product,
      status,
      code
    });
    markLogged(mapped);
    throw mapped;
  }

  private failRequest(product: NeaFile, error: unknown): never {
    return this.fail(product, error, this.toNeaError(error));
  }

  /** A 200 answer that is not a usable file. Logged once, never cached. */
  private failUnusable(product: NeaFile, status: number | undefined): never {
    return this.fail(
      product,
      { response: status === undefined ? undefined : { status } },
      new Error(NEA_UNUSABLE_MESSAGE),
      'UNUSABLE_BODY'
    );
  }

  private async request<T>(product: NeaFile, parse: (body: unknown) => T): Promise<T> {
    const endpoint = NEA_ENDPOINTS[product];
    let response;
    try {
      response = await this.client.get<unknown>(`${this.baseUrl}${NEA_PATH_PREFIX}${endpoint.path}`, {
        ...(endpoint.params ? { params: endpoint.params } : {})
      });
    } catch (error) {
      this.failRequest(product, error);
    }

    // The parse sits outside the request's try, so it is never mapped as a transport failure.
    // An empty body arrives as '' (G111) and is refused by the parser.
    let parsed: T;
    try {
      parsed = parse(response.data);
    } catch {
      this.failUnusable(product, response.status);
    }
    return parsed;
  }

  /** One file, parsed. Cached under its own key in `cache`; a failure is not. */
  private async pull<T>(product: NeaFile, cache: Cache<T>, parse: (body: unknown) => T): Promise<T> {
    // Both parts are fixed words: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('nea-singapore', product);

    const cached = CacheConfig.enabled ? cache.get(entry) : undefined;
    if (cached !== undefined) {
      return cached;
    }

    return sharedPull(
      this.inFlight,
      entry,
      async () => {
        const parsed = await this.request(product, parse);
        if (CacheConfig.enabled) {
          cache.set(entry, parsed, CacheConfig.ttl.singaporeReadings);
        }
        return parsed;
      },
      () => this.failRequest(product, budgetTimeoutError())
    );
  }

  /** One station product's national file, parsed. */
  private getFeed(product: NeaProduct): Promise<NeaFeed> {
    return this.pull(product, this.cache, (body) =>
      product === 'wbgt' ? parseNeaWbgt(body) : parseNeaStationFeed(product, body)
    );
  }

  /** The WBGT file: the newest record's stations, with NEA's own heat-stress word. */
  getWbgt(): Promise<NeaFeed> {
    return this.getFeed('wbgt');
  }

  /** The 5-minute rainfall file. */
  getRainfall(): Promise<NeaFeed> {
    return this.getFeed('rainfall');
  }

  /** The air temperature file. */
  getTemperature(): Promise<NeaFeed> {
    return this.getFeed('temperature');
  }

  /** The relative humidity file. */
  getHumidity(): Promise<NeaFeed> {
    return this.getFeed('humidity');
  }

  /** The regional 24-hour PSI file: five regions, no coordinate sent. */
  getPsi(): Promise<NeaRegionFeed> {
    return this.pull('psi', this.regionCache, (body) => parseNeaRegionFile('psi', body));
  }

  /** The regional one-hour PM2.5 file: five regions, no coordinate sent. */
  getPm25(): Promise<NeaRegionFeed> {
    return this.pull('pm25', this.regionCache, (body) => parseNeaRegionFile('pm25', body));
  }
}
