/**
 * Text helpers shared by sections with station data: a short month-and-day label, a long date,
 * a precipitation amount in the preferred unit and the test for one that prints as zero. Pure, no I/O and no clock. Used by the SMHI and
 * MeteoSwiss history sections and by the shared table of the others (`stationHistoryTable.ts`),
 * `monthDayOf` also by the US station record (`acisObserved.ts`), and
 * `longDate` by the DWD notes and by the England river record in `eaGauges.ts`.
 */

import type { UnitPreferences } from '../config/units.js';
import { formatPrecipFromMm, precipitationLabel } from './unitFormat.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function monthDay(date: string): string {
  const month = MONTHS[Number(date.slice(5, 7)) - 1] ?? '';
  return `${month} ${Number(date.slice(8, 10))}`;
}

/** As `monthDay`, with the year when another of `dates` has the same month and day. */
export function monthDayOf(date: string, dates: readonly string[]): string {
  const isTwice = dates.some((other) => other !== date && other.slice(5) === date.slice(5));
  return `${monthDay(date)}${isTwice ? `, ${date.slice(0, 4)}` : ''}`;
}

const FULL_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
] as const;

/** `2015-12-27` as `27 December 2015`, in English whatever the computer's language (G334). The date must be a real one. */
export function longDate(date: string): string {
  return `${Number(date.slice(8, 10))} ${FULL_MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
}

/** The number of a printed amount, without its unit. */
function numberOf(text: string): string {
  return text.slice(0, text.indexOf(' '));
}

/** True for an amount above 0 that prints as zero in the preferred unit. */
export function printsAsZero(mm: number, prefs: UnitPreferences): boolean {
  return mm > 0 && Number(numberOf(formatPrecipFromMm(mm, prefs))) === 0;
}

/** An amount in the preferred unit. A non-zero amount that would print as zero reads `<` the smallest step. */
export function amountText(mm: number, prefs: UnitPreferences): string {
  const text = formatPrecipFromMm(mm, prefs);
  if (!printsAsZero(mm, prefs)) return text;
  const number = numberOf(text);
  const decimals = number.includes('.') ? number.length - number.indexOf('.') - 1 : 0;
  return `<${(10 ** -decimals).toFixed(decimals)} ${precipitationLabel(prefs)}`;
}
