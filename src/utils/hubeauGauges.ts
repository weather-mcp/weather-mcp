/**
 * Hub'Eau river gauges (France, national hydrometry API): pure, zero-I/O middle layer.
 *
 * Three-layer split: `HubeauService` fetches the stations near one 2 dp point and the last hours of
 * their readings, this module parses both, classifies each reading against a clock it is handed,
 * selects the gauges to show and renders the section, and the handler decides when the section runs.
 * This module owns the constants below; the service imports them from here, never the reverse. It makes
 * no network call and imports no service.
 *
 * Posture (G4, G6, G7, G8, G197, G208, G341):
 * - A body with no `data` array throws a fixed error, and so does a non-empty one with no readable row.
 *   An empty `data` is the honest empty answer.
 * - A station list must be whole: `count` must equal the rows of the body, because a cut list cannot
 *   prove which station is nearest. A page of readings may be cut (HTTP 206): the newest rows come first,
 *   so a cut loses the oldest ones, and a station lost by it is only not shown.
 * - The newest row of a station and quantity decides, and is found by its own time, never by its place in
 *   the body. When that row cannot be shown, no older row takes its place.
 * - The cache holds each reading's instant and raw codes, never an age or a verdict: age, staleness and
 *   selection are computed on every call.
 * - Absence of a gauge asserts nothing, and no text here says a reading is a flood warning or an all-clear.
 */

import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import { calculateDistance, kmToMiles } from './distance.js';
import { formatStageLevel } from './eaGauges.js';
import { OVERSEAS_PLACES } from './meteoAlarmArea.js';
import { formatMeasuredDischarge } from './riverDischarge.js';
import { formatObservationAge } from './timezone.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

interface DomainBox {
  minLatitude: number;
  maxLatitude: number;
  minLongitude: number;
  maxLongitude: number;
}

/**
 * The European boxes a French point must sit in before anything is looked up (inclusive). Request filters
 * only, never a rendered claim: they hold parts of all of France's neighbours, and the country test decides
 * (G53). Two boxes, not one, so that Frankfurt, Zurich and Milan cost no country lookup.
 */
export const HUBEAU_EUROPE_BOXES: readonly DomainBox[] = [
  { minLatitude: 41.2, maxLatitude: 51.2, minLongitude: -5.3, maxLongitude: 8.3 },
  { minLatitude: 41.2, maxLatitude: 43.2, minLongitude: 8.4, maxLongitude: 9.7 }
];

/**
 * The overseas departments with stations, by their name in `OVERSEAS_PLACES`, which holds the boxes.
 * Saint-Martin, Saint-Pierre and the Pacific territories have no station, so they stay out.
 */
const OVERSEAS_DEPARTMENTS: ReadonlySet<string> = new Set([
  'Guadeloupe',
  'Martinique',
  'French Guiana',
  'Réunion',
  'Mayotte'
]);

const HUBEAU_BOXES: readonly DomainBox[] = [
  ...HUBEAU_EUROPE_BOXES,
  ...OVERSEAS_PLACES.filter((place) => place.parent === 'fr' && OVERSEAS_DEPARTMENTS.has(place.name)).map(
    (place) => ({
      minLatitude: place.minLat,
      maxLatitude: place.maxLat,
      minLongitude: place.minLon,
      maxLongitude: place.maxLon
    })
  )
];

/** France and its five overseas departments. The reverse lookup answers `fr` for all; other geocoders do not. */
const HUBEAU_COUNTRIES: ReadonlySet<string> = new Set(['fr', 'gp', 'mq', 'gf', 're', 'yt']);

/** Stations farther than this from the true point are left out, in kilometres. */
export const HUBEAU_RADIUS_KM = 25;
/**
 * The radius sent upstream. The request point is rounded to 2 dp, so it can sit up to 0.8 km from the
 * true point; a 25 km request would miss a station 24.8 km from the user.
 */
