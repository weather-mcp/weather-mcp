/**
 * Text helpers shared by the station-history sections (SMHI today, MeteoSwiss next): a short
 * month-and-day label and a precipitation amount in the preferred unit. Pure, no I/O and no
 * clock. Used by `smhiObserved.ts` and the MeteoSwiss section.
 */

import type { UnitPreferences } from '../config/units.js';
import { formatPrecipFromMm, precipitationLabel } from './unitFormat.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function monthDay(date: string): string {
  const month = MONTHS[Number(date.slice(5, 7)) - 1] ?? '';
  return `${month} ${Number(date.slice(8, 10))}`;
}

/** An amount in the preferred unit. A non-zero amount that would print as zero reads `<` the smallest step. */
export function amountText(mm: number, prefs: UnitPreferences): string {
  const text = formatPrecipFromMm(mm, prefs);
  const number = text.slice(0, text.indexOf(' '));
  if (mm > 0 && Number(number) === 0) {
    const decimals = number.includes('.') ? number.length - number.indexOf('.') - 1 : 0;
    return `<${(10 ** -decimals).toFixed(decimals)} ${precipitationLabel(prefs)}`;
  }
  return text;
}
