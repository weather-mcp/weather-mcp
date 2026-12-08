/**
 * RCC ACIS station normals: the pure half. A MultiStnData station list, the
 * nearest qualifying station within a fixed radius, a StnData leap-year table
 * keyed by date, and the station line. No I/O: the service imports from here.
 *
 * Third-party JSON, so every nested slot is narrowed from `unknown`; a bad
 * element is skipped, never thrown on (G197). Fields are read by name, and the
 * positional `data` follows our own `elems` order (G4).
 */

import { calculateDistance } from './distance.js';
import { singleLineText } from './upstreamText.js';
import { formatDistanceFromKm, formatElevationFromM } from './unitFormat.js';
import type { UnitPreferences } from '../config/units.js';

/** A station is "this place" only within this distance of the point. */
export const ACIS_NORMALS_RADIUS_KM = 25;
/** Latitude half-extent of the search box (0.25 deg = 27.8 km). */
export const ACIS_NORMALS_LAT_HALF_DEG = 0.25;
/** Cap on the longitude half-extent, so the box stays bounded near the poles. */
const ACIS_NORMALS_LON_HALF_MAX_DEG = 1.0;
/** One fixed date for the pick request; the normal's presence does not vary by day. */
export const ACIS_NORMALS_PROBE_DATE = '2024-07-01';
/** A leap year, so 02-29 is a real slot. */
export const ACIS_NORMALS_YEAR = 2024;
/** More stations than this and the list is refused whole (the list decides "nearest"; G8, G208). */
export const ACIS_NORMALS_MAX_STATIONS = 2000;
/** A leap year is 366 rows; more than this is not the table we asked for. */
export const ACIS_NORMALS_MAX_ROWS = 400;
/**
 * Wall-clock cap on the one-station `/StnData` requests (the normals table and the
 * observed days; the records requests keep their own), and the floor of the
 * station-list cap below.
 * Measured MultiStnData POSTs took 1.17 s, 0.21 s, 0.21 s and 2.71 s; a 2.5 s cap
 * failed live reads twice, so the cap leaves headroom over the slowest.
 */
export const ACIS_NORMALS_REQUEST_TIMEOUT_MS = 5_000;
/**
 * Ceiling of the station-list (`/MultiStnData`) cap. The measured maximum was 18.98 s
 * (n = 120, 2026-12-07); the tail is bimodal, so only a ceiling near 20 s catches the
 * slow mode.
 */
export const ACIS_STATION_LIST_MAX_TIMEOUT_MS = 20_000;
/**
 * Keeps a list that runs to its cap strictly above the next step's skip gate
 * (`budgetTooShort` admits only `remaining > minimum`).
 */
export const ACIS_STATION_LIST_CAP_MARGIN_MS = 1_000;
/**
 * The station-list request cap: the budget left, less the reserve the later steps need
 * and the margin, floored at `ACIS_NORMALS_REQUEST_TIMEOUT_MS` and capped at
 * `ACIS_STATION_LIST_MAX_TIMEOUT_MS`. `undefined` (no budget scope) returns `undefined`,
 * so the caller keeps its old cap. A non-finite remainder returns the floor.
 */
export function acisStationListTimeoutMs(
  remainingMs: number | undefined,
  reserveMs: number
): number | undefined {
  if (remainingMs === undefined) {
    return undefined;
  }
  if (!Number.isFinite(remainingMs)) {
    return ACIS_NORMALS_REQUEST_TIMEOUT_MS;
  }
  return Math.min(
    ACIS_STATION_LIST_MAX_TIMEOUT_MS,
    Math.max(
      ACIS_NORMALS_REQUEST_TIMEOUT_MS,
      Math.floor(remainingMs - reserveMs - ACIS_STATION_LIST_CAP_MARGIN_MS)
    )
  );
}
/** The three normal elements, in the order the parsers read `data`. "1" is 1991-2020. */
export const ACIS_NORMALS_ELEMS = [
  { name: 'maxt', normal: '1' },
  { name: 'mint', normal: '1' },
  { name: 'pcpn', normal: '1' }
] as const;
/**
 * The station-list pick needs only the temperature normals, kept in positions 0 and 1
 * as `ACIS_NORMALS_ELEMS` has them. Live, the answer drops precipitation-only stations
 * and the parsed candidate set was identical in 40/40 pairs. The table request keeps
 * all three (`ACIS_NORMALS_ELEMS`).
 */
