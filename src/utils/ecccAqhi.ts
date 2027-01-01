/**
 * ECCC Air Quality Health Index (AQHI): pure parsing, picking, banding and section copy (zero I/O).
 *
 * Three-layer split: `services/ecccAqhi.ts` fetches, this module computes, the handler renders. This
 * module owns the constants the service and the section import (never the reverse).
 *
 * Contract for the service (T3): call `assertAqhiCommunityEnvelope(body)` on a per-community answer
 * BEFORE the cache write, so a malformed body is never cached; `parseAqhiStations` throws by itself on
 * an unusable list. Contract for the handler (T4): call `nearestAqhiCommunity` on the cached list, then
 * `parseAqhiObservation` / `parseAqhiPeriodForecast` with `(body, requestedId, Date.now())` for each
 * answer (a rejected fetch is `{ state: 'failed' }`, built by the handler), then
 * `formatAqhiSection`, which returns `''` when neither part holds content (`aqhiSectionHasContent`). Give
 * it the clock of the moment the answer leaves, not that of the classification: its forecast line says from
 * which day ECCC's day names count once the local day of the issue is over (G232, G385).
 *
 * Three part states exist per part, none of which is an all-clear: `value` (fresh), `stale`,
 * `none` (an honest empty answer: Montreal and Whitehorse publish no observation) and `failed`.
 * The classifiers never throw: every defect is `failed`.
 */

import { DateTime } from 'luxon';
import type {
  EcccAqhiFeatureCollection,
  EcccAqhiForecastFeature,
  EcccAqhiObservationFeature,
  EcccAqhiStationFeature,
} from '../types/ecccAqhi.js';
import type { UnitPreferences } from '../config/units.js';
import { calculateDistance } from './distance.js';
import { displayValue } from './displayBanding.js';
import { formatInTimezoneWithZone } from './timezone.js';
import { convertDistanceFromKm, distanceLabel, withLabel } from './unitFormat.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants (S1)
// ---------------------------------------------------------------------------

/** Nearest-community radius, inclusive (the river and tide picks use the same 25 km). */
export const AQHI_COMMUNITY_RADIUS_KM = 25;
/** The station-list request's page limit (134 live). A list that exceeds it is refused (G8). */
export const AQHI_STATION_LIST_LIMIT = 500;
/** A per-community answer carries one feature; more than this refuses (G8). */
export const AQHI_COMMUNITY_FEATURE_CAP = 10;
/** An observation older than this is "stale", not current. */
export const AQHI_OBSERVATION_MAX_AGE_HOURS = 3;
/** A period forecast older than this is "stale": its relative labels would be wrong. */
export const AQHI_FORECAST_MAX_AGE_HOURS = 24;
/** The one wall-clock wait the section's work is raced against. */
export const AQHI_SECTION_WAIT_MS = 6_000;

/** A stamp more than this far ahead of the clock is not trusted. */
const MAX_FUTURE_SKEW_MS = 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** The fixed message of an unusable body; the service reuses the same text. */
export const AQHI_UNUSABLE_MESSAGE = 'ECCC AQHI returned an unusable response';

/**
 * The attribution the ECCC Data Server End-use Licence requires, quoted exactly (the same literal the
 * river arm renders; copied, not imported across handlers).
 */
const ECCC_ATTRIBUTION =
  'Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada.';
const SOURCE_LINE = '*Source: Environment and Climate Change Canada, Air Quality Health Index.*';
const SCALE_SENTENCE =
  "The AQHI is Canada's own 1–10+ health index, computed from monitoring stations rather than a model, so it can differ from a model-based AQI.";

const LOCATION_ID = /^[A-Z0-9]{1,16}$/;
const PERIOD_KEY = /^period_(\d+)$/;
/** An instant: date, time and an explicit zone. A naive stamp would be read in the server zone. */
const ZONED_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One AQHI community from the station list. */
export interface AqhiCommunity {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
}

