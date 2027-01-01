/**
 * NDBC `latest_obs.txt` parsing, nearest-buoy selection and buoy section lines (pure, zero I/O).
 *
 * Three-layer split: `NdbcService` fetches, this module classifies and renders, the handler composes.
 * The service imports the constants below from here, never the reverse.
 *
 * Contract notes (see `.devdocs/plan-marine-tides-buoys-impl.md` GD6-GD9):
 * - Columns are mapped by header NAME, never by position (CLAUDE.md "Parse by field name").
 * - Text with no `#STN` header, or a data section in which no row is usable, THROWS (G4). A header with
 *   no data rows is a valid empty file.
 * - Every field that is not a plain decimal number is absent, not only `MM` (G56). Where `0` is
 *   physically impossible (a wave period) it is a second sentinel and is absent too; where `0` is a
 *   reading (a calm wind, a flat sea) it stays.
 * - A row set past `NDBC_MAX_ROWS` is returned trimmed, and the caller must treat the part as failed:
 *   a buoy in the retained prefix may not be the nearest (G8).
 * - Every upstream time is a UTC field set built with `Date.UTC`, never `new Date(string)` (G162).
 * - `now` is always injected; nothing here reads the clock (G67).
 */

import { bearingDegrees, calculateDistance } from './distance.js';
import { formatDirection, formatWaveHeight, formatWavePeriod, formatWindSpeed } from './marine.js';
import { formatInTimezoneWithZone, formatObservationAge } from './timezone.js';
import { formatPartBlock, formatStationDistance } from './tides.js';
import { defaultUnitPreferences, type TemperatureUnit } from '../config/units.js';

// ---------------------------------------------------------------------------
// Constants (pinned to literals in tests/unit/buoy-obs.test.ts, G160)
// ---------------------------------------------------------------------------

/** The nearest buoy is shown only inside this radius. */
export const BUOY_CAP_KM = 50;
/** A buoy row older than this is not a candidate. */
export const BUOY_MAX_AGE_HOURS = 3;
/** ≥ 8x the largest measured answer (the 91 KB file). */
export const NDBC_MAX_RESPONSE_BYTES = 1024 * 1024;
/** Data rows kept (763 measured). One past this trims. */
export const NDBC_MAX_ROWS = 5000;
/** A row stamped later than now plus this is refused (clock skew). */
export const BUOY_FUTURE_SKEW_MS = 5 * 60 * 1000;

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/** One station's newest observation. A column the row did not publish (or published unusably) is absent. */
export interface BuoyRow {
  id: string;
  lat: number;
  lon: number;
  timeMs: number;
  /** Wind direction, degrees true. */
  wdir?: number;
  /** Wind speed, m/s. */
  wspd?: number;
  /** Gust, m/s. */
  gst?: number;
  /** Significant wave height, m. */
  wvht?: number;
  /** Dominant wave period, s. */
  dpd?: number;
  /** Sea-level pressure, hPa. */
  pres?: number;
  /** Air temperature, degrees C. */
  atmp?: number;
  /** Water temperature, degrees C. */
  wtmp?: number;
}

export interface LatestObs {
  rows: BuoyRow[];
  /** True when the file had more than `NDBC_MAX_ROWS` data lines; the part must then be a failure line (G8). */
  trimmed: boolean;
}

