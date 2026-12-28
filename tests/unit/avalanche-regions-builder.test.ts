/**
 * The builder of the avalanche region file (scripts/lib/avalanche-regions.mjs). Offline, on hand-made squares.
 */

import { describe, it, expect } from 'vitest';
import { buildAvalancheRegions, encodeRing, renderAvalancheRegions } from '../../scripts/lib/avalanche-regions.mjs';

type Position = [number, number];
const TODAY = '2026-12-27';
/** GeoJSON order, closed. */
const SQUARE: Position[] = [[10, 47], [10.1, 47], [10.1, 47.1234], [10, 47.1], [10, 47]];
const NAMES = { 'AT-07-01': 'Lech Valley ', 'AT-07-02': 'Zillertal' };

const region = (id: string, change: Record<string, unknown> = {}, coordinates: unknown = [[SQUARE]]) => ({
  type: 'Feature',
  properties: { id, start_date: null, end_date: null, ...change },
  geometry: { type: 'MultiPolygon', coordinates }
});
const build = (features: unknown[], names: Record<string, unknown> = NAMES, service = 'AT-07') =>
  buildAvalancheRegions([{ service, collection: { type: 'FeatureCollection', features } }], names, TODAY);

describe('the builder', () => {
  it('codes a ring as latitude and longitude, open, and trims the name', () => {
    expect(build([region('AT-07-01')])).toEqual([
      { id: 'AT-07-01', name: 'Lech Valley', rings: [[470000, 100000, 0, 1000, 1234, 0, -234, -1000]] }
    ]);
  });

  it('gives a ring back when it is decoded', () => {
    const ring: Position[] = [[472476, 102204], [472500, 102233], [472499, 102100]];
    const coded = encodeRing(ring);
    let [lat, lon] = [0, 0];
    const back = Array.from({ length: coded.length / 2 }, (_, i): Position => [(lat += coded[2 * i]), (lon += coded[2 * i + 1])]);
    expect(back).toEqual(ring);
  });

  it('keeps every part, and sorts by id', () => {
    const far = SQUARE.map(([lon, lat]): Position => [lon + 1, lat]);
    const built = build([region('AT-07-02'), region('AT-07-01', {}, [[SQUARE], [far]])]);
    expect(built.map(({ id, rings }) => [id, rings.length])).toEqual([['AT-07-01', 2], ['AT-07-02', 1]]);
  });

  it('leaves out a region that has ended, and keeps one that ends today or has begun', () => {
    const built = build([region('AT-07-01', { end_date: '2026-12-26' }), region('AT-07-02', { start_date: TODAY, end_date: TODAY })]);
    expect(built.map(({ id }) => id)).toEqual(['AT-07-02']);
  });

  const open = SQUARE.slice(0, -1);
  const flat: Position[] = [[10, 47], [10.1, 47], [10.2, 47], [10, 47]];
  it.each<[string, unknown[], RegExp]>([
    ['a ring that is not closed', [region('AT-07-01', {}, [[open]])], /AT-07-01 .*not closed/],
    ['an empty ring', [region('AT-07-01', {}, [[[]]])], /not closed/],
    ['a hole', [region('AT-07-01', {}, [[SQUARE, SQUARE]])], /2 rings/],
    ['a ring with no area', [region('AT-07-01', {}, [[flat]])], /no area/],
    ['a position out of range', [region('AT-07-01', {}, [[[[10, 97], ...SQUARE, [10, 97]]]])], /position/],
    ['a position that is no number', [region('AT-07-01', {}, [[[['10', 47], ...SQUARE]]])], /position/],
    ['no outline', [region('AT-07-01', {}, [])], /no usable outline/],
    ['a missing name', [region('AT-07-03')], /AT-07-03 has no name/],
    ['a name that every object has', [region('AT-07-constructor')], /no name/],
    ['a double id', [region('AT-07-01'), region('AT-07-01')], /twice/],
    ['an id of another service', [region('AT-08-01')], /AT-08-01/],
    ['an id that only looks alike', [region('AT-071')], /AT-071/],
    ['a region that has not begun', [region('AT-07-01', { start_date: '2026-12-28' })], /begins on 2026-12-28/],
    ['a date that cannot be read', [region('AT-07-01', { end_date: '27.12.2026' })], /date/],
    ['an empty file', [], /no regions/],
    ['only ended regions', [region('AT-07-01', { end_date: '2020-01-01' })], /has ended/]
  ])('throws on %s', (_, features, message) => {
    expect(() => build(features)).toThrow(message);
  });

  describe('a harmless fault', () => {
    // A square at 47 N with sides of 0.0004 by 0.0003 degrees is about 1,012 m²; one of 0.0003 by 0.0003 is about 759 m².
    const hole = (dLat: number, dLon: number): Position[] =>
      [[10.05, 47.05], [10.05 + dLon, 47.05], [10.05 + dLon, 47.05 + dLat], [10.05, 47.05 + dLat], [10.05, 47.05]];
    const built = (coordinates: unknown) => {
      const lines: string[] = [];
      const files = [{ service: 'AT-07', collection: { type: 'FeatureCollection', features: [region('AT-07-01', {}, coordinates)] } }];
      return { rings: buildAvalancheRegions(files, NAMES, TODAY, text => lines.push(text))[0].rings, lines };
    };
    const whole = built([[SQUARE]]);

    it('is a small hole: it is left out and reported', () => {
      expect(built([[SQUARE, hole(0.0003, 0.0003)]])).toEqual({ rings: whole.rings, lines: ['AT-07-01: left out a hole of 758 m²'] });
      expect(whole.lines).toEqual([]);
    });

    it.each([[0.0004, 0.0003, 1011], [0.0005, 0.0005, 2106]])('is not a hole of %d by %d degrees', (dLat, dLon, size) => {
      expect(() => built([[SQUARE, hole(dLat, dLon)]])).toThrow(`a hole of ${size} m²`);
    });

    it('is not a small hole that is not closed', () => {
      expect(() => built([[SQUARE, hole(0.0003, 0.0003).slice(0, -1)]])).toThrow(/not closed/);
    });

    it('is a part with no area beside a real one, in both orders', () => {
      for (const coordinates of [[[flat], [SQUARE]], [[SQUARE], [flat]]]) {
        expect(built(coordinates)).toEqual({ rings: whole.rings, lines: ['AT-07-01: left out 1 part(s) of 2 with an area of 0 m²'] });
      }
      expect(() => built([[flat], [flat]])).toThrow(/no area/);
    });
  });

  it('throws on a body that is no collection', () => {
    expect(() => buildAvalancheRegions([{ service: 'AT-07', collection: null }], NAMES, TODAY)).toThrow(/no regions/);
  });

  it('writes a module with its licence and its coding', () => {
    const text = renderAvalancheRegions(build([region('AT-07-01')]), ['AT-07'], TODAY);
    expect(text).toContain('CC0 1.0');
    expect(text).toContain('Generated: 2026-12-27');
    expect(text).toContain('{ id: "AT-07-01", name: "Lech Valley", rings: [[470000,100000,0,1000,1234,0,-234,-1000]] },');
  });
});
