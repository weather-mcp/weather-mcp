/**
 * Service for the station readings of the Danish Meteorological Institute in Denmark, Greenland and the
 * Faroe Islands: the observations of the last hour inside a box around one 2 dp point, and the national
 * station list, one JSON request each.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never
 * fails the tool call. The request, the failure mapping, the log line and the shared pull are the shared
 * reader's (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeout, the fixed
 * messages, the caches and their keys. `src/utils/dmiObservations.ts` builds the request parameters and
 * parses both bodies; `src/utils/measuredNearby.ts` joins them.
 *
 * **Two readers, each with its own cache and circuit breaker.** With one breaker for both, a list that
 * answers would clear the failures of the observations, and the one probe after a rest would go to one
 * read while the other was skipped.
 *
 * **Cache.** The parsed rows under the 2 dp point for 10 minutes, `[]` included, and the current stations
 * under one key for 12 hours: metadata only, never a reading. The two are joined for each call, against
 * the clock of the call, and the join is never stored. Reads and writes follow `CacheConfig.enabled` (in
 * the reader). A failure is never cached.
 *
 * DMI keeps the address and the query of a request for up to 60 months, so the box around the 2 dp point
 * is all that it is given. No message or log argument carries a URL, a coordinate or a station.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import type { MeasuredReadingsSource, StationInfo, StationReading } from '../types/measuredStation.js';
import {
  DMI_MAX_RESPONSE_BYTES,
  DMI_STATIONS_MAX_RESPONSE_BYTES,
  DMI_STATIONS_UNUSABLE_MESSAGE,
  DMI_UNUSABLE_MESSAGE,
  dmiRequestParams,
  dmiStationParams,
  parseDmiRows,
  parseDmiStations
} from '../utils/dmiObservations.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { joinStations, measuredPoint, type StationRow } from '../utils/measuredNearby.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';

/** Base URL of the open data API. */
const DMI_BASE_URL = 'https://opendataapi.dmi.dk';

/** The two item paths on that host. */
const DMI_OBSERVATIONS_PATH = '/v2/metObs/collections/observation/items';
const DMI_STATIONS_PATH = '/v2/metObs/collections/station/items';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const DMI_REQUEST_TIMEOUT_MS = 5_000;

export interface DmiObservationsServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

/** What the two reads share. */
const COMMON = {
  service: 'DMI',
  contact: 'the Danish station readings service'
} as const;

export class DmiObservationsService implements MeasuredReadingsSource {
  private rows: GarnishJsonReader<StationRow[]>;
  private stations: GarnishJsonReader<StationInfo[]>;

  constructor(config: DmiObservationsServiceConfig = {}) {
    const { timeout = Math.min(CacheConfig.apiTimeoutMs, DMI_REQUEST_TIMEOUT_MS), baseUrl = DMI_BASE_URL } = config;
    this.rows = createMeasuredReader({
      ...COMMON,
      baseUrl,
      timeoutMs: timeout,
      label: 'Danish station readings',
      maxBytes: DMI_MAX_RESPONSE_BYTES,
      unusableMessage: DMI_UNUSABLE_MESSAGE,
      parse: parseDmiRows
    });
    this.stations = createMeasuredReader({
      ...COMMON,
      baseUrl,
      timeoutMs: timeout,
      label: 'Danish station list',
      maxBytes: DMI_STATIONS_MAX_RESPONSE_BYTES,
      unusableMessage: DMI_STATIONS_UNUSABLE_MESSAGE,
      parse: parseDmiStations
    });
  }

  /** One row for each station near a point (2 dp), with its number and place only. */
  async getRowsNear(latitude: number, longitude: number): Promise<StationRow[]> {
    const point = measuredPoint(latitude, longitude);
    // The parts are two numbers: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('dmi-observations', point.latitude, point.longitude);
    return this.rows.pull('getRowsNear', entry, CacheConfig.ttl.measuredReadings, () =>
      this.rows.read('getRowsNear', DMI_OBSERVATIONS_PATH, dmiRequestParams(point.latitude, point.longitude))
    );
  }

  /** The current stations of all three places. */
  async getStations(): Promise<StationInfo[]> {
    return this.stations.pull('getStations', 'dmi-stations', CacheConfig.ttl.measuredStations, () =>
      this.stations.read('getStations', DMI_STATIONS_PATH, dmiStationParams())
    );
  }

  /** One reading for each station near a point. Both reads start together, and the first failure ends it. */
  async getReadingsNear(latitude: number, longitude: number): Promise<StationReading[]> {
    // `Promise.all` handles both rejections, so the slower one is never unhandled.
    const [rows, stations] = await Promise.all([this.getRowsNear(latitude, longitude), this.getStations()]);
    return joinStations(rows, stations, Date.now());
  }
}
