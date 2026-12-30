/** The recorded answers of the Estonian Environment Agency's interface, and made ones in the same form. For tests only. */

import { readFileSync } from 'node:fs';
import type { EstonianDailyRequest } from '../../src/utils/estonianDaily.js';

export type EstonianRow = Record<string, unknown>;
type Name = 'stations' | 'voru-temperature-2026-11-to-12' | 'voru-precip-2026-11-to-12';

export const estonianFixture = (name: Name): EstonianRow[] =>
  JSON.parse(readFileSync(new URL(`../fixtures/estonian-daily/${name}.json`, import.meta.url), 'utf8')) as EstonianRow[];

/** A MADE row of the values. */
export function estonianRow(stationId: string, date: string, element: string, value: unknown, stamp: unknown = '2026-12-30T03:01:02+00:00'): EstonianRow {
  const [year, month, day] = date.split('-').map(Number);
  return { jaam_kood: stationId, aasta: year, kuu: month, paev: day, element_kood: element, vaartus: value, avaandmed_ts: stamp };
}

/** MADE rows for a request: one for each date and element. `undefined` leaves the row out. */
export function estonianRows(
  { stationId, product }: EstonianDailyRequest,
  dates: readonly string[],
  valueOf: (element: string, date: string) => number | null | undefined
): EstonianRow[] {
  const elements = product === 'temperature' ? ['DTAX', 'DTAN'] : ['DPREC'];
  return dates.flatMap((date) =>
    elements.flatMap((element) => {
      const value = valueOf(element, date);
      return value === undefined ? [] : [estonianRow(stationId, date, element, value)];
    })
  );
}
