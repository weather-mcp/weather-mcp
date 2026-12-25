import { readFileSync } from 'node:fs';
import { DateTime, Settings } from 'luxon';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ECCC_DEFAULT_RADIUS_KM,
  ECCC_MAX_RADIUS_KM,
  ECCC_READING_FAN_OUT,
  ECCC_STALE_MINUTES,
  ECCC_STATION_LIST_LIMIT,
  ECCC_STATION_PROPERTIES,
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
    expect(ECCC_MAX_RADIUS_KM).toBe(500);
    expect(ECCC_STATION_LIST_LIMIT).toBe(10_000);
    expect([...ECCC_STATION_PROPERTIES]).toEqual(['STATION_NUMBER', 'STATION_NAME', 'PROV_TERR_STATE_LOC', 'REAL_TIME']);
    expect(ECCC_READING_FAN_OUT).toBe(4);
    expect(ECCC_STALE_MINUTES).toBe(180);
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
  it('flags a list the upstream says is larger and keeps none of it (G8)', () => {
    const body = { numberMatched: 130, features: [stationFeature('A', -114, 51)] };
    expect(parseEcccStations(body)).toEqual({ stations: [], truncated: true });
  });
  it('flags an over-limit list and keeps none of it (G8)', () => {
    const features = Array.from({ length: ECCC_STATION_LIST_LIMIT + 1 }, (_, i) => stationFeature(`S${i}`, -114, 51));
    expect(parseEcccStations({ numberMatched: features.length, features })).toEqual({ stations: [], truncated: true });
  });
  it('still throws on an incomplete list with zero well-formed rows (G8: the structure is checked first)', () => {
    expect(() => parseEcccStations({ numberMatched: 130, features: [null, 5] })).toThrow('unexpected format');
  });
  it('parses the live national capture (trimmed, numeric REAL_TIME) as complete (positive control, G47, G206)', () => {
    const body = JSON.parse(readFileSync(new URL('../fixtures/eccc-stations-national.json', import.meta.url), 'utf8')) as unknown;
    const list = parseEcccStations(body);
    expect(list.truncated).toBe(false);
    expect(list.stations).toHaveLength(400);
    expect(list.stations.find((s) => s.stationNumber === '02HC024')?.name).toBe('DON RIVER AT TODMORDEN');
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

describe('parseEcccStations: unreadable rows', () => {
  const good = [stationFeature('A', -114, 51), stationFeature('C', -114, 52, { REAL_TIME: 1 })];
  const notRealTime = [stationFeature('B', -114, 51, { REAL_TIME: '0' }), stationFeature('G', -114, 51, { REAL_TIME: 0 })];

  it.each([
    ['null', null],
    ['no station number', stationFeature('  ', -114, 51)],
    ['latitude 95', stationFeature('E', -114, 95)],
    ['REAL_TIME true', stationFeature('D', -114, 51, { REAL_TIME: true })],
    ['no geometry', { properties: { STATION_NUMBER: 'F', REAL_TIME: 1 } }]
  ])('counts one unreadable row and keeps the good ones: %s', (_label, bad) => {
    const list = parseEcccStations({ features: [good[0], bad, good[1]] });
    expect(list.unreadableRows).toBe(1);
    expect(list.stations.map((s) => s.stationNumber)).toEqual(['A', 'C']);
    expect(list.truncated).toBe(false);
  });
  it('counts three mixed unreadable rows, and no row that is only not real-time', () => {
    const features = [
      null,
      ...good,
      stationFeature('E', -114, 95),
      ...notRealTime,
      stationFeature('D', -114, 51, { REAL_TIME: true })
    ];
    expect(parseEcccStations({ numberMatched: features.length, features }).unreadableRows).toBe(3);
  });
  it('has no count on a clean list, not-real-time rows included', () => {
    expect(parseEcccStations({ features: [...good, ...notRealTime] })).not.toHaveProperty('unreadableRows');
    expect(parseEcccStations({ features: [] })).not.toHaveProperty('unreadableRows');
  });
  it.each([
    { name: 'two counted, one station twice', numberMatched: 2, rows: ['A', 'A'], missing: 1, kept: 2 },
    { name: 'three rows, two counted, two stations', numberMatched: 2, rows: ['A', 'A', 'B'], missing: undefined, kept: 3 },
    { name: 'three counted, a repeat and an unreadable row', numberMatched: 3, rows: ['A', 'A', null], missing: 2, kept: 2 },
    { name: 'no count, one station twice', numberMatched: undefined, rows: ['A', 'A'], missing: undefined, kept: 2 },
    { name: 'a count that is a text', numberMatched: '2', rows: ['A', 'A'], missing: undefined, kept: 2 },
    { name: 'a count of 0 with rows', numberMatched: 0, rows: ['A', null], missing: 1, kept: 1 }
  ])('counts a station that the list counts but does not give: $name', ({ numberMatched, rows, missing, kept }) => {
    const features = rows.map((n) => (n === null ? null : stationFeature(n, -114, 51)));
    const list = parseEcccStations({ numberMatched, features });
    expect(list.unreadableRows).toBe(missing);
    expect('unreadableRows' in list).toBe(missing !== undefined);
    expect(list.truncated).toBe(false);
    expect(list.stations).toHaveLength(kept);
  });
  it('does not call a station missing that is only not real-time', () => {
    const list = parseEcccStations({ numberMatched: 2, features: [good[0], notRealTime[0]] });
    expect(list).not.toHaveProperty('unreadableRows');
    expect(list.stations.map((s) => s.stationNumber)).toEqual(['A']);
  });
  it('has no count on an incomplete list', () => {
    const list = parseEcccStations({ numberMatched: 130, features: [...good, null] });
    expect(list.truncated).toBe(true);
    expect(list).not.toHaveProperty('unreadableRows');
  });
});

describe('parseEcccStations: a page that says it is not the whole list', () => {
  const rows = [stationFeature('A', -114, 51), stationFeature('C', -114, 52)];
  const next = { rel: 'next', href: 'https://example.test/items?offset=5' };
  const PARTIAL = { stations: [], truncated: true };

  // `numberMatched` equals the rows throughout, so it is never the sign under test.
  it('is incomplete with a next link, with rows and on an empty page', () => {
    expect(parseEcccStations({ numberMatched: 2, features: rows, links: [{ rel: 'self' }, next] })).toEqual(PARTIAL);
    expect(parseEcccStations({ numberMatched: 0, features: [], links: [next] })).toEqual(PARTIAL);
    expect(parseEcccStations({ features: [], links: [null, next] })).toEqual(PARTIAL);
  });

  it('is incomplete when numberReturned is above the rows received', () => {
    expect(parseEcccStations({ numberMatched: 2, numberReturned: 3, features: rows })).toEqual(PARTIAL);
    expect(parseEcccStations({ numberMatched: 0, numberReturned: 1, features: [] })).toEqual(PARTIAL);
  });

  it.each([
    ['a prev link', { links: [{ rel: 'prev' }] }],
    ['rel as an array', { links: [{ rel: ['next'] }] }],
    ['rel in capitals', { links: [{ rel: 'NEXT' }] }],
    ['next in the title', { links: [{ rel: 'self', title: 'next' }] }],
    ['links as an object', { links: { rel: 'next' } }],
    ['links as a string', { links: 'next' }],
    ['links holding null', { links: [null] }],
    ['numberReturned equal to the rows', { numberReturned: 2 }],
    ['numberReturned below the rows', { numberReturned: 1 }],
    ['numberReturned as a string', { numberReturned: '9' }],
    ['numberReturned NaN', { numberReturned: Number.NaN }],
    ['numberReturned infinite', { numberReturned: Number.POSITIVE_INFINITY }],
    ['numberReturned null', { numberReturned: null }]
  ])('is complete with %s', (_label, extra) => {
    const list = parseEcccStations({ numberMatched: 2, features: rows, ...extra });
    expect(list.truncated).toBe(false);
    expect(list.stations.map((s) => s.stationNumber)).toEqual(['A', 'C']);
  });

  it('never reads the link target', () => {
    const link = Object.defineProperty({ rel: 'next' }, 'href', {
      enumerable: true,
      get: () => { throw new Error('href was read'); }
    });
    expect(parseEcccStations({ numberMatched: 2, features: rows, links: [link] })).toEqual(PARTIAL);
  });

  it('still throws first on a contradicted empty page and on a page of unreadable rows', () => {
    expect(() => parseEcccStations({ numberMatched: 5, features: [], links: [next] })).toThrow('unexpected format');
    expect(() => parseEcccStations({ numberMatched: 2, features: [null, 5], links: [next] })).toThrow('unexpected format');
  });

  it('leaves a reading page alone: one row and a next link is its normal shape', () => {
    const page = {
      numberMatched: 900,
      numberReturned: 1,
      links: [next],
      features: [{ properties: { STATION_NUMBER: 'X', DATETIME: '2026-12-03T03:05:00Z', LEVEL: 1.5, DISCHARGE: null } }]
    };
    expect(parseEcccLatestReading(page, 'X')?.level).toBe(1.5);
    expect(parseEcccLatestReading({ numberMatched: 0, numberReturned: 1, features: [], links: [next] }, 'X')).toBeNull();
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
  it('breaks a tie by code unit, not by the language of the computer', () => {
    const r = selectNearestStations([st('a1', 51.1, -114.0), st('B1', 51.1, -114.0)], 51.05, -114.0, 25, 10);
    expect(r.stations.map((s) => s.stationNumber)).toEqual(['B1', 'a1']);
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

  describe('a station number that repeats', () => {
    const pick = (rows: EcccStation[], max: number) => {
      const r = selectNearestStations(rows, 51, -114, 25, max);
      return { listed: r.stations.map((s) => [s.stationNumber, s.longitude]), count: r.inRadiusCount };
    };

    it('is one station at its nearest row, whichever row comes first', () => {
      const farther = st('A', 51.05, -114.2);
      const nearer = st('A', 51.05, -114.1);
      expect(pick([farther, nearer], 5)).toEqual({ listed: [['A', -114.1]], count: 1 });
      expect(pick([nearer, farther], 5)).toEqual({ listed: [['A', -114.1]], count: 1 });
    });
    it('is one station when one row is outside the radius', () => {
      expect(pick([st('A', 51.05, -115), st('A', 51.05, -114.1)], 5)).toEqual({ listed: [['A', -114.1]], count: 1 });
    });
    it('counts once when max trims the list', () => {
      const rows = [st('A', 51.05, -114.2), st('A', 51.05, -114.1), st('B', 51.05, -114.25)];
      expect(pick(rows, 1)).toEqual({ listed: [['A', -114.1]], count: 2 });
    });
    it('does not use up a place in the list', () => {
      const rows = [st('A', 51, -114.01), st('A', 51, -114.02), st('A', 51, -114.03)];
      const others = ['B', 'C', 'D', 'E', 'F'].map((n, i) => st(n, 51, -114.1 - i * 0.01));
      const r = pick([...rows, ...others], 5);
      expect(r.listed.map(([n]) => n)).toEqual(['A', 'B', 'C', 'D', 'E']);
      expect(r.count).toBe(6);
    });
    it('leaves two numbers at one position apart', () => {
      expect(pick([st('B', 51.05, -114.1), st('A', 51.05, -114.1)], 5)).toEqual({
        listed: [['A', -114.1], ['B', -114.1]],
        count: 2
      });
    });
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

describe('reading times: an offset and a real date are required', () => {
  const page = (...stamps: string[]): unknown => ({
    features: stamps.map((stamp, i) => ({ properties: { STATION_NUMBER: 'X', DATETIME: stamp, LEVEL: i + 1 } }))
  });
  const originalZone = process.env.TZ;
  afterEach(() => {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
    Settings.resetCaches();
  });

  it.each([
    ['no offset', '2026-12-03T15:55:00'],
    ['no offset and no seconds', '2026-12-03T15:55'],
    ['30 February', '2026-02-30T10:00:00Z'],
    ['31 November', '2026-11-31T10:00:00Z'],
    ['hour 24', '2026-12-03T24:00:00Z'],
    ['hour 25', '2026-12-03T25:00:00Z'],
    ['text after the offset', '2026-12-03T15:55:00Z x']
  ])('refuses %s', (_label, stamp) => {
    expect(() => parseEcccLatestReading(page(stamp), 'X')).toThrow('unexpected format');
    // A clock near the date, so that only the stamp itself can be the reason.
    const clock = new Date(Date.parse(`${stamp.slice(0, 7)}-28T00:00:00Z`) + 10 * 86_400_000);
    expect(() => readingAgeMinutes(stamp, clock)).toThrow('unexpected format');
    expect(() => isStaleReading(stamp, clock)).toThrow('unexpected format');
  });

  it.each([
    ['an offset', '2026-12-03T16:55:00+01:00'],
    ['an offset with no colon', '2026-12-03T16:55:00+0100'],
    ['an offset, no colon and no seconds', '2026-12-03T10:55-0500'],
    ['Z with no seconds', '2026-12-03T15:55Z'],
    ['a fraction', '2026-12-03T15:55:00.250Z']
  ])('accepts %s', (_label, stamp) => {
    expect(parseEcccLatestReading(page(stamp), 'X')?.observedAt).toBe(stamp);
    expect(readingAgeMinutes(stamp, new Date('2026-12-03T16:00:30Z'))).toBe(5);
  });

  it.each([
    ['America/New_York', 2],
    ['Asia/Tokyo', 3]
  ])('picks the good older row over a row with no offset, with the process in %s', (zone, hostDay) => {
    process.env.TZ = zone;
    Settings.resetCaches();
    // Proves that the switch of zone took effect.
    expect(DateTime.fromJSDate(new Date('2026-12-03T02:00:00Z')).day).toBe(hostDay);
    expect(new Date('2026-12-03T00:00').getTime()).not.toBe(Date.parse('2026-12-03T00:00Z'));

    const reading = parseEcccLatestReading(page('2026-12-03T23:00:00', '2026-12-03T03:00:00Z', '2026-02-30T10:00:00Z'), 'X');
    expect(reading?.observedAt).toBe('2026-12-03T03:00:00Z');
    expect(reading?.level).toBe(2);
    expect(readingAgeMinutes('2026-12-03T03:00:00Z', new Date('2026-12-03T04:00:00Z'))).toBe(60);
    expect(() => parseEcccLatestReading(page('2026-12-03T23:00:00'), 'X')).toThrow('unexpected format');
  });
});
