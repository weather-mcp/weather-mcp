/**
 * SMHI station history: the pure half. It reads SMHI's station lists and daily CSV files, picks
 * the stations and the days, and decides where a station stood. No I/O and no clock: the caller
 * passes `now`. The service imports from here, never the reverse.
 *
 * Posture (G4, G8, G56, G160, G162, G197, G246, G262, G272):
 * - A body that is not the expected shape throws one fixed text and is never cached. A list with no
 *   usable SMHI entry is refused, because an owner that SMHI renames must not read as "no station
 *   near". A file with no readable row is refused. A file whose rows all end before 1940 is valid
 *   and empty.
 * - Every upstream slot is read as `unknown`. A bad list member is skipped, not thrown on.
 * - Columns are found by header name, below a preamble whose length differs from file to file.
 *   The date is `Representativt dygn` and nothing else. The time columns give the window hour.
 * - Values are range-checked here, so "is there anything to show" and the render read the same
 *   row. A day SMHI marked with a letter other than G or Y is kept as withheld: it blocks the
 *   other file from filling it, and it counts as no value.
 * - The list's dates are never trusted for coverage. The file decides.
 * - A station's place is the one in the file's own position table for the day shown, never the
 *   list's present one.
 * - The section text is built here too, from values the caller already chose. Every station name
 *   is upstream text and follows a server-owned prefix (G203).
 */

import type { UnitPreferences } from '../config/units.js';
import { calculateDistance } from './distance.js';
import { expectedDates } from './acisObserved.js';
import {
  formatDistanceFromKm,
  formatElevationFromM,
  formatPrecipFromMm,
  formatTemperatureFromC,
  precipitationLabel
} from './unitFormat.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** A station is used only within this distance of the point. */
export const SMHI_RADIUS_KM = 25;
/** A station qualifies when its days reach this share of the usable days. */
export const SMHI_MIN_COVERAGE = 0.8;
/** At most this many stations are tried for each product. */
export const SMHI_MAX_CANDIDATES = 2;
/** Daily rows render up to this many days; above it only the totals do. */
export const SMHI_MAX_ROWS_SHOWN = 31;
/** A range that starts fewer days ago than this reads the latest-months file alone (it holds 130). */
export const SMHI_RECENT_ONLY_DAYS = 115;
/** A range that ended at least this many days ago cannot be in the latest-months file (it holds 130). */
export const SMHI_RECENT_REACH_DAYS = 200;
/** The whole section waits at most this long. */
export const SMHI_SECTION_WAIT_MS = 12_000;
/** The response limit, in decoded bytes. At least 8 times the largest file measured. */
export const SMHI_MAX_RESPONSE_BYTES = 33_554_432;
/** The file cache holds at most this many files. */
export const SMHI_MAX_FILES = 32;
/** A station list longer than this is refused. */
export const SMHI_MAX_STATIONS = 10_000;
/** A file with more data rows than this is refused. */
export const SMHI_MAX_ROWS = 100_000;
/** A file with more position rows than this is refused. */
export const SMHI_MAX_POSITIONS = 100;
/** The earliest day kept from a file. */
export const SMHI_FIRST_DAY = '1940-01-01';
/** Two positions at least this far apart mean the station moved. */
export const SMHI_MOVED_KM = 0.5;
/** Yesterday's precipitation is due from this UTC hour on. One station read had none at 07:04 and had it at 08:02. */
export const SMHI_PRECIP_READY_UTC_HOUR = 8;
/** The hour value of a row whose start time cannot be read. */
export const SMHI_HOUR_UNKNOWN = 255;
/** The box around Sweden. A box is a routing gate, never a claim of coverage (G53). */
export const SMHI_BOX = { minLat: 55.0, maxLat: 69.2, minLon: 10.5, maxLon: 24.5 } as const;
/** The only owner whose stations are used. */
export const SMHI_OWNER = 'SMHI';
/** The fixed text of every refused body. It names no station, place or URL. */
export const SMHI_UNUSABLE_MESSAGE = 'SMHI returned an unusable response';

export type SmhiElement = 'high' | 'low' | 'precip';
export type SmhiPeriod = 'corrected-archive' | 'latest-months';

/** SMHI's parameter numbers. */
export const SMHI_PARAMETERS: Readonly<Record<SmhiElement, number>> = { high: 20, low: 19, precip: 5 };

/** Quality marks as stored in a parsed file. */
export const SMHI_MARK_GOOD = 0;
export const SMHI_MARK_YELLOW = 1;
export const SMHI_MARK_WITHHELD = 2;

const ELEVATION_RANGE_M = { min: -100, max: 6000 } as const;
const TEMPERATURE_RANGE_C = { min: -70, max: 50 } as const;
const PRECIPITATION_RANGE_MM = { min: 0, max: 500 } as const;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One usable entry of a station list. */
export interface SmhiStation {
  id: number;
  /** Upstream text, empty when the list had none. Render it through `singleLineText`. */
  name: string;
  latitude: number;
  longitude: number;
  /** The listed period, in ms. It proposes a candidate; the file decides. */
  fromMs: number;
  toMs: number;
}

