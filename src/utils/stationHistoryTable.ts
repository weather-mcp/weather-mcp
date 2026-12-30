/**
 * The shared pure half of the measured station history sections of `get_historical_weather` for Germany,
 * Austria, Belgium, Czechia, Finland, Denmark with Greenland, Slovenia, Estonia, Canada and Japan: the limits, the days, the coverage and the text. No I/O and no clock: the caller passes
 * `nowMs`. The readers and the runner (`src/handlers/stationHistorySection.ts`) import from here, never
 * the reverse. Sweden and Switzerland have modules of their own (`smhiObserved.ts`, `meteoSwissObserved.ts`).
 *
 * Posture (G162, G203, G233, G262, G272, G274, G281):
 * - A station is used only within 25 km of the point and within 200 m of the elevation in the main answer.
 *   Both limits stand before any cut to the nearest few, or a summit would use up a try.
 * - A day is a whole number of UTC days, rebuilt from its parts. A date that does not exist is no date.
 * - The due day decides only what counts against the coverage. A value that is there is always shown.
 * - A day with no value reads `no value`, never 0. A `trace` is a value: it counts as one, reads as the
 *   word and never as 0.0. Its raw amount can be above 0 (Belgium) and is in the total.
 * - A value that the source estimated has `†` behind it, and so has every total or extreme that uses one.
 * - Every station name is upstream text. It follows a server-owned label and goes through `singleLineText`.
 */

import type { UnitPreferences } from '../config/units.js';
import { expectedDates } from './acisObserved.js';
import { calculateDistance } from './distance.js';
import { isWithinElevationLimit } from './elevationLimit.js';
import { amountText, monthDayOf, printsAsZero } from './stationHistoryText.js';
import { formatDistanceFromKm, formatElevationFromM, formatTemperatureFromC } from './unitFormat.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/** A station is used only within this distance of the point (inclusive). */
export const STATION_HISTORY_RADIUS_KM = 25;
/** A station is used only when its elevation is within this many metres of the point's (inclusive). */
export const STATION_HISTORY_ELEVATION_LIMIT_M = 200;
/** A station qualifies when its values reach this share of the due days. */
export const STATION_HISTORY_MIN_COVERAGE = 0.8;
/** Daily rows render up to this many requested days; above it only the totals do. */
export const STATION_HISTORY_MAX_ROWS_SHOWN = 31;
/** The earliest day kept from a file: the tool's own floor. */
export const STATION_HISTORY_FIRST_DAY = '1940-01-01';
/** Two places of one station at least this far apart are a move. */
export const STATION_HISTORY_MOVED_KM = 0.5;

const TEMPERATURE_RANGE_C = { min: -70, max: 50 } as const;
const PRECIPITATION_RANGE_MM = { min: 0, max: 500 } as const;
const DAY_MS = 86_400_000;

export type StationHistoryProductName = 'temperature' | 'precip';

// ---------------------------------------------------------------------------
// Days
// ---------------------------------------------------------------------------

/** Whole UTC days since 1970-01-01 for a real calendar date, else undefined. It must print back the same (G272). */
export function calendarDay(year: number, month: number, date: number): number | undefined {
  const ms = Date.UTC(year, month - 1, date);
  if (!Number.isFinite(ms)) return undefined;
  const check = new Date(ms);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date) {
    return undefined;
  }
  return ms / DAY_MS;
}

/** `YYYY-MM-DD` as whole UTC days, else undefined. */
export function isoDayNumber(date: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : undefined;
}