export const HUBEAU_REQUEST_RADIUS_KM = 26;
/** Stations whose readings are asked for: the nearest ones. */
export const HUBEAU_STATIONS_ASKED = 40;
/** Page size of the station request, and most stations one answer may hold (57 is the most seen). */
export const HUBEAU_MAX_STATIONS = 500;
/**
 * Page size of the reading request. More rows than asked for throws. A full page is normal, not rare: up to
 * 2,696 rows were seen for one point, and the cut (HTTP 206) loses the oldest ones.
 */
export const HUBEAU_MAX_READINGS = 2_000;
/** Largest station body the service accepts (27 times the largest measured). */
export const HUBEAU_STATIONS_MAX_RESPONSE_BYTES = 1024 * 1024;
/** Largest reading body the service accepts (about 13 times a full page). */
export const HUBEAU_READINGS_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** The span of readings asked for, and the oldest one shown: exactly 6 h is shown, 1 ms more is not. */
export const HUBEAU_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** A shown reading older than this is marked stale: exactly 3 h is not, 1 ms more is. */
export const HUBEAU_STALE_MS = 3 * 60 * 60 * 1000;
/** A time this far ahead of the clock reads as just now; one millisecond more is not a reading. */
export const HUBEAU_FUTURE_SKEW_MS = 5 * 60 * 1000;
/** Plausible level on the station's own scale, metres, inclusive. Some scales start at sea level. */
export const HUBEAU_LEVEL_RANGE_M = { min: -10, max: 3_000 } as const;
/** Plausible discharge, m³/s, inclusive. */
export const HUBEAU_DISCHARGE_RANGE_CMS = { min: 0, max: 50_000 } as const;
/** Rivers shown at the default detail levels. */
export const HUBEAU_RIVERS_SHOWN = 3;
/** Rivers shown at `detail: "full"`. */
export const HUBEAU_RIVERS_SHOWN_FULL = 6;
/** The one wait for the whole section, both requests included, in milliseconds. The requests may run longer. */
export const HUBEAU_SECTION_WAIT_MS = 6_000;

/** Fixed message: the answer was not a usable station list or reading list. */
export const HUBEAU_UNUSABLE_MESSAGE = "Hub'Eau returned an unusable response";

/** `code_qualification_obs`: neutral, not qualified, good. Every other code withholds the reading. */
const SHOWN_QUALITY: ReadonlySet<number> = new Set([0, 16, 20]);
/** `code_methode_obs`: measured, calculated. Every other code withholds the reading. */
const SHOWN_METHOD: ReadonlySet<number> = new Set([0, 8]);

/** A station code. The API also accepts patterns (`K*`), so nothing else ever goes into a request. */
const STATION_CODE = /^[0-9A-Z]{10}$/;
/** A full ISO 8601 stamp that names its offset. A stamp with no offset is a wall clock, not an instant (G162). */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const LATITUDE_MAX = 90;
const LONGITUDE_MAX = 180;
const MINUTE_MS = 60_000;
/** Upstream publishes millimetres and litres per second. */
const UPSTREAM_PER_UNIT = 1_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** `H` is the level, `Q` the discharge. */
export type HubeauQuantity = 'H' | 'Q';

export interface HubeauStation {
  code: string;
  /** One clean line. It already names the river. */
  name: string;
  river: string | null;
  latitude: number;
  longitude: number;
}

/** The newest row of one station and quantity as cached: raw facts, never an age or a verdict (G6, G7). */
export interface HubeauReadingRow {
  /** Milliseconds since the epoch; absent only when every time of this station and quantity was unreadable. */
  observedAtMs?: number;
  /** Metres for `H`, m³/s for `Q`; absent when the row had no finite number. */
  value?: number;
  quality?: number;
  method?: number;
  /** A row of this station and quantity had an unreadable time, so the newest one is not known. */
  timeUnreadable?: true;
  /** Two rows at the newest time do not agree. */
  conflicting?: true;
}

/** By station code. */
export type HubeauReadings = ReadonlyMap<string, { H?: HubeauReadingRow; Q?: HubeauReadingRow }>;

export type HubeauReading =
  | {
      state: 'shown';
      /** Metres or m³/s. */
      value: number;
      /** Whole minutes, floored, never below 0. */
      ageMinutes: number;
      stale: boolean;
    }
  | { state: 'withheld' }
  | { state: 'none' };

