/**
 * SLF's bulletin (src/utils/slfBulletin.ts), pure: which entry holds a point, and what an entry says. The bodies are
 * recorded (tests/fixtures/slf-bulletin.json) and damaged here one part at a time. Limits stand as numbers (G160).
 */

import { describe, it, expect } from 'vitest';
import { bulletinAt, freshUntil, readBulletin, type SlfAnswer, type SlfRated } from '../../src/utils/slfBulletin.js';
import {
  BASEL, CHAMONIX, DAVOS, DAVOS_ID, MOMENTS, PLATEAU_ID, SHARED_EDGE, TOGGENBURG_ID, VADUZ, ZERMATT, ZERMATT_ID, ZURICH,
  recordedSlf, rowOf, type SlfBody, type SlfRow
} from '../helpers/slfFixture.js';

type Point = { latitude: number; longitude: number };
type Position = [number, number];

const list = (body: unknown) => {
  const read = readBulletin(body);
  if (!read) throw new Error('no list');
  return read;
};
const at = (body: unknown, { latitude, longitude }: Point): SlfAnswer | undefined => bulletinAt(list(body), latitude, longitude);
const rated = (body: unknown, point: Point = DAVOS): SlfRated => {
  const answer = at(body, point);
  if (answer?.state !== 'rated') throw new Error(`state ${answer?.state}`);
  return answer;
};
/** The December body with one region changed. */
const changed = (id: string, change: (row: SlfRow) => void, body: SlfBody = recordedSlf()): SlfBody => {
  change(rowOf(body, id));
  return body;
};
const davos = (properties: Record<string, unknown>): SlfBody =>
  changed(DAVOS_ID, row => Object.assign(row.properties, properties));
const ring = (row: SlfRow): Position[] => (row.geometry.coordinates as Position[][])[0];

