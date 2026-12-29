/**
 * The rules for MET Malaysia's warning list (src/utils/malaysiaWarnings.ts). Each test gives its own clock.
 * The first block is the reason for the rules: an end at midnight that was a day too early.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  MALAYSIA_WARNINGS_MAX_ROWS,
  hasMalaysiaDoubt,
  malaysiaTime,
  malaysiaWarningsAt,
  malaysiaWarningsHoldMs,
  readMalaysiaWarnings,
  type MalaysiaWarningsNow
} from '../../src/utils/malaysiaWarnings.js';
import {
  OLD_LISTS,
  inMalaysia,
  malaysiaRow,
  noAdvisory,
  readList,
  recordedMalaysia,
  seaRows,
  type MalaysiaRow,
  type RecordedMalaysia,
  type RowFields
} from '../helpers/malaysiaWarningsFixture.js';

const MINUTE = 60_000;
const at = (rows: unknown, time: string): MalaysiaWarningsNow => malaysiaWarningsAt(readList(rows), inMalaysia(time));
const headings = ({ warnings }: MalaysiaWarningsNow): unknown[] => warnings.map(({ bulletin }) => bulletin.headingEn);
const counts = ({ warnings, over, terminations, status }: MalaysiaWarningsNow): number[] =>
  [warnings.length, over.length, terminations.length, status.length];

/** One bulletin with these periods, beside a cyclone row. */
const withPeriods = (...periods: Array<[from: unknown, to: unknown]>): MalaysiaRow[] => [
  ...periods.map(([valid_from, valid_to]) => malaysiaRow({ valid_from, valid_to })),
  noAdvisory()
];
const endsOn = (valid_to: unknown, time: string): MalaysiaWarningsNow => at(withPeriods(['2026-12-29T16:00:00', valid_to]), time);

describe('an end at midnight', () => {
  it('does not hide the sea warning of 16 October, which its text gives until the end of that day', () => {
    for (const time of ['2026-10-16T12:36:00', '2026-10-16T16:30:00', '2026-10-16T23:30:00', '2026-10-16T23:59:59']) {
      expect(counts(at(OLD_LISTS['16 October'], time))).toEqual([1, 0, 0, 1]);
    }
    for (const time of ['2026-10-17T00:00:00', '2026-10-17T00:30:00']) {
      expect(counts(at(OLD_LISTS['16 October'], time))).toEqual([0, 1, 0, 1]);
    }
    expect(at(OLD_LISTS['16 October'], '2026-10-16T16:30:00').warnings[0].end).toEqual({
      state: 'certain', iso: '2026-10-16T00:00:00+08:00', ms: inMalaysia('2026-10-17T00:00:00'), readAs: 'end of day'
    });
  });

  it.each([
    ['24 September', '2026-09-24T23:59:00', '2026-09-25T00:00:00'],
    ['14 October', '2026-10-16T23:59:00', '2026-10-17T00:00:00'],
    ['19 October', '2026-10-19T23:59:00', '2026-10-20T00:00:00'],
    ['23 October', '2026-10-27T23:59:00', '2026-10-28T00:00:00']
  ] as const)('keeps the warning of %s to the end of its last day', (name, last, after) => {
    expect(at(OLD_LISTS[name], last).warnings).toHaveLength(1);
    expect(at(OLD_LISTS[name], after)).toMatchObject({ warnings: [], over: [{}] });
  });

  it.each([
    ['2026-12-29T23:59:59', '2026-12-29T23:59:59'],
    ['2026-12-30T01:00:00', '2026-12-30T01:00:00'],
    ['2026-12-30T00:00:01', '2026-12-30T00:00:01'],
    ['2026-12-30T24:00:00', '2026-12-31T00:00:00'],
    ['2026-12-30T01:00', '2026-12-30T01:00:00'],
    ['2026-12-30T00:00', '2026-12-31T00:00:00'],
    ['2026-12-30T00:00:00.000', '2026-12-31T00:00:00'],
    // With a zone of its own: midnight in Malaysia, then midnight as it is written
    ['2026-12-29T16:00:00Z', '2026-12-31T00:00:00'],
    ['2026-12-30T00:00:00Z', '2026-12-31T08:00:00'],
    ['2026-12-30T00:00:00+08:00', '2026-12-31T00:00:00'],
    ['2026-12-29T15:00:00Z', '2026-12-29T23:00:00']
  ])('is told from other ends: %s ends at %s', (published, end) => {
    const endMs = inMalaysia(end);
    const list = readList(withPeriods(['2026-12-29T16:00:00', published]));
    expect(malaysiaWarningsAt(list, endMs - 1).warnings).toHaveLength(1);
    expect(malaysiaWarningsAt(list, endMs)).toMatchObject({ warnings: [], over: [{ end: { ms: endMs } }] });
  });
});

