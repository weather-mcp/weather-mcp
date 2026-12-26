/**
 * MET Norway's MetAlerts list: reading one body, and the groups for a point (src/utils/metAlertsMatch.ts),
 * and the two places it is read for (`metAlertsPlace`). The outlines are MET Norway's own, recorded
 * 2026-12-25; Nordenskiöld Land is from the archive of February 2026.
 */

import { describe, it, expect } from 'vitest';
import { groupMetAlerts, isWithinKm, metAlertsAge, placeOf, readMetAlerts, type MetAlertsEntry, type MetAlertsGroups } from '../../src/utils/metAlertsMatch.js';
import { metAlertsPlace } from '../../src/utils/meteoAlarmArea.js';
import { distanceToRingKm, type Ring } from '../../src/utils/pointInPolygon.js';
import { RECORDED_MET_ALERTS, recordedMetAlertsBody } from '../helpers/metAlertsFixture.js';

const { a4, a5, b4, d2, skagerrak, nordenskioldLand, a3Cancelled, icingCancelled } = RECORDED_MET_ALERTS;

const SVALBARD = { minLat: 74, maxLat: 81.5, minLon: 9, maxLon: 35.5 };
const JAN_MAYEN = { minLat: 70.5, maxLat: 71.5, minLon: -10, maxLon: -7 };
const LONGYEARBYEN: [number, number] = [78.22, 15.65];
const NY_ALESUND: [number, number] = [78.92, 11.93];

const read = (...features: unknown[]): readonly MetAlertsEntry[] => {
  const list = readMetAlerts({ features });
  if (list === undefined) {
    throw new Error('no list');
  }
  return list.entries;
};
const one = (feature: unknown): MetAlertsEntry => read(feature)[0];

/** The areas in each group, empty groups left out. */
const areas = (groups: MetAlertsGroups): Record<string, unknown[]> =>
  Object.fromEntries(
    Object.entries(groups)
      .filter(([, entries]) => (entries as unknown[]).length > 0)
      .map(([name, entries]) => [name, (entries as MetAlertsEntry[]).map(entry => entry.area)])
  );
const at = (box: typeof SVALBARD, [latitude, longitude]: [number, number], ...features: unknown[]): Record<string, unknown[]> =>
  areas(groupMetAlerts(read(...features), box, latitude, longitude));

const withProperties = (over: Record<string, unknown>, feature: { geometry: unknown; properties: object } = a4): object => ({
  ...feature,
  properties: { ...feature.properties, ...over }
});
const withGeometry = (geometry: unknown): object => ({ ...a4, geometry });
const line = (...positions: Array<[number, number]>): object => ({ type: 'Polygon', coordinates: [[...positions, positions[0]]] });