describe('the region of a point', () => {
  it.each([
    ['Davos', DAVOS, 'rated', 'Davos'],
    ['Zermatt', ZERMATT, 'rated', 'Zermatt'],
    ['Vaduz', VADUZ, 'rated', 'Liechtenstein'],
    ['Zurich', ZURICH, 'unrated', 'Eastern Swiss plateau'],
    ['Basel', BASEL, 'unrated', 'Basel']
  ])('%s', (_name, point, state, region) => {
    expect(at(recordedSlf(), point)).toMatchObject({ state, region });
  });

  it('is none for Chamonix, and with latitude and longitude swapped', () => {
    expect(at(recordedSlf(), CHAMONIX)).toEqual({ state: 'outside' });
    expect(at(recordedSlf(), { latitude: DAVOS.longitude, longitude: DAVOS.latitude })).toEqual({ state: 'outside' });
    // The latitude of Davos, 2 degrees to the west: no recorded region.
    expect(at(recordedSlf(), { latitude: DAVOS.latitude, longitude: 7.84 })).toEqual({ state: 'outside' });
  });

  it('on a shared edge is the one with a level, in both orders of the list', () => {
    const body = recordedSlf();
    expect(at(body, SHARED_EDGE)).toMatchObject({ state: 'rated', region: 'Toggenburg' });
    body.features.reverse();
    expect(at(body, SHARED_EDGE)).toMatchObject({ state: 'rated', region: 'Toggenburg' });
  });

  it('on a shared edge with only one side in the list is that side', () => {
    const body = recordedSlf();
    body.features = body.features.filter(({ id }) => id !== TOGGENBURG_ID);
    expect(at(body, SHARED_EDGE)).toMatchObject({ state: 'unrated', region: 'Eastern Swiss plateau' });
  });

  it.each([false, true])('on a shared edge is not known when the side with a level cannot be read (reversed: %s)', reversed => {
    const body = changed(TOGGENBURG_ID, row => { delete row.properties.dangerRatings; });
    if (reversed) body.features.reverse();
    expect(at(body, SHARED_EDGE)).toBeUndefined();
  });

  it.each([false, true])('on a shared edge is not known when the outline of the side with a level is broken (reversed: %s)', reversed => {
    const body = changed(TOGGENBURG_ID, row => { ring(row).pop(); });
    if (reversed) body.features.reverse();
    expect(at(body, SHARED_EDGE)).toBeUndefined();
    // Any other place without a level too: the broken outline could be on its edge.
    expect(at(body, ZURICH)).toBeUndefined();
    expect(at(body, DAVOS)).toMatchObject({ state: 'rated', region: 'Davos' });
  });

  it.each<[string, string, string]>([
    ['high', 'very_high', 'Eastern Swiss plateau'],
    ['very_high', 'high', 'Toggenburg'],
    ['high', 'high', 'the first in the list']
  ])('on a shared edge of two with a level (%s and %s) is %s, in both orders of the list', (toggenburg, plateau, winner) => {
    const body = recordedSlf();
    const { properties } = rowOf(body, TOGGENBURG_ID);
    Object.assign(rowOf(body, PLATEAU_ID).properties, { validTime: properties.validTime, dangerRatings: [{ mainValue: plateau }] });
    properties.dangerRatings = [{ mainValue: toggenburg }];
    for (let turn = 0; turn < 2; turn++) {
      const first = body.features.find(({ id }) => id === TOGGENBURG_ID || id === PLATEAU_ID)?.id === PLATEAU_ID ? 'Eastern Swiss plateau' : 'Toggenburg';
      expect(at(body, SHARED_EDGE)).toMatchObject({ state: 'rated', region: toggenburg === plateau ? first : winner });
      body.features.reverse();
    }
  });

  it.each<[string, (row: SlfRow) => void, boolean]>([
    ['cannot be read', row => { delete row.properties.dangerRatings; }, true],
    ['has a level word that is not known', row => { row.properties.dangerRatings = [{ mainValue: 'extreme' }]; }, true],
    ['has a lower level and one that is not known', row => { row.properties.dangerRatings = [{ mainValue: 'low' }, { mainValue: 'extreme' }]; }, true],
    ['has a lower level alone', row => { row.properties.dangerRatings = [{ mainValue: 'low' }]; }, false],
    ['has neither a level nor a validity', row => { delete row.properties.validTime; }, false]
  ])('on a shared edge, when the neighbour %s, says whether the danger may be higher', (_name, change, isDoubtful) => {
    const body = recordedSlf();
    const { properties } = rowOf(body, TOGGENBURG_ID);
    const plateau = rowOf(body, PLATEAU_ID);
    plateau.properties.validTime = properties.validTime;
    properties.dangerRatings = [{ mainValue: 'moderate' }];
    change(plateau);
    for (let turn = 0; turn < 2; turn++) {
      expect(at(body, SHARED_EDGE)).toMatchObject({ state: 'rated', region: 'Toggenburg', levels: [{ level: 2 }], mayBeHigher: false });
      expect((at(body, SHARED_EDGE) as SlfRated).isBesideDoubt).toBe(isDoubtful ? true : undefined);
      // A place inside the region has no neighbour
      expect(rated(body).isBesideDoubt).toBeUndefined();
      body.features.reverse();
    }
  });

  it('takes a MultiPolygon, any part of it', () => {
    const body = changed(DAVOS_ID, row => {
      row.geometry = { type: 'MultiPolygon', coordinates: [[[[1, 1], [1, 2], [2, 2], [1, 1]]], row.geometry.coordinates] };
    });
    expect(at(body, DAVOS)).toMatchObject({ state: 'rated', region: 'Davos' });
  });
});

