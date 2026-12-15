/**
 * Service for ECCC's real-time surface weather observations (SWOB) on the MSC GeoMet OGC API:
 * the hourly station rows inside a box around one 2 dp point, one JSON request.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure
 * here never fails the tool call. The request, the failure mapping, the log line and the shared
 * pull are the shared reader's (`src/utils/garnishJsonReader.ts`): it throws a fixed message and
 * logs once; the section decides to omit itself. No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the
 * fixed messages, the cache and its key. `src/utils/swobReadings.ts` builds the request
 * parameters, parses the body and owns the constants and the unusable-response text. The parse
 * runs before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** The parsed rows are cached under the 2 dp point, an empty list included (a point
 * with no station is a real answer). No age, choice or clock is stored: the caller judges age
 * and picks the station against its own clock. Reads and writes both follow
 * `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * **Circuit breaker.** One breaker per service instance, so per product and never per host: after
 * a run of failures the service sends no request for a rest, and `getReadingsNear` throws a fixed
 * message the section drops like any other failure. A cached point is still answered. The breaker
 * stores no reading. `CIRCUIT_BREAKER.enabled` is read at construction; off, no breaker is built.
 *
 * No message or log argument carries a URL, a coordinate or a station name; logs carry
 * `{ service, operation, status, code }`, and for the breaker the state, the failure kind and the
 * rest.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import { createCircuitBreaker } from '../utils/circuitBreaker.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  SWOB_MAX_RESPONSE_BYTES,
  SWOB_UNUSABLE_MESSAGE,
  parseSwobRows,
  swobPoint,
  swobRequestParams,
  type SwobRow
} from '../utils/swobReadings.js';

/** Base URL of the MSC GeoMet OGC API. */
const SWOB_BASE_URL = 'https://api.weather.gc.ca';

/** The observation collection's item path on that host. */
const SWOB_PATH = '/collections/swob-realtime/items';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const SWOB_REQUEST_TIMEOUT_MS = 5_000;

export interface EcccSwobServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class EcccSwobService {
  private cache: Cache<SwobRow[]>;
  private reader: GarnishJsonReader<SwobRow[]>;

  constructor(config: EcccSwobServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, SWOB_REQUEST_TIMEOUT_MS),
      baseUrl = SWOB_BASE_URL
    } = config;

    this.cache = new Cache(CacheConfig.maxSize);

    this.reader = createGarnishJsonReader<SwobRow[]>({
      service: 'EcccSwob',
      failureMessage: 'ECCC station readings request failed',
      baseUrl,
      timeoutMs: timeout,
      maxBytes: SWOB_MAX_RESPONSE_BYTES,
      // Fixed messages only: never a URL, a body or a raw axios error.
      messages: {
        tooLarge: 'ECCC station readings response too large',
        status: (s) => {
          if (s === 429) {
            return 'ECCC station readings rate limit exceeded';
          }
          if (s >= 500) {
            return `ECCC station readings server error (status ${s})`;
          }
          return `ECCC station readings returned status ${s}`;
        },
        timedOut: 'ECCC station readings request timed out',
        connect: 'Unable to connect to the ECCC station readings API',
        unexpected: 'Unknown error occurred while contacting the ECCC station readings API'
      },
      unusableMessage: SWOB_UNUSABLE_MESSAGE,
      parse: parseSwobRows,
      cache: this.cache,
      ...(CIRCUIT_BREAKER.enabled
        ? {
            breaker: createCircuitBreaker({
              failureThreshold: CIRCUIT_BREAKER.failureThreshold,
              restMs: CIRCUIT_BREAKER.restMs,
              maxRestMs: CIRCUIT_BREAKER.maxRestMs
            }),
            skippedMessage: 'ECCC station readings request skipped: the source is resting'
          }
        : {})
    });
  }

  /**
   * The parsed hourly rows near one point (2 dp), as the upstream published them. Every parsed
   * list is cached, `[]` included; a failure is not.
   */
  async getReadingsNear(latitude: number, longitude: number): Promise<SwobRow[]> {
    const point = swobPoint(latitude, longitude);
    // The parts are two numbers: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('eccc-swob', point.latitude, point.longitude);

    return this.reader.pull('getReadingsNear', entry, CacheConfig.ttl.swobReadings, () =>
      // The window start is the clock at send time; it is never part of the cache key.
      this.reader.read('getReadingsNear', SWOB_PATH, swobRequestParams(point, Date.now()))
    );
  }
}
