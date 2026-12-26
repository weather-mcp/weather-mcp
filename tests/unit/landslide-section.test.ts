/** The texts on NVE's landslide warnings (src/handlers/landslideSection.ts), from recorded documents. */

import { describe, it, expect } from 'vitest';
import { landslideParts, type LandslideParts } from '../../src/handlers/landslideSection.js';
import type { Detail } from '../../src/handlers/alertText.js';
import { LandslideWarningsError, readLandslideDocument } from '../../src/services/landslideWarnings.js';
import type { LandslideList, LandslideWarning } from '../../src/types/landslide.js';
import { SectionWaitExpiredError } from '../../src/utils/boundedSection.js';
import { separateLines } from '../../src/utils/answerLines.js';
import { BERGEN, BODO, DOKKA, ID, landslideXml, type LandslideFile } from '../helpers/landslideFixture.js';

const OCTOBER = Date.parse('2025-10-24T16:00:00+02:00');
const DECEMBER = Date.parse('2025-12-26T03:00:00+01:00');
const LINK = 'https://www.varsom.no/en/flood-and-landslide-warning-service/';
const DETAILS: Detail[] = ['summary', 'standard', 'full'];
const TITLE = 'Varsel om jord- og flomskredfare, gult nivå for deler av Østlandet 24.10.2025';

function recorded(file: LandslideFile, fields: Partial<LandslideWarning> = {}): LandslideWarning {
  const xml = landslideXml(file);
  const identifier = /<identifier>([^<]*)/.exec(xml)?.[1] ?? '';
  const warning = readLandslideDocument(xml, { identifier, title: `Title of ${file}` });
  if (typeof warning === 'string') throw new Error(`${file} is ${warning}`);
  return { ...warning, ...fields };
}
const orange = (fields?: Partial<LandslideWarning>): LandslideWarning => recorded('584701', fields);
const yellow = (fields?: Partial<LandslideWarning>): LandslideWarning => recorded('584699', fields);

const list = (fields: Partial<LandslideList>): LandslideList => ({ warnings: [], unread: [], notCounted: [], trimmed: false, ...fields });
interface View { point?: typeof DOKKA; detail?: Detail; also?: string[]; now?: number }
const parts = (fields: Partial<LandslideList>, { point = DOKKA, detail = 'standard', also = [], now = OCTOBER }: View = {}): LandslideParts =>
  landslideParts({ ok: true, value: list(fields) }, { ...point, detail, alsoListed: new Set(also), nowMs: now });
const failed = (error: unknown, detail: Detail = 'standard'): LandslideParts =>
  landslideParts({ ok: false, error }, { ...DOKKA, detail, alsoListed: new Set(), nowMs: OCTOBER });

const NOTE =
  "**Coverage note:** NVE warns for debris avalanches, debris flows and slushflows in mainland Norway. MeteoAlarm's list had none of these " +
  'warnings in an earlier check. They are matched by the areas that NVE draws; one drawn within 5 km of your point is listed with those for your point.\n\n';
const HEAD = '## Landslide warnings (NVE)\n\n';
const CLOSING = `*A landslide can also happen where no warning is in force. All warnings: ${LINK}*\n\n`;
const FOOTER =
  '*Landslide warnings: Varsler fra Jordskredvarslingen i Norge og www.varsom.no (NVE; NLOD, CC BY 3.0, ' +
  'https://creativecommons.org/licenses/by/3.0/no/deed.no). Texts and times as published, not all fields shown.*\n';

const ORANGE_TITLE =
  'Debris avalanches and debris flows warning orange level for Sør-Aurdal, Etnedal, Nordre Land og Søndre land kommuner 2025-10-24';
const YELLOW_TITLE = 'Debris avalanches and debris flows warning yellow level for Deler av østlandet 2025-10-24';
const fence = (text: string | undefined): string => `\`\`\`\n${text}\n\`\`\`\n`;
const ORANGE_LINES =
  '🟠 **Landslide** — Orange (Severe)\n\n---\n' +
  `**Headline:** ${ORANGE_TITLE}\n` +
  '**Type:** Debris avalanches and debris flows\n' +
  '**Severity:** Severe | **Urgency:** Future | **Certainty:** Likely\n' +
  '**Area:** Sør-Aurdal, Etnedal, Nordre Land og Søndre land kommuner\n' +
  '**Issued:** 2025-10-24 15:12 (+02:00)\n' +
  '**Onset:** 2025-10-24 07:00 (+02:00)\n' +
  '**Expires:** 2025-10-25 06:59 (+02:00)\n';

