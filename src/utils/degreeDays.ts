/**
 * Heating and cooling degree days for get_historical_weather (pure, zero I/O).
 *
 * Per day: mean = (high + low) / 2; heating += max(0, base - mean);
 * cooling += max(0, mean - base). Totals accumulate unrounded and are rounded
 * once, at render, through `displayValue`. The base is never converted between
 * units: 65 degF and 18 degC are each the base of their own system.
 *
 * Input temperatures arrive already in the caller's unit. A day with a missing
 * or non-finite high or low is excluded from the totals but still counts in
 * the day total, and so is a day whose mean overflows. The guard is finite-ness, never truthiness: 0 is a real
 * temperature (G56).
 */
import { displayValue } from './displayBanding.js';
import { finiteOrNull } from './finiteSample.js';

/** Degree-day base per unit system. */
export const DEGREE_DAY_BASE: { readonly F: 65; readonly C: 18 } = { F: 65, C: 18 };

/** A local date needs this many distinct hour stamps, each with a finite sample, and no repeated stamp. */
export const HOURS_PER_COMPLETE_DAY = 24;

export interface DegreeDayInput {
  max: number | null | undefined;
  min: number | null | undefined;
}

export interface DegreeDayResult {
  heating: number;
  cooling: number;
  usedDays: number;
  totalDays: number;
}

function isUsable(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value);
}

/** Unrounded heating and cooling totals over the usable days. */
export function computeDegreeDays(days: readonly DegreeDayInput[], base: number): DegreeDayResult {
  let heating = 0;
  let cooling = 0;
  let usedDays = 0;
  for (const day of days) {
    if (!isUsable(day.max) || !isUsable(day.min)) {
      continue;
    }
    const mean = finiteOrNull((day.max + day.min) / 2);
    if (mean === null) {
      continue;
    }
    heating += Math.max(0, base - mean);
    cooling += Math.max(0, mean - base);
    usedDays += 1;
  }
  return { heating, cooling, usedDays, totalDays: days.length };
}

/**
 * Hourly wall-clock samples to one {max, min} per local date, in order of first
 * appearance. Dates are taken by string slice, never by `new Date` (G162). A
 * date is complete only with 24 distinct hour stamps that each carry a finite
 * sample and no stamp repeated (a repeat, even with a null sample, makes the
 * date incomplete): otherwise {null, null}.
 *
 * `hoursOfDate` gives the real number of hours of a date, for a day when the clocks
 * change. The stamps then carry their offset, so that the two 1 AM hours differ.
 */
export function dailyExtremesFromHourly(
  time: readonly string[] | undefined,
  temps: readonly (number | null)[] | undefined,
  hoursOfDate?: (date: string) => number
): DegreeDayInput[] {
  if (!time) {
    return [];
  }
  const byDate = new Map<string, { samples: number[]; stamps: Set<string>; repeated: boolean }>();
  for (let i = 0; i < time.length; i++) {
    const stamp = time[i];
    if (typeof stamp !== 'string') {
      continue;
    }
    const date = stamp.slice(0, 10);
    let day = byDate.get(date);
    if (!day) {
      day = { samples: [], stamps: new Set<string>(), repeated: false };
      byDate.set(date, day);
    }
    if (day.stamps.has(stamp)) {
      day.repeated = true;
    }
    day.stamps.add(stamp);
    const value = temps?.[i];
    if (value != null && Number.isFinite(value)) {
      day.samples.push(value);
    }
  }
  const out: DegreeDayInput[] = [];
  for (const [date, day] of byDate) {
    const hours = hoursOfDate ? hoursOfDate(date) : HOURS_PER_COMPLETE_DAY;
    if (day.repeated || day.samples.length < hours) {
      out.push({ max: null, min: null });
    } else {
      out.push({ max: Math.max(...day.samples), min: Math.min(...day.samples) });
    }
  }
  return out;
}

/**
 * The whole header line with its trailing newline, or null when no day was
 * usable. Each total is rounded once here.
 */
export function formatDegreeDaysLine(result: DegreeDayResult, unit: 'F' | 'C'): string | null {
  if (
    result.usedDays === 0 ||
    finiteOrNull(result.heating) === null ||
    finiteOrNull(result.cooling) === null
  ) {
    return null;
  }
  const label = `°${unit}`;
  const base = DEGREE_DAY_BASE[unit];
  const heating = displayValue(result.heating, 0).toFixed(0);
  const cooling = displayValue(result.cooling, 0).toFixed(0);
  const noun = result.totalDays === 1 ? 'day' : 'days';
  const span = result.usedDays === result.totalDays
    ? `${result.totalDays} ${noun}`
    : `${result.usedDays} of ${result.totalDays} ${noun}`;
  return `**Degree days (base ${base}${label}, from daily high and low):** ${heating} heating · ${cooling} cooling over ${span}\n`;
}
