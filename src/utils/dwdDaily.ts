/**
 * Daily station values of DWD (`climate/daily/kl` in the Climate Data Center): the parsers of the station list, of the
 * index of the historical files and of one zipped station file, the choice of files and stations, and the section's
 * notes. Pure, zero I/O. `DwdDailyService` fetches; `stationHistoryTable.ts` owns the limits, the coverage and the text.
 *
 * Posture (G4, G8, G87, G197, G206, G262, G272, G274, G281, G349, G408, G410):
 * - **Columns by trimmed name, never by position.** The two files of a station have them in another order, and a form
 *   code read as an amount would be rain that never fell.
 * - **`recent` holds about the last 550 days (500 are promised), `historical` ends with a past year.** The historical
 *   value holds on a day that both have, a day with no value included. A day in neither has no value.
 * - **An amount of 0 with a form code from 1 to 8 is a trace.** An amount above 0 with any code is that amount.
 * - **The hours of a day belong to the station and the year**, so they are read from the file's own table. Four texts are
 *   known. Any other gives "does not say", never a guess.
 * - **The place is the one of the days shown.** The station list has today's place only, so the file's own table of places
 *   decides, and both limits are tested again with it.
 * - A list with half of its rows is refused, or a town would lose its section for as long as it is cached. So are a file
 *   with a needed column missing or twice, a second value table, too many rows and no readable row. An unreadable table
 *   of places or hours does not refuse the file: the station is not used, or its hours are unknown.
 */

import type { UnitPreferences } from '../config/units.js';
import { calculateDistance } from './distance.js';
import { readZipEntries } from './kmz.js';
import { MEASURED_ELEVATION_RANGE_M, decimalOf, isPlausiblePosition, valueInRange } from './measuredNearby.js';
import {
  STATION_HISTORY_FIRST_DAY,
  STATION_HISTORY_RADIUS_KM,
  calendarDay,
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
  type StationHistoryNotes,
  type StationHistoryProduct,
  type StationHistoryProductName,
  type StationHistoryShown
} from './stationHistoryTable.js';
import { longDate, monthDayOf } from './stationHistoryText.js';

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/** Largest station list the service accepts (1.39 MB measured). */
export const DWD_DAILY_LIST_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/** Largest index page the service accepts (198 kB measured). */
export const DWD_DAILY_INDEX_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Largest zipped station file the service accepts (1.57 MB measured). */
export const DWD_DAILY_FILE_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/** Largest size of the three needed entries of a file together (11.7 MB measured). */
export const DWD_DAILY_MAX_INFLATED_BYTES = 32 * 1024 * 1024;
/** Most entries of a file (33 measured). */
export const DWD_DAILY_MAX_ZIP_ENTRIES = 64;
/** Most rows of a value table (87,642 measured). */
export const DWD_DAILY_MAX_ROWS = 120_000;
/** Most rows of the station list and most names in the index. */
export const DWD_DAILY_MAX_ENTRIES = 10_000;
/** Most rows read from the tables of places and hours (89 measured). */
const MAX_TABLE_ROWS = 5_000;

/** Fewest readable stations. Below it the list is refused. */
export const DWD_DAILY_MIN_STATIONS = 700;
/** Readable stations of a whole list, a little under the 1,386 seen. Below it the list is kept for minutes only. */
export const DWD_DAILY_WHOLE_LIST_STATIONS = 1_300;
/** Fewest files in the index. Below it the index is refused. */
export const DWD_DAILY_MIN_FILES = 600;
/** Files of a whole index, a little under the 1,285 seen. Below it the index is kept for minutes only. */
export const DWD_DAILY_WHOLE_INDEX_FILES = 1_200;

/** Yesterday (UTC) is due from this UTC hour on: DWD writes the recent files at about 14:45 UTC. */
export const DWD_DAILY_DUE_UTC_HOUR = 16;
/** Most stations tried for one product. */
export const DWD_DAILY_MAX_TRIES = 3;
/** A range that starts at most this many days before today is in `recent` alone. DWD promises 500 days. */
export const DWD_DAILY_RECENT_ONLY_DAYS = 490;
/** The longest span that `recent` was seen to hold. */
export const DWD_DAILY_RECENT_SPAN_DAYS = 550;
/** A station whose listed last day is at most this many days before today counts as open: the last day is that of the list. */
export const DWD_DAILY_OPEN_DAYS = 10;
/** Two places at least this far apart are a move. */
const MOVED_KM = 0.5;

