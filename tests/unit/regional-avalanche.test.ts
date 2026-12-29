/**
 * The bulletins of the Austrian avalanche warning services, read and matched (src/utils/regionalAvalanche.ts). Pure; the
 * files are recorded.
 */

import { describe, it, expect } from 'vitest';
import {
  avalanchePlaceAt, readRegionalBulletin, regionalAnswer,
  type RegionalAnswer, type RegionalLevel, type RegionalRated, type RegionalRead
} from '../../src/utils/regionalAvalanche.js';
import { freshUntil } from '../../src/utils/slfBulletin.js';
import {
  APRIL, DECEMBER, DECEMBER_END, DECEMBER_START, GRAZ_HIGHLANDS, HOUR, ITALY_EVENING, ITALY_MIDNIGHT, LECCO, LECCO_VALTELLINA, LECH, LIVIGNO, CORTINA, ROME, TARVISIO, ITALIAN_DAY, answerInItaly, friuli, withNext, withoutToday,
  OBERGURGL, SALZBURG_TYROL, SCHLADMING, ST_ANTON,
  TYROL_VORARLBERG, VIENNA, answerAt, bulletinOf, changedCaaml, readOf, recordedCaaml, type CaamlBody, type CaamlRow
} from '../helpers/regionalAvalancheFixture.js';

const DAY = 24 * HOUR;
const GURGL = 'AT-07-21';

type Rated = Extract<RegionalAnswer, { state: 'rated' }>;
function rated(answer: RegionalAnswer): Rated {
  if (answer.state !== 'rated') throw new Error(`the state is ${answer.state}`);
  return answer;
}
const short = (levels: readonly RegionalLevel[]) => levels.map(({ level, period, heights }) => [level, period, heights]);
/** Obergurgl, with changes to its bulletin. */
const gurgl = (change: CaamlRow, nowMs = DECEMBER) => answerAt(OBERGURGL, { 'AT-07': changedCaaml(change) }, nowMs);
const levelsOf = (dangerRatings: unknown) => short(rated(gurgl({ dangerRatings })).bulletin.levels);
/** The recorded Tyrol file without the region of Obergurgl. */
function withoutGurgl(...added: unknown[]): CaamlBody {
  const body = recordedCaaml();
  const row = bulletinOf(body, GURGL);
  row.regions = [...(row.regions as Array<{ regionID: string }>).filter(({ regionID }) => regionID !== GURGL), ...added];
  return body;
}

describe('a region with a level', () => {
  it('has the levels of Obergurgl, the higher first although the file has it second', () => {
    const answer = rated(answerAt(OBERGURGL, { 'AT-07': recordedCaaml() }));
    expect(answer.region).toMatchObject({ id: GURGL, name: 'Gurgler Group', service: { id: 'AT-07' } });
    expect(short(answer.bulletin.levels)).toEqual([[3, 'all_day', { from: 2200 }], [2, 'all_day', { to: 2200 }]]);
    expect(answer).toMatchObject({ mayBeHigher: false, allClear: 'rated', credited: [{ id: 'AT-07' }] });
    expect(answer.bulletin).toMatchObject({ startMs: DECEMBER_START, endMs: DECEMBER_END, publishedMs: DECEMBER_START });
    expect(answer.levelIds).toEqual([`AT-07 ${DECEMBER_START} 3 2200- all_day`, `AT-07 ${DECEMBER_START} 2 -2200 all_day`]);
  });

  it('has its problems, with the slopes clockwise from north', () => {
    const { problems } = rated(answerAt(SCHLADMING, { 'AT-06': recordedCaaml('styria') })).bulletin;
    expect(problems).toEqual({
      leftOut: 0,
      items: [
        { name: 'Wind slab', period: 'all_day', levelWord: 'moderate', slopes: ['NE', 'E', 'SE', 'S', 'SW'], heights: { from: 'treeline' } },
        { name: 'Persistent weak layers', period: 'all_day', levelWord: 'moderate', slopes: ['N', 'NE', 'NW'], heights: { from: 2000 } }
      ]
    });
  });

  it('has the three levels of 12 April in order, the one with no height too', () => {
    const answer = rated(answerAt(OBERGURGL, { 'AT-07': recordedCaaml('tyrolApril') }, APRIL));
    expect(short(answer.bulletin.levels)).toEqual([[3, 'all_day', { to: 3000 }], [2, 'all_day', { from: 3000 }], [1, 'all_day', 'none']]);
    expect(answer.bulletin.problems.items.some(({ levelWord }) => levelWord !== undefined)).toBe(false);
  });

  it('has "later" before "earlier" when it is higher', () => {
    // AT-07-29-02, in the bulletin with "low, earlier" and "moderate, later".
    const list = readRegionalBulletin(recordedCaaml('tyrolApril'), 'AT-07')!;
    const row = list.bulletins.find(({ regionIds }) => regionIds.includes('AT-07-29-02')) as RegionalRated;
    expect(short(row.levels)).toEqual([[2, 'later', 'none'], [1, 'earlier', 'none']]);
  });

  it('sorts equal levels by their time of day', () => {
    const at = (validTimePeriod?: string) => ({ mainValue: 'high', validTimePeriod });
    expect(levelsOf([at(), at('later'), at('earlier'), at('all_day')]).map(([, period]) => period)).toEqual(['all_day', 'earlier', 'later', 'unknown']);
  });

  it.each([['low', 1], ['moderate', 2], ['considerable', 3], ['high', 4], ['very_high', 5]])('reads %s as %i', (mainValue, level) => {
    expect(levelsOf([{ mainValue, validTimePeriod: 'all_day' }])).toEqual([[level, 'all_day', 'none']]);
  });

  it.each(['extreme', 'constructor', 3, null, undefined])('keeps a level beside the value %s, which may be higher', mainValue => {
    const answer = rated(gurgl({ dangerRatings: [{ mainValue }, { mainValue: 'low' }] }));
    expect([answer.bulletin.levels.length, answer.mayBeHigher]).toEqual([1, true]);
  });

  it('cuts at six levels, and says that it may be higher', () => {
    const answer = rated(gurgl({ dangerRatings: Array.from({ length: 7 }, (_, i) => ({ mainValue: i === 6 ? 'high' : 'low' })) }));
    expect([answer.bulletin.levels.length, answer.bulletin.levels[0].level, answer.mayBeHigher, answer.levelIds.length]).toEqual([6, 4, true, 6]);
  });

  it('keeps a word beside it', () => {
    const answer = rated(gurgl({ dangerRatings: [{ mainValue: 'no_snow', elevation: { upperBound: '1500' } }, { mainValue: 'low' }] }));
    expect(answer.bulletin.words).toEqual([{ word: 'no snow', period: 'unknown', heights: { to: 1500 } }]);
    expect(answer.mayBeHigher).toBe(false);
  });
});