/** One row of a file's own position table. */
export interface SmhiPosition {
  fromMs: number;
  toMs: number;
  latitude: number;
  longitude: number;
  elevationM?: number;
}

/**
 * One parsed file, in compact form. The four arrays have one entry per kept day, in ascending day
 * order. A day number is whole UTC days since 1970-01-01.
 */
export interface SmhiFile {
  element: SmhiElement;
  station: number;
  positions: SmhiPosition[];
  days: Int32Array;
  values: Float64Array;
  /** `SMHI_MARK_GOOD`, `SMHI_MARK_YELLOW` or `SMHI_MARK_WITHHELD`. */
  marks: Uint8Array;
  /** The UTC hour at which the day's window starts, or `SMHI_HOUR_UNKNOWN`. */
  hours: Uint8Array;
}

export interface SmhiCandidate {
  station: SmhiStation;
  distanceKm: number;
}

/** A day with a usable value. */
export interface SmhiDay {
  /** `YYYY-MM-DD`, SMHI's own representative day. */
  date: string;
  value: number;
  /** True for a yellow value: suspect or aggregated. */
  marked: boolean;
  /** The UTC hour at which the window starts, or null when it could not be read. */
  hour: number | null;
  source: 'archive' | 'recent';
}

export interface SmhiPlace {
  latitude: number;
  longitude: number;
  elevationM?: number;
  distanceKm: number;
}

export interface SmhiPlaceResult {
  place: SmhiPlace;
  /** Two places of days with a value are at least `SMHI_MOVED_KM` apart. */
  moved: boolean;
}

// ---------------------------------------------------------------------------
// Small readers
// ---------------------------------------------------------------------------

function unusable(): Error {
  return new Error(SMHI_UNUSABLE_MESSAGE);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStationId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function finiteInRange(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whole UTC days since 1970-01-01 for a real calendar date, else undefined. It must print back the same (G272). */
function dayNumber(date: string): number | undefined {
  const match = DATE_PATTERN.exec(date);
  if (!match) {
    return undefined;
  }
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (!Number.isFinite(ms) || dayText(ms / DAY_MS) !== date) {
    return undefined;
  }
  return ms / DAY_MS;
}

function dayText(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

const FIRST_DAY_NUMBER = dayNumber(SMHI_FIRST_DAY) as number;

const TIME_PATTERN = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})$/;

/** `YYYY-MM-DD HH:MM:SS` read as UTC, else undefined. */
function utcTimeMs(text: string): number | undefined {
  const match = TIME_PATTERN.exec(text);
  if (!match) {
    return undefined;
  }
  const day = dayNumber(match[1] as string);
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4]);
  if (day === undefined || hour > 23 || minute > 59 || second > 59) {
    return undefined;
  }
  return day * DAY_MS + ((hour * 60 + minute) * 60 + second) * 1000;
}

// ---------------------------------------------------------------------------
// The box
// ---------------------------------------------------------------------------

/** True when the point lies in the box around Sweden, edges included. A routing gate only. */
export function isInSmhiBox(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= SMHI_BOX.minLat &&
    latitude <= SMHI_BOX.maxLat &&
    longitude >= SMHI_BOX.minLon &&
    longitude <= SMHI_BOX.maxLon
  );
}

// ---------------------------------------------------------------------------
// Station list
// ---------------------------------------------------------------------------

function parseStation(entry: unknown): SmhiStation | null {
  if (!isRecord(entry) || entry.owner !== SMHI_OWNER || !isStationId(entry.id)) {
    return null;
  }
  const latitude = finiteInRange(entry.latitude, -90, 90);
  const longitude = finiteInRange(entry.longitude, -180, 180);
  // The real lists hold dates before 1970, so a negative time is a time.
  const fromMs = typeof entry.from === 'number' && Number.isFinite(entry.from) ? entry.from : undefined;
  const toMs = typeof entry.to === 'number' && Number.isFinite(entry.to) ? entry.to : undefined;
  if (latitude === undefined || longitude === undefined || fromMs === undefined || toMs === undefined || fromMs > toMs) {
    return null;
  }
  return {
    id: entry.id,
    name: typeof entry.name === 'string' ? entry.name : '',
    latitude,
    longitude,
    fromMs,
    toMs
  };
}

/**
 * The usable stations of a parameter list, owner `SMHI` only. A body that is not an object, a
 * `station` that is not an array, more than `SMHI_MAX_STATIONS` entries, or no usable entry
 * throws (G4, G8). A bad member is skipped (G197). The first of a repeated id stays.
 */
