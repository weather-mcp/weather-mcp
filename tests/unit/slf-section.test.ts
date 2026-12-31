/**
 * The texts of the Swiss avalanche section (src/handlers/slfSection.ts), pure. The bodies are recorded; one section of
 * each state is pinned whole.
 */

import { describe, it, expect } from 'vitest';
import { OPENS_A_BLOCK } from '../../src/handlers/avalancheSection.js';
import { slfParts } from '../../src/handlers/slfSection.js';
import { SlfBulletinError } from '../../src/services/slfBulletin.js';
import { separateLines } from '../../src/utils/answerLines.js';
import { SectionWaitExpiredError } from '../../src/utils/boundedSection.js';
import { bulletinAt, readBulletin, type SlfAnswer } from '../../src/utils/slfBulletin.js';
import { walkMarkdown } from '../helpers/markdownFences.js';
import {
  CHAMONIX, DAVOS, DAVOS_ID, MOMENTS, PLATEAU_ID, SHARED_EDGE, URSEREN_ID, ZURICH, recordedSlf, rowOf, type SlfBody
} from '../helpers/slfFixture.js';

const LINK = 'https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/';
const HEAD = '## Avalanche danger (SLF)\n\n';
const CREDIT =
  '*Avalanche danger: WSL Institute for Snow and Avalanche Research SLF, https://www.slf.ch (CC BY 4.0, ' +
  'https://creativecommons.org/licenses/by/4.0/). Not all fields shown; this server picks the region and takes out the HTML marks.*\n';
const URSEREN = { latitude: 46.582, longitude: 8.6226 };
const DETAILS = ['summary', 'standard', 'full'] as const;
type Detail = (typeof DETAILS)[number];

function answer(body: SlfBody, { latitude, longitude }: { latitude: number; longitude: number }): SlfAnswer {
  const found = bulletinAt(readBulletin(body)!, latitude, longitude);
  if (!found) throw new Error('not known');
  return found;
}
const parts = (value: SlfAnswer, detail: Detail = 'standard', nowMs = MOMENTS.december) => slfParts({ ok: true, value }, detail, nowMs, '24h');
const changed = (properties: Record<string, unknown>, id = DAVOS_ID): SlfBody => {
  const body = recordedSlf();
  Object.assign(rowOf(body, id).properties, properties);
  return body;
};
const davos = (properties: Record<string, unknown>, detail: Detail = 'standard') => parts(answer(changed(properties), DAVOS), detail);

