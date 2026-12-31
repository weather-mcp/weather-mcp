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
  SOUTH_TYROL_TRENTINO, VIENNA, COGNE, CORTINA, ITALIAN_DAY, ITALY_APRIL, ITALY_MIDNIGHT, LECCO_VALTELLINA, MATTERHORN, TARVISIO,
  answerInItaly, friuli, withNext, withoutToday,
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
  regionalAvalancheParts(answer, detail, nowMs, '24h', distance);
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

describe('AINEVA in the evening', () => {
  const AINEVA = 'https://bollettini-en.aineva.it';
  const VENETO_HEAD = '## Avalanche danger (AINEVA avalanche service Veneto)\n\n**Region:** Ampezzo Dolomites. The level is for the whole region, not for your exact point or for one slope.\n\n';
  const veneto = { 'IT-34': withNext('IT-34', recordedCaaml('venetoDecember28'), recordedCaaml('venetoLatest')) };
  const lombardy = { 'IT-25': withNext('IT-25', recordedCaaml('lombardyDecember28'), recordedCaaml('lombardyLatest')) };
  const evening = (answer: RegionalAnswer, detail: Detail = 'summary', distance: 'mi' | 'km' = 'km') => parts(answer, detail, ITALY_EVENING, distance);
  const SHORT_END = `*${SCALE} Not all of the bulletin is shown here (only the levels). The whole bulletin: ${AINEVA}*\n\n`;

  it("has today's levels and those of the next bulletin for Cortina, word for word", () => {
    const { topLine, section, footer, allClear } = evening(answerInItaly(CORTINA, veneto), 'standard', 'mi');
    expect(topLine).toBe(
      '**Avalanche danger (Veneto), Ampezzo Dolomites:** 3 Considerable above the tree line, 2 Moderate below the tree line, valid until ' +
      '2026-12-29 00:00 local time; from then 3 Considerable above 2,200 m, 2 Moderate below 2,200 m. Details below.\n\n'
    );
    const { highlights, comment } = bulletinOf(recordedCaaml('venetoDecember28'), 'IT-34-BL-02').avalancheActivity as { highlights: string; comment: string };
    expect(section).toBe(
      `${VENETO_HEAD}**Danger level: 3 Considerable**, above the tree line, all day\n**Danger level: 2 Moderate**, below the tree line, all day\n` +
      '**Valid:** 2026-12-28 00:00 to 2026-12-29 00:00 local time\n' +
      '**Next bulletin, valid from 2026-12-29 00:00 to 2026-12-30 00:00 local time:** 3 Considerable above 2,200 m (about 7,200 ft), ' +
      '2 Moderate below 2,200 m (about 7,300 ft). Its texts are not shown here.\n\n' +
      '**Avalanche problems:**\n' +
      '- Wind slab, all day. Slopes facing: all directions. Heights: above the tree line.\n' +
      '- Persistent weak layers, all day. Slopes facing: N, NE, E, W, NW. Heights: above 1,800 m (about 5,900 ft).\n' +
      '- Wet snow, all day. Slopes facing: E, SE, S, SW, W. Heights: above the tree line.\n\n' +
      `**In short:** ${highlights}\n**Danger description:** ${comment}\n**Published:** 2026-12-28 16:04 local time\n\n` +
      `*${SCALE} Other slopes than those named can be dangerous too. Not all of the bulletin is shown here (its snowpack, weather and ` +
      `outlook texts are missing). The whole bulletin: ${AINEVA}*\n\n`
    );
    expect(footer).toBe(credit('Agenzia Regionale per la Prevenzione e Protezione Ambientale del Veneto, AINEVA', AINEVA));
    expect(allClear).toBe('rated');
  });

  it.each(DETAILS)('has the line on the next bulletin at %s', detail => {
    expect(evening(answerInItaly(CORTINA, veneto), detail).section).toContain('local time\n**Next bulletin, valid from 2026-12-29 00:00 to 2026-12-30 00:00 local time:** 3 ');
  });

  it("says that today's could not be read, word for word", () => {
    const { topLine, section, allClear } = evening(answerInItaly(CORTINA, { 'IT-34': withoutToday('IT-34', recordedCaaml('venetoLatest')) }));
    expect(topLine).toContain('valid from 2026-12-29 00:00 to 2026-12-30 00:00 local time; the bulletin for today could not be read (see the note below). Details below.');
    expect(section).toBe(
      `${VENETO_HEAD}**Danger level: 3 Considerable**, above 2,200 m, all day\n**Danger level: 2 Moderate**, below 2,200 m, all day\n` +
      '**Valid:** 2026-12-29 00:00 to 2026-12-30 00:00 local time\n' +
      `⚠️ *By this computer's clock this bulletin is not valid yet. Look at the service's page: ${AINEVA}*\n` +
      '⚠️ **The bulletin for today could not be read (not available), so a warning may be in force now. This is not an all-clear.** ' +
      `Look here: ${AINEVA}\n\n${SHORT_END}`
    );
    expect(allClear).toBe('rated');
  });

  it('names the region of the next bulletin when it is another one', () => {
    const { topLine, section } = evening(answerInItaly(LECCO_VALTELLINA, lombardy));
    expect(topLine).toBe(
      '**Avalanche danger (Lombardy), Lariane Prealps:** 3 Considerable above 2,200 m, 2 Moderate below 2,200 m, valid until 2026-12-29 00:00 local time; ' +
      'from then (for Valtellina Orobie Alps, at the edge too) 3 Considerable above 2,200 m, 1 Low below 2,200 m. Details below.\n\n'
    );
    expect(section).toContain(
      '**Next bulletin, for Valtellina Orobie Alps (Lombardy), at the edge of which this place also is, valid from 2026-12-29 00:00 to 2026-12-30 00:00 ' +
      'local time:** 3 Considerable above 2,200 m, 1 Low below 2,200 m. Its texts are not shown here.\n*The same file has a second bulletin '
    );
  });

  it('says in both places that the next one may be higher, that it has a second bulletin, and when it begins', () => {
    const next = recordedCaaml('venetoLatest');
    const row = bulletinOf(next, 'IT-34-BL-02');
    row.dangerRatings = [rating('high', 'later'), rating('low', 'earlier'), rating('?')];
    row.validTime = { startTime: '2026-12-29T01:00:00Z', endTime: '2026-12-29T23:00:00Z' };
    next.bulletins.push({ ...row, dangerRatings: [rating('low', 'all_day')] });
    const { topLine, section } = evening(answerInItaly(CORTINA, { 'IT-34': withNext('IT-34', recordedCaaml('venetoDecember28'), next) }));
    const levels = '4 High as the day progresses, 1 Low earlier in the day (another level could not be read, so the danger may be higher)';
    expect(topLine).toContain(`valid until 2026-12-29 00:00 local time; from 2026-12-29 02:00 ${levels}. Details below.`);
    expect(section).toContain(
      `${levels}. Its texts are not shown here. The file has a second bulletin for this region, with other levels: 1 Low. The more cautious one is given.\n`
    );
  });

  // A corner of Veneto with South Tyrol and Trentino, whose bulletins run on until 17:00.
  const corner = { latitude: 46.5088, longitude: 11.8281 };
  const PROVINCE = { startTime: '2026-12-28T16:00:00Z', endTime: '2026-12-29T16:00:00Z' };
  const one = (regionID: string, mainValue: string, validTime: object) => ({ bulletins: [{ validTime, regions: [{ regionID }], dangerRatings: [rating(mainValue, 'all_day')] }] });
  const provinces = {
    'IT-32-BZ': readOf('IT-32-BZ', one('IT-32-BZ-18-02', 'low', PROVINCE)), 'IT-32-TN': readOf('IT-32-TN', one('IT-32-TN-16', 'moderate', PROVINCE))
  };

  it.each([['24h', '2026-12-29 17:00'], ['12h', '2026-12-29 5:00 PM']] as const)('names a region beside it that has a higher level after midnight too, %s', (form, end) => {
    const veneto34 = withNext('IT-34', one('IT-34-BL-01', 'considerable', ITALIAN_DAY.today), one('IT-34-BL-01', 'low', ITALIAN_DAY.next));
    const { topLine, section } = regionalAvalancheParts(answerInItaly(corner, { 'IT-34': veneto34, ...provinces }), 'summary', ITALY_EVENING, form, 'km');
    expect(topLine).toContain(`; from then 1 Low (Fassa Valley, at the edge too, has 2 Moderate until ${end}). Details below.`);
    expect(section).toContain(`1 Low. Its texts are not shown here. This place is also at the edge of Fassa Valley (Trentino), which has 2 Moderate until ${end}.\n`);
  });

  it("names the service whose bulletin for today could not be read when it is another one's level", () => {
    const veneto34 = withoutToday('IT-34', one('IT-34-BL-01', 'low', ITALIAN_DAY.next));
    expect(evening(answerInItaly(corner, { 'IT-34': veneto34, ...provinces })).section).toContain(
      '⚠️ **The bulletin of the AINEVA avalanche service Veneto for today could not be read (not available), so a warning may be in force now. This is not an all-clear.**'
    );
  });

  describe('without a level for the region today', () => {
    const FRIULI = 'AINEVA avalanche service Friuli Venezia Giulia';
    const tarvisio = (today: ReturnType<typeof friuli>, next: ReturnType<typeof friuli>) =>
      evening(answerInItaly(TARVISIO, { 'IT-36': withNext('IT-36', today, next) }), 'standard');
    const none = `ℹ️ **The bulletin of the ${FRIULI} in force has no avalanche danger level for Julian Alps without Canin.** This does not mean that there is no danger. ` +
      `This is not an all-clear. Bulletin: ${AINEVA}\n\n`;
    const noNext = `*The next bulletin is out, but no level for this region could be read from it. This is not an all-clear. Look at the service's page: ${AINEVA}*\n\n`;
    const level = (mainValue: string) => ({ dangerRatings: [rating(mainValue, 'all_day')] });

    it('has the line on the next bulletin after its text, and no line at the top', () => {
      expect(tarvisio(friuli('today'), friuli('next'))).toEqual({
        topLine: '', section: `## Avalanche danger (${FRIULI})\n\n${none}${noNext}`, allClear: 'keep',
        footer: credit('Protezione Civile della Regione Autonoma Friuli Venezia Giulia, AINEVA', AINEVA)
      });
      const { topLine, section, allClear } = tarvisio(friuli('today'), friuli('next', level('moderate')));
      expect([topLine, allClear]).toEqual(['', 'rated']);
      expect(section).toBe(
        `## Avalanche danger (${FRIULI})\n\n${none}**Next bulletin, valid from 2026-12-29 00:00 to 2026-12-30 00:00 local time:** 2 Moderate. Its texts are not shown here.\n\n`
      );
    });

    it('says in the headline that the next one could not be read', () => {
      const { section, allClear, quietText } = tarvisio(friuli('today'), friuli('next', level('?')));
      expect(section).toContain(none + noNext);
      expect([allClear, quietText]).toEqual(['unread', `The next avalanche bulletin of the ${FRIULI} could not be read, so this is not an all-clear.`]);
    });

    it("has the present sentence when today's could not be read", () => {
      const { section, quietText } = evening(answerInItaly(TARVISIO, { 'IT-36': withoutToday('IT-36', friuli('next')) }));
      expect(quietText).toBe(`The avalanche bulletin of the ${FRIULI} is not valid yet, so this is not an all-clear.`);
      expect(section).toContain('is not valid yet.');
      expect(section).toContain('⚠️ **The bulletin for today could not be read (not available), so a warning may be in force now.');
    });
  });

  it('is only the next bulletin after midnight', () => {
    const { topLine, section } = parts(answerInItaly(CORTINA, veneto, ITALY_MIDNIGHT), 'summary', ITALY_MIDNIGHT);
    expect(topLine).toContain('3 Considerable above 2,200 m, 2 Moderate below 2,200 m, valid until 2026-12-30 00:00 local time. Details below.');
    expect(section).not.toMatch(/Next bulletin|⚠️/);
  });

  it('has the times of day of 12 April, in the margin at the Matterhorn and in the valley of Cogne', () => {
    const file = { 'IT-23': readOf('IT-23', recordedCaaml('aostaValleyApril')) };
    const matterhorn = parts(answerInItaly(MATTERHORN, file, ITALY_APRIL), 'summary', ITALY_APRIL, 'km');
    expect(matterhorn.section).toBe(
      '## Avalanche danger (AINEVA avalanche service Aosta Valley)\n\n' +
      '**Region:** Cervinia and Upper Valpelline Valley. The level is for the whole region, not for your exact point or for one slope.\n\n' +
      '**Danger level: 2 Moderate**, earlier in the day\n**Danger level: 2 Moderate**, as the day progresses\n' +
      '**Valid:** 2026-04-12 00:00 to 2026-04-13 00:00 local time\n' +
      `*This point is just outside the outline of this region (0.5 km at most), so the level of the region is shown.*\n\n${SHORT_END}`
    );
    expect(parts(answerInItaly(COGNE, file, ITALY_APRIL), 'summary', ITALY_APRIL).topLine).toContain(
      ':** 2 Moderate above 2,400 m earlier in the day, 2 Moderate as the day progresses, 1 Low below 2,400 m earlier in the day, valid until 2026-04-13 00:00 '
    );
  });
});