describe('a region without a level', () => {
  it('is one thing in winter and another when no region has a level', () => {
    expect(at(recordedSlf(), ZURICH)).toEqual({
      state: 'unrated',
      region: 'Eastern Swiss plateau',
      validities: [{ startMs: Date.parse('2026-12-27T16:00:00Z'), endMs: Date.parse('2026-12-28T16:00:00Z') }]
    });
    expect(at(recordedSlf('august'), DAVOS)).toEqual({ state: 'noBulletin' });
    expect(at(recordedSlf('august'), CHAMONIX)).toEqual({ state: 'outside' });
  });

  it('is not known when no region has a level and one could not be read', () => {
    const body = changed(PLATEAU_ID, row => { row.properties.bulletinID = 'x'; }, recordedSlf('august'));
    expect(at(body, DAVOS)).toBeUndefined();
  });

  it('still counts when others have a level and one could not be read', () => {
    const body = changed(ZERMATT_ID, row => { delete row.properties.validTime; });
    expect(at(body, ZURICH)).toMatchObject({ state: 'unrated' });
    expect(list(body).whole).toBe(false);
  });

  it.each<[string, (properties: Record<string, unknown>) => void]>([
    ['its problems and its times', () => undefined],
    ['its problems', properties => { delete properties.publicationTime; delete properties.nextUpdate; }],
    ['its time of publishing', properties => { delete properties.avalancheProblems; delete properties.nextUpdate; }],
    ['the time of the next update', properties => { delete properties.avalancheProblems; delete properties.publicationTime; }]
  ])('is not what an entry is that lost its level and validity and kept %s', (_name, change) => {
    const body = changed(DAVOS_ID, ({ properties }) => {
      delete properties.validTime;
      delete properties.dangerRatings;
      delete properties.bulletinID;
      change(properties);
    });
    expect(at(body, DAVOS)).toBeUndefined();
    expect(list(body).whole).toBe(false);
  });

  it.each([[{ junk: 1 }], [{ name: 5, regionID: null }], [{ name: ' ', regionID: '' }]])('is not known when its region is only %j', region => {
    const body = changed(DAVOS_ID, row => { row.properties.regions = [region]; }, recordedSlf('august'));
    expect(at(body, DAVOS)).toBeUndefined();
    expect(list(body).whole).toBe(false);
  });

  it.each([[{ name: 'Davos' }], [{ regionID: 'CH-5123' }]])('needs no more of its region than %j, and may have a new field', region => {
    const body = changed(DAVOS_ID, row => { Object.assign(row.properties, { regions: [region], stroke: '#000' }); }, recordedSlf('august'));
    expect(at(body, DAVOS)).toEqual({ state: 'noBulletin' });
  });

  it.each([['missing', undefined], ['null', null], ['a list', []], ['empty', {}], ['with an empty region list', { fill: null, regions: [] }], ['with a null region', { fill: null, regions: [null] }]])(
    'is not known with properties %s',
    (_name, properties) => {
      const body = recordedSlf('august');
      expect(at(body, DAVOS)).toEqual({ state: 'noBulletin' });
      const row = rowOf(body, DAVOS_ID) as unknown as Record<string, unknown>;
      if (properties === undefined) delete row.properties;
      else row.properties = properties;
      expect(at(body, DAVOS)).toBeUndefined();
      expect(list(body).whole).toBe(false);
    }
  );
});

