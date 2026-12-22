/**
 * How much snow was on the ground on past days: one header line for a range, and one line for a day.
 *
 * Pure: no I/O, no logger, no clock. The 10 m limit, the units and the rounding come from
 * `snowAndFreezingLevel.ts`. "No value" is never "none": the archive has no depth before 1950, and none at some
 * points at sea.
 */

import type { UnitPreferences } from '../config/units.js';
import { displayValue } from './displayBanding.js';
import { finiteSampleAt } from './finiteSample.js';
import { formatSnowDepthRange, isPermanentIce, metresPerUnit, snowDepthInUnit } from './snowAndFreezingLevel.js';

type Series = (number | null)[] | undefined;

/** One decimal, as the row prints it. The header says "none" by the same number. */
function shownDepth(depthM: number, prefs: UnitPreferences): number {
  return displayValue(snowDepthInUnit(depthM, prefs), 1);
}

/**
 * The header line, or `''` for a series that is absent or has an unknown unit.
 *
 * @param count How many days or hours the answer lists; a value missing from the series counts as missing.
 */
export function pastSnowDepthHeader(
  series: Series,
  unit: string | undefined,
  count: number,
  noun: 'days' | 'hours',
  prefs: UnitPreferences
): string {
  if (!Array.isArray(series)) return '';
  const line = (text: string): string => `**Snow on the ground:** ${text}\n`;

  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    const value = finiteSampleAt(series, i);
    if (value !== undefined) values.push(value);
  }
  if (values.length === 0) return line('no value for these dates');

  const factor = metresPerUnit(unit);
  if (factor === undefined) return '';
  // The archive can turn from snow to ice within a range: Zermatt goes from 1.08 m to 33.33 m on 9 January 2025.
  const depths = values.map((value) => value * factor).filter((depth) => !isPermanentIce(depth));
  const iced = values.length - depths.length;
  const gaps =
    values.length < count ? `; ${values.length} of ${count} ${noun} ${values.length === 1 ? 'has' : 'have'} a value` : '';

  if (depths.length === 0) {
    return line(`10 m (33 ft) or more in the model, as on permanent ice; not shown as a depth${gaps}`);
  }
  const leftOut =
    iced > 0 ? `; left out: ${iced} of ${count} ${noun} with 10 m (33 ft) or more in the model, as on permanent ice` : '';
  const low = Math.min(...depths);
  const high = Math.max(...depths);
  const range = shownDepth(high, prefs) > 0 ? formatSnowDepthRange(low, high, prefs) : undefined;
  return range === undefined
    ? line(`none${gaps} (model value for the grid cell)${leftOut}`)
    : line(`${range}${gaps} (model value for the grid cell, not a measured depth)${leftOut}`);
}

/** The line of one day, or `''` for no value, no snow, permanent ice or an unknown unit. */
export function pastSnowDepthRow(value: number | undefined, unit: string | undefined, prefs: UnitPreferences): string {
  const factor = metresPerUnit(unit);
  if (value === undefined || factor === undefined || isPermanentIce(value * factor)) return '';
  const shown = shownDepth(value * factor, prefs);
  return shown > 0 ? `- **Snow on Ground:** ${shown.toFixed(1)} ${prefs.precipitation === 'mm' ? 'cm' : 'in'}\n` : '';
}
