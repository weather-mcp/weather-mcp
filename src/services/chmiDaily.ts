/**
 * Service for CHMI's daily station values (`meteorology/climate` on `opendata.chmi.cz`): the table of all places of the
 * stations, the folder pages that say which files exist, the CSV file of one station and quantity for past years, and
 * the JSON file of one station and month for the days since. The JSON files under `historical/data` hold the same past
 * years and are never read: they are up to 149 MB.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the paths, the timeouts, the fixed messages, the
 * caches and their keys. `src/utils/chmiDaily.ts` parses and chooses.
 *
 * **Six products, six readers,** each with its own cache and circuit breaker: a missing file never rests the lists.
 *
 * **A 404 of a month file means that CHMI has no such file,** so its days have no value. Every other failure rejects,
 * because "no value" would then be false. The answer to a 404 is never cached.
 *
 * **Cache.** The places and the two pages of past years for 12 hours, or 10 minutes when rows are missing from them. The
 * page of the month files for 10 minutes, because the files move during a day. A CSV file for a day; a month file for an
 * hour while CHMI still writes it, else for a day, tested when the answer is stored. 32 files of each kind at most.
 * Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is never cached.
 *
 * No coordinate is sent, only station numbers, quantities and months in a file's name. No message or log argument carries
 * a URL, a station or a date.
 */

import { CacheConfig } from '../config/cache.js';
import {
  CHMI_DAILY_CSV_MAX_RESPONSE_BYTES,
  CHMI_DAILY_CSV_UNUSABLE_MESSAGE,
  CHMI_DAILY_MONTH_MAX_RESPONSE_BYTES,
  CHMI_DAILY_MONTH_PAGE_UNUSABLE_MESSAGE,
  CHMI_DAILY_MONTH_UNUSABLE_MESSAGE,
  CHMI_DAILY_PAGE_MAX_RESPONSE_BYTES,
  CHMI_DAILY_PLACES_MAX_RESPONSE_BYTES,
  CHMI_DAILY_PLACES_UNUSABLE_MESSAGE,
  CHMI_DAILY_PRECIPITATION_PAGE_UNUSABLE_MESSAGE,
  CHMI_DAILY_TEMPERATURE_PAGE_UNUSABLE_MESSAGE,
  CHMI_DAILY_WHOLE_PLACE_ROWS,
  CHMI_DAILY_WHOLE_PRECIPITATION_FILES,
  CHMI_DAILY_WHOLE_TEMPERATURE_FILES,
  NO_CHMI_DAYS,
  chmiCsvParser,
  chmiMonthParser,
  isChmiElement,
  isChmiMonthOpen,
  parseChmiMonthPage,
  parseChmiPlaces,
  parseChmiPrecipitationPage,
  parseChmiTemperaturePage,
  type ChmiDailyFile,
  type ChmiElement,
  type ChmiPlaces
} from '../utils/chmiDaily.js';
import { isChmiStationId } from '../utils/chmiObservations.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';

/** The folder of the climate data on the open data server. */
const CHMI_DAILY_BASE_URL = 'https://opendata.chmi.cz/meteorology/climate';
const PLACES_PATH = '/historical/metadata/meta1.json';
const CSV_PATH = '/historical_csv/data/daily';
const MONTH_PATH = '/recent/data/daily';
const FOLDERS: Readonly<Record<ChmiElement, string>> = { TMA: 'temperature', TMI: 'temperature', SRA: 'precipitation' };
const MONTH_LABEL = 'Czech daily month file';

/** Per-request caps. A stated failure; applied as the smaller of this and the client timeout. */
export const CHMI_DAILY_REQUEST_TIMEOUT_MS = 6_000;
export const CHMI_DAILY_CSV_REQUEST_TIMEOUT_MS = 10_000;
/** Most CSV files kept, and most month files. */
export const CHMI_DAILY_MAX_CACHED_FILES = 32;

export interface ChmiDailyServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

/** The kept time of a list: short when rows are missing from it, so that a whole one is seen soon. */
const listTtl = (count: number, whole: number): number =>
  count < whole ? CacheConfig.ttl.measuredReadings : CacheConfig.ttl.measuredStations;

export class ChmiDailyService {
  private places: GarnishJsonReader<ChmiPlaces>;
  private temperaturePage: GarnishJsonReader<ReadonlySet<string>>;
  private precipitationPage: GarnishJsonReader<ReadonlySet<string>>;
  private monthPage: GarnishJsonReader<ReadonlySet<string>>;
  private csv: GarnishJsonReader<ChmiDailyFile>;
  private month: GarnishJsonReader<ChmiDailyFile>;

