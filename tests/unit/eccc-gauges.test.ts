import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ECCC_DEFAULT_RADIUS_KM,
  ECCC_READING_FAN_OUT,
  ECCC_STALE_MINUTES,
  ECCC_STATION_PAGE_LIMIT,
  ecccBoundingBoxes,
  isStaleReading,
  parseEcccLatestReading,
  parseEcccStations,
  readingAgeMinutes,
  selectNearestStations,
  type EcccStation
} from '../../src/utils/ecccGauges.js';

function stationFeature(n: string, lon: number, lat: number, extra: Record<string, unknown> = {}): unknown {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: { STATION_NUMBER: n, STATION_NAME: `Name ${n}`, PROV_TERR_STATE_LOC: 'AB', REAL_TIME: '1', ...extra }
  };
}

describe('constants', () => {
  it('holds the planned values', () => {
    expect(ECCC_DEFAULT_RADIUS_KM).toBe(25);
    expect(ECCC_STATION_PAGE_LIMIT).toBe(100);
    expect(ECCC_READING_FAN_OUT).toBe(4);
    expect(ECCC_STALE_MINUTES).toBe(180);
  });
});

describe('ecccBoundingBoxes', () => {
  it('returns one west,south,east,north box at 4 dp that holds the circle', () => {
    const boxes = ecccBoundingBoxes(51.05, -114.07, 25);
    expect(boxes).toHaveLength(1);
    const [w, s, e, n] = boxes[0]!.split(',').map(Number) as [number, number, number, number];
    expect(w).toBeLessThan(-114.07 - 0.3);
    expect(e).toBeGreaterThan(-114.07 + 0.3);
    expect(s).toBeLessThan(51.05 - 0.2);
    expect(n).toBeGreaterThan(51.05 + 0.2);
    expect(boxes[0]).toMatch(/^-?\d+\.\d{4},-?\d+\.\d{4},-?\d+\.\d{4},-?\d+\.\d{4}$/);
  });
  it('returns two slices across the antimeridian', () => {
    const boxes = ecccBoundingBoxes(65, 179.9, 50);
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.split(',')[2]).toBe('180.0000');
    expect(boxes[1]!.split(',')[0]).toBe('-180.0000');
  });
  it('clamps at a pole', () => {
    const boxes = ecccBoundingBoxes(89.9, 0, 50);
    expect(boxes).toHaveLength(1);
    const [w, , e, n] = boxes[0]!.split(',').map(Number) as [number, number, number, number];
    expect([w, e, n]).toEqual([-180, 180, 90]);
  });
});