describe('an end that is no end', () => {
  it.each([
    ['null', null, 'none'],
    ['blank', ' ', 'none'],
    ['a word', 'until further notice', 'unusable'],
    ['30 February', '2026-02-30T10:00:00', 'unusable'],
    ['a date alone', '2026-12-29', 'unusable'],
    ['a number', 1, 'unusable'],
    ['an object', {}, 'unusable'],
    ['before the issue time', '2026-12-28T10:00:00', 'unusable'],
    ['the issue time', '2026-12-29T16:00:00', 'unusable']
  ])('never ends a warning: %s', (_name, valid_to, state) => {
    expect(endsOn(valid_to, '2027-06-01T00:00:00')).toMatchObject({ warnings: [{ end: { state } }], over: [] });
  });

  it('is one at the start of its own period, or before it', () => {
    const rows = withPeriods(['2026-12-31T10:00:00', '2026-12-30T10:00:00']);
    expect(at(rows, '2026-12-30T12:00:00').warnings).toMatchObject([{ end: { state: 'unusable' }, starts: { iso: '2026-12-31T10:00:00+08:00' } }]);
    expect(at(rows, '2027-01-02T12:00:00').warnings).toHaveLength(1);
  });

  it.each([null, 'x'])('in one row (%s) keeps the whole bulletin', valid_to => {
    const rows = withPeriods(['2026-12-29T16:00:00', '2026-12-29T18:00:00'], ['2026-12-29T16:00:00', valid_to]);
    expect(at(rows, '2026-12-31T00:00:00').warnings).toHaveLength(1);
    expect(at([...rows].reverse(), '2026-12-31T00:00:00').warnings).toHaveLength(1);
  });

  it('is not tested against an issue time that cannot be read', () => {
    const rows = [malaysiaRow({ issued: 'x' }), noAdvisory()];
    expect(at(rows, '2026-12-29T20:59:59').warnings).toHaveLength(1);
    expect(at(rows, '2026-12-29T21:00:00').over).toHaveLength(1);
  });
});