describe('what cannot be read', () => {
  it.each([[undefined], [null], [''], ['text'], [[]], [{}], [{ type: 'FeatureCollection' }], [{ type: 'FeatureCollection', features: [] }], [{ type: 'FeatureCollection', features: {} }], [{ ...recordedSlf(), type: 'Feature' }]])(
    'is a body like %j',
    body => expect(readBulletin(body)).toBeUndefined()
  );

  it.each<[string, Record<string, unknown>]>([
    ['an unknown level', { dangerRatings: [{ mainValue: 'extreme', validTimePeriod: 'all_day' }] }],
    ['a name of Object.prototype', { dangerRatings: [{ mainValue: 'constructor' }] }],
    ['no levels in the list', { dangerRatings: [] }],
    ['no list of levels', { dangerRatings: undefined }],
    ['a null list of levels', { dangerRatings: null }],
    ['a null level', { dangerRatings: [null] }],
    ['a word beside an unknown level', { dangerRatings: [{ mainValue: 'no_rating' }, { mainValue: 'extreme' }] }],
    ['no validity', { validTime: undefined }],
    ['a null validity', { validTime: null }],
    ['a validity with no zone', { validTime: { startTime: '2026-12-27T16:00:00', endTime: '2026-12-28T16:00:00' } }],
    ['30 February', { validTime: { startTime: '2026-02-28T16:00:00Z', endTime: '2026-02-30T16:00:00Z' } }],
    ['a validity that ends as it starts', { validTime: { startTime: '2026-12-27T16:00:00Z', endTime: '2026-12-27T16:00:00Z' } }],
    ['only the number of the bulletin', { validTime: undefined, dangerRatings: undefined }],
    ['three nulls', { validTime: null, dangerRatings: null, bulletinID: null }]
  ])('is an entry with %s', (_name, properties) => {
    const body = davos(properties);
    expect(at(body, DAVOS)).toBeUndefined();
    expect(list(body).whole).toBe(false);
    expect(at(body, ZERMATT)).toMatchObject({ state: 'rated' });
  });

  it.each<[string, (row: SlfRow) => void]>([
    ['is not closed', row => { ring(row).pop(); }],
    ['has no area', row => { row.geometry.coordinates = [[[9, 46], [10, 47], [9, 46]]]; }],
    ['has a text in it', row => { (ring(row) as unknown[])[3] = ['9.8', 46.8]; }],
    ['has a null in it', row => { (ring(row) as unknown[])[3] = null; }],
    ['is out of range', row => { ring(row)[3] = [9.8, 146.8]; }],
    ['has a hole', row => { (row.geometry.coordinates as unknown[]).push([[9, 46], [10, 46], [10, 47], [9, 46]]); }],
    ['is empty', row => { row.geometry.coordinates = []; }],
    ['is of another kind', row => { row.geometry.type = 'Point'; }],
    ['is missing', row => { delete (row as unknown as Record<string, unknown>).geometry; }]
  ])('is an outline that %s: then "outside" is not known, and a match elsewhere is', (_name, damage) => {
    const body = changed(DAVOS_ID, damage);
    expect(list(body).whole).toBe(false);
    expect(at(body, DAVOS)).toBeUndefined();
    expect(at(body, CHAMONIX)).toBeUndefined();
    expect(at(body, ZERMATT)).toMatchObject({ state: 'rated', region: 'Zermatt' });
  });

  it('is an outline with over 10,000 positions', () => {
    const long = (count: number): SlfBody => changed(DAVOS_ID, row => {
      const positions = ring(row);
      while (positions.length < count) positions.splice(1, 0, [...positions[0]]);
    });
    expect(at(long(10_000), DAVOS)).toMatchObject({ state: 'rated' });
    expect(at(long(10_001), DAVOS)).toBeUndefined();
  });

  it('is an outline with over 10,000 positions in all its parts', () => {
    const small: Position[] = [[1, 1], [1, 2], [2, 2], [1, 1]];
    const parts = (count: number): SlfBody => changed(DAVOS_ID, row => {
      const padded = [...small];
      while (padded.length + ring(row).length < count) padded.splice(1, 0, [1, 1]);
      row.geometry = { type: 'MultiPolygon', coordinates: [[padded], row.geometry.coordinates] };
    });
    expect(at(parts(10_000), DAVOS)).toMatchObject({ state: 'rated' });
    expect(at(parts(10_001), DAVOS)).toBeUndefined();
  });

  it('is what lies beyond 400 regions, for anything but a level', () => {
    const filled = (place: number): SlfBody => {
      const body = recordedSlf();
      const rowToggenburg = rowOf(body, TOGGENBURG_ID);
      const filler = rowOf(body, '8226');
      const others = body.features.filter(row => row !== rowToggenburg);
      while (others.length < 400) others.push(filler);
      others.splice(place - 1, 0, rowToggenburg);
      return { ...body, features: others };
    };
    expect(list(filled(400))).toMatchObject({ trimmed: true, whole: false });
    expect(at(filled(400), SHARED_EDGE)).toMatchObject({ state: 'rated', region: 'Toggenburg' });
    expect(at(filled(401), SHARED_EDGE)).toBeUndefined();
    expect(at(filled(401), ZURICH)).toBeUndefined();
    expect(at(filled(401), DAVOS)).toMatchObject({ state: 'rated' });
    const exact = filled(400);
    exact.features.length = 400;
    expect(list(exact)).toMatchObject({ trimmed: false, whole: true });
  });
});

