/**
 * NOAA's model forecast of smoke near the ground, from the NWS image service (pure, zero I/O).
 *
 * Three-layer split: `src/services/smokeForecast.ts` fetches, this module chooses the sector, builds the
 * request, reads the answer and writes the text, `src/handlers/smokeSection.ts` composes. The service imports
 * the constants from here, never the reverse.
 *
 * - The model is NOAA's RAP: smoke from fires, at about 8 m, one instantaneous value an hour. The service's name
 *   says `1hr_avg`, which was true of the model before it (HYSPLIT, until June 2022). NWS notice SCN 22-42 says
 *   "instantaneous values", and the GRIB files on the NWS server are coded as values at a point in time.
 * - A `0` can mean "no smoke", "outside the grid" or "the model does not know the fire", and the source does not
 *   tell them apart. So a zero is never printed, and nothing here says or suggests that the air is free of smoke.
 * - The parsed value holds no age, no day and no verdict (G7): those are worked out per call.
 */

import { DateTime } from 'luxon';
import type { SmokeCatalogAttributes, SmokeIdentifyResponse } from '../types/smokeForecast.js';
import { displayValue } from './displayBanding.js';
import { zoneAtInstant } from './timezone.js';

// ---------------------------------------------------------------------------
// Constants (pinned to literals in the tests, G160)
// ---------------------------------------------------------------------------

const HOUR_MS = 3_600_000;
/** Per-request cap. */
export const SMOKE_REQUEST_TIMEOUT_MS = 5_000;
/** The section's own wait. */
export const SMOKE_SECTION_WAIT_MS = 6_000;
/** More than 8 times the largest answer seen (19 KB). */
export const SMOKE_MAX_RESPONSE_BYTES = 262_144;
/** Hours in one answer: 52 seen. One more than this and the answer is unusable (G8). */
export const SMOKE_MAX_VALUES = 200;
/** kg/m³ to μg/m³. The service's own text names another unit, which is wrong. */
export const SMOKE_UNIT_FACTOR = 1e9;
/** kg/m³. A higher value is no reading; it also catches a silent change of unit to μg/m³. */
export const SMOKE_MAX_PLAUSIBLE_KG_M3 = 1e-4;
/** A run older than this gives no section: one missed daily run hides it. */
export const SMOKE_MAX_RUN_AGE_MS = 30 * 3_600_000;
/** A run stamped further ahead of the clock than this gives no section. */
export const SMOKE_MAX_RUN_AHEAD_MS = 60 * 60_000;
/** μg/m³, compared with the displayed whole number. This project's own limit, not an official one. */
export const SMOKE_SHOW_FROM = 5;
/** Local dates looked at, from today. */
export const SMOKE_MAX_DAYS = 3;
/** A date with fewer hours left in the data than this is listed only when its peak reaches the limit. */
export const SMOKE_MIN_DAY_HOURS = 6;

export const SMOKE_UNUSABLE_MESSAGE = 'NWS smoke forecast returned an unusable response';

// ---------------------------------------------------------------------------
// Sector and request
// ---------------------------------------------------------------------------

export type SmokeSector = 'conus' | 'alaska' | 'hawaii';

export interface SmokePoint {
  latitude: number;
  longitude: number;
}

/**
 * The sector of the source to ask for a point, or `null` for no request. Routing only, never rendered (G53).
 *
 * The numbers are those of the first three boxes of `isInUS` (`src/utils/geography.ts`). That function also holds
 * Puerto Rico, which the source does not cover, so it is not called here; a test compares the two along the edges.
 */
export function smokeSector(latitude: number, longitude: number): SmokeSector | null {
  if (latitude >= 24.5 && latitude <= 49.4 && longitude >= -125 && longitude <= -66.9) return 'conus';
  if (latitude >= 51 && latitude <= 71.4 && longitude >= -180 && longitude <= -129.9) return 'alaska';
  if (latitude >= 18.9 && latitude <= 28.5 && longitude >= -178.4 && longitude <= -154.8) return 'hawaii';
  return null;
}

/** The point at 2 dp. The cache key and the request both derive from it (G284). */
export function smokePoint(latitude: number, longitude: number): SmokePoint {
  return { latitude: Math.round(latitude * 100) / 100, longitude: Math.round(longitude * 100) / 100 };
}

