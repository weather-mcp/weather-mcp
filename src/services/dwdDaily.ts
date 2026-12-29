/**
 * Service for DWD's daily station values (`climate/daily/kl` in the Climate Data Center on `opendata.dwd.de`; never the
 * main website, whose robots file forbids it): the station list, the index page of the historical files, and the zipped
 * file of one station and period. High, low and precipitation are in one file.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeout, the fixed messages, the
 * caches and their keys. `src/utils/dwdDaily.ts` parses and chooses. The bodies stay bytes, because they are zip files
 * and Windows-1252 text.
 *
 * **Four products, four readers,** each with its own cache and circuit breaker: a missing file never rests the lists.
 *
 * **Cache.** The two lists for 12 hours, or 10 minutes when rows are missing from them. A `recent` file for an hour (DWD
 * writes it once a day), a `historical` one for a day (rewritten once a year). 32 files of each at most, because a parsed
 * file is up to a megabyte. Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * No coordinate is sent, only station numbers and the days in a file's name. No message or log argument carries a URL, a
 * station or a date.
 */

import { CacheConfig } from '../config/cache.js';
import {
  DWD_DAILY_FILE_MAX_RESPONSE_BYTES,
  DWD_DAILY_INDEX_MAX_RESPONSE_BYTES,
  DWD_DAILY_INDEX_UNUSABLE_MESSAGE,
  DWD_DAILY_LIST_MAX_RESPONSE_BYTES,
  DWD_DAILY_LIST_UNUSABLE_MESSAGE,
  DWD_DAILY_WHOLE_INDEX_FILES,
  DWD_DAILY_WHOLE_LIST_STATIONS,
  compactDayText,
  dwdDailyFileLabel,
  dwdDailyFileUnusableMessage,
  parseDwdDailyFile,
  parseDwdDailyIndex,
  parseDwdDailyStations,
  type DwdDailyFile,
  type DwdDailyIndex,
  type DwdDailyList,
  type DwdDailyPeriod,
  type DwdHistoricalFile
} from '../utils/dwdDaily.js';
import { isDwdStationId } from '../utils/dwdObservations.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';

/** The folder of the daily values on the open data server. */
const DWD_DAILY_BASE_URL = 'https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/daily/kl';
const DWD_DAILY_LIST_PATH = '/recent/KL_Tageswerte_Beschreibung_Stationen.txt';
const DWD_DAILY_INDEX_PATH = '/historical/';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const DWD_DAILY_REQUEST_TIMEOUT_MS = 6_000;
/** Most files kept for each period. */
export const DWD_DAILY_MAX_FILES = 32;

export interface DwdDailyServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

/** The kept time of a list: short when rows are missing from it, so that a whole one is seen soon. */
const listTtl = (readable: number, whole: number): number =>
  readable < whole ? CacheConfig.ttl.measuredReadings : CacheConfig.ttl.measuredStations;

export class DwdDailyService {
  private stations: GarnishJsonReader<DwdDailyList>;
  private index: GarnishJsonReader<DwdDailyIndex>;
  private files: Record<DwdDailyPeriod, GarnishJsonReader<DwdDailyFile>>;

  constructor(config: DwdDailyServiceConfig = {}) {
    const { timeout = Math.min(CacheConfig.apiTimeoutMs, DWD_DAILY_REQUEST_TIMEOUT_MS), baseUrl = DWD_DAILY_BASE_URL } = config;
    const common = {
      service: 'DWD',
      contact: 'the German station history service',
      baseUrl,
      timeoutMs: timeout,
      responseType: 'arraybuffer'
    } as const;
    this.stations = createMeasuredReader({
      ...common,
      label: 'German daily station list',
      maxBytes: DWD_DAILY_LIST_MAX_RESPONSE_BYTES,
      accept: 'text/plain',
      unusableMessage: DWD_DAILY_LIST_UNUSABLE_MESSAGE,
      parse: parseDwdDailyStations
    });
    this.index = createMeasuredReader({
      ...common,
      label: 'German daily file index',
      maxBytes: DWD_DAILY_INDEX_MAX_RESPONSE_BYTES,
      accept: 'text/html',
      unusableMessage: DWD_DAILY_INDEX_UNUSABLE_MESSAGE,
      parse: parseDwdDailyIndex
    });
    const reader = (period: DwdDailyPeriod): GarnishJsonReader<DwdDailyFile> =>
      createMeasuredReader<DwdDailyFile>({
        ...common,
        label: dwdDailyFileLabel(period),
        maxBytes: DWD_DAILY_FILE_MAX_RESPONSE_BYTES,
        accept: 'application/zip',
        cacheEntries: DWD_DAILY_MAX_FILES,
        unusableMessage: dwdDailyFileUnusableMessage(period),
        // Every read brings the parser of its own station.
        parse: () => {
          throw new Error(dwdDailyFileUnusableMessage(period));
        }
      });
    this.files = { recent: reader('recent'), historical: reader('historical') };
  }

  /** The stations of the country, closed ones included. */
  async getStations(): Promise<DwdDailyList> {
    const ttlFor = ({ readable }: DwdDailyList): number => listTtl(readable, DWD_DAILY_WHOLE_LIST_STATIONS);
    return this.stations.pull('getStations', 'dwd-daily-stations', ttlFor, () =>
      this.stations.read('getStations', DWD_DAILY_LIST_PATH, {})
    );
  }

  /** The historical files that exist, with their days. */
  async getIndex(): Promise<DwdDailyIndex> {
    const ttlFor = ({ readable }: DwdDailyIndex): number => listTtl(readable, DWD_DAILY_WHOLE_INDEX_FILES);
    return this.index.pull('getIndex', 'dwd-daily-index', ttlFor, () =>
      this.index.read('getIndex', DWD_DAILY_INDEX_PATH, {})
    );
  }

  /** The last 500 days or more of one station. */
  async getRecent(stationId: string): Promise<DwdDailyFile> {
    // It goes into a URL and a key (G5).
    if (!isDwdStationId(stationId)) throw new Error('German station number is not usable');
    return this.getFile('recent', stationId, stationId, `tageswerte_KL_${stationId}_akt.zip`, CacheConfig.ttl.stationHistoryRecent);
  }

  /** The checked file of one station, by the name that the index gave. */
  async getHistorical({ stationId, firstDay, lastDay }: DwdHistoricalFile): Promise<DwdDailyFile> {
    if (!isDwdStationId(stationId) || !Number.isSafeInteger(firstDay) || !Number.isSafeInteger(lastDay)) {
      throw new Error('German station file is not usable');
    }
    const [from, to] = [compactDayText(firstDay), compactDayText(lastDay)];
    return this.getFile(
      'historical',
      stationId,
      `${stationId}-${from}-${to}`,
      `tageswerte_KL_${stationId}_${from}_${to}_hist.zip`,
      CacheConfig.ttl.stationHistoryClosed
    );
  }

  private getFile(period: DwdDailyPeriod, stationId: string, key: string, name: string, ttlMs: number): Promise<DwdDailyFile> {
    const reader = this.files[period];
    const operation = period === 'recent' ? 'getRecent' : 'getHistorical';
    return reader.pull(operation, `dwd-daily-${period}-${key}`, ttlMs, () =>
      reader.read(operation, `/${period}/${name}`, {}, (body) => parseDwdDailyFile(body, stationId, period))
    );
  }
}
