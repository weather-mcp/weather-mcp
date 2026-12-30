/**
 * Daily station values of the Czech Hydrometeorological Institute (Český hydrometeorologický ústav, CHMI) on its open
 * data server: the parsers of the table of places, of the folder pages and of the two kinds of value files, the choice of
 * stations and files, and the section's text. Pure, zero I/O. `ChmiDailyService` fetches; `stationHistoryTable.ts` owns
 * the limits and the coverage.
 *
 * Posture (G4, G8, G13, G197, G262, G272, G274, G280, G281, G349, G410, G413, G418):
 * - **Two sources.** One CSV file for each station and quantity ends with a past year (CHMI renews it by the end of
 *   February). One JSON file for each station and month holds the later days. The CSV holds on a day that both have, a day
 *   with no usable value included. A day in neither has no value.
 * - **The two formats differ in more than the wrapper:** the names of two columns, the seconds of a stamp, the quality as
 *   a number or as a text, and a comma at the end of each CSV row. Columns are read by name, never by position.
 * - **The day of a value is the date in its stamp.** High and low are stamped 20:00 UTC and cover the 24 hours before;
 *   precipitation is stamped 06:00 UTC and covers the 24 hours after. CHMI does not say so: it was checked against its
 *   10-minute and hourly values. A row with another clock time is another quantity and is left out.
 * - **Names are compared whole:** `TMInoc` stands beside `TMI`.
 * - **Quality:** 0 good and 5 not known count, 3 counts and is marked as estimated, every other code is no value.
 * - **`T` with an amount of 0 is a trace.**
 * - **The place is the one of the days shown,** from CHMI's table of all places. Two different places on the day that
 *   decides: the station is not used. `GEOGR1` is the longitude. A height of 0, or none, is no height, and gives no place.
 * - A list or page with half of its rows is refused, or a town would lose its section for as long as it is cached.
 */

import type { UnitPreferences } from '../config/units.js';
import { chmiTableRows, isChmiStationId } from './chmiObservations.js';
import { calculateDistance } from './distance.js';
import { MEASURED_ELEVATION_RANGE_M, decimalOf, isPlausiblePosition, valueInRange } from './measuredNearby.js';
import {
  STATION_HISTORY_FIRST_DAY,
  STATION_HISTORY_MOVED_KM,
  STATION_HISTORY_RADIUS_KM,
  dayOfInstant,
  dayText,
  formatStationHistory,
  hasStationHistoryCoverage,
  isNearElevation,
  isoDayNumber,
  lastDueDate,
  plausibleAmount,
  plausibleHighLow,
  stationsInReach,
  type StationHistoryDay,
  type StationHistoryProduct,
  type StationHistoryProductName
} from './stationHistoryTable.js';

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/** Largest table of places the service accepts (664 kB measured). */
export const CHMI_DAILY_PLACES_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
/** Largest folder page the service accepts (414 kB measured). */
export const CHMI_DAILY_PAGE_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Largest CSV file the service accepts (4.8 MB measured). */
export const CHMI_DAILY_CSV_MAX_RESPONSE_BYTES = 40 * 1024 * 1024;
/** Largest month file the service accepts (147 kB measured). */
export const CHMI_DAILY_MONTH_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Most rows of the table of places (5,576 seen). */
export const CHMI_DAILY_MAX_PLACE_ROWS = 20_000;
/** Fewest readable rows of it, and those of a whole one, a little under what was seen. */
export const CHMI_DAILY_MIN_PLACE_ROWS = 2_800;
export const CHMI_DAILY_WHOLE_PLACE_ROWS = 5_200;
/** The same for the stations with both a high and a low (555 seen). */
export const CHMI_DAILY_MIN_TEMPERATURE_FILES = 300;
export const CHMI_DAILY_WHOLE_TEMPERATURE_FILES = 520;
/** The same for the stations with precipitation (1,531 seen). */
export const CHMI_DAILY_MIN_PRECIPITATION_FILES = 765;
export const CHMI_DAILY_WHOLE_PRECIPITATION_FILES = 1_440;
/** Most names read from one page. */
export const CHMI_DAILY_MAX_NAMES = 10_000;
/** Most rows of a CSV file. The one of Praha, Klementinum begins in 1775 and has about 91,700. */
export const CHMI_DAILY_MAX_CSV_ROWS = 120_000;
/** Most rows of a month file (1,534 seen). */
export const CHMI_DAILY_MAX_MONTH_ROWS = 10_000;