export function parseSmhiStationList(body: unknown): SmhiStation[] {
  if (!isRecord(body) || !Array.isArray(body.station) || body.station.length > SMHI_MAX_STATIONS) {
    throw unusable();
  }
  const seen = new Set<number>();
  const out: SmhiStation[] = [];
  for (const entry of body.station as unknown[]) {
    const station = parseStation(entry);
    if (station && !seen.has(station.id)) {
      seen.add(station.id);
      out.push(station);
    }
  }
  if (out.length === 0) {
    throw unusable();
  }
  return out;
}

/**
 * Up to `SMHI_MAX_CANDIDATES` stations within `SMHI_RADIUS_KM` whose listed period overlaps the
 * range, nearest first, then the lower number. The list proposes; the file decides.
 */
export function chooseSmhiCandidates(
  stations: readonly SmhiStation[],
  latitude: number,
  longitude: number,
  startDate: string,
  endDate: string
): SmhiCandidate[] {
  const startDay = dayNumber(startDate);
  const endDay = dayNumber(endDate);
  if (startDay === undefined || endDay === undefined || endDay < startDay) {
    return [];
  }
  const rangeStartMs = startDay * DAY_MS;
  const rangeEndMs = (endDay + 1) * DAY_MS;
  const found: SmhiCandidate[] = [];
  for (const station of stations) {
    if (station.toMs < rangeStartMs || station.fromMs >= rangeEndMs) {
      continue;
    }
    const distanceKm = calculateDistance(latitude, longitude, station.latitude, station.longitude);
    if (Number.isFinite(distanceKm) && distanceKm <= SMHI_RADIUS_KM) {
      found.push({ station, distanceKm });
    }
  }
  found.sort((a, b) => a.distanceKm - b.distanceKm || a.station.id - b.station.id);
  return found.slice(0, SMHI_MAX_CANDIDATES);
}

// ---------------------------------------------------------------------------
// File parser
// ---------------------------------------------------------------------------

interface ElementSpec {
  valueColumn: string;
  unit: string;
  /** The description must start with this word, or null for no check. */
  descriptionWord: RegExp | null;
  min: number;
  max: number;
}

const ELEMENT_SPECS: Readonly<Record<SmhiElement, ElementSpec>> = {
  high: { valueColumn: 'Lufttemperatur', unit: 'celsius', descriptionWord: /^max\b/, ...rangeOf(TEMPERATURE_RANGE_C) },
  low: { valueColumn: 'Lufttemperatur', unit: 'celsius', descriptionWord: /^min\b/, ...rangeOf(TEMPERATURE_RANGE_C) },
  precip: { valueColumn: 'Nederbördsmängd', unit: 'millimeter', descriptionWord: null, ...rangeOf(PRECIPITATION_RANGE_MM) }
};

function rangeOf(range: { min: number; max: number }): { min: number; max: number } {
  return { min: range.min, max: range.max };
}

const VALUE_PATTERN = /^-?\d+(\.\d+)?$/;

function cellsOf(line: string): string[] {
  return line.split(';');
}

