/**
 * MeteoSwiss station history: the pure half. It reads MeteoSwiss's station list, data inventory and
 * daily CSV files, picks the stations and the days, and tests the box. No I/O and no clock: the
 * caller passes `nowMs`. The service imports from here, never the reverse.
 *
 * Posture (G4, G5, G8, G56, G87, G160, G162, G197, G206, G246, G262, G272, G274):
 * - A body that is not the expected shape throws one fixed text and is never cached. An inventory
 *   with no row owned by `MeteoSchweiz` is refused, because a renamed owner must not read as "no
 *   station near". A day file with no readable row is refused. A file whose rows all end before 1940
 *   is valid and empty.
 * - The owner comes from the inventory only. The station list's own owner column is never read: it
 *   says `MeteoSchweiz, SLF` at Davos, and a test on it would drop the station.
 * - Every file is Windows-1252 bytes. Station names are decoded as that, and a test reads fixtures
 *   as `Buffer`, never as UTF-8.
 * - Columns are found by header name. Dates are `DD.MM.YYYY HH:MM`, rebuilt as a day number, and a
 *   date that does not exist is no date (G272). Nothing here reads a date through `new Date(text)`.
 * - Values are range-checked here, so "is there anything to show" and the render read the same row
 *   (G262). A blank cell and an impossible value are both no value (`NaN`), and the day stays,
 *   because `historical` wins by day: a day it holds with a blank cell is not filled from `recent`.
 * - A closed series leaves a file with blank cells, not a missing file, so coverage counts values,
 *   never rows.
 * - The list's dates only propose a candidate; the file decides. A value that is already published
 *   is shown whenever it is there, and the due hour decides only what counts against coverage (G274).
 * - The section text is built here too, from values the caller already chose. Every station name is
 *   upstream text and follows a server-owned label (G203).
 */

import type { UnitPreferences } from '../config/units.js';
import { calculateDistance } from './distance.js';
import { isWithinElevationLimit } from './elevationLimit.js';
import { expectedDates } from './acisObserved.js';
import { formatDistanceFromKm, formatElevationFromM, formatTemperatureFromC } from './unitFormat.js';
import { amountText, monthDayOf } from './stationHistoryText.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** A station is used only within this distance of the point. */
export const METEOSWISS_RADIUS_KM = 25;
/** A station is used only when its elevation is within this many metres of the point's. */
export const METEOSWISS_ELEVATION_LIMIT_M = 200;
/** A station qualifies when its values reach this share of the due days. */
export const METEOSWISS_MIN_COVERAGE = 0.8;
/** At most this many stations are tried for each product. */
export const METEOSWISS_MAX_CANDIDATES = 2;
/** Daily rows render up to this many days; above it only the totals do. */
export const METEOSWISS_MAX_ROWS_SHOWN = 31;
/** The whole section waits at most this long once the main answer is ready. */
export const METEOSWISS_SECTION_WAIT_MS = 12_000;
/** The response limit, in decoded bytes. At least 8 times the largest file measured (6.46 MB). */
export const METEOSWISS_MAX_RESPONSE_BYTES = 67_108_864;
/** The file cache holds at most this many files. */
export const METEOSWISS_MAX_FILES = 32;
/** A station list longer than this is refused. */
export const METEOSWISS_MAX_STATIONS = 10_000;
/** An inventory with more rows than this is refused. */
export const METEOSWISS_MAX_INVENTORY_ROWS = 200_000;
/** A day file with more data rows than this is refused. */
export const METEOSWISS_MAX_DAY_ROWS = 100_000;
/** The earliest day kept from a file. */
export const METEOSWISS_FIRST_DAY = '1940-01-01';
/** Yesterday (UTC) is due from this UTC hour on. */
export const METEOSWISS_DUE_UTC_HOUR = 12;
/** A value from the last this many days may not be checked yet. */
export const METEOSWISS_UNCHECKED_DAYS = 62;
/** Automatic measurement began in 1981; earlier values were read by hand, at hours MeteoSwiss does not state. */
export const METEOSWISS_AUTOMATIC_SINCE = '1981-01-01';
/** The box around Switzerland. A box is a routing gate, never a claim of coverage (G53). */
export const METEOSWISS_BOX = { minLat: 45.8, maxLat: 47.9, minLon: 5.9, maxLon: 10.6 } as const;
/** The only owner whose series are used, as the inventory spells it. */
export const METEOSWISS_OWNER = 'MeteoSchweiz';
/** The fixed text of every refused body. It names no station, place or URL. */
export const METEOSWISS_UNUSABLE_MESSAGE = 'MeteoSwiss returned an unusable response';

export type MeteoSwissProduct = 'temperature' | 'precip';
export type MeteoSwissPeriod = 'historical' | 'recent';

/** MeteoSwiss's parameter short names for the three series used. */
export const METEOSWISS_PARAMETERS = { high: 'tre200dx', low: 'tre200dn', precip: 'rre150d0' } as const;