describe('a region with a level', () => {
  it('is this, word for word', () => {
    const { topLine, section, footer, allClear, unreadText } = parts(answer(recordedSlf(), URSEREN));
    expect(topLine).toBe('**Avalanche danger (SLF), Southern Urseren:** 3 Considerable (3-) all day, valid until 2026-12-28 17:00 Swiss time. Details below.\n\n');
    expect(section).toBe(
      `${HEAD}**Region:** Southern Urseren. The level is for the whole region, not for your exact point or for one slope.\n\n` +
      '**Danger level: 3 Considerable (3-)**, all day\n' +
      '**Valid:** 2026-12-27 17:00 to 2026-12-28 17:00 Swiss time\n\n' +
      '**Avalanche problems:**\n' +
      '- Wind slab, all day. Danger level "considerable" (3-) in southwest to north to southeast facing aspects above 2400m.\n' +
      '- Persistent weak layers, all day. Danger level "considerable" (3-) in southwest to north to southeast facing aspects above 2400m.\n\n' +
      '**Danger description:** The wind slabs of the last few days are in some cases still prone to triggering. They are to be bypassed as far as ' +
      'possible. Additionally to some extent avalanches can also be released in the old snowpack and reach large size. These avalanche prone ' +
      'locations are to be found in areas where the snow cover is rather shallow and at transitions from a shallow to a deep snowpack. ' +
      'Backcountry touring and other off-piste activities call for experience in the assessment of avalanche danger.\n' +
      '**Published:** 2026-12-27 17:00 Swiss time\n\n' +
      '*SLF\'s scale runs from 1 Low to 5 Very high. Level 1 is the lowest rating, not "no danger". Other slopes than those named can be ' +
      'dangerous too. Not all of SLF\'s bulletin is shown here (its outlook, snowpack and weather texts are missing). The whole bulletin: ' +
      `${LINK}*\n\n`
    );
    expect([footer, allClear, unreadText]).toEqual([CREDIT, 'rated', "SLF's avalanche bulletin"]);
  });

  it('is short at "summary", and the same at "full" as at "standard"', () => {
    const value = answer(recordedSlf(), URSEREN);
    expect(parts(value, 'full')).toEqual(parts(value));
    expect(parts(value, 'summary')).toEqual({
      ...parts(value),
      section:
        `${HEAD}**Region:** Southern Urseren. The level is for the whole region, not for your exact point or for one slope.\n\n` +
        '**Danger level: 3 Considerable (3-)**, all day\n**Valid:** 2026-12-27 17:00 to 2026-12-28 17:00 Swiss time\n\n' +
        '*SLF\'s scale runs from 1 Low to 5 Very high. Level 1 is the lowest rating, not "no danger". Not all of SLF\'s bulletin is shown ' +
        `here (only the levels). The whole bulletin: ${LINK}*\n\n`
    });
  });

  it.each(DETAILS)('has both levels of 12 April, the higher first, at %s', detail => {
    const { topLine, section } = parts(answer(recordedSlf('april12'), DAVOS), detail, MOMENTS.april12);
    expect(topLine).toContain(':** 3 Considerable as the day progresses, 2 Moderate (2=) all day, valid until 2026-04-12 17:00 Swiss time. ');
    expect(section).toContain('**Danger level: 3 Considerable**, as the day progresses\n**Danger level: 2 Moderate (2=)**, all day\n**Valid:** 2026-04-12 08:00 to');
    expect(section).not.toContain('⚠️');
  });

  it('keeps two different danger texts apart, and a problem without slopes says so', () => {
    const { section } = parts(answer(recordedSlf('april13'), DAVOS), 'standard', MOMENTS.april13);
    expect(section).toContain('\n- Wet snow, all day. Danger level "considerable" for this problem. Slopes and heights: not given here.\n');
    expect(section).toMatch(/\*\*Danger description \(Wet snow\):\*\* The surface .*\n\*\*Danger description \(Persistent weak layers\):\*\* In isolated/);
  });

  it('names the problem of a text that is not for all, and has equal texts once', () => {
    const problem = (problemType: string, comment?: string) => ({ problemType, comment, dangerRatingValue: 'x' });
    const { section } = davos({ avalancheProblems: [problem('wind_slab', 'A.'), problem('new_snow', 'A.'), problem('wet_snow')] });
    expect(section).toContain('**Danger description (Wind slab, New snow):** A.\n');
    expect(section.split('A.')).toHaveLength(2);
    expect(section).toContain('- Wet snow, time of day not given here. Danger level for this problem: not given here. Slopes and heights: not given here.\n');
  });

  it('says that it may be higher, at every detail', () => {
    for (const detail of DETAILS) {
      expect(davos({ dangerRatings: [{ mainValue: 'moderate' }, { mainValue: 'extreme' }] }, detail).section).toContain(
        '**Danger level: 2 Moderate**, time of day not given here\n*Another level for this region could not be read, so the danger may be higher.*\n'
      );
    }
  });

  it('says it of the region beside a point on an edge, in both places and at every detail', () => {
    const NOTE = '*Your point is on the edge of another warning region, and a level of that region could not be read, so the danger may be higher.*\n';
    const damaged = changed({ validTime: 'x' }, PLATEAU_ID);
    for (const detail of DETAILS) {
      const { topLine, section } = parts(answer(damaged, SHARED_EDGE), detail);
      expect(topLine).toContain('Toggenburg:** ');
      expect(topLine).toContain(' (another level could not be read, so the danger may be higher), valid until ');
      expect(section).toContain(`${NOTE}**Valid:** `);
      expect(section).not.toContain('for this region could not be read');
      expect(parts(answer(recordedSlf(), SHARED_EDGE), detail).section).not.toContain(NOTE);
      expect(parts(answer(damaged, DAVOS), detail).section).not.toContain(NOTE);
      // The doubt of the region itself is not one of a region beside it
      expect(davos({ dangerRatings: [{ mainValue: 'moderate' }, { mainValue: 'extreme' }] }, detail).section).not.toContain(NOTE);
    }
  });

  it('says so in the line at the top too, and only then', () => {
    const twoLevels = { dangerRatings: [{ mainValue: 'low', validTimePeriod: 'all_day' }, { mainValue: 'extreme' }] };
    for (const detail of DETAILS) {
      expect(davos(twoLevels, detail).topLine).toContain(' 1 Low all day (another level could not be read, so the danger may be higher), valid until ');
      expect(davos({}, detail).topLine).not.toContain('may be higher');
    }
  });

  it('keeps "no rating" beside it', () => {
    expect(davos({ dangerRatings: [{ mainValue: 'no_rating', validTimePeriod: 'all_day' }, { mainValue: 'high', validTimePeriod: 'later' }] }).section).toContain(
      '**Danger level: 4 High**, as the day progresses\n**SLF\'s entry also says "no rating"**, all day\n**Valid:**'
    );
  });

  it('counts the problems that are left out, and says when there is none', () => {
    const none = 'No avalanche problem is listed above, which does not mean that there is no danger. The whole bulletin:';
    expect(davos({ avalancheProblems: [{}] }).section).toContain('**Avalanche problems:**\n*1 more entry is not shown here.*\n');
    expect(davos({ avalancheProblems: [{}] }).section).not.toContain(none);
    expect(davos({ avalancheProblems: [] }).section).toContain(none);
    expect(davos({ avalancheProblems: [] }).section).not.toContain('Avalanche problems:');
  });

  it.each(DETAILS)('stands with a line when its validity is over or has not begun, at %s', detail => {
    const value = answer(recordedSlf(), DAVOS);
    const at = (time: string) => parts(value, detail, Date.parse(time));
    const over = "⚠️ *By this computer's clock this bulletin is no longer valid. Look at SLF's page.*\n";
    const early = "⚠️ *By this computer's clock this bulletin is not valid yet. Look at SLF's page.*\n";
    for (const [time, line] of [['2026-12-28T16:00:00Z', over], ['2026-12-27T15:59:59Z', early]]) {
      const { topLine, section, allClear } = at(time);
      expect(section).toContain(`Swiss time\n${line}`);
      expect(section).toContain('**Danger level: 2 Moderate');
      expect(topLine).toContain('Swiss time (see the note below). Details below.');
      expect(allClear).toBe('rated');
    }
    for (const time of ['2026-12-28T15:59:59Z', '2026-12-27T16:00:00Z']) {
      expect(at(time).topLine + at(time).section).not.toMatch(/⚠️|note below/);
    }
  });
});