describe('a bulletin', () => {
  it('that is over stays in the list as over: the September warning of 12 October', () => {
    const now = malaysiaWarningsAt(readList(OLD_LISTS['12 October']), Date.parse('2026-10-12T17:42:00Z'));
    expect(headings(now)).toEqual(['Warning on Strong Wind and Rough Seas']);
    expect(now.over.map(({ bulletin }) => bulletin.issued)).toEqual(['2026-09-09T21:00:00']);
  });

  it('of three rows is one entry with the last end, in every order of the rows', () => {
    const rows = recordedMalaysia('2026-12-29T06:45Z');
    const now = at(rows, '2026-12-29T14:45:00');
    expect(headings(now)).toEqual([
      'THUNDERSTORMS WARNING', 'CONTINUOUS RAIN WARNING (ALERT)', 'THIRD CATEGORY WARNING ON STRONG WINDS AND ROUGH SEAS'
    ]);
    expect(now.warnings[2]).toMatchObject({ end: { state: 'certain', iso: '2026-12-30T23:59:59+08:00' } });
    expect(now.warnings.every(({ starts }) => starts === undefined)).toBe(true);
    for (let turn = 1; turn < rows.length; turn++) {
      expect(at([...rows.slice(turn), ...rows.slice(0, turn)], '2026-12-29T14:45:00')).toEqual(now);
    }
    expect(at([...rows].reverse(), '2026-12-29T14:45:00')).toEqual(now);
    expect(at([...rows, ...rows], '2026-12-29T14:45:00')).toEqual(now);
  });

  it.each<[string, RowFields]>([
    ['issue time', { issued: '2026-12-29T15:00:00' }],
    ['title', { title_en: 'Another Warning' }],
    ['Malay title', { title_bm: 'Amaran Lain' }],
    ['heading', { heading_en: 'THUNDERSTORMS WARNING (SEVERE)' }],
    ['Malay heading', { heading_bm: 'AMARAN LAIN' }],
    ['text', { text_en: 'Another area.' }],
    ['Malay text', { text_bm: 'Kawasan lain.' }],
    ['instruction', { instruction_en: 'Stay in.' }],
    ['Malay instruction', { instruction_bm: 'Duduk di rumah.' }]
  ])('is another one when only its %s differs', (_name, fields) => {
    expect(at([malaysiaRow(), malaysiaRow(fields), noAdvisory()], '2026-12-29T17:00:00').warnings).toHaveLength(2);
  });

  it('with __proto__ as its title is only text', () => {
    expect(at([malaysiaRow({ title_en: '__proto__' }), noAdvisory()], '2026-12-29T17:00:00').warnings[0].bulletin.titleEn).toBe('__proto__');
  });
});

describe('the start', () => {
  it.each(['as recorded', 'reversed'])('of the sea bulletin of 14 December, whose periods have a gap, rows %s', order => {
    const rows = recordedMalaysia('2026-12-14T09:42Z');
    if (order === 'reversed') rows.reverse();
    const sea = (time: string): unknown => at(rows, time).warnings.find(({ bulletin }) => bulletin.titleEn === 'Strong Winds and Rough Seas Warning');
    expect(sea('2026-12-14T17:59:00')).not.toHaveProperty('starts');
    expect(sea('2026-12-14T18:00:00')).toMatchObject({ starts: { iso: '2026-12-15T00:00:00+08:00' } });
    expect(sea('2026-12-14T20:00:00')).toMatchObject({ starts: { iso: '2026-12-15T00:00:00+08:00' }, end: { iso: '2026-12-19T23:59:59+08:00' } });
    expect(sea('2026-12-15T00:00:00')).not.toHaveProperty('starts');
  });

  it('is the earliest of those ahead', () => {
    const rows = withPeriods(['2027-01-02T00:00:00', '2027-01-03T10:00:00'], ['2027-01-01T06:00:00', '2027-01-01T10:00:00']);
    expect(at(rows, '2026-12-29T17:00:00').warnings[0].starts).toMatchObject({ iso: '2027-01-01T06:00:00+08:00' });
  });

  it.each([null, 'x', '2026-02-30T00:00:00'])('is not told when one period has none that can be read (%s)', valid_from => {
    const rows = withPeriods(['2027-01-01T00:00:00', '2027-01-03T10:00:00'], [valid_from, '2027-01-03T10:00:00']);
    expect(at(rows, '2026-12-29T17:00:00').warnings[0]).not.toHaveProperty('starts');
  });
});

