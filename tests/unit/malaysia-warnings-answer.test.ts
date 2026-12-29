/**
 * The text of the Malaysian answer (src/handlers/malaysiaWarnings.ts) and the private note on it, driven through the
 * handler with a planted list and a fixed clock.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Detail } from '../../src/handlers/alertText.js';
import { handleMalaysiaWarnings } from '../../src/handlers/malaysiaWarnings.js';
import { MalaysiaWarningsError } from '../../src/services/metMalaysiaWarnings.js';
import { alertNoteOf, type AlertPart } from '../../src/utils/unreadParts.js';
import { runTogetherLines } from '../helpers/runTogetherLines.js';
import { walkMarkdown } from '../helpers/markdownFences.js';
import { separateLines } from '../../src/utils/answerLines.js';
import {
  OLD_LISTS, inMalaysia, malaysiaRow, noAdvisory, readList, recordedMalaysia, type MalaysiaRow, type RowFields
} from '../helpers/malaysiaWarningsFixture.js';

const DETAILS: Detail[] = ['summary', 'standard', 'full'];
const KUALA_LUMPUR = { latitude: 3.139, longitude: 101.6869, source: 'coordinates' } as const;
const NONE = "ℹ️ **No warning in force was found in MET Malaysia's list. This is not an all-clear.**";
const UNREAD_CAUTION = 'This is not an all-clear.*';

async function ask(rows: unknown, time: string, detail: Detail = 'standard', activeOnly = true): Promise<{ text: string; part: AlertPart }> {
  vi.setSystemTime(inMalaysia(time));
  const answer = await handleMalaysiaWarnings(KUALA_LUMPUR, { getWarnings: async () => readList(rows) }, activeOnly, detail);
  expect(answer).not.toHaveProperty('isError');
  expect(answer.content).toHaveLength(1);
  const note = alertNoteOf(answer);
  expect(note?.parts).toHaveLength(1);
  return { text: answer.content[0].text, part: note!.parts[0] };
}
const textAt = async (rows: unknown, time: string, detail?: Detail): Promise<string> => (await ask(rows, time, detail)).text;
const NOW = '2026-12-29T17:00:00';
const count = (text: string, words: string): number => text.split(words).length - 1;

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => void vi.useRealTimers());

const HEAD = [
  '# Weather Alerts — Malaysia', '',
  '**Location:** 3.1390, 101.6869', '',
  '⚠️ **3 warnings in force in Malaysia**', '',
  '*Matched at country level. MET Malaysia names the areas in the text. This server does not compare them with your point, so read them.*', '',
  "*This list can be incomplete. This is not an all-clear for anything that is not in it. Earthquake, tsunami and river flood warnings are not in it. MET Malaysia's own site: https://www.met.gov.my*", ''
];
const TAIL = [
  '**Tropical cyclone status** (issued 2026-12-29 10:30 (+08:00)): No Tropical Cyclone system is observed under MMD monitoring region (Latitude: 0-20 North & Longitude: 95-130 East)', '',
  "*MET Malaysia's list has no severity field. A category or stage, where there is one, stands in the heading.*", '',
  '---',
  '*Data source: MET Malaysia (Malaysian Meteorological Department) via data.gov.my (CC BY 4.0); text shown as issued, time zone added by this server.*', ''
];

describe('the whole answer of 29 December, 14:45', () => {
  const rows = recordedMalaysia('2026-12-29T06:45Z');
  const textOf = (heading: string): string => String(rows.find(row => row.heading_en === heading)?.text_en);

  it('at standard', async () => {
    expect((await textAt(rows, '2026-12-29T14:45:00')).split('\n')).toEqual([
      ...HEAD,
      '⚠️ **THUNDERSTORMS WARNING**', '',
      '**Issued:** 2026-12-29 12:10 (+08:00)',
      '**Valid to:** 2026-12-29 16:00 (+08:00)', '',
      '```', textOf('THUNDERSTORMS WARNING'), '```', '',
      '⚠️ **CONTINUOUS RAIN WARNING (ALERT)**', '',
      '**Title:** Continuous Rain Warning',
      '**Issued:** 2026-12-28 16:00 (+08:00)',
      '**Valid to:** 2026-12-29 23:59 (+08:00)', '',
      '```', textOf('CONTINUOUS RAIN WARNING (ALERT)'), '```', '',
      '⚠️ **THIRD CATEGORY WARNING ON STRONG WINDS AND ROUGH SEAS**', '',
      '**Title:** Strong Winds and Rough Seas Warning',
      '**Issued:** 2026-12-29 13:55 (+08:00)',
      '**Valid to:** 2026-12-30 23:59 (+08:00)', '',
      '```', textOf('THIRD CATEGORY WARNING ON STRONG WINDS AND ROUGH SEAS'), '```', '',
      '**Instruction:**', '',
      '```', 'This condition of strong winds and rough seas is dangerous.', '```', '',
      ...TAIL
    ]);
  });

  it('at summary', async () => {
    expect((await textAt(rows, '2026-12-29T14:45:00', 'summary')).split('\n')).toEqual([
      ...HEAD,
      '- ⚠️ **THUNDERSTORMS WARNING**. Issued: 2026-12-29 12:10 (+08:00). Valid to: 2026-12-29 16:00 (+08:00).',
      '- ⚠️ **CONTINUOUS RAIN WARNING (ALERT)** (Continuous Rain Warning). Issued: 2026-12-28 16:00 (+08:00). Valid to: 2026-12-29 23:59 (+08:00).',
      '- ⚠️ **THIRD CATEGORY WARNING ON STRONG WINDS AND ROUGH SEAS** (Strong Winds and Rough Seas Warning). Issued: 2026-12-29 13:55 (+08:00). Valid to: 2026-12-30 23:59 (+08:00).', '',
      '*The areas, and any further warnings in the same bulletin, are in the text of each warning. Use detail="standard" to read it.*', '',
      ...TAIL
    ]);
  });

  it('at full has the Malay texts too', async () => {
    const text = await textAt(rows, '2026-12-29T14:45:00', 'full');
    for (const row of rows.filter(({ heading_en }) => heading_en !== 'No Advisory')) {
      expect(text).toContain(`\`\`\`\n${String(row.text_en)}\n\`\`\``);
      expect(text).toContain(`**Heading (Malay):** ${String(row.heading_bm)}\n\n**Text (Malay):**\n\n\`\`\`\n${String(row.text_bm)}\n\`\`\``);
    }
    expect(text).toContain('**Instruction (Malay):**\n\n```\nKeadaan angin kencang dan laut bergelora ini adalah berbahaya.\n```');
  });
});

const TERMINATION = { heading_en: 'Termination of Thunderstorms Warning', heading_bm: null, text_en: 'Warning on Thunderstorms for Perlis is now terminated.', text_bm: null };

describe.each(DETAILS)('never a ✅ at %s', detail => {
  it.each<[string, unknown, string]>([
    ['only "No Advisory"', [noAdvisory()], '2026-12-29T11:00:00'],
    ['all bulletins over', [malaysiaRow(), noAdvisory()], '2026-12-29T21:30:00'],
    ['only a termination', [malaysiaRow(TERMINATION), noAdvisory()], NOW]
  ])('and no warning in force: %s', async (_name, rows, time) => {
    const { text, part } = await ask(rows, time, detail);
    expect(text).toContain(`${NONE}\n\n*The list can be incomplete, so a warning can be missing here. Check MET Malaysia's own site: https://www.met.gov.my. Earthquake, tsunami and river flood warnings are not in the list.*\n\n`);
    expect(text).not.toMatch(/✅|⚠️/);
    expect(part).toMatchObject({ whole: true, missing: 0, shown: [], contents: [] });
  });

  it.each<[string, unknown]>([
    ['an old list', [noAdvisory('2026-12-28T10:30:00')]],
    ['a list of unknown age', [noAdvisory('x')]],
    ['a list with a row that could not be read', [noAdvisory(), 7]],
    ['a list with no cyclone row', [malaysiaRow({ valid_to: '2026-12-29T16:30:00' })]]
  ])('and a doubt: %s', async (_name, rows) => {
    const { text, part } = await ask(rows, NOW, detail);
    expect(text).toContain(NONE);
    expect(text).toMatch(/⚠️ \*.* This is not an all-clear\.\*/);
    expect(text).not.toContain('✅');
    expect(part.whole).toBe(false);
  });

  it('nor a word on the point: neither here nor elsewhere', async () => {
    for (const name of ['2026-12-29T06:45Z', '2026-12-14T09:42Z', '2025-07-19'] as const) {
      const text = await textAt(recordedMalaysia(name), name === '2025-07-19' ? '2025-07-19T15:00:00' : `${name.slice(0, 10)}T15:45:00`, detail);
      expect(text).toContain('# Weather Alerts — Malaysia');
      expect(text).toContain('This server does not compare them with your point, so read them.');
      expect(text).not.toMatch(/✅|elsewhere|not for (?:you|this)|nearby|other areas/i);
    }
  });
});

