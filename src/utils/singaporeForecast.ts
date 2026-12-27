/**
 * NEA's two-hour forecast for Singapore (one word for each of 47 named areas): pure, zero-I/O
 * middle layer.
 *
 * Three-layer split: `NeaTwoHourForecastService` fetches the national file, this module parses it,
 * chooses the area against a clock it is handed and renders the section, and
 * `singaporeForecastSection.ts` decides when the section runs. This module owns the constants; the
 * service imports them from here.
 *
 * Posture (G4, G6, G7, G8, G203, G272, G349):
 * - **A neighbour's word never stands for the nearest area.** An area with no readable word is kept
 *   without one, and the choice then ends with nothing. An area whose name or position cannot be read,
 *   or a forecast for an area that has no position, makes the whole file unusable: it could be the
 *   nearest one, and "nearest reference point" would be false.
 * - **An older issue never stands in for the newest.** An issue whose stamp cannot be read makes the file
 *   unusable, because it could be the newest. So does a newest issue with no readable period.
 * - A list over `NEA_MAX_ENTRIES` throws before an entry is read.
 * - The parsed file holds instants, positions and words. Distance, period test and choice are computed
 *   on every call.
 * - The word is NEA's own, as published. This module adds no band and no word about rain or dry weather, and it
 *   never says that the point is in the area: NEA publishes one label point for an area and no outline.
 */

import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import { calculateDistance } from './distance.js';
import {
  NEA_FUTURE_SKEW_MS,
  NEA_TIME_ZONE,
  boundedList,
  clockText,
  coordinates,
  distanceText,
  instantMs,
  isRecord,
  neaLicenceLine
} from './singaporeReadings.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** The nearest reference point must be this near, in kilometres. Raffles Lighthouse, the farthest place tried, is at 5.2. */
export const NEA_FORECAST_RADIUS_KM = 6;
/** A period may start this far ahead of the clock: issues come out every half hour. */
export const NEA_FORECAST_MAX_LEAD_MS = 30 * 60 * 1000;
/** The longest period that is shown. NEA's periods are two hours. */
export const NEA_FORECAST_MAX_PERIOD_MS = 3 * 60 * 60 * 1000;
/** The longest area name or forecast word that is taken as one. */
export const NEA_FORECAST_MAX_TEXT_LENGTH = 60;
/** Largest answer body the service accepts (10 times the measured 6 KB). */
export const NEA_FORECAST_MAX_RESPONSE_BYTES = 64 * 1024;
/** The one wait for the whole section, in milliseconds. The request may run on for the next call. */
export const NEA_FORECAST_SECTION_WAIT_MS = 4_000;
/** Fixed message: the answer was not a usable file. */
export const NEA_FORECAST_UNUSABLE_MESSAGE = 'NEA two-hour forecast returned an unusable response';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface NeaForecastArea {
  name: string;
  latitude: number;
  longitude: number;
  /** NEA's word. Absent when the newest issue had no readable one for the area. */
  word?: string;
}

/** The newest issue as cached: what the file published, never a distance or a verdict (G6, G7). */
export interface NeaTwoHourForecast {
  issuedAtMs: number;
  startMs: number;
  endMs: number;
  areas: NeaForecastArea[];
}

