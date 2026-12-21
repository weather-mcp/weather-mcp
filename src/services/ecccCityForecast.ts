/**
 * Service for Environment Canada's own city forecast (the `citypageweather-realtime` collection
 * of the MSC GeoMet OGC API): every place inside a box around one 2 dp point, one JSON request.
 *
 * **Garnish, not contract.** The section is an addition to the forecast, so a failure here never
 * fails the tool call. The request, the failure mapping, the log line and the shared pull are the
 * shared reader's (`src/utils/garnishJsonReader.ts`): it throws a fixed message and logs once; the
 * section decides to omit itself. No retry, a 429 included.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the
 * fixed messages, the cache and its key. `src/utils/cityForecast.ts` builds the request
 * parameters, parses the body and owns the constants, the licence address and the
 * unusable-response text. The parse runs before the cache write, so an unusable answer is never
 * cached.
 *
 * **Cache.** The parsed places are cached under the 2 dp point, an empty list included (a point
 * with no city is a real answer). No age, choice or day count is stored: the caller judges age and
 * picks the place against its own clock. Reads and writes both follow `CacheConfig.enabled` (in
 * the reader). A failure is never cached.
 *
 * **Circuit breaker.** One breaker per service instance, so per product and never per host: after
 * a run of failures the service sends no request for a rest, and `getForecastsNear` throws a fixed
 * message the section drops like any other failure. A cached point is still answered. The breaker
 * stores no forecast. `CIRCUIT_BREAKER.enabled` is read at construction; off, no breaker is built.
 *
 * No message or log argument carries a URL, a coordinate, a place or a region; logs carry
 * `{ service, operation, status, code }`, and for the breaker the state, the failure kind and the
 * rest.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import { createCircuitBreaker } from '../utils/circuitBreaker.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  CITY_FORECAST_MAX_RESPONSE_BYTES,
  CITY_FORECAST_UNUSABLE_MESSAGE,
  cityForecastPoint,
  cityForecastRequestParams,
  parseCityForecasts,
  type CityForecastPlace
} from '../utils/cityForecast.js';

/** Base URL of the MSC GeoMet OGC API. */
const CITY_FORECAST_BASE_URL = 'https://api.weather.gc.ca';

/** The city forecast collection's item path on that host. */
const CITY_FORECAST_PATH = '/collections/citypageweather-realtime/items';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const CITY_FORECAST_REQUEST_TIMEOUT_MS = 5_000;

export interface EcccCityForecastServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class EcccCityForecastService {
  private cache: Cache<CityForecastPlace[]>;
  private reader: GarnishJsonReader<CityForecastPlace[]>;

  constructor(config: EcccCityForecastServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, CITY_FORECAST_REQUEST_TIMEOUT_MS),
      baseUrl = CITY_FORECAST_BASE_URL
    } = config;

    this.cache = new Cache(CacheConfig.maxSize);

    this.reader = createGarnishJsonReader<CityForecastPlace[]>({
      service: 'EcccCityForecast',
      failureMessage: 'ECCC city forecast request failed',
      baseUrl,
      timeoutMs: timeout,
      maxBytes: CITY_FORECAST_MAX_RESPONSE_BYTES,
      // Fixed messages only: never a URL, a body or a raw axios error.
      messages: {
        tooLarge: 'ECCC city forecast response too large',
        status: (s) => {
          if (s === 429) {
            return 'ECCC city forecast rate limit exceeded';
          }
          if (s >= 500) {
            return `ECCC city forecast server error (status ${s})`;
          }
          return `ECCC city forecast returned status ${s}`;
        },
        timedOut: 'ECCC city forecast request timed out',
        connect: 'Unable to connect to the ECCC city forecast API',
        unexpected: 'Unknown error occurred while contacting the ECCC city forecast API'
      },
      unusableMessage: CITY_FORECAST_UNUSABLE_MESSAGE,
      parse: parseCityForecasts,
      cache: this.cache,
      ...(CIRCUIT_BREAKER.enabled
        ? {
            breaker: createCircuitBreaker({
              failureThreshold: CIRCUIT_BREAKER.failureThreshold,
              restMs: CIRCUIT_BREAKER.restMs,
              maxRestMs: CIRCUIT_BREAKER.maxRestMs
            }),
            skippedMessage: 'ECCC city forecast request skipped: the source is resting'
          }
        : {})
    });
  }

  /**
   * The parsed places near one point (2 dp), as the upstream published them. Every parsed list is
   * cached, `[]` included; a failure is not.
   */
  async getForecastsNear(latitude: number, longitude: number): Promise<CityForecastPlace[]> {
    const point = cityForecastPoint(latitude, longitude);
    // The parts are two numbers: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('eccc-city-forecast', point.latitude, point.longitude);

    return this.reader.pull('getForecastsNear', entry, CacheConfig.ttl.cityForecast, () =>
      this.reader.read('getForecastsNear', CITY_FORECAST_PATH, cityForecastRequestParams(point))
    );
  }
}
