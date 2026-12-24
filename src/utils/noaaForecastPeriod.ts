/**
 * What can be read in the entries of an NWS forecast.
 *
 * The NWS types promise more than an answer may hold, so the service and the renderer ask here
 * before they count an entry as a forecast. Pure, zero I/O.
 */

import { DateTime } from 'luxon';
import type { ForecastPeriod } from '../types/noaa.js';

/** A string with something in it. */
export function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** A forecast entry whose fields can be read at all. */
export function isPeriodObject(value: unknown): value is ForecastPeriod {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A temperature that can be printed: finite, with its unit (G242). */
export function hasReadableTemperature(period: ForecastPeriod): boolean {
  return Number.isFinite(period.temperature) && (period.temperatureUnit === 'F' || period.temperatureUnit === 'C');
}

/** The fields that only some views of a forecast print. */
export interface PeriodView {
  /** The long text: daily, except at `detail: "summary"`. */
  prose: boolean;
  rainChance: boolean;
}

/**
 * True when the entry holds at least one value to print, in the given view or, without one, in any.
 * A name or a time is not a value.
 */
export function hasPeriodValue(value: unknown, view: PeriodView = { prose: true, rainChance: true }): boolean {
  return (
    isPeriodObject(value) &&
    (hasReadableTemperature(value) ||
      hasText(value.windSpeed) ||
      hasText(value.shortForecast) ||
      (view.prose && hasText(value.detailedForecast)) ||
      (view.rainChance && Number.isFinite(value.probabilityOfPrecipitation?.value)) ||
      Number.isFinite(value.relativeHumidity?.value))
  );
}

/**
 * True for an ISO date, or date and time, that the calendar has. `Date.parse` reads 30 February as
 * 2 March, and Luxon reads "12:30" as today at 12:30, so the form is checked first and Luxon decides.
 */
export function isCalendarDate(value: unknown): value is string {
  return hasText(value) && /^\d{4}-\d{2}-\d{2}(T|$)/.test(value) && DateTime.fromISO(value).isValid;
}

/** True when the start time of the entry is a time. */
export function hasPeriodStart(period: ForecastPeriod): boolean {
  return isCalendarDate(period.startTime);
}

/**
 * The entry with '' for a start or end time that is no date, so that nothing after it can throw on
 * the value or make up a date from it. The same object when both can be read.
 */
export function withReadableTimes(entry: unknown): unknown {
  if (!isPeriodObject(entry)) {
    return entry;
  }
  const startTime = isCalendarDate(entry.startTime) ? entry.startTime : '';
  const endTime = isCalendarDate(entry.endTime) ? entry.endTime : '';
  return startTime === entry.startTime && endTime === entry.endTime ? entry : { ...entry, startTime, endTime };
}

/**
 * The entries to show, in order: the first `limit` objects, less those with neither a value nor a
 * heading. `leftOut` counts what was passed over on the way, entries that are no object included.
 */
export function selectPeriods(entries: readonly unknown[], limit: number): { shown: ForecastPeriod[]; leftOut: number } {
  const shown: ForecastPeriod[] = [];
  let leftOut = 0;
  let objects = 0;
  for (const entry of entries) {
    if (objects >= limit) {
      break;
    }
    if (!isPeriodObject(entry)) {
      leftOut++;
      continue;
    }
    objects++;
    if (hasPeriodValue(entry) || hasText(entry.name) || hasPeriodStart(entry)) {
      shown.push(entry);
    } else {
      leftOut++;
    }
  }
  return { shown, leftOut };
}
