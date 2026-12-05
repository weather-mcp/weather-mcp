/**
 * RCC ACIS observed station days: the pure half. A MultiStnData coverage list
 * (`smry_only` counts), the nearest station with a usable record for a range,
 * and the StnData daily rows parsed to tagged values. No I/O: the service
 * imports from here, never the reverse.
 *
 * Third-party JSON, so every nested slot is narrowed from `unknown` (G197). The
 * StnData `data` rows follow our own `elems` order, the one place position is
 * the contract; each row's date is checked against the expected sequence.
 */

import { calculateDistance } from './distance.js';
import {
  ACIS_NORMALS_MAX_STATIONS,
  ACIS_NORMALS_RADIUS_KM,
  pickStationId
} from './acisNormals.js';

/** A station qualifies when its count reaches this share of the usable days. */
export const ACIS_OBSERVED_MIN_COVERAGE = 0.8;
/** Daily rows render up to this many days; above it only the totals do. */
export const ACIS_OBSERVED_MAX_ROWS_SHOWN = 31;
/** More rows than this is not the answer we asked for (G8: refuse, never trim; totals come from the rows). */
export const ACIS_OBSERVED_MAX_ROWS = 400;
/** The StnData `elems`, in the order the row parser reads each row. */
export const ACIS_OBSERVED_ELEMS = ['maxt', 'mint', 'pcpn', 'snow', 'snwd'] as const;

type ObservedElem = (typeof ACIS_OBSERVED_ELEMS)[number];

/** One parsed cell. `missing` is the only unreported kind (G56: every encoding of it lands here). */
export type AcisObservedValue =
  | { kind: 'value'; n: number }
  | { kind: 'trace' }
  | { kind: 'missing' }
  /** "S": this day's amount is reported in a later accumulated total. */
  | { kind: 'subsequent' }
  /** "<n>A": an amount accumulated over this day and the run of "S" days before it. */
  | { kind: 'accumulated'; n: number };

export interface AcisObservedDay {
  /** `YYYY-MM-DD` */
  date: string;
  maxt: AcisObservedValue;
  mint: AcisObservedValue;
  pcpn: AcisObservedValue;
  snow: AcisObservedValue;
  snwd: AcisObservedValue;
}

export interface AcisObservedCandidate {
  sid: string;
  name: string;
  latitude: number;
  longitude: number;
  elevationFt?: number;
  /** Days with a `maxt` reading in the requested range (0 when ACIS sent "M"). */
  tempCount: number;
  /** Days with a `pcpn` reading in the requested range. */
  precipCount: number;
}

export interface AcisObservedSelection {
  candidate: AcisObservedCandidate;
  distanceKm: number;
  precipOnly: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** A count cell: a non-negative integer string or number; "M", empty and anything else is 0. */
function parseCount(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 ? value : 0;
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
    return 0;
  }
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

const MISSING: AcisObservedValue = { kind: 'missing' };
const NUMBER_PATTERN = /^-?\d+(\.\d+)?$/;
const ACCUMULATED_PATTERN = /^(-?\d+(?:\.\d+)?)A$/;

/**
 * One ACIS cell. A plain number is a value; "T" is trace (precipitation, snow and snow
 * depth only); "S" is subsequent and "<n>A" accumulated (precipitation and snow only).
 * A suffixed cell on any other element is missing, and a suffixed cell is never
 * `parseFloat`ed. "M", empty and anything unparsable is missing.
 */
function parseCell(value: unknown, elem: ObservedElem): AcisObservedValue {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { kind: 'value', n: value } : MISSING;
  }
  if (typeof value !== 'string') {
    return MISSING;
  }
  const text = value.trim();
  if (NUMBER_PATTERN.test(text)) {
    const n = Number(text);
    return Number.isFinite(n) ? { kind: 'value', n } : MISSING;
  }
  const amountElem = elem === 'pcpn' || elem === 'snow';
  if (text === 'T' && (amountElem || elem === 'snwd')) {
    return { kind: 'trace' };
  }
  if (text === 'S' && amountElem) {
    return { kind: 'subsequent' };
  }
  if (amountElem) {
    const match = ACCUMULATED_PATTERN.exec(text);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n)) {
        return { kind: 'accumulated', n };
      }
    }
  }
  return MISSING;
}

function parseObservedCandidate(entry: unknown): AcisObservedCandidate | null {
  if (!isRecord(entry) || !isRecord(entry.meta) || !Array.isArray(entry.smry)) {
    return null;
  }
  const meta = entry.meta;
  const sid = pickStationId(meta.sids);
  if (sid === undefined || !Array.isArray(meta.ll)) {
    return null;
  }
  const longitude = finiteNumber(meta.ll[0]);
  const latitude = finiteNumber(meta.ll[1]);
  if (longitude === undefined || latitude === undefined) {
    return null;
  }
  const candidate: AcisObservedCandidate = {
    sid,
    name: typeof meta.name === 'string' ? meta.name : '',
    latitude,
    longitude,
    tempCount: parseCount(entry.smry[0]),
    precipCount: parseCount(entry.smry[1])
  };
  const elevationFt = finiteNumber(meta.elev);
  if (elevationFt !== undefined) {
    candidate.elevationFt = elevationFt;
  }
  return candidate;
}