/** Fixed message: the station list was not usable. */
export const DWD_DAILY_LIST_UNUSABLE_MESSAGE = 'German daily station list returned an unusable response';
/** Fixed message: the index was not usable. */
export const DWD_DAILY_INDEX_UNUSABLE_MESSAGE = 'German daily file index returned an unusable response';

export type DwdDailyPeriod = 'recent' | 'historical';

/** The subject of a file's fixed texts. */
export function dwdDailyFileLabel(period: DwdDailyPeriod): string {
  return `German daily station file (${period})`;
}

/** Fixed message: a station file was not usable. */
export function dwdDailyFileUnusableMessage(period: DwdDailyPeriod): string {
  return `${dwdDailyFileLabel(period)} returned an unusable response`;
}

// ---------------------------------------------------------------------------
// What the parsers share
// ---------------------------------------------------------------------------

function windows1252(body: unknown): string | undefined {
  const bytes = body instanceof ArrayBuffer ? new Uint8Array(body) : body;
  return bytes instanceof Uint8Array ? new TextDecoder('windows-1252').decode(bytes) : undefined;
}

/** `YYYYMMDD` as whole UTC days, else undefined. */
function compactDay(text: string): number | undefined {
  return /^\d{8}$/.test(text)
    ? calendarDay(Number(text.slice(0, 4)), Number(text.slice(4, 6)), Number(text.slice(6)))
    : undefined;
}

/** Whole UTC days as `YYYYMMDD`. */
export function compactDayText(day: number): string {
  return dayText(day).replaceAll('-', '');
}

// ---------------------------------------------------------------------------
// The station list
// ---------------------------------------------------------------------------

/** One station of the list, open or closed, at its present or last place. */
export interface DwdDailyStation {
  /** Five digits; they go into URLs and cache keys. */
  stationId: string;
  /** Upstream text. Render it through `singleLineText`. */
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  /** The listed period in whole UTC days, both inclusive. An open station ends on the day of the list. */
  firstDay: number;
  lastDay: number;
}

export interface DwdDailyList {
  /** The readable rows, the measure of a whole list. */
  readable: number;
  stations: DwdDailyStation[];
}

/** Number, first day, last day, height, latitude, longitude, name of 40 characters. */
const LIST_LINE = /^(\d{5}) (\d{8}) (\d{8}) +(-?\d+) +(-?\d+\.\d+) +(-?\d+\.\d+) (.{40}) /;

/**
 * The stations of the list. Throws a fixed error when the body is not bytes, has too many lines or fewer than
 * `DWD_DAILY_MIN_STATIONS` readable ones. A line that cannot be read is left out, and so is a number that stands twice.
 */
export function parseDwdDailyStations(body: unknown): DwdDailyList {
  const unusable = (): Error => new Error(DWD_DAILY_LIST_UNUSABLE_MESSAGE);
  const lines = windows1252(body)?.split('\n');
  if (lines === undefined || lines.length > DWD_DAILY_MAX_ENTRIES) throw unusable();
  const stations: DwdDailyStation[] = [];
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const line of lines) {
    const match = LIST_LINE.exec(line);
    if (match === null) continue;
    const [, stationId, first, last, height, lat, lon, paddedName] = match;
    const firstDay = compactDay(first);
    const lastDay = compactDay(last);
    const latitude = Number(lat);
    const longitude = Number(lon);
    // A height of 0 is one here: such stations stand at the coast. `+ 0` turns `-0` into 0.
    const elevationM = valueInRange(Number(height) + 0, MEASURED_ELEVATION_RANGE_M);
    if (firstDay === undefined || lastDay === undefined || elevationM === undefined) continue;
    if (!isPlausiblePosition(latitude, longitude)) continue;
    if (seen.has(stationId)) repeated.add(stationId);
    seen.add(stationId);
    stations.push({ stationId, name: paddedName.trim(), latitude, longitude, elevationM, firstDay, lastDay });
  }
  const readable = seen.size - repeated.size;
  if (readable < DWD_DAILY_MIN_STATIONS) throw unusable();
  return { readable, stations: stations.filter((station) => !repeated.has(station.stationId)) };
}