export interface AqhiObservation {
  /** The raw published value (a float). */
  aqhi: number;
  /** The observation instant as published (UTC, with a zone). */
  observedAt: string;
  /** `special_notes_en` after `singleLineText`, when non-empty. */
  note?: string;
}

export interface AqhiPeriod {
  /** The period number from its key (`period_<n>`). */
  n: number;
  /** The label after `singleLineText`, or `Period <n>`. */
  label: string;
  /** The published integer value. */
  aqhi: number;
}

export interface AqhiForecast {
  issuedAt: string;
  amended: boolean;
  /** Ordered by period number. */
  periods: AqhiPeriod[];
}

export type AqhiObservationPart =
  | { state: 'value' | 'stale'; observation: AqhiObservation }
  | { state: 'none' }
  | { state: 'failed' };

export type AqhiForecastPart =
  | { state: 'value' | 'stale'; forecast: AqhiForecast }
  | { state: 'none' }
  | { state: 'failed' };

export interface AqhiSectionInput {
  community: AqhiCommunity;
  distanceKm: number;
  observation: AqhiObservationPart;
  forecast: AqhiForecastPart;
}

// ---------------------------------------------------------------------------
// Small guards
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** A count the upstream may omit; present, it must be a non-negative integer number. */
function validCount(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isInteger(value) && value >= 0);
}

function stampMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !ZONED_STAMP.test(value)) return undefined;
  // Date.parse rolls 2026-02-30 into March; Luxon refuses an impossible calendar date.
  if (!DateTime.fromISO(value, { setZone: true }).isValid) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function unusable(): Error {
  return new Error(AQHI_UNUSABLE_MESSAGE);
}

// ---------------------------------------------------------------------------
// Envelope
// ---------------------------------------------------------------------------

/**
 * Validate a per-community answer's envelope and return its features. Throws a plain `Error` with the
 * fixed text `ECCC AQHI returned an unusable response` for: a non-object or array body (`''`, `null`),
 * a `type` other than `FeatureCollection` (an OGC error document is `type: "Error"`), a non-array
 * `features`, more features than `maxFeatures` (G8), and an empty page whose `numberMatched` or
 * `numberReturned` says rows exist (G4). A page with zero features and no contradicting count returns
 * `[]`: an honest empty. Nothing is checked about `numberMatched > features.length`, because a
 * `limit=1` answer legitimately reports `numberMatched: 6, numberReturned: 1`.
 */
export function assertAqhiCommunityEnvelope(
  body: unknown,
  maxFeatures: number = AQHI_COMMUNITY_FEATURE_CAP
): unknown[] {
  if (!isRecord(body)) throw unusable();
  if (body.type !== 'FeatureCollection') throw unusable();
  const features = body.features;
  if (!Array.isArray(features)) throw unusable();
  if (features.length > maxFeatures) throw unusable();
  if (!validCount(body.numberMatched) || !validCount(body.numberReturned)) throw unusable();
  if (features.length === 0 && (positiveCount(body.numberMatched) || positiveCount(body.numberReturned))) {
    throw unusable();
  }
  return features;
}

// ---------------------------------------------------------------------------
// Station list
// ---------------------------------------------------------------------------

function parseStationRow(feature: unknown): AqhiCommunity | undefined {
  if (!isRecord(feature)) return undefined;
  const row = feature as EcccAqhiStationFeature;
  const props = row.properties;
  if (!isRecord(props)) return undefined;
  const id = props.location_id;
  if (typeof id !== 'string' || !LOCATION_ID.test(id)) return undefined;
  const geometry = row.geometry;
  if (!isRecord(geometry) || geometry.type !== 'Point') return undefined;
  const coordinates = geometry.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return undefined;
  const lon = coordinates[0];
  const lat = coordinates[1];
  if (typeof lon !== 'number' || typeof lat !== 'number') return undefined;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return undefined;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return undefined;
  const name = singleLineText(props.location_name_en);
  if (name === undefined) return undefined;
  return { id, name, latitude: lat, longitude: lon };
}

