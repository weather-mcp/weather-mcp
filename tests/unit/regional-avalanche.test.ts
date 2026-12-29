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
  APRIL, DECEMBER, DECEMBER_END, DECEMBER_START, GRAZ_HIGHLANDS, HOUR, ITALY_EVENING, LECCO, LECH, LIVIGNO,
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
    // A listed region has its level, and the file says the same each time, so it is whole.
    expect(rated(answerAt(ST_ANTON, { 'AT-07': unknown })).mayBeHigher).toBe(false);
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
    // The other regions of the same bulletin keep their level, and nothing says that it may be higher.
    const sibling = body.bulletins.find(({ regions }) => (regions as unknown[]).some(one => (one as { regionID: string }).regionID === regionID))!;
    const siblings = readRegionalBulletin({ bulletins: [sibling] }, 'AT-07')!.bulletins[0];
    expect(siblings).toMatchObject({ state: 'rated', levels: [{ level: 3 }, { level: 2 }] });
    expect(siblings.regionIds.length).toBeGreaterThan(0);
    expect(rated(answerAt(ST_ANTON, { 'AT-07': body }))).toMatchObject({ mayBeHigher: false, bulletin: { levels: [{ level: 2 }] } });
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

it('may be held until the first end of validity after the start', () => {
  const list = readRegionalBulletin(recordedCaaml(), 'AT-07')!;
  expect(freshUntil(list, DECEMBER, 5 * 60_000)).toBe(DECEMBER + 5 * 60_000);
  expect(freshUntil(list, DECEMBER_END - 60_000, 5 * 60_000)).toBe(DECEMBER_END);
  expect(freshUntil(list, DECEMBER_END, 5 * 60_000)).toBe(DECEMBER_END + 5 * 60_000);
});