const TEMPERATURE_RANGE_C = { min: -70, max: 50 } as const;
const PRECIPITATION_RANGE_MM = { min: 0, max: 500 } as const;
const DAY_MS = 86_400_000;
const CODE_PATTERN = /^[A-Z0-9]{3}$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One usable entry of the station list. */
export interface MeteoSwissStation {
  /** Three capital letters or digits; it goes into a URL and a cache key. */
  code: string;
  /** Upstream text, empty when the list had none. Render it through `singleLineText`. */
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number;
}

/** The listed period of one series, in whole UTC days since 1970-01-01. `toDay` is null for an open series. */
export interface MeteoSwissSpan {
  fromDay: number;
  toDay: number | null;
}

/** The listed periods of the three series of one station, for the owner `MeteoSchweiz` only. */
export interface MeteoSwissInventoryEntry {
  high?: MeteoSwissSpan;
  low?: MeteoSwissSpan;
  precip?: MeteoSwissSpan;
}

export type MeteoSwissInventory = ReadonlyMap<string, MeteoSwissInventoryEntry>;

/**
 * One parsed day file, in compact form. The four arrays have one entry per kept day, in ascending
 * day order. A day number is whole UTC days since 1970-01-01. `NaN` is no value.
 */
export interface MeteoSwissFile {
  station: string;
  days: Int32Array;
  high: Float64Array;
  low: Float64Array;
  precip: Float64Array;
}

export interface MeteoSwissCandidate {
  station: MeteoSwissStation;
  distanceKm: number;
  /** The period in which the product can have a file: for temperature, the union of the high's and the low's. */
  span: MeteoSwissSpan;
}

/** A day that a file holds. A blank or impossible cell is null. */
export interface MeteoSwissDay {
  /** `YYYY-MM-DD`, the day of the file's own date. */
  date: string;
  high: number | null;
  low: number | null;
  precip: number | null;
  source: MeteoSwissPeriod;
}

// ---------------------------------------------------------------------------
// Small readers
// ---------------------------------------------------------------------------