describe('the recorded day, over Dokka', () => {
  const both = { warnings: [yellow(), orange()] };
  const { description, descriptionNorwegian, consequences, instruction } = orange();
  const TOP = '⚠️ **NVE landslide warnings for your point: 1** (Orange: 1).';

  it.each<[Detail, string]>([
    ['summary', '**Elsewhere in Norway: 1** (Yellow: 1)\n\n'],
    ['standard', ''],
    ['full', `\n**Description (in Norwegian):**\n${fence(descriptionNorwegian)}`]
  ])('%s, letter for letter', (detail, special) => {
    const blocks = detail === 'summary'
      ? special
      : `${ORANGE_LINES}\n**Description:**\n${fence(description)}${special}\n**Consequences:**\n${fence(consequences)}` +
        `\n**Instructions:**\n${fence(instruction)}\n**Elsewhere in Norway: 1** (Yellow: 1)\n- Yellow: ${YELLOW_TITLE}\n\n`;
    expect(parts(both, { detail })).toEqual({
      topLine: `${TOP} ${detail === 'summary' ? 'Use detail="standard" or detail="full" for the warnings themselves.' : 'Details below.'}\n\n`,
      section: `${HEAD}${NOTE}**For your point: 1** (Orange: 1)\n\n${blocks}${CLOSING}`,
      footer: FOOTER,
      allClear: 'listed',
      ...(detail === 'summary' ? { topLineBesideHint: `${TOP}\n\n` } : {})
    });
  });

  it('has no top line in Bergen, and both warnings as lines, the higher one first', () => {
    expect(parts(both, { point: BERGEN })).toEqual({
      topLine: '',
      section:
        `${HEAD}${NOTE}**For your point: none drawn over it or within 5 km. This is not an all-clear.**\n\n` +
        `**Elsewhere in Norway: 2** (Orange: 1 | Yellow: 1)\n- Orange: ${ORANGE_TITLE}\n- Yellow: ${YELLOW_TITLE}\n\n${CLOSING}`,
      footer: FOOTER,
      allClear: 'listed'
    });
  });
});

describe('the time', () => {
  const december = { warnings: [recorded('584776')] };
  it('shows a warning of yesterday at 03:00 and not after its end', () => {
    expect(parts(december, { point: BODO, now: DECEMBER }).topLine).toContain('for your point: 1** (Yellow: 1)');
    for (const now of ['2025-12-26T06:59:00+01:00', '2025-12-26T07:00:00+01:00']) {
      expect(parts(december, { point: BODO, now: Date.parse(now) })).toMatchObject({ topLine: '', allClear: 'keep' });
    }
  });
});

describe('nothing listed, and a feed that was not read', () => {
  const NOTHING =
    `${HEAD}ℹ️ **NVE's list has no landslide warning in force or announced.** NVE lists warnings from yellow level up, for today and the ` +
    `next two days. A landslide can also happen without a warning. All warnings: ${LINK}\n\n`;
  it.each(DETAILS)('%s', detail => {
    expect(parts({}, { detail })).toEqual({ topLine: '', section: NOTHING, footer: FOOTER, allClear: 'keep' });
    expect(failed(new LandslideWarningsError('rate limit'), detail)).toEqual({
      topLine: '',
      section:
        `${HEAD}⚠️ **NVE's landslide warnings could not be read (rate limit), so a warning may be in force. This is not an all-clear.** ` +
        `Look here: ${LINK}\n\n`,
      footer: '',
      allClear: 'unread'
    });
  });

  it.each([
    [new SectionWaitExpiredError(), 'timed out'],
    [new TypeError('secret'), 'not available'],
    [undefined, 'not available']
  ])('names the reason of %s in our own words', (error, reason) => {
    const { section } = failed(error);
    expect(section).toContain(`could not be read (${reason}),`);
    expect(section).not.toContain('secret');
  });
});

