/**
 * Service for the drought outlooks of NOAA's Climate Prediction Center on the NWS map services: the
 * monthly and the seasonal map at one 2 dp point, one JSON request each.
 *
 * **Garnish, not contract.** The line is an addition to the primary answer, so a failure here never
 * fails the tool call. The request, the failure mapping, the log line and the shared pull are the shared
 * reader's (`src/utils/garnishJsonReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the timeout, the fixed messages, the
 * caches and their keys. `src/utils/cpcDroughtOutlook.ts` builds the request parameters, parses both maps
 * and owns the constants, the paths and the unusable-answer texts.
 *
 * **Cache.** Each map has its own cache, one entry per 2 dp point, a gap included. No age is stored and
 * none is tested here: an old map is returned as it was read, and the line judges it on each call. A
 * failure is never cached. Reads and writes follow `CacheConfig.enabled` (in the reader).
 *
 * **Two readers, one circuit breaker.** Both maps come from one service, so they are one product: three
 * failures in a row rest both (two that overlap count as one). An answer of either map clears the failures
 * of both, and the one probe after a rest goes to one map while the other is skipped.
 * `CIRCUIT_BREAKER.enabled` is read at construction; off, no breaker is built.
 *
 * No message or log argument carries a URL, a coordinate or a word of an answer.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import { createCircuitBreaker, type CircuitBreaker } from '../utils/circuitBreaker.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { roundCpcCoordinate } from '../utils/cpcOutlook.js';
import {
  CPC_DROUGHT_LAYER_PATHS,
  CPC_DROUGHT_MAX_RESPONSE_BYTES,
  CPC_DROUGHT_REQUEST_TIMEOUT_MS,
  MONTHLY_DROUGHT_UNUSABLE_MESSAGE,
  SEASONAL_DROUGHT_UNUSABLE_MESSAGE,
  cpcDroughtQueryParams,
  parseMonthlyDroughtOutlook,
  parseSeasonalDroughtOutlook,
  type DroughtOutlookMap,
  type MonthlyDroughtOutlook,
  type SeasonalDroughtOutlook
} from '../utils/cpcDroughtOutlook.js';

/** Base URL of the NWS map services. */
const CPC_DROUGHT_BASE_URL = 'https://mapservices.weather.noaa.gov';

/** What the drought outlook line needs of this service. */
export interface DroughtOutlookSource {
  getMonthly(latitude: number, longitude: number): Promise<MonthlyDroughtOutlook>;
  getSeasonal(latitude: number, longitude: number): Promise<SeasonalDroughtOutlook>;
}

export interface CpcDroughtOutlookServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class CpcDroughtOutlookService implements DroughtOutlookSource {
  private monthly: GarnishJsonReader<MonthlyDroughtOutlook>;
  private seasonal: GarnishJsonReader<SeasonalDroughtOutlook>;

  constructor(config: CpcDroughtOutlookServiceConfig = {}) {
    const breaker = CIRCUIT_BREAKER.enabled
      ? createCircuitBreaker({
          failureThreshold: CIRCUIT_BREAKER.failureThreshold,
          restMs: CIRCUIT_BREAKER.restMs,
          maxRestMs: CIRCUIT_BREAKER.maxRestMs
        })
      : undefined;
    this.monthly = createMapReader('monthly', MONTHLY_DROUGHT_UNUSABLE_MESSAGE, parseMonthlyDroughtOutlook, breaker, config);
    this.seasonal = createMapReader('seasonal', SEASONAL_DROUGHT_UNUSABLE_MESSAGE, parseSeasonalDroughtOutlook, breaker, config);
  }

  /** The monthly map at the point (2 dp), or a gap. */
  getMonthly(latitude: number, longitude: number): Promise<MonthlyDroughtOutlook> {
    return pullMap(this.monthly, 'getMonthly', 'monthly', latitude, longitude);
  }

  /** The seasonal map at the point (2 dp), or a gap. */
  getSeasonal(latitude: number, longitude: number): Promise<SeasonalDroughtOutlook> {
    return pullMap(this.seasonal, 'getSeasonal', 'seasonal', latitude, longitude);
  }
}

async function pullMap<T>(
  reader: GarnishJsonReader<T>,
  operation: string,
  map: DroughtOutlookMap,
  latitude: number,
  longitude: number
): Promise<T> {
  const params = cpcDroughtQueryParams(latitude, longitude);
  // The same rounded point as in the request.
  const key = Cache.generateKey(`cpc-drought-${map}`, roundCpcCoordinate(latitude), roundCpcCoordinate(longitude));
  return reader.pull(operation, key, CacheConfig.ttl.cpcDroughtOutlook, () =>
    reader.read(operation, CPC_DROUGHT_LAYER_PATHS[map], params)
  );
}

function createMapReader<T>(
  map: DroughtOutlookMap,
  unusableMessage: string,
  parse: (body: unknown) => T,
  breaker: CircuitBreaker | undefined,
  config: CpcDroughtOutlookServiceConfig
): GarnishJsonReader<T> {
  const label = `NOAA ${map} drought outlook`;
  return createGarnishJsonReader<T>({
    service: 'CpcDroughtOutlook',
    failureMessage: `${label} request failed`,
    baseUrl: config.baseUrl ?? CPC_DROUGHT_BASE_URL,
    timeoutMs: config.timeout ?? Math.min(CacheConfig.apiTimeoutMs, CPC_DROUGHT_REQUEST_TIMEOUT_MS),
    maxBytes: CPC_DROUGHT_MAX_RESPONSE_BYTES,
    // Fixed messages only: never a URL, a body or a raw axios error.
    messages: {
      tooLarge: `${label} response too large`,
      status: (s) => {
        if (s === 429) return `${label} rate limit exceeded`;
        if (s >= 500) return `${label} server error (status ${s})`;
        return `${label} returned status ${s}`;
      },
      timedOut: `${label} request timed out`,
      connect: `Unable to connect to the ${label} service`,
      unexpected: `Unknown error occurred while contacting the ${label} service`
    },
    unusableMessage,
    parse,
    cache: new Cache<T>(CacheConfig.maxSize),
    ...(breaker ? { breaker, skippedMessage: `${label} request skipped: the source is resting` } : {})
  });
}
