/**
 * Service for the keyless Hub'Eau hydrometry API (France, `hubeau.eaufrance.fr`): the stations in service
 * near one 2 dp point, and the last hours of level and discharge of named stations. One JSON request each.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never
 * fails the tool call. The request, the failure mapping, the log line and the shared pull are the shared
 * reader's (`src/utils/garnishJsonReader.ts`): it throws a fixed message and logs once; the section decides
 * to omit itself. No retry. There are two readers, because each kind of answer has its own size limit.
 *
 * **A slow source.** On 2026-12-27 Hub'Eau took 5 to 20 s for a request that took under 3 s two hours before. So a
 * request may run for 30 s, far longer than the section waits (`HUBEAU_SECTION_WAIT_MS`), and fills its cache
 * for the next call at the place. The two readers share one circuit breaker, because they are one product:
 * three failures in a row, of either kind, rest both. A slow good answer is a success, not a failure.
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeout, the fixed
 * messages, the caches and their keys. `src/utils/hubeauGauges.ts` builds the request parameters, parses
 * the bodies and owns the constants. The parse runs before the cache write, so an unusable answer is never
 * cached. HTTP 206 (one page of more) is a good answer here; the parser decides whether a cut matters.
 *
 * **Cache.** The station list 24 hours, the readings 10 minutes, both under the 2 dp point, an empty answer
 * included. The start time of the reading request is not in the key. A failure is never cached. Ages are
 * computed at read time from the stored instants.
 *
 * No message or log argument carries a URL, a coordinate, a station code or a station name; logs carry
 * `{ service, operation, status, code }` only.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import { createCircuitBreaker } from '../utils/circuitBreaker.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  HUBEAU_READINGS_MAX_RESPONSE_BYTES,
  HUBEAU_STATIONS_MAX_RESPONSE_BYTES,
  HUBEAU_UNUSABLE_MESSAGE,
  hubeauPoint,
  hubeauReadingParams,
  hubeauStationParams,
  parseHubeauReadings,
  parseHubeauStations,
  type HubeauReadings,
  type HubeauStation
} from '../utils/hubeauGauges.js';

/** Base URL of the Hub'Eau APIs. */
const HUBEAU_BASE_URL = 'https://hubeau.eaufrance.fr';

const STATIONS_PATH = '/api/v2/hydrometrie/referentiel/stations';
const READINGS_PATH = '/api/v2/hydrometrie/observations_tr';

/** Per-request cap, applied as the smaller of this and the client timeout. Not the section's wait. */
export const HUBEAU_REQUEST_TIMEOUT_MS = 30_000;

export interface HubeauServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class HubeauService {
  private stationCache: Cache<HubeauStation[]>;
  private readingCache: Cache<HubeauReadings>;
  private stationReader: GarnishJsonReader<HubeauStation[]>;
  private readingReader: GarnishJsonReader<HubeauReadings>;

  constructor(config: HubeauServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, HUBEAU_REQUEST_TIMEOUT_MS),
      baseUrl = HUBEAU_BASE_URL
    } = config;

    this.stationCache = new Cache(CacheConfig.maxSize);
    this.readingCache = new Cache(CacheConfig.maxSize);

    const shared = {
      service: 'HubEau',
      failureMessage: "Hub'Eau request failed",
      baseUrl,
      timeoutMs: timeout,
      // Fixed messages only: never a URL, a body or a raw axios error.
      messages: {
        tooLarge: "Hub'Eau response too large",
        status: (s: number) => {
          if (s === 429) {
            return "Hub'Eau rate limit exceeded";
          }
          if (s >= 500) {
            return `Hub'Eau server error (status ${s})`;
          }
          return `Hub'Eau returned status ${s}`;
        },
        timedOut: "Hub'Eau request timed out",
        connect: "Unable to connect to the Hub'Eau service",
        unexpected: "Unknown error occurred while contacting the Hub'Eau service"
      },
      unusableMessage: HUBEAU_UNUSABLE_MESSAGE,
      // One object in both readers: one product, one breaker.
      ...(CIRCUIT_BREAKER.enabled
        ? {
            breaker: createCircuitBreaker({
              failureThreshold: CIRCUIT_BREAKER.failureThreshold,
              restMs: CIRCUIT_BREAKER.restMs,
              maxRestMs: CIRCUIT_BREAKER.maxRestMs
            }),
            skippedMessage: "Hub'Eau request skipped: the source is resting"
          }
        : {})
    };
    this.stationReader = createGarnishJsonReader<HubeauStation[]>({
      ...shared,
      maxBytes: HUBEAU_STATIONS_MAX_RESPONSE_BYTES,
      parse: parseHubeauStations,
      cache: this.stationCache
    });
    this.readingReader = createGarnishJsonReader<HubeauReadings>({
      ...shared,
      maxBytes: HUBEAU_READINGS_MAX_RESPONSE_BYTES,
      parse: parseHubeauReadings,
      cache: this.readingCache
    });
  }

  /** The stations in service within the request radius of one point (2 dp). `[]` is cached too; a failure is not. */
  async getStationsNear(latitude: number, longitude: number): Promise<HubeauStation[]> {
    const point = hubeauPoint(latitude, longitude);
    // The parts are two numbers: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('hubeau', 'stations', point.latitude, point.longitude);

    return this.stationReader.pull('getStationsNear', entry, CacheConfig.ttl.hubeauStations, () =>
      this.stationReader.read('getStationsNear', STATIONS_PATH, hubeauStationParams(point))
    );
  }

  /**
   * The newest reading per station and quantity of the last 6 hours, for `codes`, which the caller derives
   * from the station list of the same 2 dp point: the answer is cached under the point, not under the codes.
   * No codes: an empty answer with no request, because the bare query asks for the whole country.
   */
  async getLatestReadings(latitude: number, longitude: number, codes: readonly string[]): Promise<HubeauReadings> {
    if (codes.length === 0) return new Map();
    const point = hubeauPoint(latitude, longitude);
    const entry = Cache.generateKey('hubeau', 'readings', point.latitude, point.longitude);

    return this.readingReader.pull('getLatestReadings', entry, CacheConfig.ttl.hubeauReadings, () =>
      this.readingReader.read('getLatestReadings', READINGS_PATH, hubeauReadingParams(codes, Date.now()))
    );
  }
}
