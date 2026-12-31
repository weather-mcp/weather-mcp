/**
 * Australian wave buoys (IMOS / AODN GeoServer WFS): pure, zero-I/O middle layer.
 *
 * Three-layer split: `ImosService` fetches the national last-7-hours layer, this module builds the
 * request parameters, parses the rows, selects the nearest usable buoy against a clock it is handed
 * and renders the part, and the handler decides when the part runs. This module owns the constants
 * below; the service imports them from here, never the reverse. It imports no service.
 *
 * Posture (G4, G6, G7, G8, G56, G72, G162, G203, G206):
 * - A body that is not a feature collection, a list that disagrees with its own `numberMatched`,
 *   more than `IMOS_MAX_ROWS` features, or no kept row with a usable height throws a fixed error.
 *   The last also catches a renamed height field and an empty national list. Never `[]` for a
 *   shape this code did not recognise.
 * - Every upstream field is read as `unknown`, by name. `TIME` is the instant; `time_end` is 11 h
 *   behind it at every site and is never requested or read.
 * - Bureau of Meteorology rows are dropped at parse (the Bureau hold stays), so they are never cached.
 * - The cache holds each row's instant, never an age or a choice of site: age, staleness and
 *   selection are computed on every call. The newest row of a site decides; an older row never
 *   stands in for it.
 * - A part asserts only what one buoy read. No text here says a place is calm or safe.
 */

import { bearingDegrees, calculateDistance } from './distance.js';
import { formatDirection, formatWaveHeight, formatWavePeriod } from './marine.js';
import { formatInTimezoneWithZone, formatObservationAge } from './timezone.js';
import { formatStationDistance } from './tides.js';
import { singleLineText } from './upstreamText.js';
import { defaultUnitPreferences } from '../config/units.js';

// ---------------------------------------------------------------------------
// Constants (pinned to literals in tests/unit/imos-buoys.test.ts, G160)
// ---------------------------------------------------------------------------

/**
 * The box an Australian point must sit in before any request is made (inclusive on both sides). A
 * request filter only, never a rendered claim: it holds Indonesian, Papua New Guinean and New
 * Zealand-side water, and the nearest-buoy radius decides what the part says.
 */
export const IMOS_DOMAIN_BOX = {
  minLatitude: -48,
  maxLatitude: -8,
  minLongitude: 108,
  maxLongitude: 160
} as const;

/** The nearest buoy is shown only inside this radius, in kilometres (inclusive). */
export const IMOS_CAP_KM = 50;
/** How far back the request reaches. The feed lags up to about 3 h before each hourly refresh. */
export const IMOS_WINDOW_MS = 7 * 60 * 60 * 1000;
/** A buoy whose newest row is older than this is not a candidate: exactly 6 h is shown, 1 ms more is not. */
export const IMOS_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** A shown reading older than this is marked stale: exactly 3 h is not, 1 ms more is. */
export const IMOS_STALE_MS = 3 * 60 * 60 * 1000;
/** A stamp this far ahead of the clock still counts; one millisecond more removes its site. */
export const IMOS_FUTURE_SKEW_MS = 5 * 60 * 1000;
/** Plausible significant wave height, metres, over 0 and at most this. */
export const IMOS_MAX_HEIGHT_M = 40;
/** Plausible peak wave period, seconds, over 0 and at most this. */
export const IMOS_MAX_PERIOD_S = 60;
/** Most features one answer may hold (778 is the fullest 7 hours seen). One past this throws (G8). */
export const IMOS_MAX_ROWS = 2000;
/** Largest answer body the service accepts (3.3 times the fullest 7 hours seen). */
export const IMOS_MAX_RESPONSE_BYTES = 1024 * 1024;

/** Fixed message: the answer was not a usable wave-buoy list. */
export const IMOS_UNUSABLE_MESSAGE = 'IMOS wave buoy service returned an unusable response';

/** The part heading. Owned here, not in the closed tides records (as the water-temperature part does). */
export const IMOS_PART_HEADING = '### Wave buoy (Australia)';
/** The one line under the heading when the fetch failed or the answer was unusable. */
export const IMOS_FAILURE_LINE = 'Australian wave buoy readings could not be retrieved.';
/** The observed section's intro when this part renders. */
export const IMOS_SECTION_INTRO =
  '*Observed and preliminary data from NOAA CO-OPS, NOAA NDBC and Australian wave buoys (IMOS/AODN) — not for navigation.*';

const SITE_NOTE =
  "*One buoy's reading, not quality controlled. It may sit in different water from this point, for example inside a bay or across a headland.*";
// The acknowledgement is the AODN record's own text, with its lower-case "strategy" (P13). Do not reword.
const SOURCE_NOTE =
  "*Source: Data was sourced from Australia's Integrated Marine Observing System (IMOS) - IMOS is enabled by the National Collaborative Research Infrastructure strategy (NCRIS). AODN, CC BY 4.0.*";