function unusable(): Error {
  return new Error(METEOSWISS_UNUSABLE_MESSAGE);
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const SWISS_DATE_PATTERN = /^(\d{2})\.(\d{2})\.(\d{4}) \d{2}:\d{2}$/;
const VALUE_PATTERN = /^-?\d+(\.\d+)?$/;

function dayText(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** Whole UTC days for a real calendar date, else undefined. It must print back the same (G272). */
function calendarDay(year: number, month: number, date: number): number | undefined {
  const ms = Date.UTC(year, month - 1, date);
  if (!Number.isFinite(ms)) {
    return undefined;
  }
  const check = new Date(ms);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date) {
    return undefined;
  }
  return ms / DAY_MS;
}

/** `YYYY-MM-DD` as whole UTC days, else undefined. */
function isoDayNumber(date: string): number | undefined {
  const match = ISO_DATE_PATTERN.exec(date);
  return match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : undefined;
}

/** `DD.MM.YYYY HH:MM` as whole UTC days, any time of day, else undefined. */
function swissDayNumber(text: string): number | undefined {
  const match = SWISS_DATE_PATTERN.exec(text);
  return match ? calendarDay(Number(match[3]), Number(match[2]), Number(match[1])) : undefined;
}

const FIRST_DAY_NUMBER = isoDayNumber(METEOSWISS_FIRST_DAY) as number;

function plainNumber(text: string): number | undefined {
  if (!VALUE_PATTERN.test(text)) {
    return undefined;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

function inRange(value: number | undefined, min: number, max: number): number | undefined {
  return value !== undefined && value >= min && value <= max ? value : undefined;
}

// ---------------------------------------------------------------------------
// Bytes
// ---------------------------------------------------------------------------

const DECODER = new TextDecoder('windows-1252');

/**
 * Bytes (`Uint8Array`, which a `Buffer` is, or `ArrayBuffer`) as Windows-1252 text. Anything else,
 * an empty body or a body over `METEOSWISS_MAX_RESPONSE_BYTES` throws (G111).
 */
export function decodeMeteoSwissBytes(body: unknown): string {
  let bytes: Uint8Array;
  if (body instanceof Uint8Array) {
    bytes = body;
  } else if (body instanceof ArrayBuffer) {
    bytes = new Uint8Array(body);
  } else {
    throw unusable();
  }
  if (bytes.byteLength === 0 || bytes.byteLength > METEOSWISS_MAX_RESPONSE_BYTES) {
    throw unusable();
  }
  return DECODER.decode(bytes);
}

// ---------------------------------------------------------------------------
// The box
// ---------------------------------------------------------------------------

/** True when the point lies in the box around Switzerland, edges included. A routing gate only. */
export function isInMeteoSwissBox(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= METEOSWISS_BOX.minLat &&
    latitude <= METEOSWISS_BOX.maxLat &&
    longitude >= METEOSWISS_BOX.minLon &&
    longitude <= METEOSWISS_BOX.maxLon
  );
}

// ---------------------------------------------------------------------------
// The two lists
// ---------------------------------------------------------------------------

function cleanLine(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/** The header and the data lines of a small list. Blank lines are dropped. */
function tableLines(text: string, maxRows: number): { header: string[]; rows: string[] } {
  const lines = text.split('\n').map(cleanLine);
  const header = (lines[0] ?? '').split(';');
  const rows = lines.slice(1).filter(line => line.trim() !== '');
  if (rows.length > maxRows) {
    throw unusable();
  }
  return { header, rows };
}

function requiredColumns(header: readonly string[], names: readonly string[]): number[] {
  const found = names.map(name => header.indexOf(name));
  // A column named twice is refused: either place could hold the values (D8).
  if (found.some((index, i) => index === -1 || header.lastIndexOf(names[i] as string) !== index)) {
    throw unusable();
  }
  return found;
}

/**
 * The usable stations of the station list. A body that is not bytes, is empty, lacks a needed column,
 * has more than `METEOSWISS_MAX_STATIONS` rows or has no usable station throws (G4, G8). A bad member
 * is skipped (G197): a code that is not three capital letters or digits, a coordinate that is not a
 * finite in-range decimal, an elevation that is not a decimal. A missing name does not drop it. The
 * first of a repeated code stays. The list's owner column is never read.
 */
export function parseMeteoSwissStations(body: unknown): MeteoSwissStation[] {
  const { header, rows } = tableLines(decodeMeteoSwissBytes(body), METEOSWISS_MAX_STATIONS);
  const [codeCol, nameCol, heightCol, latCol, lonCol] = requiredColumns(header, [
    'station_abbr',
    'station_name',
    'station_height_masl',
    'station_coordinates_wgs84_lat',
    'station_coordinates_wgs84_lon'
  ]) as [number, number, number, number, number];
  const seen = new Set<string>();
  const out: MeteoSwissStation[] = [];
  for (const row of rows) {
    const cells = row.split(';');
    if (cells.length !== header.length) {
      continue;
    }
    const code = cells[codeCol] as string;
    const latitude = inRange(plainNumber(cells[latCol] as string), -90, 90);
    const longitude = inRange(plainNumber(cells[lonCol] as string), -180, 180);
    const elevationM = plainNumber(cells[heightCol] as string);
    if (!CODE_PATTERN.test(code) || seen.has(code) || latitude === undefined || longitude === undefined || elevationM === undefined) {
      continue;
    }
    seen.add(code);
    out.push({ code, name: (cells[nameCol] as string).trim(), latitude, longitude, elevationM });
  }
  if (out.length === 0) {
    throw unusable();
  }
  return out;
}

/** A Map, so that an inherited name such as `constructor` finds nothing (G117). */
const INVENTORY_KEYS: ReadonlyMap<string, keyof MeteoSwissInventoryEntry> = new Map([
  [METEOSWISS_PARAMETERS.high, 'high'],
  [METEOSWISS_PARAMETERS.low, 'low'],
  [METEOSWISS_PARAMETERS.precip, 'precip']
] as const);

/**
 * The listed period of each series of each station, from the data inventory, for rows owned by
 * `MeteoSchweiz` and for the three series used. A body that is not bytes, is empty, lacks a needed
 * column, has more than `METEOSWISS_MAX_INVENTORY_ROWS` rows or has no such row throws, so a renamed
 * owner never reads as "no station near" (G4). A row with a bad code, an unreadable first day, or a
 * closing day that is neither blank nor a real date is skipped. The first of a repeated series stays.
 */
export function parseMeteoSwissInventory(body: unknown): MeteoSwissInventory {
  const { header, rows } = tableLines(decodeMeteoSwissBytes(body), METEOSWISS_MAX_INVENTORY_ROWS);
  const [codeCol, paramCol, sinceCol, tillCol, ownerCol] = requiredColumns(header, [
    'station_abbr',
    'parameter_shortname',
    'data_since',
    'data_till',
    'owner'
  ]) as [number, number, number, number, number];
  const out = new Map<string, MeteoSwissInventoryEntry>();
  let used = 0;
  for (const row of rows) {
    const cells = row.split(';');
    if (cells.length !== header.length || cells[ownerCol] !== METEOSWISS_OWNER) {
      continue;
    }
    const key = INVENTORY_KEYS.get(cells[paramCol] as string);
    const code = cells[codeCol] as string;
    const fromDay = swissDayNumber(cells[sinceCol] as string);
    const tillText = cells[tillCol] as string;
    const toDay = tillText === '' ? null : swissDayNumber(tillText);
    if (key === undefined || !CODE_PATTERN.test(code) || fromDay === undefined || toDay === undefined) {
      continue;
    }
    let entry = out.get(code);
    if (entry === undefined) {
      entry = {};
      out.set(code, entry);
    }
    if (entry[key] === undefined) {
      entry[key] = { fromDay, toDay };
      used++;
    }
  }
  if (used === 0) {
    throw unusable();
  }
  return out;
}

// ---------------------------------------------------------------------------
// Candidates
// ---------------------------------------------------------------------------

function overlaps(span: MeteoSwissSpan, startDay: number, endDay: number): boolean {
  return span.fromDay <= endDay && (span.toDay === null || span.toDay >= startDay);
}

function unionSpan(a: MeteoSwissSpan, b: MeteoSwissSpan): MeteoSwissSpan {
  return {
    fromDay: Math.min(a.fromDay, b.fromDay),
    toDay: a.toDay === null || b.toDay === null ? null : Math.max(a.toDay, b.toDay)
  };
}

/**
 * Step one of the choice, with no elevation: every station with the owner `MeteoSchweiz` in the
 * inventory, within `METEOSWISS_RADIUS_KM`, whose listed period overlaps the range, nearest first,
 * then by code. For temperature the high's period AND the low's period must each overlap (a station
 * can start its high and its low on different days). The list proposes; the file decides. No cut to
 * two here: the elevation test comes first (`limitMeteoSwissCandidates`).
 */
export function listMeteoSwissCandidates(
  stations: readonly MeteoSwissStation[],
  inventory: MeteoSwissInventory,
  product: MeteoSwissProduct,
  latitude: number,
  longitude: number,
  startDate: string,
  endDate: string
): MeteoSwissCandidate[] {
  const startDay = isoDayNumber(startDate);
  const endDay = isoDayNumber(endDate);
  if (startDay === undefined || endDay === undefined || endDay < startDay) {
    return [];
  }
  const found: MeteoSwissCandidate[] = [];
  for (const station of stations) {
    const entry = inventory.get(station.code);
    if (entry === undefined) {
      continue;
    }
    let span: MeteoSwissSpan | undefined;
    if (product === 'temperature') {
      if (entry.high === undefined || entry.low === undefined) {
        continue;
      }
      if (!overlaps(entry.high, startDay, endDay) || !overlaps(entry.low, startDay, endDay)) {
        continue;
      }
      span = unionSpan(entry.high, entry.low);
    } else {
      if (entry.precip === undefined || !overlaps(entry.precip, startDay, endDay)) {
        continue;
      }
      span = entry.precip;
    }
    const distanceKm = calculateDistance(latitude, longitude, station.latitude, station.longitude);
    if (Number.isFinite(distanceKm) && distanceKm <= METEOSWISS_RADIUS_KM) {
      found.push({ station, distanceKm, span });
    }
  }
  found.sort((a, b) => a.distanceKm - b.distanceKm || (a.station.code < b.station.code ? -1 : a.station.code > b.station.code ? 1 : 0));
  return found;
}

/**
 * Step two, once the main answer's elevation is known: keep the candidates whose elevation is within
 * `METEOSWISS_ELEVATION_LIMIT_M` of it (the limit itself passes), then the first
 * `METEOSWISS_MAX_CANDIDATES`. The cut comes after the elevation test, or a summit would use up a
 * try. An elevation that is not finite keeps none: no elevation, no station.
 */
export function limitMeteoSwissCandidates(
  candidates: readonly MeteoSwissCandidate[],
  elevationM: number
): MeteoSwissCandidate[] {
  if (!Number.isFinite(elevationM)) {
    return [];
  }
  return candidates
    .filter(candidate => isWithinElevationLimit(candidate.station.elevationM, elevationM, METEOSWISS_ELEVATION_LIMIT_M))
    .slice(0, METEOSWISS_MAX_CANDIDATES);
}

// ---------------------------------------------------------------------------
// Day file parser
// ---------------------------------------------------------------------------

function cellValue(text: string, start: number, end: number, min: number, max: number): number {
  if (end === start) {
    return NaN;
  }
  const value = inRange(plainNumber(text.slice(start, end)), min, max);
  if (value === undefined) {
    return NaN;
  }
  // "-0" reads as zero, never as negative zero.
  return value === 0 ? 0 : value;
}

/**
 * One MeteoSwiss daily CSV as a compact file. Throws (never caches) when the body is not bytes, is
 * empty, lacks a needed column in its header, has more than `METEOSWISS_MAX_DAY_ROWS` data rows or
 * has no readable row. A readable row has as many cells as the header, the station code asked for
 * and a real date with any time; its values may all be blank. Readable rows are counted before the
 * cut at 1940, so a file that ended in 1939 is valid and empty.
 *
 * Row rules: a temperature outside -70 to 50, a precipitation outside 0 to 500, a blank cell and
 * anything that is not a plain decimal are no value, and the day stays. When both temperatures are
 * finite and the high is below the low, both are no value (equal is valid; an unpaired one stays).
 * The first row of a repeated date stays. The text is walked with `indexOf('\n')` and a trailing
 * carriage return is dropped (G87).
 */
export function parseMeteoSwissFile(body: unknown, station: string): MeteoSwissFile {
  if (typeof station !== 'string' || !CODE_PATTERN.test(station)) {
    throw unusable();
  }
  const text = decodeMeteoSwissBytes(body);
  const headerEnd = text.indexOf('\n');
  const headerLine = cleanLine(headerEnd === -1 ? text : text.slice(0, headerEnd));
  const header = headerLine.split(';');
  const [stationCol, dateCol, highCol, lowCol, precipCol] = requiredColumns(header, [
    'station_abbr',
    'reference_timestamp',
    'tre200dx',
    'tre200dn',
    'rre150d0'
  ]) as [number, number, number, number, number];
  const columns = [stationCol, dateCol, highCol, lowCol, precipCol];
  const order = columns.map((_, i) => i).sort((a, b) => (columns[a] as number) - (columns[b] as number));
  const starts = new Int32Array(5);
  const ends = new Int32Array(5);

  const dayList: number[] = [];
  const highList: number[] = [];
  const lowList: number[] = [];
  const precipList: number[] = [];
  const seen = new Set<number>();
  let rowCount = 0;
  let readable = 0;

  // The next `;` at or after the last place searched, kept across rows: a body with rows but no `;`
  // must not search the rest of the text again for each row.
  let nextSemi = -1;
  const semiFrom = (from: number): number => {
    if (nextSemi < from) {
      const found = text.indexOf(';', from);
      nextSemi = found === -1 ? text.length : found;
    }
    return nextSemi;
  };

  let lineStart = headerEnd === -1 ? text.length : headerEnd + 1;
  while (lineStart < text.length) {
    let lineEnd = text.indexOf('\n', lineStart);
    if (lineEnd === -1) {
      lineEnd = text.length;
    }
    const next = lineEnd + 1;
    const end = lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
    if (end === lineStart) {
      lineStart = next;
      continue;
    }
    rowCount++;
    if (rowCount > METEOSWISS_MAX_DAY_ROWS) {
      throw unusable();
    }
    // Walk the cells once: note where the five needed ones sit and count them all.
    let cellStart = lineStart;
    let col = 0;
    let k = 0;
    for (;;) {
      const semi = Math.min(semiFrom(cellStart), end);
      if (k < 5 && col === columns[order[k] as number]) {
        starts[order[k] as number] = cellStart;
        ends[order[k] as number] = semi;
        k++;
      }
      col++;
      if (semi === end) {
        break;
      }
      cellStart = semi + 1;
    }
    lineStart = next;
    if (col !== header.length) {
      continue;
    }
    if (ends[0] - starts[0] !== station.length || !text.startsWith(station, starts[0])) {
      continue;
    }
    const day = swissDayNumber(text.slice(starts[1], ends[1]));
    if (day === undefined) {
      continue;
    }
    readable++;
    if (day < FIRST_DAY_NUMBER || seen.has(day)) {
      continue;
    }
    seen.add(day);
    let high = cellValue(text, starts[2], ends[2], TEMPERATURE_RANGE_C.min, TEMPERATURE_RANGE_C.max);
    let low = cellValue(text, starts[3], ends[3], TEMPERATURE_RANGE_C.min, TEMPERATURE_RANGE_C.max);
    if (high < low) {
      high = NaN;
      low = NaN;
    }
    dayList.push(day);
    highList.push(high);
    lowList.push(low);
    precipList.push(cellValue(text, starts[4], ends[4], PRECIPITATION_RANGE_MM.min, PRECIPITATION_RANGE_MM.max));
  }

  if (readable === 0) {
    throw unusable();
  }

  const rank = dayList.map((_, index) => index);
  let ascending = true;
  for (let i = 1; i < dayList.length; i++) {
    if ((dayList[i] as number) <= (dayList[i - 1] as number)) {
      ascending = false;
      break;
    }
  }
  if (!ascending) {
    rank.sort((a, b) => (dayList[a] as number) - (dayList[b] as number));
  }
  return {
    station,
    days: Int32Array.from(rank, index => dayList[index] as number),
    high: Float64Array.from(rank, index => highList[index] as number),
    low: Float64Array.from(rank, index => lowList[index] as number),
    precip: Float64Array.from(rank, index => precipList[index] as number)
  };
}

// ---------------------------------------------------------------------------
// Which files
// ---------------------------------------------------------------------------

function yearStartDay(nowMs: number): number {
  if (!Number.isFinite(nowMs)) {
    throw new Error('Invalid observed date range');
  }
  return Date.UTC(new Date(nowMs).getUTCFullYear(), 0, 1) / DAY_MS;
}

function rangeDays(startDate: string, endDate: string): { startDay: number; endDay: number } {
  const startDay = isoDayNumber(startDate);
  const endDay = isoDayNumber(endDate);
  if (startDay === undefined || endDay === undefined) {
    throw new Error('Invalid observed date range');
  }
  return { startDay, endDay };
}

/**
 * The file to read first, decided on the product's listed period, or null when the file the range
 * needs cannot exist. Let Y be this year, UTC. `recent` can exist when the series is open or closes
 * on or after 1 January Y. `historical` can exist when it starts before 1 January Y. A range that
 * starts in Y reads `recent` alone. Any other range reads `historical`; where that cannot exist, a
 * range that reaches Y reads `recent`. A file that cannot exist is never asked for (a 403 is never an
 * expected answer).
 */
export function meteoSwissFirstPeriod(
  span: MeteoSwissSpan,
  startDate: string,
  endDate: string,
  nowMs: number
): MeteoSwissPeriod | null {
  const yearStart = yearStartDay(nowMs);
  const { startDay, endDay } = rangeDays(startDate, endDate);
  const recentExists = span.toDay === null || span.toDay >= yearStart;
  const historicalExists = span.fromDay < yearStart;
  if (startDay >= yearStart) {
    return recentExists ? 'recent' : null;
  }
  if (historicalExists) {
    return 'historical';
  }
  return recentExists && endDay >= yearStart ? 'recent' : null;
}

/**
 * Whether `recent` is needed after `historical`: it can exist, the range reaches this year, and the
 * history has no day at the range's end (it is null, has no kept day, or ends before it). `recent`
 * holds this calendar year only, so a range that ended last year never asks for it.
 */
export function meteoSwissRecentNeeded(
  historical: MeteoSwissFile | null,
  span: MeteoSwissSpan,
  endDate: string,
  nowMs: number
): boolean {
  const yearStart = yearStartDay(nowMs);
  const endDay = isoDayNumber(endDate);
  if (endDay === undefined) {
    throw new Error('Invalid observed date range');
  }
  const recentExists = span.toDay === null || span.toDay >= yearStart;
  if (!recentExists || endDay < yearStart) {
    return false;
  }
  if (historical === null || historical.days.length === 0) {
    return true;
  }
  return (historical.days[historical.days.length - 1] as number) < endDay;
}

/**
 * Whether the range lies wholly in last year (UTC), the year that MeteoSwiss moves into its histories some weeks after
 * 1 January. Until then no file has it.
 */
export function isMeteoSwissLastYear(startDate: string, endDate: string, nowMs: number): boolean {
  const { startDay, endDay } = rangeDays(startDate, endDate);
  const yearStart = yearStartDay(nowMs);
  return startDay >= yearStartDay((yearStart - 1) * DAY_MS) && endDay < yearStart;
}

/**
 * Whether the history of an open series ends on the last day of the year before last: MeteoSwiss has not rewritten its
 * histories yet. It does so for all stations together, so the history of another open series ends there too.
 */
export function isMeteoSwissHistoryBeforeRewrite(historical: MeteoSwissFile, span: MeteoSwissSpan, nowMs: number): boolean {
  const lastYearStart = yearStartDay((yearStartDay(nowMs) - 1) * DAY_MS);
  return span.toDay === null && historical.days.at(-1) === lastYearStart - 1;
}

// ---------------------------------------------------------------------------
// Due days, days and coverage
// ---------------------------------------------------------------------------

/**
 * The last UTC date whose value is due: yesterday from `METEOSWISS_DUE_UTC_HOUR` on, the day before
 * until then. It decides what counts against coverage only; every value the file has is shown (G274).
 */
export function meteoSwissLastDueDate(nowMs: number): string {
  if (!Number.isFinite(nowMs)) {
    throw new Error('Invalid observed date range');
  }
  const today = Math.floor(nowMs / DAY_MS);
  const hour = Math.floor((nowMs - today * DAY_MS) / 3_600_000);
  return dayText(today - (hour >= METEOSWISS_DUE_UTC_HOUR ? 1 : 2));
}

/** The dates of the range whose value is due, ascending. Coverage counts these. */
export function meteoSwissDueDates(startDate: string, endDate: string, nowMs: number): string[] {
  const last = meteoSwissLastDueDate(nowMs);
  return expectedDates(startDate, endDate).filter(date => date <= last);
}

/** The table's dates: the range through the earlier of its last day and yesterday, UTC. Empty means no request. */
export function meteoSwissTableDates(startDate: string, endDate: string, nowMs: number): string[] {
  if (!Number.isFinite(nowMs)) {
    throw new Error('Invalid observed date range');
  }
  const yesterday = dayText(Math.floor(nowMs / DAY_MS) - 1);
  return expectedDates(startDate, endDate).filter(date => date <= yesterday);
}

/** The values a file gives for a day, as numbers or null. */
function orNull(value: number): number | null {
  return Number.isNaN(value) ? null : value;
}

function findDay(file: MeteoSwissFile | null, day: number): number {
  if (file === null) {
    return -1;
  }
  let low = 0;
  let high = file.days.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const at = file.days[mid] as number;
    if (at === day) {
      return mid;
    }
    if (at < day) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return -1;
}

/**
 * The days of the range that a file holds, ascending. `historical` wins on every day it has, a day
 * with blank cells included, because it is the checked series; `recent` fills only a day that
 * `historical` lacks. A day that neither holds is not in the answer. The caller ends the range at
 * yesterday, UTC.
 */
export function selectMeteoSwissDays(
  historical: MeteoSwissFile | null,
  recent: MeteoSwissFile | null,
  startDate: string,
  endDate: string
): MeteoSwissDay[] {
  const out: MeteoSwissDay[] = [];
  for (const date of expectedDates(startDate, endDate)) {
    const day = isoDayNumber(date) as number;
    let source: MeteoSwissPeriod = 'historical';
    let file = historical;
    let index = findDay(historical, day);
    if (index === -1) {
      source = 'recent';
      file = recent;
      index = findDay(recent, day);
    }
    if (file === null || index === -1) {
      continue;
    }
    out.push({
      date,
      high: orNull(file.high[index] as number),
      low: orNull(file.low[index] as number),
      precip: orNull(file.precip[index] as number),
      source
    });
  }
  return out;
}

/** The days a station must have, as a count: `ceil(0.8 x due days)`. */
export function meteoSwissCoverageNeeded(dueDays: number): number {
  return Math.ceil(METEOSWISS_MIN_COVERAGE * dueDays);
}

/**
 * True when the product's values reach the coverage. Coverage counts values, never rows (a closed
 * series leaves rows with blank cells): the high's for temperature, the precipitation's for precip.
 * Only due dates count against it. When no date of the range is due yet, one published value on a
 * table date is enough. A range with no table date, or no value, is never coverage.
 */
export function meteoSwissHasCoverage(
  days: readonly MeteoSwissDay[],
  product: MeteoSwissProduct,
  startDate: string,
  endDate: string,
  nowMs: number
): boolean {
  const due = meteoSwissDueDates(startDate, endDate, nowMs);
  const dates = due.length > 0 ? due : meteoSwissTableDates(startDate, endDate, nowMs);
  if (dates.length === 0) {
    return false;
  }
  const wanted = new Set(dates);
  let count = 0;
  for (const day of days) {
    const value = product === 'temperature' ? day.high : day.precip;
    if (value !== null && wanted.has(day.date)) {
      count++;
    }
  }
  return due.length > 0 ? count >= meteoSwissCoverageNeeded(due.length) : count >= 1;
}

// ---------------------------------------------------------------------------
// The section's text
// ---------------------------------------------------------------------------

export const METEOSWISS_LICENCE_URL = 'https://creativecommons.org/licenses/by/4.0/';

/** One product's station and its days. The temperature product's station gives the high and the low. */
export interface MeteoSwissSectionProduct {
  station: MeteoSwissStation;
  distanceKm: number;
  days: readonly MeteoSwissDay[];
}

/** What each product found. A product with no value on a table date is left out. */
export interface MeteoSwissSectionParts {
  temperature?: MeteoSwissSectionProduct;
  precip?: MeteoSwissSectionProduct;
}

export interface MeteoSwissSectionRange {
  /** The table dates: the range through the earlier of its last day and yesterday. They are the M of "over N of M days". */
  tableDates: readonly string[];
  /** The length of the requested range, which decides table or sentence. */
  requestedDays: number;
  /** Today's UTC date, `YYYY-MM-DD`. It places the unchecked window and this year. */
  today: string;
}

interface Reading {
  date: string;
  value: number;
}

/** The earlier day of a tie wins: the scan keeps the first. */
function extremeReading(list: readonly Reading[], warmer: boolean): Reading | undefined {
  let best: Reading | undefined;
  for (const reading of list) {
    if (best === undefined || (warmer ? reading.value > best.value : reading.value < best.value)) {
      best = reading;
    }
  }
  return best;
}

function placeText(product: MeteoSwissSectionProduct, prefs: UnitPreferences): string {
  const name = singleLineText(product.station.name) ?? `station ${product.station.code}`;
  return `${name}, ${formatDistanceFromKm(product.distanceKm, prefs)} from the point, elevation ${formatElevationFromM(product.station.elevationM, prefs)}.`;
}

/**
 * The `## Measured by MeteoSwiss stations (Switzerland)` section, with no blank line at either end,
 * or `''` when no product has a value on a table date. A name follows a server-owned label and goes
 * through `singleLineText`; an empty name reads `station <code>`. A day with no value reads
 * `no value`, never 0, and enters no total. Totals add raw millimetres and convert once; "warmest"
 * and "coldest" compare raw values and the earlier day wins a tie. The low column prints only when
 * some low has a value on a table date. Every note is its own paragraph (G233).
 */
export function formatMeteoSwissSection(
  parts: MeteoSwissSectionParts,
  range: MeteoSwissSectionRange,
  prefs: UnitPreferences
): string {
  const dates = new Set(range.tableDates);
  const onTable = (product: MeteoSwissSectionProduct | undefined): MeteoSwissDay[] =>
    product ? product.days.filter(day => dates.has(day.date)) : [];
  const readings = (list: readonly MeteoSwissDay[], pick: (day: MeteoSwissDay) => number | null): Reading[] => {
    const out: Reading[] = [];
    for (const day of list) {
      const value = pick(day);
      if (value !== null) {
        out.push({ date: day.date, value });
      }
    }
    return out;
  };
  const temperatureDays = onTable(parts.temperature);
  const precipDays = onTable(parts.precip);
  const highs = readings(temperatureDays, day => day.high);
  const lows = readings(temperatureDays, day => day.low);
  const rains = readings(precipDays, day => day.precip);
  const hasHigh = highs.length > 0;
  const hasLow = lows.length > 0;
  const hasPrecip = rains.length > 0;
  if (!hasHigh && !hasLow && !hasPrecip) {
    return '';
  }
  const temperature = parts.temperature;
  const precip = hasPrecip ? parts.precip : undefined;
  const tempLabel = hasHigh && hasLow ? 'High and low' : hasHigh ? 'High' : 'Low';
  const hasTemperature = hasHigh || hasLow;

  const rows = range.tableDates.length;
  const over = (count: number): string => (count < rows ? ` over ${count} of ${rows} days` : '');
  const lines: string[] = ['## Measured by MeteoSwiss stations (Switzerland)', ''];

  // Stations: one sentence for each product, or one for both at one station.
  const sentences: string[] = [];
  if (hasTemperature && temperature && precip && temperature.station.code === precip.station.code) {
    const label = hasHigh && hasLow ? 'High, low and precipitation' : `${tempLabel} and precipitation`;
    sentences.push(`${label}: ${placeText(temperature, prefs)}`);
  } else {
    if (hasTemperature && temperature) {
      sentences.push(`${tempLabel}: ${placeText(temperature, prefs)}`);
    }
    if (precip) {
      sentences.push(`Precipitation: ${placeText(precip, prefs)}`);
    }
  }
  lines.push(`*${sentences.join(' ')}*`, '');

  // Table or sentence.
  if (range.requestedDays <= METEOSWISS_MAX_ROWS_SHOWN) {
    const header = ['Date', ...(hasHigh ? ['High'] : []), ...(hasLow ? ['Low'] : []), ...(hasPrecip ? ['Precip'] : [])];
    lines.push(`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`);
    const temperatureByDate = new Map(temperatureDays.map(day => [day.date, day]));
    const precipByDate = new Map(precipDays.map(day => [day.date, day]));
    const tempCell = (value: number | null | undefined): string =>
      value === null || value === undefined ? 'no value' : formatTemperatureFromC(value, prefs);
    for (const date of range.tableDates) {
      const cells = [date];
      if (hasHigh) {
        cells.push(tempCell(temperatureByDate.get(date)?.high));
      }
      if (hasLow) {
        cells.push(tempCell(temperatureByDate.get(date)?.low));
      }
      if (hasPrecip) {
        const value = precipByDate.get(date)?.precip;
        cells.push(value === null || value === undefined ? 'no value' : amountText(value, prefs));
      }
      lines.push(`| ${cells.join(' | ')} |`);
    }
  } else {
    lines.push(`Daily rows are shown for ranges up to ${METEOSWISS_MAX_ROWS_SHOWN} days.`);
  }
  lines.push('');

  // Totals.
  const totals: string[] = [];
  if (hasPrecip) {
    const sum = rains.reduce((total, reading) => total + reading.value, 0);
    totals.push(`precipitation ${amountText(sum, prefs)}${over(rains.length)}`);
  }
  const warmest = extremeReading(highs, true);
  if (warmest) {
    totals.push(`warmest high ${formatTemperatureFromC(warmest.value, prefs)} (${monthDayOf(warmest.date, range.tableDates)})${over(highs.length)}`);
  }
  const coldest = extremeReading(lows, false);
  if (coldest) {
    totals.push(`coldest low ${formatTemperatureFromC(coldest.value, prefs)} (${monthDayOf(coldest.date, range.tableDates)})${over(lows.length)}`);
  }
  lines.push(`**Totals:** ${totals.join(' · ')}`, '');

  // Hours.
  const hours: string[] = [];
  if (hasTemperature) {
    hours.push(`${tempLabel} ${hasHigh && hasLow ? 'cover' : 'covers'} the 24 hours of the date in UTC.`);
  }
  if (hasPrecip) {
    hours.push('Precipitation covers the 24 hours from 06:00 UTC on the date.');
  }
  lines.push(`*${hours.join(' ')} These are not local calendar days.*`, '');

  // MeteoSwiss states the hours for its automatic stations only.
  const first = range.tableDates[0];
  if (first !== undefined && first < METEOSWISS_AUTOMATIC_SINCE) {
    lines.push('*MeteoSwiss began automatic measurement in 1981. Earlier values were measured by hand and may cover other hours.*', '');
  }

  // Unchecked values: a shown value from the last 62 days.
  const todayMs = Date.parse(`${range.today}T00:00:00Z`);
  const cutoff = new Date(todayMs - METEOSWISS_UNCHECKED_DAYS * DAY_MS).toISOString().slice(0, 10);
  const shownDates = [...highs, ...lows, ...rains].map(reading => reading.date);
  if (Number.isFinite(todayMs) && shownDates.some(date => date >= cutoff)) {
    lines.push('*Values from the last two months may not be checked yet and can change.*', '');
  }

  // The place is today's.
  if (first !== undefined && first < `${range.today.slice(0, 4)}-01-01`) {
    lines.push('*MeteoSwiss lists only where a station stands today. In earlier years it may have stood elsewhere.*', '');
  }

  lines.push(
    '*The figures above this section come from a model for a grid cell, so the two can differ.*',
    '',
    `*Source: MeteoSwiss, CC BY 4.0 (${METEOSWISS_LICENCE_URL}). This server chose the stations and days and converted the units.*`
  );
  return lines.join('\n');
}