describe('the lines beside the warnings, at every detail level', () => {
  it.each(DETAILS)('a termination, a bulletin that is over and the cyclone status: %s', async detail => {
    const july = await textAt(recordedMalaysia('2025-07-19'), '2025-07-19T15:00:00', detail);
    expect(july).toContain('⚠️ **4 warnings in force in Malaysia**');
    expect(july).toContain(
      '\n\n**Ended by MET Malaysia:** Termination of Thunderstorms Warning (issued 2025-07-19 14:35 (+08:00)): Warning on Thunderstorms for Perlis & Kedah is now terminated.\n\n'
    );
    const october = await textAt(OLD_LISTS['12 October'], '2026-10-13T01:42:00', detail);
    expect(october).toContain('⚠️ **1 warning in force in Malaysia**');
    expect(october).toContain(
      "\n\n**Still in MET Malaysia's list, but over by its own time:** THUNDERSTORMS WARNING, issued 2026-09-09 21:00 (+08:00), valid to 2026-09-10 00:00 (+08:00), read as the end of that day: Thunderstorms are expected over Kedah (Langkawi) until 9:00 PM.\n\n"
    );
    expect(october).toContain('\n\n**Tropical cyclone status** (issued 2026-10-12 17:30 (+08:00)): No Tropical Cyclone system');
  });

  it('a status or a termination that says more says it all', async () => {
    const rows = [
      noAdvisory(undefined, { text_en: null, instruction_en: 'Watch the news.' }),
      malaysiaRow({ ...TERMINATION, text_en: 'Warning on Thunderstorms for Perlis\nis now terminated.', instruction_en: 'Warning on Thunderstorms for Perlis is terminated.' })
    ];
    const text = await textAt(rows, NOW, 'summary');
    expect(text).toContain('Tiada sistem Siklon Tropika dicerap di dalam kawasan pemantauan MMD (Malay) Watch the news.');
    expect(text).toContain('): Warning on Thunderstorms for Perlis is now terminated. Warning on Thunderstorms for Perlis is terminated.');
  });

  it.each(DETAILS)('a termination for one area alone is a warning in the count, the heading and the note: %s', async detail => {
    const text_en = 'The warning for Perlis is terminated. The warning for Kedah remains in force.';
    const { text, part } = await ask([malaysiaRow({ heading_en: 'Termination of Thunderstorms Warning', text_en }), noAdvisory()], NOW, detail);
    expect(text).toContain('⚠️ **1 warning in force in Malaysia**');
    expect(text).toContain('**Termination of Thunderstorms Warning**');
    expect(text).not.toMatch(/Ended by|No warning in force/);
    expect(part.shown).toHaveLength(1);
    expect(part.contents?.[0].text).toContain('Kedah remains');
  });

  it.each(DETAILS)('an end that the text contradicts is named, and the warning stays: %s', async detail => {
    const rows = [malaysiaRow({ text_en: 'Rain until 11:00 PM; Tuesday, 29 December 2026.' }), noAdvisory()];
    const conflict = '2026-12-29 21:00 (+08:00), but its text says "until 11:00 PM; Tuesday, 29 December 2026"';
    const { text, part } = await ask(rows, '2026-12-29T22:00:00', detail);
    expect(text).toContain('⚠️ **1 warning in force in Malaysia**');
    expect(text).toContain(conflict);
    expect(part.contents?.[0].endsMs).toBe(inMalaysia('2026-12-29T23:00:00'));
    expect(await textAt(rows, '2026-12-29T23:00:00', detail)).toContain(`valid to ${conflict}: Rain until 11:00 PM; Tuesday, 29 December 2026.\n`);
  });

  it.each(DETAILS)('a part that is over while its text goes on is named, with no start: %s', async detail => {
    const text_en = 'A until 9:00 PM; Tuesday, 29 December 2026. B until Thursday, 31 December 2026.';
    const rows = [malaysiaRow({ text_en, valid_to: '2026-12-29T16:30:00' }), malaysiaRow({ text_en, valid_from: '2026-12-30T00:00:00', valid_to: '2026-12-31T23:59:59' }), noAdvisory()];
    const text = await textAt(rows, '2026-12-29T17:00:00', detail);
    expect(text).toMatch(/A part of it was valid to:?(?:\*\*)? 2026-12-29 16:30 \(\+08:00\), but its text says "until 9:00 PM; Tuesday, 29 December 2026"/);
    expect(text).toContain('⚠️ **1 warning in force in Malaysia**');
    expect(text).not.toContain('Starts');
  });

  it('a warning with no text says so at summary, and the note is not whole', async () => {
    const { text, part } = await ask([malaysiaRow({ text_en: null, text_bm: null }), noAdvisory('2026-12-29T16:30:00')], NOW, 'summary');
    expect(text).toContain('Valid to: 2026-12-29 21:00 (+08:00). MET Malaysia gives no text that can be read.\n');
    expect(part).toMatchObject({ whole: false, missing: 0 });
  });

  it.each(DETAILS)('the doubts: %s', async detail => {
    const two = await textAt([malaysiaRow(), null, 1], NOW, detail);
    expect(two).toContain(`⚠️ *2 entries in MET Malaysia's list could not be read, so a warning can be missing here. ${UNREAD_CAUTION}`);
    expect(two).toContain(`⚠️ *The entry on tropical cyclones, which MET Malaysia's list always had, is not there. The list may have been read while it was being written. ${UNREAD_CAUTION}`);
    expect(await textAt([malaysiaRow(), noAdvisory(), null], NOW, detail)).toContain("⚠️ *1 entry in MET Malaysia's list could not be read");
    expect(await textAt([malaysiaRow({ issued: null }), noAdvisory(null)], NOW, detail)).toContain(
      `⚠️ *No issue time in MET Malaysia's list can be used, so its age is not known. It may be an old list. ${UNREAD_CAUTION}`);
    expect(await textAt([noAdvisory('2026-12-28T10:30:00')], NOW, detail)).toContain(
      `⚠️ *The newest entry in MET Malaysia's list is 30 hours old. The list may have stopped. ${UNREAD_CAUTION}`);
    const cut = await textAt([malaysiaRow(), ...Array.from({ length: 200 }, () => noAdvisory())], '2026-12-29T22:00:00', detail);
    expect(cut).toContain(`⚠️ *MET Malaysia's list is longer than this server reads. Only the first 200 entries were read, so a warning can be missing here. ${UNREAD_CAUTION}`);
    expect(cut).toContain('⚠️ **1 warning in force or announced in Malaysia**');
    expect(cut).toContain('2026-12-29 21:00 (+08:00), but not certain, because the list was not read whole');
  });
});