describe('heights', () => {
  it.each<[unknown, unknown]>([
    [undefined, 'none'],
    [{}, 'none'],
    [{ lowerBound: '0' }, { from: 0 }],
    [{ lowerBound: 'treeline' }, { from: 'treeline' }],
    [{ lowerBound: '1400', upperBound: '2600' }, { from: 1400, to: 2600 }],
    [{ lowerBound: '2000', upperBound: 'treeline' }, { from: 2000, to: 'treeline' }],
    [{ lowerBound: '9000' }, { from: 9000 }],
    ...[
      null, [], 'x', { height: '2000' }, { lowerBound: 'abc' }, { lowerBound: null }, { lowerBound: '9001' }, { upperBound: '0' }, { lowerBound: '-5' },
      { lowerBound: '2000', upperBound: 'abc' }, { lowerBound: '2600', upperBound: '1400' }, { lowerBound: '2000', upperBound: '2000' },
      { lowerBound: 'treeline', upperBound: 'treeline' }, { lowerBound: '2e3' }
    ].map((bad): [unknown, unknown] => [bad, 'unreadable'])
  ])('reads %j as %j, and the level stays', (elevation, heights) => {
    expect(levelsOf([{ mainValue: 'considerable', validTimePeriod: 'all_day', elevation }])).toEqual([[3, 'all_day', heights]]);
  });
});

describe('problems and texts', () => {
  const problemsOf = (avalancheProblems: unknown) => rated(gurgl({ avalancheProblems })).bulletin.problems;

  it('gives no slopes when one of them is not known, or none is given', () => {
    const slopes = (aspects: unknown) => problemsOf([{ problemType: 'new_snow', aspects }]).items[0].slopes;
    expect(slopes(['S', 'N', 'S'])).toEqual(['N', 'S']);
    expect(slopes(['NW', 'E', 'SE', 'S', 'SW', 'W', 'NE', 'N'])).toHaveLength(8);
    for (const bad of [['N', 'NNE'], ['N', null], [], undefined, 'N']) expect(slopes(bad)).toBeUndefined();
  });

  it('counts what is left out', () => {
    expect(problemsOf([{}, null, { problemType: 'wet_snow' }])).toMatchObject({ items: [{ name: 'Wet snow' }], leftOut: 2 });
    expect(problemsOf(Array.from({ length: 12 }, () => ({ problemType: 'wet_snow' })))).toMatchObject({ items: { length: 10 }, leftOut: 2 });
    expect(problemsOf('x')).toEqual({ items: [], leftOut: 1 });
    expect(problemsOf(undefined)).toEqual({ items: [], leftOut: 0 });
  });

  it('takes the HTML marks out of a text, keeps it to one line and cuts it', () => {
    const { bulletin } = rated(gurgl({ avalancheActivity: { highlights: 'One<br/>two\n# three', comment: 'x'.repeat(2_500) } }));
    expect(bulletin.highlights).toBe('One two # three');
    expect(bulletin.comment).toBe(`${'x'.repeat(2_000)} …`);
    expect(rated(gurgl({ avalancheActivity: null })).bulletin.comment).toBeUndefined();
  });
});

describe('the clock', () => {
  const tyrol = (nowMs: number) => answerAt(OBERGURGL, { 'AT-07': recordedCaaml() }, nowMs);

  it.each([['before its start', DECEMBER_START - HOUR], ['1 h after its end', DECEMBER_END + HOUR], ['47 h after its end', DECEMBER_END + 47 * HOUR]])(
    'keeps the level %s',
    (_, nowMs) => {
      expect(rated(tyrol(nowMs)).bulletin.levels[0].level).toBe(3);
    }
  );

  it('has no level 49 h after its end, and the date', () => {
    expect(tyrol(DECEMBER_END + 49 * HOUR)).toMatchObject({ state: 'over', endMs: DECEMBER_END, othersNewer: false, allClear: 'unread', levelIds: [] });
  });

  it('has the level to the last ms of the 48 h', () => {
    expect(tyrol(DECEMBER_END + 172_799_999).state).toBe('rated');
    expect(tyrol(DECEMBER_END + 172_800_000).state).toBe('rated');
    expect(tyrol(DECEMBER_END + 172_800_001).state).toBe('over');
  });

  it('is a gap to the last ms before the 14 days', () => {
    expect(tyrol(DECEMBER_END + 1_209_599_999).allClear).toBe('unread');
    expect(tyrol(DECEMBER_END + 1_209_600_000)).toMatchObject({ state: 'over', allClear: 'keep' });
    expect(tyrol(DECEMBER_END + 1_209_600_001).allClear).toBe('keep');
  });

  it('is a gap for 14 days, and then the season is over', () => {
    expect(tyrol(DECEMBER_END + 13 * DAY).allClear).toBe('unread');
    expect(tyrol(DECEMBER_END + 15 * DAY)).toMatchObject({ state: 'over', allClear: 'keep', credited: [{ id: 'AT-07' }] });
  });

  it('says when only this region is over', () => {
    const validTime = { startTime: '2026-12-20T16:00:00Z', endTime: '2026-12-21T16:00:00Z' };
    expect(gurgl({ validTime })).toMatchObject({ state: 'over', endMs: Date.parse('2026-12-21T16:00:00Z'), othersNewer: true });
  });

  it('is the same for a region that no bulletin names', () => {
    const styria = (nowMs: number) => answerAt(GRAZ_HIGHLANDS, { 'AT-06': recordedCaaml('styria') }, nowMs);
    const validities = [{ startMs: DECEMBER_START, endMs: DECEMBER_END }];
    // The ✅ may stay only while the bulletin is in force, to the ms.
    for (const [nowMs, allClear] of [
      [DECEMBER_START - HOUR, 'unread'], [DECEMBER_START - 1, 'unread'], [DECEMBER_START, 'keep'], [DECEMBER, 'keep'], [DECEMBER_END - 1, 'keep'],
      [DECEMBER_END, 'unread'], [DECEMBER_END + HOUR, 'unread'], [DECEMBER_END + 48 * HOUR, 'unread']
    ] as const) {
      expect(styria(nowMs)).toMatchObject({ state: 'noLevel', region: { name: 'Graz Highlands West' }, validities, allClear });
    }
    expect(styria(DECEMBER_END + 49 * HOUR)).toMatchObject({ state: 'over', endMs: DECEMBER_END, allClear: 'unread' });
  });
});