/** The line with a trailing carriage return removed. */
function cleanLine(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

function parsePositionRow(cells: string[], index: Record<string, number>): SmhiPosition | null {
  const fromMs = utcTimeMs((cells[index.from as number] ?? '').trim());
  const toMs = utcTimeMs((cells[index.to as number] ?? '').trim());
  const latText = (cells[index.lat as number] ?? '').trim();
  const lonText = (cells[index.lon as number] ?? '').trim();
  if (fromMs === undefined || toMs === undefined || fromMs > toMs) {
    return null;
  }
  if (!VALUE_PATTERN.test(latText) || !VALUE_PATTERN.test(lonText)) {
    return null;
  }
  const latitude = finiteInRange(Number(latText), -90, 90);
  const longitude = finiteInRange(Number(lonText), -180, 180);
  if (latitude === undefined || longitude === undefined) {
    return null;
  }
  const position: SmhiPosition = { fromMs, toMs, latitude, longitude };
  const heightText = index.height === undefined ? '' : (cells[index.height] ?? '').trim();
  if (VALUE_PATTERN.test(heightText)) {
    const elevationM = finiteInRange(Number(heightText), ELEVATION_RANGE_M.min, ELEVATION_RANGE_M.max);
    if (elevationM !== undefined) {
      position.elevationM = elevationM;
    }
  }
  return position;
}

/** The index of each named column, or undefined for a name the header lacks. */
function columnIndex(header: string[], name: string): number | undefined {
  const index = header.indexOf(name);
  return index === -1 ? undefined : index;
}

/**
 * One SMHI daily CSV as a compact file. Throws (never caches) when the text is not a string, has no
 * data header, no value column of the expected name, the wrong description or unit, a station
 * number other than `station`, no usable position, more than `SMHI_MAX_ROWS` data rows or
 * `SMHI_MAX_POSITIONS` positions, or no readable row. Readable rows are counted before the cut
 * at 1940, so a file that ended in 1939 is valid and empty.
 *
 * Row rules: a date that is not a real calendar date drops the row. A day with a letter other than
 * G or Y is kept as withheld. A G or Y day needs a plain decimal in the element's range, else the
 * row is dropped. The first row of a repeated date stays.
 */
export function parseSmhiFile(text: unknown, element: SmhiElement, station: number): SmhiFile {
  if (typeof text !== 'string' || !isStationId(station)) {
    throw unusable();
  }
  const spec = ELEMENT_SPECS[element];
  const lines = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split('\n');

  let stationChecked = false;
  let parameterChecked = false;
  const positions: SmhiPosition[] = [];
  let positionsSeen = false;
  let dataStart = -1;
  let dateCol: number | undefined;
  let valueCol: number | undefined;
  let qualityCol: number | undefined;
  let fromCol: number | undefined;

  for (let i = 0; i < lines.length && dataStart === -1; i++) {
    const cells = cellsOf(cleanLine(lines[i] as string));
    const stationCol = columnIndex(cells, 'Stationsnummer');
    if (stationCol !== undefined && cells.includes('Stationsnamn')) {
      const row = cellsOf(cleanLine(lines[i + 1] ?? ''));
      if ((row[stationCol] ?? '').trim() !== String(station)) {
        throw unusable();
      }
      stationChecked = true;
      continue;
    }
    if (cells.includes('Parameternamn') && cells.includes('Beskrivning') && cells.includes('Enhet')) {
      const row = cellsOf(cleanLine(lines[i + 1] ?? ''));
      const name = (row[cells.indexOf('Parameternamn')] ?? '').trim();
      const description = (row[cells.indexOf('Beskrivning')] ?? '').trim().toLowerCase();
      const unit = (row[cells.indexOf('Enhet')] ?? '').trim().toLowerCase();
      if (
        name !== spec.valueColumn ||
        unit !== spec.unit ||
        (spec.descriptionWord !== null && !spec.descriptionWord.test(description))
      ) {
        throw unusable();
      }
      parameterChecked = true;
      continue;
    }
    const fromIdx = columnIndex(cells, 'Tidsperiod (fr.o.m)');
    const toIdx = columnIndex(cells, 'Tidsperiod (t.o.m)');
    const latIdx = columnIndex(cells, 'Latitud (decimalgrader)');
    const lonIdx = columnIndex(cells, 'Longitud (decimalgrader)');
    if (fromIdx !== undefined && toIdx !== undefined && latIdx !== undefined && lonIdx !== undefined) {
      const index: Record<string, number> = { from: fromIdx, to: toIdx, lat: latIdx, lon: lonIdx };
      const heightIdx = columnIndex(cells, 'Höjd (meter över havet)');
      if (heightIdx !== undefined) {
        index.height = heightIdx;
      }
      positionsSeen = true;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const line = cleanLine(lines[j] as string);
        if (line.trim() === '') {
          break;
        }
        if (positions.length >= SMHI_MAX_POSITIONS) {
          throw unusable();
        }
        const position = parsePositionRow(cellsOf(line), index);
        if (position) {
          positions.push(position);
        }
      }
      i = j;
      continue;
    }
    const dateIdx = columnIndex(cells, 'Representativt dygn');
    if (dateIdx !== undefined) {
      dateCol = dateIdx;
      valueCol = columnIndex(cells, spec.valueColumn);
      qualityCol = columnIndex(cells, 'Kvalitet');
      fromCol = columnIndex(cells, 'Från Datum Tid (UTC)');
      dataStart = i + 1;
    }
  }

  if (
    dataStart === -1 ||
    dateCol === undefined ||
    valueCol === undefined ||
    qualityCol === undefined ||
    !stationChecked ||
    !parameterChecked ||
    !positionsSeen ||
    positions.length === 0
  ) {
    throw unusable();
  }

  const dayList: number[] = [];
  const valueList: number[] = [];
  const markList: number[] = [];
  const hourList: number[] = [];
  const seen = new Set<number>();
  let rowCount = 0;
  let readable = 0;

  for (let i = dataStart; i < lines.length; i++) {
    const line = cleanLine(lines[i] as string);
    if (line.trim() === '') {
      continue;
    }
    rowCount++;
    if (rowCount > SMHI_MAX_ROWS) {
      throw unusable();
    }
    const cells = cellsOf(line);
    // A row that was cut short is not a row that SMHI marked: it is not readable.
    if (cells.length <= valueCol || cells.length <= qualityCol) {
      continue;
    }
    const day = dayNumber(cells[dateCol] ?? '');
    if (day === undefined) {
      continue;
    }
    const letter = (cells[qualityCol] ?? '').trim();
    let mark: number;
    let value = 0;
    if (letter === 'G' || letter === 'Y') {
      const valueText = (cells[valueCol] ?? '').trim();
      if (!VALUE_PATTERN.test(valueText)) {
        continue;
      }
      const parsed = finiteInRange(Number(valueText), spec.min, spec.max);
      if (parsed === undefined) {
        continue;
      }
      // A "-0.0" reads as zero, never as negative zero.
      value = parsed === 0 ? 0 : parsed;
      mark = letter === 'G' ? SMHI_MARK_GOOD : SMHI_MARK_YELLOW;
    } else {
      mark = SMHI_MARK_WITHHELD;
    }
    readable++;
    if (day < FIRST_DAY_NUMBER || seen.has(day)) {
      continue;
    }
    seen.add(day);
    let hour = SMHI_HOUR_UNKNOWN;
    if (fromCol !== undefined) {
      const match = TIME_PATTERN.exec((cells[fromCol] ?? '').trim());
      if (match && Number(match[2]) <= 23) {
        hour = Number(match[2]);
      }
    }
    dayList.push(day);
    valueList.push(value);
    markList.push(mark);
    hourList.push(hour);
  }

  if (readable === 0) {
    throw unusable();
  }

  const order = dayList.map((_, index) => index);
  let ascending = true;
  for (let i = 1; i < dayList.length; i++) {
    if ((dayList[i] as number) <= (dayList[i - 1] as number)) {
      ascending = false;
      break;
    }
  }
  if (!ascending) {
    order.sort((a, b) => (dayList[a] as number) - (dayList[b] as number));
  }
  return {
    element,
    station,
    positions,
    days: Int32Array.from(order, index => dayList[index] as number),
    values: Float64Array.from(order, index => valueList[index] as number),
    marks: Uint8Array.from(order, index => markList[index] as number),
    hours: Uint8Array.from(order, index => hourList[index] as number)
  };
}