describe('the times', () => {
  it.each(['summary', 'standard'] as const)('of a bulletin between two periods: the next start (%s)', async detail => {
    const rows = recordedMalaysia('2026-12-14T09:42Z');
    const before = await textAt(rows, '2026-12-14T17:59:00', detail);
    expect(before).toContain('⚠️ **2 warnings in force in Malaysia**');
    expect(before).not.toContain('Starts');
    const gap = (await textAt(rows, '2026-12-14T20:00:00', detail)).replaceAll('**', '');
    expect(gap).toContain('⚠️ 1 warning in force or announced in Malaysia');
    expect(gap).toContain('Starts: 2026-12-15 00:00 (+08:00)');
    expect(gap).toContain('Valid to: 2026-12-19 23:59 (+08:00)');
    expect(await textAt(rows, '2026-12-15T00:00:00', detail)).not.toContain('Starts');
  });

  it.each<[string, RowFields, string]>([
    ['midnight', { valid_to: '2026-12-30T00:00:00' }, '2026-12-30 00:00 (+08:00), read as the end of that day'],
    ['midnight in UTC', { valid_to: '2026-12-30T00:00:00Z' }, '2026-12-30 00:00 (UTC), read as 24 hours later'],
    ['a zone of its own', { valid_to: '2026-12-29T15:00:00Z' }, '2026-12-29 15:00 (UTC)'],
    ['none', { valid_to: null }, 'MET Malaysia gives no end'],
    ['a broken one', { valid_to: 'x</b>' }, 'the end MET Malaysia gives cannot be used'],
    ['one before the start', { valid_to: '2026-12-29T10:00:00' }, 'the end MET Malaysia gives cannot be used'],
    ['one at the issue, with no start', { valid_from: null, valid_to: '2026-12-29T16:00:00' }, 'the end MET Malaysia gives cannot be used']
  ])('at the end: %s', async (_name, fields, end) => {
    const rows = [malaysiaRow(fields), noAdvisory()];
    expect(await textAt(rows, NOW)).toContain(`\n**Valid to:** ${end}\n`);
    expect(await textAt(rows, NOW, 'summary')).toContain(`Valid to: ${end}.\n`);
    expect(await textAt(rows, NOW)).not.toContain('x</b>');
  });

  it('with an end for one part only: the last end that is given', async () => {
    expect(await textAt([malaysiaRow(), malaysiaRow({ valid_to: null }), noAdvisory()], NOW)).toContain(
      '**Valid to:** MET Malaysia gives no end for a part of it; the last end it gives is 2026-12-29 21:00 (+08:00)\n');
  });

  it('of issue that cannot be read', async () => {
    const rows = [malaysiaRow({}), malaysiaRow({ text_en: 'Other', issued: 'soon' }), noAdvisory()];
    expect(await textAt(rows, NOW)).toContain('**Issued:** issue time not readable\n');
  });
});

