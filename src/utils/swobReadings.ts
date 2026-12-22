/**
 * ECCC SWOB station readings (Environment and Climate Change Canada's own hourly stations): pure,
 * zero-I/O middle layer.
 *
 * Three-layer split: `EcccSwobService` fetches the rows near one 2 dp point, this module builds the
 * request, parses the rows, selects one station against a clock it is handed and renders the
 * section, and the handler decides when the section runs. This module owns the constants below;
 * the service imports them from here, never the reverse. It makes no network call and imports no
 * service. It knows no country: routing belongs to the section (G53).
 *
 * Posture (G4, G6, G7, G8, G56, G162, G197, G203, G208, G238, G242):
 * - A body with no usable envelope throws one fixed error and is never cached: a non-object, a
 *   `type` other than `FeatureCollection`, `features` not an array, more than `SWOB_MAX_ROWS`
 *   features (checked before any row is read), a `numberMatched` that is not a non-negative integer
 *   or is above the features returned, a `numberReturned` above the features returned (a cut page),
 *   two features with one `id` (a repeat stands where a missing row should be; two reports of one
 *   station have two ids), any `next` link (even on an empty page, never followed), and a non-empty
 *   list with no readable row. A zero-row page with `numberMatched: 0` is the honest
 *   empty answer.
 * - GeoMet sends a `next` link whenever the rows returned equal `limit`, even on a complete answer.
 *   A real answer of exactly `SWOB_MAX_ROWS` rows is therefore refused too. That is the safe
 *   direction: the largest box measured held 14 rows in 130 minutes.
 * - Every upstream field is read as `unknown`, by name. A value counts only when it is a finite
 *   number, its `-qa` flag is the number 100, its `-uom` is the known unit string and it lies in
 *   range. Zero is a reading. A missing flag or unit is not a reading (G242).
 * - A station's newest row decides. If that row is unreadable (no usable name or point), every row
 *   of the station is left out, so an older row never stands in. A foreign-provider or minute row
 *   suppresses nothing, because it is never a candidate.
 * - The cache holds the parsed rows with each row's instant, never an age or a choice: age,
 *   staleness and selection are computed on every call (G6, G7).
 */

import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import { calculateDistance, kmToMiles } from './distance.js';
import { displayValue } from './displayBanding.js';
import { formatObservationAge } from './timezone.js';
import {
  convertDistanceFromKm,
  convertPrecipFromMm,
  convertTemperatureFromC,
  convertWindFromMps,
  distanceLabel,
  temperatureLabel,
  windSpeedLabel
} from './unitFormat.js';
import { metersToFeet, windDirectionFromDegrees } from './units.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Stations farther than this from the true point are not used, in kilometres (inclusive). */
export const SWOB_RADIUS_KM = 25;
/**
 * The radius sent upstream. The request point is rounded to 2 dp, so it can sit up to about
 * 0.8 km from the true point; a 25 km request would miss a station 24.8 km from the user.
 */
export const SWOB_REQUEST_RADIUS_KM = 26;
/** The window the request asks for, before the clock: 100 minutes. */
export const SWOB_WINDOW_MS = 100 * 60 * 1000;
/** A station whose newest row is older than this is not shown: exactly 90 min is shown, 1 ms more is not. */
export const SWOB_MAX_AGE_MS = 90 * 60 * 1000;
/** A stamp this far ahead of the clock reads as just now; one millisecond more is not a reading. */
export const SWOB_FUTURE_SKEW_MS = 5 * 60 * 1000;
/** Most rows one answer may hold (14 is the most seen). A longer list throws (G8). */
export const SWOB_MAX_ROWS = 200;
/** Largest answer body the service accepts (over 8 times the largest measured, with room for 200 rows). */
export const SWOB_MAX_RESPONSE_BYTES = 256 * 1024;
/** The one wait for the whole section, in milliseconds. */
export const SWOB_SECTION_WAIT_MS = 6_000;
/** Plausible values, inclusive. A value outside its range is not a reading. */
export const SWOB_RANGES = {
  temperature: { min: -70, max: 55 },
  humidity: { min: 1, max: 100 },
  wind: { min: 0, max: 300 },
  direction: { min: 0, max: 360 },
  precipitation: { min: 0, max: 150 }
} as const;
/** The elevation the section prints, in metres, inclusive. Outside it the elevation is left out. */
export const SWOB_ELEVATION_RANGE_M = { min: -100, max: 6000 } as const;
/** The licence the notice links to. Only this module holds it (G218). */
export const SWOB_LICENCE_URL = 'https://eccc-msc.github.io/open-data/licence/readme_en/';

