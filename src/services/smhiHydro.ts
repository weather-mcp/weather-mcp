/**
 * Service for SMHI's keyless hydrological observations (Sweden, `opendata-download-hydroobs.smhi.se`): the
 * 15-minute discharge of every active station in the last hour, as one national JSON file. No coordinate and no
 * station number is ever sent.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the
 * tool call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`): it throws a fixed message and logs once; the section decides to omit
 * itself. No retry. Its circuit breaker is its own: three failures in a row rest this product and no other.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the fixed messages,
 * the cache and its key. `src/utils/smhiFlow.ts` parses the body and owns the constants. The parse runs before
 * the cache write, so an unusable file is never cached.
 *
 * **Cache.** One entry for the whole country, 10 minutes, SMHI's own `max-age`. It holds instants, never an age
 * or a choice: both are computed at read time. A failure is never cached.
 *
 * No message or log argument carries a URL, a coordinate, a station or a basin; logs carry
 * `{ service, operation, status, code }` only.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import { createCircuitBreaker } from '../utils/circuitBreaker.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  SMHI_FLOW_MAX_RESPONSE_BYTES,
  SMHI_FLOW_UNUSABLE_MESSAGE,
  parseSmhiFlow,
  type SmhiFlowStation
} from '../utils/smhiFlow.js';

/** Base URL of the SMHI hydrological observations API. */
const SMHI_HYDRO_BASE_URL = 'https://opendata-download-hydroobs.smhi.se';

/** Parameter 2 is `Vattenföring (15 min)`; the file holds the last hour of all active stations. */
const FLOW_PATH = '/api/version/latest/parameter/2/station-set/all/period/latest-hour/data.json';

/** Per-request cap, applied as the smaller of this and the client timeout. */
export const SMHI_HYDRO_REQUEST_TIMEOUT_MS = 6_000;

export interface SmhiHydroServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class SmhiHydroService {
  private flowCache: Cache<SmhiFlowStation[]>;
  private reader: GarnishJsonReader<SmhiFlowStation[]>;

  constructor(config: SmhiHydroServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, SMHI_HYDRO_REQUEST_TIMEOUT_MS),
      baseUrl = SMHI_HYDRO_BASE_URL
    } = config;

    this.flowCache = new Cache(CacheConfig.maxSize);
    this.reader = createGarnishJsonReader<SmhiFlowStation[]>({
      service: 'SmhiHydro',
      failureMessage: 'SMHI river flow request failed',
      baseUrl,
      timeoutMs: timeout,
      maxBytes: SMHI_FLOW_MAX_RESPONSE_BYTES,
      // Fixed messages only: never a URL, a body or a raw axios error.
      messages: {
        tooLarge: 'SMHI river flow response too large',
        status: (s: number) => `SMHI river flow returned status ${s}`,
        timedOut: 'SMHI river flow request timed out',
        connect: 'Unable to connect to the SMHI river flow service',
        unexpected: 'Unknown error occurred while contacting the SMHI river flow service'
      },
      unusableMessage: SMHI_FLOW_UNUSABLE_MESSAGE,
      parse: parseSmhiFlow,
      cache: this.flowCache,
      ...(CIRCUIT_BREAKER.enabled
        ? {
            breaker: createCircuitBreaker({
              failureThreshold: CIRCUIT_BREAKER.failureThreshold,
              restMs: CIRCUIT_BREAKER.restMs,
              maxRestMs: CIRCUIT_BREAKER.maxRestMs
            }),
            skippedMessage: 'SMHI river flow request skipped: the source is resting'
          }
        : {})
    });
  }

  /** Every SMHI station of the national file with its values of the last hour, from the cache or one request. */
  async getLatestFlow(): Promise<SmhiFlowStation[]> {
    return this.reader.pull('getLatestFlow', Cache.generateKey('smhi-hydro', 'flow'), CacheConfig.ttl.smhiFlow, () =>
      this.reader.read('getLatestFlow', FLOW_PATH, {})
    );
  }
}