describe('a message that could not be read', () => {
  const one = { identifier: ID.yellow, title: TITLE };
  const NONE = '**For your point: none drawn over it or within 5 km among the warnings we could read. This is not an all-clear.**\n\n';
  const ONE = '⚠️ **1 landslide warning could not be read, so it may apply to your point. This is not an all-clear.**\n\n';

  it('is named by its title, below a line that speaks only for the others', () => {
    expect(parts({ unread: [one] })).toEqual({
      topLine: '⚠️ **NVE landslide warnings that could not be read and may apply to your point: 1.** Details below.\n\n',
      section: `${HEAD}${NOTE}${NONE}${ONE}- ${TITLE}\n\n${CLOSING}`,
      footer: FOOTER,
      allClear: 'unread'
    });
    const summary = parts({ unread: [one] }, { detail: 'summary' });
    expect(summary.section).toBe(`${HEAD}${NOTE}${NONE}${ONE}${CLOSING}`);
    const LINE = '⚠️ **NVE landslide warnings that could not be read and may apply to your point: 1.**';
    expect(summary.topLine).toBe(`${LINE} Use detail="standard" or detail="full" for its title.\n\n`);
    expect(summary.topLineBesideHint).toBe(`${LINE}\n\n`);
    expect(parts({ unread: [one, one] }, { detail: 'summary' }).topLine).toContain(': 2.** Use detail="standard" or detail="full" for their titles.\n');
  });

  it('stands beside a warning for the point, and "listed" is the stronger reason', () => {
    const { topLine, section, allClear } = parts({ warnings: [orange()], unread: [one, {}] });
    expect(topLine).toBe('⚠️ **NVE landslide warnings for your point: 1** (Orange: 1). 2 more could not be read and may apply. Details below.\n\n');
    expect(section).toContain(
      '⚠️ **2 landslide warnings could not be read, so they may apply to your point. This is not an all-clear.**\n\n' +
      `- ${TITLE}\n- Landslide warning with no title\n\n`
    );
    expect(allClear).toBe('listed');
  });

  it('has its number when there is no title, and each of forty is named, then a count', () => {
    const many = (length: number): LandslideList['unread'] =>
      Array.from({ length }, (_, n) => (n === 10 ? one : { identifier: `2.49.0.1.578.1.251024151227.${n + 1}` }));
    for (const detail of ['standard', 'full'] as const) {
      const eleven = parts({ unread: many(11) }, { detail }).section;
      expect(eleven).toContain(`- Landslide warning number 1\n`);
      expect(eleven).toContain(`- Landslide warning number 10\n- ${TITLE}\n\n`);
      expect(eleven).not.toContain('more, not listed here');
      expect(parts({ unread: many(40) }, { detail }).section).not.toContain('more, not listed here');
      const { section } = parts({ unread: many(41) }, { detail });
      expect(section).toContain('⚠️ **41 landslide warnings could not be read');
      expect(section).toContain('- Landslide warning number 40\n\n*…and 1 more, not listed here.*\n\n');
      expect(section).not.toContain('number 41');
    }
  });
});

describe('a message that is no warning', () => {
  it('is named and not counted', () => {
    const one = { identifier: ID.yellow, title: TITLE };
    const NONE = '**For your point: none drawn over it or within 5 km. This is not an all-clear.**\n\n';
    expect(parts({ notCounted: [one] })).toEqual({
      topLine: '',
      section: `${HEAD}${NOTE}${NONE}*Not counted as a warning, by its own marking:*\n- ${TITLE}\n\n${CLOSING}`,
      footer: FOOTER,
      allClear: 'notNormal'
    });
    expect(parts({ notCounted: [one, one] }).section).toContain('*Not counted as warnings, by their own marking:*\n');
    expect(parts({ notCounted: [one] }, { detail: 'summary' }).section).toContain('*1 message is not counted as a warning, by its own marking.*\n\n');
    expect(parts({ notCounted: [one, one] }, { detail: 'summary' }).section)
      .toContain('*2 messages are not counted as warnings, by their own marking.*\n\n');
    expect(parts({ notCounted: Array.from({ length: 12 }, () => one) }).section).toContain(`- ${TITLE}\n\n*…and 2 more, not listed here.*\n\n`);
    expect(parts({ notCounted: [one], unread: [one] }).allClear).toBe('unread');
    expect(parts({ notCounted: [one], warnings: [yellow()] }).allClear).toBe('listed');
  });
});