/** Fixed message: the answer was not a usable list of rows. */
export const SWOB_UNUSABLE_MESSAGE = 'ECCC station readings returned an unusable response';

/**
 * Every field the request names in `properties=`, filtered, sorted or read. An unknown filter name
 * answers 200 with zero rows, but an unknown name here is a 400, so a rename becomes a logged
 * failure and not a quiet empty answer.
 */
export const SWOB_REQUEST_PROPERTIES: readonly string[] = [
  'date_tm-value',
  'stn_nam-value',
  'msc_id-value',
  'data_pvdr-value',
  '_is-minutely_obs-value',
  'air_temp',
  'air_temp-uom',
  'air_temp-qa',
  'rel_hum',
  'rel_hum-uom',
  'rel_hum-qa',
  'avg_wnd_spd_10m_pst10mts',
  'avg_wnd_spd_10m_pst10mts-uom',
  'avg_wnd_spd_10m_pst10mts-qa',
  'avg_wnd_dir_10m_pst10mts',
  'avg_wnd_dir_10m_pst10mts-uom',
  'avg_wnd_dir_10m_pst10mts-qa',
  'max_wnd_spd_10m_pst10mts',
  'max_wnd_spd_10m_pst10mts-uom',
  'max_wnd_spd_10m_pst10mts-qa',
  'pcpn_amt_pst1hr',
  'pcpn_amt_pst1hr-uom',
  'pcpn_amt_pst1hr-qa'
];

const PROVIDER = 'MSC';
const QUALITY_PASSED = 100;
const LATITUDE_MAX = 90;
const LONGITUDE_MAX = 180;
const MINUTE_MS = 60_000;
/** Kilometres per degree of latitude used to size the box (the box is a superset, never a claim). */
const KM_PER_DEGREE = 111;
const BOX_DECIMALS = 10_000;

// The upstream's unit strings, matched exactly (G242).
const UNIT_CELSIUS = '°C';
const UNIT_PERCENT = '%';
const UNIT_KMH = 'km/h';
const UNIT_DEGREES = '°';
const UNIT_MM = 'mm';

/** A full ISO 8601 stamp that names its offset. A stamp with no offset is a wall clock, not an instant (G162). */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One hourly row as cached: what the station published, never an age or a verdict (G6, G7). */
export interface SwobRow {
  stationId: string;
  name: string;
  latitude: number;
  longitude: number;
  elevationM?: number;
  /** The report's instant, milliseconds since the epoch. */
  observedAtMs: number;
  /** Each value below is present only when it passed its flag, unit and range tests. */
  temperatureC?: number;
  humidityPct?: number;
  /** The 10-minute mean at 10 m, km/h. */
  windKmh?: number;
  windDirectionDeg?: number;
  /** The 10-minute peak at 10 m, km/h. */
  gustKmh?: number;
  /** The hour's total, millimetres of water (melted snow included). */
  precipitationMm?: number;
}

export interface SwobReading extends SwobRow {
  distanceKm: number;
  /** Whole minutes, floored, never below 0. */
  ageMinutes: number;
}

export interface SwobPoint {
  latitude: number;
  longitude: number;
}

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  // Math.round(-0.001 * 100) is -0. Keep -0 out of every key and URL.
  return rounded === 0 ? 0 : rounded;
}