describe('the other states', () => {
  it('has a word in place of a level, for 48 h too', () => {
    const dangerRatings = [{ mainValue: 'no_snow', validTimePeriod: 'all_day' }];
    expect(gurgl({ dangerRatings })).toMatchObject({ state: 'wordOnly', bulletin: { words: [{ word: 'no snow' }] }, allClear: 'keep', levelIds: [] });
    for (const nowMs of [DECEMBER_START - 1, DECEMBER_END, DECEMBER_END + 47 * HOUR]) {
      expect(gurgl({ dangerRatings }, nowMs)).toMatchObject({ state: 'wordOnly', allClear: 'unread' });
    }
    expect(gurgl({ dangerRatings }, DECEMBER_END + 49 * HOUR).state).toBe('over');
    expect(gurgl({ dangerRatings: [...dangerRatings, { mainValue: 'extreme' }] }).state).toBe('unread');
  });

  it('is outside, or in Vorarlberg, with no read at all', () => {
    expect(answerAt(VIENNA, {})).toEqual({ state: 'outside', allClear: 'keep', credited: [], levelIds: [] });
    expect(answerAt(LECH, {})).toMatchObject({ state: 'notRead', region: { name: 'Lechtal Alps Vorarlberg' }, allClear: 'unread', credited: [] });
  });

  it('is unread after a failed read, and keeps the error', () => {
    const error = new Error('x');
    const answer = regionalAnswer(avalanchePlaceAt(OBERGURGL.latitude, OBERGURGL.longitude, 'at')!, new Map([['AT-07', { ok: false, error }]]), DECEMBER);
    expect(answer).toMatchObject({ state: 'unread', failure: { error }, allClear: 'unread', credited: [] });
    expect(answerAt(OBERGURGL, {})).toMatchObject({ state: 'unread', failure: { error: undefined } });
  });
});

describe('what cannot be known', () => {
  it.each([[null], ['']  , [undefined], [[]], [{}], [{ bulletins: [] }], [{ bulletins: {} }]])('has no list in %j', body => {
    expect(readRegionalBulletin(body, 'AT-07')).toBeUndefined();
  });

  const valid = { startTime: '2026-12-27T16:00:00Z', endTime: '2026-12-28T16:00:00Z' };
  it.each<[string, CaamlRow]>([
    ['no validity', { validTime: undefined }],
    ['a start with no time zone', { validTime: { ...valid, startTime: '2026-12-27T16:00:00' } }],
    ['an end that is no date', { validTime: { ...valid, endTime: '2026-12-32T16:00:00Z' } }],
    ['an end before the start', { validTime: { startTime: valid.endTime, endTime: valid.startTime } }],
    ['no levels', { dangerRatings: [] }],
    ['levels that are no list', { dangerRatings: { mainValue: 'low' } }],
    ['a level that is not in the scale', { dangerRatings: [{ mainValue: 'extreme' }] }],
    ['an entry that is no object', { dangerRatings: [null] }]
  ])('is unread with %s, and the regions of other bulletins keep their level', (_, change) => {
    const answer = gurgl(change);
    expect(answer).toMatchObject({ state: 'unread', allClear: 'unread' });
    expect(answer).not.toHaveProperty('failure');
    expect(rated(answerAt(ST_ANTON, { 'AT-07': changedCaaml(change) })).bulletin.levels[0].level).toBe(2);
    expect(readRegionalBulletin(changedCaaml(change), 'AT-07')!.whole).toBe(false);
  });

  it('is unread for a region in no bulletin when a new number is in the file', () => {
    const unknown = withoutGurgl({ regionID: 'AT-07-99' });
    expect(answerAt(OBERGURGL, { 'AT-07': withoutGurgl() }).state).toBe('noLevel');
    expect(answerAt(OBERGURGL, { 'AT-07': unknown }).state).toBe('unread');
    expect(answerAt(OBERGURGL, { 'AT-07': withoutGurgl({ regionID: 'AT-07' }) }).state).toBe('unread');
    // A listed region has its level, but the new number can stand for it in a second bulletin. The file says the same each time, so it is whole.
    expect(rated(answerAt(ST_ANTON, { 'AT-07': unknown })).mayBeHigher).toBe(true);
    expect(readRegionalBulletin(unknown, 'AT-07')).toMatchObject({ whole: true, unknownRegion: true });
    expect(answerAt(OBERGURGL, { 'AT-07': withoutGurgl({ regionID: 'AT-02-99' }) }).state).toBe('noLevel');
  });

  it.each([null, 'AT-07-21', {}, { regionID: 721 }, { regionID: '' }, { regionID: ' ' }])('is unread when the entry of its region is %j', entry => {
    const body = withoutGurgl(entry);
    expect(readRegionalBulletin(body, 'AT-07')).toMatchObject({ whole: false, unknownRegion: false });
    expect(answerAt(OBERGURGL, { 'AT-07': body }).state).toBe('unread');
    expect(rated(answerAt(ST_ANTON, { 'AT-07': body })).bulletin.levels[0].level).toBe(2);
  });

  it('reads a number with a space or in small letters', () => {
    expect(answerAt(OBERGURGL, { 'AT-07': withoutGurgl({ regionID: ' at-07-21 ' }) }).state).toBe('rated');
  });

  it('is unread for a region in no bulletin when a list was cut', () => {
    const many = withoutGurgl();
    many.bulletins = Array.from({ length: 101 }, () => many.bulletins[0]);
    expect(readRegionalBulletin(many, 'AT-07')).toMatchObject({ trimmed: true, whole: false, bulletins: { length: 100 } });
    expect(answerAt(OBERGURGL, { 'AT-07': many }).state).toBe('unread');
    const wide = withoutGurgl(...Array.from({ length: 201 }, () => ({ regionID: 'AT-02-09' })));
    expect(answerAt(OBERGURGL, { 'AT-07': wide }).state).toBe('unread');
  });

  describe('when the file is cut', () => {
    const { validTime } = recordedCaaml().bulletins[0];
    const over = { startTime: '2026-12-20T16:00:00Z', endTime: '2026-12-21T16:00:00Z' };
    const row = (mainValue: string, change: CaamlRow = {}): CaamlRow =>
      ({ validTime, regions: [{ regionID: GURGL }], dangerRatings: [{ mainValue, validTimePeriod: 'all_day' }], ...change });
    const others = (count: number) => Array.from({ length: count }, () => ({ regionID: 'AT-07-07' }));
    /** `first`, and "very high" in the bulletin at `place`. */
    const byBulletin = (first: CaamlRow, place: number): CaamlBody =>
      ({ bulletins: [first, ...Array.from({ length: place - 2 }, () => row('low', { regions: others(1) })), row('very_high')] });
    /** `first`, and "very high" in the second bulletin, which has the region at `place`. */
    const byRegion = (first: CaamlRow, place: number): CaamlBody =>
      ({ bulletins: [first, row('very_high', { regions: [...others(place - 1), { regionID: GURGL }] })] });

    it.each<[string, (first: CaamlRow, place: number) => CaamlBody, number]>([['bulletin', byBulletin, 100], ['region', byRegion, 200]])(
      'at the last %s that is read, what was kept never stands for a higher level behind it',
      (_, body, last) => {
        const at = (first: CaamlRow, place: number) => answerAt(OBERGURGL, { 'AT-07': body(first, place) });
        for (const first of [row('low'), row('no_snow'), row('no_rating'), row('low', { validTime: over })]) {
          expect(rated(at(first, last))).toMatchObject({ mayBeHigher: false, bulletin: { levels: [{ level: 5 }] } });
        }
        expect(rated(at(row('low'), last + 1))).toMatchObject({ mayBeHigher: true, bulletin: { levels: [{ level: 1 }] } });
        for (const first of [row('no_snow'), row('no_rating'), row('low', { validTime: over })]) {
          expect(at(first, last + 1)).toMatchObject({ state: 'unread', allClear: 'unread' });
        }
      }
    );
  });

  it.each(['AT-07_21', 'AT07-21', 'AT-0721', 'AT-7-21', 'AT', '?', 'AT-07-21\u200B', '721'])('is unread when the number of its region is %j', regionID => {
    const body = withoutGurgl({ regionID });
    expect(readRegionalBulletin(body, 'AT-07')!.whole).toBe(false);
    expect(answerAt(OBERGURGL, { 'AT-07': body })).toMatchObject({ state: 'unread', allClear: 'unread' });
    // The other regions keep their level. One that the bulletin with the lost number does not name may have a higher one there.
    const sibling = body.bulletins.find(({ regions }) => (regions as unknown[]).some(one => (one as { regionID: string }).regionID === regionID))!;
    const siblings = readRegionalBulletin({ bulletins: [sibling] }, 'AT-07')!.bulletins[0];
    expect(siblings).toMatchObject({ state: 'rated', levels: [{ level: 3 }, { level: 2 }] });
    expect(siblings.regionIds.length).toBeGreaterThan(0);
    expect(rated(answerAt(ST_ANTON, { 'AT-07': body }))).toMatchObject({ mayBeHigher: true, bulletin: { levels: [{ level: 2 }] } });
  });

  it.each(['IT-32-BZ_08', 'IT-32BZ-08', 'IT-32-BZ08', 'IT-32'])('is unread in South Tyrol when the number of a region is %j', regionID => {
    const body = recordedCaaml('southTyrol');
    body.bulletins.push({ ...body.bulletins[0], regions: [{ regionID }] });
    expect(readRegionalBulletin(body, 'IT-32-BZ')!.whole).toBe(false);
  });

  it.each(['IT-21-VB-01', 'IT-32-BZ-01', 'CH-7111', 'SI-01', 'DE-BY-10', 'AT-08-03-01'])('leaves out the region %s of another service', regionID => {
    const body = withoutGurgl({ regionID });
    expect(readRegionalBulletin(body, 'AT-07')).toMatchObject({ whole: true, unknownRegion: false });
    expect(answerAt(OBERGURGL, { 'AT-07': body }).state).toBe('noLevel');
  });

  it.each(['IT-345', 'IT-3', 'IT-34BL-02', 'IT-32-TN16', 'IT-57-AP-01'])('is unread in Trentino when the number of a region is %j', regionID => {
    const body = recordedCaaml('trentino');
    body.bulletins.push({ ...body.bulletins[0], regions: [{ regionID }] });
    expect(readRegionalBulletin(body, 'IT-32-TN')!.whole).toBe(false);
  });

  it.each(['IT-34-BL-02', 'IT-MeteoMont-01-1'])('leaves out the region %s of another publisher in Trentino', regionID => {
    const body = recordedCaaml('trentino');
    body.bulletins.push({ ...body.bulletins[0], regions: [{ regionID }] });
    expect(readRegionalBulletin(body, 'IT-32-TN')).toMatchObject({ whole: true, unknownRegion: false });
  });

  it('is unread when the file names no region of its service', () => {
    expect(answerAt(OBERGURGL, { 'AT-07': recordedCaaml('styria') }).state).toBe('unread');
  });

  it('reads each recorded file whole, with no new number', () => {
    for (const [file, id] of [
      ['tyrol', 'AT-07'], ['styria', 'AT-06'], ['lowerAustria', 'AT-03'], ['salzburg', 'AT-05'], ['tyrolApril', 'AT-07'],
      ['salzburgApril', 'AT-05'], ['carinthiaDecember24', 'AT-02'],
      ['southTyrol', 'IT-32-BZ'], ['trentino', 'IT-32-TN'], ['venetoLatest', 'IT-34'], ['venetoDecember28', 'IT-34'],
      ['lombardyLatest', 'IT-25'], ['lombardyDecember28', 'IT-25'], ['friuliLatest', 'IT-36'], ['aostaValleyApril', 'IT-23']
    ] as const) {
      expect(readRegionalBulletin(recordedCaaml(file), id), file).toMatchObject({ whole: true, trimmed: false, unknownRegion: false });
    }
  });
});

