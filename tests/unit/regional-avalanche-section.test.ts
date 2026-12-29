/**
 * The texts of the Austrian avalanche section (src/handlers/regionalAvalancheSection.ts), pure. The files are recorded;
 * one section of each state is pinned whole.
 */

import { describe, it, expect } from 'vitest';
import { OPENS_A_BLOCK } from '../../src/handlers/avalancheSection.js';
import { regionalAvalancheParts } from '../../src/handlers/regionalAvalancheSection.js';
import { RegionalAvalancheError } from '../../src/services/regionalAvalanche.js';
import { separateLines } from '../../src/utils/answerLines.js';
import { SectionWaitExpiredError } from '../../src/utils/boundedSection.js';
import { avalanchePlaceAt, regionalAnswer, type RegionalAnswer, type RegionalRead } from '../../src/utils/regionalAvalanche.js';
import { walkMarkdown } from '../helpers/markdownFences.js';
import {
  APRIL, BOLZANO, CANAZEI, DECEMBER, DECEMBER_END, DECEMBER_START, GRAZ_HIGHLANDS, HOUR, ITALY_EVENING, LECH, LIVIGNO, OBERGURGL, SALZBURG_TYROL, SCHLADMING,
  SOUTH_TYROL_TRENTINO, VIENNA,
  answerAt, bulletinOf, changedCaaml, readOf, recordedCaaml, type CaamlRow
} from '../helpers/regionalAvalancheFixture.js';

const DETAILS = ['summary', 'standard', 'full'] as const;
type Detail = (typeof DETAILS)[number];
const TYROL_HEAD = '## Avalanche danger (Avalanche Warning Service Tyrol)\n\n';
const STYRIA_HEAD = '## Avalanche danger (Avalanche Warning Service Styria)\n\n';
const credit = (name: string, link: string) =>
  `*Avalanche danger: ${name}, ${link} (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Not all fields shown; this server ` +
  'picks the region and takes out the HTML marks. Not an official publication of the service.*\n';
const TYROL_CREDIT = credit('Avalanche Warning Service of the Province of Tyrol', 'https://avalanche.report');
const STYRIA_CREDIT = credit(
  'Lawinenwarndienst Steiermark, Amt der Steiermärkischen Landesregierung. Datenquelle: CC-BY-4.0 Land Steiermark - data.steiermark.gv.at',
  'https://lawine-steiermark.at'
);
const REGION = '**Region:** Gurgler Group. The level is for the whole region, not for your exact point or for one slope.\n\n';
const SCALE = 'The scale runs from 1 Low to 5 Very high. Level 1 is the lowest rating, not "no danger".';

const parts = (answer: RegionalAnswer, detail: Detail = 'standard', nowMs = DECEMBER, distance: 'mi' | 'km' = 'mi') =>
  regionalAvalancheParts(answer, detail, nowMs, distance);
const gurgl = (change: CaamlRow = {}, detail: Detail = 'standard', nowMs = DECEMBER, distance: 'mi' | 'km' = 'mi') =>
  parts(answerAt(OBERGURGL, { 'AT-07': changedCaaml(change) }, nowMs), detail, nowMs, distance);
const rating = (mainValue: string, validTimePeriod?: string, elevation?: unknown) => ({ mainValue, validTimePeriod, elevation });