/**
 * Parse the national community list by field name. Throws (G4, G8) on a non-object or `''` body, a
 * `type` that is not `FeatureCollection`, a non-array `features`, a `numberMatched` above the features
 * returned (an incomplete list names no community), more features than `AQHI_STATION_LIST_LIMIT`, or
 * zero usable rows. A malformed row is dropped and counted. Never cache the result of a throw.
 */
export function parseAqhiStations(body: unknown): { stations: AqhiCommunity[]; dropped: number } {
  if (!isRecord(body)) throw unusable();
  if (body.type !== 'FeatureCollection') throw unusable();
  const features = (body as EcccAqhiFeatureCollection<EcccAqhiStationFeature>).features;
  if (!Array.isArray(features)) throw unusable();
  if (features.length > AQHI_STATION_LIST_LIMIT) throw unusable();
  if (!validCount(body.numberMatched) || !validCount(body.numberReturned)) throw unusable();
  const matched = body.numberMatched;
  if (typeof matched === 'number' && matched > features.length) throw unusable();

  const stations: AqhiCommunity[] = [];
  let dropped = 0;
  for (const feature of features) {
    const station = parseStationRow(feature);
    if (station === undefined) dropped += 1;
    else stations.push(station);
  }
  if (stations.length === 0) throw unusable();
  return { stations, dropped };
}

/**
 * The nearest community over the whole list, within `AQHI_COMMUNITY_RADIUS_KM` inclusive; ties keep the
 * first. The list is the cached unfiltered one; the radius filter runs here at read time (G6, G208).
 */
export function nearestAqhiCommunity(
  stations: readonly AqhiCommunity[],
  latitude: number,
  longitude: number
): { community: AqhiCommunity; distanceKm: number } | null {
  let best: { community: AqhiCommunity; distanceKm: number } | null = null;
  for (const community of stations) {
    const distanceKm = calculateDistance(latitude, longitude, community.latitude, community.longitude);
    if (!Number.isFinite(distanceKm)) continue;
    if (best === null || distanceKm < best.distanceKm) best = { community, distanceKm };
  }
  if (best === null || best.distanceKm > AQHI_COMMUNITY_RADIUS_KM) return null;
  return best;
}

// ---------------------------------------------------------------------------
// Per-community parts
// ---------------------------------------------------------------------------

/** The rows of a per-community answer: `none` (honest empty), `failed`, or the property records. */
function communityRows(body: unknown, requestedId: string): 'none' | 'failed' | Record<string, unknown>[] {
  let features: unknown[];
  try {
    features = assertAqhiCommunityEnvelope(body);
  } catch {
    return 'failed';
  }
  if (features.length === 0) return 'none';
  const rows: Record<string, unknown>[] = [];
  for (const feature of features) {
    if (!isRecord(feature)) return 'failed';
    const props = (feature as EcccAqhiObservationFeature | EcccAqhiForecastFeature).properties;
    if (!isRecord(props)) return 'failed';
    if (props.location_id !== requestedId) return 'failed';
    rows.push(props);
  }
  return rows;
}

/** The row with the newest stamp (first on a tie), or undefined when any row's stamp is unusable. */
function newestRow(
  rows: Record<string, unknown>[],
  stampKey: string
): { row: Record<string, unknown>; ms: number } | undefined {
  let best: { row: Record<string, unknown>; ms: number } | undefined;
  for (const row of rows) {
    const ms = stampMs(row[stampKey]);
    if (ms === undefined) return undefined;
    if (best === undefined || ms > best.ms) best = { row, ms };
  }
  return best;
}

function freshness(ms: number, now: number, maxAgeHours: number): 'value' | 'stale' | 'failed' {
  if (!Number.isFinite(now)) return 'failed';
  if (ms - now > MAX_FUTURE_SKEW_MS) return 'failed';
  return now - ms > maxAgeHours * HOUR_MS ? 'stale' : 'value';
}

