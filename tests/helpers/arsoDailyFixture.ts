/** The recorded answers of ARSO's archive, and made ones in the same form. For tests only. */

import { readFileSync } from 'node:fs';

type Name = 'stations-2026-12' | 'december-2026' | 'new-year-2026' | 'leap-day-2024' | 'one-day-form';
export const arsoFixture = (name: Name): string => readFileSync(new URL(`../fixtures/arso-daily/${name}.xml`, import.meta.url), 'utf8');

/** The name of a day: minutes since 1 January 1800. */
export const arsoStamp = (date: string): string => `_${(Date.parse(`${date}T00:00:00Z`) - Date.UTC(1800, 0, 1)) / 60_000}`;

export const wrapped = (inner: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><pujs><![CDATA[AcademaPUJS.set( ${inner})]]></pujs>`;

const PARAMS =
  'p0:{ pid:"38", name:"tmax", unit:"°C"},p1:{ pid:"36", name:"tmin", unit:"°C"},p2:{ pid:"85", name:"padavine_klima", l:"24-urna količina padavin ob 7 h (mm)", unit:"mm"}';

/** A MADE answer. Each row is the inside of a day, e.g. `p0:"1.5", p2:"0"`. */
export function arsoAnswer(stations: Record<string, Record<string, string>>, params = PARAMS): string {
  const points = Object.entries(stations).map(
    ([id, days]) => `_${id}:{${Object.entries(days).map(([date, row]) => `${arsoStamp(date)}:{${row}}`).join(', ')}}`
  );
  return wrapped(`{ datatype:"daily", o:[ "p0" , "p1" , "p2" ], params:{${params}}, points:{${points.join(',')}}}`);
}
