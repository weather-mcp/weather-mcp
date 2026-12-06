/**
 * Service for the NOAA Climate Prediction Center 6-10 and 8-14 day outlooks, read as
 * ArcGIS point queries on https://mapservices.weather.noaa.gov (layer 0 temperature,
 * layer 1 precipitation; request shape and parse in `utils/cpcOutlook.ts`).
 *
 * Keyless and a garnish for `get_forecast`: one request per window and variable, no
 * retry, no request spacer, and every failure is a fixed plain `Error` that names
 * neither a URL nor axios text. The request carries the point at 2 dp, so nothing
 * here logs a coordinate.
 *
 * The four parsed layers of one rounded point are cached as **one** entry, written
 * only when all four parse (a category or an honest empty). A pull with any failed or
 * unusable layer returns its per-layer outcomes uncached, so the next call fetches all
 * four again. A render therefore always comes from one pull: an empty answer, which
 * carries no issue date, can never sit beside a category from a later issue (diff
 * review codex-B1). `CACHE_ENABLED` gates both the read and the write (G169);
 * same-point concurrent calls share one pull (G185, G195).
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { markLogged } from '../utils/loggedFailure.js';
import { getUserAgent } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import {
  CPC_OUTLOOK_LAYERS,
  CPC_OUTLOOK_MAX_RESPONSE_BYTES,
  CPC_OUTLOOK_REQUEST_TIMEOUT_MS,
  CPC_OUTLOOK_VARIABLES,
  CPC_OUTLOOK_WINDOWS,
  cpcOutlookQueryParams,
  parseCpcOutlookLayer,
  roundCpcCoordinate,
  type CpcOutlookLayer,
  type CpcOutlookVariableId,
  type CpcOutlookWindowId
} from '../utils/cpcOutlook.js';

/** One layer of a point pull: its parsed answer, or the error it failed with (already logged when marked). */
export type CpcOutlookLayerResult =
  | {
      readonly window: CpcOutlookWindowId;
      readonly variable: CpcOutlookVariableId;
      readonly layer: CpcOutlookLayer;
    }
  | {
      readonly window: CpcOutlookWindowId;
      readonly variable: CpcOutlookVariableId;
      readonly error: unknown;
    };

export interface CpcOutlookServiceConfig {
  timeout?: number;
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

export class CpcOutlookService {
  private client: AxiosInstance;
  private cache: Cache<readonly CpcOutlookLayerResult[]>;
  private inFlight = new Map<string, Promise<readonly CpcOutlookLayerResult[]>>();