// ---------------------------------------------------------------------------
// The index of the historical files
// ---------------------------------------------------------------------------

/** One historical file. Its name holds its first and last day. */
export interface DwdHistoricalFile {
  stationId: string;
  firstDay: number;
  lastDay: number;
}

export interface DwdDailyIndex {
  /** The files with a readable name, the measure of a whole index. */
  readable: number;
  /** The file of each station. Of two, while DWD rewrites the folder, the one that goes on longer. */
  files: Map<string, DwdHistoricalFile>;
}

/**
 * The files that the folder's page names. Throws a fixed error when the page is not bytes, is cut before the end of its
 * list, names too many files or fewer than `DWD_DAILY_MIN_FILES`.
 */
export function parseDwdDailyIndex(body: unknown): DwdDailyIndex {
  const unusable = (): Error => new Error(DWD_DAILY_INDEX_UNUSABLE_MESSAGE);
  const page = windows1252(body);
  if (page === undefined || !page.includes('</pre>')) throw unusable();
  const names = new Set<string>();
  const files = new Map<string, DwdHistoricalFile>();
  for (const [name, stationId, first, last] of page.matchAll(/tageswerte_KL_(\d{5})_(\d{8})_(\d{8})_hist\.zip/g)) {
    const firstDay = compactDay(first);
    const lastDay = compactDay(last);
    // The page has each name twice, as the link and as its text.
    if (firstDay === undefined || lastDay === undefined || firstDay > lastDay || names.has(name)) continue;
    names.add(name);
    if (names.size > DWD_DAILY_MAX_ENTRIES) throw unusable();
    const held = files.get(stationId);
    if (held === undefined || lastDay > held.lastDay) files.set(stationId, { stationId, firstDay, lastDay });
  }
  if (names.size < DWD_DAILY_MIN_FILES) throw unusable();
  return { readable: names.size, files };
}

// ---------------------------------------------------------------------------
// One station file
// ---------------------------------------------------------------------------

/** Where the station stood in some days. */
export interface DwdPlace {
  /** Both inclusive. An open place ends at infinity. */
  firstDay: number;
  lastDay: number;
  latitude: number;
  longitude: number;
  elevationM: number;
  /** Upstream text. Render it through `singleLineText`. */
  name: string;
}

/** `utc` and `cet` are the two known forms of an element; every other text is `unknown`. */
export type DwdHours = 'utc' | 'cet' | 'unknown';

interface HoursPeriod {
  firstDay: number;
  lastDay: number;
  hours: DwdHours;
}

/** The elements of the table of hours that are used. */
const HOURS_TEXTS = {
  TXK: { utc: '00:00 - 24:00 UTC gemessen', cet: '21:30 VT. - 21:30 MEZ (bis 1986 MOZ)' },
  TNK: { utc: '00:00 - 24:00 UTC gemessen', cet: '21:30 VT. - 21:30 MEZ (bis 1986 MOZ)' },
  RSK: { utc: '06:00 - 06:00 FT. UTC (05:51-05:50 FT.UTC)', cet: '07:30 - 07:30 FT. MEZ (bis 1986 MOZ)' }
} as const;
type Element = keyof typeof HOURS_TEXTS;

/** One station and period: every readable day from 1940 on, ascending, in arrays of one length. `NaN` is no value. */
export interface DwdDailyFile {
  stationId: string;
  days: Int32Array;
  high: Float64Array;
  low: Float64Array;
  precip: Float64Array;
  /** 1 where the amount is 0 and the station noted precipitation. */
  trace: Uint8Array;
  places: DwdPlace[];
  hours: Record<Element, HoursPeriod[]>;
}

/** The number of a station as a file has it, with or without its leading zeros or spaces. */
function isStation(cell: string, stationId: string): boolean {
  const digits = cell.trim();
  return /^\d{1,5}$/.test(digits) && digits.padStart(5, '0') === stationId;
}

/** Where the wanted columns stand, by trimmed name; undefined when one is missing or stands there twice. */
function columnsOf<const N extends readonly string[]>(header: readonly string[], names: N): { [K in keyof N]: number } | undefined {
  const cells = header.map((cell) => cell.trim());
  const columns = names.map((name) => (cells.indexOf(name) === cells.lastIndexOf(name) ? cells.indexOf(name) : -1));
  return columns.includes(-1) ? undefined : (columns as { [K in keyof N]: number });
}