const WFS_TYPE_NAME = 'aodn:aodn_wave_nrt_v2_timeseries_map';
const WFS_PROPERTIES = 'institution,site_name,TIME,significant_wave_height,peak_wave_period,peak_wave_direction,geom';

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/** One kept row. A value the row published unusably is absent. */
export interface ImosWaveRow {
  institution: string;
  site: string;
  lat: number;
  lon: number;
  timeMs: number;
  /** Significant wave height, m. */
  heightM?: number;
  /** Peak wave period, s. */
  periodS?: number;
  /** Peak wave direction, degrees true. Present only beside a usable period. */
  directionDeg?: number;
}

export interface NearestImosBuoy {
  row: ImosWaveRow;
  distanceKm: number;
  /** Degrees clockwise from north, from the point to the buoy. */
  bearing: number;
  /** Milliseconds from the row's instant to the clock (may be negative within the skew). */
  ageMs: number;
  /** True when the age is over `IMOS_STALE_MS`. */
  stale: boolean;
}

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

/**
 * True when the point is inside the request box (inclusive). A request filter only, never a
 * rendered claim; a point outside it makes no request, no log and no output.
 */
export function isInImosDomain(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= IMOS_DOMAIN_BOX.minLatitude &&
    latitude <= IMOS_DOMAIN_BOX.maxLatitude &&
    longitude >= IMOS_DOMAIN_BOX.minLongitude &&
    longitude <= IMOS_DOMAIN_BOX.maxLongitude
  );
}

/**
 * The WFS query for the last 7 hours of every site. `geom` must be named: without it every feature
 * has no geometry (P1). The cut-off is floored to the minute, so one minute of calls shares a URL.
 * No coordinate of the caller is in it.
 */
