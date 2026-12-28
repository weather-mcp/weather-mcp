/**
 * Service for the 10-minute station values of the Royal Meteorological Institute of Belgium (RMI): the values of the
 * whole country and the station list, from the feature service of its open data platform.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails
 * the tool call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the fixed messages, the
 * caches and their keys. `src/utils/rmiObservations.ts` has the two queries, parses and joins. The table of values has
 * 15.9 million rows: its query exists only with a start time (see there).
 *
 * **Cache.** The parsed rows of the country for 10 minutes, the parsed list for 12 hours. The join is made for
 * each call and never stored. Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never
 * cached.
 *
 * No coordinate and no station is sent: both requests are for the whole country. No message or log argument
 * carries a URL, a coordinate or a station.
 */

import { CacheConfig } from '../config/cache.js';
import type { MeasuredReadingsSource, StationInfo, StationReading } from '../types/measuredStation.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import {
  RMI_LIST_MAX_RESPONSE_BYTES,
  RMI_LIST_UNUSABLE_MESSAGE,
  RMI_READINGS_MAX_RESPONSE_BYTES,
  RMI_READINGS_UNUSABLE_MESSAGE,
  RMI_STATIONS_PARAMS,
  joinRmiReadings,
  parseRmiReadings,
  parseRmiStations,
  rmiReadingsParams,
  type RmiRow
} from '../utils/rmiObservations.js';

/** Base URL of the feature service. */
const RMI_BASE_URL = 'https://opendata.meteo.be/service/aws';
const RMI_PATH = '/ows';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const RMI_REQUEST_TIMEOUT_MS = 5_000;

export interface RmiObservationsServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class RmiObservationsService implements MeasuredReadingsSource {
  private rows: GarnishJsonReader<RmiRow[]>;
  private stations: GarnishJsonReader<StationInfo[]>;

  constructor(config: RmiObservationsServiceConfig = {}) {
    const { timeout = Math.min(CacheConfig.apiTimeoutMs, RMI_REQUEST_TIMEOUT_MS), baseUrl = RMI_BASE_URL } = config;
    const common = {
      service: 'RMI',
      contact: 'the Belgian station readings service',
      baseUrl,
      timeoutMs: timeout
    } as const;
    this.rows = createMeasuredReader({
      ...common,
      label: 'Belgian station readings',
      maxBytes: RMI_READINGS_MAX_RESPONSE_BYTES,
      unusableMessage: RMI_READINGS_UNUSABLE_MESSAGE,
      parse: parseRmiReadings
    });
    this.stations = createMeasuredReader({
      ...common,
      label: 'Belgian station list',
      maxBytes: RMI_LIST_MAX_RESPONSE_BYTES,
      unusableMessage: RMI_LIST_UNUSABLE_MESSAGE,
      // The clock at receipt: the dates are tested once, never at a later read of the cache.
      parse: (body) => parseRmiStations(body, Date.now())
    });
  }

  /** The newest row of every station of the country, with its number only. */
  async getRows(): Promise<RmiRow[]> {
    return this.rows.pull('getRows', 'rmi-readings', CacheConfig.ttl.measuredReadings, () =>
      this.rows.read('getRows', RMI_PATH, rmiReadingsParams(Date.now()))
    );
  }

  /** The open stations of the country. */
  async getStations(): Promise<StationInfo[]> {
    return this.stations.pull('getStations', 'rmi-stations', CacheConfig.ttl.measuredStations, () =>
      this.stations.read('getStations', RMI_PATH, { ...RMI_STATIONS_PARAMS })
    );
  }

  /** One reading for each station of the country. Both reads start together; the first failure ends it. */
  async getReadingsNear(): Promise<StationReading[]> {
    // `Promise.all` handles every rejection, so a slower one is never unhandled.
    const [rows, stations] = await Promise.all([this.getRows(), this.getStations()]);
    return joinRmiReadings(rows, stations);
  }
}