// ---------------------------------------------------------------------------
// Which files, and which days
// ---------------------------------------------------------------------------

/** The file to read first. A range that starts fewer than `SMHI_RECENT_ONLY_DAYS` ago needs only the latest months. */
export function smhiFirstPeriod(startDate: string, todayUtc: string): SmhiPeriod {
  const start = dayNumber(startDate);
  const today = dayNumber(todayUtc);
  if (start === undefined || today === undefined) {
    throw new Error('Invalid observed date range');
  }
  return today - start < SMHI_RECENT_ONLY_DAYS ? 'latest-months' : 'corrected-archive';
}

/**
 * Whether the latest-months file is needed after the archive: when there is no archive, or the
 * archive's last day is before `lastDate`. A file with no kept day has no last day. Never for a range
 * that ended before the latest months begin, because that request could not add a day.
 */
export function smhiRecentNeeded(archive: SmhiFile | null, lastDate: string, todayUtc: string): boolean {
  const last = dayNumber(lastDate);
  const today = dayNumber(todayUtc);
  if (last === undefined || today === undefined) {
    throw new Error('Invalid observed date range');
  }
  if (today - last >= SMHI_RECENT_REACH_DAYS) {
    return false;
  }
  if (archive === null || archive.days.length === 0) {
    return true;
  }
  return (archive.days[archive.days.length - 1] as number) < last;
}

/** The last UTC date whose value is due: yesterday, but for precipitation only from 08:00 UTC on. */
export function smhiLastUsableDate(element: SmhiElement, nowMs: number): string {
  if (!Number.isFinite(nowMs)) {
    throw new Error('Invalid observed date range');
  }
  const today = Math.floor(nowMs / DAY_MS);
  const hour = Math.floor((nowMs - today * DAY_MS) / 3_600_000);
  const behind = element === 'precip' && hour < SMHI_PRECIP_READY_UTC_HOUR ? 2 : 1;
  return dayText(today - behind);
}

/** The dates of the range whose value is due, ascending. Coverage counts these. */
export function smhiUsableDates(element: SmhiElement, startDate: string, endDate: string, nowMs: number): string[] {
  const last = smhiLastUsableDate(element, nowMs);
  return expectedDates(startDate, endDate).filter(date => date <= last);
}

/** Table rows: the range through the earlier of its last day and yesterday, UTC. */
export function smhiTableDates(startDate: string, endDate: string, nowMs: number): string[] {
  return smhiUsableDates('high', startDate, endDate, nowMs);
}

/** The days a station must have, as a count: `ceil(0.8 x usable)`. */
export function smhiCoverageNeeded(usableDays: number): number {
  return Math.ceil(SMHI_MIN_COVERAGE * usableDays);
}

/** True when the days that fall on usable dates reach the coverage. No usable date is never coverage. */
export function smhiHasCoverage(days: readonly SmhiDay[], usableDates: readonly string[]): boolean {
  if (usableDates.length === 0) {
    return false;
  }
  const usable = new Set(usableDates);
  let count = 0;
  for (const day of days) {
    if (usable.has(day.date)) {
      count++;
    }
  }
  return count >= smhiCoverageNeeded(usableDates.length);
}

