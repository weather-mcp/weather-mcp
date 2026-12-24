/**
 * The wind text of an NWS forecast period, in the caller's wind unit.
 *
 * NWS sends the wind of a forecast as text, in one of four forms: `N mph`, `N to M mph`,
 * `N km/h` and `N to M km/h`. The unit follows the temperature setting that the request names, so
 * it can differ from the caller's wind unit. This module reads exactly those four forms and
 * converts each number. Any other text comes back untouched, with its own unit in it.
 *
 * Pure, zero I/O.
 */

import type { UnitPreferences } from '../config/units.js';
import { convertWindFromMps, windSpeedLabel } from './unitFormat.js';

/** The unit NWS wrote, when the text was converted out of it. */
export type NoaaWindUnit = 'mph' | 'km/h';

export interface NoaaWindText {
  text: string;
  /** The unit NWS sent when `text` was converted; `null` when `text` is as sent. */
  convertedFrom: NoaaWindUnit | null;
}

/** One number, or two joined by "to", then the unit. At most three digits each. */
const WIND_TEXT = /^(\d{1,3})(?: to (\d{1,3}))? (mph|km\/h)$/;

/** Miles per hour in one metre per second: the inverse of `mpsToMph`. */
const MPH_PER_MPS = 2.23694;
/** Kilometres per hour in one metre per second. */
const KMH_PER_MPS = 3.6;

/**
 * `text` in the caller's wind unit: one decimal for m/s, none for the other units. Two ends that
 * print the same become one number.
 */
export function noaaWindText(text: string, prefs: UnitPreferences): NoaaWindText {
  const match = WIND_TEXT.exec(text);
  if (match === null) {
    return { text, convertedFrom: null };
  }
  const low = match[1];
  const high = match[2] as string | undefined;
  const sent: NoaaWindUnit = match[3] === 'mph' ? 'mph' : 'km/h';
  const label = windSpeedLabel(prefs);
  if (label === sent) {
    return { text, convertedFrom: null };
  }

  const perMps = sent === 'mph' ? MPH_PER_MPS : KMH_PER_MPS;
  const print = (digits: string): string =>
    convertWindFromMps(Number(digits) / perMps, prefs).toFixed(prefs.windSpeed === 'ms' ? 1 : 0);

  const printedLow = print(low);
  const printedHigh = high === undefined ? printedLow : print(high);
  const range = printedLow === printedHigh ? printedLow : `${printedLow} to ${printedHigh}`;
  return { text: `${range} ${label}`, convertedFrom: sent };
}