describe('groupMetAlerts', () => {
  it('Longyearbyen is inside Nordenskiöld Land, and Ny-Ålesund is beside it', () => {
    expect(at(SVALBARD, LONGYEARBYEN, nordenskioldLand)).toEqual({ over: ['Nordenskiöld Land at Spitsbergen'] });
    expect(at(SVALBARD, NY_ALESUND, nordenskioldLand)).toEqual({ around: ['Nordenskiöld Land at Spitsbergen'] });
  });

  it('the sea at 78.2, 11 is inside A4, and Longyearbyen has A4 and B4 around it', () => {
    expect(at(SVALBARD, [78.2, 11], a4)).toEqual({ over: ['A4'] });
    expect(at(SVALBARD, LONGYEARBYEN, a4, b4)).toEqual({ around: ['A4', 'B4'] });
  });

  it('Jan Mayen is inside D2; D2 is not around Svalbard, and A4 is not around Jan Mayen', () => {
    expect(at(JAN_MAYEN, [71, -8.5], d2, a4)).toEqual({ over: ['D2'] });
    expect(at(SVALBARD, LONGYEARBYEN, d2)).toEqual({});
  });

  it('a gale in the Skagerrak is in no group, although its longitudes are those of Svalbard', () => {
    expect(at(SVALBARD, LONGYEARBYEN, skagerrak)).toEqual({});
    expect(at(JAN_MAYEN, [71, -8.5], skagerrak)).toEqual({});
  });

  it('a box edge belongs to the place, and just past it does not', () => {
    const square = (south: number, west: number): object =>
      withGeometry({ type: 'Polygon', coordinates: [[[west, south], [west + 1, south], [west + 1, south + 1], [west, south + 1]]] });
    expect(at(SVALBARD, LONGYEARBYEN, square(73, 15), square(81.5, 15), square(78, 8), square(78, 35.5))).toEqual({
      around: ['A4', 'A4', 'A4', 'A4']
    });
    expect(at(SVALBARD, LONGYEARBYEN, square(72.9, 15), square(81.6, 15), square(78, 7.9), square(78, 35.6))).toEqual({});
  });

  it('a MultiPolygon with the point in its second part', () => {
    const parts = [skagerrak.geometry.coordinates[0], a4.geometry.coordinates];
    expect(at(SVALBARD, [78.2, 11], withGeometry({ type: 'MultiPolygon', coordinates: parts }))).toEqual({ over: ['A4'] });
  });

  it.each<[string, unknown]>([
    ['no geometry', null],
    ['an empty object', {}],
    ['another type', { type: 'Point', coordinates: [15, 78] }],
    ['no coordinates', { type: 'Polygon', coordinates: [] }],
    ['no parts', { type: 'MultiPolygon', coordinates: [] }],
    ['one line along 78 degrees', line([14, 78], [15, 78], [16, 78])],
    ['one line along 73 degrees, away from the place', line([14, 73], [15, 73], [16, 73])],
    ['one sloping line', line([14.1, 78.1], [14.2, 78.2], [14.3, 78.3], [14.7, 78.7])],
    ['two points', { type: 'Polygon', coordinates: [[[10, 78], [12, 78], [10, 78]]] }],
    ['text for numbers', { type: 'Polygon', coordinates: [[['10', '77'], ['20', '77'], ['20', '80']]] }],
    ['a null position', { type: 'Polygon', coordinates: [[[10, 77], [20, 77], [20, 80], null]] }],
    ['a latitude past the pole', { type: 'Polygon', coordinates: [[[10, 77], [20, 77], [20, 97]]] }],
    ['a longitude past 180', { type: 'Polygon', coordinates: [[[10, 77], [20, 77], [190, 80]]] }]
  ])('%s: no usable outline, and never dropped', (_name, geometry) => {
    expect(at(SVALBARD, LONGYEARBYEN, withGeometry(geometry))).toEqual({ uncertain: ['A4'] });
  });

  it('one usable part and one damaged: over the point when the usable one is, else uncertain', () => {
    const damaged = withGeometry({ type: 'MultiPolygon', coordinates: [a4.geometry.coordinates, null] });
    expect(at(SVALBARD, [78.2, 11], damaged)).toEqual({ over: ['A4'] });
    expect(at(SVALBARD, LONGYEARBYEN, damaged)).toEqual({ uncertain: ['A4'] });
  });

  it('one usable part and one with all points on a line: the same', () => {
    const flat = [[[14, 73], [15, 73], [16, 73], [14, 73]]];
    const mixed = withGeometry({ type: 'MultiPolygon', coordinates: [flat, a4.geometry.coordinates] });
    expect(at(SVALBARD, [78.2, 11], mixed)).toEqual({ over: ['A4'] });
    expect(at(SVALBARD, LONGYEARBYEN, mixed)).toEqual({ uncertain: ['A4'] });
  });

  // The midpoints of edges, exact in decimals, that a test for exact equality puts outside.
  it.each<[string, object, Array<[number, number]>]>([
    ['A4', a4, [
      [79.74635, 18.869], [77.96875, 19.1], [77.87165, 13.33045], [78.19655, 12.63245], [78.21525, 12.0256],
      [78.88465, 10.65125], [78.46665, 12.26245]
    ]],
    ['A5', a5, [
      [79.7831, 26.61395], [79.38145, 25.43785], [79.279, 22.6877], [79.33945, 21.6547], [79.30085, 20.3015],
      [77.68565, 24.28485], [77.70185, 21.11605]
    ]],
    ['B4', b4, [[77.0541, 17.75215], [76.5777, 16.632], [77.3305, 13.9402]]],
    ['Nordenskiöld Land', nordenskioldLand, [[78.2, 14.53]]]
  ])('a point on a sloping edge of %s is over the point', (_name, feature, points) => {
    const missed = points.filter(point => at(SVALBARD, point, feature).over === undefined);
    expect(missed).toEqual([]);
  });

  it('the slack at an edge is for rounding only: a centimetre away decides', () => {
    expect(Object.keys(at(SVALBARD, [78.2, 14.5299999], nordenskioldLand))).toEqual(['around']);
    expect(Object.keys(at(SVALBARD, [78.2, 14.5300001], nordenskioldLand))).toEqual(['over']);
    // On the line through an edge, past its end.
    expect(Object.keys(at(SVALBARD, [78.0, 14], withGeometry({ type: 'Polygon', coordinates: [[[15, 78], [16, 78], [16, 79]]] })))).toEqual(['around']);
  });

  const ring = (...positions: Array<[number, number]>): object => withGeometry({ type: 'Polygon', coordinates: [positions] });

  it.each<[string, object]>([
    ['out and back over a corner, away from the place', ring([14, 73], [15, 73], [15, 72], [15, 73], [14, 73])],
    ['out and back over a corner, beside the point', ring([14, 78], [15, 78], [15, 79], [15, 78], [14, 78])],
    ['the same with decimals', ring([14.1, 73.1], [15.3, 73.7], [15.7, 72.3], [15.3, 73.7], [14.1, 73.1])],
    ['two equal halves in opposite directions', ring([14, 72], [15, 73], [15, 72], [14, 73], [14, 72])]
  ])('a ring that encloses no area, %s: uncertain, never dropped', (_name, feature) => {
    expect(at(SVALBARD, LONGYEARBYEN, feature)).toEqual({ uncertain: ['A4'] });
  });

  it('a point on a ring that encloses no area is over it', () => {
    expect(at(SVALBARD, [78.5, 15], ring([14, 78], [15, 78], [15, 79], [15, 78], [14, 78]))).toEqual({ over: ['A4'] });
    expect(at(SVALBARD, [78, 14.5], ring([14, 78], [15, 78], [16, 78], [14, 78]))).toEqual({ over: ['A4'] });
  });

  it('a very thin area is an area, drawn in either direction', () => {
    expect(at(SVALBARD, LONGYEARBYEN, ring([14, 78], [16, 78], [15, 78.000001], [14, 78]))).toEqual({ around: ['A4'] });
    expect(at(SVALBARD, LONGYEARBYEN, ring([14, 78], [15, 78.000001], [16, 78], [14, 78]))).toEqual({ around: ['A4'] });
  });

  it('the closing edge of a ring that does not repeat its first position is an edge', () => {
    expect(at(SVALBARD, [78.3, 14.3], ring([14.1, 78.1], [16, 78], [14.7, 78.7]))).toEqual({ over: ['A4'] });
  });

  it('a point past the end of a north-south edge is not on it', () => {
    expect(at(SVALBARD, [77.9, 15], ring([15, 78], [15, 79], [16, 79], [15, 78]))).toEqual({ around: ['A4'] });
  });

  it('a null entry, and one with nothing in it, stay as uncertain warnings', () => {
    const groups = groupMetAlerts(read(null, 'text', {}), SVALBARD, ...LONGYEARBYEN);
    expect(groups.uncertain).toHaveLength(3);
  });

  it('ended and test messages of the place are in a group of their own, those of the mainland in none', () => {
    const mainland = withProperties({ awareness_level: '1; green; Minor' }, skagerrak);
    const test = withProperties({ status: 'Test' }, nordenskioldLand);
    const nowhere = withProperties({ status: 'Test', area: 'nowhere' }, { ...a4, geometry: null });
    expect(at(SVALBARD, LONGYEARBYEN, a3Cancelled, icingCancelled, mainland, test, nowhere)).toEqual({
      ended: ['A3', icingCancelled.properties.area, 'Nordenskiöld Land at Spitsbergen', 'nowhere']
    });
  });
});