describe('the cyclone row', () => {
  it('is a status when title and heading are "No Advisory" and there is no period', () => {
    expect(counts(at([noAdvisory()], '2026-12-29T11:00:00'))).toEqual([0, 0, 0, 1]);
  });

  it.each<[string, MalaysiaRow]>([
    ['another heading', noAdvisory(undefined, { heading_en: 'TROPICAL STORM ADVISORY' })],
    ['another title', noAdvisory(undefined, { title_en: 'Tropical Storm Advisory' })],
    ['a longer heading', noAdvisory(undefined, { heading_en: 'No Advisory for Sabah' })],
    ['a start', noAdvisory(undefined, { valid_from: '2026-12-29T00:00:00' })],
    ['an end', noAdvisory(undefined, { valid_to: '2026-12-31T00:00:00' })]
  ])('is a warning with %s', (_name, row) => {
    expect(counts(at([row], '2026-12-29T11:00:00'))).toEqual([1, 0, 0, 0]);
  });

  it('is a warning with no end when it is an advisory', () => {
    const now = at(recordedMalaysia('2025-07-19'), '2025-07-19T15:00:00');
    expect(now.warnings.find(({ bulletin }) => bulletin.headingEn === 'Severe Tropical Storm Advisory')).toMatchObject({ end: { state: 'none' } });
    expect(now.doubts.noCycloneRow).toBe(false);
  });
});

describe('a termination', () => {
  it('of July 2025 is no warning, and the three rows beside it stay', () => {
    const now = at(recordedMalaysia('2025-07-19'), '2025-07-19T15:00:00');
    expect(counts(now)).toEqual([4, 0, 1, 0]);
    expect(now.terminations[0].textEn).toBe('Warning on Thunderstorms for Perlis & Kedah is now terminated.');
  });

  it.each([
    ['Termination of Thunderstorms Warning', 'Thunderstorms are expected over Kedah.', 1],
    ['THUNDERSTORMS WARNING', 'The warning is now terminated.', 1],
    ['Termination of Thunderstorms Warning', 'The warning for Perlis is not terminated.', 1],
    ['Termination of Thunderstorms Warning', 'Perlis is terminated. Kedah: thunderstorms until 9:00 PM.', 1],
    ['TERMINATION OF THUNDERSTORMS WARNING', 'THE WARNING IS NOW TERMINATED.', 0]
  ])('needs both signs: "%s", "%s"', (heading_en, text_en, warnings) => {
    expect(at([malaysiaRow({ heading_en, text_en }), noAdvisory()], '2026-12-29T17:00:00').warnings).toHaveLength(warnings);
  });
});

describe('the order', () => {
  it('is the newest issue first, an unreadable one before it, and the sea last', () => {
    const rows = [
      ...seaRows('2026-12-29T17:00:00', 'Wednesday, 30 December 2026', [['2026-12-29T00:00:00', '2026-12-30T23:59:59']]),
      malaysiaRow({ heading_en: 'B', issued: '2026-12-29T15:00:00' }),
      malaysiaRow({ heading_en: 'C', issued: 'x' }),
      malaysiaRow({ heading_en: 'A', issued: '2026-12-29T16:00:00' }),
      noAdvisory()
    ];
    const expected = ['C', 'A', 'B', 'Warning on Strong Wind and Rough Seas'];
    expect(headings(at(rows, '2026-12-29T17:30:00'))).toEqual(expected);
    expect(headings(at([...rows].reverse(), '2026-12-29T17:30:00'))).toEqual(expected);
  });
});

describe('what is no list', () => {
  it.each<[string, unknown]>([
    ['an empty body', ''], ['null', null], ['an object', { data: [malaysiaRow()] }], ['a text', '<html></html>'], ['an empty list', []],
    ['a list of nothing', [null, 1, 'x', [], {}]],
    ['a list of blank rows', [malaysiaRow({ title_en: null, title_bm: ' ', heading_en: '\u200b', heading_bm: 5, text_en: {}, text_bm: '\u0000' })]]
  ])('is refused: %s', (_name, body) => {
    expect(readMalaysiaWarnings(body)).toBeUndefined();
  });
});