/** The point at 2 dp, `-0` normalised to `0`. The cache key and the request both derive from it. */
export function swobPoint(latitude: number, longitude: number): SwobPoint {
  return { latitude: round2(latitude), longitude: round2(longitude) };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Round down to 4 decimals, so the box can only grow (G184). */
function floorEdge(value: number): number {
  return Math.floor(value * BOX_DECIMALS) / BOX_DECIMALS;
}

/** Round up to 4 decimals, so the box can only grow (G184). */
function ceilEdge(value: number): number {
  return Math.ceil(value * BOX_DECIMALS) / BOX_DECIMALS;
}

/**
 * The bounding box around a point, `minLon,minLat,maxLon,maxLat`. Half-height is the request
 * radius over 111 km per degree. Half-width divides by the cosine at the edge nearer a pole, so
 * the box covers the full radius at every latitude it spans. Edges round outward to 4 decimals.
 * Near a pole the width is the whole globe.
 */
function boundingBox(point: SwobPoint): string {
  const half = SWOB_REQUEST_RADIUS_KM / KM_PER_DEGREE;
  const minLatitude = clamp(point.latitude - half, -LATITUDE_MAX, LATITUDE_MAX);
  const maxLatitude = clamp(point.latitude + half, -LATITUDE_MAX, LATITUDE_MAX);
  const poleward = Math.max(Math.abs(minLatitude), Math.abs(maxLatitude));
  let minLongitude = -LONGITUDE_MAX;
  let maxLongitude = LONGITUDE_MAX;
  if (poleward < 89.5) {
    const halfWidth = half / Math.cos((poleward * Math.PI) / 180);
    minLongitude = clamp(point.longitude - halfWidth, -LONGITUDE_MAX, LONGITUDE_MAX);
    maxLongitude = clamp(point.longitude + halfWidth, -LONGITUDE_MAX, LONGITUDE_MAX);
  }
  return [floorEdge(minLongitude), floorEdge(minLatitude), ceilEdge(maxLongitude), ceilEdge(maxLatitude)].join(',');
}

/**
 * The query parameters for one point at one clock. The window starts 100 minutes before the clock,
 * to the whole second. The newest rows come first, only ECCC's own (`MSC`) hourly rows are asked
 * for, and `limit` is the row cap (a page limit would return the upstream's first N rows, not the
 * nearest N, so an answer that reaches it is refused, G208).
 */
export function swobRequestParams(point: SwobPoint, nowMs: number): Record<string, string | number> {
  const p = swobPoint(point.latitude, point.longitude);
  const startMs = Math.floor(nowMs / 1000) * 1000 - SWOB_WINDOW_MS;
  const start = new Date(startMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return {
    f: 'json',
    bbox: boundingBox(p),
    datetime: `${start}/..`,
    sortby: '-date_tm-value',
    'data_pvdr-value': PROVIDER,
    '_is-minutely_obs-value': 'false',
    limit: SWOB_MAX_ROWS,
    properties: SWOB_REQUEST_PROPERTIES.join(',')
  };
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function instantMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !ISO_WITH_OFFSET.test(value)) return undefined;
  // Date.parse rolls 2026-02-30 into March; Luxon refuses an impossible calendar date (G272).
  if (!DateTime.fromISO(value, { setZone: true }).isValid) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** A feature's GeoJSON `id` (the report's file name), or `undefined` when it has none to compare. */
function idOf(feature: unknown): string | number | undefined {
  const id = isRecord(feature) ? feature.id : undefined;
  return typeof id === 'string' && id !== '' ? id : finiteNumber(id);
}

function unusable(): Error {
  return new Error(SWOB_UNUSABLE_MESSAGE);
}

/**
 * A usable value: a finite number, flag exactly the number 100, the known unit, in range. A string
 * is never a number, and 0 is a reading (G56).
 */
function readValue(
  props: Record<string, unknown>,
  field: string,
  unit: string,
  range: { readonly min: number; readonly max: number }
): number | undefined {
  const value = finiteNumber(props[field]);
  if (value === undefined) return undefined;
  if (props[`${field}-qa`] !== QUALITY_PASSED) return undefined;
  if (props[`${field}-uom`] !== unit) return undefined;
  return value >= range.min && value <= range.max ? value : undefined;
}

/** The station's point, and its elevation when the third coordinate is a finite, plausible number. */
function readPoint(
  geometry: unknown
): { latitude: number; longitude: number; elevationM?: number } | undefined {
  if (!isRecord(geometry) || geometry.type !== 'Point') return undefined;
  const coordinates = geometry.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return undefined;
  const longitude = finiteNumber(coordinates[0]);
  const latitude = finiteNumber(coordinates[1]);
  if (latitude === undefined || longitude === undefined) return undefined;
  if (Math.abs(latitude) > LATITUDE_MAX || Math.abs(longitude) > LONGITUDE_MAX) return undefined;
  const point: { latitude: number; longitude: number; elevationM?: number } = { latitude, longitude };
  const elevation = finiteNumber(coordinates[2]);
  if (
    elevation !== undefined &&
    elevation >= SWOB_ELEVATION_RANGE_M.min &&
    elevation <= SWOB_ELEVATION_RANGE_M.max
  ) {
    point.elevationM = elevation;
  }
  return point;
}

interface Candidate {
  props: Record<string, unknown>;
  geometry: unknown;
  stationId: string;
  observedAtMs: number;
}

/**
 * A row that could be a station's report: ECCC's own provider, not a minute row, a non-empty id and
 * a stamp that names its offset and is a date that exists. Anything else is dropped and never
 * suppresses a station.
 */
function candidateOf(feature: unknown): Candidate | undefined {
  if (!isRecord(feature)) return undefined;
  const props = feature.properties;
  if (!isRecord(props)) return undefined;
  if (props['data_pvdr-value'] !== PROVIDER) return undefined;
  if (props['_is-minutely_obs-value'] !== false) return undefined;
  const id = props['msc_id-value'];
  if (typeof id !== 'string' || id.trim().length === 0) return undefined;
  const observedAtMs = instantMs(props['date_tm-value']);
  if (observedAtMs === undefined) return undefined;
  return { props, geometry: feature.geometry, stationId: id.trim(), observedAtMs };
}

function rowOf(candidate: Candidate): SwobRow | undefined {
  const { props } = candidate;
  const name = singleLineText(props['stn_nam-value']);
  if (name === undefined) return undefined;
  const point = readPoint(candidate.geometry);
  if (point === undefined) return undefined;
  const row: SwobRow = {
    stationId: candidate.stationId,
    name,
    latitude: point.latitude,
    longitude: point.longitude,
    observedAtMs: candidate.observedAtMs
  };
  if (point.elevationM !== undefined) row.elevationM = point.elevationM;
  const temperature = readValue(props, 'air_temp', UNIT_CELSIUS, SWOB_RANGES.temperature);
  if (temperature !== undefined) row.temperatureC = temperature;
  const humidity = readValue(props, 'rel_hum', UNIT_PERCENT, SWOB_RANGES.humidity);
  if (humidity !== undefined) row.humidityPct = humidity;
  const wind = readValue(props, 'avg_wnd_spd_10m_pst10mts', UNIT_KMH, SWOB_RANGES.wind);
  if (wind !== undefined) row.windKmh = wind;
  const direction = readValue(props, 'avg_wnd_dir_10m_pst10mts', UNIT_DEGREES, SWOB_RANGES.direction);
  if (direction !== undefined) row.windDirectionDeg = direction;
  const gust = readValue(props, 'max_wnd_spd_10m_pst10mts', UNIT_KMH, SWOB_RANGES.wind);
  if (gust !== undefined) row.gustKmh = gust;
  const precipitation = readValue(props, 'pcpn_amt_pst1hr', UNIT_MM, SWOB_RANGES.precipitation);
  if (precipitation !== undefined) row.precipitationMm = precipitation;
  return row;
}

/**
 * Parse the answer by field name. Throws a fixed error on every refusal named in the module
 * comment, so a renamed field or a partial page is a failure and never a quiet "no station". `[]`
 * is the honest empty answer. A station whose newest row has no usable name or point loses all its
 * rows; any other unreadable row is dropped alone.
 */
export function parseSwobRows(body: unknown): SwobRow[] {
  if (!isRecord(body) || body.type !== 'FeatureCollection') throw unusable();
  const features = body.features;
  if (!Array.isArray(features)) throw unusable();
  // Before any row is read (G8).
  if (features.length > SWOB_MAX_ROWS) throw unusable();
  const matched = body.numberMatched;
  if (typeof matched !== 'number' || !Number.isInteger(matched) || matched < 0 || matched > features.length) {
    throw unusable();
  }
  // The page's own row count above its rows: a cut page. A missing or malformed count is no signal (G238).
  const returned = body.numberReturned;
  if (typeof returned === 'number' && Number.isInteger(returned) && returned > features.length) throw unusable();
  // A repeated feature keeps every count right while a row is missing. One with no `id` is not compared.
  const ids = features.map(idOf).filter((id) => id !== undefined);
  if (new Set(ids).size < ids.length) throw unusable();
  // A `next` link says more follows. Never followed, and refused on an empty page too (G238).
  if (Array.isArray(body.links) && body.links.some((link) => isRecord(link) && link.rel === 'next')) {
    throw unusable();
  }

  const candidates: Candidate[] = [];
  for (const feature of features) {
    const candidate = candidateOf(feature);
    if (candidate !== undefined) candidates.push(candidate);
  }

  // The newest candidate row of each station, the first on a tie, taken before any name or point
  // check so that an unreadable newest row cannot let an older row stand in.
  const newest = new Map<string, Candidate>();
  for (const candidate of candidates) {
    const held = newest.get(candidate.stationId);
    if (held === undefined || candidate.observedAtMs > held.observedAtMs) {
      newest.set(candidate.stationId, candidate);
    }
  }

  const rows: SwobRow[] = [];
  const left = new Set<string>();
  for (const candidate of candidates) {
    const row = rowOf(candidate);
    if (row !== undefined) {
      rows.push(row);
    } else if (newest.get(candidate.stationId) === candidate) {
      left.add(candidate.stationId);
    }
  }
  const kept = rows.filter((row) => !left.has(row.stationId));
  if (features.length > 0 && kept.length === 0) throw unusable();
  return kept;
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * The reading to show, or `null`. Rows are grouped by station id and each station's newest stamp
 * decides (the first on a tie, a future stamp included). A station is passed over when that row is
 * more than `SWOB_FUTURE_SKEW_MS` ahead of the clock, more than `SWOB_MAX_AGE_MS` behind it or has
 * no temperature; an older row of the same station never stands in. Then the nearest station
 * within `SWOB_RADIUS_KM` of the true point. Ties break by name, then id, so the input order
 * changes nothing.
 */
export function selectSwobReading(
  rows: readonly SwobRow[],
  latitude: number,
  longitude: number,
  nowMs: number
): SwobReading | null {
  if (!Number.isFinite(nowMs) || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;

  const newest = new Map<string, SwobRow>();
  for (const row of rows) {
    const held = newest.get(row.stationId);
    if (held === undefined || row.observedAtMs > held.observedAtMs) newest.set(row.stationId, row);
  }

  let best: { row: SwobRow; distanceKm: number } | undefined;
  for (const row of newest.values()) {
    const elapsedMs = nowMs - row.observedAtMs;
    if (-elapsedMs > SWOB_FUTURE_SKEW_MS || elapsedMs > SWOB_MAX_AGE_MS) continue;
    if (row.temperatureC === undefined) continue;
    const distanceKm = calculateDistance(latitude, longitude, row.latitude, row.longitude);
    if (!Number.isFinite(distanceKm) || distanceKm > SWOB_RADIUS_KM) continue;
    if (
      best === undefined ||
      distanceKm < best.distanceKm ||
      (distanceKm === best.distanceKm &&
        (compareText(row.name, best.row.name) < 0 ||
          (row.name === best.row.name && compareText(row.stationId, best.row.stationId) < 0)))
    ) {
      best = { row, distanceKm };
    }
  }
  if (best === undefined) return null;
  return {
    ...best.row,
    distanceKm: best.distanceKm,
    ageMinutes: Math.max(0, Math.floor((nowMs - best.row.observedAtMs) / MINUTE_MS))
  };
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

const HEADING = '## Measured nearby (Environment Canada)';
const NOTE =
  "*One station's automatic reading, separate from the main report above. It can differ from conditions at your point, most of all where the elevation differs.*";
const LICENCE =
  '*Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server End-use ' +
  `Licence of Environment and Climate Change Canada. Licence: ${SWOB_LICENCE_URL}*`;

function fixed(value: number, decimals: number): string {
  const text = displayValue(value, decimals).toFixed(decimals);
  // toFixed prints a rounded-away negative as "-0.0"; keep the sign out of the line.
  return /^-0(?:\.0+)?$/.test(text) ? text.slice(1) : text;
}

function withThousands(value: number): string {
  return fixed(value, 0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Temperature in the preferred unit first and the other in brackets, both from the published °C. */
function temperatureText(celsius: number, prefs: UnitPreferences): string {
  const own = `${fixed(convertTemperatureFromC(celsius, prefs), 1)}${temperatureLabel(prefs)}`;
  const otherPrefs: UnitPreferences = { ...prefs, temperature: prefs.temperature === 'F' ? 'C' : 'F' };
  const other = `${fixed(convertTemperatureFromC(celsius, otherPrefs), 1)}${temperatureLabel(otherPrefs)}`;
  return `${own} (${other})`;
}

/** Precipitation in the preferred unit; inches carry the published millimetres beside them. */
function precipitationText(mm: number, prefs: UnitPreferences): string {
  if (prefs.precipitation === 'mm') return `${fixed(mm, 1)} mm`;
  return `${fixed(convertPrecipFromMm(mm, prefs), 2)} in (${fixed(mm, 1)} mm)`;
}

function distanceText(km: number, prefs: UnitPreferences): string {
  const own = `${fixed(convertDistanceFromKm(km, prefs), 1)} ${distanceLabel(prefs)}`;
  const other = prefs.distance === 'km' ? `${fixed(kmToMiles(km), 1)} mi` : `${fixed(km, 1)} km`;
  return `${own} (${other}) away`;
}

function elevationText(metres: number, prefs: UnitPreferences): string {
  const feet = `${withThousands(metersToFeet(metres))} ft`;
  const metric = `${withThousands(metres)} m`;
  return prefs.distance === 'km' ? `${metric} (${feet})` : `${feet} (${metric})`;
}

/** The wind number as displayed, in the preferred unit: one decimal in m/s, none elsewhere. */
function windDisplay(kmh: number, prefs: UnitPreferences): { value: number; text: string } {
  const decimals = prefs.windSpeed === 'ms' ? 1 : 0;
  const raw = prefs.windSpeed === 'kmh' ? kmh : convertWindFromMps(kmh / 3.6, prefs);
  return { value: displayValue(raw, decimals), text: `${fixed(raw, decimals)} ${windSpeedLabel(prefs)}` };
}

/** The wind line's text, or `undefined` when the 10-minute mean is not usable. */
function windLine(reading: SwobReading, prefs: UnitPreferences): string | undefined {
  if (reading.windKmh === undefined) return undefined;
  const mean = windDisplay(reading.windKmh, prefs);
  let text: string;
  if (mean.value === 0) {
    text = 'calm (10-minute average)';
  } else if (reading.windDirectionDeg === undefined) {
    text = `${mean.text} (10-minute average)`;
  } else {
    text = `${mean.text} from the ${windDirectionFromDegrees(reading.windDirectionDeg)} (10-minute average)`;
  }
  if (reading.gustKmh !== undefined) {
    const gust = windDisplay(reading.gustKmh, prefs);
    if (gust.value > mean.value) text += `, gusting to ${gust.text}`;
  }
  return text;
}

function observedText(reading: SwobReading, prefs: UnitPreferences, timezone: string): string {
  let zoned = DateTime.fromMillis(reading.observedAtMs, { zone: timezone, locale: 'en-US' });
  if (!zoned.isValid) zoned = DateTime.fromMillis(reading.observedAtMs, { zone: 'UTC', locale: 'en-US' });
  // Luxon's own tokens: `HH` is 00-23 and `a` carries no separator, unlike an ICU `hour12: false` (G75).
  const clock = zoned.toFormat(prefs.timeFormat === '24h' ? 'LLL d, yyyy, HH:mm' : 'LLL d, yyyy, h:mm a');
  return `${clock} ${zoned.offsetNameShort} (${formatObservationAge(reading.ageMinutes)})`;
}

/**
 * The section text, with no blank line at either end. Every line is a list item, so Markdown does
 * not join them (G233). The station name goes through `singleLineText` after a server-owned
 * prefix (G203). A value the station did not publish, or that failed its tests, gets no line.
 * Precipitation of 0 prints as a number and is never worded as "no rain" (it counts melted snow).
 * `timezone` is the point's IANA zone; an unknown one falls back to UTC.
 */
export function formatSwobSection(reading: SwobReading, prefs: UnitPreferences, timezone: string): string {
  const name = singleLineText(reading.name) ?? 'unnamed station';
  const elevation =
    reading.elevationM === undefined ? '' : `, elevation ${elevationText(reading.elevationM, prefs)}`;
  const lines = [
    `- **Station:** ${name}, ${distanceText(reading.distanceKm, prefs)}${elevation}`,
    `- **Observed:** ${observedText(reading, prefs, timezone)}`
  ];
  if (reading.temperatureC !== undefined) {
    lines.push(`- **Temperature:** ${temperatureText(reading.temperatureC, prefs)}`);
  }
  if (reading.humidityPct !== undefined) lines.push(`- **Humidity:** ${fixed(reading.humidityPct, 0)}%`);
  const wind = windLine(reading, prefs);
  if (wind !== undefined) lines.push(`- **Wind:** ${wind}`);
  if (reading.precipitationMm !== undefined) {
    lines.push(`- **Precipitation, last hour:** ${precipitationText(reading.precipitationMm, prefs)}`);
  }
  return [HEADING, lines.join('\n'), NOTE, LICENCE].join('\n\n');
}