/** Most stations tried for one product. */
export const CHMI_DAILY_MAX_TRIES = 2;
/** Most value files asked for in one section, whatever they are for and however they end. */
export const CHMI_DAILY_MAX_FILES = 8;
/** Precipitation has a station of its own only up to this many months, or each month would be read twice. */
export const CHMI_DAILY_OWN_PRECIP_MONTHS = 3;
/** CHMI writes the month files at 12:30 to 12:41 UTC, with values up to the day before yesterday. */
export const CHMI_DAILY_DUE_UTC_HOUR = 13;
/**
 * Until this day of a month the folder's page says where the file of the month before lies. CHMI moved it on the
 * 3rd in three of four months seen in 2026, and on the 5th, a Monday, in the fourth. It states no rule. 7 leaves
 * room for a 3rd before a weekend with holidays (Easter).
 */
export const CHMI_DAILY_PAGE_UNTIL_DATE = 7;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Fixed messages
// ---------------------------------------------------------------------------

export const CHMI_DAILY_PLACES_UNUSABLE_MESSAGE = 'Czech daily station places returned an unusable response';
export const CHMI_DAILY_TEMPERATURE_PAGE_UNUSABLE_MESSAGE = 'Czech daily temperature file list returned an unusable response';
export const CHMI_DAILY_PRECIPITATION_PAGE_UNUSABLE_MESSAGE = 'Czech daily precipitation file list returned an unusable response';
export const CHMI_DAILY_MONTH_PAGE_UNUSABLE_MESSAGE = 'Czech daily month file list returned an unusable response';
export const CHMI_DAILY_CSV_UNUSABLE_MESSAGE = 'Czech daily history file returned an unusable response';
export const CHMI_DAILY_MONTH_UNUSABLE_MESSAGE = 'Czech daily month file returned an unusable response';

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

/** Where a station stood in some days. */
export interface ChmiPlace {
  /** Whole UTC days, both inclusive. */
  firstDay: number;
  lastDay: number;
  latitude: number;
  longitude: number;
  elevationM: number;
  /** Upstream text. Render it through `singleLineText`. */
  name: string;
}

export interface ChmiPlaces {
  /** The readable rows, those with no height included: the measure of a whole table. */
  readable: number;
  stations: Map<string, ChmiPlace[]>;
}

/** The UTC day of a stamp with seconds, else undefined. */
function dayOfStamp(text: unknown): number | undefined {
  const match = typeof text === 'string' ? /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}Z$/.exec(text) : null;
  return match === null ? undefined : isoDayNumber(match[1]);
}

/** Every place of every station. Throws a fixed error for no table, too many rows or too few readable ones. */
export function parseChmiPlaces(body: unknown): ChmiPlaces {
  const columns = ['WSI', 'BEGIN_DATE', 'END_DATE', 'FULL_NAME', 'GEOGR2', 'GEOGR1', 'ELEVATION'];
  const stations = new Map<string, ChmiPlace[]>();
  let readable = 0;
  for (const [id, begin, end, name, lat, lon, height] of chmiTableRows(
    body, columns, CHMI_DAILY_MAX_PLACE_ROWS, CHMI_DAILY_PLACES_UNUSABLE_MESSAGE
  )) {
    const firstDay = dayOfStamp(begin);
    const lastDay = dayOfStamp(end);
    if (!isChmiStationId(id) || firstDay === undefined || lastDay === undefined || firstDay > lastDay) continue;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !isPlausiblePosition(lat, lon)) continue;
    readable += 1;
    const elevationM = height === 0 ? undefined : valueInRange(height, MEASURED_ELEVATION_RANGE_M);
    if (elevationM === undefined) continue;
    const place = { firstDay, lastDay, latitude: lat, longitude: lon, elevationM, name: typeof name === 'string' ? name : '' };
    const held = stations.get(id);
    if (held === undefined) stations.set(id, [place]);
    else held.push(place);
  }
  if (readable < CHMI_DAILY_MIN_PLACE_ROWS) throw new Error(CHMI_DAILY_PLACES_UNUSABLE_MESSAGE);
  return { readable, stations };
}

