/**
 * Service for the 10-minute station values of the German weather service (Deutscher Wetterdienst, DWD) on its
 * open data server: the station list, and one small file for each station and quantity.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails
 * the tool call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the timeout, the fixed messages, the caches
 * and their keys. `src/utils/dwdObservations.ts` parses, chooses and joins.
 *
 * **Few files.** The values come in one file for each station, so the station is chosen first, and that needs
 * the elevation of the main answer: the list starts beside the main request, the files wait for the elevation.
 * With none, and when the section has stopped waiting, no file is asked for. The three files of the nearest
 * suitable station are read together. When its newest temperature cannot be used or read, or does not fit the main
 * answer, the second station is tried the same way, and no third. So a call sends seven requests at most, and most often four or three.
 *
 * **Cache.** The parsed list for 12 hours, a parsed file for 10 minutes. No age, distance or choice is stored.
 * Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * No coordinate is sent. The station number in a file name shows DWD roughly which area was asked about. No
 * message or log argument carries a URL, a coordinate or a station.
 */

import { CacheConfig } from '../config/cache.js';
import type { MeasuredReadingsSource, StationInfo, StationReading } from '../types/measuredStation.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  DWD_FILE_MAX_RESPONSE_BYTES,
  DWD_LIST_MAX_RESPONSE_BYTES,
  DWD_LIST_UNUSABLE_MESSAGE,
  DWD_QUANTITIES,
  chooseDwdStations,
  dwdFileParser,
  dwdFileUnusableMessage,
  isDwdStationId,
  joinDwdReading,
  parseDwdStations,
  type DwdQuantity,
  type DwdRow
} from '../utils/dwdObservations.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';

/** The folder of the 10-minute values on the open data server. */
const DWD_BASE_URL = 'https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/10_minutes';
const DWD_LIST_PATH = '/air_temperature/now/zehn_now_tu_Beschreibung_Stationen.txt';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const DWD_REQUEST_TIMEOUT_MS = 5_000;

export interface DwdObservationsServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

function rowsOrNone(result: PromiseSettledResult<DwdRow[]>): DwdRow[] {
  return result.status === 'fulfilled' ? result.value : [];
}

export class DwdObservationsService implements MeasuredReadingsSource {
  private stations: GarnishJsonReader<StationInfo[]>;
  private files: Record<DwdQuantity, GarnishJsonReader<DwdRow[]>>;

  constructor(config: DwdObservationsServiceConfig = {}) {
    const { timeout = Math.min(CacheConfig.apiTimeoutMs, DWD_REQUEST_TIMEOUT_MS), baseUrl = DWD_BASE_URL } = config;
    const common = {
      service: 'DWD',
      contact: 'the German station readings service',
      baseUrl,
      timeoutMs: timeout,
      responseType: 'arraybuffer'
    } as const;
    this.stations = createMeasuredReader({
      ...common,
      label: 'German station list',
      maxBytes: DWD_LIST_MAX_RESPONSE_BYTES,
      accept: 'text/plain',
      unusableMessage: DWD_LIST_UNUSABLE_MESSAGE,
      // The clock at receipt: the end dates are tested once, never at a later read of the cache.
      parse: (body) => parseDwdStations(body, Date.now())
    });
    const reader = (quantity: DwdQuantity): GarnishJsonReader<DwdRow[]> =>
      createMeasuredReader<DwdRow[]>({
        ...common,
        label: DWD_QUANTITIES[quantity].label,
        maxBytes: DWD_FILE_MAX_RESPONSE_BYTES,
        accept: 'application/zip',
        unusableMessage: dwdFileUnusableMessage(quantity),
        // Every read brings the parser of its own station.
        parse: () => {
          throw new Error(dwdFileUnusableMessage(quantity));
        }
      });
    this.files = { temperature: reader('temperature'), wind: reader('wind'), precipitation: reader('precipitation') };
  }

  /** The stations of the country that still report. */
  async getStations(): Promise<StationInfo[]> {
    return this.stations.pull('getStations', 'dwd-stations', CacheConfig.ttl.measuredStations, () =>
      this.stations.read('getStations', DWD_LIST_PATH, {})
    );
  }

  /** Today's rows of one station for one quantity. */
  async getFile(quantity: DwdQuantity, stationId: string): Promise<DwdRow[]> {
    // It goes into a URL and a key (G5).
    if (!isDwdStationId(stationId)) throw new Error('German station number is not usable');
    const reader = this.files[quantity];
    return reader.pull('getFile', `dwd-${quantity}-${stationId}`, CacheConfig.ttl.measuredReadings, () =>
      reader.read('getFile', DWD_QUANTITIES[quantity].path(stationId), {}, dwdFileParser(quantity, stationId))
    );
  }

  /** The reading of the nearest suitable station, or of the second one, or `[]`. */
  async getReadingsNear(
    latitude: number,
    longitude: number,
    isOver?: () => boolean,
    elevation?: Promise<unknown>,
    fits: (temperatureC: number) => boolean = () => true
  ): Promise<StationReading[]> {
    const stations = await this.getStations();
    // It may never settle, for example when the caller gave up. Then nothing more is asked.
    const chosen = chooseDwdStations(stations, latitude, longitude, await elevation);

    // A reading that does not fit brings in the next station, and stays: the caller tests again and logs it.
    const refused: StationReading[] = [];
    let failure: { reason: unknown } | undefined;
    for (const station of chosen) {
      if (isOver?.()) return [];
      const [temperature, wind, precipitation] = await Promise.allSettled([
        this.getFile('temperature', station.stationId),
        this.getFile('wind', station.stationId),
        this.getFile('precipitation', station.stationId)
      ]);
      // A failed wind or precipitation file was logged by its reader, and its line is left out.
      if (temperature.status === 'rejected') {
        failure ??= { reason: temperature.reason };
        continue;
      }
      const reading = joinDwdReading(station, temperature.value, rowsOrNone(wind), rowsOrNone(precipitation), Date.now());
      if (reading === undefined) continue;
      if (fits(reading.temperatureC)) return [...refused, reading];
      refused.push(reading);
    }
    if (refused.length > 0) return refused;
    // No station gave a reading and one could not be read: a failure, logged already, and not "none".
    if (failure !== undefined) throw failure.reason;
    return [];
  }
}
