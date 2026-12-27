/**
 * Service for the Environment Agency's rain gauges in England (keyless flood-monitoring API, Open Government Licence
 * v3): the national gauge list, then the readings of one gauge.
 *
 * **Garnish, not contract**, unlike the river gauges of the same API in `environmentAgency.ts`. The section is an
 * addition to the historical answer, so a failure here never fails the tool call. The requests, the failure mapping,
 * the log line and the shared pulls are the shared reader's (`src/utils/garnishJsonReader.ts`). No retry.
 *
 * **No coordinate is sent.** The list is the whole country's under one key, and the gauge is picked here. The gauge
 * number in the second request shows the Agency the area to within some kilometres.
 *
 * **A slow source.** On 2026-12-27 the readings of one gauge took 0.8 to 16.4 s. So a request may run for 30 s, far
 * longer than the section waits (`EA_RAIN_SECTION_WAIT_MS`), and fills its cache for the next call. The two readers
 * share one circuit breaker: three failures in a row, of either kind, rest both. It is the rain's alone. The river
 * levels and flood warnings of the same host are contract and never have one. A slow good answer is a success.
 *
 * **What is kept:** the parsed list for 24 hours and the parsed rows of a gauge for 15 minutes, an empty answer (a
 * silent gauge) included. The window, the age and the choice are made at each call (G6, G7). The parse, which also
 * checks that the rows are of the gauge that was asked, runs before the cache write, so a refused answer is never kept.
 *
 * No message or log argument carries a URL, a coordinate or a gauge number.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import { createCircuitBreaker } from '../utils/circuitBreaker.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  EA_RAIN_UNUSABLE_MESSAGE,
  eaRainReadingParams,
  isEaRainRef,
  parseEaRainReadings,
  parseEaRainStations,
  type EaRainReading,
  type EaRainStation
} from '../utils/eaRainfall.js';

const EA_RAIN_BASE_URL = 'https://environment.data.gov.uk';
const STATIONS_PATH = '/flood-monitoring/id/stations';

/** Per-request cap, applied as the smaller of this and the client timeout. Not the section's wait. */
export const EA_RAIN_REQUEST_TIMEOUT_MS = 30_000;

/** The national list was 692 KB and one gauge's 30 hours 44 KB (2026-12-27). */
export const EA_RAIN_STATIONS_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
export const EA_RAIN_READINGS_MAX_RESPONSE_BYTES = 1024 * 1024;

export interface EaRainfallServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class EaRainfallService {
  private stationCache: Cache<EaRainStation[]>;
  private readingCache: Cache<EaRainReading[]>;
  private stationReader: GarnishJsonReader<EaRainStation[]>;
  private readingReader: GarnishJsonReader<EaRainReading[]>;

  constructor(config: EaRainfallServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, EA_RAIN_REQUEST_TIMEOUT_MS),
      baseUrl = EA_RAIN_BASE_URL
    } = config;

    this.stationCache = new Cache(CacheConfig.maxSize);
    this.readingCache = new Cache(CacheConfig.maxSize);

    const shared = {
      service: 'EnvironmentAgencyRain',
      failureMessage: 'Environment Agency rainfall request failed',
      baseUrl,
      timeoutMs: timeout,
      // Fixed messages only: never a URL, a body or a raw axios error.
      messages: {
        tooLarge: 'Environment Agency rainfall response too large',
        status: (s: number) => {
          if (s === 429) {
            return 'Environment Agency rainfall rate limit exceeded';
          }
          if (s >= 500) {
            return `Environment Agency rainfall server error (status ${s})`;
          }
          return `Environment Agency rainfall returned status ${s}`;
        },
        timedOut: 'Environment Agency rainfall request timed out',
        connect: 'Unable to connect to the Environment Agency rainfall service',
        unexpected: 'Unknown error occurred while contacting the Environment Agency rainfall service'
      },
      unusableMessage: EA_RAIN_UNUSABLE_MESSAGE,
      // One object in both readers: one product, one breaker.
      ...(CIRCUIT_BREAKER.enabled
        ? {
            breaker: createCircuitBreaker({
              failureThreshold: CIRCUIT_BREAKER.failureThreshold,
              restMs: CIRCUIT_BREAKER.restMs,
              maxRestMs: CIRCUIT_BREAKER.maxRestMs
            }),
            skippedMessage: 'Environment Agency rainfall request skipped: the source is resting'
          }
        : {})
    };
    this.stationReader = createGarnishJsonReader<EaRainStation[]>({
      ...shared,
      maxBytes: EA_RAIN_STATIONS_MAX_RESPONSE_BYTES,
      parse: parseEaRainStations,
      cache: this.stationCache
    });
    this.readingReader = createGarnishJsonReader<EaRainReading[]>({
      ...shared,
      maxBytes: EA_RAIN_READINGS_MAX_RESPONSE_BYTES,
      // Each read brings its own parser, which knows the measure that was asked. Without one nothing is accepted.
      parse: () => {
        throw new Error(EA_RAIN_UNUSABLE_MESSAGE);
      },
      cache: this.readingCache
    });
  }

  /** The national list: every gauge with a position and one plain 15-minute measure. */
  async getStations(): Promise<EaRainStation[]> {
    const entry = Cache.generateKey('ea-rain', 'stations');
    return this.stationReader.pull('getStations', entry, CacheConfig.ttl.stations, () =>
      this.stationReader.read('getStations', STATIONS_PATH, { parameter: 'rainfall' })
    );
  }

  /** The readings of one gauge of the list for the last 30 hours. `[]` is a silent gauge. */
  async getReadings(gauge: Pick<EaRainStation, 'ref' | 'measureId'>): Promise<EaRainReading[]> {
    const { ref, measureId } = gauge;
    // The number goes into a path and a key (G5). The list has none that fails this.
    if (!isEaRainRef(ref)) {
      throw new Error(EA_RAIN_UNUSABLE_MESSAGE);
    }
    const entry = Cache.generateKey('ea-rain', 'readings', ref);
    return this.readingReader.pull('getReadings', entry, CacheConfig.ttl.eaLatestReadings, () =>
      this.readingReader.read(
        'getReadings',
        `${STATIONS_PATH}/${ref}/readings`,
        eaRainReadingParams(Date.now()),
        (body) => parseEaRainReadings(body, measureId)
      )
    );
  }
}