describe('readMetAlerts', () => {
  it('reads one entry whole, with the interval of the feature', () => {
    const { rings, ...entry } = one(a4);
    expect(rings[0][0]).toEqual([80, 10]);
    expect(entry).toEqual({
      id: '2.49.0.1.578.0.261225100000.0835_1_0',
      title: 'Gale Force, A4, 26 December 06:00 UTC to 26 December 22:00 UTC.',
      event: a4.properties.eventAwarenessName,
      area: 'A4',
      severity: 'Moderate',
      certainty: a4.properties.certainty,
      description: a4.properties.description,
      instruction: a4.properties.instruction,
      consequences: a4.properties.consequences,
      colour: 'yellow',
      from: '2026-12-26T06:00:00+00:00',
      expires: '2026-12-26T22:00:00+00:00',
      state: 'inForce',
      outlineComplete: true
    });
  });

  it.each<[string, Record<string, unknown>, string | undefined, string]>([
    ['the level first', { awareness_level: '3; orange; Severe', riskMatrixColor: 'Yellow' }, 'orange', 'inForce'],
    ['the matrix colour when there is no level', { awareness_level: null, riskMatrixColor: 'Red' }, 'red', 'inForce'],
    ['green with the severity Severe', { awareness_level: '1; green; Minor', severity: 'Severe' }, 'green', 'ended'],
    ['green in the matrix alone', { awareness_level: undefined, riskMatrixColor: 'Green' }, 'green', 'ended'],
    ['a damaged level beside a green matrix', { awareness_level: '?', riskMatrixColor: 'Green' }, undefined, 'inForce'],
    ['an unknown level', { awareness_level: '5; purple; Extreme', riskMatrixColor: 'Purple' }, undefined, 'inForce'],
    ['no level', { awareness_level: null, riskMatrixColor: null }, undefined, 'inForce'],
    ['a number for a level', { awareness_level: 1, riskMatrixColor: 3 }, undefined, 'inForce'],
    ['the type Cancel', { type: 'Cancel' }, 'yellow', 'inForce'],
    ['the type Cancel in green', { type: 'Cancel', awareness_level: '1; green; Minor' }, 'green', 'ended'],
    ['the type Cancel with no level', { type: 'Cancel', awareness_level: null, riskMatrixColor: null }, undefined, 'inForce'],
    ['the type cancel in another case', { type: 'cancel' }, 'yellow', 'inForce']
  ])('%s', (_name, over, colour, state) => {
    expect(one(withProperties(over))).toMatchObject({ state });
    expect(one(withProperties(over)).colour).toBe(colour);
  });

  it.each(['Test', 'Exercise', 'System', 'Draft'])('the status %s is a test', status => {
    expect(one(withProperties({ status })).state).toBe('test');
  });

  it.each([undefined, null, '', ' ', 'Actual', 'actual', 'test', 'Tset', 5, ['Test']])('the status %j is real', status => {
    expect(one(withProperties({ status })).state).toBe('inForce');
  });

  it('marks a cancellation only while it stays in force', () => {
    const marks = [{}, { awareness_level: '1; green; Minor' }, { status: 'Test' }].map(
      over => one(withProperties({ type: 'Cancel', ...over })).sentAsCancel
    );
    expect(marks).toEqual([true, undefined, undefined]);
    expect(one(a4).sentAsCancel).toBeUndefined();
  });

  it('reads one whole answer as MET Norway served it', () => {
    const list = readMetAlerts(recordedMetAlertsBody());
    expect(list).toMatchObject({ trimmed: false, updated: '2026-12-25T21:37:29+00:00', entries: { length: 21 } });
    expect(list?.entries.filter(entry => entry.state !== 'inForce' || !entry.outlineComplete || entry.colour !== 'yellow')).toEqual([]);
    expect(areas(groupMetAlerts(list?.entries ?? [], SVALBARD, 78.2, 11))).toEqual({ over: ['A4'], around: ['A5', 'B4'] });
  });

  it('keeps 5000 entries and says so when more came', () => {
    const many = (count: number): unknown => ({ features: Array.from({ length: count }, () => a4) });
    expect(readMetAlerts(many(5000))).toMatchObject({ trimmed: false, entries: { length: 5000 } });
    expect(readMetAlerts(many(5001))).toMatchObject({ trimmed: true, entries: { length: 5000 } });
  });

  it.each([undefined, null, '', '<html>', [], {}, { features: null }, { features: {} }])('%j holds no list', body => {
    expect(readMetAlerts(body)).toBeUndefined();
  });

  it('an empty list is a list, with the time it was made', () => {
    expect(readMetAlerts({ features: [], lastChange: '2026-12-25T21:37:29+00:00' })).toEqual({
      entries: [],
      trimmed: false,
      updated: '2026-12-25T21:37:29+00:00'
    });
  });
});