describe('a region in two bulletins', () => {
  const second = (change: CaamlRow, nowMs = DECEMBER) => {
    const body = recordedCaaml();
    body.bulletins.push({ ...bulletinOf(body, GURGL), regions: [{ regionID: GURGL }], ...change });
    return answerAt(OBERGURGL, { 'AT-07': body }, nowMs);
  };
  const high = [{ mainValue: 'high' }];

  it('has the higher level, and the one in force before another', () => {
    expect(rated(second({ dangerRatings: high })).bulletin.levels[0].level).toBe(4);
    const old = { startTime: '2026-12-26T16:00:00Z', endTime: '2026-12-27T16:00:00Z' };
    expect(rated(second({ dangerRatings: high, validTime: old })).bulletin.levels[0].level).toBe(3);
  });

  it('may be higher when one of them cannot be read', () => {
    expect(rated(second({ dangerRatings: [] }))).toMatchObject({ mayBeHigher: true, bulletin: { levels: [{ level: 3 }, { level: 2 }] } });
  });
});

describe('a region in two bulletins of the recorded file of Lombardy', () => {
  /** The file, and the same with its bulletins in the other order. */
  const both = (point: { latitude: number; longitude: number }, file = recordedCaaml('lombardyDecember28')) => [file.bulletins, [...file.bulletins].reverse()]
    .map(bulletins => rated(answerAt(point, { 'IT-25': { bulletins } }, ITALY_EVENING, 'it')));

  it('has the higher second level for Livigno, and names the other, in both orders', () => {
    const [one, other] = both(LIVIGNO);
    expect(other).toEqual(one);
    expect(short(one.bulletin.levels)).toEqual([[3, 'all_day', { from: 2200 }], [2, 'all_day', { to: 2200 }]]);
    expect(one.others.map(short)).toEqual([[[3, 'all_day', { from: 2200 }], [1, 'all_day', { to: 2200 }]]]);
    expect(one.mayBeHigher).toBe(false);
  });

  it('has the higher level for Lecco, and names the lower, in both orders', () => {
    const [one, other] = both(LECCO);
    expect(other).toEqual(one);
    expect(short(one.bulletin.levels)).toEqual([[3, 'all_day', { from: 2200 }], [2, 'all_day', { to: 2200 }]]);
    expect(one.others.map(short)).toEqual([[[2, 'all_day', { from: 1600 }], [1, 'all_day', { to: 1600 }]]]);
  });

  /** Lecco's three levels at the front of the list, then `change` in a second bulletin. */
  const withSecond = (change: CaamlRow, first: CaamlRow = {}) => {
    const file = recordedCaaml('lombardyLatest');
    const row = { ...bulletinOf(file, 'IT-25-LC-01'), regions: [{ regionID: 'IT-25-LC-01' }], ...first };
    return both(LECCO, { bulletins: [row, { ...row, ...change }] });
  };
  const at = (mainValue: string, lowerBound?: string, validTimePeriod = 'all_day') => ({ mainValue, validTimePeriod, elevation: lowerBound && { lowerBound } });

  it('has the one whose highest level covers more metres', () => {
    for (const answer of withSecond({ dangerRatings: [at('high', '1800')] }, { dangerRatings: [at('high', '2400'), at('considerable')] })) {
      expect(short(answer.bulletin.levels)).toEqual([[4, 'all_day', { from: 1800 }]]);
      expect(answer.others).toHaveLength(1);
    }
  });

  it('names another time of day', () => {
    for (const { others } of withSecond({ dangerRatings: [at('high', '1800', 'later')] }, { dangerRatings: [at('high', '1800')] })) expect(others).toHaveLength(1);
  });

  it('does not name one with equal levels, whatever its texts say, or one with another validity', () => {
    const texts = withSecond({ avalancheActivity: { comment: 'Another text' } });
    expect(texts[1]).toEqual(texts[0]);
    const day = { startTime: '2026-12-29T23:00:00Z', endTime: '2026-12-30T23:00:00Z' };
    for (const { others } of [...texts, ...withSecond({ validTime: day, dangerRatings: [at('low')] })]) expect(others).toEqual([]);
  });
});