/**
 * Classify a per-community observation answer. The newest row by its own stamp wins, never row order;
 * every row's `location_id` must equal `requestedId`; `aqhi` must be a finite number that shows as 1 or more (a string such
 * as `"10+"` is `failed`); a stamp more than 1 hour ahead of `now` is `failed`; more than 3 hours old is
 * `stale`. Never throws.
 */
export function parseAqhiObservation(body: unknown, requestedId: string, now: number): AqhiObservationPart {
  const read = readObservation(body, requestedId);
  if (read === 'none' || read === 'failed') return { state: read };
  const state = freshness(read.ms, now, AQHI_OBSERVATION_MAX_AGE_HOURS);
  if (state === 'failed') return { state: 'failed' };
  return { state, observation: read.observation };
}

/** A number that shows as 1 or more, where the scale begins. A lower one (-1 for "missing") is no value, never Low. */
function isAqhiReading(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && displayValue(value, 0) >= 1;
}

/** Structural part of the observation classifier (no clock). */
function readObservation(
  body: unknown,
  requestedId: string
): 'none' | 'failed' | { ms: number; observation: AqhiObservation } {
  const rows = communityRows(body, requestedId);
  if (rows === 'none' || rows === 'failed') return rows;
  const newest = newestRow(rows, 'observation_datetime');
  if (newest === undefined) return 'failed';
  const aqhi = newest.row.aqhi;
  if (!isAqhiReading(aqhi)) return 'failed';
  const observation: AqhiObservation = { aqhi, observedAt: newest.row.observation_datetime as string };
  const note = singleLineText(newest.row.special_notes_en);
  if (note !== undefined) observation.note = note;
  return { ms: newest.ms, observation };
}

/**
 * Throw the fixed unusable error unless the body is structurally an observation answer for
 * `requestedId` (or an honest empty). Age is not checked: freshness is read-time. The service calls
 * this before the cache write, so a malformed 200 is never cached (G7).
 */
export function assertAqhiObservationBody(body: unknown, requestedId: string): void {
  if (readObservation(body, requestedId) === 'failed') throw unusable();
}

/**
 * Classify a per-community period-forecast answer. Same envelope, id and newest-row rules as the
 * observation; period keys are read by `/^period_(\d+)$/` and ordered numerically (a 11Z issue carries
 * 1-4, a 22Z issue 2-5); a null or non-object period entry, a non-numeric `aqhi`, a duplicate period
 * number or no period at all makes the part `failed`; more than 24 hours old is `stale`. Never throws.
 */
export function parseAqhiPeriodForecast(body: unknown, requestedId: string, now: number): AqhiForecastPart {
  const read = readForecast(body, requestedId);
  if (read === 'none' || read === 'failed') return { state: read };
  const state = freshness(read.ms, now, AQHI_FORECAST_MAX_AGE_HOURS);
  if (state === 'failed') return { state: 'failed' };
  return { state, forecast: read.forecast };
}

/** Structural part of the forecast classifier (no clock). */
function readForecast(
  body: unknown,
  requestedId: string
): 'none' | 'failed' | { ms: number; forecast: AqhiForecast } {
  const rows = communityRows(body, requestedId);
  if (rows === 'none' || rows === 'failed') return rows;
  const newest = newestRow(rows, 'publication_datetime');
  if (newest === undefined) return 'failed';
  const periodsRaw = newest.row.forecast_period;
  if (!isRecord(periodsRaw)) return 'failed';

  const periods: AqhiPeriod[] = [];
  const seen = new Set<number>();
  for (const [key, entry] of Object.entries(periodsRaw)) {
    const match = PERIOD_KEY.exec(key);
    if (match === null) continue;
    const n = Number(match[1]);
    if (!Number.isSafeInteger(n) || seen.has(n)) return 'failed';
    seen.add(n);
    if (!isRecord(entry)) return 'failed';
    const aqhi = entry.aqhi;
    if (!isAqhiReading(aqhi)) return 'failed';
    periods.push({ n, label: singleLineText(entry.forecast_period_en) ?? `Period ${n}`, aqhi });
  }
  if (periods.length === 0) return 'failed';
  periods.sort((a, b) => a.n - b.n);
  return {
    ms: newest.ms,
    forecast: {
      issuedAt: newest.row.publication_datetime as string,
      amended: newest.row.forecast_type === 'amendment',
      periods,
    },
  };
}