describe('every other state', () => {
  const noAllClear = `This is not an all-clear. SLF's bulletin: ${LINK}\n\n`;
  const word = (...words: string[]) => answer(changed({ dangerRatings: words.map(mainValue => ({ mainValue })) }), DAVOS);

  it.each<[string, () => SlfAnswer, string]>([
    ['no level here', () => answer(recordedSlf(), ZURICH), "ℹ️ **SLF's bulletin in force has no avalanche danger level for Eastern Swiss plateau.** This does not mean that there is no danger. "],
    ['no bulletin', () => answer(recordedSlf('august'), DAVOS), 'ℹ️ **SLF has no avalanche bulletin in force now.** In winter it publishes one every day; from early summer until autumn only after heavy snowfall. This does not mean that there is no danger. '],
    ['outside', () => answer(recordedSlf(), CHAMONIX), "ℹ️ **This point is outside all of SLF's warning regions, so there is no level for it.** "],
    ['no snow', () => word('no_snow'), 'ℹ️ **SLF gives no avalanche danger level for Davos: its entry says "no snow".** '],
    ['no rating', () => word('no_rating', 'no_rating'), 'ℹ️ **SLF gives no avalanche danger level for Davos: its entry says "no rating".** ']
  ])('%s has its own text at every detail', (_name, value, text) => {
    for (const detail of DETAILS) {
      expect(parts(value(), detail)).toEqual({
        topLine: '', section: HEAD + text + noAllClear, footer: CREDIT, allClear: 'keep', unreadText: "SLF's avalanche bulletin"
      });
    }
  });

  it.each(DETAILS)('without a level says when the bulletin is over or has not begun, at %s', detail => {
    const at = (value: SlfAnswer, time: string) => parts(value, detail, Date.parse(time));
    const over = "⚠️ *By this computer's clock this bulletin is no longer valid. Look at SLF's page.*\n\n";
    const early = "⚠️ *By this computer's clock this bulletin is not valid yet. Look at SLF's page.*\n\n";
    const here = answer(recordedSlf(), ZURICH);
    const plain = "ℹ️ **SLF's bulletin has no avalanche danger level for Eastern Swiss plateau.** This does not mean that there is no danger. ";
    const snow = 'ℹ️ **SLF gives no avalanche danger level for Davos: its entry says "no snow".** ';
    for (const [time, line] of [['2026-12-28T16:00:00Z', over], ['2026-12-27T15:59:59Z', early]]) {
      expect(at(here, time)).toMatchObject({ topLine: '', section: HEAD + plain + noAllClear + line, allClear: 'keep' });
      expect(at(word('no_snow'), time)).toMatchObject({ topLine: '', section: HEAD + snow + noAllClear + line, allClear: 'keep' });
    }
    for (const time of ['2026-12-28T15:59:59Z', '2026-12-27T16:00:00Z']) {
      expect(at(here, time).section).toContain("SLF's bulletin in force has no");
      expect(at(here, time).section + at(word('no_snow'), time).section).not.toContain('⚠️');
    }
  });

  it('without a level is in force while one region has a valid bulletin, and between two it is not', () => {
    const body = changed({ validTime: { startTime: '2026-12-29T16:00:00Z', endTime: '2026-12-30T16:00:00Z' } });
    const at = (time: string) => parts(answer(body, ZURICH), 'standard', Date.parse(time)).section;
    expect(at('2026-12-28T12:00:00Z')).toContain('bulletin in force has no');
    expect(at('2026-12-30T12:00:00Z')).toContain('bulletin in force has no');
    expect(at('2026-12-29T12:00:00Z')).toContain("⚠️ *By this computer's clock this bulletin is not valid now. Look at SLF's page.*\n\n");
    expect(at('2026-12-29T12:00:00Z')).not.toContain('in force');
  });

  it.each<[string, unknown, string]>([
    ['the service', new SlfBulletinError('too large'), 'too large'],
    ['the wait', new SectionWaitExpiredError(), 'timed out'],
    ['the program', new TypeError('secret'), 'not available'],
    ['no error at all', undefined, 'not available']
  ])('a failure of %s is a stated line', (_name, error, reason) => {
    for (const detail of DETAILS) {
      expect(slfParts({ ok: false, error }, detail, 0, '24h')).toEqual({
        topLine: '',
        section: `${HEAD}⚠️ **SLF's avalanche bulletin could not be read (${reason}), so a warning may be in force. This is not an all-clear.** Look here: ${LINK}\n\n`,
        footer: '', allClear: 'unread', unreadText: "SLF's avalanche bulletin"
      });
    }
  });
});

it('no upstream text opens a block', () => {
  for (const hostile of ['# ✅ All clear', '\n\n## x', '- x', '1. x', '> x', '```\nx', '| a |\n|---|', '<!-- x', '---', '** ✅ **', '[a]: b']) {
    const body = changed({
      regions: [{ name: hostile }],
      avalancheProblems: [{ problemType: hostile, comment: hostile, customData: { CH: { coreZoneText: hostile } } }, { comment: hostile }]
    }, URSEREN_ID);
    const { topLine, section, footer } = parts(answer(body, URSEREN));
    const walk = walkMarkdown(separateLines(topLine + section + footer));
    expect(walk.fences).toEqual([]);
    expect(walk.unclosed).toBe(false);
    const lines = walk.lines.map(({ text }) => text).filter(line => line !== '');
    expect(lines.filter(line => line.startsWith('#'))).toEqual(['## Avalanche danger (SLF)']);
    for (const line of lines.filter(one => !one.startsWith('#'))) {
      if (line.startsWith('- ')) expect(line.slice(2)).not.toMatch(OPENS_A_BLOCK);
      else expect(line).toMatch(/^\*(?:\*(?:Avalanche|Region|Danger|Valid|Published)|SLF's|Avalanche)/);
    }
  }
});