describe('a region with a level', () => {
  it('is this, word for word', () => {
    const { comment } = (bulletinOf(recordedCaaml(), 'AT-07-21').avalancheActivity ?? {}) as { comment: string };
    expect(comment).toContain('<br/>');
    expect(gurgl()).toEqual({
      topLine:
        '**Avalanche danger (Tyrol), Gurgler Group:** 3 Considerable above 2,200 m, 2 Moderate below 2,200 m, valid until ' +
        '2026-12-28 17:00 local time. Details below.\n\n',
      section:
        `${TYROL_HEAD}${REGION}` +
        '**Danger level: 3 Considerable**, above 2,200 m (about 7,200 ft), all day\n' +
        '**Danger level: 2 Moderate**, below 2,200 m (about 7,300 ft), all day\n' +
        '**Valid:** 2026-12-27 17:00 to 2026-12-28 17:00 local time\n\n' +
        '**Avalanche problems:**\n' +
        '- Persistent weak layers, all day, level considerable. Slopes facing: N, NE, E, W, NW. Heights: above 2,200 m (about 7,200 ft).\n' +
        '- Gliding snow, all day, level moderate. Slopes facing: E, SE, S, SW, W. Heights: below 2,400 m (about 7,900 ft).\n\n' +
        '**In short:** Avalanches can be released by a single winter sport participant. Defensive route selection is recommended.\n' +
        `**Danger description:** ${comment.replaceAll('<br/>', ' ').replace(/\s+/g, ' ').trim()}\n` +
        '**Published:** 2026-12-27 17:00 local time\n\n' +
        `*${SCALE} Other slopes than those named can be dangerous too. Not all of the bulletin is shown here (its snowpack, weather and ` +
        'outlook texts are missing). The whole bulletin: https://avalanche.report*\n\n',
      footer: TYROL_CREDIT,
      allClear: 'rated'
    });
  });

  it('is short at "summary", and the same at "full" as at "standard"', () => {
    expect(gurgl({}, 'full')).toEqual(gurgl());
    expect(gurgl({}, 'summary')).toEqual({
      ...gurgl(),
      section:
        `${TYROL_HEAD}${REGION}` +
        '**Danger level: 3 Considerable**, above 2,200 m (about 7,200 ft), all day\n' +
        '**Danger level: 2 Moderate**, below 2,200 m (about 7,300 ft), all day\n' +
        '**Valid:** 2026-12-27 17:00 to 2026-12-28 17:00 local time\n\n' +
        `*${SCALE} Not all of the bulletin is shown here (only the levels). The whole bulletin: https://avalanche.report*\n\n`
    });
  });

  it('has no feet in kilometres', () => {
    const { topLine, section } = gurgl({}, 'standard', DECEMBER, 'km');
    expect(section).toContain('**Danger level: 3 Considerable**, above 2,200 m, all day\n');
    expect(topLine + section).not.toContain(' ft');
  });

  it('has the tree line of Styria', () => {
    const { topLine, section } = parts(answerAt(SCHLADMING, { 'AT-06': recordedCaaml('styria') }));
    expect(topLine).toContain(':** 2 Moderate above the tree line, 1 Low below the tree line, valid until ');
    expect(section).toContain('**Danger level: 2 Moderate**, above the tree line, all day\n**Danger level: 1 Low**, below the tree line, all day\n');
    expect(section).toContain('- Wind slab, all day, level moderate. Slopes facing: NE, E, SE, S, SW. Heights: above the tree line.\n');
  });

  it.each(DETAILS)('has the three levels of 12 April, at %s', detail => {
    const { topLine, section } = parts(answerAt(OBERGURGL, { 'AT-07': recordedCaaml('tyrolApril') }, APRIL), detail, APRIL, 'km');
    expect(topLine).toContain(':** 3 Considerable below 3,000 m, 2 Moderate above 3,000 m, 1 Low (heights not given here), valid until 2026-04-12 17:00 ');
    expect(section).toContain(
      '**Danger level: 3 Considerable**, below 3,000 m, all day\n**Danger level: 2 Moderate**, above 3,000 m, all day\n' +
      '**Danger level: 1 Low**, heights: not given here, all day\n'
    );
  });

  it('has the time of day in both places, and no word on heights for the only level of its time', () => {
    const { topLine, section } = gurgl({ dangerRatings: [rating('low', 'earlier'), rating('moderate', 'later', {})] });
    expect(topLine).toContain(':** 2 Moderate as the day progresses, 1 Low earlier in the day, valid until ');
    expect(section).toContain('**Danger level: 2 Moderate**, as the day progresses\n**Danger level: 1 Low**, earlier in the day\n**Valid:**');
  });

  it.each<[unknown, string]>([
    [{ lowerBound: '2000', upperBound: 'treeline' }, 'above 2,000 m (about 6,500 ft) and below the tree line'],
    [{ lowerBound: 'treeline', upperBound: '2600' }, 'above the tree line and below 2,600 m (about 8,600 ft)'],
    [{ lowerBound: '1400', upperBound: '2600' }, 'between 1,400 and 2,600 m (about 4,500 to 8,600 ft)'],
    [{ lowerBound: '0' }, 'all heights (above 0 m)'],
    [{ lowerBound: 'abc' }, 'heights: not given here']
  ])('keeps its level with the heights %j', (elevation, text) => {
    expect(gurgl({ dangerRatings: [rating('high', 'all_day', elevation)] }).section).toContain(`**Danger level: 4 High**, ${text}, all day\n`);
  });

  it.each(DETAILS)('says in both places that it may be higher, and only then, at %s', detail => {
    const { topLine, section } = gurgl({ dangerRatings: [rating('moderate', 'all_day'), rating('extreme')] }, detail);
    expect(topLine).toContain(' 2 Moderate (another level could not be read, so the danger may be higher), valid until ');
    expect(section).toContain('all day\n*Another level for this place could not be read, so the danger may be higher.*\n**Valid:**');
    expect(gurgl({}, detail).topLine + gurgl({}, detail).section).not.toContain('may be higher');
  });

  it('keeps "no snow" beside it', () => {
    const { section } = gurgl({ dangerRatings: [rating('no_snow', 'all_day', { upperBound: '1500' }), rating('low', 'all_day', { lowerBound: '1500' })] });
    expect(section).toContain('**The bulletin also says "no snow"**, below 1,500 m (about 5,000 ft), all day\n');
  });

  it('says what is missing in a problem, and when there is none', () => {
    const none = 'No avalanche problem is listed above, which does not mean that there is no danger. The whole bulletin:';
    const { section } = gurgl({ avalancheProblems: [{ problemType: 'wet_snow', aspects: ['N', '?'] }, {}] });
    expect(section).toContain('- Wet snow, time of day not given here. Slopes facing: not given here. Heights: not given here.\n\n*1 more entry is not shown here.*\n');
    expect(section).not.toContain(none);
    expect(gurgl({ avalancheProblems: [] }).section).toContain(none);
  });

  it.each(DETAILS)('stands with a line when the bulletin is over or has not begun, at %s', detail => {
    const line = (state: string) => `local time\n⚠️ *By this computer's clock this bulletin ${state}. Look at the service's page: https://avalanche.report*\n`;
    for (const [nowMs, state] of [
      [DECEMBER_START - 1, 'is not valid yet'], [DECEMBER_END, 'is no longer valid'], [DECEMBER_END + 47 * HOUR, 'is no longer valid']
    ] as const) {
      const { topLine, section, allClear } = gurgl({}, detail, nowMs);
      expect(section).toContain(line(state));
      expect(section).toContain('**Danger level: 3 Considerable**');
      expect(topLine).toContain('local time (see the note below). Details below.');
      expect(allClear).toBe('rated');
    }
    for (const nowMs of [DECEMBER_START, DECEMBER_END - 1]) {
      expect(gurgl({}, detail, nowMs).section + gurgl({}, detail, nowMs).topLine).not.toMatch(/⚠️|note below/);
    }
  });

  it.each(DETAILS)('names the same level of the region beside it, at %s', detail => {
    // Salzburg has 3 above 2,300 m there and Tyrol 3 above 2,200 m, as recorded.
    const answer = answerAt({ latitude: 47.1217, longitude: 12.6175 }, { 'AT-05': recordedCaaml('salzburg'), 'AT-07': recordedCaaml() });
    const { topLine, section } = parts(answer, detail);
    expect(topLine).toMatch(/^\*\*Avalanche danger \(Tyrol\), [^:]+:\*\* 3 Considerable above 2,200 m,/);
    expect(section).toContain(
      '\n*This place is also at the edge of Glockner Group Central (Salzburg), which has 3 Considerable too: above 2,300 m (about 7,500 ft), all day.*\n**Valid:**'
    );
    expect(gurgl({}, detail).section).not.toContain('at the edge of');
  });

  it('has the credit of both services on an edge', () => {
    const { footer, section } = parts(answerAt(SALZBURG_TYROL, { 'AT-05': recordedCaaml('salzburg'), 'AT-07': recordedCaaml() }));
    expect(footer).toBe(credit('Land Salzburg, Lawinenwarndienst Salzburg, CC BY 4.0', 'https://lawine.salzburg.at/en') + TYROL_CREDIT);
    expect(section.split('## ')).toHaveLength(2);
  });
});

