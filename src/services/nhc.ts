/**
 * Service for the NOAA National Hurricane Center's active-storm feed
 * (`CurrentStorms.json`) and its 5-day forecast-cone KMZ files.
 *
 * Keyless, one host. This is positive-assertion-only garnish: one request per
 * file, no retry, and every failure is a fixed plain `Error` that names
 * neither a URL, a file name nor axios text. Logs carry `{ service, status,
 * code }` only.
 *
 * The feed is cached whole and unfiltered (G6) under the alerts TTL, which
 * matches the file's own `max-age=300`. A cone is cached as parsed rings under
 * `tropicalConeFile`, keyed by its file name, never the URL, which holds `:`
 * (G5). `CACHE_ENABLED` gates every read and every write (G169); same-key
 * concurrent pulls share one request either way (G185). Failures are never
 * cached.
 *
 * A cone URL is upstream data that would become a request, so it must pass the
 * allowlist in `tropicalCyclones.ts` before anything is sent. The request then
 * names only the matched file's path relative to this client's `baseURL`, so
 * the request host is always this file's one host literal.
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { VERSION } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { readFirstKmlEntry } from '../utils/kmz.js';
import type { Ring } from '../utils/pointInPolygon.js';
import {
  NHC_MAX_RESPONSE_BYTES,
  NHC_MAX_STORMS,
  coneFileName,
  parseConeKml,
  parseCurrentStorms,
  type ParsedCurrentStorms
} from '../utils/tropicalCyclones.js';

export interface NhcServiceConfig {
  timeout?: number;
}

const NHC_USER_AGENT = `weather-mcp/${VERSION} (+https://github.com/weather-mcp/weather-mcp)`;

/** The two request kinds; each names its own fixed failure texts. */
type NhcProduct = 'NHC storm feed' | 'NHC forecast cone';

/** Minimal structural shape of an axios-style error, checked without `any`. */
interface AxiosLikeError {
  response?: { status: number };
  code?: string;
  message?: string;
}

function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

/** The bytes of an `arraybuffer` response, or `undefined` for any other body. */
function toBytes(data: unknown): Uint8Array | undefined {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return undefined;
}

export class NhcService {
  private client: AxiosInstance;
  private feedCache: Cache<ParsedCurrentStorms>;
  private coneCache: Cache<Ring[]>;
  private feedInFlight = new Map<string, Promise<ParsedCurrentStorms>>();
  private coneInFlight = new Map<string, Promise<Ring[]>>();

  constructor(config: NhcServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;
    this.feedCache = new Cache(CacheConfig.maxSize);
    this.coneCache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      baseURL: 'https://www.nhc.noaa.gov',
      timeout,
      headers: {
        'User-Agent': NHC_USER_AGENT
      },
      // A 3xx is an error and is never followed.
      maxRedirects: 0,
      maxContentLength: NHC_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never includes a URL, a file name, a body, or axios text. */
  private toNhcError(product: NhcProduct, error: unknown): Error {
    if (isAxiosLikeError(error)) {
      // Checked before the `response` branch: an oversize rejection carries no `response`.
      if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
        return new Error(`${product} response too large`);
      }
      if (error.response) {
        const status = error.response.status;
        if (status >= 300 && status < 400) {
          return new Error(`${product} redirected`);
        }
        return new Error(`${product} is not available`);
      }
      if (
        error.code === 'ECONNABORTED' ||
        error.code === 'ETIMEDOUT' ||
        error.code === 'ERR_CANCELED'
      ) {
        return new Error(`${product} request timed out`);
      }
      if (isConnectionFailureCode(error.code)) {
        return new Error('Unable to connect to the NHC');
      }
    }
    return new Error(`${product} is not available`);
  }

  /** Log, map and throw a request failure. Shared by the request catch and the spent-budget answer. */
  private failRequest(product: NhcProduct, error: unknown): never {
    this.logFailure(error);
    throw this.toNhcError(product, error);
  }

  private logFailure(error: unknown): void {
    const failure = isAxiosLikeError(error) ? error : undefined;
    // The Error slot stays empty: an axios error carries the URL and the body.
    logger.error('NHC request failed', undefined, {
      service: 'NHC',
      status: failure?.response?.status,
      code: failure?.code
    });
  }

  /** One GET, no retry. Resolves with the body; rejects with a fixed message. */
  private async request(
    product: NhcProduct,
    path: string,
    options: { responseType?: 'arraybuffer'; accept: string }
  ): Promise<unknown> {
    try {
      const response = await this.client.get(path, {
        headers: { Accept: options.accept },
        ...(options.responseType ? { responseType: options.responseType } : {})
      });
      return response.data;
    } catch (error) {
      this.failRequest(product, error);
    }
  }

  /**
   * The whole parsed active-storm feed. An empty `activeStorms` array is a
   * valid quiet answer; any other unusable envelope throws (G4, G111). The
   * parse runs outside the request `catch`, so its refusal keeps its own
   * fixed text, and before `cache.set`, so a refused body is never cached. A
   * feed over the record cap logs one `securityEvent` warn and is cached as
   * trimmed: the cap removes lines only and backs no claim.
   */
  async getActiveStorms(): Promise<ParsedCurrentStorms> {
    const cacheKey = Cache.generateKey('nhc', 'storms');
    const cached = CacheConfig.enabled ? this.feedCache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.feedInFlight,
      cacheKey,
      () =>
        (async (): Promise<ParsedCurrentStorms> => {
          const body = await this.request('NHC storm feed', '/CurrentStorms.json', {
            accept: 'application/json'
          });
          const parsed = parseCurrentStorms(body);
          if (parsed.trimmed) {
            logger.warn('NHC storm feed trimmed to the record cap', {
              service: 'NHC',
              cap: NHC_MAX_STORMS,
              securityEvent: true
            });
          }
          if (CacheConfig.enabled) {
            this.feedCache.set(cacheKey, parsed, CacheConfig.ttl.alerts);
          }
          return parsed;
        })(),
      () => this.failRequest('NHC storm feed', budgetTimeoutError())
    );
  }

  /**
   * The rings of one forecast cone. The URL must pass the allowlist before
   * any request; a refusal is a cone failure with no request made. The KMZ is
   * read as bytes, unzipped and parsed; any failure (transport, a body that is
   * not a KMZ, an unreadable KML) rejects and is never read as zero rings.
   */
  async getCone(url: string): Promise<Ring[]> {
    const fileName = coneFileName(url);
    if (fileName === undefined) {
      throw new Error('NHC forecast cone URL was refused');
    }
    const cacheKey = Cache.generateKey('nhc', 'cone', fileName);
    const cached = CacheConfig.enabled ? this.coneCache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.coneInFlight,
      cacheKey,
      () =>
        (async (): Promise<Ring[]> => {
          const body = await this.request('NHC forecast cone', `/storm_graphics/api/${fileName}`, {
            responseType: 'arraybuffer',
            accept: 'application/vnd.google-earth.kmz, application/zip;q=0.9, */*;q=0.5'
          });
          const bytes = toBytes(body);
          if (bytes === undefined) {
            throw new Error('NHC forecast cone returned an unexpected body');
          }
          const rings = parseConeKml(readFirstKmlEntry(bytes));
          if (CacheConfig.enabled) {
            this.coneCache.set(cacheKey, rings, CacheConfig.ttl.tropicalConeFile);
          }
          return rings;
        })(),
      () => this.failRequest('NHC forecast cone', budgetTimeoutError())
    );
  }
}