/** The `identify` parameters. The sector comes from the closed list, never from the caller's text. */
export function smokeRequestParams(point: SmokePoint, sector: SmokeSector): Record<string, string> {
  return {
    geometry: JSON.stringify({ x: point.longitude, y: point.latitude, spatialReference: { wkid: 4326 } }),
    geometryType: 'esriGeometryPoint',
    returnGeometry: 'false',
    returnCatalogItems: 'true',
    mosaicRule: JSON.stringify({ mosaicMethod: 'esriMosaicNone', where: `category=1 AND idp_subset='${sector}'` }),
    f: 'json'
  };
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

export interface SmokeHour {
  validAtMs: number;
  /** μg/m³, or `null` for a missing value. The row stays, so that a day can say that an hour is missing. */
  ugPerM3: number | null;
}

export interface SmokeForecast {
  issuedAtMs: number;
  /** Sorted by time, no time twice. */
  hours: SmokeHour[];
}

const DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
/** The range of a JavaScript date. */
const MAX_DATE_MS = 8.64e15;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unusable(): never {
  throw new Error(SMOKE_UNUSABLE_MESSAGE);
}

function readTime(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || Math.abs(value) > MAX_DATE_MS) return unusable();
  return value;
}

/** μg/m³, or `null`. `Number('')` and `Number(null)` are 0, so only a number or a decimal text is read. */
function readValue(value: unknown): number | null {
  const kg = typeof value === 'number' ? value : typeof value === 'string' && DECIMAL_RE.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(kg) || kg < 0 || kg > SMOKE_MAX_PLAUSIBLE_KG_M3) return null;
  return kg * SMOKE_UNIT_FACTOR;
}

/**
 * One `identify` answer. Throws one fixed text when the values cannot be paired with their hours for certain: an
 * `error` body, unequal or empty or too long lists, more than one sector or issue time, a repeated or unreadable
 * time, or one that is not on the hour (the days are read hour by hour, so its value would be passed over in
 * silence). One bad value is only a missing hour.
 */