describe('an error of the text generator', () => {
  const varese = { latitude: 45.9, longitude: 8.8 };
  it.each(DETAILS)('is not shown, and a line says so, at %s', detail => {
    const recorded = parts(answerInItaly(varese, { 'IT-25': readOf('IT-25', recordedCaaml('lombardyDecember28')) }), detail, ITALY_EVENING);
    const { section: made } = gurgl({ avalancheActivity: { highlights: '⚠ ERROR: incomplete joker sentence', comment: 'A real text.' } }, detail);
    expect(recorded.section + made).not.toMatch(/joker/i);
    const hasTexts = detail !== 'summary';
    expect(recorded.section.includes("**Danger description:** not usable in the service's English file.\n")).toBe(hasTexts);
    expect(recorded.section.includes('**In short:** In these regions only a little snow is now lying.\n')).toBe(hasTexts);
    expect(made.includes("**In short:** not usable in the service's English file.\n**Danger description:** A real text.\n")).toBe(hasTexts);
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
      [answerAt(VIENNA, {}), DECEMBER], [answerAt(LECH, {}), DECEMBER], [answerAt(OBERGURGL, {}), DECEMBER],
      [answerAt({ latitude: 41.89, longitude: 12.49 }, {}, DECEMBER, 'it'), DECEMBER],
      [answerInItaly(CORTINA, { 'IT-34': withNext('IT-34', recordedCaaml('venetoDecember28'), recordedCaaml('venetoLatest')) }), ITALY_EVENING],
      [answerInItaly(CORTINA, { 'IT-34': withoutToday('IT-34', recordedCaaml('venetoLatest')) }), ITALY_EVENING],
      [answerInItaly(TARVISIO, { 'IT-36': withNext('IT-36', friuli('today'), friuli('next')) }), ITALY_EVENING]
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

it('no text of the next bulletin is shown, so none can open a block', () => {
  const next = recordedCaaml('venetoLatest');
  Object.assign(bulletinOf(next, 'IT-34-BL-02'), { avalancheProblems: [{ problemType: '## x' }], avalancheActivity: { highlights: '# secret', comment: '```' } });
  const answer = answerInItaly(CORTINA, { 'IT-34': withNext('IT-34', recordedCaaml('venetoDecember28'), next) });
  const { topLine, section } = parts(answer, 'full', ITALY_EVENING);
  expect(topLine + section).not.toMatch(/secret|```|## x/i);
  expect(walkMarkdown(separateLines(topLine + section)).lines.filter(({ text }) => text.startsWith('#'))).toHaveLength(1);
});

describe('on an edge, a level in force and a higher one that is over or has not begun', () => {
  const SPAN = 24 * HOUR;
  type Clock = 'over' | 'in force' | 'not begun';
  const hours = (from: number, to: number) => ({ startTime: new Date(from).toISOString(), endTime: new Date(to).toISOString() });
  // DECEMBER is 19:00 local time on 27 December.
  const VALID: Record<Clock, { startTime: string; endTime: string }> = {
    over: hours(DECEMBER_START - SPAN, DECEMBER_START),
    'in force': hours(DECEMBER_START, DECEMBER_END),
    'not begun': hours(DECEMBER + HOUR, DECEMBER + 25 * HOUR)
  };
  const above = (metres: string) => ({ lowerBound: metres });
  const below = (metres: string) => ({ upperBound: metres });
  const row = (regionID: string, validTime: object, dangerRatings: unknown[]): CaamlRow => ({ validTime, regions: [{ regionID }], dangerRatings });
  const only = (...bulletins: CaamlRow[]) => ({ bulletins });
  const { regions } = avalanchePlaceAt(SALZBURG_TYROL.latitude, SALZBURG_TYROL.longitude, 'at')!;
  /** The answer in both orders of the regions, Salzburg's bulletins first. */
  const both = (salzburg: CaamlRow[], tyrol: CaamlRow[], nowMs = DECEMBER): RegionalAnswer[] => {
    const reads = new Map<'AT-05' | 'AT-07', RegionalRead>([['AT-05', readOf('AT-05', only(...salzburg))], ['AT-07', readOf('AT-07', only(...tyrol))]]);
    return [regions, [...regions].reverse()].map(order => regionalAnswer({ regions: order }, reads, nowMs));
  };
  const HIGH = [rating('high', 'all_day', above('2000'))];
  const TWO = [rating('high', 'all_day', above('2000')), rating('considerable', 'all_day', below('2000'))];
  const MODERATE = row('AT-07-06', VALID['in force'], [rating('moderate', 'all_day')]);
  const TOP = '**Avalanche danger (Tyrol), Kaiser Mountains - Waidring Alps:** 2 Moderate, valid until 2026-12-28 17:00 local time; Chiemgau Alps South, at the edge too, ';
  const LINE = '⚠️ *This place is also at the edge of Chiemgau Alps South (Salzburg), whose bulletin has ';
  const ENDED =
    "By this computer's clock that bulletin ended on 2026-12-27 17:00 local time, and no newer one in force was read, so the danger may be higher than the level " +
    "above. Look at the service's page: https://lawine.salzburg.at/en*";
  const BEGINS =
    "By this computer's clock that bulletin is valid from 2026-12-27 20:00 local time. " +
    "Look at the service's page: https://lawine.salzburg.at/en*";

  it.each(DETAILS)('is named in both places, word for word, at %s', detail => {
    for (const [clock, ratings, top, line] of [
      ['over', HIGH, 'had 4 High above 2,000 m until 2026-12-27 17:00, no longer valid', `4 High above 2,000 m. ${ENDED}`],
      ['not begun', HIGH, 'has 4 High above 2,000 m from 2026-12-27 20:00', `4 High above 2,000 m. ${BEGINS}`],
      [
        'over', TWO, 'had 4 High above 2,000 m, 3 Considerable below 2,000 m until 2026-12-27 17:00, no longer valid',
        `4 High above 2,000 m, 3 Considerable below 2,000 m. ${ENDED}`
      ]
    ] as const) {
      for (const answer of both([row('AT-05-21', VALID[clock], [...ratings])], [MODERATE])) {
        const { topLine, section, allClear, footer } = parts(answer, detail, DECEMBER, 'km');
        expect(topLine).toBe(`${TOP}${top}. Details below.\n\n`);
        expect(section).toContain(
          `**Danger level: 2 Moderate**, all day\n**Valid:** 2026-12-27 17:00 to 2026-12-28 17:00 local time\n${LINE}${line}\n`
        );
        expect(section.split('**Danger level:')).toHaveLength(2);
        expect(section).not.toContain('this bulletin is');
        expect(allClear).toBe('rated');
        expect(footer.split('*Avalanche danger: ')).toHaveLength(3);
      }
    }
  });

  it('makes no claim about the time between, when the level above ends before the higher one begins', () => {
    const shorter = row('AT-07-06', hours(DECEMBER_START, DECEMBER + HOUR / 2), [rating('moderate', 'all_day')]);
    for (const answer of both([row('AT-05-21', VALID['not begun'], HIGH)], [shorter])) {
      const { section } = parts(answer, 'standard', DECEMBER, 'km');
      expect(section).toContain(`${LINE}4 High above 2,000 m. ${BEGINS}`);
      expect(section).not.toContain('until then');
    }
  });

  it('has the feet in the section alone', () => {
    for (const answer of both([row('AT-05-21', VALID.over, HIGH)], [MODERATE])) {
      const { topLine, section } = parts(answer);
      expect(topLine).toBe(`${TOP}had 4 High above 2,000 m until 2026-12-27 17:00, no longer valid. Details below.\n\n`);
      expect(section).toContain(`\n${LINE}4 High above 2,000 m (about 6,500 ft). ${ENDED}\n`);
    }
  });

  it('has the levels of a second bulletin for the region that is named', () => {
    const second = [rating('high', 'all_day', above('2000')), rating('moderate', 'all_day', below('2000'))];
    for (const answer of both([row('AT-05-21', VALID.over, TWO), row('AT-05-21', VALID.over, second)], [MODERATE])) {
      expect(parts(answer, 'summary', DECEMBER, 'km').section).toContain(
        `\n${LINE}4 High above 2,000 m, 3 Considerable below 2,000 m. Its file has a second bulletin for that region, with other levels: ` +
        `4 High above 2,000 m, 2 Moderate below 2,000 m. The more cautious one is given. ${ENDED}\n`
      );
    }
  });

  describe('of three regions', () => {
    const place = avalanchePlaceAt(46.5088, 11.8281, 'it')!;
    const reads = (veneto: RegionalRead): Map<'IT-32-BZ' | 'IT-32-TN' | 'IT-34', RegionalRead> => new Map([
      ['IT-32-BZ', readOf('IT-32-BZ', only(row('IT-32-BZ-18-02', VALID.over, [rating('considerable', 'all_day')])))],
      ['IT-32-TN', readOf('IT-32-TN', only(row('IT-32-TN-16', VALID.over, [rating('high', 'all_day')])))],
      ['IT-34', veneto]
    ]);
    const LOW = [rating('low', 'all_day')];
    const today = only(row('IT-34-BL-01', VALID['in force'], LOW));

    it('both are named, the higher first, with one text for every order of the regions', () => {
      const [a, b, c] = place.regions;
      const texts = [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]].map(order => {
        const { topLine, section } = parts(regionalAnswer({ regions: order }, reads(readOf('IT-34', today)), DECEMBER));
        return topLine + section;
      });
      expect(new Set(texts).size).toBe(1);
      expect(texts[0]).toMatch(/; [^;]+, at the edge too, had 4 High until 2026-12-27 17:00, no longer valid; [^;]+, at the edge too, had 3 Considerable until 2026-12-27 17:00, no longer valid\. Details below\.\n/);
      expect(texts[0].match(/^⚠️ \*This place is also at the edge of .*$/gm)?.map(line => /whose bulletin has (\d)/.exec(line)?.[1])).toEqual(['4', '3']);
    });

    it("comes after the next bulletin in the line at the top, and before its line in the section", () => {
      const next = only(row('IT-34-BL-01', hours(DECEMBER_END, DECEMBER_END + SPAN), [rating('moderate', 'all_day')]));
      const { topLine, section } = parts(regionalAnswer(place, reads(withNext('IT-34', today, next)), DECEMBER));
      expect(topLine).toMatch(/:\*\* 1 Low, valid until 2026-12-28 17:00 local time; from then 2 Moderate; [^;]+, at the edge too, had 4 High until [^;]+; [^;]+ had 3 Considerable until 2026-12-27 17:00, no longer valid\. Details below\.\n\n$/);
      expect(section.indexOf('whose bulletin has 3 Considerable')).toBeLessThan(section.indexOf('**Next bulletin, valid from '));
    });
  });

  it("names nothing for a service whose file of today could not be read", () => {
    const latest = only(row('IT-34-BL-01', VALID['not begun'], [rating('high', 'all_day')]));
    const place = avalanchePlaceAt(46.5088, 11.8281, 'it')!;
    const { topLine, section } = parts(regionalAnswer(place, new Map([
      ['IT-32-BZ', readOf('IT-32-BZ', only(row('IT-32-BZ-18-02', VALID['in force'], [rating('low', 'all_day')])))],
      ['IT-32-TN', readOf('IT-32-TN', only(row('IT-32-TN-16', VALID['in force'], [rating('moderate', 'all_day')])))],
      ['IT-34', withoutToday('IT-34', latest)]
    ]), DECEMBER));
    expect(topLine).toContain('2 Moderate (another level could not be read, so the danger may be higher), valid until 2026-12-28 17:00 local time; from 2026-12-27 20:00 (for ');
    expect(topLine).toContain(') 4 High. Details below.');
    expect(section).not.toContain('whose bulletin has');
  });

  it('hides no level in force and no higher one, over all levels and clocks', () => {
    const NAMES = ['low', 'moderate', 'considerable', 'high', 'very_high'];
    const WORDS = ['1 Low', '2 Moderate', '3 Considerable', '4 High', '5 Very high'];
    const clocks = Object.keys(VALID) as Clock[];
    let cases = 0;
    let naming = 0;
    for (const [s, salzburg] of NAMES.entries()) for (const [t, tyrol] of NAMES.entries()) for (const one of clocks) for (const other of clocks) {
      const sides = [{ level: s, clock: one }, { level: t, clock: other }];
      const inForce = sides.filter(({ clock }) => clock === 'in force').map(({ level }) => level);
      const first = inForce.length > 0 ? Math.max(...inForce) : Math.max(s, t);
      for (const answer of both([row('AT-05-21', VALID[one], [rating(salzburg)])], [row('AT-07-06', VALID[other], [rating(tyrol)])])) {
        const { topLine, section, allClear } = parts(answer);
        cases += 1;
        naming += Number(section.includes('whose bulletin has'));
        expect(section.match(/\*\*Danger level: [^*]+/g)).toEqual([`**Danger level: ${WORDS[first]}`]);
        expect(topLine).toContain(WORDS[Math.max(s, t)]);
        expect(section).toContain(WORDS[Math.max(s, t)]);
        expect(allClear).toBe('rated');
      }
    }
    expect([cases, naming]).toEqual([450, 80]);
  });
});
