/**
 * Measured rain at the Environment Agency's rain gauges in England: the pure layer. No I/O and no clock of its own.
 *
 * `src/services/eaRainfall.ts` fetches the national gauge list and the readings of one gauge; this module owns the
 * limits, reads both bodies, chooses the gauges to try, adds up the last 24 hours and writes the section text;
 * `src/handlers/eaRainSection.ts` decides whether there is a section.
 *
 * **What is not trusted.** A gauge has sent 20,000,000 mm for a quarter-hour, and others send nothing for days. So one
 * impossible value refuses the whole gauge, a quarter-hour that was not sent is never counted as dry, and a gauge needs
 * 87 of its 96 quarter-hours.
 *
 * **A gauge is its `notation`.** `stationReference` is not unique: `E7190` names three stations, one of them 280 km
 * from the others. The readings must name the measure that was asked, so rain of another gauge is never shown.
 *
 * **The window** is 24 hours up to the newest reading, not up to now and not a calendar day. The Agency does not say
 * whether a time marks the start or the end of its quarter-hour, so the text says "about".
 */

import type { UnitPreferences } from '../config/units.js';
import type { EARainReadingItem, EARainStationItem } from '../types/environmentAgency.js';
import { capInstantMs } from './capTime.js';
import { calculateDistance } from './distance.js';
import { isCalendarDate } from './noaaForecastPeriod.js';
import { amountText, longDate } from './stationHistoryText.js';

/** A gauge farther away than this is not used, km. */
export const EA_RAIN_RADIUS_KM = 10;
/** Gauges asked for one answer, nearest first. */
export const EA_RAIN_MAX_TRIES = 3;
/** The quarter-hours of 24 hours, and how many of them must have a value (90 %). */
export const EA_RAIN_WINDOW_READINGS = 96;
export const EA_RAIN_MIN_READINGS = 87;
/** The newest reading may be this old at most, and this far ahead of the clock. */
export const EA_RAIN_MAX_AGE_MS = 6 * 3_600_000;
export const EA_RAIN_MAX_AHEAD_MS = 5 * 60_000;
/** The most rain of one quarter-hour that is believed, mm. A limit of this project, far above any reading seen. */
export const EA_RAIN_MAX_QUARTER_HOUR_MM = 60;
/** How far back the readings are asked for: 24 hours before a reading that is up to 6 hours old. */
export const EA_RAIN_LOOKBACK_MS = 30 * 3_600_000;
/** More stations than this in the list, or this many rows for one gauge, is not a usable answer (G8, G208). */
export const EA_RAIN_MAX_STATIONS = 5_000;
export const EA_RAIN_MAX_ROWS = 500;

/** The thrown text for a 200 answer that cannot be used. */
export const EA_RAIN_UNUSABLE_MESSAGE = 'Environment Agency rainfall response is not usable';

const QUARTER_HOUR_MS = 15 * 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A gauge number that is safe in a path, in a cache key and in the text. */
const GAUGE_REF = /^[A-Za-z0-9_-]{1,40}$/;

/** The plain measure: totals of 15 minutes from a tipping bucket. The other kinds count in another way. */
const PLAIN_MEASURE = '-rainfall-tipping_bucket_raingauge-t-15_min-mm';

/** A rain gauge of the national list with one plain measure. */
export interface EaRainStation {
  /** The station's `notation`. */
  ref: string;
  latitude: number;
  longitude: number;
  /** The `@id` of the plain measure, which every reading must name. */
  measureId: string;
}

export interface NearRainGauge extends EaRainStation {
  distanceKm: number;
}

/** One row: `null` is a value that was not sent, `'unreadable'` one that is not a number. */
export interface EaRainReading {
  timeMs: number;
  value: number | null | 'unreadable';
}

/** The rain of the 24 hours that end at the newest reading. */
export interface EaRainDay {
  /** Not rounded. */
  totalMm: number;
  /** Quarter-hours with a value, of 96. */
  readings: number;
  newestMs: number;
}

/** Whether an amount can be right. One that was not sent can. */
const isPossibleAmount = (value: EaRainReading['value']): value is number | null =>
  value === null || (value !== 'unreadable' && value >= 0 && value <= EA_RAIN_MAX_QUARTER_HOUR_MM);

/** Whether a gauge number can be asked for. */
export function isEaRainRef(ref: string): boolean {
  return GAUGE_REF.test(ref);
}

/**
 * The box around England that decides whether the Agency is asked at all. A request filter and never a claim (G53).
 * Its west edge is 5.8° W and not 6.6° W: that keeps Dublin and Belfast out, and every gauge is east of 5.6° W.
 */
