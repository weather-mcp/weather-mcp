/**
 * Service for the station readings of the Finnish Meteorological Institute: the rows of the last 70
 * minutes inside a box around one 2 dp point, one XML request to its open data WFS.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never
 * fails the tool call. The request, the failure mapping, the log line and the shared pull are the shared
 * reader's (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`; axios leaves an XML body
 * as text). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the fixed
 * messages, the cache and its key. `src/utils/fmiObservations.ts` builds the request parameters and
 * parses the body. The parse runs before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** The parsed readings are cached under the 2 dp point, an empty list included. No age, choice
 * or clock is stored. Reads and writes both follow `CacheConfig.enabled` (in the reader). A failure is
 * never cached.
 *
 * **Circuit breaker.** One for each service instance: after a run of failures the service sends no
 * request for a rest. A cached point is still answered.
 *
 * No message or log argument carries a URL, a coordinate or a station.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import type { MeasuredReadingsSource, StationReading } from '../types/measuredStation.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  FMI_MAX_RESPONSE_BYTES,
  FMI_UNUSABLE_MESSAGE,
  fmiRequestParams,
  parseFmiReadings
} from '../utils/fmiObservations.js';
import { measuredPoint } from '../utils/measuredNearby.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';

/** Base URL of the open data service. */
const FMI_BASE_URL = 'https://opendata.fmi.fi';

/** The WFS path on that host. */
const FMI_PATH = '/wfs';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const FMI_REQUEST_TIMEOUT_MS = 5_000;

export interface FmiObservationsServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class FmiObservationsService implements MeasuredReadingsSource {
  private reader: GarnishJsonReader<StationReading[]>;

  constructor(config: FmiObservationsServiceConfig = {}) {
    const { timeout = Math.min(CacheConfig.apiTimeoutMs, FMI_REQUEST_TIMEOUT_MS), baseUrl = FMI_BASE_URL } = config;

    this.reader = createMeasuredReader({
      service: 'FMI',
      label: 'Finnish station readings',
      contact: 'the Finnish station readings service',
      baseUrl,
      timeoutMs: timeout,
      maxBytes: FMI_MAX_RESPONSE_BYTES,
      accept: 'text/xml',
      unusableMessage: FMI_UNUSABLE_MESSAGE,
      parse: parseFmiReadings
    });
  }

  /** One reading for each station near a point (2 dp). Every parsed list is cached, `[]` included. */
  async getReadingsNear(latitude: number, longitude: number): Promise<StationReading[]> {
    const point = measuredPoint(latitude, longitude);
    // The parts are two numbers: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('fmi-observations', point.latitude, point.longitude);

    return this.reader.pull('getReadingsNear', entry, CacheConfig.ttl.measuredReadings, () =>
      // The window start is the clock at send time; it is never part of the cache key.
      this.reader.read('getReadingsNear', FMI_PATH, fmiRequestParams(point.latitude, point.longitude, Date.now()))
    );
  }
}
