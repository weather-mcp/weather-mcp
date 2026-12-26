/**
 * NVE's regions and daily ratings (src/utils/avalancheForecast.ts), with the answers recorded on 2026-12-26.
 * A missing, damaged or foreign row must never read as "no rating", and "no rating" never as a level.
 */

import { describe, it, expect } from 'vitest';
import {
  osloDates, readDays, readRegions, regionAt,
  type AvalancheDay, type AvalancheProblem, type AvalancheRegionList, type RatedDay
} from '../../src/utils/avalancheForecast.js';
import {
  APRIL, DECEMBER, LONGYEARBYEN, NY_ALESUND, OSLO, TROMSO, nveRegion, recordedNve, type NveRow
} from '../helpers/avalancheFixture.js';

const NORDENSKIOLD = 3003;
const list = (body: unknown): AvalancheRegionList => {
  const read = readRegions(body);
  if (!read) throw new Error('not a list');
  return read;
};
const days = (rows: unknown, id = NORDENSKIOLD, dates: readonly string[] = DECEMBER): readonly AvalancheDay[] | undefined =>
  readDays(rows, id, dates);
const states = (rows: unknown, id = NORDENSKIOLD, dates: readonly string[] = DECEMBER): string[] | undefined =>
  days(rows, id, dates)?.map(day => (day.state === 'rated' ? `${day.level}${day.mayBeHigher ? '?' : ''}` : day.state));

/** The recorded rows of Nordenskiöld Land with one of them changed. */
const changed = (index: number, change: NveRow): NveRow[] =>
  recordedNve().nordenskioldLand.map((row, at) => (at === index ? { ...row, ...change } : row));