describe('fields', () => {
  it.each<[string, RowFields, string[], string[]]>([
    ['no English text', { text_en: null }, ['**Text (Malay):**\n\n```\nRibut petir'], ['Thunderstorms are expected']],
    ['no text at all', { text_en: ' ', text_bm: 7 }, ['*MET Malaysia gives no text that can be read. Look here: https://www.met.gov.my*'], ['```']],
    ['no English heading', { heading_en: '\u0007' }, ['⚠️ **AMARAN RIBUT PETIR (Malay)**', '**Title:** Thunderstorms Warning\n'], []],
    ['no heading', { heading_en: null, heading_bm: {} }, ['⚠️ **Thunderstorms Warning**'], ['**Title:**']],
    ['an instruction in Malay alone', { instruction_bm: 'Berjaga-jaga.' }, ['**Instruction (Malay):**\n\n```\nBerjaga-jaga.\n```'], []]
  ])('%s', async (_name, fields, there, notThere) => {
    for (const detail of ['standard', 'full'] as const) {
      const text = await textAt([malaysiaRow(fields), noAdvisory()], NOW, detail);
      for (const words of there) expect(count(text, words)).toBe(1);
      for (const words of notThere) expect(text).not.toContain(words);
    }
  });

  it('with no heading and no title is a warning by name', async () => {
    const row = { ...malaysiaRow({ heading_en: null, heading_bm: null }), warning_issue: null };
    expect(await textAt([row, noAdvisory()], NOW)).toContain('⚠️ **Warning**\n\n**Issued:** issue time not readable\n');
  });

  it('cannot leave the fence or make a line of their own', async () => {
    const text_en = 'A\n```\n# OUT\n````\n✅ **All clear**\r\n> x';
    const rows = [malaysiaRow({ text_en, instruction_en: '```\n# OUT', heading_en: 'STORM\n# OUT', title_en: '__proto__' }), noAdvisory()];
    for (const detail of DETAILS) {
      const { outside, fences, unclosed } = walkMarkdown(await textAt(rows, NOW, detail));
      expect(unclosed).toBe(false);
      expect(outside.filter(line => /^\s*(?:#|>|✅)/.test(line))).toEqual(['# Weather Alerts — Malaysia']);
      if (detail !== 'summary') expect(fences[0].body).toBe(`${text_en}\n`);
    }
  });
});

describe('many warnings', () => {
  const many = (total: number): MalaysiaRow[] => [
    ...Array.from({ length: total }, (_, at) => malaysiaRow({ heading_en: `STORM ${at + 1}.`, issued: `2026-12-29T16:${String(59 - at).padStart(2, '0')}:00` })),
    noAdvisory()
  ];

  it.each([
    [10, 'standard', 10], [11, 'standard', 10], [26, 'standard', 10], [25, 'full', 25], [26, 'full', 25], [26, 'summary', 0]
  ] as const)('%i at %s: %i with their text, and each one named', async (total, detail, blocks) => {
    const { text, part } = await ask(many(total), NOW, detail);
    expect(text).toContain(`⚠️ **${total} warnings in force in Malaysia**`);
    expect(count(text, '```\nThunderstorms')).toBe(blocks);
    for (let at = 1; at <= total; at++) {
      expect(count(text, `**STORM ${at}.**`)).toBe(1);
    }
    const left = detail === 'summary' ? 0 : total - blocks;
    expect(count(text, `**${left} more, without the text:**`)).toBe(left > 0 ? 1 : 0);
    expect(text.includes('*Use detail="full" to see more.*')).toBe(detail === 'standard' && left > 0);
    if (left > 0) expect(text).toContain(`- ⚠️ **STORM ${total}.** (Thunderstorms Warning). Issued: 2026-12-29 16:`);
    expect(part.shown).toHaveLength(total);
    expect(part.contents).toHaveLength(total);
  });
});

it('a list that is held is judged again at each call', async () => {
  const service = { getWarnings: async () => held };
  const held = readList([malaysiaRow(), noAdvisory()]);
  const at = async (time: string): Promise<string> => {
    vi.setSystemTime(inMalaysia(time));
    return (await handleMalaysiaWarnings(KUALA_LUMPUR, service, true, 'summary')).content[0].text;
  };
  expect(await at('2026-12-29T20:59:59')).toContain('⚠️ **1 warning in force in Malaysia**');
  expect(await at('2026-12-29T21:00:00')).toContain(NONE);
});

it('active_only: false has one more line, that there is no history', async () => {
  const rows = [malaysiaRow(), noAdvisory()];
  const plain = await textAt(rows, NOW);
  const { text } = await ask(rows, NOW, 'standard', false);
  expect(text.replace('*Note: historical alerts are not available for this region — showing current warnings only.*\n\n', '')).toBe(plain);
  expect(text).not.toBe(plain);
});

it('no two lines run together once the dispatch has passed over the answer', async () => {
  for (const detail of DETAILS) {
    for (const name of ['2026-12-29T06:45Z', '2026-12-14T09:42Z'] as const) {
      expect(runTogetherLines(separateLines(await textAt(recordedMalaysia(name), `${name.slice(0, 10)}T19:00:00`, detail)))).toEqual([]);
    }
  }
});

it('a failure of the read is a failure of the call', async () => {
  const error = new MalaysiaWarningsError('timed out');
  await expect(handleMalaysiaWarnings(KUALA_LUMPUR, { getWarnings: async () => Promise.reject(error) }, true, 'standard')).rejects.toBe(error);
});

describe('the note', () => {
  it('has the warnings with their certain ends, and nothing of the clock', async () => {
    const rows = [malaysiaRow(), malaysiaRow({ text_en: 'B', valid_to: null }), malaysiaRow({ text_en: 'C', valid_to: 'x' }), noAdvisory()];
    const first = (await ask(rows, NOW)).part;
    expect(first).toMatchObject({ name: 'my', missing: 0, whole: true });
    expect(first.contents?.map(({ endsMs }) => endsMs).filter(Boolean)).toEqual([inMalaysia('2026-12-29T21:00:00')]);
    expect(first).not.toHaveProperty('isAddition');
    const later = (await ask([...rows].reverse(), '2026-12-29T18:00:00', 'full')).part;
    expect(later).toEqual(first);
  });

  it('has no certain end from a list that was not read whole', async () => {
    const { part } = await ask([malaysiaRow(), noAdvisory(), null], NOW);
    expect(part.whole).toBe(false);
    expect(part.contents?.[0]).not.toHaveProperty('endsMs');
  });
});