describe('the levels', () => {
  it('of 12 April are two, the higher first', () => {
    const { levels, mayBeHigher, startMs, endMs, publishedMs } = rated(recordedSlf('april12'));
    expect(levels).toEqual([
      { level: 3, name: 'Considerable', period: 'later' },
      { level: 2, name: 'Moderate', subLevel: '2=', period: 'all_day' }
    ]);
    expect(mayBeHigher).toBe(false);
    expect([startMs, endMs, publishedMs]).toEqual(['2026-04-12T06:00:00Z', '2026-04-12T15:00:00Z', '2026-04-12T06:00:00Z'].map(Date.parse));
  });

  it.each([['low', 1, 'Low'], ['moderate', 2, 'Moderate'], ['considerable', 3, 'Considerable'], ['high', 4, 'High'], ['very_high', 5, 'Very high']])(
    '%s is %d %s',
    (mainValue, level, name) => {
      expect(rated(davos({ dangerRatings: [{ mainValue, validTimePeriod: 'all_day' }] })).levels).toEqual([{ level, name, period: 'all_day' }]);
    }
  );

  it.each([['minus', '3-'], ['neutral', '3='], ['plus', '3+'], ['toString', undefined], [undefined, undefined]])('subdivision %s is %s', (subdivision, subLevel) => {
    const [level] = rated(davos({ dangerRatings: [{ mainValue: 'considerable', customData: { CH: { subdivision } } }] })).levels;
    expect(level.subLevel).toBe(subLevel);
    expect(level.period).toBe('unknown');
  });

  it('that are equal go all day, earlier, later', () => {
    const dangerRatings = ['later', 'earlier', 'all_day'].map(validTimePeriod => ({ mainValue: 'high', validTimePeriod }));
    expect(rated(davos({ dangerRatings })).levels.map(({ period }) => period)).toEqual(['all_day', 'earlier', 'later']);
  });

  it('beside one that cannot be read stand, and may be higher', () => {
    expect(rated(davos({ dangerRatings: [{ mainValue: 'extreme' }, { mainValue: 'moderate' }] }))).toMatchObject({ levels: [{ level: 2 }], mayBeHigher: true });
  });

  it('are four at most, the highest of all that came', () => {
    const of = (...words: string[]) => rated(davos({ dangerRatings: words.map(mainValue => ({ mainValue })) }));
    expect(of('low', 'low', 'low', 'high')).toMatchObject({ mayBeHigher: false });
    const five = of('low', 'low', 'low', 'low', 'high');
    expect(five.levels.map(({ level }) => level)).toEqual([4, 1, 1, 1]);
    expect(five.mayBeHigher).toBe(true);
  });

  it.each([50, 51, 300])('show the highest when it is number %d of the list', place => {
    const dangerRatings = Array.from({ length: place }, (_, index) => ({ mainValue: index === place - 1 ? 'very_high' : 'low' }));
    expect(rated(davos({ dangerRatings }))).toMatchObject({ levels: [{ level: 5 }, { level: 1 }, { level: 1 }, { level: 1 }], mayBeHigher: true });
  });

  it('keep "no rating" beside them, and without one it is the whole answer', () => {
    const word = { mainValue: 'no_rating', validTimePeriod: 'earlier' };
    expect(rated(davos({ dangerRatings: [word, { mainValue: 'low' }] }))).toMatchObject({ levels: [{ level: 1 }], words: [{ word: 'no rating', period: 'earlier' }], mayBeHigher: false });
    const only = davos({ dangerRatings: [word, { mainValue: 'no_snow' }] });
    expect(at(only, DAVOS)).toMatchObject({ state: 'wordOnly', region: 'Davos', words: [{ word: 'no rating' }, { word: 'no snow', period: 'unknown' }] });
    expect(list(only).whole).toBe(true);
  });
});