export const ACIS_NORMALS_LIST_ELEMS = [
  { name: 'maxt', normal: '1' },
  { name: 'mint', normal: '1' }
] as const;

const FEET_TO_METERS = 0.3048;

export interface AcisNormalsCandidate {
  /** The station id as ACIS sent it (threaded id preferred, else the first). */
  sid: string;
  name: string;
  latitude: number;
  longitude: number;
  elevationFt?: number;
}

export interface AcisNormalsTableSlot {
  tempHigh: number;
  tempLow: number;
  precipitation: number | null;
}

/** `MM-DD` (leap calendar) to its slot; `null` when the day has no temperature normal. */
export interface AcisNormalsTable {
  slots: Record<string, AcisNormalsTableSlot | null>;
}

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** ACIS value strings: a plain number parses; "M", "T", "" and anything else do not (G56). */
function parseValue(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const text = value.trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) {
    return undefined;
  }
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function monthDayKey(month: number, day: number): string {
  return `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** `west,south,east,north`, the box that keeps the 25 km circle inside at every US latitude. */
export function buildNormalsBbox(latitude: number, longitude: number): string {
  const cosLat = Math.cos((latitude * Math.PI) / 180);
  const lonHalf = cosLat > 0
    ? Math.min(ACIS_NORMALS_LAT_HALF_DEG / cosLat, ACIS_NORMALS_LON_HALF_MAX_DEG)
    : ACIS_NORMALS_LON_HALF_MAX_DEG;
  const west = Math.max(longitude - lonHalf, -180);
  const east = Math.min(longitude + lonHalf, 180);
  const south = Math.max(latitude - ACIS_NORMALS_LAT_HALF_DEG, -90);
  const north = Math.min(latitude + ACIS_NORMALS_LAT_HALF_DEG, 90);
  return [west, south, east, north].join(',');
}

/** True for exactly `{"error":"no data available"}`. */
export function isNoDataAnswer(body: unknown): boolean {
  return isRecord(body) && Object.keys(body).length === 1 && body.error === 'no data available';
}

/** The sid to query with: a threaded id if present, else the first. Shared with the records path. */
export function pickStationId(sids: unknown): string | undefined {
  if (!Array.isArray(sids)) {
    return undefined;
  }
  const strings = sids.filter((s): s is string => typeof s === 'string' && s.length > 0);
  return strings.find(s => /thr/i.test(s)) ?? strings[0];
}

function parseCandidate(entry: unknown): AcisNormalsCandidate | null {
  if (!isRecord(entry) || !isRecord(entry.meta) || !Array.isArray(entry.data)) {
    return null;
  }
  const meta = entry.meta;
  const high = parseValue(entry.data[0]);
  const low = parseValue(entry.data[1]);
  if (high === undefined || low === undefined) {
    return null;
  }
  const sid = pickStationId(meta.sids);
  if (sid === undefined || !Array.isArray(meta.ll)) {
    return null;
  }
  const longitude = finiteNumber(meta.ll[0]);
  const latitude = finiteNumber(meta.ll[1]);
  if (longitude === undefined || latitude === undefined) {
    return null;
  }
  const elevationFt = finiteNumber(meta.elev);
  const candidate: AcisNormalsCandidate = {
    sid,
    name: typeof meta.name === 'string' ? meta.name : '',
    latitude,
    longitude
  };
  if (elevationFt !== undefined) {
    candidate.elevationFt = elevationFt;
  }
  return candidate;
}

/**
 * The stations in a MultiStnData normals answer that publish BOTH temperature
 * normals. A precip-only station (CoCoRaHS) is dropped here. Over the station
 * cap the whole list is refused: it decides "nearest".
 */
export function parseNormalsStationList(body: unknown): AcisNormalsCandidate[] {
  // An `error` key is a fault whatever else the body carries: refused before `data` is read,
  // so an error envelope with an empty list is never cached as "no station here" (G4).
  if (!isRecord(body) || Object.prototype.hasOwnProperty.call(body, 'error') || !Array.isArray(body.data)) {
    throw new Error('Malformed ACIS MultiStnData response');
  }
  if (body.data.length > ACIS_NORMALS_MAX_STATIONS) {
    throw new Error('ACIS MultiStnData response exceeds station cap');
  }
  const out: AcisNormalsCandidate[] = [];
  for (const entry of body.data) {
    const candidate = parseCandidate(entry);
    if (candidate) {
      out.push(candidate);
    }
  }
  return out;
}

/** The nearest candidate within the radius, ties broken by station id; `null` when none. */
export function selectNormalsStation(
  candidates: readonly AcisNormalsCandidate[],
  latitude: number,
  longitude: number
): { candidate: AcisNormalsCandidate; distanceKm: number } | null {
  let best: { candidate: AcisNormalsCandidate; distanceKm: number } | null = null;
  for (const candidate of candidates) {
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
 * A StnData leap-year normals answer as `MM-DD` slots, keyed by each row's own
 * date. Zero usable slots throws: an empty table is not "no normals".
 */
export function parseNormalsTable(body: unknown): AcisNormalsTable {
  if (isNoDataAnswer(body)) {
    throw new Error('ACIS has no normals for this station');
  }
  // Any other `error` key is a fault too, even beside a usable `data` array (G4).
  if (!isRecord(body) || Object.prototype.hasOwnProperty.call(body, 'error') || !Array.isArray(body.data)) {
    throw new Error('Malformed ACIS StnData response');
  }
  if (body.data.length > ACIS_NORMALS_MAX_ROWS) {
    throw new Error('ACIS StnData response exceeds row cap');
  }
  const slots: Record<string, AcisNormalsTableSlot | null> = {};
  for (let month = 1; month <= 12; month++) {
    for (let day = 1; day <= DAYS_IN_MONTH[month - 1]!; day++) {
      slots[monthDayKey(month, day)] = null;
    }
  }
  let usable = 0;
  for (const row of body.data) {
    if (!Array.isArray(row) || typeof row[0] !== 'string') {
      continue;
    }
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(row[0]);
    if (!match || Number(match[1]) !== ACIS_NORMALS_YEAR) {
      continue;
    }
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > DAYS_IN_MONTH[month - 1]!) {
      continue;
    }
    const tempHigh = parseValue(row[1]);
    const tempLow = parseValue(row[2]);
    if (tempHigh === undefined || tempLow === undefined) {
      continue;
    }
    slots[monthDayKey(month, day)] = {
      tempHigh,
      tempLow,
      precipitation: parseValue(row[3]) ?? null
    };
    usable++;
  }
  if (usable === 0) {
    throw new Error('ACIS StnData response has no usable normals');
  }
  return { slots };
}

/** The slot for a month and day, or `null` when there is none. */
export function normalsSlot(
  table: AcisNormalsTable,
  month: number,
  day: number
): AcisNormalsTableSlot | null {
  const key = monthDayKey(month, day);
  if (!Object.prototype.hasOwnProperty.call(table.slots, key)) {
    return null;
  }
  return table.slots[key] ?? null;
}

/** `**Normals station:** <name> — <distance> away, elevation <e>`; one line under its server-owned label (G203). Serves both station sources (RCC ACIS and keyed NCEI). */
export function formatAcisNormalsStationLine(
  name: string,
  distanceKm: number,
  elevationFt: number | undefined,
  prefs: UnitPreferences
): string {
  const label = singleLineText(name) ?? 'unnamed station';
  const distance = formatDistanceFromKm(distanceKm, prefs);
  const elevation =
    elevationFt !== undefined && Number.isFinite(elevationFt)
      ? `, elevation ${formatElevationFromM(elevationFt * FEET_TO_METERS, prefs)}`
      : '';
  return `**Normals station:** ${label} — ${distance} away${elevation}`;
}
