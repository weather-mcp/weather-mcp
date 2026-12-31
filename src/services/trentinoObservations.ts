/**
 * Service for the station values of the Autonomous Province of Trento (Meteotrentino, `dati.meteotrentino.it`): the
 * station list, and the recent series of one station.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeout, the fixed messages, the
 * caches and their keys. `src/utils/trentinoObservations.ts` parses.
 *
 * **One request for each station**, because the methods for all stations at once need an access key. So the station is
 * chosen first, and that needs the elevation of the main answer: the list starts beside the main request, the values
 * wait for the elevation. With none, and when the section has stopped waiting, no values are asked for. When the first
 * station gives no reading, or one that does not fit the main answer, the second one is tried, and no third.
 *
 * **Cache.** The parsed list for 12 hours, or 10 minutes when it may lack some stations; the newest values of a station
 * for 10 minutes, "no reading" included. An answer with a status other than 200 is refused. No age, distance or choice is
 * stored. Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * No coordinate is sent. The station number shows the province roughly which area was asked about. No message or log
 * argument carries a URL, a coordinate or a station.
 */

import { CacheConfig } from '../config/cache.js';
import type { MeasuredReadingsSource, StationInfo, StationReading } from '../types/measuredStation.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { nearestStations } from '../utils/measuredNearby.js';
import { createMeasuredReader, firstStationReading } from '../utils/measuredStationReader.js';
import {
  TRENTINO_LIST_MAX_RESPONSE_BYTES,
  TRENTINO_LIST_UNUSABLE_MESSAGE,
  TRENTINO_MAX_STATIONS_TRIED,
  TRENTINO_STATION_MAX_RESPONSE_BYTES,
  TRENTINO_STATION_UNUSABLE_MESSAGE,
  TRENTINO_WHOLE_LIST_STATIONS,
  isTrentinoStationId,
  parseTrentinoStations,
  parseTrentinoValues,
  trentinoReading,
  type TrentinoValues
} from '../utils/trentinoObservations.js';

/** Base URL of the province's web service. */
const TRENTINO_BASE_URL = 'https://dati.meteotrentino.it/service.asmx';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const TRENTINO_REQUEST_TIMEOUT_MS = 5_000;

export interface TrentinoObservationsServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class TrentinoObservationsService implements MeasuredReadingsSource {
  private stations: GarnishJsonReader<StationInfo[]>;
  private values: GarnishJsonReader<TrentinoValues>;

  constructor(config: TrentinoObservationsServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, TRENTINO_REQUEST_TIMEOUT_MS),
      baseUrl = TRENTINO_BASE_URL
    } = config;
    const common = {
      service: 'Trentino',
      contact: 'the Trentino station readings service',
      baseUrl,
      timeoutMs: timeout,
      accept: 'text/xml',
      wholeOnly: true
    } as const;
    this.stations = createMeasuredReader({
      ...common,
      label: 'Trentino station list',
      maxBytes: TRENTINO_LIST_MAX_RESPONSE_BYTES,
      unusableMessage: TRENTINO_LIST_UNUSABLE_MESSAGE,
      parse: parseTrentinoStations
    });
    this.values = createMeasuredReader({
      ...common,
      label: 'Trentino station readings',
      maxBytes: TRENTINO_STATION_MAX_RESPONSE_BYTES,
      unusableMessage: TRENTINO_STATION_UNUSABLE_MESSAGE,
      parse: parseTrentinoValues
    });
  }

  /** The open stations of the province. */
  async getStations(): Promise<StationInfo[]> {
    const ttlFor = (list: StationInfo[]): number =>
      list.length < TRENTINO_WHOLE_LIST_STATIONS ? CacheConfig.ttl.measuredReadings : CacheConfig.ttl.measuredStations;
    return this.stations.pull('getStations', 'trentino-stations', ttlFor, () =>
      this.stations.read('getStations', '/getListOfMeteoStations', {})
    );
  }

  /** The newest temperature and humidity of one station. */
  async getValues(stationId: string): Promise<TrentinoValues> {
    // It goes into a URL and a key (G5).
    if (!isTrentinoStationId(stationId)) throw new Error('Trentino station number is not usable');
    return this.values.pull('getValues', `trentino-${stationId}`, CacheConfig.ttl.measuredReadings, () =>
      this.values.read('getValues', '/getLastDataOfMeteoStation', { codice: stationId })
    );
  }

  /** The reading of the nearest suitable station, or of the second one, or `[]`. */
  async getReadingsNear(
    latitude: number,
    longitude: number,
    isOver?: () => boolean,
    elevation?: Promise<unknown>,
    fits?: (temperatureC: number) => boolean
  ): Promise<StationReading[]> {
    const stations = await this.getStations();
    // It may never settle, for example when the caller gave up. Then nothing more is asked.
    const chosen = nearestStations(stations, latitude, longitude, await elevation, TRENTINO_MAX_STATIONS_TRIED);
    return firstStationReading(
      chosen,
      isOver,
      async (station) => trentinoReading(station, await this.getValues(station.stationId), Date.now()),
      fits
    );
  }
}
