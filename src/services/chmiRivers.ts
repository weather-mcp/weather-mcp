/**
 * Service for the river gauges of the Czech Hydrometeorological Institute (Czechia, `opendata.chmi.cz`): the national
 * station list, and the file of one station with its level and discharge of the current UTC day. One JSON request each,
 * keyless.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`): it throws a fixed message and logs once; the section decides to omit itself. No
 * retry. There are two readers, because each kind of answer has its own size limit, and they share one circuit breaker,
 * because they are one product. CHMI's weather values (`chmiObservations.ts`, the same host) have breakers of their own.
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeout, the fixed messages, the
 * caches and their keys. `src/utils/chmiRivers.ts` parses the bodies and owns the constants. The parse runs before the
 * cache write, so an unusable answer is never cached.
 *
 * **Privacy.** No coordinate is sent. A station number is, and it is tested before it goes into a URL or a key (G5).
 *
 * **Cache.** The list 12 hours, a station file 10 minutes, on the entries of the measured station readings. Raw facts
 * only: ages and choices are made at read time. A failure is never cached.
 *
 * No message or log argument carries a URL, a host, a coordinate, a station or a river; logs carry
 * `{ service, operation, status, code }` only.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import { createCircuitBreaker } from '../utils/circuitBreaker.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  CHMI_RIVER_FILE_MAX_RESPONSE_BYTES,
  CHMI_RIVER_FILE_UNUSABLE_MESSAGE,
  CHMI_RIVER_LIST_MAX_RESPONSE_BYTES,
  isChmiRiverStationId,
  parseChmiRiverFile,
  parseChmiRiverStations,
  type ChmiRiverFile,
  type ChmiRiverStation
} from '../utils/chmiRivers.js';

/** The folder of the current river data on the open data server. */
const CHMI_RIVERS_BASE_URL = 'https://opendata.chmi.cz/hydrology/now';

/** Per-request cap, applied as the smaller of this and the client timeout. */
export const CHMI_RIVER_REQUEST_TIMEOUT_MS = 5_000;

export interface ChmiRiversServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class ChmiRiversService {
  private stations: GarnishJsonReader<ChmiRiverStation[]>;
  private readings: GarnishJsonReader<ChmiRiverFile>;

  constructor(config: ChmiRiversServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, CHMI_RIVER_REQUEST_TIMEOUT_MS),
      baseUrl = CHMI_RIVERS_BASE_URL
    } = config;
    // One object in both readers: one product, one breaker.
    const breaker = CIRCUIT_BREAKER.enabled
      ? createCircuitBreaker({
          failureThreshold: CIRCUIT_BREAKER.failureThreshold,
          restMs: CIRCUIT_BREAKER.restMs,
          maxRestMs: CIRCUIT_BREAKER.maxRestMs
        })
      : undefined;
    // Fixed messages only: never a URL, a body or a raw axios error.
    const common = (label: string) => ({
      service: 'ChmiRivers',
      failureMessage: `${label} request failed`,
      baseUrl,
      timeoutMs: timeout,
      messages: {
        tooLarge: `${label} response too large`,
        status: (s: number) => {
          if (s === 429) return `${label} rate limit exceeded`;
          if (s >= 500) return `${label} server error (status ${s})`;
          return `${label} returned status ${s}`;
        },
        timedOut: `${label} request timed out`,
        connect: 'Unable to connect to the Czech river gauge service',
        unexpected: 'Unknown error occurred while contacting the Czech river gauge service'
      },
      unusableMessage: `${label} returned an unusable response`,
      ...(breaker === undefined ? {} : { breaker, skippedMessage: `${label} request skipped: the source is resting` })
    });
    this.stations = createGarnishJsonReader<ChmiRiverStation[]>({
      ...common('Czech river station list'),
      maxBytes: CHMI_RIVER_LIST_MAX_RESPONSE_BYTES,
      parse: parseChmiRiverStations,
      cache: new Cache(CacheConfig.maxSize)
    });
    this.readings = createGarnishJsonReader<ChmiRiverFile>({
      ...common('Czech river readings'),
      maxBytes: CHMI_RIVER_FILE_MAX_RESPONSE_BYTES,
      // Every read brings the parser of its own station.
      parse: () => {
        throw new Error(CHMI_RIVER_FILE_UNUSABLE_MESSAGE);
      },
      cache: new Cache(CacheConfig.maxSize)
    });
  }

  /** The stations of the national list. */
  async getStations(): Promise<ChmiRiverStation[]> {
    const entry = Cache.generateKey('chmi-river', 'stations');
    return this.stations.pull('getStations', entry, CacheConfig.ttl.measuredStations, () =>
      this.stations.read('getStations', '/metadata/meta1.json', {})
    );
  }

  /** The level and discharge of one station in the hour up to its newest rows. */
  async getReadings(stationId: string): Promise<ChmiRiverFile> {
    if (!isChmiRiverStationId(stationId)) throw new Error('Czech river station number is not usable');
    const entry = Cache.generateKey('chmi-river', stationId);
    return this.readings.pull('getReadings', entry, CacheConfig.ttl.measuredReadings, () =>
      this.readings.read('getReadings', `/data/${stationId}.json`, {}, (body) => parseChmiRiverFile(body, stationId))
    );
  }
}