/** Structural forecast check, as `assertAqhiObservationBody`. */
export function assertAqhiForecastBody(body: unknown, requestedId: string): void {
  if (readForecast(body, requestedId) === 'failed') throw unusable();
}

// ---------------------------------------------------------------------------
// Values and bands (G69, G36)
// ---------------------------------------------------------------------------

/**
 * The value as displayed: `displayValue(aqhi, 0)` as an integer, or `10+` when that integer is above 10.
 * 10.4 shows `10`; 10.5 shows `11` and so `10+` (toFixed's rule, not intuition).
 */
export function formatAqhiValue(aqhi: number): string {
  const shown = displayValue(aqhi, 0);
  if (shown > 10) return '10+';
  return String(shown === 0 ? 0 : shown);
}

/**
 * ECCC's category word for a value, computed from the DISPLAYED integer so the number and the band can
 * never disagree: above 10 Very High, 7-10 High, 4-6 Moderate, else (1-3, and anything below 1) Low.
 * Accepts the raw value or the shown one: rounding an integer again changes nothing.
 */
export function aqhiCategory(aqhi: number): string {
  const shown = displayValue(aqhi, 0);
  if (shown > 10) return 'Very High Health Risk';
  if (shown >= 7) return 'High Health Risk';
  if (shown >= 4) return 'Moderate Health Risk';
  return 'Low Health Risk';
}

function valueAndBand(aqhi: number): string {
  return `${formatAqhiValue(aqhi)} — ${aqhiCategory(aqhi)}`;
}

// ---------------------------------------------------------------------------
// Section
// ---------------------------------------------------------------------------

/** Whole local days from the issue's local day: periods 1,2 -> 0; 3,4 -> 1; 5 -> 2; others undated. */
const PERIOD_DAY_OFFSET: Readonly<Record<number, number>> = { 1: 0, 2: 0, 3: 1, 4: 1, 5: 2 };

/** A day as the period lines and the issue line print it: `Sun Dec 6`. */
const DAY_FORMAT = 'ccc LLL d';

function periodDate(issuedAt: string, timezone: string, n: number): string | undefined {
  const offset = PERIOD_DAY_OFFSET[n];
  if (offset === undefined) return undefined;
  const issued = DateTime.fromISO(issuedAt, { zone: timezone });
  if (!issued.isValid) return undefined;
  const text = issued.plus({ days: offset }).setLocale('en-US').toFormat(DAY_FORMAT);
  return text.length > 0 ? text : undefined;
}

/** True when the section would show something: at least one part is `value` or `stale`. */
export function aqhiSectionHasContent(input: Pick<AqhiSectionInput, 'observation' | 'forecast'>): boolean {
  const has = (state: string): boolean => state === 'value' || state === 'stale';
  return has(input.observation.state) || has(input.forecast.state);
}

function observationLines(part: AqhiObservationPart, prefs: UnitPreferences, timezone: string): string[] {
  const time = (iso: string): string => formatInTimezoneWithZone(iso, timezone, 'medium', prefs.timeFormat);
  switch (part.state) {
    case 'value':
      return [`**Observed:** ${valueAndBand(part.observation.aqhi)} (${time(part.observation.observedAt)})`];
    case 'stale':
      return [
        `**Observed:** the latest observation, from ${time(part.observation.observedAt)}, is more than ${AQHI_OBSERVATION_MAX_AGE_HOURS} hours old.`,
      ];
    case 'none':
      return ['**Observed:** no observation is published for this community.'];
    default:
      return ['**Observed:** not available.'];
  }
}