/**
 * Every station in a MultiStnData `smry_only` answer, with its temperature and
 * precipitation counts. Unfiltered: the caller selects at read time (G6). An
 * `error` key or a non-array `data` throws (G4); over the station cap the whole
 * list is refused because it decides "nearest" (G8, G208); `{"data":[]}` is an
 * honest empty list.
 */
export function parseObservedStationList(body: unknown): AcisObservedCandidate[] {
  if (!isRecord(body) || Object.prototype.hasOwnProperty.call(body, 'error') || !Array.isArray(body.data)) {
    throw new Error('Malformed ACIS MultiStnData response');
  }
  if (body.data.length > ACIS_NORMALS_MAX_STATIONS) {
    throw new Error('ACIS MultiStnData response exceeds station cap');
  }
  const out: AcisObservedCandidate[] = [];
  for (const entry of body.data) {
    const candidate = parseObservedCandidate(entry);
    if (candidate) {
      out.push(candidate);
    }
  }
  return out;
}

function nearest(
  candidates: readonly AcisObservedCandidate[],
  latitude: number,
  longitude: number,
  qualifies: (candidate: AcisObservedCandidate) => boolean
): { candidate: AcisObservedCandidate; distanceKm: number } | null {
  let best: { candidate: AcisObservedCandidate; distanceKm: number } | null = null;
  for (const candidate of candidates) {
    if (!qualifies(candidate)) {
      continue;
    }
    const distanceKm = calculateDistance(latitude, longitude, candidate.latitude, candidate.longitude);
    if (!Number.isFinite(distanceKm) || distanceKm > ACIS_NORMALS_RADIUS_KM) {
      continue;
    }
    if (
      best === null ||
      distanceKm < best.distanceKm ||
      (distanceKm === best.distanceKm && candidate.sid < best.candidate.sid)
    ) {
      best = { candidate, distanceKm };
    }
  }
  return best;
}

/**
 * The nearest station within the radius whose temperature count covers at least
 * `ceil(0.8 x usableDays)`; failing that, the nearest whose precipitation count
 * does, flagged `precipOnly`; else `null`. Ties by `sid` string order.
 */
export function selectObservedStation(
  candidates: readonly AcisObservedCandidate[],
  latitude: number,
  longitude: number,
  usableDays: number
): AcisObservedSelection | null {
  if (!Number.isFinite(usableDays) || usableDays < 1) {
    return null;
  }
  const needed = Math.ceil(ACIS_OBSERVED_MIN_COVERAGE * usableDays);
  const withTemp = nearest(candidates, latitude, longitude, c => c.tempCount >= needed);
  if (withTemp) {
    return { ...withTemp, precipOnly: false };
  }
  const withPrecip = nearest(candidates, latitude, longitude, c => c.precipCount >= needed);
  return withPrecip ? { ...withPrecip, precipOnly: true } : null;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isoDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number, w: number): string => String(n).padStart(w, '0');
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;
}

function dateMs(value: string): number {
  const match = DATE_PATTERN.exec(value);
  if (!match) {
    throw new Error('Invalid observed date range');
  }
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (!Number.isFinite(ms) || isoDate(ms) !== value) {
    throw new Error('Invalid observed date range');
  }
  return ms;
}

/**
 * The `YYYY-MM-DD` sequence from `start` to `end` inclusive, by `Date.UTC`
 * arithmetic on the parsed components, never a string read in the process zone
 * (G162). Stops one past `ACIS_OBSERVED_MAX_ROWS` so an absurd range stays bounded.
 */
export function expectedDates(start: string, end: string): string[] {
  const first = dateMs(start);
  const last = dateMs(end);
  const out: string[] = [];
  for (let ms = first; ms <= last && out.length <= ACIS_OBSERVED_MAX_ROWS; ms += 86_400_000) {
    out.push(isoDate(ms));
  }
  return out;
}

/** Days in the range dated before `todayUtc` (`YYYY-MM-DD`); today and later are not yet a record. */
export function usableRangeDays(start: string, end: string, todayUtc: string): number {
  return expectedDates(start, end).filter(date => date < todayUtc).length;
}

/**
 * A StnData answer as one parsed day per expected date. An `error` key, a
 * non-array `data`, more than `ACIS_OBSERVED_MAX_ROWS` rows, a row count other
 * than the range's, or any row whose date is not the expected one at its index
 * throws (G4, G8).
 */
export function parseObservedDays(body: unknown, start: string, end: string): AcisObservedDay[] {
  if (!isRecord(body) || Object.prototype.hasOwnProperty.call(body, 'error') || !Array.isArray(body.data)) {
    throw new Error('Malformed ACIS StnData response');
  }
  if (body.data.length > ACIS_OBSERVED_MAX_ROWS) {
    throw new Error('ACIS StnData response exceeds row cap');
  }
  const dates = expectedDates(start, end);
  if (body.data.length !== dates.length) {
    throw new Error('ACIS StnData dates out of sequence');
  }
  return body.data.map((row: unknown, index): AcisObservedDay => {
    if (!Array.isArray(row) || row[0] !== dates[index]) {
      throw new Error('ACIS StnData dates out of sequence');
    }
    return {
      date: dates[index]!,
      maxt: parseCell(row[1], 'maxt'),
      mint: parseCell(row[2], 'mint'),
      pcpn: parseCell(row[3], 'pcpn'),
      snow: parseCell(row[4], 'snow'),
      snwd: parseCell(row[5], 'snwd')
    };
  });
}