// ---------------------------------------------------------------------------
// Folder pages
// ---------------------------------------------------------------------------

/** The names in the links of a whole page that `pattern` matches, as its groups. */
function linksOf(body: unknown, pattern: RegExp, message: string): string[][] {
  if (typeof body !== 'string' || !body.includes('</pre>')) throw new Error(message);
  const found: string[][] = [];
  for (const [, ...groups] of body.matchAll(pattern)) {
    if (!isChmiStationId(groups[0])) continue;
    found.push(groups);
    if (found.length > CHMI_DAILY_MAX_NAMES) throw new Error(message);
  }
  return found;
}

/** The stations that have a file of highs and one of lows. */
export function parseChmiTemperaturePage(body: unknown): ReadonlySet<string> {
  const message = CHMI_DAILY_TEMPERATURE_PAGE_UNUSABLE_MESSAGE;
  const links = linksOf(body, /href="dly-([0-9-]+)-(TMA|TMI)\.csv"/g, message);
  const withLow = new Set(links.flatMap(([id, element]) => (element === 'TMI' ? [id] : [])));
  const both = new Set(links.flatMap(([id, element]) => (element === 'TMA' && withLow.has(id) ? [id] : [])));
  if (both.size < CHMI_DAILY_MIN_TEMPERATURE_FILES) throw new Error(message);
  return both;
}

/** The stations that have a file of daily precipitation. */
export function parseChmiPrecipitationPage(body: unknown): ReadonlySet<string> {
  const message = CHMI_DAILY_PRECIPITATION_PAGE_UNUSABLE_MESSAGE;
  const stations = new Set(linksOf(body, /href="dly-([0-9-]+)-SRA\.csv"/g, message).map(([id]) => id));
  if (stations.size < CHMI_DAILY_MIN_PRECIPITATION_FILES) throw new Error(message);
  return stations;
}

/** The month files that lie in the folder itself, as `<station>-<YYYYMM>`. There can be none. */
export function parseChmiMonthPage(body: unknown): ReadonlySet<string> {
  return new Set(
    linksOf(body, /href="dly-([0-9-]+)-(\d{6})\.json"/g, CHMI_DAILY_MONTH_PAGE_UNUSABLE_MESSAGE).map(([id, month]) => `${id}-${month}`)
  );
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** The daily high, the daily low and the daily precipitation. */
export type ChmiElement = 'TMA' | 'TMI' | 'SRA';
const ELEMENTS: readonly ChmiElement[] = ['TMA', 'TMI', 'SRA'];
/** The clock time, UTC, in the rows of an element. */
const CLOCK: Readonly<Record<ChmiElement, string>> = { TMA: '20:00', TMI: '20:00', SRA: '06:00' };

export function isChmiElement(value: unknown): value is ChmiElement {
  return ELEMENTS.some((element) => element === value);
}

/** The days of one element that a file has, ascending, in arrays of one length. `NaN` is no value. */
export interface ChmiSeries {
  days: Int32Array;
  values: Float64Array;
  /** 1 where the amount is 0 and flagged as too small to measure. */
  trace: Uint8Array;
  /** 1 where CHMI estimated the value. */
  estimated: Uint8Array;
}

/** What one file holds, from 1940 on. */
export interface ChmiDailyFile {
  /** The last day with a readable row, usable or not. Undefined for a file with none of the elements. */
  lastDay?: number;
  series: Partial<Record<ChmiElement, ChmiSeries>>;
}

/** For a month file that CHMI does not have: its days have no value. */
export const NO_CHMI_DAYS: ChmiDailyFile = { series: {} };

interface ValueRow {
  element: unknown;
  clock: unknown;
  stamp: unknown;
  value: number | undefined;
  flag: unknown;
  quality: number | undefined;
}

/** Collects the rows of one file. A day with two different rows has no value. */
class SeriesBuilder {
  private readonly days: Record<ChmiElement, Map<number, { content: string; value: number; trace: boolean; estimated: boolean }>> = {
    TMA: new Map(),
    TMI: new Map(),
    SRA: new Map()
  };
  private readonly firstKept = isoDayNumber(STATION_HISTORY_FIRST_DAY) ?? 0;
  private lastDay: number | undefined;

  add({ element, clock, stamp, value, flag, quality }: ValueRow): void {
    if (!isChmiElement(element) || clock !== CLOCK[element] || typeof stamp !== 'string') return;
    const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::00)?Z$/.exec(stamp);
    const day = match === null ? undefined : isoDayNumber(match[1]);
    if (match === null || day === undefined || match[2] !== clock) return;
    // A flag that is no text could hide a trace, so the row is as good as missing.
    if (typeof flag !== 'string' && flag !== null && flag !== undefined) return;
    if (this.lastDay === undefined || day > this.lastDay) this.lastDay = day;
    if (day < this.firstKept) return;

    const content = `${value} ${String(flag)} ${quality}`;
    const held = this.days[element].get(day);
    if (held !== undefined) {
      if (held.content !== content) held.value = NaN;
      return;
    }
    const isUsable = quality === 0 || quality === 3 || quality === 5;
    const plausible = element === 'SRA' ? plausibleAmount(value) : plausibleHighLow(value, undefined).high;
    this.days[element].set(day, {
      content,
      value: isUsable && plausible !== null ? plausible : NaN,
      trace: element === 'SRA' && flag === 'T' && value === 0,
      estimated: quality === 3
    });
  }

  build(): ChmiDailyFile {
    const series: ChmiDailyFile['series'] = {};
    for (const element of ELEMENTS) {
      if (this.days[element].size === 0) continue;
      const rows = [...this.days[element]].sort(([a], [b]) => a - b);
      series[element] = {
        days: Int32Array.from(rows, ([day]) => day),
        values: Float64Array.from(rows, ([, row]) => row.value),
        trace: Uint8Array.from(rows, ([, row]) => (row.trace ? 1 : 0)),
        estimated: Uint8Array.from(rows, ([, row]) => (row.estimated ? 1 : 0))
      };
    }
    return { ...(this.lastDay === undefined ? {} : { lastDay: this.lastDay }), series };
  }
}