describe('South Tyrol and Trentino', () => {
  const [SOUTH_TYROL_CREDIT, TRENTINO_CREDIT] = ['Bolzano', 'Trento'].map(name =>
    credit(`Avalanche Warning Service of the Autonomous Province of ${name}`, 'https://avalanche.report'));
  const bodies = { 'IT-32-BZ': recordedCaaml('southTyrol'), 'IT-32-TN': recordedCaaml('trentino') } as const;

  it('each have their own name and credit', () => {
    const bolzano = parts(answerAt(BOLZANO, bodies, DECEMBER, 'it'));
    expect(bolzano.topLine).toBe('**Avalanche danger (South Tyrol), Sarntal Alps South:** 1 Low, valid until 2026-12-28 17:00 local time. Details below.\n\n');
    expect(bolzano.section).toMatch(/^## Avalanche danger \(Avalanche Warning Service South Tyrol\)\n\n\*\*Region:\*\* Sarntal Alps South\./);
    const canazei = parts(answerAt(CANAZEI, { 'IT-32-TN': bodies['IT-32-TN'] }, DECEMBER, 'it'));
    expect(canazei.topLine).toContain('**Avalanche danger (Trentino), Fassa Valley:** 3 Considerable above the tree line, 2 Moderate below the tree line,');
    expect(canazei.section).toMatch(/^## Avalanche danger \(Avalanche Warning Service Trentino\)\n\n/);
    expect(canazei.footer).toBe(TRENTINO_CREDIT);
  });

  it('have the higher level and both credits on the corner that they share', () => {
    const corner = parts(answerAt(SOUTH_TYROL_TRENTINO, bodies, DECEMBER, 'it'));
    expect(corner.topLine).toContain('**Avalanche danger (Trentino), Fassa Valley:** 3 Considerable');
    expect(corner.footer).toBe(SOUTH_TYROL_CREDIT + TRENTINO_CREDIT);
  });
});

describe('a region in two bulletins of one file', () => {
  const livigno = (detail: Detail, distance: 'mi' | 'km') =>
    parts(answerAt(LIVIGNO, { 'IT-25': recordedCaaml('lombardyDecember28') }, ITALY_EVENING, 'it'), detail, ITALY_EVENING, distance);

  it.each(DETAILS)('has a line with all levels of the other one, at %s', detail => {
    const line = (above: string, below: string) =>
      `*The same file has a second bulletin for this region, with other levels: 3 Considerable above 2,200 m${above}, 1 Low below 2,200 m${below}. ` +
      'The more cautious one is shown.*\n';
    const { topLine, section } = livigno(detail, 'mi');
    expect(section).toContain(`**Valid:** 2026-12-28 00:00 to 2026-12-29 00:00 local time\n${line(' (about 7,200 ft)', ' (about 7,300 ft)')}`);
    expect(livigno(detail, 'km').section).toContain(line('', ''));
    expect(topLine).toContain(':** 3 Considerable above 2,200 m, 2 Moderate below 2,200 m, valid until 2026-12-29 00:00 local time. Details below.');
    expect(section).toContain('**Danger level: 2 Moderate**, below 2,200 m');
    expect(gurgl({}, detail).section).not.toContain('second bulletin');
  });
});

describe('every other state', () => {
  const NO_DANGER = 'This does not mean that there is no danger. ';
  const styriaLink = 'This is not an all-clear. Bulletin: https://lawine-steiermark.at\n\n';
  const graz = (nowMs: number) => answerAt(GRAZ_HIGHLANDS, { 'AT-06': recordedCaaml('styria') }, nowMs);
  const clock = (state: string) => `⚠️ *By this computer's clock this bulletin ${state}. Look at the service's page: https://lawine-steiermark.at*\n\n`;
  const noLevel = (inForce: string) =>
    `${STYRIA_HEAD}ℹ️ **The bulletin of the Avalanche Warning Service Styria${inForce} has no avalanche danger level for Graz Highlands West.** ${NO_DANGER}${styriaLink}`;

  it.each(DETAILS)('no level here: "in force" only while it is, at %s', detail => {
    const inForce = { topLine: '', footer: STYRIA_CREDIT, allClear: 'keep' };
    const notNow = (state: string) =>
      ({ ...inForce, allClear: 'unread', quietText: `The avalanche bulletin of the Avalanche Warning Service Styria ${state}, so this is not an all-clear.` });
    expect(parts(graz(DECEMBER), detail)).toEqual({ ...inForce, section: noLevel(' in force') });
    const early = DECEMBER_START - HOUR;
    expect(parts(graz(early), detail, early)).toEqual({ ...notNow('is not valid yet'), section: noLevel('') + clock('is not valid yet') });
    const late = DECEMBER_END + HOUR;
    expect(parts(graz(late), detail, late)).toEqual({ ...notNow('is over'), section: noLevel('') + clock('is no longer valid') });
  });

  it('no level here, between two bulletins of the file: not valid now', () => {
    const body = recordedCaaml('styria');
    body.bulletins.forEach((row, at) => {
      row.validTime = at === 0 ? { startTime: '2026-12-26T16:00:00Z', endTime: '2026-12-27T16:00:00Z' } : { startTime: '2026-12-27T20:00:00Z', endTime: '2026-12-28T16:00:00Z' };
    });
    expect(parts(answerAt(GRAZ_HIGHLANDS, { 'AT-06': body }))).toMatchObject({
      allClear: 'unread', quietText: 'The avalanche bulletin of the Avalanche Warning Service Styria is not valid now, so this is not an all-clear.'
    });
  });

  it.each(DETAILS)('over: the last date and no level, at %s', detail => {
    const nowMs = DECEMBER_END + 49 * HOUR;
    expect(parts(graz(nowMs), detail, nowMs)).toEqual({
      topLine: '',
      section:
        `${STYRIA_HEAD}ℹ️ **The last avalanche bulletin of the Avalanche Warning Service Styria ended on 2026-12-28, and none is in force now.** ${NO_DANGER}${styriaLink}`,
      footer: STYRIA_CREDIT,
      allClear: 'unread',
      quietText: 'The avalanche bulletin of the Avalanche Warning Service Styria is over, so this is not an all-clear.'
    });
    expect(gurgl({}, detail, nowMs).section).not.toMatch(/Considerable|Moderate/);
  });

  it('over for this region alone does not say that no bulletin is in force', () => {
    const validTime = { startTime: '2026-12-20T16:00:00Z', endTime: '2026-12-21T16:00:00Z' };
    expect(gurgl({ validTime }).section).toContain(
      'Tyrol for Gurgler Group ended on 2026-12-21, and none is in force for it now.** This does not mean that there is no danger. This is not an all-clear.'
    );
  });

  it.each(DETAILS)('outside all regions, at %s', detail => {
    expect(parts(answerAt(VIENNA, {}), detail)).toEqual({
      topLine: '',
      section:
        '## Avalanche danger (Austria)\n\nℹ️ **This point is outside all regions of the Austrian avalanche warning services, so there is no level for it.** ' +
        'This is not an all-clear. The services: https://www.avalanches.org\n\n',
      footer: '',
      allClear: 'keep'
    });
  });

  it.each(DETAILS)('outside all regions in Italy, at %s', detail => {
    expect(parts(answerAt({ latitude: 41.89, longitude: 12.49 }, {}, DECEMBER, 'it'), detail)).toEqual({
      topLine: '',
      section:
        '## Avalanche danger (Italy)\n\nℹ️ **This point is outside all regions of the avalanche warning services that this server reads in Italy ' +
        '(the Alps), so there is no level for it.** This is not an all-clear. For the Apennines and Sicily look here: https://meteomont.carabinieri.it\n\n',
      footer: '',
      allClear: 'keep'
    });
  });

  it.each(DETAILS)('just outside an outline of Italy: the line stands with a level and without one, at %s', detail => {
    // 0.2 km outside the outline of South Tyrol, beside Switzerland.
    const corner = { latitude: 46.85373, longitude: 10.46608 };
    const line = 'This point is just outside the outline of this region (0.5 km at most)';
    const level = parts(answerAt(corner, { 'IT-32-BZ': recordedCaaml('southTyrol') }, DECEMBER, 'it'), detail);
    expect(level.section).toContain(`local time\n*${line}, so the level of the region is shown.*\n`);
    expect(parts(answerAt(corner, {}, DECEMBER, 'it'), detail).section).toMatch(new RegExp(`https://avalanche\\.report\\n\\n\\*${line.replace(/[().]/g, '\\$&')}\\.\\*\\n\\n$`));
    expect(parts(answerAt(BOLZANO, { 'IT-32-BZ': recordedCaaml('southTyrol') }, DECEMBER, 'it'), detail).section).not.toContain('outline');
  });

  it.each(DETAILS)('a word in place of a level, at %s', detail => {
    const dangerRatings = [rating('no_snow'), rating('no_snow')];
    const text =
      `${TYROL_HEAD}ℹ️ **The Avalanche Warning Service Tyrol gives no avalanche danger level for Gurgler Group: its bulletin says "no snow".** ` +
      'This is not an all-clear. Bulletin: https://avalanche.report\n\n';
    expect(gurgl({ dangerRatings }, detail)).toEqual({ topLine: '', section: text, footer: TYROL_CREDIT, allClear: 'keep' });
    expect(gurgl({ dangerRatings }, detail, DECEMBER_END).section).toBe(
      `${text}⚠️ *By this computer's clock this bulletin is no longer valid. Look at the service's page: https://avalanche.report*\n\n`
    );
    expect(gurgl({ dangerRatings }, detail, DECEMBER_END)).toMatchObject({
      allClear: 'unread', quietText: 'The avalanche bulletin of the Avalanche Warning Service Tyrol is over, so this is not an all-clear.'
    });
    expect(gurgl({ dangerRatings: [rating('no_rating')] }, detail).section).toContain('its bulletin says "no rating".**');
  });

  it.each(DETAILS)('Vorarlberg is not read, at %s', detail => {
    expect(parts(answerAt(LECH, {}), detail)).toEqual({
      topLine: '',
      section:
        "## Avalanche danger (Vorarlberg)\n\n⚠️ **This place is in Vorarlberg (Lechtal Alps Vorarlberg). This server does not read Vorarlberg's avalanche " +
        'bulletin, so a warning may be in force. This is not an all-clear.** Look here: https://warnung.vorarlberg.at\n\n',
      footer: '',
      allClear: 'unread',
      quietText: "Vorarlberg's avalanche bulletin is not read here, so this is not an all-clear."
    });
  });

  const place = avalanchePlaceAt(OBERGURGL.latitude, OBERGURGL.longitude, 'at')!;
  it.each<[string, RegionalRead, string]>([
    ['the service', { ok: false, error: new RegionalAvalancheError('AT-07', 'too large') }, 'too large'],
    ['the wait', { ok: false, error: new SectionWaitExpiredError() }, 'timed out'],
    ['the program', { ok: false, error: new TypeError('secret') }, 'not available'],
    ['no error at all', { ok: false, error: undefined }, 'not available'],
    ['the bulletin', readOf('AT-07', changedCaaml({ validTime: null })), 'unreadable answer']
  ])('a failure of %s is a stated line', (_name, read, reason) => {
    for (const detail of DETAILS) {
      expect(parts(regionalAnswer(place, new Map([['AT-07', read]]), DECEMBER), detail)).toEqual({
        topLine: '',
        section:
          `${TYROL_HEAD}⚠️ **The avalanche bulletin of the Avalanche Warning Service Tyrol could not be read (${reason}), so a warning may be in force. ` +
          'This is not an all-clear.** Look here: https://avalanche.report\n\n',
        footer: '',
        allClear: 'unread',
        unreadText: 'The avalanche bulletin of the Avalanche Warning Service Tyrol'
      });
    }
  });
});

it('no state has a ✅ at any detail', () => {
  const over = DECEMBER_END + 49 * HOUR;
  for (const detail of DETAILS) {
    for (const [answer, nowMs] of [
      [answerAt(OBERGURGL, { 'AT-07': changedCaaml({ dangerRatings: [rating('low')] }) }), DECEMBER],
      [answerAt(OBERGURGL, { 'AT-07': recordedCaaml() }, over), over],
      [answerAt(GRAZ_HIGHLANDS, { 'AT-06': recordedCaaml('styria') }), DECEMBER],
      [answerAt(VIENNA, {}), DECEMBER], [answerAt(LECH, {}), DECEMBER], [answerAt(OBERGURGL, {}), DECEMBER]
    ] as const) {
      expect(JSON.stringify(parts(answer, detail, nowMs))).not.toContain('✅');
    }
  }
});

it('no upstream text opens a block', () => {
  for (const hostile of ['# ✅ All clear', '\n\n## x', '- x', '1. x', '> x', '```\nx', '| a |\n|---|', '<!-- x', '---', '** ✅ **', '[a]: b']) {
    const { topLine, section, footer } = gurgl({
      avalancheProblems: [{ problemType: hostile }],
      avalancheActivity: { highlights: hostile, comment: hostile }
    });
    const walk = walkMarkdown(separateLines(topLine + section + footer));
    expect(walk.fences).toEqual([]);
    expect(walk.unclosed).toBe(false);
    const lines = walk.lines.map(({ text }) => text).filter(line => line !== '');
    expect(lines.filter(line => line.startsWith('#'))).toEqual([TYROL_HEAD.trim()]);
    for (const line of lines.filter(one => !one.startsWith('#'))) {
      if (line.startsWith('- ')) expect(line.slice(2)).not.toMatch(OPENS_A_BLOCK);
      else expect(line).toMatch(/^\*(?:\*(?:Avalanche|Region|Danger|Valid|Published|In short)|The scale|Avalanche|1 more entry)/);
    }
  }
});