export interface NearestBuoy {
  row: BuoyRow;
  distanceKm: number;
  /** Degrees clockwise from north, from the point to the buoy. */
  bearing: number;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const NUMBER_PATTERN = /^[+-]?\d+(?:\.\d+)?$/;

/** A plain decimal field to a finite number; `MM`, `''`, `NaN`, `1e5` and every other field give `undefined` (G56). */
function parseField(field: string | undefined): number | undefined {
  if (field === undefined || !NUMBER_PATTERN.test(field)) return undefined;
  const n = Number(field);
  return Number.isFinite(n) ? n : undefined;
}

/** `field` as a number inside `[min, max]` (or `(min, max]` when `minExclusive`), else `undefined`. */
function inRange(field: string | undefined, min: number, max: number, minExclusive = false): number | undefined {
  const n = parseField(field);
  if (n === undefined) return undefined;
  if (minExclusive ? n <= min : n < min) return undefined;
  return n > max ? undefined : n;
}

/** A real UTC instant from the five time fields, else `undefined` (G162). */
function utcInstant(y: number, mo: number, d: number, h: number, mi: number): number | undefined {
  if (![y, mo, d, h, mi].every(Number.isInteger)) return undefined;
  const ms = Date.UTC(y, mo - 1, d, h, mi);
  const back = new Date(ms);
  if (
    back.getUTCFullYear() !== y ||
    back.getUTCMonth() !== mo - 1 ||
    back.getUTCDate() !== d ||
    back.getUTCHours() !== h ||
    back.getUTCMinutes() !== mi
  ) {
    return undefined;
  }
  return ms;
}

const REQUIRED_COLUMNS = ['STN', 'LAT', 'LON', 'YYYY', 'MM', 'DD', 'hh', 'mm'] as const;

/**
 * Parse `latest_obs.txt` by header name. The header is the first line starting `#STN`; every other
 * `#` line (the live units line starts `#text`) is skipped. Throws (fixed text) when there is no
 * header, a required column is missing, or the file has data lines and none is usable. A row whose
 * field count differs from the header, or whose station, position or time is unusable, is skipped.
 */
export function parseLatestObs(text: string): LatestObs {
  if (typeof text !== 'string') throw new Error('NDBC latest observations were not in the expected shape');
  const lines = text.split(/\r?\n/);
  const headerIndex = lines.findIndex((l) => l.startsWith('#STN'));
  if (headerIndex === -1) throw new Error('NDBC latest observations were not in the expected shape');

  const names = lines[headerIndex]!.slice(1).trim().split(/\s+/);
  const col = new Map<string, number>();
  names.forEach((name, i) => {
    if (!col.has(name)) col.set(name, i);
  });
  if (REQUIRED_COLUMNS.some((name) => !col.has(name))) {
    throw new Error('NDBC latest observations were not in the expected shape');
  }
  const at = (name: string): number => col.get(name) ?? -1;

  const dataLines: string[] = [];
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('#') || line.trim() === '') continue;
    dataLines.push(line);
  }
  const trimmed = dataLines.length > NDBC_MAX_ROWS;
  const kept = trimmed ? dataLines.slice(0, NDBC_MAX_ROWS) : dataLines;

  const rows: BuoyRow[] = [];
  for (const line of kept) {
    const t = line.trim().split(/\s+/);
    if (t.length !== names.length) continue;
    const get = (name: string): string | undefined => t[at(name)];

    const id = get('STN');
    const lat = inRange(get('LAT'), -90, 90);
    const lon = inRange(get('LON'), -180, 180);
    if (id === undefined || id === '' || lat === undefined || lon === undefined) continue;
    const timeMs = utcInstant(
      Number(get('YYYY')),
      Number(get('MM')),
      Number(get('DD')),
      Number(get('hh')),
      Number(get('mm'))
    );
    if (timeMs === undefined) continue;

    const wdir = inRange(get('WDIR'), 0, 360);
    const wspd = inRange(get('WSPD'), 0, 120);
    const gst = inRange(get('GST'), 0, 120);
    const wvht = inRange(get('WVHT'), 0, 40);
    // A wave period of 0 s is impossible: the live file sends it (Korean buoys, integer-rounded) beside a real height.
    const dpd = inRange(get('DPD'), 0, 60, true);
    const pres = inRange(get('PRES'), 850, 1090);
    const atmp = inRange(get('ATMP'), -90, 60);
    const wtmp = inRange(get('WTMP'), -5, 50);

    rows.push({
      id,
      lat,
      lon,
      timeMs,
      ...(wdir !== undefined ? { wdir } : {}),
      ...(wspd !== undefined ? { wspd } : {}),
      ...(gst !== undefined ? { gst } : {}),
      ...(wvht !== undefined ? { wvht } : {}),
      ...(dpd !== undefined ? { dpd } : {}),
      ...(pres !== undefined ? { pres } : {}),
      ...(atmp !== undefined ? { atmp } : {}),
      ...(wtmp !== undefined ? { wtmp } : {}),
    });
  }
  if (dataLines.length > 0 && rows.length === 0) {
    throw new Error('NDBC latest observations had no usable rows');
  }
  return { rows, trimmed };
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

/** True when the row carries at least one of wave height, wind speed, water temperature or pressure. */
function hasRenderableValue(row: BuoyRow): boolean {
  return row.wvht !== undefined || row.wspd !== undefined || row.wtmp !== undefined || row.pres !== undefined;
}

/**
 * The nearest buoy within `capKm` (inclusive) whose row is no older than `maxAgeH` hours, no more than
 * 5 minutes ahead of `nowMs`, and carries a renderable value. Nearest first, ties by id; `null` when none.
 */
