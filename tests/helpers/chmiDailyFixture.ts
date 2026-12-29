/** The recorded answers of CHMI's daily station values, and made ones in the same two formats. For tests only. */

import { readFileSync } from 'node:fs';

const text = (name: string): string => readFileSync(new URL(`../fixtures/chmi-daily/${name}`, import.meta.url), 'utf8');

export const LIBUS = '0-20000-0-11520';
export const CHEB = '0-20000-0-11406';
export const KARLOVY_VARY = '0-20000-0-11414';
export const KLEMENTINUM = '0-203-0-11514';
export const KOBYLI = '0-203-0-11725';
export const PETROVICE = '0-203-0-11502020001';
export const RADEJOV = '0-203-0-41302058001';

interface Table {
  data: { data: { header: string; values: unknown[][] } };
}

/** A made station number. */
const farId = (index: number): string => `0-203-0-${String(90_000 + index)}`;

export type PlaceRow = [id: string, code: string, begin: string, end: string, name: string, longitude: number, latitude: number, height: unknown];

/** A MADE open place, or one from and to a day. */
export function placeRow(id: string, latitude: number, longitude: number, height: unknown = 300, from = '1961-01-01', to = '3999-12-31'): PlaceRow {
  return [id, 'X1MADE01', `${from}T00:00:00Z`, `${to}T23:59:00Z`, `Made ${id.slice(-3)}`, longitude, latitude, height];
}

/** The table of places: the recorded rows, `extra` ones, and made ones far away until it has `count` rows. */
export function chmiPlaces(count = 5_200, extra: readonly PlaceRow[] = [], recorded = true): Table {
  const table = JSON.parse(text('places.json')) as Table;
  const rows: unknown[][] = [...(recorded ? table.data.data.values : []), ...extra];
  for (let i = 0; rows.length < count; i++) rows.push(placeRow(farId(i), 10, 10));
  table.data.data.values = rows;
  return table;
}

function withLines(page: string, lines: string[]): string {
  const at = page.indexOf('</pre>');
  return `${page.slice(0, at)}${lines.join('\r\n')}\r\n${page.slice(at)}`;
}
const link = (name: string): string => `<a href="${name}">${name}</a>   04-Sep-2026 08:31   100`;

/** The page of the temperature files: five recorded stations, `extra` ones, and made ones up to `count`. */
export function temperaturePage(count = 520, extra: readonly string[] = []): string {
  const ids = [...extra, ...Array.from({ length: Math.max(0, count - 6 - extra.length) }, (_, i) => farId(i))];
  return withLines(text('temperature-page.html'), ids.flatMap((id) => [link(`dly-${id}-TMA.csv`), link(`dly-${id}-TMI.csv`)]));
}

/** The page of the precipitation files: nine recorded stations, `extra` ones, and made ones up to `count`. */
export function precipitationPage(count = 1_440, extra: readonly string[] = []): string {
  const ids = [...extra, ...Array.from({ length: Math.max(0, count - 9 - extra.length) }, (_, i) => farId(i))];
  return withLines(text('precipitation-page.html'), ids.map((id) => link(`dly-${id}-SRA.csv`)));
}

/** The page of the folder of the running month, with `extra` files such as `<station>-202611`. */
export const monthPage = (extra: readonly string[] = []): string =>
  withLines(text('month-page.html'), extra.map((name) => link(`dly-${name}.json`)));

/** With LF, also from a checkout that writes CRLF. */
export const libusCsv = (element: 'TMA' | 'TMI' | 'SRA'): string => text(`libus-${element}.csv`).replaceAll('\r\n', '\n');
export const libusMonth = (): unknown => JSON.parse(text('libus-202612.json'));

export type Element = 'TMA' | 'TMI' | 'SRA';
const CLOCK: Record<string, string> = { TMA: '20:00', TMI: '20:00', TMInoc: '06:00', SRA: '06:00' };
export type DayCell = readonly [date: string, value: number | string, flag?: string, quality?: number];

export const CSV_HEADER = 'STATION,ELEMENT,TIMEFUNC,DT,VALUE,FLAG,QUALITY,';

/** A MADE CSV file of one station and element. */
export function csvOf(id: string, element: Element, cells: readonly DayCell[]): string {
  const rows = cells.map(([date, value, flag = '', quality = 0]) =>
    `${id},${element},${CLOCK[element]},${date}T${CLOCK[element]}Z,${value},${flag},${quality.toFixed(1)},`);
  return `${[CSV_HEADER, ...rows].join('\n')}\n`;
}

/** A MADE month file of one station. */
export function monthOf(id: string, cells: Partial<Record<Element | 'TMInoc', readonly DayCell[]>>): unknown {
  return tableOf(Object.entries(cells).flatMap(([element, list]) =>
    list.map(([date, value, flag = '', quality = 0]) => [id, element, CLOCK[element], `${date}T${CLOCK[element]}:00Z`, value, flag, quality])));
}

export function tableOf(values: unknown[][], header = 'STATION,ELEMENT,VTYPE,DT,VAL,FLAG,QUALITY'): unknown {
  return { zaznamID: 'made', data: { type: 'DataCollection', data: { header, values } } };
}
