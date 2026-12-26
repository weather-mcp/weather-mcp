/**
 * Service for NOAA's smoke forecast on the NWS image service (ArcGIS): the hourly RAP model smoke at one 2 dp
 * point, one `identify` request for the whole run.
 *
 * **Garnish, not contract.** A failure here never fails the tool call. The request, the failure mapping, the log
 * line and the shared pull are the shared reader's (`src/utils/garnishJsonReader.ts`): it throws a fixed message
 * and logs once; the section decides to omit itself. No retry and no circuit breaker.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the fixed messages, the cache and
 * its key. `src/utils/smokeForecast.ts` builds the request parameters, parses the body and owns the constants. The
 * parse runs before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** The parsed hours under the sector and the 2 dp point, an answer of only zeros included. No age, day or
 * verdict is stored (G7). Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * No message or log argument carries a URL or a coordinate.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  SMOKE_MAX_RESPONSE_BYTES,
  SMOKE_REQUEST_TIMEOUT_MS,
  SMOKE_UNUSABLE_MESSAGE,
  parseSmokeForecast,
  smokePoint,
  smokeRequestParams,
  type SmokeForecast,
  type SmokeSector
} from '../utils/smokeForecast.js';

/** Base URL of the NWS map services. */
const SMOKE_BASE_URL = 'https://mapservices.weather.noaa.gov';

/** Smoke near the ground, one raster an hour. */
const SMOKE_PATH = '/raster/rest/services/air_quality/ndgd_smoke_sfc_1hr_avg_time/ImageServer/identify';

export interface SmokeForecastServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class SmokeForecastService {
  private cache: Cache<SmokeForecast>;
  private reader: GarnishJsonReader<SmokeForecast>;

  constructor(config: SmokeForecastServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, SMOKE_REQUEST_TIMEOUT_MS),
      baseUrl = SMOKE_BASE_URL
    } = config;

    this.cache = new Cache(CacheConfig.maxSize);

    this.reader = createGarnishJsonReader<SmokeForecast>({
      service: 'NwsSmoke',
      failureMessage: 'NWS smoke forecast request failed',
      baseUrl,
      timeoutMs: timeout,
      maxBytes: SMOKE_MAX_RESPONSE_BYTES,
      // Fixed messages only: never a URL, a body or a raw axios error.
      messages: {
        tooLarge: 'NWS smoke forecast response too large',
        status: (s) => {
          if (s === 429) {
            return 'NWS smoke forecast rate limit exceeded';
          }
          if (s >= 500) {
            return `NWS smoke forecast server error (status ${s})`;
          }
          return `NWS smoke forecast returned status ${s}`;
        },
        timedOut: 'NWS smoke forecast request timed out',
        connect: 'Unable to connect to the NWS smoke forecast service',
        unexpected: 'Unknown error occurred while contacting the NWS smoke forecast service'
      },
      unusableMessage: SMOKE_UNUSABLE_MESSAGE,
      parse: parseSmokeForecast,
      cache: this.cache
    });
  }

  /** The parsed run at one point (2 dp) of a sector, as published. */
  async getForecast(latitude: number, longitude: number, sector: SmokeSector): Promise<SmokeForecast> {
    const point = smokePoint(latitude, longitude);
    // The parts are a word from a closed list and two numbers: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('nws-smoke', sector, point.latitude, point.longitude);

    return this.reader.pull('getForecast', entry, CacheConfig.ttl.smokeForecast, () =>
      this.reader.read('getForecast', SMOKE_PATH, smokeRequestParams(point, sector))
    );
  }
}
