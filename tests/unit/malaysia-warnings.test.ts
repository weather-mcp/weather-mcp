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
import { endsInText } from '../helpers/malaysiaTextEnds.js';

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
    ['2026-12-29T23:59:59', '2026-12-30T00:00:00'],
    ['2026-12-29T15:59:59Z', '2026-12-30T00:00:00'],
    ['2026-12-29T23:59:58', '2026-12-29T23:59:58'],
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

  /** The recorded form; each test changes one part of it. */
  const ON = 'Warning on Thunderstorms for ';
  const kindOf = (fields: RowFields): string => {
    const termination = { heading_en: 'Termination of Thunderstorms Warning', heading_bm: null, text_en: `${ON}Perlis is now terminated.`, text_bm: null };
    const now = at([malaysiaRow({ ...termination, ...fields }), noAdvisory()], '2026-12-29T17:00:00');
    return now.terminations.length === 1 && now.warnings.length === 0 ? 'ended' : now.warnings.length === 1 && now.terminations.length === 0 ? 'warning' : 'lost';
  };

  it.each([
    `${ON}Perlis & Kedah is now terminated.`,
    `${ON}Perlis is terminated.`,
    'WARNING ON THUNDERSTORMS FOR PERLIS IS NOW TERMINATED',
    `${ON}Penang, Malacca, and Johore is now terminated.`,
    `${ON}W.P. Kuala Lumpur, Wilayah Persekutuan Putrajaya, Labuan and Negeri Sembilan is now terminated.`,
    `${ON}Perlis\nis now terminated.`
  ])('ends the warning: "%s"', text_en => {
    expect(kindOf({ text_en })).toBe('ended');
    expect(kindOf({ text_en, instruction_en: text_en })).toBe('ended');
  });

  it('is read for continuous rain too, and for no other kind', () => {
    const of = (heading: string, text: string): string =>
      kindOf({ heading_en: `Termination of ${heading} Warning`, text_en: `Warning on ${text} for Perlis is now terminated.` });
    expect(of('Continuous Rain', 'Continuous Rain')).toBe('ended');
    for (const [heading, text] of [['Continuous Rain', 'Thunderstorms'], ['Thunderstorms', 'Continuous Rain'], ['Strong Winds and Rough Seas', 'Strong Winds and Rough Seas'], ['X', 'X']]) {
      expect(of(heading, text)).toBe('warning');
    }
  });

  it.each([
    'The warning is now terminated.',
    'Warning for W.P. Labuan is now terminated.',
    `${ON}N. Sembilan, Melaka and Johor is now terminated.`,
    `${ON}Sabah: Sandakan (Labuk & Sugut) is now terminated.`,
    `${ON}Perlis has been terminated.`,
    `${ON}Perlis has expired.`,
    `${ON}Perlis is cancelled.`,
    `${ON}all states is now terminated.`,
    'Warning on Strong Winds and Rough Seas for Phuket is now terminated.',
    'Amaran Ribut Petir bagi Perlis kini ditamatkan.',
    `${ON}Perlis • Kedah is now terminated`,
    `${ON}Kedah remains in force and for Perlis is now terminated.`,
    `${ON}Perlis is now terminated but remains for Kedah.`,
    `${ON}Perlis is now terminated, Kedah continues.`,
    `${ON}Perlis is now terminated; Kedah: heavy rain.`,
    `${ON}Perlis will be terminated at 9:00 PM.`,
    `${ON}Perlis is to be terminated.`,
    `${ON}Perlis is not terminated.`,
    `${ON}Perlis isn't terminated.`,
    `${ON}Perlis is now not terminated.`,
    `${ON}Perlis is never terminated.`,
    `${ON}Perlis is partially terminated.`,
    `${ON}Perlis is partly terminated.`,
    `${ON}all states except Kedah is now terminated.`,
    `${ON}All States Except Kedah is now terminated.`,
    `${ON}All States Excluding Kedah is now terminated.`,
    `${ON}All States But Kedah is now terminated.`,
    `${ON}All States Without Kedah is now terminated.`,
    `${ON}All States Apart From Kedah is now terminated.`,
    `${ON}All States Save Kedah is now terminated.`,
    `${ON}Everywhere Outside Kedah is now terminated.`,
    `${ON}Other Than Kedah is now terminated.`,
    `${ON}Perlis Only is now terminated.`,
    `${ON}Parts Of Perlis is now terminated.`,
    `${ON}Some States is now terminated.`,
    `${ON}Most States is now terminated.`,
    `${ON}Kedah Continues And Perlis is now terminated.`,
    `${ON}Kedah Remains And Perlis is now terminated.`,
    `${ON}Perlis is now terminated and replaced by a new warning.`,
    `${ON}Perlis is now terminated. New warning issued for Penang till 9:00 PM.`,
    `${ON}Perlis is now terminated until further notice.`,
    'Warning until terminated.',
    'Warning remains in force until it is terminated.',
    'Is the warning terminated?',
    'Warning is now terminated?',
    'Warning is now terminated. Stay alert.',
    'Thunderstorms over Kedah. The warning is now terminated.',
    'No warning is now terminated.',
    'Unless extended the warning is now terminated.',
    `${ON}Perlis is suspended.`,
    `${ON}Perlis is reduced to Kedah.`,
    `${ON}Perlis is downgraded.`,
    `${ON}Perlis is extended.`,
    'Terminated.',
    '',
    `${ON}Perlis is now terminated... Kedah stays`,
    `${ON}Perlis is now terminated (Kedah in force).`,
    `${ON}Perlis is now\nterminated.\nKedah: until 9:00 PM.`,
    'If rain stops the warning is terminated.',
    'Amaran bagi Perlis ditamatkan. Amaran bagi Kedah masih berkuat kuasa.',
    'Warning on Thunderstorms for Kedah and Termination of Perlis is now terminated.',
    'The warning is terminated for Perlis.',
    `${ON}Perlis is now terminated at 9:00 PM.`,
    `${ON}Perlis is now terminated. ${ON}Kedah remains in force.`,
    `${ON}Kedah remains in force. ${ON}Perlis is now terminated.`,
    'Thunderstorms are expected over Kedah.',
    'The warning for Perlis is not terminated.',
    'Perlis is terminated. Kedah: thunderstorms until 9:00 PM.',
    'The warning for Perlis is terminated. The warning for Kedah remains in force.',
    'The warning for Kedah remains in force and that for Perlis is terminated.',
    'The warning for Perlis is terminated. The warning for Kedah is extended to 9:00 PM.',
    'Warning for Perlis & Kedah terminated. A new warning is issued for Penang till 9:00 PM.',
    'The warning will be terminated at 9:00 PM.',
    'The warning is now terminated at 9:00 PM.',
    'The warning is now terminated\nfor Perlis.',
    'The warning for Perlis but Kedah is now terminated.',
    'Warning for Perlis Except Kedah is now terminated.',
    'WARNING FOR PERLIS BUT NOT KEDAH IS NOW TERMINATED.',
    'Warning in force until terminated.',
    `Heavy rain goes on over Kedah. ${ON}Perlis is now terminated.`,
    `${ON}Langkawi is now terminated.`,
    `${ON}Northern Perak is now terminated.`,
    `${ON}Perlis and and Kedah is now terminated.`,
    `${ON}Perlis Kedah is now terminated.`,
    `${ON}Perlis & is now terminated.`
  ])('in any other words stays a warning: "%s"', text_en => {
    expect(kindOf({ text_en })).toBe('warning');
  });

  const MALAY = 'Amaran Ribut petir untuk Perlis kini ditamatkan.';
  it.each<[string, RowFields]>([
    ['Malay text', { text_bm: MALAY }],
    ['Malay text with other spellings', { text_en: `${ON}Penang & Malacca is terminated.`, text_bm: 'Amaran Ribut petir untuk Melaka dan Pulau Pinang ditamatkan.' }],
    ['Malay heading', { heading_bm: 'Penamatan Amaran Ribut petir' }],
    ['Malay instruction', { instruction_bm: MALAY }],
    ['blank other text', { text_bm: ' ', instruction_en: '', instruction_bm: undefined }]
  ])('stays an end with a fitting %s', (_name, fields) => {
    expect(kindOf(fields)).toBe('ended');
  });

  it.each<[string, RowFields]>([
    ['the heading of another bulletin', { heading_en: 'THUNDERSTORMS WARNING' }],
    ['a heading for a part', { heading_en: 'Termination of Thunderstorms Warning for Perlis only' }],
    ['a heading with a comma', { heading_en: 'Termination of Thunderstorms Warning, Rain Warning (ALERT)' }],
    ['a heading with two warnings', { heading_en: 'Termination of Thunderstorms Warning and Continuous Rain Warning' }],
    ['a heading with a warning in force', { heading_en: 'Termination of Thunderstorms Warning Rain Warning in force' }],
    ['a heading with two kinds', { heading_en: 'Termination of Thunderstorms & Continuous Rain Warning' }],
    ['a heading that goes on', { heading_en: 'Termination of Thunderstorms Warning; Kedah continues' }],
    ['another Malay heading', { heading_bm: 'AMARAN RIBUT PETIR' }],
    ['no English text', { text_en: null, text_bm: MALAY }],
    ['a Malay text that keeps Kedah', { text_bm: 'Amaran bagi Perlis ditamatkan. Amaran bagi Kedah masih berkuat kuasa.' }],
    ['a Malay text for fewer states', { text_en: `${ON}Perlis & Kedah is now terminated.`, text_bm: MALAY }],
    ['a Malay text for more states', { text_bm: 'Amaran Ribut petir untuk Perlis & Kedah kini ditamatkan.' }],
    ['a Malay text of another kind', { text_bm: 'Amaran Hujan berterusan untuk Perlis kini ditamatkan.' }],
    ['a Malay text that is not terminated', { text_bm: 'Amaran Ribut petir untuk Perlis tidak ditamatkan.' }],
    ['an instruction that says more', { instruction_en: 'Kedah: stay alert until 9:00 PM.' }],
    ['an instruction for another state', { instruction_en: `${ON}Kedah is now terminated.` }],
    ['an instruction that is no text', { instruction_en: 5 }],
    ['a Malay instruction that says more', { instruction_bm: 'Kedah masih berkuat kuasa.' }],
    ['a Malay instruction that says more beside a plain English one', { instruction_en: `${ON}Perlis is now terminated.`, instruction_bm: 'Amaran bagi Kedah masih berkuat kuasa.' }]
  ])('with %s stays a warning', (_name, fields) => {
    expect(kindOf({})).toBe('ended');
    expect(kindOf(fields)).toBe('warning');
  });
});