describe('parseEcccStations', () => {
  it('reads by field name regardless of key order', () => {
    const body = {
      numberMatched: 1,
      features: [
        {
          properties: { REAL_TIME: '1', PROV_TERR_STATE_LOC: 'AB', STATION_NAME: 'BOW RIVER', STATION_NUMBER: '05BH004' },
          geometry: { coordinates: [-114.05, 51.05], type: 'Point' }
        }
      ]
    };
    expect(parseEcccStations(body)).toEqual({
      stations: [{ stationNumber: '05BH004', name: 'BOW RIVER', province: 'AB', latitude: 51.05, longitude: -114.05 }],
      truncated: false
    });
  });
  it('drops rows that are not real-time, lack a number, or have bad coordinates', () => {
    const body = {
      features: [
        stationFeature('A', -114, 51),
        stationFeature('B', -114, 51, { REAL_TIME: '0' }),
        stationFeature('C', -114, 51, { REAL_TIME: 1 }),
        stationFeature('G', -114, 51, { REAL_TIME: 0 }),
        stationFeature('  ', -114, 51),
        stationFeature('D', Number.NaN, 51),
        stationFeature('E', -114, 95),
        { properties: { STATION_NUMBER: 'F', REAL_TIME: '1' } },
        null
      ]
    };
    expect(parseEcccStations(body).stations.map((s) => s.stationNumber)).toEqual(['A', 'C']);
  });
  it('flags a page the upstream says is larger', () => {
    const body = { numberMatched: 130, features: [stationFeature('A', -114, 51)] };
    expect(parseEcccStations(body).truncated).toBe(true);
  });
  it('cuts an over-limit page to the limit and flags it', () => {
    const features = Array.from({ length: 150 }, (_, i) => stationFeature(`S${i}`, -114, 51));
    const page = parseEcccStations({ numberMatched: 150, features });
    expect(page.stations).toHaveLength(ECCC_STATION_PAGE_LIMIT);
    expect(page.truncated).toBe(true);
  });
  it('accepts an empty features array as an empty list', () => {
    expect(parseEcccStations({ numberMatched: 0, features: [] })).toEqual({ stations: [], truncated: false });
  });
  it.each([
    ['features is an object', { features: {} }],
    ['features missing', {}],
    ['null body', null],
    ['string body', 'x'],
    ['array body', []]
  ])('throws on %s', (_label, body) => {
    expect(() => parseEcccStations(body)).toThrow('unexpected format');
  });
  it('returns an empty list, no throw, for a page of well-formed REAL_TIME 0 rows', () => {
    const body = { numberMatched: 2, features: [stationFeature('A', -114, 51, { REAL_TIME: '0' }), stationFeature('B', -114, 51, { REAL_TIME: '0' })] };
    expect(parseEcccStations(body)).toEqual({ stations: [], truncated: false });
  });
  it('throws on a non-empty page with zero well-formed rows', () => {
    expect(() => parseEcccStations({ features: [null, 5] })).toThrow('unexpected format');
    expect(() => parseEcccStations({ features: [stationFeature('  ', -114, 51), stationFeature('E', -114, 95)] })).toThrow(
      'unexpected format'
    );
  });
  it.each([
    ['true', true],
    ['missing', undefined],
    ['"yes"', 'yes'],
    ['null', null]
  ])('throws on a page whose rows carry REAL_TIME %s (feed drift, G206)', (_l, flag) => {
    const props = flag === undefined ? { REAL_TIME: undefined } : { REAL_TIME: flag };
    const body = { features: [stationFeature('A', -114, 51, props), stationFeature('B', -114, 51, props)] };
    expect(() => parseEcccStations(body)).toThrow('unexpected format');
  });
  it('returns an empty list, no throw, for a mix of REAL_TIME 0 rows and drifted rows', () => {
    const body = { features: [stationFeature('A', -114, 51, { REAL_TIME: 0 }), stationFeature('B', -114, 51, { REAL_TIME: true })] };
    expect(parseEcccStations(body).stations).toEqual([]);
  });
  it('returns an empty list, no throw, for an all-0 page (numbers and strings)', () => {
    const body = { features: [stationFeature('A', -114, 51, { REAL_TIME: 0 }), stationFeature('B', -114, 51, { REAL_TIME: '0' })] };
    expect(parseEcccStations(body)).toEqual({ stations: [], truncated: false });
  });
  it('throws on an error document or an empty page whose numberMatched says rows exist', () => {
    expect(() => parseEcccStations({ type: 'Error', features: [] })).toThrow('unexpected format');
    expect(() => parseEcccStations({ numberMatched: 5, features: [] })).toThrow('unexpected format');
  });
  it('returns an empty list, no throw, for a mix of REAL_TIME 0 and malformed rows', () => {
    const body = { features: [stationFeature('A', -114, 51, { REAL_TIME: '0' }), null, stationFeature('  ', -114, 51)] };
    expect(parseEcccStations(body).stations).toEqual([]);
  });
});