  constructor(config: CpcOutlookServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;
    this.cache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      baseURL: 'https://mapservices.weather.noaa.gov',
      timeout,
      headers: {
        Accept: 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error and is never followed.
      maxRedirects: 0,
      maxContentLength: CPC_OUTLOOK_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** Map a request failure to a fixed message. Never includes a URL, a body, or axios text. */
  private toCpcOutlookError(error: unknown): Error {
    if (isAxiosLikeError(error)) {
      // Checked before the `response` branch: an oversize rejection carries no `response`.
      if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
        return new Error('CPC outlook response too large');
      }
      if (error.response) {
        const status = error.response.status;
        if (status >= 300 && status < 400) {
          return new Error('CPC outlook redirected');
        }
        return new Error(`CPC outlook returned status ${status}`);
      }
      // G138: timeouts first, then the connection-failure codes.
      if (
        error.code === 'ECONNABORTED' ||
        error.code === 'ETIMEDOUT' ||
        error.code === 'ERR_CANCELED'
      ) {
        return new Error('CPC outlook request timed out');
      }
      if (isConnectionFailureCode(error.code)) {
        return new Error('Unable to connect to the CPC outlook service');
      }
    }
    return new Error('CPC outlook request failed unexpectedly');
  }

  /** Log, map and mark a request failure. Shared by the request catch and the spent-budget answer. */
  private failRequest(error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    // The Error slot stays empty: an axios error carries the URL and the body.
    logger.warn('CPC outlook request failed', {
      service: 'CPC',
      status: failure?.response?.status,
      code: failure?.code
    });
    const mapped = this.toCpcOutlookError(error);
    markLogged(mapped);
    throw mapped;
  }

  private async request(
    windowId: CpcOutlookWindowId,
    variableId: CpcOutlookVariableId,
    latitude: number,
    longitude: number
  ): Promise<unknown> {
    const windowDef = CPC_OUTLOOK_WINDOWS.find((w) => w.id === windowId);
    const variableDef = CPC_OUTLOOK_VARIABLES.find((v) => v.id === variableId);
    if (!windowDef || !variableDef) {
      throw new Error('Unknown CPC outlook layer');
    }
    const path =
      `/vector/rest/services/outlooks/${windowDef.service}/MapServer/${variableDef.layer}/query`;
    let data: unknown;
    try {
      const response = await this.client.get(path, {
        params: cpcOutlookQueryParams(latitude, longitude),
        timeout: CPC_OUTLOOK_REQUEST_TIMEOUT_MS
      });
      data = response.data;
    } catch (error) {
      this.failRequest(error);
    }
    // G111: axios hands an empty body over as '', not null.
    if (data === undefined || data === null || data === '') {
      logger.warn('CPC outlook request failed', { service: 'CPC', status: 200, code: 'EMPTY' });
      const empty = new Error('Empty CPC outlook response');
      markLogged(empty);
      throw empty;
    }
    return data;
  }

  /**
   * One window and variable at a point, parsed. One request, no retry, no cache. A
   * failed or unusable answer throws a fixed, already-logged error.
   */
  private async fetchLayer(
    windowId: CpcOutlookWindowId,
    variableId: CpcOutlookVariableId,
    latitude: number,
    longitude: number
  ): Promise<CpcOutlookLayer> {
    const body = await this.request(windowId, variableId, latitude, longitude);
    try {
      return parseCpcOutlookLayer(body);
    } catch (error) {
      // Logged here, inside the shared pull, so every waiter shares the one warn (codex-R6).
      logger.warn('CPC outlook response unusable', {
        service: 'CPC',
        window: windowId,
        variable: variableId,
        errorClass: error instanceof Error ? error.constructor.name : typeof error
      });
      markLogged(error);
      throw error;
    }
  }

  /** The four layers, requested together; cached as one entry only when none failed. */
  private async pullPoint(
    cacheKey: string,
    latitude: number,
    longitude: number
  ): Promise<readonly CpcOutlookLayerResult[]> {
    const settled = await Promise.allSettled(
      CPC_OUTLOOK_LAYERS.map(({ window, variable }) => this.fetchLayer(window, variable, latitude, longitude))
    );
    const results: CpcOutlookLayerResult[] = settled.map((outcome, index) => {
      const { window, variable } = CPC_OUTLOOK_LAYERS[index];
      return outcome.status === 'fulfilled'
        ? { window, variable, layer: outcome.value }
        : { window, variable, error: outcome.reason };
    });
    if (CacheConfig.enabled && results.every((r) => 'layer' in r)) {
      this.cache.set(cacheKey, results, CacheConfig.ttl.cpcOutlook);
    }
    return results;
  }

  /**
   * The four layers at a point (6-10 then 8-14; temperature then precipitation), each
   * parsed or failed. One request per layer, no retry. Rejects only when the tool budget
   * is spent before the shared pull answers (a fixed, already-logged timeout).
   */
  async getOutlook(latitude: number, longitude: number): Promise<readonly CpcOutlookLayerResult[]> {
    const cacheKey = Cache.generateKey(
      'cpc-outlook-point',
      roundCpcCoordinate(latitude),
      roundCpcCoordinate(longitude)
    );
    const cached = CacheConfig.enabled ? this.cache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    return sharedPull(
      this.inFlight,
      cacheKey,
      () => this.pullPoint(cacheKey, latitude, longitude),
      () => this.failRequest(budgetTimeoutError())
    );
  }
}
