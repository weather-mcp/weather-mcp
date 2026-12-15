/**
 * Service for the keyless PEGELONLINE river gauge list (German Federal Waterways and Shipping
 * Administration, WSV): the stations near one 2 dp point with their current readings, one JSON
 * request.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure
 * here never fails the tool call. The request, the failure mapping, the log line and the shared
 * pull are the shared reader's (`src/utils/garnishJsonReader.ts`): it throws a fixed message and
 * logs once; the section decides to omit itself. No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the
 * fixed messages, the cache and its key. `src/utils/pegelGauges.ts` builds the request
 * parameters, parses the body and owns the constants and the unusable-response text. The parse
 * runs before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** Every parsed list is cached, an empty list included (a point with no gauge is a
 * real answer). Reads and writes both follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 * Ages are computed at read time from the stored instants.
 *
 * No message or log argument carries a URL, a coordinate or a station name; logs carry
 * `{ service, operation, status, code }` only.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  PEGEL_MAX_RESPONSE_BYTES,
  PEGEL_UNUSABLE_MESSAGE,
  parsePegelStations,
  pegelPoint,
  pegelRequestParams,
  type PegelStation
} from '../utils/pegelGauges.js';

/** Base URL of the PEGELONLINE REST API. */
const PEGEL_BASE_URL = 'https://www.pegelonline.wsv.de';

/** The station list path on that host. */
const PEGEL_PATH = '/webservices/rest-api/v2/stations.json';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const PEGEL_REQUEST_TIMEOUT_MS = 5_000;

export interface PegelonlineServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class PegelonlineService {
  private cache: Cache<PegelStation[]>;
  private reader: GarnishJsonReader<PegelStation[]>;

  constructor(config: PegelonlineServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, PEGEL_REQUEST_TIMEOUT_MS),
      baseUrl = PEGEL_BASE_URL
    } = config;

    this.cache = new Cache(CacheConfig.maxSize);

    this.reader = createGarnishJsonReader<PegelStation[]>({
      service: 'PEGELONLINE',
      failureMessage: 'PEGELONLINE request failed',
      baseUrl,
      timeoutMs: timeout,
      maxBytes: PEGEL_MAX_RESPONSE_BYTES,
      // Fixed messages only: never a URL, a body or a raw axios error.
      messages: {
        tooLarge: 'PEGELONLINE response too large',
        status: (s) => {
          if (s === 429) {
            return 'PEGELONLINE rate limit exceeded';
          }
          if (s >= 500) {
            return `PEGELONLINE server error (status ${s})`;
          }
          return `PEGELONLINE returned status ${s}`;
        },
        timedOut: 'PEGELONLINE request timed out',
        connect: 'Unable to connect to the PEGELONLINE service',
        unexpected: 'Unknown error occurred while contacting the PEGELONLINE service'
      },
      unusableMessage: PEGEL_UNUSABLE_MESSAGE,
      parse: parsePegelStations,
      cache: this.cache
    });
  }

  /**
   * The stations within the request radius of one point (2 dp), with their readings as the
   * upstream published them. Every parsed list is cached, `[]` included; a failure is not.
   */
  async getStationsNear(latitude: number, longitude: number): Promise<PegelStation[]> {
    const point = pegelPoint(latitude, longitude);
    // The parts are two numbers: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('pegelonline', 'stations', point.latitude, point.longitude);

    return this.reader.pull('getStationsNear', entry, CacheConfig.ttl.pegelGauges, () =>
      this.reader.read('getStationsNear', PEGEL_PATH, pegelRequestParams(point))
    );
  }
}