it('metAlertsAge: old after 3 hours, and only a certain moment has an age', () => {
  const made = Date.parse('2026-12-25T21:37:29Z');
  const threeHours = 10_800_000;
  const age = (now: number): string => metAlertsAge('2026-12-25T21:37:29+00:00', now);
  expect([made - 3_600_000, made, made + threeHours, made + threeHours + 1].map(age)).toEqual(['current', 'current', 'current', 'old']);
  expect([undefined, '', 'yesterday', '2026-12-25', '2026-12-25T21:37:29', '2026-02-30T00:00:00Z'].map(value => metAlertsAge(value, made))).toEqual(
    Array.from({ length: 6 }, () => 'unknown')
  );
});

describe('isWithinKm', () => {
  const box = (south: number, west: number, north: number, east: number): Ring => [
    [south, west],
    [north, west],
    [north, east],
    [south, east],
    [south, west]
  ];

  it('exactly 5 km is within, and a little more is not', () => {
    // On the equator the numbers are small enough that an edge at a distance of exactly the number 5 exists.
    const at = (latitude: number): Ring => box(latitude, -1, 1, 1);
    let edge = 5 / 111.195;
    for (let step = -50; step <= 50 && distanceToRingKm(0, 0, at(edge)) !== 5; step++) {
      edge = 5 / 111.195 + step * 2 ** -57;
    }
    expect(distanceToRingKm(0, 0, at(edge))).toBe(5);
    expect(isWithinKm({ rings: [at(edge)] }, 0, 0, 5)).toBe(true);
    expect(isWithinKm({ rings: [at(edge + 1e-6)] }, 0, 0, 5)).toBe(false);
  });

  it('no outline and an empty one are not within any distance', () => {
    for (const outline of [{}, { rings: [] }, { rings: [[]] }]) {
      expect(isWithinKm(outline, 0, 0, 20_000)).toBe(false);
    }
  });

  it('the second outline of two counts', () => {
    const [far, near] = [box(10, 10, 11, 11), box(0.01, -1, 1, 1)];
    expect(isWithinKm({ rings: [far, near] }, 0, 0, 5)).toBe(true);
    expect(isWithinKm({ rings: [far] }, 0, 0, 5)).toBe(false);
  });

  it('due east at 60° N a degree of longitude is half as long', () => {
    // 4.98 km and 5.03 km.
    expect(isWithinKm({ rings: [box(59, 10.0895, 61, 12)] }, 60, 10, 5)).toBe(true);
    expect(isWithinKm({ rings: [box(59, 10.0905, 61, 12)] }, 60, 10, 5)).toBe(false);
  });

  it('deep inside a large area it is false, so `placeOf` is asked first', () => {
    const large = { rings: [box(59, 9, 61, 11)], outlineComplete: true };
    expect(placeOf(large, 60, 10)).toBe('over');
    expect(isWithinKm(large, 60, 10, 5)).toBe(false);
  });
});