describe('the file of today with the next one', () => {
  const at = answerInItaly;
  const veneto = withNext('IT-34', recordedCaaml('venetoDecember28'), recordedCaaml('venetoLatest'));
  const tomorrow = 24 * HOUR + ITALY_MIDNIGHT;

  it("has today's levels for Cortina, and tomorrow's beside them", () => {
    const answer = rated(at(CORTINA, { 'IT-34': veneto }));
    expect(short(answer.bulletin.levels)).toEqual([[3, 'all_day', { from: 'treeline' }], [2, 'all_day', { to: 'treeline' }]]);
    expect(answer).toMatchObject({ allClear: 'rated', bulletin: { endMs: ITALY_MIDNIGHT }, credited: [{ id: 'IT-34' }] });
    expect(answer.next).toMatchObject({
      state: 'rated', region: { id: 'IT-34-BL-02' }, mayBeHigher: false, others: [], beside: [],
      bulletin: { startMs: ITALY_MIDNIGHT, endMs: tomorrow, levels: [{ level: 3, heights: { from: 2200 } }, { level: 2, heights: { to: 2200 } }] }
    });
    expect(answer.levelIds).toEqual([
      `IT-34 ${ITALY_MIDNIGHT - 24 * HOUR} 3 treeline- all_day`, `IT-34 ${ITALY_MIDNIGHT - 24 * HOUR} 2 -treeline all_day`,
      `IT-34 ${ITALY_MIDNIGHT} 3 2200- all_day`, `IT-34 ${ITALY_MIDNIGHT} 2 -2200 all_day`
    ]);
    expect(answer).not.toHaveProperty('todayUnread');
  });

  it("is tomorrow's alone when midnight passed after the read", () => {
    expect(at(CORTINA, { 'IT-34': veneto }, ITALY_MIDNIGHT - 1).next?.state).toBe('rated');
    const answer = rated(at(CORTINA, { 'IT-34': veneto }, ITALY_MIDNIGHT));
    expect(answer).toMatchObject({ bulletin: { startMs: ITALY_MIDNIGHT } });
    expect(answer).not.toHaveProperty('next');
    expect(at(CORTINA, { 'IT-34': withoutToday('IT-34', recordedCaaml('venetoLatest')) }, ITALY_MIDNIGHT)).not.toHaveProperty('todayUnread');
  });

  const tarvisio = (today: CaamlBody, next: CaamlBody) => at(TARVISIO, { 'IT-36': withNext('IT-36', today, next) });
  const level = (mainValue: string) => ({ dangerRatings: [{ mainValue, validTimePeriod: 'all_day' }] });

  it('keeps the ✅ only when the region is in neither file', () => {
    expect(tarvisio(friuli('today'), friuli('next'))).toMatchObject({
      state: 'noLevel', allClear: 'keep', levelIds: [], next: { state: 'none', region: { id: 'IT-36-UD-03' } }
    });
  });

  it('loses it for a level tomorrow alone', () => {
    expect(tarvisio(friuli('today'), friuli('next', level('moderate')))).toMatchObject({
      state: 'noLevel', allClear: 'rated', levelIds: [`IT-36 ${ITALY_MIDNIGHT} 2 none all_day`], next: { state: 'rated' }, credited: [{ id: 'IT-36' }]
    });
    expect(tarvisio(friuli('today', level('no_snow')), friuli('next', level('low')))).toMatchObject({ state: 'wordOnly', allClear: 'rated' });
  });

  it('loses it when tomorrow cannot be known', () => {
    expect(tarvisio(friuli('today'), friuli('next', level('?')))).toMatchObject({ state: 'noLevel', allClear: 'unread', next: { state: 'unread' } });
  });

  it('has a word tomorrow as no level', () => {
    expect(tarvisio(friuli('today'), friuli('next', level('no_snow')))).toMatchObject({ allClear: 'keep', next: { state: 'none' } });
  });

  it("has the credit and the level of tomorrow when today's file is damaged for the region", () => {
    expect(tarvisio(friuli('today', level('?')), friuli('next', level('high')))).toMatchObject({
      state: 'unread', allClear: 'unread', credited: [{ id: 'IT-36' }], next: { state: 'rated', bulletin: { levels: [{ level: 4 }] } }
    });
    expect(tarvisio(friuli('today', level('?')), friuli('next')).credited).toEqual([]);
  });

  it("says when today's file could not be read, and has tomorrow's level", () => {
    const answer = rated(at(CORTINA, { 'IT-34': withoutToday('IT-34', recordedCaaml('venetoLatest')) }));
    expect(answer).toMatchObject({ allClear: 'rated', mayBeHigher: false, todayUnread: [{ service: { id: 'IT-34' }, reason: 'not available' }] });
    expect(answer).not.toHaveProperty('next');
    // Without a level for the region too, the ✅ goes.
    expect(at(TARVISIO, { 'IT-36': withoutToday('IT-36', friuli('next')) })).toMatchObject({ state: 'noLevel', allClear: 'unread', todayUnread: { length: 1 } });
  });

  describe('on an edge', () => {
    const place = avalanchePlaceAt(LECCO_VALTELLINA.latitude, LECCO_VALTELLINA.longitude, 'it')!;
    const lombardy = withNext('IT-25', recordedCaaml('lombardyDecember28'), recordedCaaml('lombardyLatest'));

    it('has the higher level of tomorrow from the region that did not win today, in both orders', () => {
      expect(place.regions.map(({ id }) => id)).toEqual(['IT-25-LC-01', 'IT-25-SO-04']);
      for (const regions of [place.regions, [...place.regions].reverse()]) {
        const answer = rated(regionalAnswer({ regions }, new Map([['IT-25', lombardy]]), ITALY_EVENING));
        expect(short(answer.bulletin.levels)).toEqual([[3, 'all_day', { from: 2200 }], [2, 'all_day', { to: 2200 }]]);
        expect(answer.next).toMatchObject({
          state: 'rated', region: { id: 'IT-25-SO-04' }, beside: [], bulletin: { levels: [{ level: 3, heights: { from: 2200 } }, { level: 1, heights: { to: 2200 } }] }
        });
      }
    });

    // Veneto and the two provinces, whose files run from 17:00 to 17:00.
    const corner = { latitude: 46.5088, longitude: 11.8281 };
    const rows = (service: 'IT-34-BL-01' | 'IT-32-TN-16' | 'IT-32-BZ-18-02', mainValue: string, validTime: object): CaamlBody =>
      ({ bulletins: [{ validTime, regions: [{ regionID: service }], ...level(mainValue) }] });
    const province = { startTime: '2026-12-28T16:00:00Z', endTime: '2026-12-29T16:00:00Z' };
    const three = (today: string, next: string, trentino: string | undefined) => at(corner, {
      'IT-34': withNext('IT-34', rows('IT-34-BL-01', today, ITALIAN_DAY.today), rows('IT-34-BL-01', next, ITALIAN_DAY.next)),
      'IT-32-BZ': readOf('IT-32-BZ', rows('IT-32-BZ-18-02', 'low', province)),
      ...(trentino && { 'IT-32-TN': readOf('IT-32-TN', rows('IT-32-TN-16', trentino, province)) })
    });

    it('names a region that has a higher level after midnight too', () => {
      expect(rated(three('considerable', 'low', 'moderate')).next).toMatchObject({
        state: 'rated', region: { id: 'IT-34-BL-01' }, mayBeHigher: false,
        beside: [{ region: { id: 'IT-32-TN-16' }, levels: [{ level: 2 }], endMs: Date.parse('2026-12-29T16:00:00Z'), isHigher: true }]
      });
      expect(rated(three('considerable', 'moderate', 'low')).next).toMatchObject({ beside: [] });
    });

    it('does not name the region that is shown for today', () => {
      const answer = rated(three('low', 'low', 'high'));
      expect(answer).toMatchObject({ region: { id: 'IT-32-TN-16' }, next: { region: { id: 'IT-34-BL-01' }, beside: [] } });
    });

    it('may be higher after midnight when another service was not read', () => {
      expect(rated(three('considerable', 'low', undefined))).toMatchObject({ mayBeHigher: true, next: { mayBeHigher: true } });
    });

    it("may be higher when today's file of another service was not read, and only then", () => {
      const answer = rated(at(corner, {
        'IT-34': withoutToday('IT-34', rows('IT-34-BL-01', 'low', ITALIAN_DAY.next)),
        'IT-32-BZ': readOf('IT-32-BZ', rows('IT-32-BZ-18-02', 'low', province)),
        'IT-32-TN': readOf('IT-32-TN', rows('IT-32-TN-16', 'moderate', province))
      }));
      expect(answer).toMatchObject({ region: { id: 'IT-32-TN-16' }, mayBeHigher: true, todayUnread: [{ service: { id: 'IT-34' } }] });
    });
  });

  it('is nothing outside all regions of Italy', () => {
    expect(at(ROME, {})).toEqual({ state: 'outside', inItaly: true, allClear: 'keep', credited: [], levelIds: [] });
  });
});

