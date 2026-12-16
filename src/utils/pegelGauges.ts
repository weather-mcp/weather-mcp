/**
 * PEGELONLINE river gauges (German federal waterways): pure, zero-I/O middle layer.
 *
 * Three-layer split: `PegelonlineService` fetches the stations near one 2 dp point, this module
 * parses them, classifies each reading against a clock it is handed, selects the gauges to show
 * and renders the section, and the handler decides when the section runs. This module owns the
 * constants below; the service imports them from here, never the reverse. It makes no network
 * call and imports no service.
 *
 * Posture (G4, G6, G7, G8, G197, G242):
 * - A body that is not an array throws a fixed error, and so does a non-empty array in which no
 *   entry is a readable station. An empty array is the honest empty answer. More than
 *   `PEGEL_MAX_STATIONS` entries throws before any station is kept.
 * - Every upstream field is read as `unknown`, by name. A series with a field of the wrong type
 *   loses that field and is classified at read time; the parse never throws on a series.
 * - The cache holds the parsed stations with each reading's instant, never an age or a
 *   classification: age, staleness and selection are computed on every call.
 * - A reading is shown only when every rule of `classifyPegelReading` holds. Absence of a gauge
 *   asserts nothing, and no text here says a reading is a flood warning or an all-clear.
 */

import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import { calculateDistance, kmToMiles } from './distance.js';
import { displayValue } from './displayBanding.js';
import { formatDischarge } from './riverDischarge.js';
import { formatStageLevel } from './eaGauges.js';
import { formatObservationAge } from './timezone.js';
import { convertTemperatureFromC, temperatureLabel } from './unitFormat.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * The box a German point must sit in before any request is made (inclusive on both sides). A
 * request filter only, never a rendered claim: it holds parts of France, Poland, Denmark and
 * the Netherlands, and the country test decides what the section says (G53).
 */
export const PEGEL_DOMAIN_BOX = {
  minLatitude: 47.2,
  maxLatitude: 55.1,
  minLongitude: 5.8,
  maxLongitude: 15.1
} as const;

/** Gauges farther than this from the true point are left out, in kilometres. */
export const PEGEL_RADIUS_KM = 25;
/**
 * The radius sent upstream. The request point is rounded to 2 dp, so it can sit up to 0.65 km
 * from the true point; a 25 km request would miss a gauge 24.8 km from the user.
 */
export const PEGEL_REQUEST_RADIUS_KM = 26;
/** Most stations one answer may hold (45 is the most seen at this radius). A longer list throws (G8). */
export const PEGEL_MAX_STATIONS = 500;
/** Largest answer body the service accepts (82 times the largest measured at this radius). */
export const PEGEL_MAX_RESPONSE_BYTES = 1024 * 1024;
/** A reading older than this is not shown: exactly 24 h is shown, 1 ms more is not. */
export const PEGEL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A shown reading older than this is marked stale: exactly 3 h is not, 1 ms more is. */
export const PEGEL_STALE_MS = 3 * 60 * 60 * 1000;
/** A stamp this far ahead of the clock reads as just now; one millisecond more is not a reading. */
export const PEGEL_FUTURE_SKEW_MS = 5 * 60 * 1000;
/** Plausible water temperature, degrees Celsius, inclusive. */
export const PEGEL_WATER_TEMP_RANGE_C = { min: -2, max: 40 } as const;
/** An operator notice is cut to this many code points. */
export const PEGEL_NOTICE_MAX_CODE_POINTS = 120;
/** Waterways shown at the default detail levels. */
export const PEGEL_WATERWAYS_SHOWN = 3;
/** Waterways shown at `detail: "full"`. */
export const PEGEL_WATERWAYS_SHOWN_FULL = 6;
/** The one wait for the whole section, in milliseconds. */
export const PEGEL_SECTION_WAIT_MS = 6_000;

/** Fixed message: the answer was not a usable station list. */
export const PEGEL_UNUSABLE_MESSAGE = 'PEGELONLINE returned an unusable response';

// The upstream's unit strings, matched exactly.
const UNIT_CM = 'cm';
const UNIT_M_NN = 'm+NN';
const UNIT_M_PNP = 'm+PNP';
const UNIT_CMS = 'm³/s';
const UNIT_CELSIUS = '°C';
const GAUGE_ZERO_NHN = 'm. ü. NHN';
const GAUGE_ZERO_NN = 'm. ü. NN';

const SEA_WATERS: readonly string[] = ['NORDSEE', 'OSTSEE'];
const LATITUDE_MAX = 90;
const LONGITUDE_MAX = 180;