describe('selectNearestStations', () => {
  const st = (n: string, lat: number, lon: number): EcccStation => ({ stationNumber: n, latitude: lat, longitude: lon });
  const list = [st('B', 51.1, -114.0), st('A', 51.1, -114.0), st('NEAR', 51.05, -114.0), st('FAR', 53, -114)];

  it('sorts by distance, ties by number, and drops outside the radius', () => {
    const r = selectNearestStations(list, 51.05, -114.0, 25, 10);
    expect(r.stations.map((s) => s.stationNumber)).toEqual(['NEAR', 'A', 'B']);
    expect(r.stations[0]!.distanceKm).toBeCloseTo(0, 5);
  });
  it('counts from the full set when max trims', () => {
    const r = selectNearestStations(list, 51.05, -114.0, 25, 1);
    expect(r.stations).toHaveLength(1);
    expect(r.inRadiusCount).toBe(3);
  });
  it('counts zero and returns none when nothing is in range', () => {
    expect(selectNearestStations(list, 60, -100, 25, 5)).toEqual({ stations: [], inRadiusCount: 0 });
  });
  it('treats max 0 as no stations while the count stays', () => {
    const r = selectNearestStations(list, 51.05, -114.0, 25, 0);
    expect(r.stations).toEqual([]);
    expect(r.inRadiusCount).toBe(3);
  });
});

describe('parseEcccLatestReading', () => {
  const row = (p: Record<string, unknown>): unknown => ({ properties: { STATION_NUMBER: 'X', ...p } });

  it('returns null for a valid envelope with no features', () => {
    expect(parseEcccLatestReading({ features: [], numberMatched: 0 }, 'X')).toBeNull();
  });
  it('reads values by name and drops "None" qualifiers', () => {
    const r = parseEcccLatestReading({
      features: [
        row({
          DISCHARGE_SYMBOL_EN: 'None',
          LEVEL_SYMBOL_EN: 'Ice',
          DISCHARGE: 55.1,
          LEVEL: 0.887,
          DATETIME: '2026-12-03T03:05:00Z'
        })
      ]
    }, 'X');
    expect(r).toEqual({
      observedAt: '2026-12-03T03:05:00Z',
      level: 0.887,
      discharge: 55.1,
      levelQualifier: 'Ice',
      dischargeQualifier: undefined
    });
  });
  it.each([
    ['JSON null', null],
    ['a string', '1.2'],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['missing', undefined],
    ['boolean', true]
  ])('maps %s to null, never 0', (_l, value) => {
    const r = parseEcccLatestReading({
      features: [row({ DATETIME: '2026-12-03T03:05:00Z', LEVEL: value, DISCHARGE: value })]
    }, 'X');
    expect(r?.level).toBeNull();
    expect(r?.discharge).toBeNull();
  });
  it('keeps a real zero', () => {
    const r = parseEcccLatestReading({ features: [row({ DATETIME: '2026-12-03T03:05:00Z', LEVEL: 0, DISCHARGE: 0 })] }, 'X');
    expect(r?.level).toBe(0);
    expect(r?.discharge).toBe(0);
  });
  it.each([['empty', ''], ['null', null], ['None', 'None'], ['none', 'none'], ['number', 3]])(
    'treats a %s qualifier as none',
    (_l, q) => {
      const r = parseEcccLatestReading({
        features: [row({ DATETIME: '2026-12-03T03:05:00Z', LEVEL: 1, LEVEL_SYMBOL_EN: q })]
      }, 'X');
      expect(r?.levelQualifier).toBeUndefined();
    }
  );
  it('picks the newest parseable row whatever the order', () => {
    const r = parseEcccLatestReading({
      features: [
        row({ DATETIME: '2026-12-03T02:00:00Z', LEVEL: 1 }),
        row({ DATETIME: 'garbage', LEVEL: 9 }),
        row({ DATETIME: '2026-12-03T03:00:00Z', LEVEL: 2 })
      ]
    }, 'X');
    expect(r?.level).toBe(2);
  });
  it.each([
    ['features is an object', { features: {} }],
    ['features missing', {}],
    ['null', null]
  ])('throws on an unusable envelope: %s', (_l, body) => {
    expect(() => parseEcccLatestReading(body, 'X')).toThrow('unexpected format');
  });
  it.each([
    ['unparsable DATETIME', { DATETIME: 'not a date', LEVEL: 1 }],
    ['missing DATETIME', { LEVEL: 1 }],
    ['non-string DATETIME', { DATETIME: 12345, LEVEL: 1 }]
  ])('throws on a non-empty page with no usable row: %s', (_l, p) => {
    expect(() => parseEcccLatestReading({ features: [row(p)] }, 'X')).toThrow('unexpected format');
  });
  it('skips a row for another station and throws when no row matches the requested one', () => {
    const r = parseEcccLatestReading(
      {
        features: [
          { properties: { STATION_NUMBER: 'OTHER', DATETIME: '2026-12-03T04:00:00Z', LEVEL: 9 } },
          row({ DATETIME: '2026-12-03T03:00:00Z', LEVEL: 2 })
        ]
      },
      'X'
    );
    expect(r?.level).toBe(2);
    expect(() =>
      parseEcccLatestReading({ features: [{ properties: { STATION_NUMBER: 'OTHER', DATETIME: '2026-12-03T04:00:00Z', LEVEL: 9 } }] }, 'X')
    ).toThrow('unexpected format');
  });
  it.each([['"0"', '0'], ['a bare year', '2026'], ['a date with no time', '2026-12-03']])(
    'does not accept DATETIME %s as a time',
    (_l, stamp) => {
      expect(() => parseEcccLatestReading({ features: [row({ DATETIME: stamp, LEVEL: 1 })] }, 'X')).toThrow('unexpected format');
    }
  );
  it('throws on an error document or an empty page whose numberMatched says rows exist', () => {
    expect(() => parseEcccLatestReading({ type: 'Error', features: [] }, 'X')).toThrow('unexpected format');
    expect(() => parseEcccLatestReading({ numberMatched: 3, features: [] }, 'X')).toThrow('unexpected format');
  });
  it('throws when every row lacks properties', () => {
    expect(() => parseEcccLatestReading({ features: [{}, null] }, 'X')).toThrow('unexpected format');
  });
});