const CSV_COLUMNS = ['STATION', 'ELEMENT', 'TIMEFUNC', 'DT', 'VALUE', 'FLAG', 'QUALITY'] as const;

/** A line without its line end and without the one comma that CHMI puts behind the last cell. */
const csvLine = (line: string): string => line.trim().replace(/,$/, '');

/**
 * The parser of the CSV file of one station and element. The file can hold 92,000 rows, so it is walked and never split.
 * It throws one fixed error for a body whose last line has no line end (a cut file), a header without a needed name or
 * with one twice, too many rows, or no row of the station and element asked for.
 */
export function chmiCsvParser(stationId: string, element: ChmiElement): (body: unknown) => ChmiDailyFile {
  return (body) => {
    const unusable = (): Error => new Error(CHMI_DAILY_CSV_UNUSABLE_MESSAGE);
    // CHMI ends every row with a line end. Without the last one the file was cut inside a row, and its later days are
    // missing: refused, or that would be kept for a day. A file cut exactly between two rows cannot be told from a whole one.
    if (typeof body !== 'string' || !body.endsWith('\n')) throw unusable();
    const headerEnd = body.indexOf('\n');
    const header = csvLine(headerEnd === -1 ? '' : body.slice(0, headerEnd)).split(',');
    const columns = CSV_COLUMNS.map((name) => (header.indexOf(name) === header.lastIndexOf(name) ? header.indexOf(name) : -1));
    if (columns.includes(-1)) throw unusable();

    const builder = new SeriesBuilder();
    let count = 0;
    for (let start = headerEnd + 1; start < body.length; ) {
      const found = body.indexOf('\n', start);
      const end = found === -1 ? body.length : found;
      const line = csvLine(body.slice(start, end));
      start = end + 1;
      if (line === '') continue;
      count += 1;
      if (count > CHMI_DAILY_MAX_CSV_ROWS) throw unusable();
      const cells = line.split(',');
      // An empty last cell is lost with the comma behind it, so such a row is one cell short.
      if (cells.length !== header.length && cells.length !== header.length - 1) continue;
      const [station, name, clock, stamp, value, flag, quality] = columns.map((column) => cells[column]);
      if (station !== stationId || name !== element) continue;
      builder.add({ element: name, clock, stamp, value: decimalOf(value), flag, quality: decimalOf(quality) });
    }
    const file = builder.build();
    if (file.lastDay === undefined) throw unusable();
    return file;
  };
}