/** A full ISO 8601 stamp that names its offset. A stamp with no offset is a wall clock, not an instant (G162). */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type PegelKind = 'W' | 'Q' | 'WT';

/** One series as cached: what the station published, never an age or a verdict (G6, G7). */
export interface PegelSeries {
  unit?: string;
  value?: number;
  /** The reading's instant, milliseconds since the epoch; absent when the stamp was missing or not an instant. */
  observedAtMs?: number;
  /** `commented` or `out-dated` when either of the station's state words says so. */
  state?: 'commented' | 'out-dated';
  /** Present when the series carries a `comment` of any shape; `text` is its short description, raw. */
  notice?: { text?: string };
  gaugeZero?: { unit: string; value: number };
}

export interface PegelStation {
  name: string;
  waterShort: string;
  waterLong: string;
  agency?: string;
  latitude: number;
  longitude: number;
  /** The first series of each kind the station lists. */
  series: { W?: PegelSeries; Q?: PegelSeries; WT?: PegelSeries };
}

export type PegelReading =
  | {
      state: 'value';
      /** As published: centimetres, metres or m³/s or °C, by `unit`. */
      value: number;
      unit: string;
      observedAtMs: number;
      /** Whole minutes, floored, never below 0. */
      ageMinutes: number;
      stale: boolean;
      gaugeZero?: { unit: string; value: number };
    }
  | { state: 'notice'; text?: string }
  | { state: 'none' };

export interface PegelGauge {
  name: string;
  waterShort: string;
  waterLong: string;
  agency?: string;
  distanceKm: number;
  /** Each is undefined when the station does not list that series. */
  level?: PegelReading;
  discharge?: PegelReading;
  temperature?: PegelReading;
}

// ---------------------------------------------------------------------------
// Domain and request
// ---------------------------------------------------------------------------

/**
 * True when the point is inside the Germany box. A request filter only: it is never a rendered
 * claim about where the gauges are valid (G53, G99).
 */
export function isInPegelDomain(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= PEGEL_DOMAIN_BOX.minLatitude &&
    latitude <= PEGEL_DOMAIN_BOX.maxLatitude &&
    longitude >= PEGEL_DOMAIN_BOX.minLongitude &&
    longitude <= PEGEL_DOMAIN_BOX.maxLongitude
  );
}

export interface PegelPoint {
  latitude: number;
  longitude: number;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  // Math.round(-0.001 * 100) is -0. Keep -0 out of every key and URL.
  return rounded === 0 ? 0 : rounded;
}

/** The point at 2 dp, `-0` normalised to `0`. The cache key and the request both derive from it. */
export function pegelPoint(latitude: number, longitude: number): PegelPoint {
  return { latitude: round2(latitude), longitude: round2(longitude) };
}

/**
 * The query parameters for one point. No `limit`: a page limit would return the upstream's first
 * N stations, not the nearest N (G208).
 */