export interface SelectedNeaForecast {
  area: string;
  word: string;
  distanceKm: number;
  issuedAtMs: number;
  startMs: number;
  endMs: number;
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

function unusable(): Error {
  return new Error(NEA_FORECAST_UNUSABLE_MESSAGE);
}

/** One line of 1 to 60 characters, or `undefined`. */
function shortText(value: unknown): string | undefined {
  const text = singleLineText(value);
  return text !== undefined && text.length <= NEA_FORECAST_MAX_TEXT_LENGTH ? text : undefined;
}

/** The issue with the newest `timestamp`, then the newest `update_timestamp` (an unreadable one loses the tie). */
function newestIssue(items: readonly unknown[]): { item: Record<string, unknown>; issuedAtMs: number } {
  let best: { item: Record<string, unknown>; issuedAtMs: number; updatedAtMs: number } | undefined;
  for (const item of items) {
    const issuedAtMs = isRecord(item) ? instantMs(item.timestamp) : undefined;
    // It could be the newest one, and an older issue must not stand in for it (G349).
    if (!isRecord(item) || issuedAtMs === undefined) throw unusable();
    const updatedAtMs = instantMs(item.update_timestamp) ?? Number.NEGATIVE_INFINITY;
    if (
      best === undefined ||
      issuedAtMs > best.issuedAtMs ||
      (issuedAtMs === best.issuedAtMs && updatedAtMs > best.updatedAtMs)
    ) {
      best = { item, issuedAtMs, updatedAtMs };
    }
  }
  if (best === undefined) throw unusable();
  return best;
}

/**
 * Parse the v1 file by field name. It has no `code`/`data` envelope. Throws on a body that is not the file
 * (`''`, `{}` and `[]` included), a list over the cap, an issue with no readable stamp, a newest issue with no
 * readable period, an area with no readable name or position, a forecast for an area with no position, and
 * no area with a word. The first entry of a repeated name is used.
 */
export function parseNeaTwoHourForecast(body: unknown): NeaTwoHourForecast {
  if (!isRecord(body)) throw unusable();
  const metadata = boundedList(body.area_metadata);
  const items = boundedList(body.items);

  const { item, issuedAtMs } = newestIssue(items);
  const period = item.valid_period;
  const startMs = isRecord(period) ? instantMs(period.start) : undefined;
  const endMs = isRecord(period) ? instantMs(period.end) : undefined;
  if (startMs === undefined || endMs === undefined) throw unusable();
  const forecasts = boundedList(item.forecasts);

  // Keyed by the name as published, which is what joins the two lists.
  const areas = new Map<string, NeaForecastArea>();
  for (const entry of metadata) {
    const rawName = isRecord(entry) ? entry.name : undefined;
    const name = shortText(rawName);
    const where = isRecord(entry) ? coordinates(entry.label_location) : undefined;
    // An area that cannot be placed could be the nearest one (G349).
    if (typeof rawName !== 'string' || name === undefined || where === undefined) throw unusable();
    if (!areas.has(rawName)) areas.set(rawName, { name, ...where });
  }

  const joined = new Set<string>();
  for (const entry of forecasts) {
    // A row with no readable area name leaves its area without a word.
    if (!isRecord(entry) || typeof entry.area !== 'string' || singleLineText(entry.area) === undefined) continue;
    const area = areas.get(entry.area);
    if (area === undefined) throw unusable();
    if (joined.has(entry.area)) continue;
    joined.add(entry.area);
    const word = shortText(entry.forecast);
    if (word !== undefined) area.word = word;
  }

  const list = [...areas.values()];
  if (!list.some((area) => area.word !== undefined)) throw unusable();
  return { issuedAtMs, startMs, endMs, areas: list };
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

/** True while the period may be shown: it has not ended, it starts at most 30 minutes ahead, and its length is plausible. */
function isShowable(file: NeaTwoHourForecast, nowMs: number): boolean {
  const lengthMs = file.endMs - file.startMs;
  return (
    Number.isFinite(nowMs) &&
    file.endMs > nowMs &&
    file.startMs - nowMs <= NEA_FORECAST_MAX_LEAD_MS &&
    lengthMs > 0 &&
    lengthMs <= NEA_FORECAST_MAX_PERIOD_MS &&
    file.issuedAtMs - nowMs <= NEA_FUTURE_SKEW_MS
  );
}

/**
 * The forecast to show at a point, or `null`: the area with the nearest reference point, within
 * `NEA_FORECAST_RADIUS_KM`. Equal distances go by name, so the input order changes nothing. When that one area
 * has no word the answer is `null`; the next area is never taken in its place.
 */
export function selectNeaTwoHourForecast(
  file: NeaTwoHourForecast,
  latitude: number,
  longitude: number,
  nowMs: number
): SelectedNeaForecast | null {
  if (!isShowable(file, nowMs)) return null;

  let best: { area: NeaForecastArea; distanceKm: number } | undefined;
  for (const area of file.areas) {
    const distanceKm = calculateDistance(latitude, longitude, area.latitude, area.longitude);
    if (!Number.isFinite(distanceKm)) return null;
    if (
      best === undefined ||
      distanceKm < best.distanceKm ||
      (distanceKm === best.distanceKm && area.name < best.area.name)
    ) {
      best = { area, distanceKm };
    }
  }
  if (best === undefined || best.distanceKm > NEA_FORECAST_RADIUS_KM || best.area.word === undefined) return null;

  return {
    area: best.area.name,
    word: best.area.word,
    distanceKm: best.distanceKm,
    issuedAtMs: file.issuedAtMs,
    startMs: file.startMs,
    endMs: file.endMs
  };
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

/**
 * The section text. Clock times only, never "now": the answer can leave some seconds after the choice (G385).
 * The area name and the word stand behind text of the server (G203), and each block is its own paragraph (G233).
 */
export function formatSingaporeForecastSection(
  selected: SelectedNeaForecast,
  prefs: UnitPreferences,
  nowMs: number
): string {
  const issuedOn = DateTime.fromMillis(selected.issuedAtMs, { zone: NEA_TIME_ZONE, locale: 'en-US' }).toFormat('yyyy-MM-dd');
  return [
    `## NEA two-hour forecast (Singapore): ${selected.area} area`,
    `**${clockText(selected.startMs, prefs)} to ${clockText(selected.endMs, prefs)}, Singapore time:** ${selected.word}`,
    `*NEA's own word for its named area with the nearest reference point, ${distanceText(selected.distanceKm, prefs)}. ` +
      `It is for that area, not for this exact point. Issued ${issuedOn} ${clockText(selected.issuedAtMs, prefs)}. ` +
      'It is separate from the forecast above, and the two can differ. It is not a warning service.*',
    neaLicenceLine('two-hour weather forecast', nowMs)
  ].join('\n\n');
}