  constructor(config: ChmiDailyServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, baseUrl = CHMI_DAILY_BASE_URL } = config;
    const common = {
      service: 'CHMI',
      contact: 'the Czech station history service',
      baseUrl,
      timeoutMs: Math.min(timeout, CHMI_DAILY_REQUEST_TIMEOUT_MS)
    } as const;
    this.places = createMeasuredReader({
      ...common,
      label: 'Czech daily station places',
      maxBytes: CHMI_DAILY_PLACES_MAX_RESPONSE_BYTES,
      unusableMessage: CHMI_DAILY_PLACES_UNUSABLE_MESSAGE,
      parse: parseChmiPlaces
    });
    const page = (label: string, unusableMessage: string, parse: (body: unknown) => ReadonlySet<string>) =>
      createMeasuredReader({
        ...common,
        label,
        maxBytes: CHMI_DAILY_PAGE_MAX_RESPONSE_BYTES,
        accept: 'text/html',
        unusableMessage,
        parse
      });
    this.temperaturePage = page('Czech daily temperature file list', CHMI_DAILY_TEMPERATURE_PAGE_UNUSABLE_MESSAGE, parseChmiTemperaturePage);
    this.precipitationPage = page('Czech daily precipitation file list', CHMI_DAILY_PRECIPITATION_PAGE_UNUSABLE_MESSAGE, parseChmiPrecipitationPage);
    this.monthPage = page('Czech daily month file list', CHMI_DAILY_MONTH_PAGE_UNUSABLE_MESSAGE, parseChmiMonthPage);
    // Every read of a file brings the parser of its own request.
    const refuse = (message: string) => (): never => {
      throw new Error(message);
    };
    this.csv = createMeasuredReader<ChmiDailyFile>({
      ...common,
      timeoutMs: Math.min(timeout, CHMI_DAILY_CSV_REQUEST_TIMEOUT_MS),
      label: 'Czech daily history file',
      maxBytes: CHMI_DAILY_CSV_MAX_RESPONSE_BYTES,
      accept: 'text/csv',
      cacheEntries: CHMI_DAILY_MAX_CACHED_FILES,
      unusableMessage: CHMI_DAILY_CSV_UNUSABLE_MESSAGE,
      parse: refuse(CHMI_DAILY_CSV_UNUSABLE_MESSAGE)
    });
    this.month = createMeasuredReader<ChmiDailyFile>({
      ...common,
      label: MONTH_LABEL,
      maxBytes: CHMI_DAILY_MONTH_MAX_RESPONSE_BYTES,
      cacheEntries: CHMI_DAILY_MAX_CACHED_FILES,
      unusableMessage: CHMI_DAILY_MONTH_UNUSABLE_MESSAGE,
      parse: refuse(CHMI_DAILY_MONTH_UNUSABLE_MESSAGE)
    });
  }

  /** Every place of every station, closed ones included. */
  async getPlaces(): Promise<ChmiPlaces> {
    return this.places.pull('getPlaces', 'chmi-daily-places', ({ readable }) => listTtl(readable, CHMI_DAILY_WHOLE_PLACE_ROWS), () =>
      this.places.read('getPlaces', PLACES_PATH, {})
    );
  }

  /** The stations that have both a file of highs and one of lows. */
  async getTemperatureStations(): Promise<ReadonlySet<string>> {
    const ttlFor = ({ size }: ReadonlySet<string>): number => listTtl(size, CHMI_DAILY_WHOLE_TEMPERATURE_FILES);
    return this.temperaturePage.pull('getTemperatureStations', 'chmi-daily-temperature-list', ttlFor, () =>
      this.temperaturePage.read('getTemperatureStations', `${CSV_PATH}/temperature/`, {})
    );
  }

  /** The stations that have a file of daily precipitation. */
  async getPrecipitationStations(): Promise<ReadonlySet<string>> {
    const ttlFor = ({ size }: ReadonlySet<string>): number => listTtl(size, CHMI_DAILY_WHOLE_PRECIPITATION_FILES);
    return this.precipitationPage.pull('getPrecipitationStations', 'chmi-daily-precipitation-list', ttlFor, () =>
      this.precipitationPage.read('getPrecipitationStations', `${CSV_PATH}/precipitation/`, {})
    );
  }

  /** The month files that lie in the folder itself, as `<station>-<YYYYMM>`. */
  async getMonthFiles(): Promise<ReadonlySet<string>> {
    return this.monthPage.pull('getMonthFiles', 'chmi-daily-month-list', CacheConfig.ttl.measuredReadings, () =>
      this.monthPage.read('getMonthFiles', `${MONTH_PATH}/`, {})
    );
  }

  /** All past years of one station and quantity. */
  async getHistory(stationId: string, element: ChmiElement): Promise<ChmiDailyFile> {
    // Both go into a URL and a key (G5).
    if (!isChmiStationId(stationId) || !isChmiElement(element)) throw new Error('Czech station file is not usable');
    return this.csv.pull('getHistory', `chmi-daily-csv-${stationId}-${element}`, CacheConfig.ttl.stationHistoryClosed, () =>
      this.csv.read('getHistory', `${CSV_PATH}/${FOLDERS[element]}/dly-${stationId}-${element}.csv`, {}, chmiCsvParser(stationId, element))
    );
  }

  /** One month, `YYYYMM`, of one station, from the folder itself (`''`) or from the month's own. No days when CHMI has no such file. */
  async getMonth(stationId: string, month: string, folder: string): Promise<ChmiDailyFile> {
    const isMonth = /^\d{4}(?:0[1-9]|1[0-2])$/.test(month);
    if (!isChmiStationId(stationId) || !isMonth || (folder !== '' && folder !== month.slice(4))) {
      throw new Error('Czech station month is not usable');
    }
    const ttlFor = (): number =>
      isChmiMonthOpen(month, Date.now()) ? CacheConfig.ttl.stationHistoryRecent : CacheConfig.ttl.stationHistoryClosed;
    const path = `${MONTH_PATH}/${folder === '' ? '' : `${folder}/`}dly-${stationId}-${month}.json`;
    try {
      return await this.month.pull('getMonth', `chmi-daily-month-${stationId}-${month}-${folder}`, ttlFor, () =>
        this.month.read('getMonth', path, {}, chmiMonthParser(stationId, month))
      );
    } catch (error) {
      // The reader's own fixed text. It has logged the failure, and nothing was stored.
      if (error instanceof Error && error.message === `${MONTH_LABEL} returned status 404`) return NO_CHMI_DAYS;
      throw error;
    }
  }
}
