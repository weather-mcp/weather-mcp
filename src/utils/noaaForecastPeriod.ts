/**
 * What can be read in the entries of an NWS forecast.
 *
 * The NWS types promise more than an answer may hold, so the service and the renderer ask here
 * before they count an entry as a forecast. Pure, zero I/O.
 */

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

/** True when the start time of the entry is a time. */
export function hasPeriodStart(period: ForecastPeriod): boolean {
  return hasText(period.startTime) && !Number.isNaN(Date.parse(period.startTime));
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