export function imosRequestParams(nowMs: number): Record<string, string> {
  const since = new Date(nowMs - IMOS_WINDOW_MS).toISOString().slice(0, 16);
  return {
    service: 'WFS',
    version: '1.1.0',
    request: 'GetFeature',
    typeName: WFS_TYPE_NAME,
    outputFormat: 'application/json',
    propertyName: WFS_PROPERTIES,
    CQL_FILTER: `TIME AFTER ${since}:00Z`
  };
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const ISO_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?Z$/;

/**
 * A full ISO stamp ending in `Z`, with or without a fraction of a second, to a real UTC instant, else
 * `undefined`. Never `new Date(string)` (G162).
 */
function utcInstant(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const m = ISO_UTC.exec(value);
  if (m === null) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(ms);
  if (
    back.getUTCFullYear() !== y ||
    back.getUTCMonth() !== mo - 1 ||
    back.getUTCDate() !== d ||
    back.getUTCHours() !== h ||
    back.getUTCMinutes() !== mi ||
    back.getUTCSeconds() !== s
  ) {
    return undefined;
  }
  return ms + Math.floor(Number(m[7] ?? 0) * 1000);
}

/** A finite number over 0 and at most `max`, else `undefined`. A string, `null` and 0 are no value (G56). */
function positiveUpTo(value: unknown, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value > 0 && value <= max ? value : undefined;
}

/** A finite number from 0 to 360, both inclusive: 0 is north and is a reading beside a real period (P8). */
function bearingValue(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value >= 0 && value <= 360 ? value : undefined;
}

/** `[longitude, latitude]` of a GeoJSON Point, both finite and in range, else `undefined`. */
function pointCoordinates(geometry: unknown): { lat: number; lon: number } | undefined {
  if (!isPlainObject(geometry) || geometry['type'] !== 'Point') return undefined;
  const c = geometry['coordinates'];
  if (!Array.isArray(c) || c.length !== 2) return undefined;
  const [lon, lat] = c as unknown[];
  if (typeof lon !== 'number' || typeof lat !== 'number') return undefined;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return undefined;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return undefined;
  return { lat, lon };
}

/**
 * Parse the WFS GeoJSON answer by field name. Throws `IMOS_UNUSABLE_MESSAGE` for a non-object body
 * (the XML exception report arrives as a string under HTTP 200), `features` that is not an array, a
 * `numberMatched` that is not a number or disagrees with the list, more than `IMOS_MAX_ROWS`
 * features (checked before any row is kept, G8), and an answer with no kept row that has a usable
 * height. A row that is not readable, or belongs to the Bureau of Meteorology, is skipped.
 */
export function parseImosWaves(body: unknown): ImosWaveRow[] {
  if (!isPlainObject(body)) throw new Error(IMOS_UNUSABLE_MESSAGE);
  const features = body['features'];
  if (!Array.isArray(features)) throw new Error(IMOS_UNUSABLE_MESSAGE);
  if (features.length > IMOS_MAX_ROWS) throw new Error(IMOS_UNUSABLE_MESSAGE);
  const matched = body['numberMatched'];
  if (typeof matched !== 'number' || matched !== features.length) throw new Error(IMOS_UNUSABLE_MESSAGE);

  const rows: ImosWaveRow[] = [];
  let withHeight = 0;
  for (const feature of features as unknown[]) {
    if (!isPlainObject(feature)) continue;
    const props = feature['properties'];
    if (!isPlainObject(props)) continue;
    // Names are upstream text that renders outside a fence: one line each (G203).
    const institution = singleLineText(props['institution']);
    const site = singleLineText(props['site_name']);
    if (institution === undefined || site === undefined) continue;
    // A row with no institution is skipped above: nothing then shows it is not a Bureau row.
    if (institution.toLowerCase().includes('bureau of meteorology')) continue;
    const timeMs = utcInstant(props['TIME']);
    const position = pointCoordinates(feature['geometry']);
    if (timeMs === undefined || position === undefined) continue;

    const heightM = positiveUpTo(props['significant_wave_height'], IMOS_MAX_HEIGHT_M);
    const periodS = positiveUpTo(props['peak_wave_period'], IMOS_MAX_PERIOD_S);
    // Some sites send period and direction as 0 beside a real height: no period, no direction (P8).
    const directionDeg = periodS !== undefined ? bearingValue(props['peak_wave_direction']) : undefined;
    if (heightM !== undefined) withHeight++;
    rows.push({
      institution,
      site,
      lat: position.lat,
      lon: position.lon,
      timeMs,
      ...(heightM !== undefined ? { heightM } : {}),
      ...(periodS !== undefined ? { periodS } : {}),
      ...(directionDeg !== undefined ? { directionDeg } : {})
    });
  }
  if (withHeight === 0) throw new Error(IMOS_UNUSABLE_MESSAGE);
  return rows;
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

/**
 * The nearest buoy within `IMOS_CAP_KM` (inclusive) whose newest row has a height, is no older than
 * 6 h and no more than 5 min ahead of `nowMs`; ties by site name; `null` when none. Per site the
 * newest row decides (the first in the answer on a tie, future-stamped rows included): when it is
 * unusable the site is out, and no older row stands in. All comparisons are on raw milliseconds.
 */
export function selectNearestImosBuoy(
  rows: readonly ImosWaveRow[],
  lat: number,
  lon: number,
  nowMs: number
): NearestImosBuoy | null {
  const newest = new Map<string, ImosWaveRow>();
  for (const row of rows) {
    const key = JSON.stringify([row.institution, row.site]);
    const held = newest.get(key);
    if (held === undefined || row.timeMs > held.timeMs) newest.set(key, row);
  }

  let best: { row: ImosWaveRow; distanceKm: number } | null = null;
  for (const row of newest.values()) {
    if (row.heightM === undefined) continue;
    const ageMs = nowMs - row.timeMs;
    if (ageMs > IMOS_MAX_AGE_MS) continue;
    if (row.timeMs > nowMs + IMOS_FUTURE_SKEW_MS) continue;
    const distanceKm = calculateDistance(lat, lon, row.lat, row.lon);
    if (!Number.isFinite(distanceKm) || distanceKm > IMOS_CAP_KM) continue;
    if (
      best === null ||
      distanceKm < best.distanceKm ||
      (distanceKm === best.distanceKm && row.site < best.row.site)
    ) {
      best = { row, distanceKm };
    }
  }
  if (best === null) return null;
  const ageMs = nowMs - best.row.timeMs;
  return {
    row: best.row,
    distanceKm: best.distanceKm,
    bearing: bearingDegrees(lat, lon, best.row.lat, best.row.lon),
    ageMs,
    stale: ageMs > IMOS_STALE_MS
  };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function wavesLine(row: ImosWaveRow): string {
  const parts = [`height ${formatWaveHeight(row.heightM)}`];
  if (row.periodS !== undefined) parts.push(`peak period ${formatWavePeriod(row.periodS)}`);
  if (row.directionDeg !== undefined) parts.push(`from ${formatDirection(row.directionDeg)}`);
  return `- **Waves:** ${parts.join(', ')}`;
}

/**
 * The whole `### Wave buoy (Australia)` part for a selected buoy: station with distance and
 * bearing, operator, observation time in the point's zone with its age (marked stale over 3 h),
 * the waves the row published, then the two italic notes, each set apart by a blank line (G233).
 */
export function formatImosBuoyBlock(near: NearestImosBuoy, timezone: string): string {
  const { row } = near;
  const ageMinutes = Math.max(0, Math.floor(near.ageMs / 60000));
  const age = formatObservationAge(ageMinutes);
  const ageText = near.stale ? `${age} — stale, older than 3 hours` : age;
  return [
    IMOS_PART_HEADING,
    `- **Station:** ${row.site}, ${formatStationDistance(near.distanceKm, near.bearing)}`,
    `- **Operator:** ${row.institution}`,
    `- **Observed:** ${formatInTimezoneWithZone(new Date(row.timeMs).toISOString(), timezone, 'medium', defaultUnitPreferences.timeFormat)} (${ageText})`,
    wavesLine(row),
    '',
    SITE_NOTE,
    '',
    SOURCE_NOTE
  ].join('\n');
}

/** The part when the fetch failed or the answer was unusable: its heading and one stated line. */
export function formatImosFailureBlock(): string {
  return [IMOS_PART_HEADING, IMOS_FAILURE_LINE].join('\n');
}