describe('the texts', () => {
  it('are SLF\'s, with the marks taken out', () => {
    const { items, leftOut } = rated(recordedSlf(), { latitude: 46.582, longitude: 8.6226 }).problems;
    expect(leftOut).toBe(0);
    expect(items.map(({ name, coreZone, levelWord, period }) => ({ name, coreZone, levelWord, period }))).toEqual(
      ['Wind slab', 'Persistent weak layers'].map(name => ({
        name,
        coreZone: 'Danger level "considerable" (3-) in southwest to north to southeast facing aspects above 2400m.',
        levelWord: 'considerable',
        period: 'all_day'
      }))
    );
    expect(items.map(({ comment }) => comment).join()).not.toMatch(/[<>]/);
  });

  it('of wet snow have no slopes and heights', () => {
    const [wet] = rated(recordedSlf('april13')).problems.items;
    expect(wet).toMatchObject({ name: 'Wet snow', levelWord: 'considerable' });
    expect(wet).not.toHaveProperty('coreZone');
  });

  it('are bounded: ten problems, 2,000 characters, 80 for a name', () => {
    const problem = (comment: string) => ({ problemType: 'wind_slab', comment });
    const many = rated(davos({ avalancheProblems: Array.from({ length: 12 }, (_, i) => (i === 3 ? {} : problem(`${i}`))) })).problems;
    expect([many.items.length, many.leftOut]).toEqual([9, 3]);
    const [exact, over] = rated(davos({ avalancheProblems: [problem('x'.repeat(2000)), problem('x'.repeat(2001))] })).problems.items;
    expect(exact.comment).toBe('x'.repeat(2000));
    expect(over.comment).toBe(`${'x'.repeat(2000)} …`);
    expect(rated(davos({ regions: [{ name: 'y'.repeat(90) }] })).region).toBe('y'.repeat(80));
    expect(rated(davos({ avalancheProblems: 'x' })).problems).toEqual({ items: [], leftOut: 1 });
  });

  it('keep a "<" that is no mark', () => {
    const [{ comment }] = rated(davos({ avalancheProblems: [{ comment: 'below <2000 m<br/>and > 5<b>0</b>' }] })).problems.items;
    expect(comment).toBe('below <2000 m and > 5 0');
  });

  it('name the region by its number, or not at all', () => {
    expect(rated(davos({ regions: [{ name: ' **# x**\n_y_ `z`' }] })).region).toBe('# x y z');
    expect(rated(davos({ regions: null })).region).toBe('SLF region 5123');
    const body = davos({ regions: [{ name: 5 }] });
    rowOf(body, DAVOS_ID).id = '# 1';
    expect(rated(body).region).toBe('this region');
  });
});

describe('how long the list is fresh', () => {
  const QUARTER = 15 * 60_000;
  const until = (started: string, body: unknown = recordedSlf()): string =>
    new Date(freshUntil(list(body), Date.parse(started), QUARTER)).toISOString().slice(0, 19);

  it('is 15 minutes, and never past the next update or the end', () => {
    expect(until('2026-12-27T17:44:00Z')).toBe('2026-12-27T17:59:00');
    expect(until('2026-12-28T06:50:00Z')).toBe('2026-12-28T07:00:00');
    expect(until('2026-12-28T07:00:00Z')).toBe('2026-12-28T07:15:00');
    expect(until('2026-12-28T15:59:59Z')).toBe('2026-12-28T16:00:00');
    expect(until('2026-12-28T16:00:01Z')).toBe('2026-12-28T16:15:01');
    expect(until('2026-08-05T12:00:00Z', recordedSlf('august'))).toBe('2026-08-05T12:15:00');
  });

  it('does not depend on a time of the next update that cannot be read', () => {
    const body = recordedSlf();
    body.features.forEach(row => { if ('nextUpdate' in row.properties) row.properties.nextUpdate = 'soon'; });
    expect(until('2026-12-28T06:50:00Z', body)).toBe('2026-12-28T07:05:00');
    expect(list(body).whole).toBe(true);
  });

  it('has the four recorded moments inside their validity', () => {
    for (const moment of ['december', 'april12', 'april13'] as const) {
      const { startMs, endMs } = rated(recordedSlf(moment));
      expect(startMs).toBeLessThan(MOMENTS[moment]);
      expect(endMs).toBeGreaterThan(MOMENTS[moment]);
    }
  });
});