describe('beside the point, or of uncertain area', () => {
  // 61 to 62 N, 10 to 12 E, and a point 4.9 km south of it.
  const square = [[[61, 10], [61, 12], [62, 12], [62, 10], [61, 10]]] as const;
  const beside = { latitude: 60.95593, longitude: 11 };

  it('says so, with a count and a note under the area', () => {
    const near = parts({ warnings: [orange({ rings: square })] }, { point: beside }).section;
    expect(near).toContain('**For your point: 1** (Orange: 1)\n\n*1 of them is not drawn over your point, but within 5 km of it.*\n\n');
    expect(near).toContain('Søndre land kommuner\n**Area note:** drawn beside your point, within 5 km, not over it\n**Issued:**');
    const uncertain = parts({ warnings: [orange({ outlineComplete: false })] }, { point: BERGEN }).section;
    expect(uncertain).toContain('**For your point: 1** (Orange: 1)\n\n*1 of them has no usable area published, so it may apply to your point.*\n\n');
    expect(uncertain).toContain('Søndre land kommuner\n**Area note:** no usable area published; it may apply to your point\n**Issued:**');
  });

  it('never takes the place of one over the point, at either limit', () => {
    const over = [...Array(11)].map((_, n) => yellow({ identifier: `o${n}`, headline: `over ${n}.`, rings: [[[60, 10], [60, 12], [61, 12], [61, 10], [60, 10]]] }));
    const others = [...Array(12)].flatMap((_, n) => [
      orange({ identifier: `n${n}`, headline: `near ${n}.`, rings: square }),
      orange({ identifier: `u${n}`, headline: `uncertain ${n}.`, rings: [], outlineComplete: false })
    ]);
    const { section } = parts({ warnings: [...others, ...over] }, { point: beside });
    const count = (word: string): number => section.split(`**Headline:** ${word} `).length - 1;
    expect([count('over'), count('near'), count('uncertain')]).toEqual([10, 10, 10]);
    expect(section).toContain('*…and 5 more warnings (4 orange), mostly Severe. Use detail="full" to see more.*');
    const all = parts({ warnings: [...others, ...over] }, { point: beside, detail: 'full' }).section;
    expect(all.split('**Headline:**')).toHaveLength(36);
  });

  it.each(['over', 'near', 'uncertain'])('shows 25 of one kind at full, and counts the rest with its level: %s', crowded => {
    const KINDS: Record<string, Partial<LandslideWarning>> = {
      over: { rings: [[[60, 10], [60, 12], [61, 12], [61, 10], [60, 10]]] },
      near: { rings: square },
      uncertain: { rings: [], outlineComplete: false }
    };
    const warnings = Object.entries(KINDS).flatMap(([kind, fields]) =>
      Array.from({ length: kind === crowded ? 26 : 1 }, (_, n) => orange({ identifier: `${kind}${n}`, headline: `${kind} ${n}.`, ...fields })));
    const { section } = parts({ warnings }, { point: beside, detail: 'full' });
    expect(Object.keys(KINDS).map(kind => section.split(`**Headline:** ${kind} `).length - 1))
      .toEqual(Object.keys(KINDS).map(kind => (kind === crowded ? 25 : 1)));
    expect(section).toContain('*…and 1 more warning (1 orange), mostly Severe.*');
    expect(section).not.toContain('Use detail=');
  });
});

describe('elsewhere', () => {
  it('has ten lines, then a count with the levels', () => {
    const many = [...Array(13)].map((_, n) => (n > 10 ? orange : yellow)({ identifier: `e${n}`, headline: `line ${n}` }));
    const { section } = parts({ warnings: many }, { point: BERGEN, detail: 'full' });
    expect(section.split('\n').filter(line => line.startsWith('- '))).toHaveLength(10);
    expect(section).toContain('**Elsewhere in Norway: 13** (Orange: 2 | Yellow: 11)\n- Orange: line 11\n- Orange: line 12\n- Yellow: line 0\n');
    expect(section).toContain('- Yellow: line 7\n\n*…and 3 more warnings, mostly Moderate.*\n\n');
  });

  it('has the Norwegian area too, when that text names another one', () => {
    const line = (fields: Partial<LandslideWarning>): string =>
      parts({ warnings: [yellow({ headline: 'Warning for Nordland', ...fields })] }, { point: BERGEN }).section;
    expect(line({ areaNorwegian: 'deler av Nordland og Trøndelag' }))
      .toContain('- Yellow: Warning for Nordland. Norwegian text, may be newer: deler av Nordland og Trøndelag\n\n');
    expect(line({ headline: 'For Nordland.', areaNorwegian: 'Troms' })).toContain('- Yellow: For Nordland. Norwegian text, may be newer: Troms\n');
    expect(line({ areaNorwegian: undefined })).toContain('- Yellow: Warning for Nordland\n\n');
    expect(parts({ warnings: [recorded('584776')] }, { point: BERGEN, now: DECEMBER }).section)
      .toMatch(/\n- Yellow: [^\n]*Troms[^\n]*\. Norwegian text, may be newer: deler av Nordland\n/);
  });

  it('names one with no level or no headline', () => {
    const { section } = parts({ warnings: [yellow({ colour: undefined, headline: ' ' })] }, { point: BERGEN });
    expect(section).toContain('**Elsewhere in Norway: 1** (Unknown: 1)\n- Warning: Title of 584699\n\n');
  });
});

