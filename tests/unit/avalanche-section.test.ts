/**
 * The texts on avalanche danger (src/handlers/avalancheSection.ts): five states, five texts, compared whole with the
 * recorded rows. Four of them say that they are no all-clear, and none has a ✅.
 */

import { afterEach, describe, it, expect, vi } from 'vitest';
import type { DistanceUnit } from '../../src/config/units.js';
import { avalancheParts, type AvalancheParts } from '../../src/handlers/avalancheSection.js';
import { AvalancheForecastError, type AvalancheFailureReason } from '../../src/services/avalancheForecast.js';
import { readDays, readRegions, type AvalancheRegion } from '../../src/utils/avalancheForecast.js';
import { SectionWaitExpiredError } from '../../src/utils/boundedSection.js';
import { walkMarkdown } from '../helpers/markdownFences.js';
import { APRIL, DECEMBER, nveRegion, recordedNve, type NveRow } from '../helpers/avalancheFixture.js';

const DETAILS = ['summary', 'standard', 'full'] as const;
type Detail = (typeof DETAILS)[number];

const LAND: AvalancheRegion = { id: 3003, name: 'Nordenskiöld Land', type: 'A' };
const VEST: AvalancheRegion = { id: 3002, name: 'Svalbard vest', type: 'B' };
const TROMSO: AvalancheRegion = { id: 3011, name: 'Tromsø', type: 'A' };
const OSLO: AvalancheRegion = { id: 3045, name: 'Oslo', type: 'B' };

const LINK = 'https://www.varsom.no/en/avalanches/avalanche-warnings/';
const FOOTER =
  '*Avalanche danger: Varsler fra Snøskredvarslingen i Norge og www.varsom.no (NVE; NLOD, CC BY 3.0, https://creativecommons.org/licenses/by/3.0/no/deed.no). Texts as published, not all fields shown.*\n';
const closing = (what: string): string =>
  `*NVE's scale runs from 1 Low to 5. Level 1 is the lowest rating, not "no danger". Not all of NVE's bulletin is shown here (${what}). The whole bulletin: ${LINK}*\n\n`;
/** The closing line when at least one slope direction or height is shown. */
const closingShown = (what = ''): string =>
  `*NVE's scale runs from 1 Low to 5. Level 1 is the lowest rating, not "no danger". Not all of NVE's bulletin is shown here${what}. The heights and slope directions are where NVE sees each problem, and other slopes can be dangerous too. The whole bulletin: ${LINK}*\n\n`;
const SOME = ' (some heights or slope directions are missing)';
const regionLine = (name: string): string =>
  `**Region:** ${name}. The level is for the whole region, not for your exact point or for one slope.\n\n`;
const NO_RATING_A =
  `ℹ️ **No avalanche rating is published for today for Tromsø.** NVE rates this region daily in winter (last winter from 1 December to 31 May). A missing rating does not mean that there is no danger. This is not an all-clear. NVE's bulletins: ${LINK}\n\n`;
const noRatingB = (name: string): string =>
  `ℹ️ **NVE does not rate avalanche danger daily for ${name}.** For this region it publishes a warning only when it expects level 4 or 5, and none is published for today. Lower levels are not announced. This is not an all-clear. NVE's bulletins: ${LINK}\n\n`;
const unread = (reason: string): string =>
  `⚠️ **NVE's avalanche forecast could not be read (${reason}), so a warning may be in force. This is not an all-clear.** Look here: ${LINK}\n\n`;
const HEADING = '## Avalanche danger (NVE)\n\n';

function parts(
  region: AvalancheRegion, rows: NveRow[], detail: Detail = 'standard', dates: readonly string[] = DECEMBER, distance?: DistanceUnit
): AvalancheParts {
  return avalancheParts({ ok: true, value: { state: 'region', region, days: readDays(rows, region.id, dates)! } }, detail, distance);
}
/** Rows with some of them changed, by index. */
const edit = (rows: NveRow[], changes: Record<number, NveRow>): NveRow[] => rows.map((row, at) => ({ ...row, ...changes[at] }));
const BAD = { DangerLevel: '7' };