export function pegelRequestParams(point: PegelPoint): Record<string, string | number | boolean> {
  const p = pegelPoint(point.latitude, point.longitude);
  return {
    latitude: p.latitude,
    longitude: p.longitude,
    radius: PEGEL_REQUEST_RADIUS_KM,
    includeTimeseries: true,
    includeCurrentMeasurement: true,
    prettyprint: false
  };
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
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

function withheldState(current: Record<string, unknown>): 'commented' | 'out-dated' | undefined {
  const words = [current.stateMnwMhw, current.stateNswHsw];
  if (words.includes('commented')) return 'commented';
  if (words.includes('out-dated')) return 'out-dated';
  return undefined;
}

function parseSeries(raw: Record<string, unknown>): PegelSeries {
  const series: PegelSeries = {};
  if (typeof raw.unit === 'string') series.unit = raw.unit;
  const current = raw.currentMeasurement;
  if (isRecord(current)) {
    const value = finiteNumber(current.value);
    if (value !== undefined) series.value = value;
    const observedAtMs = instantMs(current.timestamp);
    if (observedAtMs !== undefined) series.observedAtMs = observedAtMs;
    const state = withheldState(current);
    if (state !== undefined) series.state = state;
  }
  // A comment of any shape is a fault marker: it withholds the value even when its text is empty or
  // it is not an object. Only null and absent mean no comment.
  const comment = raw.comment;
  if (comment !== undefined && comment !== null) {
    const text = isRecord(comment) ? nonEmptyText(comment.shortDescription) : nonEmptyText(comment);
    series.notice = text === undefined ? {} : { text };
  }
  const zero = raw.gaugeZero;
  if (isRecord(zero) && typeof zero.unit === 'string') {
    const zeroValue = finiteNumber(zero.value);
    if (zeroValue !== undefined) series.gaugeZero = { unit: zero.unit, value: zeroValue };
  }
  return series;
}

function parseStation(raw: unknown): PegelStation | undefined {
  if (!isRecord(raw)) return undefined;
  const name = nonEmptyText(raw.shortname);
  if (name === undefined || singleLineText(name) === undefined) return undefined;
  const water = raw.water;
  if (!isRecord(water)) return undefined;
  const waterShort = nonEmptyText(water.shortname);
  if (waterShort === undefined) return undefined;
  const latitude = finiteNumber(raw.latitude);
  const longitude = finiteNumber(raw.longitude);
  if (latitude === undefined || longitude === undefined) return undefined;
  if (Math.abs(latitude) > LATITUDE_MAX || Math.abs(longitude) > LONGITUDE_MAX) return undefined;
  if (!Array.isArray(raw.timeseries)) return undefined;

  const series: PegelStation['series'] = {};
  for (const entry of raw.timeseries) {
    if (!isRecord(entry)) continue;
    const kind = entry.shortname;
    if (kind !== 'W' && kind !== 'Q' && kind !== 'WT') continue;
    // A station that lists one series twice: the first is used.
    if (series[kind] !== undefined) continue;
    series[kind] = parseSeries(entry);
  }

  const station: PegelStation = {
    name,
    waterShort,
    waterLong: nonEmptyText(water.longname) ?? waterShort,
    latitude,
    longitude,
    series
  };
  const agency = nonEmptyText(raw.agency);
  if (agency !== undefined) station.agency = agency;
  return station;
}

/**
 * Parse the station list by field name. Throws a fixed error on a body that is not an array (an
 * empty string and the 400 body `{status, message}` included), on more than `PEGEL_MAX_STATIONS`
 * entries (before any station is kept, G8) and on a non-empty array in which no entry is a
 * readable station (G4), so a renamed coordinate field is a failure, not a quiet "no gauge".
 * `[]` is the honest empty answer. A station is readable with a non-empty `shortname`, a
 * non-empty `water.shortname`, finite in-range coordinates and a `timeseries` array; the others
 * are skipped.
 */
export function parsePegelStations(body: unknown): PegelStation[] {
  if (!Array.isArray(body)) {
    throw new Error(PEGEL_UNUSABLE_MESSAGE);
  }
  if (body.length > PEGEL_MAX_STATIONS) {
    throw new Error(PEGEL_UNUSABLE_MESSAGE);
  }
  const stations: PegelStation[] = [];
  for (const entry of body) {
    const station = parseStation(entry);
    if (station !== undefined) stations.push(station);
  }
  if (body.length > 0 && stations.length === 0) {
    throw new Error(PEGEL_UNUSABLE_MESSAGE);
  }
  return stations;
}

// ---------------------------------------------------------------------------
// Readings
// ---------------------------------------------------------------------------

function unitMatches(kind: PegelKind, unit: string): boolean {
  if (kind === 'W') return unit === UNIT_CM || unit === UNIT_M_NN || unit === UNIT_M_PNP;
  if (kind === 'Q') return unit === UNIT_CMS;
  return unit === UNIT_CELSIUS;
}

/** The notice text on one line, cut by code point (never inside a surrogate pair) with an ellipsis. */
function noticeText(raw: string | undefined): string | undefined {
  const line = singleLineText(raw);
  if (line === undefined) return undefined;
  const points = Array.from(line);
  if (points.length <= PEGEL_NOTICE_MAX_CODE_POINTS) return line;
  return `${points.slice(0, PEGEL_NOTICE_MAX_CODE_POINTS).join('').trimEnd()}…`;
}

/**
 * Classify one series at `nowMs`, in this order, and show a value only when all hold: no
 * `comment` (a notice, tested first); no state word `commented` (a notice) or `out-dated` (none);
 * a finite value; the exact unit for the kind (W `cm`, `m+NN`, `m+PNP`; Q `m³/s`; WT `°C`; never
 * defaulted, G242); a stamp with an offset that names a date that exists, at most
 * `PEGEL_FUTURE_SKEW_MS` ahead of the clock and at most `PEGEL_MAX_AGE_MS` old; water temperature
 * in -2 to 40 °C. Anything else is `none`.
 * A shown reading older than `PEGEL_STALE_MS` is marked stale.
 */
export function classifyPegelReading(
  kind: PegelKind,
  series: PegelSeries,
  nowMs: number
): PegelReading {
  if (series.notice !== undefined) {
    const text = noticeText(series.notice.text);
    return text === undefined ? { state: 'notice' } : { state: 'notice', text };
  }
  if (series.state === 'commented') {
    return { state: 'notice' };
  }
  // WSV's own word for an old reading. It is not an operator notice, so it must not read as one.
  if (series.state === 'out-dated') {
    return { state: 'none' };
  }
  const { value, unit, observedAtMs } = series;
  if (value === undefined || unit === undefined || observedAtMs === undefined) {
    return { state: 'none' };
  }
  if (!unitMatches(kind, unit) || !Number.isFinite(nowMs)) {
    return { state: 'none' };
  }
  const elapsedMs = nowMs - observedAtMs;
  if (-elapsedMs > PEGEL_FUTURE_SKEW_MS || elapsedMs > PEGEL_MAX_AGE_MS) {
    return { state: 'none' };
  }
  if (kind === 'WT' && (value < PEGEL_WATER_TEMP_RANGE_C.min || value > PEGEL_WATER_TEMP_RANGE_C.max)) {
    return { state: 'none' };
  }
  const reading: PegelReading = {
    state: 'value',
    value,
    unit,
    observedAtMs,
    ageMinutes: Math.max(0, Math.floor(elapsedMs / 60000)),
    stale: elapsedMs > PEGEL_STALE_MS
  };
  if (series.gaugeZero !== undefined) reading.gaugeZero = series.gaugeZero;
  return reading;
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
 * The gauges to show: distance from the true point, at most `PEGEL_RADIUS_KM`; North Sea and
 * Baltic gauges dropped (compared in upper case); a station with no shown value on any of its
 * series dropped; then the nearest gauge on each waterway (`water.shortname`); then the nearest
 * `max`. Ties break by station name. The value filter runs before the per-waterway pick, so a
 * faulty gauge never takes a waterway's place from a farther good one. The order of the upstream
 * list changes nothing.
 */
export function selectPegelGauges(
  stations: readonly PegelStation[],
  latitude: number,
  longitude: number,
  max: number,
  nowMs: number
): PegelGauge[] {
  const nearestPerWaterway = new Map<string, PegelGauge>();
  for (const station of stations) {
    if (SEA_WATERS.includes(station.waterShort.toUpperCase())) continue;
    const distanceKm = calculateDistance(latitude, longitude, station.latitude, station.longitude);
    if (!Number.isFinite(distanceKm) || distanceKm > PEGEL_RADIUS_KM) continue;

    const gauge: PegelGauge = {
      name: station.name,
      waterShort: station.waterShort,
      waterLong: station.waterLong,
      distanceKm
    };
    if (station.agency !== undefined) gauge.agency = station.agency;
    if (station.series.W !== undefined) gauge.level = classifyPegelReading('W', station.series.W, nowMs);
    if (station.series.Q !== undefined) gauge.discharge = classifyPegelReading('Q', station.series.Q, nowMs);
    if (station.series.WT !== undefined) {
      gauge.temperature = classifyPegelReading('WT', station.series.WT, nowMs);
    }
    const shown = [gauge.level, gauge.discharge, gauge.temperature].some(
      (reading) => reading !== undefined && reading.state === 'value'
    );
    if (!shown) continue;

    const key = station.waterShort.toUpperCase();
    const held = nearestPerWaterway.get(key);
    if (
      held === undefined ||
      gauge.distanceKm < held.distanceKm ||
      (gauge.distanceKm === held.distanceKm && compareText(gauge.name, held.name) < 0)
    ) {
      nearestPerWaterway.set(key, gauge);
    }
  }

  const ordered = [...nearestPerWaterway.values()].sort(
    (a, b) => a.distanceKm - b.distanceKm || compareText(a.name, b.name)
  );
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 0;
  return ordered.slice(0, limit);
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

const HEADING = '## Measured River Gauges (Germany)';
const SOURCE_LINE =
  '*Source: PEGELONLINE, German Federal Waterways and Shipping Administration (WSV), raw data not checked by WSV. Federal waterways only.*';

function footer(detail: string): string {
  const shown =
    detail === 'full'
      ? `at most ${PEGEL_WATERWAYS_SHOWN_FULL}`
      : `at most ${PEGEL_WATERWAYS_SHOWN}; \`detail: "full"\` shows up to ${PEGEL_WATERWAYS_SHOWN_FULL}`;
  return (
    `*Nearest gauge with a current reading on each of the nearest waterways within ${PEGEL_RADIUS_KM} km (${shown}). ` +
    'These are measured readings, separate from the modeled answer above, which may be for a different river. ' +
    'A level above gauge zero or sea level is not the water depth. ' +
    'No flood level is given here, so a reading is not a flood warning or an all-clear.*'
  );
}

function observed(reading: Extract<PegelReading, { state: 'value' }>): string {
  const age = formatObservationAge(reading.ageMinutes);
  return reading.stale
    ? `observed ${age} — stale, older than ${PEGEL_STALE_MS / 3_600_000} hours`
    : `observed ${age}`;
}

function notShown(reading: Extract<PegelReading, { state: 'notice' }>): string {
  return reading.text === undefined
    ? 'not shown, because the operator has put a notice on this reading'
    : `not shown, because the operator has put a notice on this reading: "${reading.text}"`;
}

/** A height in metres above or below a datum, on the sign of the displayed value. */
function heightAgainst(metres: number, prefs: UnitPreferences, datum: string): string {
  const shown = formatStageLevel(metres, prefs);
  if (shown.value < 0) {
    return `${formatStageLevel(-metres, prefs).formatted} below ${datum}`;
  }
  return `${shown.formatted} above ${datum}`;
}

function levelLine(reading: PegelReading, prefs: UnitPreferences): string {
  if (reading.state === 'notice') return notShown(reading);
  if (reading.state === 'none') return 'no current reading';

  const metres = reading.unit === UNIT_CM ? reading.value / 100 : reading.value;
  const datum = reading.unit === UNIT_M_NN ? 'sea level (NN)' : 'gauge zero';
  let text = `${heightAgainst(metres, prefs, datum)} (${observed(reading)})`;

  // The gauge zero's own height, only for a gauge reported in cm and a datum NHN or NN names.
  const zero = reading.gaugeZero;
  if (reading.unit === UNIT_CM && zero !== undefined) {
    const datumName =
      zero.unit === GAUGE_ZERO_NHN ? 'NHN' : zero.unit === GAUGE_ZERO_NN ? 'NN' : undefined;
    if (datumName !== undefined) {
      text += `. Gauge zero is ${heightAgainst(zero.value, prefs, `sea level (${datumName})`)}.`;
    }
  }
  return text;
}

function dischargeLine(reading: PegelReading, prefs: UnitPreferences): string {
  if (reading.state === 'notice') return notShown(reading);
  if (reading.state === 'none') return 'no current reading';
  return `${formatDischarge(reading.value, prefs)} (${observed(reading)})`;
}

function temperatureLine(reading: PegelReading, prefs: UnitPreferences): string {
  if (reading.state === 'notice') return notShown(reading);
  if (reading.state === 'none') return 'no current reading';
  const shown = displayValue(convertTemperatureFromC(reading.value, prefs), 1);
  const text = shown.toFixed(1);
  return `${text === '-0.0' ? '0.0' : text}${temperatureLabel(prefs)} (${observed(reading)})`;
}

function gaugeBlock(gauge: PegelGauge, prefs: UnitPreferences): string {
  // Upstream text never renders as Markdown structure: each name goes through singleLineText after a
  // server-owned prefix (G203).
  const name = singleLineText(gauge.name) ?? 'unnamed gauge';
  const water = singleLineText(gauge.waterLong) ?? singleLineText(gauge.waterShort) ?? 'unnamed waterway';
  const lines = [
    `### ${name} — ${water}`,
    `- **Distance:** ${gauge.distanceKm.toFixed(1)} km (${kmToMiles(gauge.distanceKm).toFixed(1)} mi)`
  ];
  const agency = singleLineText(gauge.agency);
  if (agency !== undefined) lines.push(`- **Agency:** ${agency}`);
  if (gauge.level !== undefined) lines.push(`- **Water level:** ${levelLine(gauge.level, prefs)}`);
  if (gauge.discharge !== undefined) lines.push(`- **Discharge:** ${dischargeLine(gauge.discharge, prefs)}`);
  if (gauge.temperature !== undefined) {
    lines.push(`- **Water temperature:** ${temperatureLine(gauge.temperature, prefs)}`);
  }
  return lines.join('\n');
}

/**
 * The section text, or `null` when there is no gauge to show. Level, discharge and water
 * temperature in that order; a series the station does not list gets no line. Blocks are separated
 * by blank lines so each renders as its own list (G233). `detail` only picks the footer's wording:
 * the caller passes the matching `max` to `selectPegelGauges`.
 */
export function formatPegelSection(
  gauges: readonly PegelGauge[],
  prefs: UnitPreferences,
  detail: string
): string | null {
  if (gauges.length === 0) return null;
  return [HEADING, ...gauges.map((gauge) => gaugeBlock(gauge, prefs)), footer(detail), SOURCE_LINE].join('\n\n');
}