/** Whole UTC days as `YYYY-MM-DD`. */
export function dayText(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** The UTC day of an instant. */
export function dayOfInstant(nowMs: number): number {
  if (!Number.isFinite(nowMs)) throw new Error('Invalid observed date range');
  return Math.floor(nowMs / DAY_MS);
}

/** The table's dates: the range through the earlier of its last day and yesterday, UTC. Empty means no request. */
export function stationHistoryTableDates(startDate: string, endDate: string, nowMs: number): string[] {
  const yesterday = dayText(dayOfInstant(nowMs) - 1);
  return expectedDates(startDate, endDate).filter((date) => date <= yesterday);
}

/** The last UTC date whose value is due: yesterday from `dueUtcHour` on, the day before until then. */
export function lastDueDate(nowMs: number, dueUtcHour: number): string {
  const today = dayOfInstant(nowMs);
  const hour = Math.floor((nowMs - today * DAY_MS) / 3_600_000);
  return dayText(today - (hour >= dueUtcHour ? 1 : 2));
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** One day of a station. `null` is no value. */
export interface StationHistoryDay {
  /** `YYYY-MM-DD`, the source's own date. */
  date: string;
  high: number | null;
  low: number | null;
  precipMm: number | null;
  /** There was precipitation, with an amount too small to give or to print. `precipMm` is then its raw amount, often 0. */
  trace: boolean;
  /** The source estimated the value and did not measure it, or it marks the value in another way that `estimatedNote` explains (Japan). */
  estimatedHigh?: boolean;
  estimatedLow?: boolean;
  estimatedPrecip?: boolean;
}

/** A pair of temperatures with the impossible ones dropped. A high below its low drops both. */
export function plausibleHighLow(
  high: number | undefined | null,
  low: number | undefined | null
): { high: number | null; low: number | null } {
  const kept = (value: number | undefined | null): number | null =>
    typeof value === 'number' && value >= TEMPERATURE_RANGE_C.min && value <= TEMPERATURE_RANGE_C.max ? value + 0 : null;
  const pair = { high: kept(high), low: kept(low) };
  return pair.high !== null && pair.low !== null && pair.high < pair.low ? { high: null, low: null } : pair;
}

/** An amount from 0 to 500 mm, else null. */
export function plausibleAmount(mm: number | undefined | null): number | null {
  return typeof mm === 'number' && mm >= PRECIPITATION_RANGE_MM.min && mm <= PRECIPITATION_RANGE_MM.max ? mm + 0 : null;
}

/**
 * True when the product's values reach the coverage: the high's for temperature, the amounts for precipitation.
 * Only due dates count against it. When no date is due yet, one value on a table date is enough.
 */
export function hasStationHistoryCoverage(
  days: readonly StationHistoryDay[],
  product: StationHistoryProductName,
  tableDates: readonly string[],
  lastDue: string
): boolean {
  const due = tableDates.filter((date) => date <= lastDue);
  const wanted = new Set(due.length > 0 ? due : tableDates);
  const count = days.filter((day) => wanted.has(day.date) && (product === 'temperature' ? day.high : day.precipMm) !== null).length;
  return count >= Math.max(1, Math.ceil(STATION_HISTORY_MIN_COVERAGE * due.length));
}

// ---------------------------------------------------------------------------
// Stations
// ---------------------------------------------------------------------------

/** The stations within the radius with their distance, nearest first, then by number. */
export function stationsInReach<S extends { stationId: string; latitude: number; longitude: number }>(
  stations: readonly S[],
  latitude: number,
  longitude: number
): Array<{ station: S; distanceKm: number }> {
  return stations
    .map((station) => ({
      station,
      distanceKm: calculateDistance(latitude, longitude, station.latitude, station.longitude)
    }))
    .filter(({ distanceKm }) => distanceKm <= STATION_HISTORY_RADIUS_KM)
    .sort(
      (a, b) =>
        a.distanceKm - b.distanceKm ||
        (a.station.stationId < b.station.stationId ? -1 : a.station.stationId > b.station.stationId ? 1 : 0)
    );
}

/** Whether a station's elevation is near enough to the point's. The limit itself passes. */
export function isNearElevation(stationElevationM: number, elevationM: number): boolean {
  return isWithinElevationLimit(stationElevationM, elevationM, STATION_HISTORY_ELEVATION_LIMIT_M);
}

// ---------------------------------------------------------------------------
// The section's text
// ---------------------------------------------------------------------------

/** One product's station and its days. The temperature product's station gives the high and the low. */
export interface StationHistoryProduct {
  stationId: string;
  /** Upstream text, or empty. */
  name: string;
  distanceKm: number;
  elevationM: number;
  /** The station stood at another place on some day with a value. The place above is its last one. */
  moved?: boolean;
  days: readonly StationHistoryDay[];
}

/** What the table prints, so that a country's notes speak of nothing else. */
export interface StationHistoryShown {
  /** `High and low`, `High` or `Low`; undefined when no temperature is shown. */
  temperatureLabel?: 'High and low' | 'High' | 'Low';
  /** The dates with a high or a low, ascending. */
  temperatureDates: readonly string[];
  /** The dates with an amount, traces included, ascending. Empty when no precipitation is shown. */
  precipDates: readonly string[];
}

/** A country's notes, one paragraph each, as plain sentences with no markup. */
export interface StationHistoryNotes {
  /** Which hours the values cover. */
  hours: readonly string[];
  /** What follows the trace line, such as a note on checking. */
  later: readonly string[];
}

export interface StationHistoryInput {
  /** The heading's text without its `## `. */
  heading: string;
  temperature?: StationHistoryProduct;
  precip?: StationHistoryProduct;
  /** The range through the earlier of its last day and yesterday. They are the M of "over N of M days". */
  tableDates: readonly string[];
  /** The length of the requested range, which decides table or sentence. */
  requestedDays: number;
  notes: (shown: StationHistoryShown) => StationHistoryNotes;
  /** What `trace` means at this source. Printed exactly when the word stands in the section. */
  traceNote: string;
  /** What `†` means at this source, for one that marks estimated values. Printed exactly when a `†` stands in the section. */
  estimatedNote?: string;
  /** The source and its licence, a whole sentence. */
  credit: string;
}

interface Reading {
  date: string;
  value: number;
  estimated: boolean;
}

/** The earlier day of a tie wins: the scan keeps the first. */
function extremeReading(list: readonly Reading[], warmer: boolean): Reading | undefined {
  let best: Reading | undefined;
  for (const reading of list) {
    if (best === undefined || (warmer ? reading.value > best.value : reading.value < best.value)) best = reading;
  }
  return best;
}

function nameOf(product: StationHistoryProduct): string {
  return singleLineText(product.name) ?? `station ${product.stationId}`;
}

function placeText(product: StationHistoryProduct, prefs: UnitPreferences): string {
  return `${nameOf(product)}, ${formatDistanceFromKm(product.distanceKm, prefs)} from the point, elevation ${formatElevationFromM(product.elevationM, prefs)}.`;
}

function isSamePlace(a: StationHistoryProduct, b: StationHistoryProduct): boolean {
  return a.stationId === b.stationId && a.distanceKm === b.distanceKm && a.elevationM === b.elevationM && a.name === b.name;
}

/**
 * The section with no blank line at either end, or `''` when no product has a value on a table date. A
 * column prints only when it has a value. Totals add raw millimetres and convert once; "warmest" and
 * "coldest" compare raw values. Every note is its own paragraph (G233).
 */
export function formatStationHistory(input: StationHistoryInput, prefs: UnitPreferences): string {
  const { tableDates } = input;
  const dates = new Set(tableDates);
  const onTable = (product: StationHistoryProduct | undefined): StationHistoryDay[] =>
    product ? product.days.filter((day) => dates.has(day.date)) : [];
  const readings = (
    list: readonly StationHistoryDay[],
    pick: (day: StationHistoryDay) => [value: number | null, estimated: boolean | undefined]
  ): Reading[] =>
    list.flatMap((day) => {
      const [value, estimated] = pick(day);
      return value === null ? [] : [{ date: day.date, value, estimated: estimated === true }];
    });
  const temperatureDays = onTable(input.temperature);
  const precipDays = onTable(input.precip);
  const highs = readings(temperatureDays, (day) => [day.high, day.estimatedHigh]);
  const lows = readings(temperatureDays, (day) => [day.low, day.estimatedLow]);
  const rains = readings(precipDays, (day) => [day.precipMm, day.estimatedPrecip]);
  const hasHigh = highs.length > 0;
  const hasLow = lows.length > 0;
  const hasPrecip = rains.length > 0;
  if (!hasHigh && !hasLow && !hasPrecip) return '';

  const temperature = hasHigh || hasLow ? input.temperature : undefined;
  const precip = hasPrecip ? input.precip : undefined;
  const temperatureLabel = hasHigh && hasLow ? 'High and low' : hasHigh ? 'High' : 'Low';
  const over = (count: number): string => (count < tableDates.length ? ` over ${count} of ${tableDates.length} days` : '');
  const lines: string[] = [`## ${input.heading}`, ''];
  const note = (text: string): void => {
    lines.push(`*${text}*`, '');
  };

  // Stations: one sentence for each product, or one for both at one place.
  const samePlace = temperature !== undefined && precip !== undefined && isSamePlace(temperature, precip);
  if (samePlace) {
    const label = hasHigh && hasLow ? 'High, low and precipitation' : `${temperatureLabel} and precipitation`;
    note(`${label}: ${placeText(temperature, prefs)}`);
  } else {
    note(
      [
        ...(temperature ? [`${temperatureLabel}: ${placeText(temperature, prefs)}`] : []),
        ...(precip ? [`Precipitation: ${placeText(precip, prefs)}`] : [])
      ].join(' ')
    );
  }
  const moved = new Set([temperature, precip].flatMap((product) => (product?.moved ? [nameOf(product)] : [])));
  if (moved.size > 0) {
    note(`Moved during this range: ${[...moved].join(' and ')}. The distance is for its last place.`);
  }

  let saysEstimated = false;
  const marked = (text: string, estimated: boolean | undefined): string => {
    if (estimated !== true) return text;
    saysEstimated = true;
    return `${text}†`;
  };

  // Table or sentence.
  let saysTrace = false;
  if (input.requestedDays <= STATION_HISTORY_MAX_ROWS_SHOWN) {
    const header = ['Date', ...(hasHigh ? ['High'] : []), ...(hasLow ? ['Low'] : []), ...(hasPrecip ? ['Precip'] : [])];
    lines.push(`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`);
    const temperatureByDate = new Map(temperatureDays.map((day) => [day.date, day]));
    const precipByDate = new Map(precipDays.map((day) => [day.date, day]));
    const degrees = (value: number | null | undefined, estimated: boolean | undefined): string =>
      value === null || value === undefined ? 'no value' : marked(formatTemperatureFromC(value, prefs), estimated);
    const amount = (day: StationHistoryDay | undefined): string => {
      if (day === undefined || day.precipMm === null) return 'no value';
      if (!day.trace) return marked(amountText(day.precipMm, prefs), day.estimatedPrecip);
      saysTrace = true;
      return marked('trace', day.estimatedPrecip);
    };
    for (const date of tableDates) {
      const temperatures = temperatureByDate.get(date);
      const cells = [
        date,
        ...(hasHigh ? [degrees(temperatures?.high, temperatures?.estimatedHigh)] : []),
        ...(hasLow ? [degrees(temperatures?.low, temperatures?.estimatedLow)] : []),
        ...(hasPrecip ? [amount(precipByDate.get(date))] : [])
      ];
      lines.push(`| ${cells.join(' | ')} |`);
    }
  } else {
    lines.push(`Daily rows are shown for ranges up to ${STATION_HISTORY_MAX_ROWS_SHOWN} days.`);
  }
  lines.push('');

  // Totals.
  const totals: string[] = [];
  if (hasPrecip) {
    const sum = rains.reduce((total, reading) => total + reading.value, 0);
    const amounts = precipDays.filter((day) => day.precipMm !== null);
    const onlyTraces =
      amounts.some((day) => day.trace) &&
      amounts.every((day) => day.trace || day.precipMm === 0) &&
      (sum === 0 || printsAsZero(sum, prefs));
    saysTrace ||= onlyTraces;
    const total = marked(onlyTraces ? 'trace' : amountText(sum, prefs), rains.some((reading) => reading.estimated));
    totals.push(`precipitation ${total}${over(rains.length)}`);
  }
  const warmest = extremeReading(highs, true);
  if (warmest) {
    totals.push(`warmest high ${marked(formatTemperatureFromC(warmest.value, prefs), warmest.estimated)} (${monthDayOf(warmest.date, tableDates)})${over(highs.length)}`);
  }
  const coldest = extremeReading(lows, false);
  if (coldest) {
    totals.push(`coldest low ${marked(formatTemperatureFromC(coldest.value, prefs), coldest.estimated)} (${monthDayOf(coldest.date, tableDates)})${over(lows.length)}`);
  }
  lines.push(`**Totals:** ${totals.join(' · ')}`, '');

  const notes = input.notes({
    ...(temperature ? { temperatureLabel } : {}),
    temperatureDates: temperatureDays.filter((day) => day.high !== null || day.low !== null).map((day) => day.date),
    precipDates: rains.map((reading) => reading.date)
  });
  notes.hours.forEach(note);
  if (saysTrace) note(input.traceNote);
  if (saysEstimated && input.estimatedNote !== undefined) note(input.estimatedNote);
  notes.later.forEach(note);
  note('The figures above this section come from a model for a grid cell, so the two can differ.');
  lines.push(`*${input.credit}*`);
  return lines.join('\n');
}
