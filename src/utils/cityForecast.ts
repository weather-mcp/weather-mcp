/**
 * Environment Canada's own worded forecast for a city (MSC GeoMet `citypageweather-realtime`): pure,
 * zero-I/O middle layer.
 *
 * Three-layer split: `EcccCityForecastService` fetches the places in a box around one 2 dp point,
 * this module builds the request, parses the places, selects one against a clock it is handed and
 * renders the section, and the handler decides when the section runs. This module owns the
 * constants below; the service imports them from here, never the reverse. It makes no network call,
 * imports no service and knows no country: routing belongs to the section (G53).
 *
 * Posture (G4, G6, G7, G8, G111, G162, G180, G197, G203, G208, G238, G262, G272):
 * - A body with no usable envelope throws one fixed error and is never cached: a non-object (`''`
 *   included), a `type` other than `FeatureCollection`, `features` not an array, more than
 *   `CITY_FORECAST_MAX_PLACES` features (checked before any is read), a `numberMatched` that is not
 *   a non-negative integer or is above the features returned, a `numberReturned` above the features
 *   returned, two features with one `id` (a repeat stands where a missing place should be), any
 *   `next` link (even on an empty page, never followed), and a non-empty list with no readable place. `numberMatched: 0` with no
 *   feature is the honest empty answer.
 * - GeoMet sends a `next` link whenever the rows equal `limit`, even on a complete answer. A real
 *   answer of exactly `CITY_FORECAST_MAX_PLACES` places is therefore refused too. That is the safe
 *   direction: the most seen in one box is 8.
 * - A place is readable with a name, a region, a `Point`, an issue time that names its offset and
 *   is a real calendar instant, and one readable period. A place over the period or text limit is
 *   dropped whole, never trimmed. Only English is read. `warnings` is never read (D10), so nothing
 *   can render it or infer from it that there is none. Every unusable value is decided here, so
 *   selection and render agree before any country lookup.
 * - The cache holds the parsed places with each issue instant, never an age, a choice or a day
 *   count: those are applied on every call (G6, G7).
 */

import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import { alertsToolPointer } from './alertsToolPointer.js';
import { calculateDistance } from './distance.js';
import { formatInTimezoneWithZone } from './timezone.js';
import { convertDistanceFromKm, distanceLabel, withLabel } from './unitFormat.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Places farther than this from the true point are not used, in kilometres (inclusive). */
export const CITY_FORECAST_RADIUS_KM = 10;
/**
 * The radius sent upstream. The request point is rounded to 2 dp, so it can sit up to about
 * 0.8 km from the true point; a 10 km request would miss a place 9.8 km from the user.
 */
export const CITY_FORECAST_REQUEST_RADIUS_KM = 11;
/** A place issued longer ago than this is not shown: exactly 18 h is shown, 1 ms more is not. */
export const CITY_FORECAST_MAX_AGE_MS = 18 * 60 * 60 * 1000;
/**
 * An issue time up to this far ahead of the clock is usable; one millisecond more is not. ECCC
 * publishes an issue before the time it stamps on it (up to 22 minutes seen, 2026-12-21) and the
 * collection keeps only the newest one, so a limit for clock error alone hides a whole region.
 */
export const CITY_FORECAST_FUTURE_SKEW_MS = 60 * 60 * 1000;
/** Most places one answer may hold (8 is the most seen). A longer list throws (G8). */
export const CITY_FORECAST_MAX_PLACES = 20;
/** Most periods one place may hold (13 is the most seen). A place with more is dropped whole. */
export const CITY_FORECAST_MAX_PERIODS = 20;
/** Longest period text, in characters (330 is the most seen). A place with a longer one is dropped whole. */
export const CITY_FORECAST_MAX_TEXT = 1000;
/** Largest answer body the service accepts (over 8 times the largest measured, 277,346 bytes for 8 places). */
export const CITY_FORECAST_MAX_RESPONSE_BYTES = 2_621_440;
/** The one wait for the whole section, in milliseconds. */
export const CITY_FORECAST_SECTION_WAIT_MS = 6_000;
/** The licence page's address today (the station section's own link answers 404). */
export const CITY_FORECAST_LICENCE_URL = 'https://eccc-msc.github.io/open-data/en/licence/';
/** The one message of every refusal. */
export const CITY_FORECAST_UNUSABLE_MESSAGE = 'ECCC city forecast returned an unusable response';

