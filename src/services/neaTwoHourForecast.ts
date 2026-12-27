/**
 * Service for NEA's keyless two-hour forecast for Singapore on data.gov.sg: one national JSON file with one
 * word for each named area.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails
 * the tool call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`): it throws a fixed message and logs once; the section decides to omit
 * itself. No retry, a 429 included.
 *
 * **Why the v1 address.** The same file stands behind v2 (`api-open.data.gov.sg`), which allows 6 keyless requests
 * in 10 seconds. Current conditions sends 4 of them and air quality 2, so a seventh would cost one of those
 * sections its data (G248). A v1 request takes no place in that allowance: measured on 2026-12-27, one v1 and the
 * six v2 requests together, twice, all answered 200. The publisher's current guide does not describe v1, so it can be
 * withdrawn without notice; the section is then silent. There is **no** fallback to v2, because that would bring the
 * fault back.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the fixed messages,
 * the cache and its key. `src/utils/singaporeForecast.ts` parses the body and owns the constants. The parse runs
 * before the cache write, so an unusable answer is never cached.
 *
 * **A request outlives the section's wait.** It may run for 20 s, longer than the section waits
 * (`NEA_FORECAST_SECTION_WAIT_MS`), and fills the cache for the next call. The circuit breaker is this product's own and
 * never shared with `NeaSingaporeService`: three failures in a row rest this file and none of the measured ones.
 * A 404 does not count as a failure of the source.
 *
 * **Cache.** The parsed file under one key for 5 minutes. Period, distance and choice are computed on every call.
 *
 * No coordinate reaches this file. No message or log argument carries a URL, the host or an area name; logs carry
 * `{ service, operation, status, code }` only.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import { createCircuitBreaker } from '../utils/circuitBreaker.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  NEA_FORECAST_MAX_RESPONSE_BYTES,
  NEA_FORECAST_UNUSABLE_MESSAGE,
  parseNeaTwoHourForecast,
  type NeaTwoHourForecast
} from '../utils/singaporeForecast.js';

/** Base URL of the v1 address of data.gov.sg. */
const NEA_FORECAST_BASE_URL = 'https://api.data.gov.sg';

const NEA_FORECAST_PATH = '/v1/environment/2-hour-weather-forecast';

/** Per-request cap, applied as the smaller of this and the client timeout. Not the section's wait. */
export const NEA_FORECAST_REQUEST_TIMEOUT_MS = 20_000;

export interface NeaTwoHourForecastServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class NeaTwoHourForecastService {
  private cache: Cache<NeaTwoHourForecast>;
  private reader: GarnishJsonReader<NeaTwoHourForecast>;

  constructor(config: NeaTwoHourForecastServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, NEA_FORECAST_REQUEST_TIMEOUT_MS),
      baseUrl = NEA_FORECAST_BASE_URL
    } = config;

    this.cache = new Cache(CacheConfig.maxSize);
    this.reader = createGarnishJsonReader<NeaTwoHourForecast>({
      service: 'NeaTwoHour',
      failureMessage: 'NEA two-hour forecast request failed',
      baseUrl,
      timeoutMs: timeout,
      maxBytes: NEA_FORECAST_MAX_RESPONSE_BYTES,
      // Fixed messages only: never a URL, a body or a raw axios error.
      messages: {
        tooLarge: 'NEA two-hour forecast response too large',
        status: (s) => {
          if (s === 429) {
            return 'NEA two-hour forecast rate limit exceeded';
          }
          if (s >= 500) {
            return `NEA two-hour forecast server error (status ${s})`;
          }
          return `NEA two-hour forecast returned status ${s}`;
        },
        timedOut: 'NEA two-hour forecast request timed out',
        connect: 'Unable to connect to the NEA two-hour forecast service',
        unexpected: 'Unknown error occurred while contacting the NEA two-hour forecast service'
      },
      unusableMessage: NEA_FORECAST_UNUSABLE_MESSAGE,
      parse: parseNeaTwoHourForecast,
      cache: this.cache,
      ...(CIRCUIT_BREAKER.enabled
        ? {
            breaker: createCircuitBreaker({
              failureThreshold: CIRCUIT_BREAKER.failureThreshold,
              restMs: CIRCUIT_BREAKER.restMs,
              maxRestMs: CIRCUIT_BREAKER.maxRestMs
            }),
            skippedMessage: 'NEA two-hour forecast request skipped: the source is resting'
          }
        : {})
    });
  }

  /** The newest issue for all areas, parsed. A failure is never cached. */
  async getForecast(): Promise<NeaTwoHourForecast> {
    // Two fixed words: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('nea-two-hour', 'forecast');

    return this.reader.pull('getForecast', entry, CacheConfig.ttl.singaporeReadings, () =>
      this.reader.read('getForecast', NEA_FORECAST_PATH, {})
    );
  }
}