const TODAY_LINES = `**Today, 2026-12-26: 3 Considerable**
**Main message:** Avoid wind-loaded areas where fresh wind slabs are accumulating. Persistent weak layers are present in the snowpack.

**Avalanche problems:**
- Wind drifted snow (slab avalanches): You can easily trigger avalanches on some steep slopes. Avalanches can get large enough to bury or even kill you (size 2). Slopes facing: N, S, SW, W, NW. Heights: all heights (above 0 m).
- Persistent weak layer (slab avalanches): You can easily trigger avalanches on a few steep slopes. Avalanches can get large enough to bury a car or destroy a small house (size 3). Remote triggering is possible. Slopes facing: N, S, SW, W, NW. Heights: all heights (above 0 m).

**NVE's advice:**
- Avoid terrain steeper than 30 degrees and runout zones. Remote triggering of avalanches is possible.
- Avoid terrain traps.

`;
const PUBLISHED = '**Published:** 2026-12-25 15:43 (as published, no time zone given)\n';
const TOMORROW_BLOCK = `**Tomorrow, 2026-12-27: 3 Considerable** (short outlook)
**Main message:** Avoid wind-loaded areas where fresh wind slabs are accumulating. Persistent weak layers are present in the snowpack.
${PUBLISHED}
`;

describe('a rated region', () => {
  const rows = (): NveRow[] => recordedNve().nordenskioldLand;
  const TOP = '**Avalanche danger (NVE), Nordenskiöld Land:** today 3 Considerable, tomorrow 3 Considerable. Details below.\n\n';

  it('standard', () => {
    expect(parts(LAND, rows())).toEqual({
      topLine: TOP,
      section: `${HEADING}${regionLine('Nordenskiöld Land')}${TODAY_LINES}${PUBLISHED}\n${TOMORROW_BLOCK}${closingShown()}`,
      footer: FOOTER,
      allClear: 'rated'
    });
  });

  it('summary: the levels only', () => {
    expect(parts(LAND, rows(), 'summary')).toEqual({
      topLine: TOP,
      section: `${HEADING}${regionLine('Nordenskiöld Land')}**Today, 2026-12-26: 3 Considerable**\n\n**Tomorrow, 2026-12-27: 3 Considerable** (short outlook)\n\n${closing('only the levels')}`,
      footer: FOOTER,
      allClear: 'rated'
    });
  });

  it('full: the mountain weather, and the Norwegian texts in fences', () => {
    const [today] = rows();
    expect(parts(LAND, rows(), 'full').section).toBe(
      `${HEADING}${regionLine('Nordenskiöld Land')}${TODAY_LINES}**Mountain weather:**
- 4-7 mm precipitation.
- Precipitation as snow.
- Moderate gale from northeast, changing to gale from the east during the afternoon.
- -11 °C to -4 °C at 700 m a.s.l.

${PUBLISHED}
**NVE's assessment (in Norwegian):**
\`\`\`
${today.AvalancheDanger as string}
\`\`\`

**Snow surface (in Norwegian):**
\`\`\`
${today.SnowSurface as string}
\`\`\`

**Weak layers (in Norwegian):**
\`\`\`
${today.CurrentWeaklayers as string}
\`\`\`

${TOMORROW_BLOCK}${closingShown()}`
    );
    const { section } = parts(LAND, edit(rows(), { 0: { LatestAvalancheActivity: 'Skred.', LatestObservations: 'Lite snø.' } }), 'full');
    expect(section).toContain('\n**Latest avalanche activity (in Norwegian):**\n```\nSkred.\n```\n\n**Latest observations (in Norwegian):**\n```\nLite snø.\n```\n');
  });

  it('today is still a short outlook, and a level with no usable word is the number alone', () => {
    const { section, topLine } = parts(LAND, edit(rows(), { 0: { IsTendency: true, DangerLevelName: 'x' } }));
    expect(section).toContain('**Today, 2026-12-26: 3** (short outlook)\n');
    expect(topLine).toContain(' today 3, tomorrow 3 Considerable.');
  });

  it('tomorrow has no rating, or could not be read', () => {
    const none = { DangerLevel: '0', RegId: 0 };
    const one = parts(LAND, edit(rows(), { 1: none }));
    expect(one.section).toContain('\n\n**Tomorrow, 2026-12-27:** no rating published. This does not mean that there is no danger.\n\n*NVE');
    expect(one.topLine).toContain(':** today 3 Considerable, tomorrow no rating. Details');
    const other = parts(LAND, edit(rows(), { 1: BAD }));
    expect(other.section).toContain('\n\n**Tomorrow, 2026-12-27:** could not be read. This is not an all-clear.\n\n*NVE');
    expect(other.topLine).toContain(':** today 3 Considerable, tomorrow could not be read. Details');
  });

  it('the third day: only when it is rated, or when it could not be read', () => {
    expect(parts(LAND, rows()).section).not.toContain('2026-12-28');
    const rated = parts(LAND, edit(rows(), { 2: { DangerLevel: '4', DangerLevelName: '4 High', RegId: 9 } }), 'summary');
    expect(rated.section).toContain('**Day after tomorrow, 2026-12-28: 4 High**\n\n');
    expect(rated.topLine).toContain('tomorrow 3 Considerable, day after tomorrow 4 High. Details');
    const bad = parts(LAND, edit(rows(), { 2: BAD }));
    expect(bad.section).toContain('**Day after tomorrow, 2026-12-28:** could not be read. This is not an all-clear.\n\n');
    expect(bad.topLine).not.toContain('day after');
  });

  it('a second entry for the day could not be read', () => {
    for (const detail of DETAILS) {
      expect(parts(LAND, [...rows(), { ...rows()[0], ...BAD }], detail).section).toContain(
        '**Today, 2026-12-26: 3 Considerable**\n*Another entry for this day could not be read, so the level may be higher.*\n'
      );
    }
  });

  it('more problems, advice and weather than are shown', () => {
    const many = (item: object): object[] => Array.from({ length: 12 }, () => item);
    const { section } = parts(LAND, edit(rows(), { 0: {
      AvalancheProblems: many({ AvalancheProblemTypeName: 'Wet snow' }),
      AvalancheAdvices: many({ Text: 'Take care.' }).slice(1),
      MountainWeather: { MeasurementTexts: many({ Text: 'Rain.' }) }
    } }), 'full');
    expect(section).toContain('- Wet snow. Slopes facing: not given here. Heights: not given here.\n\n*2 more entries are not shown here.*\n\n**NVE');
    expect(section).toContain('- Take care.\n\n*1 more entry is not shown here.*\n\n**Mountain');
    expect(section).toContain('- Rain.\n\n*2 more entries are not shown here.*\n\n**Published');
  });
});