const LATITUDE_MAX = 90;
const LONGITUDE_MAX = 180;
/** Kilometres per degree of latitude used to size the box (the box is a superset, never a claim). */
const KM_PER_DEGREE = 111;
const BOX_DECIMALS = 100;
const NIGHT_SUFFIX = ' night';

/** A full ISO 8601 stamp that names its offset. A stamp with no offset is a wall clock, not an instant (G162). */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One forecast period: D4's day number, the absolute English name, ECCC's text (one line). */
export interface CityForecastPeriod {
  day: number;
  name: string;
  text: string;
}

/** One place as cached: no age, no choice, no day limit (G6, G7). */
export interface CityForecastPlace {
  name: string;
  region: string;
  latitude: number;
  longitude: number;
  /** The issue time as ECCC wrote it. */
  issuedAt: string;
  issuedAtMs: number;
  periods: CityForecastPeriod[];
}

/** The place chosen, with only the periods inside `days`, and its distance from the true point. */
export interface CityForecastSelection extends CityForecastPlace {
  distanceKm: number;
}

export interface CityForecastPoint {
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
export function cityForecastPoint(latitude: number, longitude: number): CityForecastPoint {
  return { latitude: round2(latitude), longitude: round2(longitude) };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Round down to 2 decimals, so the box can only grow (G184). */
function floorEdge(value: number): number {
  const edge = Math.floor(value * BOX_DECIMALS) / BOX_DECIMALS;
  return edge === 0 ? 0 : edge;
}

/** Round up to 2 decimals, so the box can only grow (G184). */
function ceilEdge(value: number): number {
  const edge = Math.ceil(value * BOX_DECIMALS) / BOX_DECIMALS;
  return edge === 0 ? 0 : edge;
}

/**
 * The bounding box around the rounded point, `minLon,minLat,maxLon,maxLat`. Half-height is the
 * request radius over 111 km per degree. Half-width divides by the cosine at the edge nearer a
 * pole, so the box covers the full radius at every latitude it spans (G283). Edges round outward
 * to 2 decimals (G184). Near a pole the width is the whole globe.
 */
function boundingBox(point: CityForecastPoint): string {
  const half = CITY_FORECAST_REQUEST_RADIUS_KM / KM_PER_DEGREE;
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
 * The query parameters for one point: exactly `f`, `bbox` and `limit`. No other parameter: an
 * unknown one answers 200 with an empty list (G285). The box is built around the rounded point
 * (G284). `limit` is the place cap: a page limit would return the first N places, not the nearest
 * N, so an answer that reaches it is refused (G208).
 */
export function cityForecastRequestParams(point: CityForecastPoint): Record<string, string | number> {
  const p = cityForecastPoint(point.latitude, point.longitude);
  return { f: 'json', bbox: boundingBox(p), limit: CITY_FORECAST_MAX_PLACES };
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

function unusable(): Error {
  return new Error(CITY_FORECAST_UNUSABLE_MESSAGE);
}

/** The English text of a `{ en, fr }` field, one line, or `undefined`. */
function englishLine(value: unknown): string | undefined {
  return isRecord(value) ? singleLineText(value.en) : undefined;
}

function readPoint(geometry: unknown): { latitude: number; longitude: number } | undefined {
  if (!isRecord(geometry) || geometry.type !== 'Point') return undefined;
  const coordinates = geometry.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return undefined;
  const longitude = finiteNumber(coordinates[0]);
  const latitude = finiteNumber(coordinates[1]);
  if (latitude === undefined || longitude === undefined) return undefined;
  if (Math.abs(latitude) > LATITUDE_MAX || Math.abs(longitude) > LONGITUDE_MAX) return undefined;
  return { latitude: latitude === 0 ? 0 : latitude, longitude: longitude === 0 ? 0 : longitude };
}

/**
 * The readable periods of one place, or `undefined` when the place is dropped whole (too many
 * periods, or a text over the limit). The day number is worked out over the file's order before
 * any period is dropped: the first named period opens day 1, and each later one whose name does not
 * end in ` night` opens the next. A period with no readable name opens no day.
 */
function periodsOf(forecasts: unknown): CityForecastPeriod[] | undefined {
  if (!Array.isArray(forecasts) || forecasts.length > CITY_FORECAST_MAX_PERIODS) return undefined;
  const periods: CityForecastPeriod[] = [];
  let day = 0;
  for (const entry of forecasts) {
    if (!isRecord(entry)) continue;
    const period = entry.period;
    const name = isRecord(period) ? englishLine(period.value) : undefined;
    const summary = entry.textSummary;
    const rawText = isRecord(summary) ? summary.en : undefined;
    if (typeof rawText === 'string' && rawText.length > CITY_FORECAST_MAX_TEXT) return undefined;
    if (name === undefined) continue;
    if (day === 0 || !name.endsWith(NIGHT_SUFFIX)) day += 1;
    const text = singleLineText(rawText);
    if (text !== undefined) periods.push({ day, name, text });
  }
  return periods;
}

/** A feature's GeoJSON `id`, or `undefined` when it has none to compare. */
function idOf(feature: unknown): string | number | undefined {
  const id = isRecord(feature) ? feature.id : undefined;
  return typeof id === 'string' && id !== '' ? id : finiteNumber(id);
}

function placeOf(feature: unknown): CityForecastPlace | undefined {
  if (!isRecord(feature)) return undefined;
  const props = feature.properties;
  if (!isRecord(props)) return undefined;
  const name = englishLine(props.name);
  const region = englishLine(props.region);
  if (name === undefined || region === undefined) return undefined;
  const point = readPoint(feature.geometry);
  if (point === undefined) return undefined;
  const group = props.forecastGroup;
  if (!isRecord(group) || !isRecord(group.timestamp)) return undefined;
  const issuedAt = group.timestamp.en;
  const issuedAtMs = instantMs(issuedAt);
  if (typeof issuedAt !== 'string' || issuedAtMs === undefined) return undefined;
  const periods = periodsOf(group.forecasts);
  if (periods === undefined || periods.length === 0) return undefined;
  return { name, region, latitude: point.latitude, longitude: point.longitude, issuedAt, issuedAtMs, periods };
}

/**
 * Parse the answer by field name. Throws a fixed error on every refusal named in the module
 * comment, so a renamed field or a partial page is a failure and never a quiet "no place". `[]` is
 * the honest empty answer. An unreadable place among readable ones is dropped alone.
 */
export function parseCityForecasts(body: unknown): CityForecastPlace[] {
  if (!isRecord(body) || body.type !== 'FeatureCollection') throw unusable();
  const features = body.features;
  if (!Array.isArray(features)) throw unusable();
  // Before any place is read (G8).
  if (features.length > CITY_FORECAST_MAX_PLACES) throw unusable();
  const matched = body.numberMatched;
  if (typeof matched !== 'number' || !Number.isInteger(matched) || matched < 0 || matched > features.length) {
    throw unusable();
  }
  // The page's own row count above its rows: a cut page. A missing or malformed count is no signal (G238).
  const returned = body.numberReturned;
  if (typeof returned === 'number' && Number.isInteger(returned) && returned > features.length) throw unusable();
  // A repeated feature keeps every count right while a place is missing. One with no `id` is not compared.
  const ids = features.map(idOf).filter((id) => id !== undefined);
  if (new Set(ids).size < ids.length) throw unusable();
  // A `next` link says more follows. Never followed, and refused on an empty page too (G238).
  if (Array.isArray(body.links) && body.links.some((link) => isRecord(link) && link.rel === 'next')) {
    throw unusable();
  }
  const places: CityForecastPlace[] = [];
  for (const feature of features) {
    const place = placeOf(feature);
    if (place !== undefined) places.push(place);
  }
  if (features.length > 0 && places.length === 0) throw unusable();
  return places;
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
 * The place to show, or `null`. A place is passed over when its issue is more than
 * `CITY_FORECAST_MAX_AGE_MS` behind the clock, more than `CITY_FORECAST_FUTURE_SKEW_MS` ahead of
 * it, or has no period inside `days`. Then the nearest within `CITY_FORECAST_RADIUS_KM` of the
 * true point. Ties break by name, so the input order changes nothing. The result carries only the
 * periods inside `days`.
 */
export function selectCityForecast(
  places: readonly CityForecastPlace[],
  latitude: number,
  longitude: number,
  nowMs: number,
  days: number
): CityForecastSelection | null {
  if (!Number.isFinite(nowMs) || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (!Number.isFinite(days)) return null;

  let best: { place: CityForecastPlace; periods: CityForecastPeriod[]; distanceKm: number } | undefined;
  for (const place of places) {
    const elapsedMs = nowMs - place.issuedAtMs;
    if (-elapsedMs > CITY_FORECAST_FUTURE_SKEW_MS || elapsedMs > CITY_FORECAST_MAX_AGE_MS) continue;
    const periods = place.periods.filter((period) => period.day <= days);
    if (periods.length === 0) continue;
    const distanceKm = calculateDistance(latitude, longitude, place.latitude, place.longitude);
    if (!Number.isFinite(distanceKm) || distanceKm > CITY_FORECAST_RADIUS_KM) continue;
    if (
      best === undefined ||
      distanceKm < best.distanceKm ||
      (distanceKm === best.distanceKm && compareText(place.name, best.place.name) < 0)
    ) {
      best = { place, periods, distanceKm };
    }
  }
  if (best === undefined) return null;
  return { ...best.place, periods: best.periods, distanceKm: best.distanceKm };
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

/** The place to look for warnings follows it (`alertsToolPointer`). */
const NOTE = "One region's forecast, separate from the model forecast above; the two can differ. It is not a warning service: ";
const LICENCE =
  '*Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server End-use ' +
  `Licence of Environment and Climate Change Canada. Licence: ${CITY_FORECAST_LICENCE_URL}*`;

/** ICU prints a narrow no-break space before AM/PM; the line carries a plain one (G75). */
function issuedText(issuedAt: string, prefs: UnitPreferences, timezone: string): string {
  const zone = DateTime.fromMillis(0, { zone: timezone }).isValid ? timezone : 'UTC';
  return formatInTimezoneWithZone(issuedAt, zone, 'medium', prefs.timeFormat).replace(/[\u202F\u00A0]/g, ' ');
}

/**
 * The section text, with no blank line at either end. Every period is a list item, so Markdown
 * does not join them (G233), and the two closing notes are separate paragraphs. Every upstream
 * string goes through `singleLineText` after a server-owned prefix (G203). The text is ECCC's own,
 * metric whatever the unit setting, and the line above it says so. `timezone` is the point's IANA
 * zone; an unknown one falls back to UTC.
 */
export function formatCityForecastSection(
  selected: CityForecastSelection,
  prefs: UnitPreferences,
  timezone: string
): string {
  const name = singleLineText(selected.name) ?? 'unnamed place';
  const region = singleLineText(selected.region) ?? 'unnamed region';
  const distance = withLabel(convertDistanceFromKm(selected.distanceKm, prefs), distanceLabel(prefs), 1);
  const heading = `## Environment Canada forecast: ${name} (${distance} away)`;
  const intro =
    `*For the region ${region}, issued ${issuedText(selected.issuedAt, prefs, timezone)}. ` +
    "The text is Environment Canada's own, in metric units.*";
  const lines = selected.periods.map((period) => {
    const periodName = singleLineText(period.name) ?? 'Period';
    const text = singleLineText(period.text) ?? '';
    return `- **${periodName}:** ${text}`;
  });
  const note = `*${NOTE}${alertsToolPointer('cityForecast')}*`;
  return [heading, intro, lines.join('\n'), note, LICENCE].join('\n\n');
}