describe('reading age', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T06:05:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('measures whole minutes against the pinned clock', () => {
    expect(readingAgeMinutes('2026-12-03T03:05:00Z', new Date())).toBe(180);
    expect(readingAgeMinutes('2026-12-03T03:04:00Z', new Date())).toBe(181);
  });
  it('is stale at 181 and not at 180, and stale at 180 min 1 s', () => {
    expect(isStaleReading('2026-12-03T03:05:00Z', new Date())).toBe(false);
    expect(isStaleReading('2026-12-03T03:04:59Z', new Date())).toBe(true);
    expect(isStaleReading('2026-12-03T03:04:00Z', new Date())).toBe(true);
  });
  it('reads a stamp within the 5-minute skew as 0 minutes and refuses one beyond it', () => {
    expect(readingAgeMinutes('2026-12-03T06:10:00Z', new Date())).toBe(0);
    expect(() => readingAgeMinutes('2026-12-03T06:10:01Z', new Date())).toThrow('unexpected format');
    expect(() => readingAgeMinutes('2026-12-03T09:00:00Z', new Date())).toThrow('unexpected format');
    expect(() => isStaleReading('2026-12-03T09:00:00Z', new Date())).toThrow('unexpected format');
  });
  it('does not read "0" as a time', () => {
    expect(() => readingAgeMinutes('0', new Date())).toThrow('unexpected format');
  });
  it('throws on an unparsable stamp rather than returning NaN', () => {
    expect(() => readingAgeMinutes('nope', new Date())).toThrow('unexpected format');
    expect(() => readingAgeMinutes('2026-12-03T03:05:00Z', new Date(Number.NaN))).toThrow('unexpected format');
  });
});