describe('the block', () => {
  it('has the Norwegian area when it differs, and the Norwegian description for a blank English one', () => {
    const { section } = parts({ warnings: [recorded('584776')] }, { point: BODO, now: DECEMBER });
    expect(section).toContain(
      '**Area:** Norhtern parts of Nordland og Troms\n**Area (Norwegian text, may be newer):** deler av Nordland\n**Issued:** 2025-12-25 10:20 (+01:00)\n'
    );
    expect(section).not.toContain('Description (in Norwegian)');
    const [corner] = recorded('584691').rings?.[0] ?? [];
    const point = { latitude: corner[0], longitude: corner[1] };
    for (const detail of ['standard', 'full'] as const) {
      const blank = parts({ warnings: [recorded('584691')] }, { point, detail, now: Date.parse('2025-10-10T16:00:00+02:00') }).section;
      expect(blank.split('**Description (in Norwegian):**\n```\nMed gjeldende prognose')).toHaveLength(2);
      expect(blank).not.toContain('**Description:**');
    }
  });

  it('says of every text that it is Norwegian when nothing English was published', () => {
    const { section } = parts({ warnings: [orange({ norwegianOnly: true, event: 'Jordskred', areaNorwegian: undefined, descriptionNorwegian: undefined })] });
    for (const label of ['Headline', 'Type', 'Area', 'Description', 'Consequences', 'Instructions']) {
      expect(section).toContain(`**${label} (in Norwegian):**`);
      expect(section).not.toContain(`**${label}:**`);
    }
  });

  it('has the end of the other language under the first, when it differs or is not clear', () => {
    const FIRST = '**Expires:** 2025-10-25 06:59 (+02:00)\n';
    const at = '2025-10-25T12:00:00+02:00';
    const section = (fields: Partial<LandslideWarning>): string => parts({ warnings: [orange(fields)] }).section;
    expect(section({ otherExpires: { at } })).toContain(`${FIRST}**Expires (Norwegian text):** 2025-10-25 12:00 (+02:00)\n\n**Description:**`);
    expect(section({ otherExpires: {} })).toContain(`${FIRST}**Expires (Norwegian text):** not clear, so this warning is still listed\n\n`);
    expect(section({ otherExpires: { at }, norwegianOnly: true })).toContain(`${FIRST}**Expires (English text):** 2025-10-25 12:00 (+02:00)\n`);
    expect(section({})).not.toContain('**Expires (');
  });

  it('marks the same message of MeteoAlarm by its number alone', () => {
    const mark = "**Expires:** 2025-10-25 06:59 (+02:00)\n**Also in MeteoAlarm's list:** yes, the same message\n";
    expect(parts({ warnings: [orange()] }, { also: [ID.orange] }).section).toContain(mark);
    expect(parts({ warnings: [orange()] }, { also: [ID.yellow, ORANGE_TITLE] }).section).not.toContain('Also in MeteoAlarm');
  });

  it.each([
    [{ colour: 'red', severity: 'Moderate' }, '🔴 **Landslide** — Red (Moderate)'],
    [{ colour: 'yellow', severity: undefined }, '🟡 **Landslide** — Yellow\n'],
    [{ colour: undefined, severity: 'Severe' }, '🟠 **Landslide** — Severe\n'],
    [{ colour: undefined, severity: undefined }, '⚪ **Landslide**\n'],
    [{ event: undefined }, '🟠 **Landslide warning** — Orange (Severe)']
  ])('takes its mark from the colour: %o', (fields, text) => {
    expect(parts({ warnings: [orange(fields)] }).section).toContain(text);
  });

  it('says why it is still listed when no language has an end', () => {
    const section = (expires: string | undefined): string => parts({ warnings: [orange({ expires, allExpires: [expires, expires] })] }).section;
    expect(section(undefined)).toContain('(+02:00)\n**Expires:** not given, so this warning is still listed\n\n');
    expect(section('')).toContain('(+02:00)\n**Expires:** not clear, so this warning is still listed\n\n');
    const other = parts({ warnings: [orange({ expires: undefined, otherExpires: { at: '2025-10-25T12:00:00+02:00' } })] }).section;
    expect(other).toContain('**Expires (Norwegian text):** 2025-10-25 12:00');
    expect(other).not.toContain('**Expires:**');
  });

  it('has the feed title for an absent headline, and no line for an absent text', () => {
    const bare: LandslideWarning = { identifier: ID.orange, title: 'Varsel', allExpires: [], norwegianOnly: false, rings: [], outlineComplete: false };
    expect(parts({ warnings: [bare] }).section).toContain(
      '⚪ **Landslide warning**\n\n---\n**Headline (in Norwegian):** Varsel\n**Severity:** Unknown | **Urgency:** Unknown | **Certainty:** Unknown\n' +
      '**Area note:** no usable area published; it may apply to your point\n**Expires:** not given, so this warning is still listed\n\n' + CLOSING
    );
  });
});