/**
 * The parser of the file of one station and month, `YYYYMM`. A row of another month is dropped, because the file of that
 * month has the say on its days. It throws one fixed error for a file with no row of the station in the month. One that
 * measures none of the elements gives a file with no days.
 */
export function chmiMonthParser(stationId: string, month: string): (body: unknown) => ChmiDailyFile {
  const stampStart = `${month.slice(0, 4)}-${month.slice(4)}-`;
  return (body) => {
    const columns = ['STATION', 'ELEMENT', 'VTYPE', 'DT', 'VAL', 'FLAG', 'QUALITY'];
    const rows = chmiTableRows(body, columns, CHMI_DAILY_MAX_MONTH_ROWS, CHMI_DAILY_MONTH_UNUSABLE_MESSAGE)
      .filter(([station, , , stamp]) => station === stationId && typeof stamp === 'string' && stamp.startsWith(stampStart));
    if (rows.length === 0) throw new Error(CHMI_DAILY_MONTH_UNUSABLE_MESSAGE);
    const builder = new SeriesBuilder();
    const numberOf = (cell: unknown): number | undefined => (typeof cell === 'number' ? cell : undefined);
    for (const [, element, clock, stamp, value, flag, quality] of rows) {
      builder.add({ element, clock, stamp, value: numberOf(value), flag, quality: numberOf(quality) });
    }
    return builder.build();
  };
}

// ---------------------------------------------------------------------------
// Which stations
// ---------------------------------------------------------------------------

/** One station at the place that it had in the range. */
export interface ChmiDailyStation {
  stationId: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  places: readonly ChmiPlace[];
}

export interface ChmiDailyCandidate {
  station: ChmiDailyStation;
  distanceKm: number;
}

const isSamePosition = (a: ChmiPlace, b: ChmiPlace): boolean =>
  a.latitude === b.latitude && a.longitude === b.longitude && a.elevationM === b.elevationM;

/**
 * The stations in reach, nearest first, each at its place on the last day or else at its latest one in the range. No cut
 * here: the file and the height come first. A station with two places during the whole range can never be used.
 */
export function listChmiStations(
  { stations }: ChmiPlaces,
  latitude: number,
  longitude: number,
  startDate: string,
  lastDate: string
): ChmiDailyCandidate[] {
  const start = isoDayNumber(startDate);
  const last = isoDayNumber(lastDate);
  if (start === undefined || last === undefined) return [];
  const listed: ChmiDailyStation[] = [];
  for (const [stationId, places] of stations) {
    const inRange = places.filter((place) => place.firstDay <= last && place.lastDay >= start);
    if (inRange.length === 0) continue;
    const place = inRange.reduce((best, next) =>
      next.lastDay > best.lastDay || (next.lastDay === best.lastDay && next.firstDay > best.firstDay) ? next : best
    );
    const throughout = inRange.filter((other) => other.firstDay <= start && other.lastDay >= last);
    if (throughout.some((other) => !isSamePosition(other, throughout[0]))) continue;
    listed.push({ stationId, latitude: place.latitude, longitude: place.longitude, elevationM: place.elevationM, places });
  }
  return stationsInReach(listed, latitude, longitude);
}

/** The candidates that have the product's file and stand near the point's elevation, then the first two. */
export function limitChmiCandidates(
  candidates: readonly ChmiDailyCandidate[],
  page: ReadonlySet<string>,
  elevationM: number
): ChmiDailyCandidate[] {
  return candidates
    .filter(({ station }) => page.has(station.stationId) && isNearElevation(station.elevationM, elevationM))
    .slice(0, CHMI_DAILY_MAX_TRIES);
}

// ---------------------------------------------------------------------------
// Which files
// ---------------------------------------------------------------------------

const yearOf = (day: number): number => Number(dayText(day).slice(0, 4));
/** `YYYYMM` of a day. */
const monthOf = (day: number): string => dayText(day).slice(0, 7).replace('-', '');

/** What the choice of files depends on. */
export interface ChmiRange {
  startDate: string;
  /** Yesterday at the latest. */
  lastDate: string;
  nowMs: number;
}