/**
 * ECCC's day names ("Tonight", "Tomorrow") count from the issue. Once the local day has turned since then, the
 * words that say so, for the end of the issue parenthesis; else `''`. Calendar dates are compared, never hours
 * (G338). No clock, an unreadable time or an issue stamped ahead of the clock (G295) adds nothing.
 */
function dayNamesNote(issuedAt: string, timezone: string, nowMs: number | undefined): string {
  if (nowMs === undefined) return '';
  const issued = DateTime.fromISO(issuedAt, { zone: timezone });
  const now = DateTime.fromMillis(nowMs, { zone: timezone });
  const issuedDate = issued.toISODate();
  const nowDate = now.toISODate();
  if (issuedDate === null || nowDate === null || nowDate <= issuedDate) return '';
  const day = (at: DateTime): string => at.setLocale('en-US').toFormat(DAY_FORMAT);
  return `; the day names count from ${day(issued)}, and today is ${day(now)}`;
}

function forecastLines(
  part: AqhiForecastPart,
  prefs: UnitPreferences,
  timezone: string,
  nowMs: number | undefined
): string[] {
  const time = (iso: string): string => formatInTimezoneWithZone(iso, timezone, 'medium', prefs.timeFormat);
  switch (part.state) {
    case 'value': {
      const { forecast } = part;
      const amended = forecast.amended ? ', amended' : '';
      const lines = [`**Forecast** (issued ${time(forecast.issuedAt)}${amended}${dayNamesNote(forecast.issuedAt, timezone, nowMs)}):`];
      for (const period of forecast.periods) {
        const date = periodDate(forecast.issuedAt, timezone, period.n);
        const label = date === undefined ? period.label : `${period.label} (${date})`;
        lines.push(`- **${label}:** ${valueAndBand(period.aqhi)}`);
      }
      return lines;
    }
    case 'stale':
      return [
        `**Forecast:** the latest forecast, issued ${time(part.forecast.issuedAt)}, is more than ${AQHI_FORECAST_MAX_AGE_HOURS} hours old.`,
      ];
    case 'none':
      return ['**Forecast:** no forecast is published for this community.'];
    default:
      return ['**Forecast:** not available.'];
  }
}

/**
 * Render the `## Air Quality Health Index (Canada)` section, or `''` when neither part is `value` or
 * `stale` (the caller logs; absence asserts nothing). No leading or trailing newline: the caller owns
 * the spacing. Times render in `timezone` from the UTC stamps; upstream `*_text_en` is never read. The
 * community name, labels and note are single-line text after a server-owned bold prefix (G203).
 *
 * @param nowMs The clock at which the answer leaves. When the local day has turned since the forecast's issue,
 *   the issue line says from which day the day names count and what today is; the labels and their dates stay.
 *   Without it there is no such addition.
 */
export function formatAqhiSection(
  input: AqhiSectionInput,
  prefs: UnitPreferences,
  timezone: string,
  nowMs?: number
): string {
  if (!aqhiSectionHasContent(input)) return '';
  const distance = withLabel(convertDistanceFromKm(input.distanceKm, prefs), distanceLabel(prefs), 1);
  const lines: string[] = [
    '## Air Quality Health Index (Canada)',
    `**Community:** ${singleLineText(input.community.name) ?? input.community.id} (${distance} away)`,
    ...observationLines(input.observation, prefs, timezone),
    ...forecastLines(input.forecast, prefs, timezone, nowMs),
  ];
  if (input.observation.state === 'value' && input.observation.observation.note !== undefined) {
    lines.push(`**Note:** ${input.observation.observation.note}`);
  }
  lines.push(SCALE_SENTENCE, SOURCE_LINE, ECCC_ATTRIBUTION);
  return lines.join('\n');
}