export function isInEaRainBox(latitude: number, longitude: number): boolean {
  return latitude >= 49.8 && latitude <= 56.0 && longitude >= -5.8 && longitude <= 2.0;
}

/** True when the range includes `today` or the day before it. All three are `YYYY-MM-DD`; false when one is no date. */
export function rangeReachesYesterday(startDate: string, endDate: string, today: string): boolean {
  if (![startDate, endDate, today].every((date) => date.length === 10 && isCalendarDate(date))) {
    return false;
  }
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
  return startDate <= today && endDate >= yesterday && startDate <= endDate;
}

function itemsOf(body: unknown): unknown[] {
  const items: unknown = typeof body === 'object' && body !== null ? (body as { items?: unknown }).items : undefined;
  if (!Array.isArray(items)) {
    throw new Error(EA_RAIN_UNUSABLE_MESSAGE);
  }
  return items;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const inRange = (value: unknown, limit: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit;

function readStation(item: unknown): EaRainStation | null {
  if (!isObject(item)) {
    return null;
  }
  const { notation: ref, lat, long, measures } = item as EARainStationItem;
  if (typeof ref !== 'string' || !isEaRainRef(ref) || !inRange(lat, 90) || !inRange(long, 180)) {
    return null;
  }
  const list: unknown[] = Array.isArray(measures) ? measures : [measures];
  const plain = list.filter((measure): measure is Record<string, unknown> & { '@id': string } => {
    if (!isObject(measure)) return false;
    const id = measure['@id'];
    return typeof id === 'string' && id.endsWith(`/measures/${ref}${PLAIN_MEASURE}`);
  });
  if (plain.length !== 1 || plain[0].unitName !== 'mm' || plain[0].period !== 900) {
    return null;
  }
  return { ref, latitude: lat, longitude: long, measureId: plain[0]['@id'] };
}

/**
 * The gauges of the national list that have a position and one plain measure. Throws when there is no list, when it is
 * over the limit, or when no gauge can be read, an empty list included: England is never without rain gauges.
 */
export function parseEaRainStations(body: unknown): EaRainStation[] {
  const items = itemsOf(body);
  if (items.length > EA_RAIN_MAX_STATIONS) {
    throw new Error(EA_RAIN_UNUSABLE_MESSAGE);
  }
  const stations = items.map(readStation).filter((station): station is EaRainStation => station !== null);
  const seen = new Map<string, number>();
  for (const { ref } of stations) {
    seen.set(ref, (seen.get(ref) ?? 0) + 1);
  }
  // Two rows with one number: which place the readings are from is not known.
  const usable = stations.filter(({ ref }) => seen.get(ref) === 1);
  if (usable.length === 0) {
    throw new Error(EA_RAIN_UNUSABLE_MESSAGE);
  }
  return usable;
}

/** The gauges to try, nearest first: at most 3, within 10 km. */
export function nearestRainGauges(
  stations: readonly EaRainStation[],
  latitude: number,
  longitude: number
): NearRainGauge[] {
  return stations
    .map((station) => ({
      ...station,
      distanceKm: calculateDistance(latitude, longitude, station.latitude, station.longitude)
    }))
    .filter(({ distanceKm }) => distanceKm <= EA_RAIN_RADIUS_KM)
    .sort((a, b) => a.distanceKm - b.distanceKm || (a.ref < b.ref ? -1 : 1))
    .slice(0, EA_RAIN_MAX_TRIES);
}

/**
 * The query for one gauge's readings. The start is a whole hour, so that calls near each other share one address
 * at the Agency's cache.
 */
export function eaRainReadingParams(nowMs: number): Record<string, unknown> {
  const since = Math.floor((nowMs - EA_RAIN_LOOKBACK_MS) / HOUR_MS) * HOUR_MS;
  return {
    parameter: 'rainfall',
    since: `${new Date(since).toISOString().slice(0, 19)}Z`,
    _limit: EA_RAIN_MAX_ROWS
  };
}

/**
 * The rows of one gauge, in the order sent. An empty list is a silent gauge and a good answer. Throws when there is no
 * list, when it can be cut (500 rows), when a row is not of `measureId`, or when a non-empty list has no row with a time
 * and an amount that is a number or was not sent.
 *
 * A row whose time cannot be read is left out, but its amount is looked at first: an impossible one refuses the gauge
 * here, because `rainInLastDay` would never see it.
 */
export function parseEaRainReadings(body: unknown, measureId: string): EaRainReading[] {
  const items = itemsOf(body);
  if (items.length >= EA_RAIN_MAX_ROWS) {
    throw new Error(EA_RAIN_UNUSABLE_MESSAGE);
  }
  const rows: EaRainReading[] = [];
  for (const item of items) {
    const { measure, dateTime, value } = (isObject(item) ? item : {}) as EARainReadingItem;
    if (measure !== measureId) {
      throw new Error(EA_RAIN_UNUSABLE_MESSAGE);
    }
    const timeMs = capInstantMs(dateTime);
    const amount = value == null ? null : typeof value === 'number' ? value : 'unreadable';
    if (timeMs !== undefined) {
      rows.push({ timeMs, value: amount });
    } else if (!isPossibleAmount(amount)) {
      throw new Error(EA_RAIN_UNUSABLE_MESSAGE);
    }
  }
  if (items.length > 0 && rows.every((row) => row.value === 'unreadable')) {
    throw new Error(EA_RAIN_UNUSABLE_MESSAGE);
  }
  return rows;
}

/**
 * The rain of the 24 hours up to the newest reading, or `null` when the gauge cannot be used: a time that is not on a
 * quarter-hour, two different values for one time or a value that cannot be right (each anywhere in the rows, because
 * then its other values cannot be trusted), a newest reading that is too old or ahead of the clock, or fewer than 87 of
 * the 96 quarter-hours. The quarter-hours are counted by their time, never by row (G302).
 */
export function rainInLastDay(rows: readonly EaRainReading[], nowMs: number): EaRainDay | null {
  const byTime = new Map<number, number>();
  for (const { timeMs, value } of rows) {
    if (timeMs % QUARTER_HOUR_MS !== 0) return null;
    if (!isPossibleAmount(value)) return null;
    if (value === null) continue;
    const other = byTime.get(timeMs);
    if (other !== undefined && other !== value) return null;
    byTime.set(timeMs, value);
  }

  // A loop and not `Math.max(...)`: an empty map gives no newest time.
  let newestMs = -Infinity;
  for (const timeMs of byTime.keys()) {
    if (timeMs > newestMs) newestMs = timeMs;
  }
  if (nowMs - newestMs > EA_RAIN_MAX_AGE_MS || newestMs - nowMs > EA_RAIN_MAX_AHEAD_MS) return null;

  let totalMm = 0;
  let readings = 0;
  for (let step = 0; step < EA_RAIN_WINDOW_READINGS; step += 1) {
    const value = byTime.get(newestMs - step * QUARTER_HOUR_MS);
    if (value !== undefined) {
      totalMm += value;
      readings += 1;
    }
  }
  return readings >= EA_RAIN_MIN_READINGS ? { totalMm, readings, newestMs } : null;
}

/**
 * The section, without a leading or trailing line break. The time is UTC on the 24-hour clock whatever the settings
 * (G365), and there is no "now" and no age in the text. With readings missing the total is a lower limit: `at least`,
 * and never `at least <0.1 mm`, which would say two things.
 */
export function formatEaRainSection(day: EaRainDay, gauge: NearRainGauge, prefs: UnitPreferences): string {
  const complete = day.readings === EA_RAIN_WINDOW_READINGS;
  const amount = amountText(day.totalMm, prefs);
  const total = complete ? amount : `at least ${amount.startsWith('<') ? amountText(0, prefs) : amount}`;
  const end = new Date(day.newestMs).toISOString();
  const distance = `${gauge.distanceKm.toFixed(1)} km (${(gauge.distanceKm * 0.621371).toFixed(1)} mi)`;
  return [
    '## Measured rain nearby (Environment Agency, England)',
    '',
    `- **24 hours to about ${end.slice(11, 16)} UTC on ${longDate(end.slice(0, 10))}:** ${total} at rain gauge ` +
      `${gauge.ref}, ${distance} away`,
    `- **Readings:** ${day.readings} of ${EA_RAIN_WINDOW_READINGS} quarter-hours` +
      (complete ? '' : '. A missing one is not counted as dry'),
    '',
    '*This is not the total for the dates asked for. This gauge measures rain over a rolling 24 hours. The model reports hourly values or daily summaries for a grid ' +
      'cell. The periods and amounts can differ. Rain can differ greatly over a few kilometres. A blocked or frozen ' +
      'gauge can read too low or zero, and snow is not measured well.*',
    '*This uses Environment Agency rainfall data from the real-time data API (Beta). Open Government Licence v3.0.*'
  ].join('\n');
}