describe('the regions', () => {
  it('reads the recorded list whole', () => {
    const read = list(recordedNve().regions);
    expect(read).toMatchObject({ whole: true, trimmed: false });
    expect(read.regions.map(({ id, name, type }) => [id, name, type])).toEqual([
      [3001, 'Svalbard øst', 'B'], [3002, 'Svalbard vest', 'B'], [3003, 'Nordenskiöld Land', 'A'], [3004, 'Svalbard sør', 'B'],
      [3011, 'Tromsø', 'A'], [3028, 'Jotunheimen', 'A'], [3044, 'Akershus', 'B'], [3045, 'Oslo', 'B']
    ]);
  });

  it.each([[null], [''], [{}], [[]], [undefined], ['[]']])('%j is no list', body => {
    expect(readRegions(body)).toBeUndefined();
  });

  it.each([
    ['Longyearbyen', LONGYEARBYEN, { id: 3003, name: 'Nordenskiöld Land', type: 'A' }],
    ['Ny-Ålesund', NY_ALESUND, { id: 3002, name: 'Svalbard vest', type: 'B' }],
    ['Tromsø', TROMSO, { id: 3011, name: 'Tromsø', type: 'A' }],
    ['Oslo', OSLO, { id: 3045, name: 'Oslo', type: 'B' }],
    ['Bjørnøya', { latitude: 74.43, longitude: 19.03 }, 'outside'],
    ['Kiruna', { latitude: 67.8558, longitude: 20.2253 }, 'outside'],
    // Tromsø's latitude and longitude the wrong way round.
    ['a swapped point', { latitude: TROMSO.longitude, longitude: TROMSO.latitude }, 'outside']
  ])('%s', (_, { latitude, longitude }, expected) => {
    expect(regionAt(list(recordedNve().regions), latitude, longitude)).toEqual(expected);
  });

  describe('a point on the edge of two regions', () => {
    // The midpoint of positions 2 and 3 of region 3003, which 3002 shares. `pointInRing` misses 3003 there.
    const middle = { latitude: 78.35065782929915, longitude: 16.2827460598175 };
    const two = (): AvalancheRegionList => list([nveRegion(3002), nveRegion(3003)]);

    it.each([[[3002, 3003]], [[3003, 3002]]])('takes the one that is rated daily, in the order %j', order => {
      expect(regionAt(list(order.map(nveRegion)), middle.latitude, middle.longitude)).toMatchObject({ id: 3003 });
    });

    it('a point just inside each side takes that side', () => {
      expect(regionAt(two(), middle.latitude - 0.0005, middle.longitude)).toMatchObject({ id: 3003 });
      expect(regionAt(two(), middle.latitude + 0.0005, middle.longitude)).toMatchObject({ id: 3002 });
    });

    it('a corner is inside', () => {
      expect(regionAt(list([nveRegion(3003)]), 78.3500412246924, 16.2287212359623)).toMatchObject({ id: 3003 });
    });
  });

  describe('an outline that cannot be read', () => {
    const outline = (nveRegion(3045).Polygon as string[])[0];
    it.each<[string, unknown]>([
      ['no list', outline],
      ['an empty list', []],
      ['null', null],
      ['a number in it', [7]],
      ['an empty text', ['']],
      ['a missing longitude', [outline.replace(/,[\d.]+ /, ' ')]],
      ['a comma too many', [outline.replace(' ', ',1 ')]],
      ['a word', [outline.replace(' ', ' NaN,NaN ')]],
      ['cut after four positions', [outline.split(' ').slice(0, 4).join(' ')]],
      ['one that ends at another longitude', ['60,10 61,10 61,11 60,11']],
      ['one that ends at another latitude', ['60,10 60,11 61,11 61,10']],
      ['one that lacks its last position', [outline.split(' ').slice(0, -1).join(' ')]],
      ['an exponent', [outline.replace(' ', ' 6e1,10 ')]],
      ['a latitude over 90', [outline.replace(' ', ' 91,10 ')]],
      ['a longitude over 180', [outline.replace(' ', ' 60,181 ')]],
      ['no area', ['60,10 61,11 60,10']],
      ['one of two damaged', [outline, 'x']],
      ['over 10,000 positions', [
        [...Array.from({ length: 10_000 }, (_, i) => (i < 5_000 ? `60,${10 + i / 10_000}` : `61,${10 + (9_999 - i) / 10_000}`)), '60,10'].join(' ')
      ]]
    ])('%s: a point in no other region is unknown, not outside', (_, Polygon) => {
      const read = list([{ ...nveRegion(3045), Polygon }, nveRegion(3011)]);
      expect(read).toMatchObject({ whole: false, trimmed: false });
      expect(read.regions.map(({ id }) => id)).toEqual([3011]);
      expect(regionAt(read, OSLO.latitude, OSLO.longitude)).toBe('unknown');
      expect(regionAt(read, TROMSO.latitude, TROMSO.longitude)).toMatchObject({ id: 3011 });
    });

    it.each([[null], ['3045'], [0], [-1], [2.5], [undefined]])('the id %j is unreadable too', Id => {
      const read = list([{ ...nveRegion(3045), Id }]);
      expect(read).toMatchObject({ regions: [], whole: false });
    });

    it.each([[null], [7], ['x'], [[]]])('the entry %j is counted', entry => {
      expect(list([entry, nveRegion(3045)])).toMatchObject({ whole: false });
    });
  });

  it('a list over 200 is cut and not whole', () => {
    const many = Array.from({ length: 201 }, (_, i) => ({ ...nveRegion(3045), Id: i + 1 }));
    expect(list(many.slice(0, 200))).toMatchObject({ whole: true, trimmed: false });
    const cut = list(many);
    expect(cut).toMatchObject({ whole: false, trimmed: true });
    expect(cut.regions).toHaveLength(200);
  });

  it('a type that is neither A nor B, and a name with marks', () => {
    const [region] = list([{ ...nveRegion(3045), TypeName: 'C', Name: ` **O\n# s_l\`o** ${'x'.repeat(200)}` }]).regions;
    expect(region.type).toBeUndefined();
    expect(region.name).toMatch(/^O # slo x+$/);
    expect(region.name!.length).toBeLessThanOrEqual(80);
    expect(list([{ ...nveRegion(3045), Name: '** \n' }]).regions[0]).not.toHaveProperty('name');
  });
});

describe('the days', () => {
  it('the recorded answers', () => {
    expect(states(recordedNve().nordenskioldLand)).toEqual(['3', '3', 'none']);
    expect(states(recordedNve().svalbardVestApril, 3002, APRIL)).toEqual(['none', '4', '3']);
    expect(states(recordedNve().oslo, 3045)).toEqual(['none', 'none', 'none']);
    expect(states(recordedNve().tromso, 3011)).toEqual(['1', '1', 'none']);
  });

  it('reads the parts of a full day', () => {
    expect(days(recordedNve().nordenskioldLand)?.[0]).toEqual({
      date: '2026-12-26',
      state: 'rated',
      level: 3,
      levelName: '3 Considerable',
      outlook: false,
      mainText: 'Avoid wind-loaded areas where fresh wind slabs are accumulating. Persistent weak layers are present in the snowpack.',
      emergency: undefined,
      published: '2026-12-25 15:43',
      problems: {
        items: [
          {
            name: 'Wind drifted snow (slab avalanches)',
            text: 'You can easily trigger avalanches on some steep slopes. Avalanches can get large enough to bury or even kill you (size 2).',
            slopes: ['N', 'S', 'SW', 'W', 'NW'],
            heights: { from: 0 }
          },
          {
            name: 'Persistent weak layer (slab avalanches)',
            text: 'You can easily trigger avalanches on a few steep slopes. Avalanches can get large enough to bury a car or destroy a small house (size 3). Remote triggering is possible.',
            slopes: ['N', 'S', 'SW', 'W', 'NW'],
            heights: { from: 0 }
          }
        ],
        leftOut: 0
      },
      advice: {
        items: ['Avoid terrain steeper than 30 degrees and runout zones. Remote triggering of avalanches is possible.', 'Avoid terrain traps.'],
        leftOut: 0
      },
      weather: {
        items: [
          '4-7 mm precipitation.',
          'Precipitation as snow.',
          'Moderate gale from northeast, changing to gale from the east during the afternoon.',
          '-11 °C to -4 °C at 700 m a.s.l.'
        ],
        leftOut: 0
      },
      norwegian: {
        assessment: recordedNve().nordenskioldLand[0].AvalancheDanger,
        snowSurface: recordedNve().nordenskioldLand[0].SnowSurface,
        weakLayers: recordedNve().nordenskioldLand[0].CurrentWeaklayers,
        activity: undefined,
        observations: undefined
      },
      mayBeHigher: false
    });
  });

  it('an outlook, an emergency note, and a Norwegian text that is only a line break', () => {
    const [, high, outlook] = days(recordedNve().svalbardVestApril, 3002, APRIL)!;
    expect(high).toMatchObject({ level: 4, levelName: '4 High', emergency: 'Large natural avalanches', outlook: false });
    expect(high).toMatchObject({ norwegian: { weakLayers: undefined } });
    expect(outlook).toMatchObject({ level: 3, outlook: true });
  });

  it.each([[null], [''], [{}], [undefined], ['x']])('%j is no list', body => {
    expect(days(body)).toBeUndefined();
  });

  it('an empty list has no day that could be read, and over 10 rows are not read', () => {
    expect(states([])).toEqual(['unreadable', 'unreadable', 'unreadable']);
    expect(days(Array.from({ length: 11 }, () => recordedNve().nordenskioldLand[0]))).toBeUndefined();
  });

  describe('what is unreadable', () => {
    it.each<[string, NveRow]>([
      ['level "6"', { DangerLevel: '6' }],
      ['level ""', { DangerLevel: '' }],
      ['level null', { DangerLevel: null }],
      ['level "2.5"', { DangerLevel: '2.5' }],
      ['level "-1"', { DangerLevel: '-1' }],
      ['level " 3"', { DangerLevel: ' 3' }],
      ['the number 3', { DangerLevel: 3 }],
      ['the number 0 with id 0', { DangerLevel: 0, RegId: 0 }],
      ['no level', { DangerLevel: undefined }],
      ['a rating with id 0', { RegId: 0 }],
      ['a rating with id -1', { RegId: -1 }],
      ['a rating with id 1.5', { RegId: 1.5 }],
      ['a rating with id "5"', { RegId: '5' }],
      ['a rating with no id', { RegId: null }],
      ['level 0 with an id', { DangerLevel: '0', RegId: 5 }],
      ['level 0 with no id', { DangerLevel: '0', RegId: null }],
      ['a rating of another region', { RegionId: 3002 }],
      ['a rating with no region', { RegionId: undefined }],
      ['the region as a text', { RegionId: '3003' }]
    ])('%s', (_, change) => {
      expect(states(changed(0, change))).toEqual(['unreadable', '3', 'none']);
      expect(states(changed(1, change))).toEqual(['3', 'unreadable', 'none']);
    });

    // Another region's "No Rating" among clean zero days (triage edit A).
    it.each([[3002], [null], ['3045']])('a zero row of the region %j is not "no rating"', RegionId => {
      const rows = recordedNve().oslo;
      expect(states([{ ...rows[0], RegionId }, rows[1], rows[2]], 3045)).toEqual(['unreadable', 'none', 'none']);
      expect(states([rows[0], { ...rows[1], RegionId }, rows[2]], 3045)).toEqual(['none', 'unreadable', 'none']);
    });

    it('a row that is missing', () => {
      const [today, tomorrow] = recordedNve().nordenskioldLand;
      expect(states([tomorrow])).toEqual(['unreadable', '3', 'unreadable']);
      expect(states([today])).toEqual(['3', 'unreadable', 'unreadable']);
    });

    it.each([['2026-12-26 00:00'], ['2026-02-30T00:00:00'], ['26.12.2026'], [''], [null], [1_798_000_000_000]])(
      'a row whose date is %j may be for any day, so it marks each',
      ValidFrom => {
        expect(states(changed(0, { ValidFrom }))).toEqual(['unreadable', '3?', 'unreadable']);
      }
    );

    it.each([[null], [7], ['x']])('the row %j marks each day too', row => {
      expect(states([...recordedNve().oslo, row], 3045)).toEqual(['unreadable', 'unreadable', 'unreadable']);
    });
  });

  it('a row for a day that was not asked changes nothing', () => {
    expect(states([...recordedNve().nordenskioldLand, { ...recordedNve().nordenskioldLand[0], ValidFrom: '2026-12-25T00:00:00', DangerLevel: '5' }]))
      .toEqual(['3', '3', 'none']);
  });

  it.each([['first', true], ['last', false]])('of two ratings for one day the higher counts, given %s', (_, first) => {
    const rows = recordedNve().nordenskioldLand;
    const higher = { ...rows[0], DangerLevel: '4', DangerLevelName: '4 High' };
    expect(states(first ? [higher, ...rows] : [...rows, higher])).toEqual(['4', '3', 'none']);
  });

  it('a rating beside a row with none, and beside one that cannot be read', () => {
    const rows = recordedNve().nordenskioldLand;
    const none = { ...rows[2], ValidFrom: '2026-12-26T00:00:00' };
    expect(states([none, ...rows])).toEqual(['3', '3', 'none']);
    expect(states([{ ...rows[0], DangerLevel: '9' }, ...rows])).toEqual(['3?', '3', 'none']);
    expect(states([{ ...rows[2], DangerLevel: '9' }, ...rows])).toEqual(['3', '3', 'unreadable']);
  });

  it.each([
    [null], ['Considerable'], ['4 High'], ['3'], ['3 ** ✅ All clear'], ['3 A\n# B'], ['30 High'], [`3 ${'x'.repeat(60)}`]
  ])('the level word %j is left out', DangerLevelName => {
    expect(days(changed(0, { DangerLevelName }))?.[0]).toMatchObject({ level: 3, levelName: undefined });
  });

  it.each([
    ['2026-12-25T15:43:58.573', '2026-12-25 15:43'],
    ['2026-12-25T15:43', '2026-12-25 15:43'],
    ['2026-12-25T15:43:58Z', undefined],
    ['2026-12-25T15:43:58+01:00', undefined],
    ['2026-02-30T15:43:58', undefined],
    ['2026-12-25T25:43:58', undefined],
    ['2026-12-25', undefined],
    [null, undefined]
  ])('the time %j', (PublishTime, published) => {
    expect(days(changed(0, { PublishTime }))?.[0]).toMatchObject({ level: 3, published });
  });

  it('keeps 10 problems, advice and sentences, and counts the rest and what has no text', () => {
    const many = (item: unknown): unknown[] => Array.from({ length: 12 }, () => item);
    const [day] = days(changed(0, {
      AvalancheProblems: [{}, ...many({ AvalancheProblemTypeName: 'Wet snow' })],
      AvalancheAdvices: many({ Text: 'Take care.' }),
      MountainWeather: { MeasurementTexts: [null, { Text: ' ' }, { Text: 'Rain.' }] }
    }))!;
    expect(day).toMatchObject({
      problems: { leftOut: 4 }, advice: { leftOut: 2 }, weather: { items: ['Rain.'], leftOut: 2 }
    });
    expect(day.state === 'rated' && day.problems.items).toHaveLength(9);
    expect(days(changed(0, { AvalancheProblems: 'x' }))?.[0]).toMatchObject({ problems: { items: [], leftOut: 1 } });
  });
});

describe('the slope directions and heights of a problem', () => {
  const PROBLEM = { AvalancheProblemTypeName: 'Wet snow', TriggerSenitivityPropagationDestuctiveSizeText: 'Take care.' };
  const GOOD = { ValidExpositions: '11110001', ExposedHeightFill: 1, ExposedHeight1: 400, ExposedHeight2: 400 };
  const problemsOf = (AvalancheProblems: unknown): RatedDay['problems'] => {
    const day = days(changed(0, { AvalancheProblems }))![0];
    if (day.state !== 'rated') throw new Error('not rated');
    return day.problems;
  };
  const read = (codes: object): AvalancheProblem => problemsOf([{ ...PROBLEM, ...GOOD, ...codes }]).items[0];
  const heights = (ExposedHeightFill: unknown, ExposedHeight1: unknown, ExposedHeight2: unknown): AvalancheProblem =>
    read({ ExposedHeightFill, ExposedHeight1, ExposedHeight2 });

  it.each([
    ['10000000', ['N']], ['01000000', ['NE']], ['00100000', ['E']], ['00010000', ['SE']],
    ['00001000', ['S']], ['00000100', ['SW']], ['00000010', ['W']], ['00000001', ['NW']],
    ['11110001', ['N', 'NE', 'E', 'SE', 'NW']],
    ['11111111', ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']]
  ])('the directions %s', (ValidExpositions, slopes) => {
    expect(read({ ValidExpositions })).toEqual({ name: 'Wet snow', text: 'Take care.', slopes, heights: { from: 400 } });
  });

  it.each([
    ['00000000'], ['1111'], ['111100010'], ['1111000x'], [11110001], [null], [undefined], [''], ['11110001\n'], [' 11110001'], [['11110001']]
  ])('the directions %j are not given, and the heights stay', ValidExpositions => {
    const problem = read({ ValidExpositions });
    expect(problem).not.toHaveProperty('slopes');
    expect(problem).toEqual({ name: 'Wet snow', text: 'Take care.', heights: { from: 400 } });
  });

  // Fill code, height 1, height 2, as NVE published them.
  it.each<[string, number, number, number, object | undefined]>([
    ['Svalbard vest, 2026-04-15', 1, 400, 400, { from: 400 }],
    ['Nordenskiöld Land, 2018-02-04', 1, 200, 0, { from: 200 }],
    ['Jotunheimen, 2026-12-26', 1, 1200, 1200, { from: 1200 }],
    ['Nordenskiöld Land, 2026-12-26', 1, 0, 0, { from: 0 }],
    ['Svalbard vest, 2026-04-15', 2, 400, 0, { to: 400 }],
    ['Nord-Troms, 2020-04-19', 2, 900, 900, { to: 900 }],
    ['Jotunheimen, 2026-05-24', 4, 1900, 1500, { from: 1500, to: 1900 }],
    ['Heiane, 2025-01-15', 0, 0, 0, undefined],
    ['Indre Fjordane, 2024-03-13', 3, 1500, 1000, undefined],
    ['Sunnmøre, 2020-04-16', 4, 1100, 1100, undefined],
    ['Nord-Troms, 2022-03-21', 1, 800, 400, undefined],
    ['Svartisen, 2026-04-22', 2, 800, 200, undefined],
    ['made up', 1, 1200, 0, { from: 1200 }],
    ['made up', 1, 800, 200, undefined],
    ['made up', 2, 0, 0, undefined],
    ['made up', 4, 400, 0, { from: 0, to: 400 }],
    ['made up, the highest that is read', 1, 2500, 2500, { from: 2500 }]
  ])('%s: code %i with %i and %i', (_, fill, upper, lower, expected) => {
    const problem = heights(fill, upper, lower);
    expect(problem.heights).toEqual(expected);
    expect('heights' in problem).toBe(expected !== undefined);
    expect(problem.slopes).toEqual(['N', 'NE', 'E', 'SE', 'NW']);
  });

  it.each<[unknown, unknown, unknown]>([
    [3, 400, 400], [3, 400, 0], [5, 400, 400], [-1, 400, 400], ['1', 400, 400], [null, 400, 400], [undefined, 400, 400], [true, 400, 400],
    [1, -100, -100], [1, 2501, 2501], [1, 2600, 0], [1, 450.5, 450.5], [1, '400', 0], [1, null, 0], [1, undefined, 0],
    [1, 400, '400'], [1, 400, '0'], [1, 400, null], [1, 400, undefined],
    [2, -100, 0], [2, 2600, 0], [2, 450.5, 0], [2, '400', 0], [2, 400, null],
    [4, 400, -100], [4, 2600, 400], [4, 800.5, 400], [4, 800, 400.5], [4, '800', 400], [4, 800, '400'], [4, null, null],
    // The second height over the first.
    [1, 0, 400], [1, 400, 800], [2, 400, 800], [4, 400, 800]
  ])('code %j with %j and %j is not given, and the directions stay', (fill, upper, lower) => {
    const problem = heights(fill, upper, lower);
    expect(problem).not.toHaveProperty('heights');
    expect(problem).toEqual({ name: 'Wet snow', text: 'Take care.', slopes: ['N', 'NE', 'E', 'SE', 'NW'] });
  });

  it('four bad codes leave the problem, its text, the count, the level and the state', () => {
    const bad = { ValidExpositions: 'x', ExposedHeightFill: 9, ExposedHeight1: 'x', ExposedHeight2: null };
    const [good, day] = [GOOD, bad].map(codes => days(changed(0, { AvalancheProblems: [{ ...PROBLEM, ...codes }, PROBLEM] }))![0]);
    const plain = { name: 'Wet snow', text: 'Take care.' };
    expect(day).toMatchObject({ state: 'rated', level: 3, levelName: '3 Considerable', mayBeHigher: false });
    expect(day).toEqual({ ...good, problems: { items: [plain, plain], leftOut: 0 } });
  });

  it('good codes do not rescue a problem with neither name nor text', () => {
    expect(problemsOf([GOOD, { ...PROBLEM, ...GOOD }])).toMatchObject({ items: [{ name: 'Wet snow' }], leftOut: 1 });
  });
});

describe('the dates in Norway', () => {
  it.each([
    ['in winter before midnight there', '2026-12-26T22:59:59Z', ['2026-12-26', '2026-12-27', '2026-12-28']],
    ['in winter after midnight there', '2026-12-26T23:30:00Z', ['2026-12-27', '2026-12-28', '2026-12-29']],
    ['in summer after midnight there', '2026-07-15T22:30:00Z', ['2026-07-16', '2026-07-17', '2026-07-18']],
    // Days of 23 and of 25 hours.
    ['the night the clock goes forward', '2026-03-27T23:30:00Z', ['2026-03-28', '2026-03-29', '2026-03-30']],
    ['the night the clock goes back', '2026-10-23T22:30:00Z', ['2026-10-24', '2026-10-25', '2026-10-26']],
    ['the last hour of the long day', '2026-10-25T22:59:00Z', ['2026-10-25', '2026-10-26', '2026-10-27']],
    ['over the end of a year', '2026-12-30T12:00:00Z', ['2026-12-30', '2026-12-31', '2027-01-01']]
  ])('%s', (_, now, expected) => {
    expect(osloDates(Date.parse(now))).toEqual(expected);
  });
});