export function parseSmokeForecast(body: unknown): SmokeForecast {
  if (!isRecord(body)) return unusable();
  const answer = body as SmokeIdentifyResponse;
  if (answer.error !== undefined) return unusable();
  const values = isRecord(answer.properties) ? answer.properties.Values : undefined;
  const features = isRecord(answer.catalogItems) ? answer.catalogItems.features : undefined;
  if (!Array.isArray(values) || !Array.isArray(features)) return unusable();
  if (values.length !== features.length || values.length > SMOKE_MAX_VALUES) return unusable();

  const sectors = new Set<string>();
  const issued = new Set<number>();
  const hours = new Map<number, SmokeHour>();
  features.forEach((feature: unknown, i) => {
    if (!isRecord(feature) || !isRecord(feature.attributes)) return unusable();
    const attributes = feature.attributes as SmokeCatalogAttributes;
    if (typeof attributes.idp_subset !== 'string') return unusable();
    sectors.add(attributes.idp_subset);
    issued.add(readTime(attributes.idp_issueddate));
    const validAtMs = readTime(attributes.idp_validtime);
    if (validAtMs % HOUR_MS !== 0 || hours.has(validAtMs)) return unusable();
    hours.set(validAtMs, { validAtMs, ugPerM3: readValue(values[i]) });
  });
  // Also the empty lists of a point outside every raster: no sector and no issue time.
  const [issuedAtMs] = issued;
  if (sectors.size !== 1 || issued.size !== 1 || issuedAtMs === undefined) return unusable();
  return { issuedAtMs, hours: [...hours.values()].sort((a, b) => a.validAtMs - b.validAtMs) };
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

export const SMOKE_SECTION_HEADING = '## Smoke Forecast Near the Ground (NOAA model)';

interface SmokeDay {
  /** The first instant of the date that is still to come: the running hour, or the start of the day. */
  firstMs: number;
  /** The last hour of the date in the data. */
  lastMs: number;
  /** Whole hours from the first to the last, whether the data have them or not. */
  hoursLeft: number;
  hourMissing: boolean;
  /** An hour after the running one reaches the limit. */
  smokeAhead: boolean;
  /** The highest raw value, the earliest on a tie. */
  peak?: { validAtMs: number; ugPerM3: number };
}

function reachesLimit(ugPerM3: number): boolean {
  return displayValue(ugPerM3, 0) >= SMOKE_SHOW_FROM;
}

/** The clock of the place at one instant, in the offset in force there then. */
function placeTime(ms: number, zone: string): DateTime {
  return DateTime.fromMillis(ms, { zone: zoneAtInstant(zone, ms), locale: 'en-US' });
}

/** `3 PM` or `15:00`, with the zone's short name when that hour comes twice on its date. */
function hourText(ms: number, zone: string, timeFormat: '12h' | '24h'): string {
  const at = placeTime(ms, zone);
  const clock = at.toFormat(timeFormat === '24h' ? 'HH:mm' : 'h a');
  return at.getPossibleOffsets().length > 1 ? `${clock} ${at.offsetNameShort}` : clock;
}

/**
 * The first three local dates from the running hour on. Hours are counted by instant, one hour apart, so a day of
 * 23 or 25 hours needs no arithmetic, and an hour with no row is missing like one with no value (G302, G338).
 */
function smokeDays(byTime: Map<number, number | null>, fromMs: number, lastMs: number, zone: string): SmokeDay[] {
  const days: SmokeDay[] = [];
  let date = '';
  for (let ms = fromMs; ms <= lastMs; ms += HOUR_MS) {
    const localDate = placeTime(ms, zone).toFormat('yyyy-MM-dd');
    if (localDate !== date) {
      if (days.length === SMOKE_MAX_DAYS) break;
      date = localDate;
      days.push({ firstMs: ms, lastMs: ms, hoursLeft: 0, hourMissing: false, smokeAhead: false });
    }
    const day = days[days.length - 1]!;
    day.lastMs = ms;
    day.hoursLeft++;
    const ugPerM3 = byTime.get(ms) ?? null;
    if (ms > fromMs && ugPerM3 !== null && reachesLimit(ugPerM3)) day.smokeAhead = true;
    if (ugPerM3 === null) day.hourMissing = true;
    else if (day.peak === undefined || ugPerM3 > day.peak.ugPerM3) day.peak = { validAtMs: ms, ugPerM3 };
  }
  return days;
}

/**
 * Whether the day's highest known hour is worth a line. A missing hour can only make the peak higher, so a known one at
 * the limit stays. Of a day with a missing hour, the running hour alone is no reason: the line above it has that value.
 */
function hasSmoke(day: SmokeDay): boolean {
  if (day.hourMissing && !day.smokeAhead) return false;
  return day.peak !== undefined && reachesLimit(day.peak.ugPerM3);
}

/**
 * The section, without a leading or trailing newline, or `null` for none: a run that is too old or ahead of the
 * clock, or no listed value at the limit. `null` says nothing about the air.
 *
 * @param zone The zone name of the place, not a fixed offset: that would hide a clock change.
 */
export function formatSmokeSection(
  forecast: SmokeForecast,
  nowMs: number,
  zone: string,
  timeFormat: '12h' | '24h'
): string | null {
  const ageMs = nowMs - forecast.issuedAtMs;
  if (ageMs > SMOKE_MAX_RUN_AGE_MS || ageMs < -SMOKE_MAX_RUN_AHEAD_MS) return null;
  const lastMs = forecast.hours[forecast.hours.length - 1]?.validAtMs;
  if (lastMs === undefined) return null;

  const byTime = new Map(forecast.hours.map((hour) => [hour.validAtMs, hour.ugPerM3]));
  const runningMs = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  const now = byTime.get(runningMs) ?? null;
  const listed = smokeDays(byTime, runningMs, lastMs, zone).filter(
    (day) => day.hoursLeft >= SMOKE_MIN_DAY_HOURS || (!day.hourMissing && hasSmoke(day))
  );
  // Only what is listed can open the section, or it could open with nothing to say (G262).
  if (!(now !== null && reachesLimit(now)) && !listed.some(hasSmoke)) return null;

  const under = `under ${SMOKE_SHOW_FROM} μg/m³`;
  const amount = (ugPerM3: number): string => `about ${displayValue(ugPerM3, 0)} μg/m³`;
  const clock = (ms: number): string => hourText(ms, zone, timeFormat);
  const lines = [`**Now:** ${now === null ? 'not known' : reachesLimit(now) ? amount(now) : under}`];
  for (const day of listed) {
    const label = `**${placeTime(day.firstMs, zone).toFormat('ccc, LLL d')}:**`;
    let text = under;
    if (day.peak !== undefined && hasSmoke(day)) {
      const [known, gap] = day.hourMissing ? [' known', ' (hours missing)'] : ['', ''];
      text = `highest${known} ${amount(day.peak.ugPerM3)}, around ${clock(day.peak.validAtMs)}${gap}`;
    } else if (day.hourMissing || day.peak === undefined) text = 'not known (hours missing)';
    const endsEarly = day.lastMs === lastMs && placeTime(lastMs, zone).hour < 23;
    lines.push(`${label} ${text}${endsEarly ? ` (forecast ends at ${clock(lastMs)})` : ''}`);
  }
  const run = `${placeTime(forecast.issuedAtMs, zone).toFormat('LLL d')}, ${clock(forecast.issuedAtMs)}`;
  return [SMOKE_SECTION_HEADING, lines.join('\n'), smokeNote(run)].join('\n\n');
}

function smokeNote(run: string): string {
  return (
    `*Smoke from fires only, about 8 m above the ground, from the run of NOAA's RAP weather model of ${run}. ` +
    'This is a forecast, not a measurement, and not an air quality index. ' +
    'Each amount is the state at the time given, not an average over the hour or the day. ' +
    'Amounts can be wrong by a factor of two or more. ' +
    'A fire that started or grew after this run is not in it, and the model can miss a fire, so a low amount does not mean clean air. ' +
    'Any PM2.5 value below is from another model (CAMS), counts all fine particles, and can disagree. ' +
    'Measured smoke: fire.airnow.gov. Source: NOAA/National Weather Service.*'
  );
}