/** Whether a range needs the CSV files: it begins before this year (UTC). */
export function needsChmiCsv({ startDate, nowMs }: ChmiRange): boolean {
  const start = isoDayNumber(startDate);
  return start !== undefined && yearOf(start) < yearOf(dayOfInstant(nowMs));
}

/**
 * The months, `YYYYMM` ascending, whose files to read: those of this year and, once the last day of the CSV files is
 * known, those of last year after it. A month counts when the range has a day of it that can have a value by now (the day
 * before yesterday at the latest) and on which the station had a place.
 */
export function chmiMonths({ startDate, lastDate, nowMs }: ChmiRange, places: readonly ChmiPlace[], csvLastDay?: number): string[] {
  const start = isoDayNumber(startDate);
  const last = isoDayNumber(lastDate);
  if (start === undefined || last === undefined) return [];
  const today = dayOfInstant(nowMs);
  const thisYear = isoDayNumber(`${yearOf(today)}-01-01`) ?? today;
  const lastYear = isoDayNumber(`${yearOf(today) - 1}-01-01`) ?? today;
  const first = csvLastDay === undefined ? thisYear : Math.min(thisYear, Math.max(lastYear, csvLastDay + 1));
  const months = new Set<string>();
  for (let day = Math.max(start, first); day <= Math.min(last, today - 2); day++) {
    if (places.some((place) => place.firstDay <= day && day <= place.lastDay)) months.add(monthOf(day));
  }
  return [...months];
}

/** `YYYYMM` of the month before the present one, UTC. */
function lastMonth(nowMs: number): string {
  const today = dayOfInstant(nowMs);
  return monthOf(today - Number(dayText(today).slice(8)));
}

/** Whether the folder's page must say where one of these files lies: in the first days of a month, for the month before. */
export function needsChmiMonthPage(months: readonly string[], nowMs: number): boolean {
  return new Date(nowMs).getUTCDate() <= CHMI_DAILY_PAGE_UNTIL_DATE && months.includes(lastMonth(nowMs));
}

/** A month file's folder: `''` for the running month, else the month's own. A page that could not be read is null. */
export function chmiMonthFolder(stationId: string, month: string, nowMs: number, page: ReadonlySet<string> | null | undefined): string {
  if (month === monthOf(dayOfInstant(nowMs))) return '';
  return month === lastMonth(nowMs) && page?.has(`${stationId}-${month}`) ? '' : month.slice(4);
}

/** The other folder that last month's file can be in while CHMI may move it. Undefined for every other month and time. */
export function otherChmiMonthFolder(month: string, nowMs: number, folder: string): string | undefined {
  if (month !== lastMonth(nowMs) || !needsChmiMonthPage([month], nowMs)) return undefined;
  return folder === '' ? month.slice(4) : '';
}

/** Whether the files of a month are rewritten every day: the running month and the one before. */
export function isChmiMonthOpen(month: string, nowMs: number): boolean {
  return month >= lastMonth(nowMs);
}

/**
 * How many files the plan needs with one station for both products, as far as it is known before a file is read. Over
 * `CHMI_DAILY_MAX_FILES` none is asked for, so that a long range costs CHMI nothing.
 */
export function chmiFirstPlanSize(range: ChmiRange, station: ChmiDailyStation, has: { temperature: boolean; precip: boolean }): number {
  const csv = needsChmiCsv(range) ? (has.temperature ? 2 : 0) + (has.precip ? 1 : 0) : 0;
  return csv + chmiMonths(range, station.places).length;
}

// ---------------------------------------------------------------------------
// The days of one station
// ---------------------------------------------------------------------------

/** The files of one station as they were read. */
export interface ChmiStationFiles {
  /** One for each element of the product, or none when the range needs none. */
  csv: readonly ChmiDailyFile[];
  months: readonly ChmiDailyFile[];
}

interface Found {
  value: number | null;
  trace: boolean;
  estimated: boolean;
}

/** The place of a day in a list, by halving. -1 when the day is not there. */
function indexOfDay(days: Int32Array, day: number): number {
  let low = 0;
  let high = days.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (days[middle] === day) return middle;
    if (days[middle] < day) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}