describe('an edge of two services', () => {
  const place = avalanchePlaceAt(SALZBURG_TYROL.latitude, SALZBURG_TYROL.longitude, 'at')!;
  const reversed = { regions: [...place.regions].reverse() };
  const body = (file: 'salzburg' | 'tyrol', region: string, mainValue: string) => changedCaaml({ dangerRatings: [{ mainValue }] }, region, file);
  const both = (salzburg: RegionalRead, tyrol: RegionalRead) =>
    [place, reversed].map(one => regionalAnswer(one, new Map([['AT-05', salzburg], ['AT-07', tyrol]]), DECEMBER));

  it.each([['moderate', 'considerable', 'AT-07'], ['considerable', 'moderate', 'AT-05']])('with %s and %s has the higher', (salzburg, tyrol, service) => {
    for (const answer of both(readOf('AT-05', body('salzburg', 'AT-05-21', salzburg)), readOf('AT-07', body('tyrol', 'AT-07-06', tyrol)))) {
      expect(rated(answer)).toMatchObject({ mayBeHigher: false, region: { service: { id: service } }, bulletin: { levels: [{ level: 3 }] } });
      expect(answer.credited.map(({ id }) => id).sort()).toEqual(['AT-05', 'AT-07']);
    }
  });

  describe('with the same highest level at other heights', () => {
    const level = (elevation?: object, validTimePeriod = 'all_day') => ({ mainValue: 'considerable', validTimePeriod, elevation });
    const of = (salzburg: object, tyrol: object, validTime?: object) => both(
      readOf('AT-05', changedCaaml({ dangerRatings: [salzburg], ...(validTime && { validTime }) }, 'AT-05-21', 'salzburg')),
      readOf('AT-07', changedCaaml({ dangerRatings: [tyrol, { mainValue: 'low' }] }, 'AT-07-06'))
    ).map(rated);

    it.each<[string, object | undefined, object | undefined, string]>([
      ['a lower limit from below', { lowerBound: '2300' }, { lowerBound: '2200' }, 'AT-07'],
      ['a lower limit from below, the other way', { lowerBound: '2200' }, { lowerBound: '2300' }, 'AT-05'],
      ['a limit from above', { upperBound: '1800' }, { upperBound: '2000' }, 'AT-07'],
      ['no limit', { lowerBound: '100' }, undefined, 'AT-07'],
      ['a height that cannot be read, which can be every height', { lowerBound: '100' }, { lowerBound: 'x' }, 'AT-07'],
      ['the tree line', { lowerBound: '2600' }, { lowerBound: 'treeline' }, 'AT-07']
    ])('has the larger range first: %s', (_, salzburg, tyrol, first) => {
      for (const answer of of(level(salzburg), level(tyrol))) {
        expect(answer).toMatchObject({ mayBeHigher: false, region: { service: { id: first } } });
        expect(answer.sameLevel).toMatchObject([{ region: { service: { id: first === 'AT-07' ? 'AT-05' : 'AT-07' } }, levels: [{ level: 3 }] }]);
      }
    });

    it('names the other one for another time of day too, and not for the same heights, a lower level or another clock', () => {
      const high = { lowerBound: '2200' };
      for (const { sameLevel } of of(level(high), level(high, 'later'))) expect(sameLevel).toHaveLength(1);
      for (const { sameLevel } of [
        ...of(level(high), level(high)), ...of({ mainValue: 'low' }, level(high)),
        ...of(level({ lowerBound: '100' }), level(high), { startTime: '2026-12-26T16:00:00Z', endTime: '2026-12-27T16:00:00Z' })
      ]) expect(sameLevel).toEqual([]);
    });
  });

  it('keeps the level when the other side failed, and may be higher', () => {
    const failed: RegionalRead = { ok: false, error: new Error('x') };
    for (const answer of [
      ...both(failed, readOf('AT-07', recordedCaaml())),
      ...both(readOf('AT-05', recordedCaaml('salzburg')), failed)
    ]) {
      expect(rated(answer)).toMatchObject({ mayBeHigher: true, credited: { length: 1 } });
    }
  });

  it('may be higher when a level of the lower side could not be read', () => {
    const salzburg = changedCaaml({ dangerRatings: [{ mainValue: 'low' }, { mainValue: '?' }] }, 'AT-05-21', 'salzburg');
    for (const answer of both(readOf('AT-05', salzburg), readOf('AT-07', recordedCaaml()))) {
      expect(rated(answer)).toMatchObject({ mayBeHigher: true, region: { id: 'AT-07-06' } });
    }
  });

  it('may be higher beside Vorarlberg', () => {
    expect(rated(answerAt(TYROL_VORARLBERG, { 'AT-07': recordedCaaml() }))).toMatchObject({ mayBeHigher: true, region: { id: 'AT-07-07' } });
  });

  it('without a level keeps the ✅ only when both sides do, in both orders', () => {
    const [old, recent] = ['2026-12-11T16:00:00Z', '2026-12-27T17:00:00Z'].map(endTime => ({ startTime: '2026-12-10T16:00:00Z', endTime }));
    const word = [{ mainValue: 'no_snow' }];
    const salzburg = (validTime: object) => readOf('AT-05', changedCaaml({ dangerRatings: word, validTime }, 'AT-05-21', 'salzburg'));
    const tyrol = (validTime?: object) => readOf('AT-07', changedCaaml({ dangerRatings: word, ...(validTime && { validTime }) }, 'AT-07-06'));
    const states = (...reads: [RegionalRead, RegionalRead]) => both(...reads).map(({ state, allClear }) => [state, allClear]);
    expect(states(salzburg(recent), tyrol())).toEqual([['wordOnly', 'unread'], ['wordOnly', 'unread']]);
    // The season of one side is over, and the bulletin of the other ended an hour ago.
    expect(states(salzburg(old), tyrol(recent))).toEqual([['wordOnly', 'unread'], ['wordOnly', 'unread']]);
    expect(states(salzburg(old), tyrol())).toEqual([['over', 'keep'], ['over', 'keep']]);
  });

  it('without a level is unread before any other state, in both orders', () => {
    const word = readOf('AT-07', body('tyrol', 'AT-07-06', 'no_snow'));
    const failed: RegionalRead = { ok: false, error: new Error('x') };
    expect(both(failed, word).map(({ state }) => state)).toEqual(['unread', 'unread']);
    const old = readOf('AT-05', changedCaaml({ validTime: { startTime: '2026-12-20T16:00:00Z', endTime: '2026-12-21T16:00:00Z' } }, 'AT-05-21', 'salzburg'));
    expect(both(old, word).map(({ state, allClear }) => [state, allClear])).toEqual([['over', 'unread'], ['over', 'unread']]);
  });
});

