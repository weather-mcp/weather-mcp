/**
 * Lists of MET Malaysia's warning endpoint. `recordedMalaysia` gives real ones: two of 29 December 2026 read by this
 * project, and those of 14 December 2026 and 19 July 2025 from the Internet Archive. The second half of the long sea
 * bulletins is left out. `OLD_LISTS` are small synthetic rows that repeat the forms of the times seen in September and
 * October 2026, when an end at midnight still stood for the whole day.
 */

import { readFileSync } from 'node:fs';
import { readMalaysiaWarnings, type MalaysiaWarningList } from '../../src/utils/malaysiaWarnings.js';

export interface MalaysiaRow {
  warning_issue: { issued: unknown; title_en: unknown; title_bm: unknown };
  valid_from: unknown;
  valid_to: unknown;
  heading_en: unknown;
  heading_bm: unknown;
  text_en: unknown;
  text_bm: unknown;
  instruction_en: unknown;
  instruction_bm: unknown;
}

export type RecordedMalaysia = '2026-12-29T06:45Z' | '2026-12-29T08:40Z' | '2026-12-14T09:42Z' | '2025-07-19';

const recorded = readFileSync(new URL('../fixtures/malaysia-warnings.json', import.meta.url), 'utf8');

/** A fresh copy. */
export const recordedMalaysia = (name: RecordedMalaysia): MalaysiaRow[] =>
  (JSON.parse(recorded) as Record<RecordedMalaysia, MalaysiaRow[]>)[name];

/** An instant from Malaysian wall time. */
export const inMalaysia = (time: string): number => Date.parse(`${time}+08:00`);

export type RowFields = Partial<Omit<MalaysiaRow, 'warning_issue'>> & { issued?: unknown; title_en?: unknown; title_bm?: unknown };

/** A thunderstorm warning of 29 December, 16:00 to 21:00, with no date in its text, and with `fields` in place of its own. */
export function malaysiaRow({ issued = '2026-12-29T16:00:00', title_en = 'Thunderstorms Warning', title_bm = 'Amaran Ribut Petir', ...rest }: RowFields = {}): MalaysiaRow {
  return {
    warning_issue: { issued, title_en, title_bm },
    valid_from: '2026-12-29T16:00:00',
    valid_to: '2026-12-29T21:00:00',
    heading_en: 'THUNDERSTORMS WARNING',
    heading_bm: 'AMARAN RIBUT PETIR',
    text_en: 'Thunderstorms are expected over Kedah (Langkawi) until 9:00 PM.',
    text_bm: 'Ribut petir dijangka di Kedah (Langkawi) sehingga 9:00 Malam; Selasa, 29 Disember 2026.',
    instruction_en: null,
    instruction_bm: null,
    ...rest
  };
}

/** The row on tropical cyclones when there is none. */
export const noAdvisory = (issued: unknown = '2026-12-29T10:30:00', fields: RowFields = {}): MalaysiaRow =>
  malaysiaRow({
    issued,
    title_en: 'No Advisory',
    title_bm: 'Tiada Nasihat',
    heading_en: 'No Advisory',
    heading_bm: 'Tiada Nasihat',
    text_en: 'No Tropical Cyclone system is observed under MMD monitoring region',
    text_bm: 'Tiada sistem Siklon Tropika dicerap di dalam kawasan pemantauan MMD',
    valid_from: null,
    valid_to: null,
    ...fields
  });

const SEA = {
  title_en: 'Strong Winds and Rough Seas Warning',
  title_bm: 'Amaran Angin Kencang dan Laut Bergelora',
  heading_en: 'Warning on Strong Wind and Rough Seas'
};

/** The rows of one sea bulletin, one for each period. */
export const seaRows = (issued: string, until: string, periods: ReadonlyArray<[from: unknown, to: unknown]>): MalaysiaRow[] =>
  periods.map(([valid_from, valid_to]) => malaysiaRow({ ...SEA, issued, text_en: `Strong winds until ${until}.`, valid_from, valid_to }));

/** Synthetic: the forms of the times of September and October 2026. */
export const OLD_LISTS = {
  '24 September': [
    ...seaRows('2026-09-24T09:00:00', 'Thursday, 24 September 2026', [
      ['2026-09-20T00:00:00', '2026-09-24T00:00:00'],
      ['2026-09-24T09:00:00', '2026-09-24T14:00:00']
    ]),
    noAdvisory('2026-09-24T10:30:00')
  ],
  '12 October': [
    ...seaRows('2026-10-13T00:15:00', 'Wednesday, 14 October 2026', [['2026-10-10T00:00:00', '2026-10-14T00:00:00']]),
    noAdvisory('2026-10-12T17:30:00'),
    malaysiaRow({ issued: '2026-09-09T21:00:00', valid_from: '2026-09-09T20:00:00', valid_to: '2026-09-10T00:00:00' })
  ],
  '14 October': [
    ...seaRows('2026-10-14T16:30:00', 'Friday, 16 October 2026', [
      ['2026-10-14T00:00:00', '2026-10-16T00:00:00'],
      ['2026-10-14T16:00:00', '2026-10-14T21:00:00']
    ]),
    noAdvisory('2026-10-14T17:30:00')
  ],
  '16 October': [
    ...seaRows('2026-10-16T12:35:00', 'Friday, 16 October 2026', [['2026-10-14T00:00:00', '2026-10-16T00:00:00']]),
    noAdvisory('2026-10-16T10:30:00')
  ],
  '19 October': [
    ...seaRows('2026-10-19T14:00:00', 'Monday, 19 October 2026', [['2026-10-17T00:00:00', '2026-10-19T00:00:00']]),
    noAdvisory('2026-10-19T10:30:00')
  ],
  '23 October': [
    ...seaRows('2026-10-23T20:30:00', 'Tuesday, 27 October 2026', [
      ['2026-10-23T00:00:00', '2026-10-23T00:00:00'],
      ['2026-10-24T00:00:00', '2026-10-27T00:00:00'],
      ['2026-10-23T20:00:00', '2026-10-24T01:00:00']
    ]),
    noAdvisory('2026-10-23T17:30:00')
  ]
} satisfies Record<string, MalaysiaRow[]>;

export function readList(rows: unknown): MalaysiaWarningList {
  const list = readMalaysiaWarnings(rows);
  if (list === undefined) throw new Error('not a list');
  return list;
}