/** The rows of a small table with as many cells as its header, as arrays of the wanted cells. Empty when it cannot be read. */
function smallTable(bytes: Uint8Array | undefined, names: readonly string[]): string[][] {
  const [header, ...rows] = (windows1252(bytes) ?? '').split(/\r?\n/);
  const cells = header.split(';');
  const columns = columnsOf(cells, names);
  if (columns === undefined || rows.length > MAX_TABLE_ROWS) return [];
  return rows.flatMap((row) => {
    const values = row.split(';');
    return values.length === cells.length ? [columns.map((column) => values[column].trim())] : [];
  });
}

function parsePlaces(bytes: Uint8Array | undefined, stationId: string): DwdPlace[] {
  const rows = smallTable(bytes, [
    'Stations_id', 'Stationshoehe', 'Geogr.Breite', 'Geogr.Laenge', 'von_datum', 'bis_datum', 'Stationsname'
  ]);
  return rows.flatMap(([id, height, lat, lon, from, to, name]) => {
    const firstDay = compactDay(from);
    // The last place has no end.
    const lastDay = to === '' ? Infinity : compactDay(to);
    const latitude = decimalOf(lat);
    const longitude = decimalOf(lon);
    const elevationM = valueInRange(decimalOf(height), MEASURED_ELEVATION_RANGE_M);
    if (!isStation(id, stationId) || firstDay === undefined || lastDay === undefined) return [];
    if (latitude === undefined || longitude === undefined || elevationM === undefined) return [];
    return isPlausiblePosition(latitude, longitude) ? [{ firstDay, lastDay, latitude, longitude, elevationM, name }] : [];
  });
}

function parseHours(bytes: Uint8Array | undefined, stationId: string): Record<Element, HoursPeriod[]> {
  const periods: Record<Element, HoursPeriod[]> = { TXK: [], TNK: [], RSK: [] };
  // The lines at the end of this file (the legend, the date) have fewer cells than the header.
  for (const [id, from, to, element, text] of smallTable(bytes, ['Stations_ID', 'Von_Datum', 'Bis_Datum', 'Parameter', 'Zusatz-Info'])) {
    const firstDay = compactDay(from);
    const lastDay = compactDay(to);
    if (!isStation(id, stationId) || firstDay === undefined || lastDay === undefined) continue;
    if (element !== 'TXK' && element !== 'TNK' && element !== 'RSK') continue;
    const known = HOURS_TEXTS[element];
    periods[element].push({ firstDay, lastDay, hours: text === known.utc ? 'utc' : text === known.cet ? 'cet' : 'unknown' });
  }
  return periods;
}

const VALUE_COLUMNS = ['STATIONS_ID', 'MESS_DATUM', 'TXK', 'TNK', 'RSK', 'RSKF'] as const;

/** The value table. It can hold 88,000 rows, so it is walked and never split. Undefined when it is refused. */
function parseValues(text: string, stationId: string): Omit<DwdDailyFile, 'stationId' | 'places' | 'hours'> | undefined {
  const headerEnd = text.indexOf('\n');
  if (headerEnd === -1) return undefined;
  const header = text.slice(0, headerEnd).split(';');
  const columns = columnsOf(header, VALUE_COLUMNS);
  if (columns === undefined) return undefined;
  /** For each cell of a row, which wanted column it is, or -1. */
  const wantedAt = header.map((_, index) => columns.indexOf(index));

  const firstKept = isoDayNumber(STATION_HISTORY_FIRST_DAY) ?? 0;
  const rows: Array<{ day: number; high: number; low: number; precip: number; trace: number }> = [];
  const seen = new Set<number>();
  const cells = VALUE_COLUMNS.map(() => '');
  let count = 0;
  let readable = 0;
  for (let start = headerEnd + 1; start < text.length; ) {
    const found = text.indexOf('\n', start);
    const end = found === -1 ? text.length : found;
    const line = text.slice(start, end);
    start = end + 1;
    if (line.trim() === '') continue;
    count += 1;
    if (count > DWD_DAILY_MAX_ROWS) return undefined;

    let cell = 0;
    for (let from = 0; from <= line.length; cell += 1) {
      const semicolon = line.indexOf(';', from);
      const to = semicolon === -1 ? line.length : semicolon;
      const wanted = wantedAt[cell] ?? -1;
      if (wanted >= 0) cells[wanted] = line.slice(from, to).trim();
      from = to + 1;
    }
    const day = compactDay(cells[1]);
    if (cell !== header.length || !isStation(cells[0], stationId) || day === undefined) continue;
    readable += 1;
    if (day < firstKept || seen.has(day)) continue;
    seen.add(day);
    const { high, low } = plausibleHighLow(decimalOf(cells[2]), decimalOf(cells[3]));
    const precip = plausibleAmount(decimalOf(cells[4]));
    const form = decimalOf(cells[5]);
    const trace = precip === 0 && form !== undefined && Number.isInteger(form) && form >= 1 && form <= 8;
    rows.push({ day, high: high ?? NaN, low: low ?? NaN, precip: precip ?? NaN, trace: trace ? 1 : 0 });
  }
  if (readable === 0) return undefined;
  rows.sort((a, b) => a.day - b.day);
  return {
    days: Int32Array.from(rows, (row) => row.day),
    high: Float64Array.from(rows, (row) => row.high),
    low: Float64Array.from(rows, (row) => row.low),
    precip: Float64Array.from(rows, (row) => row.precip),
    trace: Uint8Array.from(rows, (row) => row.trace)
  };
}

