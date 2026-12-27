/**
 * Service for the station readings of GeoSphere Austria: the national station list, and the newest values
 * of all active stations, one JSON request each.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never
 * fails the tool call. The request, the failure mapping, the log line and the shared pull are the shared
 * reader's (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **No coordinate, no choice of station.** GeoSphere allows 5 requests a second and 240 an hour. One
 * national answer under one key serves every place in Austria: with the cache on, that is at most 6
 * readings an hour, and the station list twice a day. The point given to `getReadingsNear` is therefore
 * not used. Because of the limit, the HTTP seam never sends one of these requests twice
 * (`repeatOnReset: false`).
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeout, the fixed
 * messages, the caches and their keys. `src/utils/geosphereObservations.ts` builds the request parameters
 * and parses both bodies; `src/utils/measuredNearby.ts` joins them.
 *
 * **A slow answer is for the next call.** A request may take 30 s, but the section waits 6 s in all. A request
 * that is on its way when the wait ends goes on and fills the cache; calls that come meanwhile join it. A
 * station list that arrives after the wait starts no request for readings: the next call does.
 *
 * **Two readers, each with its own cache and circuit breaker,** so a list that answers never clears the
 * failures of the readings. The list comes first, because the readings are asked for by station number.
 *
 * **Cache.** The parsed rows for 10 minutes and the active stations for 12 hours, metadata only. The two
 * are joined for each call and the join is never stored. Reads and writes follow `CacheConfig.enabled`
 * (in the reader). A failure is never cached.
 *
 * No message or log argument carries a URL, a coordinate or a station.
 */

import { CacheConfig } from '../config/cache.js';
import type { MeasuredReadingsSource, StationInfo, StationReading } from '../types/measuredStation.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  GEOSPHERE_MAX_RESPONSE_BYTES,
  GEOSPHERE_STATIONS_MAX_RESPONSE_BYTES,
  GEOSPHERE_STATIONS_UNUSABLE_MESSAGE,
  GEOSPHERE_UNUSABLE_MESSAGE,
  geosphereRequestParams,
  parseGeosphereRows,
  parseGeosphereStations
} from '../utils/geosphereObservations.js';
import { joinStations, type StationRow } from '../utils/measuredNearby.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';

/** Base URL of the data hub API. */
const GEOSPHERE_BASE_URL = 'https://dataset.api.hub.geosphere.at';

/** The two paths on that host. */
const GEOSPHERE_READINGS_PATH = '/v1/station/current/tawes-v1-10min';
const GEOSPHERE_STATIONS_PATH = `${GEOSPHERE_READINGS_PATH}/metadata`;

/**
 * Per-request cap, applied as the smaller of this and the client timeout. The service usually answers in about
 * 2 s, but on 2026-12-27 one request took 22 s to its first byte, and with a 5 s cap no later call could ever
 * use such an answer. This cap equals the default client timeout, so it binds only when an operator raised
 * that one (G224).
 */
export const GEOSPHERE_REQUEST_TIMEOUT_MS = 30_000;

export interface GeosphereObservationsServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

/** What the two reads share. */
const COMMON = {
  service: 'GeoSphere',
  contact: 'the Austrian station readings service',
  // The source limits its requests, so none is sent twice.
  repeatOnReset: false
} as const;

export class GeosphereObservationsService implements MeasuredReadingsSource {
  private rows: GarnishJsonReader<StationRow[]>;
  private stations: GarnishJsonReader<StationInfo[]>;

  constructor(config: GeosphereObservationsServiceConfig = {}) {
    const { timeout = Math.min(CacheConfig.apiTimeoutMs, GEOSPHERE_REQUEST_TIMEOUT_MS), baseUrl = GEOSPHERE_BASE_URL } =
      config;
    this.rows = createMeasuredReader({
      ...COMMON,
      baseUrl,
      timeoutMs: timeout,
      label: 'Austrian station readings',
      maxBytes: GEOSPHERE_MAX_RESPONSE_BYTES,
      unusableMessage: GEOSPHERE_UNUSABLE_MESSAGE,
      parse: parseGeosphereRows
    });
    this.stations = createMeasuredReader({
      ...COMMON,
      baseUrl,
      timeoutMs: timeout,
      label: 'Austrian station list',
      maxBytes: GEOSPHERE_STATIONS_MAX_RESPONSE_BYTES,
      unusableMessage: GEOSPHERE_STATIONS_UNUSABLE_MESSAGE,
      parse: parseGeosphereStations
    });
  }

  /** The active stations of the country. */
  async getStations(): Promise<StationInfo[]> {
    return this.stations.pull('getStations', 'geosphere-stations', CacheConfig.ttl.measuredStations, () =>
      this.stations.read('getStations', GEOSPHERE_STATIONS_PATH, {})
    );
  }

  /** The newest row of each named station. One key: the caller always names every active station. */
  async getRows(stationIds: readonly string[]): Promise<StationRow[]> {
    return this.rows.pull('getRows', 'geosphere-observations', CacheConfig.ttl.measuredReadings, () =>
      this.rows.read('getRows', GEOSPHERE_READINGS_PATH, geosphereRequestParams(stationIds))
    );
  }

  /** One reading for each active station of the country, whatever the point; `[]` when `isOver` stops it. */
  async getReadingsNear(_latitude?: number, _longitude?: number, isOver?: () => boolean): Promise<StationReading[]> {
    const stations = await this.getStations();
    // Nobody waits any more: the list is cached, and the next call asks for the readings.
    if (isOver?.() === true) return [];
    const rows = await this.getRows(stations.map((station) => station.stationId));
    return joinStations(rows, stations, Date.now());
  }
}