export interface HubeauGauge {
  code: string;
  name: string;
  distanceKm: number;
  /** Each is undefined when the station sent no row of it in the last 6 hours. */
  level?: HubeauReading;
  discharge?: HubeauReading;
}

export interface HubeauPoint {
  latitude: number;
  longitude: number;
}

// ---------------------------------------------------------------------------
// Domain and requests
// ---------------------------------------------------------------------------

/** True when the point is inside a French box. A request filter only, never a rendered claim (G53, G99). */
export function isInHubeauDomain(latitude: number, longitude: number): boolean {
  return HUBEAU_BOXES.some(
    (box) =>
      latitude >= box.minLatitude &&
      latitude <= box.maxLatitude &&
      longitude >= box.minLongitude &&
      longitude <= box.maxLongitude
  );
}

/** True for a code of France or one of its overseas departments, in any casing. A positive test (G257). */
export function isHubeauCountry(code: unknown): boolean {
  return typeof code === 'string' && HUBEAU_COUNTRIES.has(code.toLowerCase());
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  // Math.round(-0.001 * 100) is -0. Keep -0 out of every key and URL.
  return rounded === 0 ? 0 : rounded;
}

/** The point at 2 dp, `-0` normalised to `0`. The cache keys and both requests derive from it (G284). */
export function hubeauPoint(latitude: number, longitude: number): HubeauPoint {
  return { latitude: round2(latitude), longitude: round2(longitude) };
}

/** The query for the stations in service near one point. A wrong field name gives an empty 200 (G285). */
export function hubeauStationParams(point: HubeauPoint): Record<string, string | number | boolean> {
  const p = hubeauPoint(point.latitude, point.longitude);
  return {
    latitude: p.latitude,
    longitude: p.longitude,
    distance: HUBEAU_REQUEST_RADIUS_KM,
    en_service: true,
    format: 'json',
    fields: 'code_station,libelle_station,libelle_cours_eau,longitude_station,latitude_station',
    page: 1,
    size: HUBEAU_MAX_STATIONS
  };
}

/**
 * The query for the last 6 hours of level and discharge of named stations, newest first, so that a page
 * that is cut loses the oldest rows. `codes` must not be empty: with no code the API answers for the
 * whole country.
 */