describe('doubts', () => {
  it('are none in the recorded lists', () => {
    const moments: Record<RecordedMalaysia, string> = {
      '2026-12-29T06:45Z': '2026-12-29T14:45:00', '2026-12-29T08:40Z': '2026-12-29T16:40:00',
      '2026-12-14T09:42Z': '2026-12-14T17:42:00', '2025-07-19': '2025-07-19T15:00:00'
    };
    for (const [name, time] of Object.entries(moments)) {
      const { doubts } = at(recordedMalaysia(name as RecordedMalaysia), time);
      expect(doubts).toEqual({ unreadable: 0, trimmed: false, noCycloneRow: false });
      expect(hasMalaysiaDoubt(doubts)).toBe(false);
    }
  });

  it('count the rows that could not be read, and then no end is certain', () => {
    const now = at([malaysiaRow(), null, 'x', {}, malaysiaRow({ title_en: null, title_bm: null, heading_en: null, heading_bm: null, text_en: null, text_bm: null }), noAdvisory()], '2026-12-29T22:00:00');
    expect(now.doubts).toMatchObject({ unreadable: 4 });
    expect(now).toMatchObject({ warnings: [{ end: { state: 'uncertain', iso: '2026-12-29T21:00:00+08:00' } }], over: [] });
  });

  it('are there with one field left: no text, no heading, no issue object', () => {
    const blank = { title_en: null, title_bm: null, heading_en: null, heading_bm: null, text_en: null, text_bm: null };
    for (const field of Object.keys(blank)) {
      expect(at([malaysiaRow({ ...blank, [field]: 'x' }), noAdvisory()], '2026-12-29T17:00:00')).toMatchObject({ warnings: [{}], doubts: { unreadable: 0 } });
    }
    expect(at([{ ...malaysiaRow(), warning_issue: 'x' }, noAdvisory()], '2026-12-29T17:00:00').warnings).toHaveLength(1);
  });

  it('are there past the limit of rows, and then no bulletin is over', () => {
    const rows = (count: number): MalaysiaRow[] => [malaysiaRow(), ...Array.from({ length: count - 1 }, () => noAdvisory())];
    expect(at(rows(MALAYSIA_WARNINGS_MAX_ROWS), '2026-12-29T21:30:00')).toMatchObject({ over: [{}], doubts: { trimmed: false } });
    // The row that was cut is the last period of the same bulletin
    const cut = [...rows(MALAYSIA_WARNINGS_MAX_ROWS), malaysiaRow({ valid_to: '2026-12-30T21:00:00' })];
    expect(at(cut, '2026-12-29T21:30:00')).toMatchObject({ warnings: [{ end: { state: 'uncertain' } }], over: [], doubts: { trimmed: true } });
    expect(at(cut, '2026-12-29T15:00:00').warnings[0]).not.toHaveProperty('starts');
  });

  it('are there with no row on tropical cyclones', () => {
    expect(at([malaysiaRow()], '2026-12-29T17:00:00').doubts.noCycloneRow).toBe(true);
    for (const fields of [{ title_en: 'TYPHOON WARNING' }, { title_en: 'Tropical Storm' }, { title_en: null, title_bm: 'Nasihat Ribut Tropika' }]) {
      expect(at([malaysiaRow(fields)], '2026-12-29T17:00:00').doubts.noCycloneRow).toBe(false);
    }
  });

  it('are there when the newest issue is over 12 hours old, whatever one wrong future date says', () => {
    const rows = [noAdvisory('2026-12-29T10:30:00'), malaysiaRow({ issued: '2026-12-31T00:00:00' })];
    expect(at(rows, '2026-12-29T22:30:00').doubts).not.toHaveProperty('age');
    expect(at(rows, '2026-12-29T22:30:01').doubts.age).toBe(12 * 60 * MINUTE + 1000);
    // An hour ahead of the clock still counts
    expect(at([noAdvisory('2026-12-29T11:30:00')], '2026-12-29T10:30:00').doubts).not.toHaveProperty('age');
    expect(at([noAdvisory('2026-12-29T11:30:01')], '2026-12-29T10:30:00').doubts.age).toBe('unknown');
    expect(at([noAdvisory('x')], '2026-12-29T10:30:00').doubts.age).toBe('unknown');
  });
});