describe('a period that is over while the text gives a later end', () => {
  const text_en = 'A until 9:00 PM; Tuesday, 29 December 2026. B within the period of Wednesday, 30 December 2026 until Thursday, 31 December 2026.';
  const two = (valid_to: string, fields: RowFields = {}): MalaysiaRow[] => [
    malaysiaRow({ issued: '2026-12-29T12:00:00', text_en, valid_from: '2026-12-29T12:00:00', valid_to }),
    malaysiaRow({ issued: '2026-12-29T12:00:00', text_en, valid_from: '2026-12-30T00:00:00', valid_to: '2026-12-31T23:59:00', ...fields }), noAdvisory()
  ];

  it('is named in place of the next start, until that end', () => {
    for (const rows of [two('2026-12-29T13:00:00'), two('2026-12-29T13:00:00').reverse(), two('2026-12-29T13:00:00', { valid_to: null })]) {
      const [now] = at(rows, '2026-12-29T20:59:59').warnings;
      expect(now).toMatchObject({ doubtedPart: { iso: '2026-12-29T13:00:00+08:00', textSays: 'until 9:00 PM; Tuesday, 29 December 2026' } });
      expect(now).not.toHaveProperty('starts');
      const [later] = at(rows, '2026-12-29T21:00:00').warnings;
      expect(later).toMatchObject({ starts: { iso: '2026-12-30T00:00:00+08:00' } });
      expect(later).not.toHaveProperty('doubtedPart');
    }
  });

  it('is not named when the text fits, or when the next period runs', () => {
    expect(at(two('2026-12-29T21:00:00'), '2026-12-29T21:00:00').warnings[0]).toHaveProperty('starts');
    expect(at(two('2026-12-29T13:00:00', { valid_from: '2026-12-29T16:00:00' }), '2026-12-29T17:00:00').warnings[0]).not.toHaveProperty('doubtedPart');
    expect(at(two('2026-12-29T13:00:00', { valid_to: '2026-12-31T00:00:00' }), '2026-12-29T22:00:00').warnings[0]).toHaveProperty('starts');
  });
});