export function selectNearestBuoy(
  rows: readonly BuoyRow[],
  lat: number,
  lon: number,
  nowMs: number,
  capKm: number = BUOY_CAP_KM,
  maxAgeH: number = BUOY_MAX_AGE_HOURS
): NearestBuoy | null {
  let best: { row: BuoyRow; distanceKm: number } | null = null;
  for (const row of rows) {
    if (row.timeMs > nowMs + BUOY_FUTURE_SKEW_MS) continue;
    if (nowMs - row.timeMs > maxAgeH * 3600 * 1000) continue;
    if (!hasRenderableValue(row)) continue;
    const distanceKm = calculateDistance(lat, lon, row.lat, row.lon);
    if (!Number.isFinite(distanceKm) || distanceKm > capKm) continue;
    if (
      best === null ||
      distanceKm < best.distanceKm ||
      (distanceKm === best.distanceKm && row.id < best.row.id)
    ) {
      best = { row, distanceKm };
    }
  }
  if (best === null) return null;
  return {
    row: best.row,
    distanceKm: best.distanceKm,
    bearing: bearingDegrees(lat, lon, best.row.lat, best.row.lon),
  };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const MS_TO_KMH = 3.6;
const HPA_TO_INHG = 0.02952998;

function noNegativeZero(s: string): string {
  return /^-0(?:\.0+)?$/.test(s) ? s.slice(1) : s;
}

/** `51.3°F (10.7°C)`, or `10.7°C (51.3°F)` where Celsius is the unit of the call. */
export function formatTemperature(celsius: number, first: TemperatureUnit = 'F'): string {
  const f = noNegativeZero(((celsius * 9) / 5 + 32).toFixed(1));
  const c = noNegativeZero(celsius.toFixed(1));
  return first === 'C' ? `${c}°C (${f}°F)` : `${f}°F (${c}°C)`;
}

/** `1004.6 hPa (29.67 inHg)`. */
function formatPressure(hpa: number): string {
  return `${hpa.toFixed(1)} hPa (${(hpa * HPA_TO_INHG).toFixed(2)} inHg)`;
}

function wavesLine(row: BuoyRow): string | undefined {
  const parts: string[] = [];
  if (row.wvht !== undefined) parts.push(`height ${formatWaveHeight(row.wvht)}`);
  if (row.dpd !== undefined) parts.push(`dominant period ${formatWavePeriod(row.dpd)}`);
  return parts.length > 0 ? `**Waves:** ${parts.join(', ')}` : undefined;
}

function windLine(row: BuoyRow): string | undefined {
  // Direction 0 with speed 0 is the code for calm; north is 360. A report with a gust is shown as it came.
  if (row.wdir === 0 && row.wspd === 0 && !(row.gst !== undefined && row.gst > 0)) return '**Wind:** calm';
  const parts: string[] = [];
  if (row.wdir !== undefined) parts.push(`from ${formatDirection(row.wdir)}`);
  if (row.wspd !== undefined) parts.push(formatWindSpeed(row.wspd * MS_TO_KMH));
  if (row.gst !== undefined) parts.push(`gusting ${formatWindSpeed(row.gst * MS_TO_KMH)}`);
  return parts.length > 0 ? `**Wind:** ${parts.join(', ')}` : undefined;
}

/**
 * The whole `### Buoy observation` block for a selected buoy: station, distance and bearing, observation
 * time in the point's zone with its age, then only the columns the row published (GD6, GD7, GD9).
 */
export function formatBuoyLines(near: NearestBuoy, nowMs: number, timezone: string, temperatureUnit?: TemperatureUnit): string {
  const { row } = near;
  const ageMinutes = Math.max(0, Math.floor((nowMs - row.timeMs) / 60000));
  const lines: string[] = [
    `**Station:** NDBC station ${row.id}, ${formatStationDistance(near.distanceKm, near.bearing)}`,
    `**Observed:** ${formatInTimezoneWithZone(new Date(row.timeMs).toISOString(), timezone, 'medium', defaultUnitPreferences.timeFormat)} (${formatObservationAge(ageMinutes)})`,
  ];
  const optional: (string | undefined)[] = [
    wavesLine(row),
    windLine(row),
    row.wtmp !== undefined ? `**Water temperature:** ${formatTemperature(row.wtmp, temperatureUnit)}` : undefined,
    row.atmp !== undefined ? `**Air temperature:** ${formatTemperature(row.atmp, temperatureUnit)}` : undefined,
    row.pres !== undefined ? `**Sea-Level Pressure:** ${formatPressure(row.pres)}` : undefined,
  ];
  for (const line of optional) if (line !== undefined) lines.push(line);
  return formatPartBlock('buoy', lines);
}