/** One value: the first file that has the day decides, with or without a value. The CSV files go first. */
function findValue({ csv, months }: ChmiStationFiles, element: ChmiElement, day: number): Found {
  for (const { series } of [...csv, ...months]) {
    const found = series[element];
    const at = found === undefined ? -1 : indexOfDay(found.days, day);
    if (found === undefined || at < 0) continue;
    if (Number.isNaN(found.values[at])) break;
    return { value: found.values[at], trace: found.trace[at] === 1, estimated: found.estimated[at] === 1 };
  }
  return { value: null, trace: false, estimated: false };
}

function daysOf(files: ChmiStationFiles, tableDates: readonly string[]): StationHistoryDay[] {
  return tableDates.map((date) => {
    const day = isoDayNumber(date) ?? NaN;
    const [highest, lowest, rain] = ELEMENTS.map((element) => findValue(files, element, day));
    return {
      date,
      ...plausibleHighLow(highest.value, lowest.value),
      precipMm: rain.value,
      trace: rain.trace,
      estimatedHigh: highest.estimated,
      estimatedLow: lowest.estimated,
      estimatedPrecip: rain.estimated
    };
  });
}

/** What the section is about. */
export interface ChmiHistoryRange {
  latitude: number;
  longitude: number;
  tableDates: readonly string[];
  requestedDays: number;
  nowMs: number;
}

/**
 * One station's days for one product, or undefined when it does not qualify: too few values, no place or two different
 * ones for the last day with a value, or a place that is out of reach.
 */
export function chmiProduct(
  product: StationHistoryProductName,
  files: ChmiStationFiles,
  { stationId, places }: ChmiDailyStation,
  { latitude, longitude, tableDates, nowMs }: ChmiHistoryRange,
  elevationM: number
): StationHistoryProduct | undefined {
  const days = daysOf(files, tableDates);
  // The day before yesterday is due from the hour on at which the files are written.
  if (!hasStationHistoryCoverage(days, product, tableDates, lastDueDate(nowMs - DAY_MS, CHMI_DAILY_DUE_UTC_HOUR))) return undefined;
  const placesOn = (date: string): ChmiPlace[] => {
    const day = isoDayNumber(date) ?? NaN;
    return places.filter((place) => place.firstDay <= day && day <= place.lastDay);
  };
  const valued = days.filter((day) => (product === 'precip' ? day.precipMm !== null : day.high !== null || day.low !== null));
  const lastPlaces = placesOn(valued.at(-1)?.date ?? '');
  const place = lastPlaces.at(-1);
  if (place === undefined || lastPlaces.some((other) => !isSamePosition(other, place))) return undefined;
  const distanceKm = calculateDistance(latitude, longitude, place.latitude, place.longitude);
  if (!(distanceKm <= STATION_HISTORY_RADIUS_KM) || !isNearElevation(place.elevationM, elevationM)) return undefined;
  const stood = [...new Set(valued.flatMap((day) => placesOn(day.date)))];
  return {
    stationId,
    name: place.name,
    distanceKm,
    elevationM: place.elevationM,
    moved: stood.some((a) =>
      stood.some((b) => calculateDistance(a.latitude, a.longitude, b.latitude, b.longitude) >= STATION_HISTORY_MOVED_KM)
    ),
    days
  };
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

const HOURS =
  "High and low cover 20:00 UTC on the day before to 20:00 UTC on the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days. CHMI's files give only the two clock times; which day they belong to was checked against its 10-minute and hourly values of December 2026.";

/** The section, or `''` when no product qualified. */
export function formatChmiHistory(
  temperature: StationHistoryProduct | undefined,
  precip: StationHistoryProduct | undefined,
  { tableDates, requestedDays }: Pick<ChmiHistoryRange, 'tableDates' | 'requestedDays'>,
  prefs: UnitPreferences
): string {
  return formatStationHistory(
    {
      heading: 'Measured by CHMI stations (Czechia)',
      ...(temperature ? { temperature } : {}),
      ...(precip ? { precip } : {}),
      tableDates,
      requestedDays,
      notes: () => ({ hours: [HOURS], later: ['Some of the stations belong to partners of the institute.'] }),
      traceNote: 'trace: precipitation too small to measure.',
      estimatedNote: '† estimated by CHMI, not measured. A total has the mark when at least one of its days was estimated.',
      credit:
        'Source: Czech Hydrometeorological Institute (ČHMÚ), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.'
    },
    prefs
  );
}