describe('on an edge, a level in force and a higher one that is over or has not begun', () => {
  const AT_EDGE = avalanchePlaceAt(SALZBURG_TYROL.latitude, SALZBURG_TYROL.longitude, 'at')!;
  const HOURS = (from: number, to: number) => ({ startTime: new Date(from).toISOString(), endTime: new Date(to).toISOString() });
  const NOW_IN = HOURS(DECEMBER - 2 * HOUR, DECEMBER + 22 * HOUR);
  const OVER = HOURS(DECEMBER - 25 * HOUR, DECEMBER - HOUR);
  const LATER = HOURS(DECEMBER + 2 * HOUR, DECEMBER + 26 * HOUR);
  const row = (regionID: string, mainValue: string, validTime: object): CaamlRow =>
    ({ validTime, regions: [{ regionID }], dangerRatings: [{ mainValue, validTimePeriod: 'all_day' }] });
  const only = (...bulletins: CaamlRow[]): CaamlBody => ({ bulletins });
  type Bodies = Partial<Record<'AT-05' | 'AT-07' | 'IT-32-BZ' | 'IT-32-TN' | 'IT-34', CaamlBody>>;
  /** The answer for every order of the regions. */
  const inAllOrders = (regions: typeof AT_EDGE.regions, bodies: Bodies, nowMs = DECEMBER): Rated[] => {
    const reads = new Map((Object.keys(bodies) as Array<keyof Bodies>).map(id => [id, readOf(id, bodies[id])]));
    const orders = (all: typeof regions): Array<typeof regions> =>
      all.length < 2 ? [all] : all.flatMap((one, i) => orders([...all.slice(0, i), ...all.slice(i + 1)]).map(rest => [one, ...rest]));
    return orders(regions).map(order => rated(regionalAnswer({ regions: order }, reads, nowMs)));
  };
  const edge = (salzburg: [string, object], tyrol: [string, object], nowMs = DECEMBER): Rated[] =>
    inAllOrders(AT_EDGE.regions, { 'AT-05': only(row('AT-05-21', ...salzburg)), 'AT-07': only(row('AT-07-06', ...tyrol)) }, nowMs);
  const named = ({ higherNotInForce }: Rated) => higherNotInForce.map(({ region, bulletin }) => [region.id, bulletin.levels[0].level]);

  it.each([['ended an hour ago', OVER], ['begins in two hours', LATER]])('the higher one %s: the level in force, and the other named', (_, validTime) => {
    for (const answer of edge(['high', validTime], ['moderate', NOW_IN])) {
      expect(answer).toMatchObject({ region: { id: 'AT-07-06' }, bulletin: { levels: [{ level: 2 }] }, mayBeHigher: false, sameLevel: [], allClear: 'rated' });
      expect(named(answer)).toEqual([['AT-05-21', 4]]);
      expect([...answer.levelIds].sort()).toEqual([
        `AT-05 ${Date.parse(validTime.startTime)} 4 none all_day`, `AT-07 ${Date.parse(NOW_IN.startTime)} 2 none all_day`
      ]);
      expect(answer.credited.map(({ id }) => id).sort()).toEqual(['AT-05', 'AT-07']);
    }
  });

  it.each<[string, [string, object], [string, object], string]>([
    ['the lower one is over', ['moderate', OVER], ['high', NOW_IN], 'AT-07-06'],
    ['the higher one of two in force', ['moderate', NOW_IN], ['high', NOW_IN], 'AT-07-06'],
    ['both are over: the higher one', ['high', OVER], ['moderate', OVER], 'AT-05-21'],
    ['none has begun: the higher one', ['high', LATER], ['moderate', LATER], 'AT-05-21'],
    ['one is over and one has not begun: the higher one', ['high', LATER], ['moderate', OVER], 'AT-05-21'],
    ['the same level, over: the one in force', ['moderate', OVER], ['moderate', NOW_IN], 'AT-07-06']
  ])('names nothing when %s, and keeps the hidden level in `levelIds`', (_, salzburg, tyrol, region) => {
    for (const answer of edge(salzburg, tyrol)) {
      expect(answer).toMatchObject({ region: { id: region }, sameLevel: [], higherNotInForce: [], levelIds: { length: 2 } });
    }
  });

  it('names one that is over for exactly 48 hours, and not for a millisecond more', () => {
    const end = Date.parse(OVER.endTime);
    const inForceThen = HOURS(end, end + 100 * HOUR);
    expect(edge(['high', OVER], ['moderate', inForceThen], end + 172_800_000).map(named)).toEqual([[['AT-05-21', 4]], [['AT-05-21', 4]]]);
    expect(edge(['high', OVER], ['moderate', inForceThen], end + 172_800_001).map(named)).toEqual([[], []]);
  });

  it('is over at the very millisecond of its end, and in force at that of its start', () => {
    const at = Date.parse(OVER.endTime);
    const high = (answers: Rated[]) => answers.map(answer => [answer.region.id, named(answer).length]);
    expect(high(edge(['high', OVER], ['moderate', NOW_IN], Date.parse(NOW_IN.startTime)))).toEqual([['AT-05-21', 0], ['AT-05-21', 0]]);
    expect(high(edge(['high', OVER], ['moderate', NOW_IN], at - 1))).toEqual([['AT-05-21', 0], ['AT-05-21', 0]]);
    expect(high(edge(['high', OVER], ['moderate', NOW_IN], at))).toEqual([['AT-07-06', 1], ['AT-07-06', 1]]);
    const begin = Date.parse(LATER.startTime);
    expect(high(edge(['high', LATER], ['moderate', NOW_IN], begin - 1))).toEqual([['AT-07-06', 1], ['AT-07-06', 1]]);
    expect(high(edge(['high', LATER], ['moderate', NOW_IN], begin))).toEqual([['AT-05-21', 0], ['AT-05-21', 0]]);
  });

  describe('of three regions', () => {
    const three = avalanchePlaceAt(46.5088, 11.8281, 'it')!;
    const bodies = (southTyrol: [string, object], trentino: [string, object], veneto: [string, object]): Bodies => ({
      'IT-32-BZ': only(row('IT-32-BZ-18-02', ...southTyrol)), 'IT-32-TN': only(row('IT-32-TN-16', ...trentino)), 'IT-34': only(row('IT-34-BL-01', ...veneto))
    });

    it('names both that are higher, the higher first, then by number, in every order of the regions', () => {
      expect(three.regions).toHaveLength(3);
      for (const [trentino, expected] of [
        ['very_high', [['IT-32-TN-16', 5], ['IT-32-BZ-18-02', 4]]],
        ['high', [['IT-32-BZ-18-02', 4], ['IT-32-TN-16', 4]]]
      ] as const) {
        const answers = inAllOrders(three.regions, bodies(['high', OVER], [trentino, LATER], ['low', NOW_IN]));
        expect(answers).toHaveLength(6);
        for (const answer of answers) {
          expect(answer.region.id).toBe('IT-34-BL-01');
          expect(named(answer)).toEqual(expected);
          expect(answer.levelIds).toHaveLength(3);
        }
      }
    });

    it('names one against the higher of two in force', () => {
      for (const answer of inAllOrders(three.regions, bodies(['considerable', OVER], ['considerable', NOW_IN], ['low', NOW_IN]))) {
        expect(answer).toMatchObject({ region: { id: 'IT-32-TN-16' }, higherNotInForce: [] });
      }
    });
  });

  it('keeps the levels of a second bulletin for the region that is named', () => {
    const second = { ...row('AT-05-21', 'high', OVER), dangerRatings: [{ mainValue: 'high', validTimePeriod: 'all_day' }, { mainValue: 'low', validTimePeriod: 'all_day' }] };
    for (const answer of inAllOrders(AT_EDGE.regions, { 'AT-05': only(row('AT-05-21', 'high', OVER), second), 'AT-07': only(row('AT-07-06', 'low', NOW_IN)) })) {
      expect(answer.higherNotInForce).toMatchObject([{ others: { length: 1 } }]);
      expect(answer.higherNotInForce[0].bulletin.levels.length + answer.higherNotInForce[0].others[0].length).toBe(3);
    }
  });

  it('may be higher when another level of the named region could not be read', () => {
    const salzburg = { ...row('AT-05-21', 'high', OVER), dangerRatings: [{ mainValue: 'high' }, { mainValue: '?' }] };
    for (const answer of inAllOrders(AT_EDGE.regions, { 'AT-05': only(salzburg), 'AT-07': only(row('AT-07-06', 'low', NOW_IN)) })) {
      expect(answer).toMatchObject({ mayBeHigher: true, region: { id: 'AT-07-06' }, higherNotInForce: { length: 1 } });
    }
  });

  it('puts the higher level first in the next bulletin, whatever the clock says', () => {
    // Two regions of Veneto and Trentino whose next files differ: one of them is in force already.
    const veneto = withNext('IT-34', only(row('IT-34-BL-01', 'low', NOW_IN)), only(row('IT-34-BL-01', 'moderate', NOW_IN)));
    const trentino = withNext('IT-32-TN', only(row('IT-32-TN-16', 'low', NOW_IN)), only(row('IT-32-TN-16', 'high', LATER)));
    const { regions } = avalanchePlaceAt(46.5088, 11.8281, 'it')!;
    for (const order of [regions, [...regions].reverse()]) {
      const reads = new Map([['IT-34', veneto], ['IT-32-TN', trentino], ['IT-32-BZ', readOf('IT-32-BZ', only(row('IT-32-BZ-18-02', 'low', NOW_IN)))]] as const);
      const { next } = regionalAnswer({ regions: order }, reads, DECEMBER);
      expect(next).toMatchObject({ region: { id: 'IT-32-TN-16' }, bulletin: { levels: [{ level: 4 }] } });
      expect(next).not.toHaveProperty('higherNotInForce');
    }
  });
});

it('may be held until the first end of validity after the start', () => {
  const list = readRegionalBulletin(recordedCaaml(), 'AT-07')!;
  expect(freshUntil(list, DECEMBER, 5 * 60_000)).toBe(DECEMBER + 5 * 60_000);
  expect(freshUntil(list, DECEMBER_END - 60_000, 5 * 60_000)).toBe(DECEMBER_END);
  expect(freshUntil(list, DECEMBER_END, 5 * 60_000)).toBe(DECEMBER_END + 5 * 60_000);
});