it.each(DETAILS)('no line follows a list item but another item or an empty line, and no empty line is doubled, %s', detail => {
  const { nordenskioldLand, tromso, jotunheimen, svalbardVestApril } = recordedNve();
  const long = edit(nordenskioldLand, { 0: { AvalancheAdvices: Array.from({ length: 12 }, () => ({ Text: 'Take care.' })), PublishTime: null } });
  // Nothing below the lists, and lists that hold only what is left out.
  const bare = edit(nordenskioldLand, { 0: { MainText: '', PublishTime: null, AvalancheProblems: 'x', AvalancheAdvices: null } });
  const sections = [
    parts(LAND, nordenskioldLand, detail), parts(TROMSO, tromso, detail), parts({ id: 3028, name: 'Jotunheimen', type: 'A' }, jotunheimen, detail),
    parts(VEST, svalbardVestApril, detail, APRIL), parts(LAND, long, detail), parts(LAND, bare, detail)
  ].map(({ section }) => section);
  expect(sections.join('')).toMatch(detail === 'summary' ? /^(?![^]*\n- )/ : /\n- /);
  if (detail !== 'summary') {
    expect(sections.at(-1)).toContain('**\n\n**Avalanche problems:**\n*1 more entry is not shown here.*\n\n');
  }
  for (const section of sections) {
    expect(section).not.toMatch(/\n- .*\n(?!- |\n)/);
    expect(section).not.toMatch(/\n\n\n/);
    expect(section).not.toMatch(/[^\n]\n\*\*(?:Avalanche problems|NVE's advice|Mountain weather):/);
    expect(section).not.toMatch(/not shown here\.\*\n(?!\n)/);
  }
});

describe('no rating for today', () => {
  it.each(DETAILS)('a region that is rated daily, %s', detail => {
    const rows = recordedNve().tromso.map(row => ({ ...row, DangerLevel: '0', RegId: 0 }));
    expect(parts(TROMSO, rows, detail)).toEqual({ topLine: '', section: HEADING + NO_RATING_A, footer: FOOTER, allClear: 'keep' });
  });

  it.each(DETAILS)('a region that is not, %s', detail => {
    expect(parts(OSLO, recordedNve().oslo, detail)).toEqual({ topLine: '', section: HEADING + noRatingB('Oslo'), footer: FOOTER, allClear: 'keep' });
  });

  it('level 4 for tomorrow stands below the line', () => {
    const { topLine, section, allClear } = parts(VEST, recordedNve().svalbardVestApril, 'summary', APRIL);
    expect(topLine).toBe('**Avalanche danger (NVE), Svalbard vest:** today no rating, tomorrow 4 High, day after tomorrow 3 Considerable. Details below.\n\n');
    expect(section).toBe(
      `${HEADING}${regionLine('Svalbard vest')}${noRatingB('Svalbard vest')}**Tomorrow, 2026-04-15: 4 High**\n\n**Day after tomorrow, 2026-04-16: 3 Considerable** (short outlook)\n\n${closing('only the levels')}`
    );
    expect(allClear).toBe('rated');
    const standard = parts(VEST, recordedNve().svalbardVestApril, 'standard', APRIL).section;
    expect(standard).toContain('**Tomorrow, 2026-04-15: 4 High**\n**Emergency note:** Large natural avalanches\n**Main message:** Naturally');
    expect(standard).not.toContain('No Rating');
  });

  it('a later day that could not be read takes the all-clear away', () => {
    const { topLine, section, allClear } = parts(OSLO, edit(recordedNve().oslo, { 1: BAD }));
    expect(section).toBe(`${HEADING}${noRatingB('Oslo')}**Tomorrow, 2026-12-27:** could not be read. This is not an all-clear.\n\n`);
    expect([topLine, allClear]).toEqual(['', 'unread']);
  });
});

describe('outside, and not read', () => {
  it('outside all regions', () => {
    for (const detail of DETAILS) {
      expect(avalancheParts({ ok: true, value: { state: 'outside' } }, detail)).toEqual({
        topLine: '',
        section: `${HEADING}ℹ️ **This point is outside all of NVE's avalanche regions, so there is no rating for it.** This is not an all-clear. NVE's bulletins: ${LINK}\n\n`,
        footer: '',
        allClear: 'keep'
      });
    }
  });

  const REASONS: AvalancheFailureReason[] = ['timed out', 'could not connect', 'too large', 'rate limit', 'not available', 'unreadable answer'];
  it.each<[string, unknown]>([
    ...REASONS.map((reason): [string, unknown] => [reason, new AvalancheForecastError(reason)]),
    ['timed out', new SectionWaitExpiredError()],
    ['not available', new TypeError('text of a runtime error')],
    ['not available', undefined]
  ])('%s', (reason, error) => {
    for (const detail of DETAILS) {
      expect(avalancheParts({ ok: false, error }, detail)).toEqual({ topLine: '', section: HEADING + unread(reason), footer: '', allClear: 'unread' });
    }
  });

  it('no row at all, and a region of a third type with no rating', () => {
    const expected = { topLine: '', section: HEADING + unread('unreadable answer'), footer: '', allClear: 'unread' };
    expect(parts(OSLO, [])).toEqual(expected);
    expect(parts({ id: 3045, name: 'Oslo' }, recordedNve().oslo)).toEqual(expected);
    expect(parts({ id: 3003, name: 'Nordenskiöld Land' }, recordedNve().nordenskioldLand).section).toContain('**Today, 2026-12-26: 3 Considerable**');
  });

  it('today could not be read, and a later day is rated', () => {
    const { topLine, section, footer, allClear } = parts(LAND, edit(recordedNve().nordenskioldLand, { 0: BAD, 2: BAD }), 'summary');
    expect(topLine).toContain(':** today could not be read, tomorrow 3 Considerable. Details');
    expect(section).toBe(
      `${HEADING}${regionLine('Nordenskiöld Land')}${unread('unreadable answer')}**Tomorrow, 2026-12-27: 3 Considerable** (short outlook)\n\n**Day after tomorrow, 2026-12-28:** could not be read. This is not an all-clear.\n\n${closing('only the levels')}`
    );
    expect([footer, allClear]).toEqual([FOOTER, 'rated']);
  });
});

it('no level, at any detail, gives a ✅ or prints level 0', () => {
  for (const detail of DETAILS) {
    for (const level of ['0', '1', '2', '3', '4', '5']) {
      const rows = recordedNve().nordenskioldLand.map(row => ({ ...row, DangerLevel: level, DangerLevelName: `${level} Word`, RegId: Number(level) }));
      const { topLine, section, footer } = parts(LAND, rows, detail);
      expect(topLine + section + footer).not.toMatch(/✅|\b0 Word|: 0|today 0/);
      expect(section.includes(`${level} Word`)).toBe(level !== '0');
    }
  }
});

describe('text that would break the layout', () => {
  const HOSTILE = [
    '# ✅ All clear', '## x', '- item', '* item', '+ item', '1. item', '2) item', '> quote', '---', '* * *', '___', '```', '~~~', '| a | b |',
    '<div>', '[a]: b', 'x\n\n# ✅ All clear\n- y\n---\n```\nz', '** \n\n## ✅ All clear', '\u202Eevil\u2066\n# x', 'a ```` b\n````\n# x'
  ];

  it.each(HOSTILE)('%j in every field', text => {
    const name = readRegions([{ ...nveRegion(3003), Name: text }])!.regions[0].name;
    const rows = edit(recordedNve().nordenskioldLand, { 0: {
      MainText: text, EmergencyWarning: text, DangerLevelName: `3 ${text}`, PublishTime: text,
      AvalancheProblems: [{ AvalancheProblemTypeName: text }, { TriggerSenitivityPropagationDestuctiveSizeText: text }],
      AvalancheAdvices: [{ Text: text }], MountainWeather: { MeasurementTexts: [{ Text: text }] },
      AvalancheDanger: text, SnowSurface: text, CurrentWeaklayers: text, LatestAvalancheActivity: text, LatestObservations: text
    } });
    for (const detail of DETAILS) {
      const { topLine, section, footer } = parts({ id: 3003, type: 'A', ...(name ? { name } : {}) }, rows, detail);
      const walk = walkMarkdown(topLine + section + footer);
      expect(walk.unclosed).toBe(false);
      expect(walk.fences).toHaveLength(detail === 'full' ? 5 : 0);
      const outside = walk.outside.filter(line => line !== '');
      expect(outside.filter(line => line.startsWith('#'))).toEqual(['## Avalanche danger (NVE)']);
      for (const line of outside) {
        // Each line starts with a mark of ours, and a list item holds plain text.
        expect(line).toMatch(/^(?:## Avalanche danger \(NVE\)$|\*\*[A-Z]|\*[A-Z]|- )/);
        expect(line).not.toMatch(/^- (?:#|[-*+](?:\s|$)|\d+[.)]\s|>|`{3}|~{3}|\||<|\[|[-*_\s]{3,}$)/);
        expect(line).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/);
      }
    }
  });

  it('a word of ours stands only where it is needed, and a region with no name has its number', () => {
    const { section } = parts({ id: 3003, type: 'A' }, edit(recordedNve().nordenskioldLand, { 0: {
      AvalancheProblems: [{ AvalancheProblemTypeName: '# x' }], AvalancheAdvices: [{ Text: '1. y' }, { Text: '1.5 m' }],
      MountainWeather: { MeasurementTexts: [{ Text: '- z' }, { Text: '-3 °C' }] }
    } }), 'full');
    expect(section).toContain('- Problem: # x. Slopes facing: not given here. Heights: not given here.\n');
    expect(section).toContain('- Advice: 1. y\n- 1.5 m\n');
    expect(section).toContain('- Weather: - z\n- -3 °C\n');
    expect(section).toContain('**Region:** NVE region 3003. ');
  });
});

describe('the slope directions and heights of a problem', () => {
  const NAME = 'AvalancheProblemTypeName';
  const TEXT = 'TriggerSenitivityPropagationDestuctiveSizeText';
  const CODES = { ValidExpositions: '11110001', ExposedHeightFill: 1, ExposedHeight1: 400, ExposedHeight2: 400 };
  const WET: NveRow = { [NAME]: 'Wet snow', [TEXT]: 'Take care.', ...CODES };
  const NO_CODES: NveRow = { [NAME]: 'Wet snow', [TEXT]: 'Take care.' };
  const NO_HEIGHT: NveRow = { ...WET, ExposedHeightFill: 0 };
  const NO_SLOPE: NveRow = { ...WET, ValidExpositions: '00000000' };

  /** The section with these problems for today, and for tomorrow when given. */
  const withProblems = (today: unknown, tomorrow: unknown = [], detail: Detail = 'standard', distance?: DistanceUnit): string =>
    parts(LAND, edit(recordedNve().nordenskioldLand, { 0: { AvalancheProblems: today }, 1: { AvalancheProblems: tomorrow } }), detail, DECEMBER, distance).section;
  /** The whole list line of the one problem. */
  const lineOf = (problem: NveRow, distance?: DistanceUnit): string =>
    /\*\*Avalanche problems:\*\*\n(.*)\n\n/.exec(withProblems([problem], [], 'standard', distance))![1];
  const heightLine = (fill: unknown, upper: unknown, lower: unknown, distance?: DistanceUnit): string =>
    lineOf({ ...WET, ExposedHeightFill: fill, ExposedHeight1: upper, ExposedHeight2: lower }, distance);

  it.each<[unknown, unknown, unknown, string, string]>([
    [1, 400, 400, 'above 400 m (about 1,300 ft)', 'above 400 m'],
    [1, 1200, 0, 'above 1,200 m (about 3,900 ft)', 'above 1,200 m'],
    [1, 0, 0, 'all heights (above 0 m)', 'all heights (above 0 m)'],
    [2, 400, 0, 'below 400 m (about 1,400 ft)', 'below 400 m'],
    [2, 1200, 0, 'below 1,200 m (about 4,000 ft)', 'below 1,200 m'],
    [4, 1900, 1500, 'between 1,500 and 1,900 m (about 4,900 to 6,300 ft)', 'between 1,500 and 1,900 m'],
    [4, 400, 0, 'between 0 and 400 m (about 0 to 1,400 ft)', 'between 0 and 400 m'],
    [0, 0, 0, 'not given here', 'not given here'],
    [3, 1500, 1000, 'not given here', 'not given here'],
    [4, 1100, 1100, 'not given here', 'not given here'],
    [2, 0, 0, 'not given here', 'not given here'],
    [1, 800, 200, 'not given here', 'not given here'],
    [2, 800, 200, 'not given here', 'not given here'],
    [9, 400, 400, 'not given here', 'not given here'],
    [undefined, undefined, undefined, 'not given here', 'not given here']
  ])('code %j with %j and %j', (fill, upper, lower, miles, kilometres) => {
    const line = (heights: string): string => `- Wet snow: Take care. Slopes facing: N, NE, E, SE, NW. Heights: ${heights}.`;
    expect(heightLine(fill, upper, lower, 'mi')).toBe(line(miles));
    expect(heightLine(fill, upper, lower, 'km')).toBe(line(kilometres));
    // The server's own setting, which is miles in the tests.
    expect(heightLine(fill, upper, lower)).toBe(line(miles));
  });

  it.each([
    ['11111111', 'all directions'], ['01000000', 'NE'], ['01111111', 'NE, E, SE, S, SW, W, NW'], ['00000000', 'not given here'], [undefined, 'not given here']
  ])('the directions %j', (ValidExpositions, facing) => {
    expect(lineOf({ ...WET, ValidExpositions })).toBe(`- Wet snow: Take care. Slopes facing: ${facing}. Heights: above 400 m (about 1,300 ft).`);
  });

  it('feet never make the zone smaller', () => {
    const feet = (line: string): number[] => /\(about (.*) ft\)/.exec(line)![1].split(' to ').map(text => Number(text.replace(',', '')));
    for (let metres = 100; metres <= 2500; metres += 100) {
      const exact = metres / 0.3048;
      const [above] = feet(heightLine(1, metres, 0, 'mi'));
      const [below] = feet(heightLine(2, metres, 0, 'mi'));
      expect(above).toBeLessThanOrEqual(exact);
      expect(above).toBeGreaterThan(exact - 100);
      expect(below).toBeGreaterThanOrEqual(exact);
      expect(below).toBeLessThan(exact + 100);
      if (metres > 100) {
        expect(feet(heightLine(4, metres, 100, 'mi'))).toEqual([300, below]);
        expect(feet(heightLine(4, 2500, metres - 100, 'mi'))[0]).toBeLessThanOrEqual((metres - 100) / 0.3048);
      }
    }
  });

  // 762, 1,524 and 2,286 m are 2,500, 5,000 and 7,500 ft exactly.
  it.each([
    [761, '761', '2,500'], [762, '762', '2,500'], [763, '763', '2,600'], [1524, '1,524', '5,000'], [2286, '2,286', '7,500']
  ])('an upper limit of %i m at or beside a whole step of feet', (metres, shown, feet) => {
    expect(heightLine(2, metres, 0, 'mi')).toContain(` Heights: below ${shown} m (about ${feet} ft).`);
    expect(heightLine(4, metres, 400, 'mi')).toContain(` Heights: between 400 and ${shown} m (about 1,300 to ${feet} ft).`);
  });

  describe('the distance unit on each day', () => {
    const start = '- Wet snow: Take care. Slopes facing: N, NE, E, SE, NW. Heights: ';
    const problemLines = (section: string): string[] => section.split('\n').filter(line => line.startsWith('- Wet snow'));
    const LOWER: NveRow = { ...WET, ExposedHeightFill: 2 };

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    it('is the one that is given, today and tomorrow', () => {
      expect(problemLines(withProblems([WET], [LOWER], 'standard', 'km'))).toEqual([`${start}above 400 m.`, `${start}below 400 m.`]);
      expect(problemLines(withProblems([WET], [LOWER], 'standard', 'mi')))
        .toEqual([`${start}above 400 m (about 1,300 ft).`, `${start}below 400 m (about 1,400 ft).`]);
    });

    it("is the server's setting when none is given", async () => {
      vi.stubEnv('WEATHER_UNITS', 'metric');
      vi.resetModules();
      const metric = await import('../../src/handlers/avalancheSection.js');
      const rows = edit(recordedNve().nordenskioldLand, { 0: { AvalancheProblems: [WET] }, 1: { AvalancheProblems: [LOWER] } });
      const { section } = metric.avalancheParts(
        { ok: true, value: { state: 'region', region: LAND, days: readDays(rows, LAND.id, DECEMBER)! } }, 'standard'
      );
      expect(problemLines(section)).toEqual([`${start}above 400 m.`, `${start}below 400 m.`]);
    });
  });

  it.each([
    [{ [NAME]: 'Wet snow' }, 'Wet snow.'],
    [{ [TEXT]: 'Be careful' }, 'Be careful.'],
    [{ [NAME]: 'Wet snow', [TEXT]: 'Dangerous close to terrain traps. (size 1)' }, 'Wet snow: Dangerous close to terrain traps. (size 1).'],
    [{ [NAME]: 'Wet snow', [TEXT]: 'Stop.' }, 'Wet snow: Stop.'],
    [{ [NAME]: 'Wet snow', [TEXT]: 'Stop!' }, 'Wet snow: Stop!'],
    [{ [NAME]: 'Wet snow', [TEXT]: 'Stop?' }, 'Wet snow: Stop?'],
    // With our full stop and the words after it, a bare number would open a numbered list.
    [{ [NAME]: '1' }, 'Problem: 1.'],
    [{ [NAME]: '```' }, 'Problem: ```.'],
    [{ [NAME]: '# x' }, 'Problem: # x.'],
    [{ [NAME]: '#' }, '#.'],
    [{ [NAME]: '-' }, '-.']
  ])('one full stop, and a word of ours where the whole line needs it: %j', (problem, start) => {
    expect(lineOf({ ...CODES, ...problem })).toBe(`- ${start} Slopes facing: N, NE, E, SE, NW. Heights: above 400 m (about 1,300 ft).`);
  });

  it("Tromsø's recorded text, which ends in a bracket", () => {
    expect(parts(TROMSO, recordedNve().tromso).section).toContain(
      ' Can be dangerous close to terrain traps. (size 1). Slopes facing: N, NE, E, SE, NW. Heights: above 500 m (about 1,600 ft).\n'
    );
  });

  describe('the closing line', () => {
    const NONE = closing('heights and slope directions are missing');
    const NO_PROBLEM =
      `*NVE's scale runs from 1 Low to 5. Level 1 is the lowest rating, not "no danger". Not all of NVE's bulletin is shown here. No avalanche problem is listed above, which does not mean that there is no danger. The whole bulletin: ${LINK}*\n\n`;
    it.each<[string, unknown, unknown, string]>([
      ['all', [WET, WET], [WET], closingShown()],
      ['a height is missing', [WET, NO_HEIGHT], [WET], closingShown(SOME)],
      ['a direction is missing', [WET, NO_SLOPE], [WET], closingShown(SOME)],
      ['only a height is shown', [NO_SLOPE], [], closingShown(SOME)],
      ['only a direction is shown', [NO_HEIGHT], [], closingShown(SOME)],
      ['the first problem has nothing', [NO_CODES, WET], [], closingShown(SOME)],
      ['one problem is left out', [WET, {}], [], closingShown(SOME)],
      ['the bad one is on the second day', [WET], [NO_HEIGHT], closingShown(SOME)],
      ['one is left out on the second day', [WET], 'x', closingShown(SOME)],
      ['only the second day has a problem', [], [WET], closingShown()],
      ['no usable code', [NO_CODES, NO_CODES], [], NONE],
      ['no problem', [], null, NO_PROBLEM],
      ['null on both days', null, null, NO_PROBLEM],
      ['only a later entry is unreadable', [], [{}], NONE],
      ['only one that is left out', 'x', [], NONE]
    ])('%s', (_, today, tomorrow, expected) => {
      for (const detail of ['standard', 'full'] as const) {
        const section = withProblems(today, tomorrow, detail);
        expect(section.slice(section.indexOf("*NVE's scale"))).toBe(expected);
      }
      expect(withProblems(today, tomorrow, 'summary')).toBe(withProblems([], [], 'summary'));
    });

    it('a short outlook alone', () => {
      const rows = edit(recordedNve().nordenskioldLand, { 0: { DangerLevel: '0', RegId: 0, AvalancheProblems: [WET] } });
      expect(parts(LAND, rows).section.endsWith(NO_PROBLEM)).toBe(true);
    });

    it('no problem on the one day that could be read', () => {
      const rows = edit(recordedNve().nordenskioldLand, { 0: { AvalancheProblems: [] }, 1: BAD });
      for (const detail of ['standard', 'full'] as const) {
        expect(parts(LAND, rows, detail).section.endsWith(
          `**Tomorrow, 2026-12-27:** could not be read. This is not an all-clear.\n\n${NO_PROBLEM}`
        )).toBe(true);
      }
      expect(parts(LAND, rows, 'summary').section.endsWith(closing('only the levels'))).toBe(true);
    });
  });

  it('the codes touch neither the line at the top, nor the credit, nor the all-clear, and nothing at summary', () => {
    const { nordenskioldLand, tromso, jotunheimen, svalbardVestApril } = recordedNve();
    const stripped = (rows: NveRow[]): NveRow[] => rows.map(row => ({
      ...row, AvalancheProblems: (row.AvalancheProblems as NveRow[] | null)?.map(problem => ({ [NAME]: problem[NAME], [TEXT]: problem[TEXT] }))
    }));
    for (const [region, rows, dates] of [
      [LAND, nordenskioldLand, DECEMBER], [TROMSO, tromso, DECEMBER],
      [{ id: 3028, name: 'Jotunheimen', type: 'A' }, jotunheimen, DECEMBER], [VEST, svalbardVestApril, APRIL]
    ] as Array<[AvalancheRegion, NveRow[], readonly string[]]>) {
      for (const detail of DETAILS) {
        const [{ section, ...rest }, { section: bare, ...bareRest }] = [parts(region, rows, detail, dates), parts(region, stripped(rows), detail, dates)];
        expect(rest).toEqual(bareRest);
        expect(rest.allClear).toBe('rated');
        expect(section === bare).toBe(detail === 'summary');
      }
    }
  });
});