describe('an end that the text gives later', () => {
  const says = (until: string, fields: RowFields = {}): MalaysiaRow[] =>
    [malaysiaRow({ text_en: `Storms over Kedah until 6:00 PM; Tuesday, 29 December 2026. Rain until ${until}.`, ...fields }), noAdvisory()];

  it.each([
    ['11:00 PM; Tuesday, 29 December 2026', '2026-12-29T23:00:00'],
    ['Wednesday, 30 December 2026', '2026-12-31T00:00:00'],
    ['12:30 AM; Wednesday, 30 December 2026', '2026-12-30T00:30:00'],
    ['12:30 PM; 30 December 2026', '2026-12-30T12:30:00'],
    ['10 pm on Tuesday 29 december 2026', '2026-12-29T22:00:00']
  ])('keeps the warning: until %s', (until, end) => {
    const endMs = inMalaysia(end);
    const list = readList(says(until));
    const kept = malaysiaWarningsAt(list, endMs - 1);
    expect(kept).toMatchObject({ warnings: [{ end: { state: 'certain', iso: '2026-12-29T21:00:00+08:00', ms: endMs, textSays: `until ${until}` } }], over: [] });
    expect(malaysiaWarningsAt(list, endMs)).toMatchObject({ warnings: [], over: [{}] });
  });

  it.each(['8:00 PM; Tuesday, 29 December 2026', '9:00 PM; Tuesday, 29 December 2026', 'Thursday, 31 November 2026', '30 Foo 2026', 'further notice'])(
    'changes nothing when it is not later, or no date: until %s', until => {
      const { end } = at(says(until), '2026-12-29T20:00:00').warnings[0];
      expect(end).toEqual({ state: 'certain', iso: '2026-12-29T21:00:00+08:00', ms: inMalaysia('2026-12-29T21:00:00') });
      expect(at(says(until), '2026-12-29T21:00:00').over).toHaveLength(1);
    }
  );

  it('makes no end certain that was none', () => {
    for (const valid_to of [null, 'x']) {
      expect(at(says('Wednesday, 30 December 2026', { valid_to }), '2027-01-05T00:00:00').warnings).toHaveLength(1);
    }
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
      expect(doubts).toEqual({ unreadable: 0, trimmed: false, noCycloneRow: false, damaged: 0 });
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

describe('a damaged bulletin', () => {
  it.each<[string, RowFields, number]>([
    ['no issue time', { issued: null }, 1],
    ['an issue time that cannot be read', { issued: 'x' }, 1],
    ['no text', { text_en: null, text_bm: ' ' }, 1],
    ['no text and no issue time', { text_en: null, text_bm: null, issued: 'x' }, 1],
    ['a Malay text alone', { text_en: null }, 0]
  ])('is a doubt beside a fresh cyclone row: %s', (_name, fields, damaged) => {
    const rows = [malaysiaRow(fields), noAdvisory('2026-12-29T16:30:00')];
    const { doubts } = at(rows, '2026-12-29T17:00:00');
    expect(doubts).toEqual({ unreadable: 0, trimmed: false, noCycloneRow: false, damaged });
    expect(hasMalaysiaDoubt(doubts)).toBe(damaged > 0);
    expect(malaysiaWarningsHoldMs(readList(rows), inMalaysia('2026-12-29T17:00:00'), 5 * MINUTE, MINUTE)).toBe(damaged > 0 ? MINUTE : 5 * MINUTE);
  });
});

describe('a gap with a broken end after it', () => {
  const [later, first, , status] = recordedMalaysia('2026-12-14T09:42Z');
  it.each(['x', '2026-12-14T00:00:00', null])('still has its next start, in both orders: %s', valid_to => {
    for (const rows of [[{ ...later, valid_to }, first, status], [status, first, { ...later, valid_to }]]) {
      const starts = { iso: '2026-12-15T00:00:00+08:00' };
      expect(at(rows, '2026-12-14T20:00:00')).toMatchObject({ warnings: [{ end: { state: valid_to === null ? 'none' : 'unusable' }, starts }], over: [] });
      expect(at(rows, '2026-12-14T17:59:59').warnings[0]).not.toHaveProperty('starts');
      expect(at(rows, '2026-12-15T00:00:00').warnings[0]).not.toHaveProperty('starts');
      // A row that is missing can be a period that runs now
      expect(at([...rows, null], '2026-12-14T20:00:00').warnings[0]).not.toHaveProperty('starts');
    }
  });

  it('has none when its ends as a whole contradict the issue time', () => {
    const rows = withPeriods(['2026-12-28T10:00:00', '2026-12-28T12:00:00'], ['2026-12-28T13:00:00', '2026-12-28T14:00:00']);
    const { warnings: [warning] } = at(rows, '2026-12-28T12:30:00');
    expect(warning.end).toEqual({ state: 'unusable' });
    expect(warning).not.toHaveProperty('starts');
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

describe('the comparison with the text', () => {
  const text = 'Rain until Tuesday, 29 December 2026.';
  it('takes a day with no hour to its last second, and an hour as it is', () => {
    expect(endsInText(text)).toEqual({ latestMs: inMalaysia('2026-12-29T23:59:59'), unread: [] });
    expect(endsInText(`${text} Wind until 6:00 PM; Wednesday, 30 December 2026.`).latestMs).toBe(inMalaysia('2026-12-30T18:00:00'));
    expect(endsInText('Rain until 9:00 PM.')).toEqual({ latestMs: undefined, unread: ['until 9:00 PM.'] });
  });

  it('refuses an end at noon, and takes the last second', () => {
    const published = (valid_to: string): number => malaysiaTime(valid_to)!.ms;
    expect(published('2026-12-29T12:00:00')).toBeLessThan(endsInText(text).latestMs!);
    expect(published('2026-12-29T23:59:59')).toBeGreaterThanOrEqual(endsInText(text).latestMs!);
    // Our own reader says the same: the first is a conflict, the second none
    const endFor = (valid_to: string): object => at([malaysiaRow({ issued: '2026-12-29T10:00:00', valid_from: null, text_en: text, valid_to }), noAdvisory()], '2026-12-29T10:30:00').warnings[0].end;
    expect(endFor('2026-12-29T12:00:00')).toHaveProperty('textSays');
    expect(endFor('2026-12-29T23:59:59')).not.toHaveProperty('textSays');
  });
});

it('no certain end is before the one that the text gives, in the recorded lists', () => {
  let compared = 0;
  for (const name of ['2026-12-29T06:45Z', '2026-12-29T08:40Z', '2026-12-14T09:42Z', '2025-07-19'] as const) {
    for (const { bulletin, end } of malaysiaWarningsAt(readList(recordedMalaysia(name)), 0).warnings) {
      const { latestMs, unread } = endsInText(String(bulletin.textEn));
      expect(unread).toEqual([]);
      if (latestMs === undefined || end.state !== 'certain') continue;
      compared++;
      // With no help from the text: a conflict would have set the end from it
      expect(end).not.toHaveProperty('textSays');
      expect(end.ms).toBeGreaterThanOrEqual(latestMs);
    }
  }
  expect(compared).toBe(11);
});