/**
 * The days, places and hours of one zipped file. Throws the period's fixed error when the archive or its value table
 * is refused for a reason named in the module comment.
 */
export function parseDwdDailyFile(body: unknown, stationId: string, period: DwdDailyPeriod): DwdDailyFile {
  const unusable = (): Error => new Error(dwdDailyFileUnusableMessage(period));
  const bytes = body instanceof ArrayBuffer ? new Uint8Array(body) : body;
  if (!(bytes instanceof Uint8Array)) throw unusable();
  const placesName = `Metadaten_Geographie_${stationId}.txt`;
  const hoursName = `Metadaten_Parameter_klima_tag_${stationId}.txt`;
  let entries: Map<string, Uint8Array>;
  try {
    entries = readZipEntries(bytes, (name) => name.startsWith('produkt_klima_tag_') || name === placesName || name === hoursName, {
      maxCompressedBytes: DWD_DAILY_FILE_MAX_RESPONSE_BYTES,
      maxInflatedBytes: DWD_DAILY_MAX_INFLATED_BYTES,
      maxEntries: DWD_DAILY_MAX_ZIP_ENTRIES
    });
  } catch {
    // Its fixed texts name a KMZ.
    throw unusable();
  }
  const tables = [...entries.keys()].filter((name) => name.startsWith('produkt_klima_tag_'));
  const values = tables.length === 1 ? parseValues(windows1252(entries.get(tables[0])) ?? '', stationId) : undefined;
  if (values === undefined) throw unusable();
  return {
    stationId,
    ...values,
    places: parsePlaces(entries.get(placesName), stationId),
    hours: parseHours(entries.get(hoursName), stationId)
  };
}

// ---------------------------------------------------------------------------
// Which files and which stations
// ---------------------------------------------------------------------------

/** The files of one station that can hold days of the range. */
export interface DwdFilesToRead {
  historical?: DwdHistoricalFile;
  recent: boolean;
}

export interface DwdDailyCandidate {
  station: DwdDailyStation;
  distanceKm: number;
  files: DwdFilesToRead;
}

/** Whether a range needs the index of the historical files. */
export function needsDwdIndex(startDate: string, nowMs: number): boolean {
  const start = isoDayNumber(startDate);
  return start !== undefined && dayOfInstant(nowMs) - start > DWD_DAILY_RECENT_ONLY_DAYS;
}

/** The stations in reach whose period overlaps the range, nearest first. No cut here: the files and the height come first. */
export function listDwdStations(
  stations: readonly DwdDailyStation[],
  latitude: number,
  longitude: number,
  startDate: string,
  lastDate: string,
  nowMs: number
): Array<{ station: DwdDailyStation; distanceKm: number }> {
  const start = isoDayNumber(startDate);
  const last = isoDayNumber(lastDate);
  if (start === undefined || last === undefined) return [];
  const openFrom = dayOfInstant(nowMs) - DWD_DAILY_OPEN_DAYS;
  return stationsInReach(
    stations.filter((station) => station.firstDay <= last && (station.lastDay >= start || station.lastDay >= openFrom)),
    latitude,
    longitude
  );
}