function findDay(file: SmhiFile | null, day: number): number {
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
 * The days of the range with a usable value. The archive wins on every day it has, a withheld
 * one included, because SMHI has checked it; the recent file fills only a day the archive lacks.
 * A withheld day is no value. Days come out ascending. The caller ends the range at
 * yesterday, UTC.
 */
export function selectSmhiDays(
  archive: SmhiFile | null,
  recent: SmhiFile | null,
  startDate: string,
  endDate: string
): SmhiDay[] {
  const out: SmhiDay[] = [];
  for (const date of expectedDates(startDate, endDate)) {
    const day = dayNumber(date) as number;
    let source: 'archive' | 'recent' = 'archive';
    let file = archive;
    let index = findDay(archive, day);
    if (index === -1) {
      source = 'recent';
      file = recent;
      index = findDay(recent, day);
    }
    if (file === null || index === -1 || file.marks[index] === SMHI_MARK_WITHHELD) {
      continue;
    }
    const hour = file.hours[index] as number;
    out.push({
      date,
      value: file.values[index] as number,
      marked: file.marks[index] === SMHI_MARK_YELLOW,
      hour: hour === SMHI_HOUR_UNKNOWN ? null : hour,
      source
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Place
// ---------------------------------------------------------------------------

/** The position that covers the day. When two do, the one that starts later. */
function positionForDay(positions: readonly SmhiPosition[], day: number): SmhiPosition | undefined {
  const dayStart = day * DAY_MS;
  const nextStart = dayStart + DAY_MS;
  let best: SmhiPosition | undefined;
  for (const position of positions) {
    if (position.fromMs < nextStart && position.toMs >= dayStart && (best === undefined || position.fromMs > best.fromMs)) {
      best = position;
    }
  }
  return best;
}

/** The days one element gave, and the files they came from. */
export interface SmhiReadings {
  days: readonly SmhiDay[];
  archive: SmhiFile | null;
  recent: SmhiFile | null;
}

/** Where a station stood for the days of one element. See `smhiStationPlace`. */
export function smhiPlace(
  days: readonly SmhiDay[],
  archive: SmhiFile | null,
  recent: SmhiFile | null,
  latitude: number,
  longitude: number
): SmhiPlaceResult | null {
  return smhiStationPlace([{ days, archive, recent }], latitude, longitude);
}

/**
 * Where one station stood, for the last day with a value in any of the readings, measured from the
 * point. On a tie the first readings win. The position is the one in the day's own file that covers
 * it. A day no position covers, or a place more than `SMHI_RADIUS_KM` away, gives null: the station
 * is not used. `moved` is true when two places of days with a value are at least `SMHI_MOVED_KM` apart.
 */
export function smhiStationPlace(
  readings: readonly SmhiReadings[],
  latitude: number,
  longitude: number
): SmhiPlaceResult | null {
  let lastDate = '';
  let last: SmhiPosition | undefined;
  const used = new Set<SmhiPosition>();
  for (const { days, archive, recent } of readings) {
    for (const day of days) {
      const file = day.source === 'archive' ? archive : recent;
      const position = file === null ? undefined : positionForDay(file.positions, dayNumber(day.date) as number);
      if (position !== undefined) {
        used.add(position);
      }
      if (day.date > lastDate) {
        lastDate = day.date;
        last = position;
      }
    }
  }
  if (last === undefined) {
    return null;
  }
  const distanceKm = calculateDistance(latitude, longitude, last.latitude, last.longitude);
  if (!Number.isFinite(distanceKm) || distanceKm > SMHI_RADIUS_KM) {
    return null;
  }
  const places = [...used];
  let moved = false;
  for (let a = 0; a < places.length && !moved; a++) {
    for (let b = a + 1; b < places.length; b++) {
      const apart = calculateDistance(
        (places[a] as SmhiPosition).latitude,
        (places[a] as SmhiPosition).longitude,
        (places[b] as SmhiPosition).latitude,
        (places[b] as SmhiPosition).longitude
      );
      if (apart >= SMHI_MOVED_KM) {
        moved = true;
        break;
      }
    }
  }
  const place: SmhiPlace = { latitude: last.latitude, longitude: last.longitude, distanceKm };
  if (last.elevationM !== undefined) {
    place.elevationM = last.elevationM;
  }
  return { place, moved };
}

// ---------------------------------------------------------------------------
// The section's text
// ---------------------------------------------------------------------------

export const SMHI_LICENCE_URL = 'https://creativecommons.org/licenses/by/4.0/';

/** One product's station: the high's station also serves the low. */
export interface SmhiSectionProduct {
  stationId: number;
  /** Upstream text; it is cleaned here. */
  stationName: string;
  days: readonly SmhiDay[];
  place: SmhiPlaceResult;
}

export interface SmhiSectionLow {
  days: readonly SmhiDay[];
  place: SmhiPlaceResult;
}

/** What each product found. A product with no day in the table dates is left out. The low needs the high. */
export interface SmhiSectionParts {
  high?: SmhiSectionProduct;
  low?: SmhiSectionLow;
  precip?: SmhiSectionProduct;
}

export interface SmhiSectionRange {
  /** The table dates: the range through the earlier of its last day and yesterday. They are the M of "over N of M days". */
  tableDates: readonly string[];
  /** The length of the requested range, which decides table or sentence. */
  requestedDays: number;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const DAGGER = ' †';

function monthDay(date: string): string {
  const month = MONTHS[Number(date.slice(5, 7)) - 1] ?? '';
  return `${month} ${Number(date.slice(8, 10))}`;
}

/** An amount in the preferred unit. A non-zero amount that would print as zero reads `<` the smallest step. */
function amountText(mm: number, prefs: UnitPreferences): string {
  const text = formatPrecipFromMm(mm, prefs);
  const number = text.slice(0, text.indexOf(' '));
  if (mm > 0 && Number(number) === 0) {
    const decimals = number.includes('.') ? number.length - number.indexOf('.') - 1 : 0;
    return `<${(10 ** -decimals).toFixed(decimals)} ${precipitationLabel(prefs)}`;
  }
  return text;
}

/** The earlier day of a tie wins: the scan keeps the first. */
function extreme(days: readonly SmhiDay[], warmer: boolean): SmhiDay | undefined {
  let best: SmhiDay | undefined;
  for (const day of days) {
    if (best === undefined || (warmer ? day.value > best.value : day.value < best.value)) {
      best = day;
    }
  }
  return best;
}

function hourText(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00 UTC`;
}

/**
 * The hours of a set of days as `[hour, lastDateOfThatHour]` runs in date order, or null when an hour
 * cannot be read, a date has two hours, an hour comes back after another, or there are more than two.
 */
function hourRuns(lists: ReadonlyArray<readonly SmhiDay[]>): Array<[number, string]> | null {
  const byDate = new Map<string, number>();
  for (const list of lists) {
    for (const day of list) {
      if (day.hour === null || (byDate.has(day.date) && byDate.get(day.date) !== day.hour)) {
        return null;
      }
      byDate.set(day.date, day.hour);
    }
  }
  const runs: Array<[number, string]> = [];
  for (const date of [...byDate.keys()].sort()) {
    const hour = byDate.get(date) as number;
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === hour) {
      last[1] = date;
    } else {
      runs.push([hour, date]);
    }
  }
  const distinct = new Set(runs.map(run => run[0]));
  return runs.length >= 1 && runs.length <= 2 && distinct.size === runs.length ? runs : null;
}

function windowSentence(subject: string, verbPhrase: (hour: number) => string, runs: Array<[number, string]> | null): string | null {
  if (runs === null) {
    return null;
  }
  const first = runs[0] as [number, string];
  const second = runs[1];
  if (second === undefined) {
    return `${subject} ${verbPhrase(first[0])} on the date.`;
  }
  return `${subject} ${verbPhrase(first[0])} on the date through ${first[1]}, and ${verbPhrase(second[0]).replace(/^covers? the 24 hours /, '')} after that.`;
}

function placeText(name: string, place: SmhiPlace, prefs: UnitPreferences): string {
  const elevation = place.elevationM === undefined ? '' : `, elevation ${formatElevationFromM(place.elevationM, prefs)}`;
  return `${name}, ${formatDistanceFromKm(place.distanceKm, prefs)} from the point${elevation}.`;
}

/**
 * The `## Measured by SMHI stations (Sweden)` section, with no blank line at either end, or `''`
 * when no product has a value on a table date. Station names are upstream text: each follows a
 * server-owned label and goes through `singleLineText`; an empty name reads `station <number>`.
 * A day with no value reads `no value`, never 0, and enters no total. Totals add raw millimetres and
 * convert once; "warmest" and "coldest" compare raw values and the earlier day wins a tie. Every
 * note is its own paragraph.
 */
export function formatSmhiSection(parts: SmhiSectionParts, range: SmhiSectionRange, prefs: UnitPreferences): string {
  const dates = new Set(range.tableDates);
  const inTable = (list: readonly SmhiDay[]): SmhiDay[] => list.filter(day => dates.has(day.date));
  const highDays = parts.high ? inTable(parts.high.days) : [];
  const high = parts.high && highDays.length > 0 ? parts.high : undefined;
  const lowDays = high && parts.low ? inTable(parts.low.days) : [];
  const low = lowDays.length > 0 ? parts.low : undefined;
  const precipDays = parts.precip ? inTable(parts.precip.days) : [];
  const precip = parts.precip && precipDays.length > 0 ? parts.precip : undefined;
  if (!high && !precip) {
    return '';
  }

  const rows = range.tableDates.length;
  let dagger = false;
  const mark = (marked: boolean): string => {
    dagger = dagger || marked;
    return marked ? DAGGER : '';
  };
  const nameOf = (product: SmhiSectionProduct): string => singleLineText(product.stationName) ?? `station ${product.stationId}`;
  const over = (count: number): string => (count < rows ? ` over ${count} of ${rows} days` : '');

  const lines: string[] = ['## Measured by SMHI stations (Sweden)', ''];

  // Stations: one paragraph, one sentence for each product (or one for both at one place).
  const highLabel = low ? 'High and low' : 'High';
  const sentences: string[] = [];
  const samePlace =
    high !== undefined &&
    precip !== undefined &&
    high.stationId === precip.stationId &&
    high.place.place.latitude === precip.place.place.latitude &&
    high.place.place.longitude === precip.place.place.longitude &&
    high.place.place.elevationM === precip.place.place.elevationM;
  if (high && precip && samePlace) {
    sentences.push(`${low ? 'High, low and precipitation' : 'High and precipitation'}: ${placeText(nameOf(high), high.place.place, prefs)}`);
  } else {
    if (high) {
      sentences.push(`${highLabel}: ${placeText(nameOf(high), high.place.place, prefs)}`);
    }
    if (precip) {
      sentences.push(`Precipitation: ${placeText(nameOf(precip), precip.place.place, prefs)}`);
    }
  }
  lines.push(`*${sentences.join(' ')}*`, '');

  const moved: string[] = [];
  if (high && (high.place.moved || (low?.place.moved ?? false))) {
    moved.push(nameOf(high));
  }
  if (precip && precip.place.moved && !(samePlace && moved.length > 0)) {
    moved.push(nameOf(precip));
  }
  if (moved.length > 0) {
    lines.push(`*Moved during this range: ${moved.join(' and ')}. The distance is for its last place.*`, '');
  }

  // Table or sentence.
  const byDate = (list: readonly SmhiDay[]): Map<string, SmhiDay> => new Map(list.map(day => [day.date, day]));
  const highByDate = byDate(highDays);
  const lowByDate = byDate(lowDays);
  const precipByDate = byDate(precipDays);
  if (range.requestedDays <= SMHI_MAX_ROWS_SHOWN) {
    const header = ['Date', ...(high ? ['High'] : []), ...(low ? ['Low'] : []), ...(precip ? ['Precip'] : [])];
    lines.push(`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`);
    const tempCell = (day: SmhiDay | undefined): string =>
      day ? `${formatTemperatureFromC(day.value, prefs)}${mark(day.marked)}` : 'no value';
    for (const date of range.tableDates) {
      const cells = [date];
      if (high) {
        cells.push(tempCell(highByDate.get(date)));
      }
      if (low) {
        cells.push(tempCell(lowByDate.get(date)));
      }
      if (precip) {
        const day = precipByDate.get(date);
        cells.push(day ? `${amountText(day.value, prefs)}${mark(day.marked)}` : 'no value');
      }
      lines.push(`| ${cells.join(' | ')} |`);
    }
  } else {
    lines.push(`Daily rows are shown for ranges up to ${SMHI_MAX_ROWS_SHOWN} days.`);
  }
  lines.push('');

  // Totals.
  const totals: string[] = [];
  if (precip) {
    const sum = precipDays.reduce((total, day) => total + day.value, 0);
    totals.push(`precipitation ${amountText(sum, prefs)}${mark(precipDays.some(day => day.marked))}${over(precipDays.length)}`);
  }
  const warmest = high ? extreme(highDays, true) : undefined;
  if (warmest) {
    totals.push(`warmest high ${formatTemperatureFromC(warmest.value, prefs)}${mark(warmest.marked)} (${monthDay(warmest.date)})${over(highDays.length)}`);
  }
  const coldest = low ? extreme(lowDays, false) : undefined;
  if (coldest) {
    totals.push(`coldest low ${formatTemperatureFromC(coldest.value, prefs)}${mark(coldest.marked)} (${monthDay(coldest.date)})${over(lowDays.length)}`);
  }
  lines.push(`**Totals:** ${totals.join(' · ')}`, '');

  if (dagger) {
    lines.push('*† SMHI marks this value as suspect or aggregated: roughly checked archive data, or recent data that is not checked yet.*', '');
  }

  // Windows. A sentence whose hour cannot be read is left out.
  const windows: string[] = [];
  if (high) {
    const text = windowSentence(
      low ? 'High and low' : 'High',
      hour => `${low ? 'cover' : 'covers'} the 24 hours to ${hourText(hour)}`,
      hourRuns(low ? [highDays, lowDays] : [highDays])
    );
    if (text) {
      windows.push(text);
    }
  }
  if (precip) {
    const text = windowSentence('Precipitation', hour => `covers the 24 hours from ${hourText(hour)}`, hourRuns([precipDays]));
    if (text) {
      windows.push(text);
    }
  }
  if (windows.length > 0) {
    lines.push(`*${windows.join(' ')} These are not local calendar days.*`, '');
  }

  lines.push(
    '*The figures above this section come from a model for a grid cell, so the two can differ.*',
    '',
    `*Source: SMHI, CC BY 4.0 (${SMHI_LICENCE_URL}). This server chose the stations and days and converted the units.*`
  );
  return lines.join('\n');
}