export function hubeauReadingParams(codes: readonly string[], nowMs: number): Record<string, string | number> {
  const startMs = Math.floor((nowMs - HUBEAU_MAX_AGE_MS) / MINUTE_MS) * MINUTE_MS;
  return {
    code_entite: codes.join(','),
    grandeur_hydro: 'H,Q',
    date_debut_obs: `${new Date(startMs).toISOString().slice(0, 19)}Z`,
    sort: 'desc',
    fields: 'code_station,grandeur_hydro,date_obs,resultat_obs,code_methode_obs,code_qualification_obs',
    size: HUBEAU_MAX_READINGS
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

function stationCode(value: unknown): string | undefined {
  return typeof value === 'string' && STATION_CODE.test(value) ? value : undefined;
}

function instantMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !ISO_WITH_OFFSET.test(value)) return undefined;
  // Date.parse rolls 2026-02-30 into March; Luxon refuses an impossible calendar date (G272).
  if (!DateTime.fromISO(value, { setZone: true }).isValid) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function dataOf(body: unknown, maxRows: number): { data: unknown[]; count: unknown } {
  if (!isRecord(body) || !Array.isArray(body.data) || body.data.length > maxRows) {
    throw new Error(HUBEAU_UNUSABLE_MESSAGE);
  }
  return { data: body.data, count: body.count };
}

function parseStation(raw: unknown): HubeauStation | undefined {
  if (!isRecord(raw)) return undefined;
  const code = stationCode(raw.code_station);
  const name = singleLineText(raw.libelle_station);
  const latitude = finiteNumber(raw.latitude_station);
  const longitude = finiteNumber(raw.longitude_station);
  if (code === undefined || name === undefined || latitude === undefined || longitude === undefined) {
    return undefined;
  }
  if (Math.abs(latitude) > LATITUDE_MAX || Math.abs(longitude) > LONGITUDE_MAX) return undefined;
  return { code, name, river: singleLineText(raw.libelle_cours_eau) ?? null, latitude, longitude };
}

/**
 * Parse the station list by field name. Throws a fixed error on a body with no `data` array, on more than
 * `HUBEAU_MAX_STATIONS` rows, on a `count` that is not the number of rows in the body (tested before bad
 * rows are skipped: a short page cannot prove the nearest station, G208) and on a non-empty list with no
 * readable station (G4). An unreadable row is skipped. Of two rows with one code the first is used.
 */
export function parseHubeauStations(body: unknown): HubeauStation[] {
  const { data, count } = dataOf(body, HUBEAU_MAX_STATIONS);
  if (count !== data.length) {
    throw new Error(HUBEAU_UNUSABLE_MESSAGE);
  }
  const stations = new Map<string, HubeauStation>();
  for (const entry of data) {
    const station = parseStation(entry);
    if (station !== undefined && !stations.has(station.code)) stations.set(station.code, station);
  }
  if (data.length > 0 && stations.size === 0) {
    throw new Error(HUBEAU_UNUSABLE_MESSAGE);
  }
  return [...stations.values()];
}

function readingRow(raw: Record<string, unknown>, observedAtMs: number): HubeauReadingRow {
  const row: HubeauReadingRow = { observedAtMs };
  // The type test comes before the division: null / 1000 is 0.
  const value = finiteNumber(raw.resultat_obs);
  if (value !== undefined) row.value = value / UPSTREAM_PER_UNIT;
  const quality = finiteNumber(raw.code_qualification_obs);
  if (quality !== undefined) row.quality = quality;
  const method = finiteNumber(raw.code_methode_obs);
  if (method !== undefined) row.method = method;
  return row;
}

/** The newer of two rows, or the held one marked when both have one time and do not agree. Order changes nothing. */
function newestOf(held: HubeauReadingRow | undefined, next: HubeauReadingRow): HubeauReadingRow {
  const heldAt = held?.observedAtMs;
  const nextAt = next.observedAtMs;
  if (held === undefined || heldAt === undefined || nextAt === undefined || nextAt > heldAt) return next;
  if (nextAt < heldAt) return held;
  const agrees = held.value === next.value && held.quality === next.quality && held.method === next.method;
  return agrees ? held : { ...held, conflicting: true };
}

/**
 * Parse a page of readings to the newest row per station and quantity, in metres and m³/s. A row with no
 * station code (the copy that belongs to the *site*) and any other quantity are skipped. A page that is
 * cut is good. Throws the fixed error on a body with no `data` array, on more rows than were asked for and
 * on a non-empty page in which no row has a station, a quantity and a readable time (G4).
 */
export function parseHubeauReadings(body: unknown): HubeauReadings {
  const { data } = dataOf(body, HUBEAU_MAX_READINGS);
  const readings = new Map<string, { H?: HubeauReadingRow; Q?: HubeauReadingRow }>();
  let readable = false;
  for (const raw of data) {
    if (!isRecord(raw)) continue;
    const code = stationCode(raw.code_station);
    const quantity = raw.grandeur_hydro;
    if (code === undefined || (quantity !== 'H' && quantity !== 'Q')) continue;

    const entry = readings.get(code) ?? {};
    readings.set(code, entry);
    const held = entry[quantity];
    const observedAtMs = instantMs(raw.date_obs);
    if (observedAtMs === undefined) {
      entry[quantity] = { ...held, timeUnreadable: true };
      continue;
    }
    readable = true;
    const newest = newestOf(held, readingRow(raw, observedAtMs));
    entry[quantity] = held?.timeUnreadable ? { ...newest, timeUnreadable: true } : newest;
  }
  if (data.length > 0 && !readable) {
    throw new Error(HUBEAU_UNUSABLE_MESSAGE);
  }
  return readings;
}

// ---------------------------------------------------------------------------
// Readings
// ---------------------------------------------------------------------------

function isPlausible(quantity: HubeauQuantity, value: number): boolean {
  const range = quantity === 'H' ? HUBEAU_LEVEL_RANGE_M : HUBEAU_DISCHARGE_RANGE_CMS;
  return value >= range.min && value <= range.max;
}

/**
 * Classify the newest row of one station and quantity at `nowMs`, in this order: no certain newest row, or
 * one more than `HUBEAU_FUTURE_SKEW_MS` ahead of the clock → `none`; older than `HUBEAU_MAX_AGE_MS` →
 * undefined, as if there were no row; two rows at the newest time that do not agree, or no quality or
 * method code → `none`; a quality or method that is not
 * an accepted one (doubtful, estimated, beyond the sensor, unknown) → `withheld`; no number, or one outside
 * its limits → `none`; else `shown`, stale when older than `HUBEAU_STALE_MS`. A `withheld` or `none` newest
 * row is never replaced by an older good one.
 */
export function classifyHubeauReading(
  row: HubeauReadingRow | undefined,
  quantity: HubeauQuantity,
  nowMs: number
): HubeauReading | undefined {
  if (row === undefined) return undefined;
  const { observedAtMs, value, quality, method } = row;
  if (row.timeUnreadable || observedAtMs === undefined || !Number.isFinite(nowMs)) {
    return { state: 'none' };
  }
  const elapsedMs = nowMs - observedAtMs;
  if (-elapsedMs > HUBEAU_FUTURE_SKEW_MS) return { state: 'none' };
  if (elapsedMs > HUBEAU_MAX_AGE_MS) return undefined;
  if (row.conflicting || quality === undefined || method === undefined) return { state: 'none' };
  if (!SHOWN_QUALITY.has(quality) || !SHOWN_METHOD.has(method)) return { state: 'withheld' };
  if (value === undefined || !isPlausible(quantity, value)) return { state: 'none' };
  return {
    state: 'shown',
    value,
    ageMinutes: Math.max(0, Math.floor(elapsedMs / MINUTE_MS)),
    stale: elapsedMs > HUBEAU_STALE_MS
  };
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
 * The codes of the `HUBEAU_STATIONS_ASKED` stations nearest to the 2 dp point, by distance and then code,
 * never in the order of the list. The rounded point, because the readings are cached under it (G284).
 */
export function nearestStationCodes(stations: readonly HubeauStation[], point: HubeauPoint): string[] {
  const p = hubeauPoint(point.latitude, point.longitude);
  return stations
    .map(({ code, latitude, longitude }) => ({
      code,
      distanceKm: calculateDistance(p.latitude, p.longitude, latitude, longitude)
    }))
    .sort((a, b) => a.distanceKm - b.distanceKm || compareText(a.code, b.code))
    .slice(0, HUBEAU_STATIONS_ASKED)
    .map(({ code }) => code);
}

function shownCount(gauge: HubeauGauge): number {
  return [gauge.level, gauge.discharge].filter((reading) => reading?.state === 'shown').length;
}

/** Nearest first; at one distance the gauge with more shown values, then the code. */
function compareGauges(a: HubeauGauge, b: HubeauGauge): number {
  return a.distanceKm - b.distanceKm || shownCount(b) - shownCount(a) || compareText(a.code, b.code);
}

/**
 * The gauges to show: distance from the true point, at most `HUBEAU_RADIUS_KM`; a station with no shown
 * value dropped; then the nearest one on each river (by name in lower case; a station with no river name
 * stands for itself); then the nearest `max`. The value filter runs before the pick per river, so a silent
 * station never takes a river's place from a farther good one (G262).
 */
export function selectHubeauGauges(
  stations: readonly HubeauStation[],
  readings: HubeauReadings,
  latitude: number,
  longitude: number,
  max: number,
  nowMs: number
): HubeauGauge[] {
  const nearestPerRiver = new Map<string, HubeauGauge>();
  for (const station of stations) {
    const distanceKm = calculateDistance(latitude, longitude, station.latitude, station.longitude);
    if (!Number.isFinite(distanceKm) || distanceKm > HUBEAU_RADIUS_KM) continue;

    const rows = readings.get(station.code);
    const gauge: HubeauGauge = { code: station.code, name: station.name, distanceKm };
    const level = classifyHubeauReading(rows?.H, 'H', nowMs);
    if (level !== undefined) gauge.level = level;
    const discharge = classifyHubeauReading(rows?.Q, 'Q', nowMs);
    if (discharge !== undefined) gauge.discharge = discharge;
    if (shownCount(gauge) === 0) continue;

    const key = station.river === null ? `station:${station.code}` : `river:${station.river.toLowerCase()}`;
    const held = nearestPerRiver.get(key);
    if (held === undefined || compareGauges(gauge, held) < 0) nearestPerRiver.set(key, gauge);
  }
  return [...nearestPerRiver.values()].sort(compareGauges).slice(0, Math.max(0, max));
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

const HEADING = '## Measured River Gauges (France)';
const SOURCE_LINE =
  "*Source: Hub'Eau, Hydrométrie (hubeau.eaufrance.fr): PHyC, Service central Vigicrues and the station operators, Licence Ouverte. Raw data, not validated.*";
const OWN_SCALE = "on the station's own scale";

function footer(detail: string): string {
  const shown =
    detail === 'full'
      ? `at most ${HUBEAU_RIVERS_SHOWN_FULL}`
      : `at most ${HUBEAU_RIVERS_SHOWN}; \`detail: "full"\` shows up to ${HUBEAU_RIVERS_SHOWN_FULL}`;
  return (
    `*Nearest station with a recent reading on each of the nearest rivers within ${HUBEAU_RADIUS_KM} km (${shown}). ` +
    `At most the ${HUBEAU_STATIONS_ASKED} nearest stations are read. ` +
    'These are measured readings, separate from the modeled answer above, which may be for a different river. ' +
    "Each level is counted from that station's own zero. At some stations, mostly at locks and dams, that zero is sea level. " +
    'A level is not the water depth, it can be below zero, and levels at two stations cannot be compared. ' +
    'Near the coast a level can move with the tide. Discharge is mostly calculated from the level. ' +
    'No flood level is given here, so a reading is not a flood warning or an all-clear.*'
  );
}

/** A level against the station's own zero, on the sign of the displayed value. */
function levelText(metres: number, prefs: UnitPreferences): string {
  const shown = formatStageLevel(metres, prefs);
  return shown.value < 0
    ? `${formatStageLevel(-metres, prefs).formatted} below zero ${OWN_SCALE}`
    : `${shown.formatted} ${OWN_SCALE}`;
}

function readingText(reading: HubeauReading, format: (value: number) => string): string {
  if (reading.state === 'withheld') {
    return "not shown, because the publisher marks this reading as doubtful, estimated or out of the sensor's range";
  }
  if (reading.state === 'none') return 'no current reading';
  const stale = reading.stale ? ` — stale, older than ${HUBEAU_STALE_MS / 3_600_000} hours` : '';
  return `${format(reading.value)} (observed ${formatObservationAge(reading.ageMinutes)}${stale})`;
}

function gaugeBlock(gauge: HubeauGauge, prefs: UnitPreferences): string {
  // The name went through singleLineText in the parser and follows a prefix of our own (G203).
  const lines = [
    `### ${gauge.name}`,
    `- **Distance:** ${gauge.distanceKm.toFixed(1)} km (${kmToMiles(gauge.distanceKm).toFixed(1)} mi)`
  ];
  if (gauge.level !== undefined) {
    lines.push(`- **Water level:** ${readingText(gauge.level, (metres) => levelText(metres, prefs))}`);
  }
  if (gauge.discharge !== undefined) {
    lines.push(`- **Discharge:** ${readingText(gauge.discharge, (cms) => formatMeasuredDischarge(cms, prefs))}`);
  }
  return lines.join('\n');
}

/**
 * The section text, or `''` when there is no gauge to show. Blocks are separated by blank lines so each
 * renders as its own list (G233). `detail` only picks the footer's wording: the caller passes the matching
 * `max` to `selectHubeauGauges`.
 */
export function formatHubeauSection(
  gauges: readonly HubeauGauge[],
  prefs: UnitPreferences,
  detail: string
): string {
  if (gauges.length === 0) return '';
  return [HEADING, ...gauges.map((gauge) => gaugeBlock(gauge, prefs)), footer(detail), SOURCE_LINE].join('\n\n');
}