describe('the time a list is held', () => {
  const hold = (rows: unknown, time: string): number => malaysiaWarningsHoldMs(readList(rows), inMalaysia(time), 5 * MINUTE, MINUTE);
  it.each<[string, unknown, string, number]>([
    ['whole', [malaysiaRow(), noAdvisory()], '2026-12-29T17:00:00', 5 * MINUTE],
    ['two minutes before an end', [malaysiaRow(), noAdvisory()], '2026-12-29T20:58:00', 2 * MINUTE],
    ['ten seconds before an end', [malaysiaRow(), noAdvisory()], '2026-12-29T20:59:50', MINUTE],
    ['with a bulletin that is over', [malaysiaRow(), noAdvisory()], '2026-12-29T21:00:00', MINUTE],
    ['with a row that could not be read', [malaysiaRow(), noAdvisory(), null], '2026-12-29T17:00:00', MINUTE],
    ['with no cyclone row', [malaysiaRow()], '2026-12-29T17:00:00', MINUTE],
    ['old', [noAdvisory()], '2026-12-29T23:00:00', MINUTE],
    ['with no end at all', [malaysiaRow({ valid_to: null }), noAdvisory()], '2026-12-29T17:00:00', 5 * MINUTE]
  ])('%s', (_name, rows, time, expected) => {
    expect(hold(rows, time)).toBe(expected);
  });
});

describe('the zone of this computer', () => {
  const saved = process.env.TZ;
  afterEach(() => {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  });

  it('changes nothing', () => {
    const results = ['UTC', 'America/New_York', 'Asia/Kuala_Lumpur'].map(zone => {
      process.env.TZ = zone;
      return { local: new Date(2026, 11, 29).getTime(), now: at(OLD_LISTS['16 October'], '2026-10-16T16:30:00') };
    });
    // The sentinel: the zones took effect
    expect(new Set(results.map(({ local }) => local)).size).toBe(3);
    expect(results.map(({ now }) => now)).toEqual([results[0].now, results[0].now, results[0].now]);
  });

  it('is never used, and a zone in the source is kept', () => {
    expect(malaysiaTime('2026-12-29T16:00:00')).toEqual({ ms: Date.parse('2026-12-29T08:00:00Z'), iso: '2026-12-29T16:00:00+08:00' });
    expect(malaysiaTime('2026-12-29T16:00:00Z')).toEqual({ ms: Date.parse('2026-12-29T16:00:00Z'), iso: '2026-12-29T16:00:00Z' });
    expect(malaysiaTime('2026-02-30T16:00:00')).toBeUndefined();
  });
});

/** `until 6:00 PM; Tuesday, 29 December 2026`, or a day alone, which is its end. */
function endsInText(text: string): number[] {
  return [...text.matchAll(/until (?:(\d+):(\d+) (AM|PM); )?\w+, (\d+) (\w+) (\d{4})/g)].map(([, hour, minute, half, day, month, year]) => {
    const midnight = Date.parse(`${day} ${month} ${year} 00:00:00 GMT+0800`);
    return hour ? midnight + ((Number(hour) % 12) + (half === 'PM' ? 12 : 0)) * 60 * MINUTE + Number(minute) * MINUTE : midnight + 24 * 60 * MINUTE - 1000;
  });
}

it('no certain end is before the one that the text gives, in the recorded lists', () => {
  let compared = 0;
  for (const name of ['2026-12-29T06:45Z', '2026-12-29T08:40Z', '2026-12-14T09:42Z', '2025-07-19'] as const) {
    for (const { bulletin, end } of malaysiaWarningsAt(readList(recordedMalaysia(name)), 0).warnings) {
      const inText = endsInText(String(bulletin.textEn));
      if (inText.length === 0 || end.state !== 'certain') continue;
      compared++;
      expect(end.ms).toBeGreaterThanOrEqual(Math.max(...inText));
    }
  }
  expect(compared).toBe(11);
});