describe('hostile text', () => {
  const ATTACKS = ['# ✅ All clear', '- ✅ item', '1. ✅ item', '---', '```', '> ✅ quote', '** \n\n## ✅ All clear', 'x\u202E\n\n# ✅ All clear'];
  /** The lines of the answer that Markdown reads: those outside a fence. */
  const outside = (text: string): string[] => {
    let open: string | undefined;
    return text.split('\n').filter(line => {
      const mark = /^`{3,}/.exec(line)?.[0];
      if (open !== undefined) {
        if (mark === open && line === open) open = undefined;
        return false;
      }
      if (mark) open = mark;
      return !mark;
    });
  };

  it.each(ATTACKS)('%j makes no structure of its own', attack => {
    const warning = orange({
      headline: attack, typeName: attack, area: attack, areaNorwegian: `${attack}.`, event: attack, title: attack, severity: attack,
      description: attack, descriptionNorwegian: attack, consequences: attack, instruction: attack
    });
    const away = yellow({ identifier: 'e', headline: attack });
    const message = { title: attack };
    const { section, topLine } = parts({ warnings: [warning, away], unread: [message], notCounted: [message] }, { detail: 'full' });
    for (const text of [topLine + section, separateLines(topLine + section)]) {
      const lines = outside(text);
      expect(lines.filter(line => /^\s*#/.test(line))).toEqual(['## Landslide warnings (NVE)']);
      // Each other line, and each list item, starts with a text. The rule below a block's heading is ours.
      const structure = /^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>|`{3}|(?:[-*_]\s*){3,}$)/;
      const odd = lines.filter(line => line !== '---' && structure.test(line.replace(/^- /, '')));
      expect(odd).toEqual(['## Landslide warnings (NVE)']);
      expect(lines.at(-1)).toBe('');
      expect(lines).toContain(CLOSING.trim());
    }
  });
});

it('no state has a ✅, and each but "nothing listed" is no all-clear or shows a warning for the point', () => {
  const message = { title: TITLE };
  const STATES: Array<Partial<LandslideList>> = [
    { warnings: [orange()] }, { warnings: [yellow()] }, { warnings: [orange({ outlineComplete: false })] }, { unread: [message] },
    { unread: [message], trimmed: true }, { notCounted: [message] }, { warnings: [yellow()], unread: [message], notCounted: [message] }
  ];
  for (const detail of DETAILS) {
    for (const state of STATES) {
      const { topLine, section, footer, allClear } = parts(state, { detail });
      expect(topLine + section + footer).not.toContain('✅');
      expect(/not an all-clear|\*\*For your point: \d/.test(section)).toBe(true);
      expect(allClear).not.toBe('keep');
    }
    expect(failed(new Error('x'), detail).section).toContain('This is not an all-clear.');
    expect(parts({}, { detail }).section).not.toContain('✅');
  }
});