describe('metAlertsPlace', () => {
  const name = (code: string | null, latitude: number, longitude: number): string | undefined =>
    metAlertsPlace(code, latitude, longitude)?.name;

  it('answers for no, sj and no country, and for no other code', () => {
    for (const code of ['no', 'sj', null]) {
      expect(name(code, 78.22, 15.65), String(code)).toBe('Svalbard');
      expect(name(code, 71, -8.5), String(code)).toBe('Jan Mayen');
    }
    for (const code of ['bv', 'ru', 'gb', 'fr', '']) {
      expect(name(code, 78.22, 15.65), code).toBeUndefined();
      expect(name(code, 71, -8.5), code).toBeUndefined();
    }
  });

  it('not on the mainland, not on Bouvet Island, and not in Réunion', () => {
    expect(name('no', 69.65, 18.96)).toBeUndefined();
    expect(name('no', -54.42, 3.36)).toBeUndefined();
    expect(name(null, -20.88, 55.45)).toBeUndefined();
  });

  it('the edges of both boxes are inside, and just past them is outside', () => {
    const boxes: Array<[string, number, number, number, number]> = [
      ['Svalbard', 74, 81.5, 9, 35.5],
      ['Jan Mayen', 70.5, 71.5, -10, -7]
    ];
    for (const [place, south, north, west, east] of boxes) {
      const lat = (south + north) / 2;
      const lon = (west + east) / 2;
      expect([name('no', south, lon), name('no', north, lon), name('no', lat, west), name('no', lat, east)]).toEqual([place, place, place, place]);
      expect([name('no', south - 0.01, lon), name('no', north + 0.01, lon), name('no', lat, west - 0.01), name('no', lat, east + 0.01)]).toEqual([
        undefined, undefined, undefined, undefined
      ]);
    }
  });
});
