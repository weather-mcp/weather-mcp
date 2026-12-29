/**
 * DWD's daily station files for tests: the recorded parts of `tests/fixtures/dwd-daily/` packed again, lists of any
 * length, and MADE files for stations that were not recorded. Everything is bytes in Windows-1252 (G87).
 */

import { readFileSync } from 'node:fs';
import { zipOf } from './zip.js';

const bytes = (name: string): Buffer => readFileSync(new URL(`../fixtures/dwd-daily/${name}`, import.meta.url));

// ---------------------------------------------------------------------------
// The two lists
// ---------------------------------------------------------------------------

/** One row in the form of the station list. */
export function listRow(
  id: string,
  { from = '19000101', to = '20261227', height = '100', lat = '55.0000', lon = '6.0000', name = `Made ${id}` } = {}
): string {
  return `${id} ${from} ${to} ${height.padStart(14)} ${lat.padStart(11)} ${lon.padStart(9)} ${name.padEnd(40)} Made  Frei \r`;
}

/** The recorded rows with `extra`, filled up to `size` readable ones with made rows in the North Sea. */
export function dwdStationList(size = 1_386, extra: string[] = []): Buffer {
  const recorded = bytes('stations.txt').toString('latin1').trimEnd().split('\n');
  const rows = [...recorded, ...extra];
  for (let id = 90_000; rows.length - 2 < size; id += 1) rows.push(listRow(String(id)));
  return Buffer.from(`${rows.join('\n')}\n`, 'latin1');
}

/** One row in the form of the index page. */
export function indexRow(id: string, from: string, to: string): string {
  const name = `tageswerte_KL_${id}_${from}_${to}_hist.zip`;
  return `<a href="${name}">${name}</a>     17-Jun-2026 10:15:06              703922`;
}

/** The recorded page with `extra`, filled up to `size` files. */
export function dwdIndexPage(size = 1_285, extra: string[] = []): Buffer {
  const lines = bytes('index-rows.html').toString('latin1').split('\n');
  const end = lines.findIndex((line) => line.startsWith('</pre>'));
  const rows = [...lines.slice(0, end), ...extra];
  const files = rows.filter((line) => line.includes('_hist.zip')).length;
  for (let i = files; i < size; i += 1) rows.push(indexRow(String(80_000 + i), '19000101', '19011231'));
  return Buffer.from([...rows, ...lines.slice(end)].join('\n'), 'latin1');
}

// ---------------------------------------------------------------------------
// Station files
// ---------------------------------------------------------------------------

export type RecordedFile = 'recent-00433' | 'historical-00433' | 'historical-00435';
export interface FileParts {
  values: string;
  places: string;
  hours: string;
}

/** The three recorded entries of a file, as text with one character for each byte. */
export function recordedParts(name: RecordedFile): FileParts {
  const part = (kind: string): string => bytes(`${name}-${kind}.txt`).toString('latin1');
  return { values: part('values'), places: part('places'), hours: part('hours') };
}

/** A station file with these entries, and with some that nobody wants. */
export function dwdZip(id: string, { values, places, hours }: FileParts, extra: Array<[string, string]> = []): Buffer {
  const latin1 = (text: string): Buffer => Buffer.from(text, 'latin1');
  return zipOf(
    [`Metadaten_Parameter_klima_tag_${id}.html`, latin1('<html></html>')],
    [`Metadaten_Parameter_klima_tag_${id}.txt`, latin1(hours)],
    [`Metadaten_Geographie_${id}.txt`, latin1(places)],
    [`produkt_klima_tag_19480101_20251231_${id}.txt`, latin1(values)],
    ...extra.map(([name, content]): [string, Buffer] => [name, latin1(content)])
  );
}

export const recordedZip = (name: RecordedFile): Buffer => dwdZip(name.slice(-5), recordedParts(name));
export const windOnlyZip = (): Buffer => bytes('recent-00011.zip');

export const UTC_DAY = '00:00 - 24:00 UTC gemessen';
export const UTC_RAIN = '06:00 - 06:00 FT. UTC (05:51-05:50 FT.UTC)';
export const CET_DAY = '21:30 VT. - 21:30 MEZ (bis 1986 MOZ)';
export const CET_RAIN = '07:30 - 07:30 FT. MEZ (bis 1986 MOZ)';

export interface MadePlace {
  from?: string;
  to?: string;
  lat: number;
  lon: number;
  height: number;
  name?: string;
}

export interface MadeFile {
  id: string;
  period: 'recent' | 'historical';
  /** Values by `YYYYMMDD`; one that is left out is `-999`. */
  days: Record<string, { high?: number; low?: number; rain?: number; form?: number }>;
  places: MadePlace[];
  /** Rows of the table of hours: element, first day, last day, text. Default: the present hours for all time. */
  hours?: Array<[string, string, string, string]>;
}

const DEFAULT_HOURS: Array<[string, string, string, string]> = [
  ['TXK', '19000101', '20261227', UTC_DAY],
  ['TNK', '19000101', '20261227', UTC_DAY],
  ['RSK', '19000101', '20261227', UTC_RAIN]
];

/** The entries of a made file, with the columns in the order of its period. */
export function madeParts({ id, period, days, places, hours = DEFAULT_HOURS }: MadeFile): FileParts {
  const number = String(Number(id));
  const names = period === 'recent' ? 'RSKF; RSK; TMK; TGK; TXK; TNK' : ' RSK;RSKF; TMK; TXK; TNK; TGK';
  const rows = Object.entries(days).map(([day, { high = -999, low = -999, rain = -999, form = -999 }]) => {
    const values = period === 'recent' ? [form, rain, 7, -40, high, low] : [rain, form, 7, high, low, -40];
    return `${number.padStart(11)};${day};${values.map((value) => String(value).padStart(7)).join(';')};eor`;
  });
  return {
    values: [`STATIONS_ID;MESS_DATUM;${names};eor`, ...rows, ''].join('\r\n'),
    places: [
      'Stations_id;Stationshoehe;Geogr.Breite;Geogr.Laenge;von_datum;bis_datum;Stationsname',
      ...places.map(({ from = '19000101', to = '        ', lat, lon, height, name = `Made ${id}` }) =>
        [number.padStart(6), height.toFixed(2).padStart(8), lat.toFixed(4).padStart(8), lon.toFixed(4).padStart(8), from, to, name].join(';')
      ),
      ''
    ].join('\n'),
    hours: [
      'Stations_ID;Von_Datum;Bis_Datum;Stationsname;Parameter;Parameterbeschreibung;Einheit;Datenquelle (Strukturversion=SV);Zusatz-Info;Besonderheiten;Literaturhinweis;eor;',
      ...hours.map(([element, from, to, text]) => `${number};${from};${to};Made ${id};${element};made;made;made;${text};;;eor;`),
      'Legende: FT  = Folgetag; GZ = Gesetzliche Zeit',
      'generiert: 28.12.2026 --  Deutscher Wetterdienst  --',
      ''
    ].join('\r\n')
  };
}

export const madeZip = (file: MadeFile): Buffer => dwdZip(file.id, madeParts(file));

/** The same values on each day of a range, `YYYY-MM-DD` to `YYYY-MM-DD`. */
export function eachDay<T>(from: string, to: string, value: T): Record<string, T> {
  const days: Record<string, T> = {};
  for (let ms = Date.parse(`${from}T00:00:00Z`); ms <= Date.parse(`${to}T00:00:00Z`); ms += 86_400_000) {
    days[new Date(ms).toISOString().slice(0, 10).replaceAll('-', '')] = value;
  }
  return days;
}