function filesOf(
  station: DwdDailyStation,
  historical: DwdHistoricalFile | undefined,
  start: number,
  last: number,
  today: number
): DwdFilesToRead {
  const checkedTo = historical?.lastDay ?? -Infinity;
  return {
    ...(historical !== undefined && historical.firstDay <= last && historical.lastDay >= start ? { historical } : {}),
    // Worth asking for when the range and the station both go on after the checked file, into the span of `recent`.
    recent:
      last > checkedTo &&
      station.lastDay > checkedTo &&
      last >= today - DWD_DAILY_RECENT_SPAN_DAYS &&
      station.lastDay >= today - DWD_DAILY_RECENT_SPAN_DAYS
  };
}

/** The stations with the files to read. Without an index that is `recent` alone; with one, a station with no file falls out. */
export function withDwdFiles(
  listed: ReadonlyArray<{ station: DwdDailyStation; distanceKm: number }>,
  index: DwdDailyIndex | undefined,
  startDate: string,
  lastDate: string,
  nowMs: number
): DwdDailyCandidate[] {
  if (index === undefined) return listed.map((entry) => ({ ...entry, files: { recent: true } }));
  const start = isoDayNumber(startDate) ?? 0;
  const last = isoDayNumber(lastDate) ?? 0;
  return listed.flatMap((entry) => {
    const files = filesOf(entry.station, index.files.get(entry.station.stationId), start, last, dayOfInstant(nowMs));
    return files.recent || files.historical !== undefined ? [{ ...entry, files }] : [];
  });
}

/** The candidates near the point's elevation, then the first three. */
export function limitDwdCandidates(candidates: readonly DwdDailyCandidate[], elevationM: number): DwdDailyCandidate[] {
  return candidates.filter(({ station }) => isNearElevation(station.elevationM, elevationM)).slice(0, DWD_DAILY_MAX_TRIES);
}

// ---------------------------------------------------------------------------
// The days of one station
// ---------------------------------------------------------------------------

/** One day with the file that it came from. */
interface DwdDay extends StationHistoryDay {
  day: number;
  period: DwdDailyPeriod;
  file: DwdDailyFile;
}

