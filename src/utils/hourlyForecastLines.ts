/**
 * The hourly forecast's start row, its sea-level pressure trend and its poor-visibility line.
 *
 * Pure: no I/O, no logger, no clock read; the clock hour is an argument. Both limits are this server's own,
 * and the notes say so. Each is decided from the displayed value, so a number and its word cannot disagree.
 * A missing value or an unknown unit leaves the line out, and that says nothing about the weather.
 */

import type { UnitPreferences } from '../config/units.js';
import { finiteSampleAt } from './finiteSample.js';
import { isCalendarDate } from './noaaForecastPeriod.js';
import { distanceLabel, formatPressureFromPa, pressureDisplayValue, visibilityDisplayValue } from './unitFormat.js';

/** The pressure trend compares the first row with the value this many hours later. */
const TREND_HOURS = 24;

/** A row gets a visibility line below this distance. */
const POOR_VISIBILITY_M = 5000;

const PRESSURE_NOTE =
  '*Falling or rising means a change of 3 hPa (0.09 inHg) or more, a limit set by this server. ' +
  'On high ground, sea-level pressure is a calculated value.*';

export const POOR_VISIBILITY_NOTE =
  '*Visibility is shown only below 5 km (3.1 mi), a limit set by this server. ' +
  'It can disagree with the Conditions line; both come from the forecast model.*';

/**
 * The first row at or after the running local hour (`YYYY-MM-DDTHH`, from `localHourOf`). 0 when the hour is
 * not known or every row has ended. An autumn day has one hour twice; this is the first of the two.
 */
export function firstHourIndex(times: readonly unknown[], clockHour: string | undefined): number {
  if (clockHour === undefined) return 0;
  const index = times.findIndex((time) => typeof time === 'string' && time.slice(0, 13) >= clockHour);
  return Math.max(0, index);
}

/**
 * The pressure line and its note, or `''`. `series` is `pressure_msl`: hPa in every unit setting. The end row
 * must stand 24 hours after the first on the answer's own clock, so a list with an hour missing has no line.
 */
export function pressureTrendLines(
  times: readonly unknown[],
  series: (number | null)[] | undefined,
  start: number,
  prefs: UnitPreferences
): string {
  const first = finiteSampleAt(series, start);
  const last = finiteSampleAt(series, start + TREND_HOURS);
  if (first === undefined || last === undefined) return '';
  const [from, to] = [times[start], times[start + TREND_HOURS]];
  // `Date.parse` reads 31 November as 1 December.
  if (!isCalendarDate(from) || !isCalendarDate(to)) return '';
  const hoursApart = (Date.parse(`${to}Z`) - Date.parse(`${from}Z`)) / 3_600_000;
  if (hoursApart !== TREND_HOURS) return '';

  // Whole display steps: 29.71 - 29.62 is 0.0899...
  const change = pressureDisplayValue(last * 100, prefs) - pressureDisplayValue(first * 100, prefs);
  const isTrend = prefs.pressure === 'hPa' ? Math.abs(Math.round(change)) >= 3 : Math.abs(Math.round(change * 100)) >= 9;
  const word = !isTrend ? 'little change' : change < 0 ? 'falling' : 'rising';
  return (
    `**Sea-Level Pressure:** ${formatPressureFromPa(first * 100, prefs)} at the start, ` +
    `${formatPressureFromPa(last * 100, prefs)} after ${TREND_HOURS} hours (${word})\n\n${PRESSURE_NOTE}\n\n`
  );
}

/** One row's visibility line, or `''`. `unit` is the answer's own `hourly_units.visibility`: `m` or `ft`. */
export function poorVisibilityLine(raw: number | undefined, unit: unknown, prefs: UnitPreferences): string {
  if (raw === undefined || !Number.isFinite(raw) || raw < 0) return '';
  if (unit !== 'm' && unit !== 'ft') return '';
  const shown = visibilityDisplayValue(unit === 'm' ? raw : raw * 0.3048, prefs);
  if (shown >= visibilityDisplayValue(POOR_VISIBILITY_M, prefs)) return '';
  const text = shown === 0 ? 'less than 0.1' : shown.toFixed(1);
  return `**Visibility:** ${text} ${distanceLabel(prefs)}\n`;
}