/** The files of one station as they were read. */
export interface DwdStationFiles {
  historical?: DwdDailyFile;
  recent?: DwdDailyFile;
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

const orNull = (value: number): number | null => (Number.isNaN(value) ? null : value);

/** The table's days that a file has. The historical one goes first, so its day holds, with or without a value. */
function daysOf(files: DwdStationFiles, tableDates: readonly string[]): DwdDay[] {
  return tableDates.flatMap((date) => {
    const day = isoDayNumber(date) ?? NaN;
    for (const period of ['historical', 'recent'] as const) {
      const file = files[period];
      const at = file === undefined ? -1 : indexOfDay(file.days, day);
      if (file === undefined || at < 0) continue;
      return [{
        date,
        day,
        high: orNull(file.high[at]),
        low: orNull(file.low[at]),
        precipMm: orNull(file.precip[at]),
        trace: file.trace[at] === 1,
        period,
        file
      }];
    }
    return [];
  });
}

function hasValue(day: StationHistoryDay, product: StationHistoryProductName): boolean {
  return product === 'precip' ? day.precipMm !== null : day.high !== null || day.low !== null;
}

/** The place of a day in the file that the day came from. Of two that cover it, the later in the table. */
function placeOf({ file, day }: DwdDay): DwdPlace | undefined {
  return file.places.filter((place) => place.firstDay <= day && day <= place.lastDay).at(-1);
}

export interface DwdProduct extends StationHistoryProduct {
  days: readonly DwdDay[];
}

/** What the section is about. */
export interface DwdHistoryRange {
  latitude: number;
  longitude: number;
  tableDates: readonly string[];
  requestedDays: number;
  nowMs: number;
}

/**
 * One station's days for one product, or undefined when it does not qualify: too few values, no place for the last day
 * with one, or a place that is out of reach.
 */
export function dwdProduct(
  product: StationHistoryProductName,
  files: DwdStationFiles,
  { latitude, longitude, tableDates, nowMs }: DwdHistoryRange,
  elevationM: number
): DwdProduct | undefined {
  const days = daysOf(files, tableDates);
  if (!hasStationHistoryCoverage(days, product, tableDates, lastDueDate(nowMs, DWD_DAILY_DUE_UTC_HOUR))) return undefined;
  const valued = days.filter((day) => hasValue(day, product));
  const last = valued.at(-1);
  const place = last === undefined ? undefined : placeOf(last);
  if (last === undefined || place === undefined) return undefined;
  const distanceKm = calculateDistance(latitude, longitude, place.latitude, place.longitude);
  if (!(distanceKm <= STATION_HISTORY_RADIUS_KM) || !isNearElevation(place.elevationM, elevationM)) return undefined;
  const places = [...new Set(valued.flatMap((day) => placeOf(day) ?? []))];
  return {
    stationId: last.file.stationId,
    name: place.name,
    distanceKm,
    elevationM: place.elevationM,
    moved: places.some((a) =>
      places.some((b) => calculateDistance(a.latitude, a.longitude, b.latitude, b.longitude) >= MOVED_KM)
    ),
    days
  };
}

// ---------------------------------------------------------------------------
// The notes and the section
// ---------------------------------------------------------------------------

const HEADING = 'Measured by DWD stations (Germany)';
const TRACE_NOTE = 'trace: the station noted precipitation, but its amount is 0.0 mm.';
const CREDIT =
  'Source: Deutscher Wetterdienst (DWD), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.';
const OLD_CLOCK = 'Central European Time (local mean time until 1986)';

function hoursOf({ file, day }: DwdDay, element: Element): DwdHours {
  const covering = file.hours[element].filter((period) => period.firstDay <= day && day <= period.lastDay);
  const [first] = covering;
  return first !== undefined && covering.every((period) => period.hours === first.hours) ? first.hours : 'unknown';
}

/** The hours of one day of a product. A high and a low with different hours have none that one sentence could say. */
function dayHours(day: DwdDay, product: StationHistoryProductName): DwdHours {
  if (product === 'precip') return hoursOf(day, 'RSK');
  const both = [...(day.high === null ? [] : [hoursOf(day, 'TXK')]), ...(day.low === null ? [] : [hoursOf(day, 'TNK')])];
  return both.every((hours) => hours === both[0]) ? both[0] : 'unknown';
}

/** Days in a row with the same hours. */
interface HoursRun {
  hours: Exclude<DwdHours, 'unknown'>;
  first: DwdDay;
  last: DwdDay;
}

/**
 * How far the hours of `edge` go on towards the day `stop`, by the table of its own file. The date of a change comes from
 * there: with a value missing beside it, the days with values would move it.
 */
function hoursReach(edge: DwdDay, stop: number, name: StationHistoryProductName): number {
  const hours = dayHours(edge, name);
  const step = Math.sign(stop - edge.day);
  let day = edge.day;
  while (day + step !== stop && dayHours({ ...edge, day: day + step }, name) === hours) day += step;
  return day;
}

/** One run, or two when the hours changed once. Undefined when a day is unknown, or when they changed more than once. */
function hoursRuns(product: DwdProduct, name: StationHistoryProductName): HoursRun[] | undefined {
  const runs: HoursRun[] = [];
  for (const day of product.days) {
    if (!hasValue(day, name)) continue;
    const hours = dayHours(day, name);
    if (hours === 'unknown') return undefined;
    const run = runs.at(-1);
    if (run?.hours === hours) run.last = day;
    else runs.push({ hours, first: day, last: day });
  }
  return runs.length === 1 || runs.length === 2 ? runs : undefined;
}

/** The last day of the hours before a change, and the first day of those after it. Two files that contradict each other give the days with values. */
function changeDays([before, after]: HoursRun[], name: StationHistoryProductName): { until: number; from: number } {
  const until = hoursReach(before.last, after.first.day, name);
  const from = hoursReach(after.first, before.last.day, name);
  return until < from ? { until, from } : { until: before.last.day, from: after.first.day };
}

function hoursNotes(shown: StationHistoryShown, temperature: DwdProduct | undefined, precip: DwdProduct | undefined): string[] {
  const label = shown.temperatureLabel;
  const verb = label === 'High and low' ? 'cover' : 'covers';
  const temperatureText = (hours: HoursRun['hours']): string =>
    hours === 'utc'
      ? `${label} ${verb} 00:00 to 24:00 UTC of the date.`
      : `${label} ${verb} 21:30 on the day before to 21:30 on the date, ${OLD_CLOCK}.`;
  const precipText = (hours: HoursRun['hours'], afterOldTemperature = false): string =>
    hours === 'utc'
      ? 'Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day.'
      : `Precipitation covers 07:30 on the date to 07:30 on the next day, ${afterOldTemperature ? 'in the same time' : OLD_CLOCK}.`;
  /** One paragraph for each run. */
  const paragraphs = (runs: HoursRun[], name: StationHistoryProductName, text: (index: number) => string): string[] => {
    if (runs.length === 1) return [text(0)];
    const { until, from } = changeDays(runs, name);
    return [`Until ${longDate(dayText(until))}: ${text(0)}`, `From ${longDate(dayText(from))}: ${text(1)}`];
  };
  const change = (runs: HoursRun[], name: StationHistoryProductName): string => (runs.length === 1 ? '' : JSON.stringify(changeDays(runs, name)));

  const temperatureRuns = temperature && hoursRuns(temperature, 'temperature');
  const precipRuns = precip && hoursRuns(precip, 'precip');
  const known: string[] = [];
  const together =
    temperatureRuns !== undefined &&
    precipRuns !== undefined &&
    temperatureRuns.length === precipRuns.length &&
    change(temperatureRuns, 'temperature') === change(precipRuns, 'precip');
  if (together) {
    known.push(
      ...paragraphs(temperatureRuns, 'temperature', (index) => {
        const { hours } = temperatureRuns[index];
        return `${temperatureText(hours)} ${precipText(precipRuns[index].hours, hours === 'cet')}`;
      })
    );
  } else {
    if (temperatureRuns) known.push(...paragraphs(temperatureRuns, 'temperature', (index) => temperatureText(temperatureRuns[index].hours)));
    if (precipRuns) known.push(...paragraphs(precipRuns, 'precip', (index) => precipText(precipRuns[index].hours)));
  }
  if (known.length > 0) known.push(`${known.pop()} These are not local calendar days.`);

  const unknown = [
    ...(temperature && !temperatureRuns && label ? label.toLowerCase().split(' and ') : []),
    ...(precip && !precipRuns ? ['precipitation'] : [])
  ];
  if (unknown.length === 0) return known;
  const subject = unknown.length > 1 ? `${unknown.slice(0, -1).join(', ')} and ${unknown.at(-1)}` : unknown[0];
  return [...known, `DWD's file does not say in a known form which hours ${subject} ${unknown.length > 1 ? 'cover' : 'covers'}.`];
}

/** The line on values from the file whose check is not completed. None when every value shown is from the other. */
function recentNotes(shownDays: readonly DwdDay[], tableDates: readonly string[]): string[] {
  const dates = (period: DwdDailyPeriod): string[] =>
    shownDays.filter((day) => day.period === period).map((day) => day.date).sort();
  const firstRecent = dates('recent').at(0);
  if (firstRecent === undefined) return [];
  const lastChecked = dates('historical').at(-1);
  const opening =
    lastChecked !== undefined && lastChecked >= firstRecent
      ? "Some of these values come from DWD's recent file."
      : `Values from ${monthDayOf(firstRecent, tableDates)} on come from DWD's recent file.`;
  return [`${opening} Its quality check is not completed, so they can still change.`];
}

/** The section, or `''` when no product qualified. */
export function formatDwdHistory(
  temperature: DwdProduct | undefined,
  precip: DwdProduct | undefined,
  { tableDates, requestedDays }: Pick<DwdHistoryRange, 'tableDates' | 'requestedDays'>,
  prefs: UnitPreferences
): string {
  const notes = (shown: StationHistoryShown): StationHistoryNotes => ({
    hours: hoursNotes(shown, temperature, precip),
    later: recentNotes([
      ...(temperature?.days ?? []).filter((day) => hasValue(day, 'temperature')),
      ...(precip?.days ?? []).filter((day) => hasValue(day, 'precip'))
    ], tableDates)
  });
  return formatStationHistory(
    {
      heading: HEADING,
      ...(temperature ? { temperature } : {}),
      ...(precip ? { precip } : {}),
      tableDates,
      requestedDays,
      notes,
      traceNote: TRACE_NOTE,
      credit: CREDIT
    },
    prefs
  );
}
