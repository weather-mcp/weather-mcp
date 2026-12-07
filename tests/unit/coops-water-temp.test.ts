import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calculateDistance } from '../../src/utils/distance.js';
import {
  COOPS_FUTURE_SKEW_MS,
  COOPS_INDEX_MAX_ROWS,
  COOPS_NO_DATA_PATTERN,
  TIDE_CAP_KM,
  WATER_LEVEL_MAX_AGE_HOURS,
} from '../../src/utils/tides.js';
import {
  WATER_TEMP_FAILURE_LINE,
  WATER_TEMP_INDEX_SHAPE_ERROR,
  WATER_TEMP_MAX_C,
  WATER_TEMP_MAX_ROWS,
  WATER_TEMP_MIN_C,
  WATER_TEMP_PART_HEADING,
  classifyWaterTempBody,
  formatWaterTempFailureBlock,
  formatWaterTempLines,
  formatWaterTempNoRecentBlock,
  nearestWaterTempStation,
  parseWaterTempStationIndex,
  selectWaterTempReading,
  waterTempIndexRefusal,
  type WaterTempReading,
  type WaterTempStationRow,
} from '../../src/utils/coopsWaterTemp.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/coops-water-temp/${name}`, import.meta.url), 'utf8'));

const NOW = Date.UTC(2026, 11, 7, 5, 0); // 2026-12-07 05:00 UTC
const HOUR = 3600000;

function row(over: Partial<WaterTempStationRow> & { id: string }): WaterTempStationRow {
  return { name: '', lat: 40, lng: -70, greatlakes: false, waterTempSensor: 'active', ...over };
}

function reading(over: Partial<WaterTempReading> = {}): WaterTempReading {
  return { timeMs: NOW - 10 * 60000, celsius: 20, flags: '0,0,0', ...over };
}

describe('constants', () => {
  it('pins the numeric constants to literals (G160)', () => {
    expect(WATER_TEMP_MAX_ROWS).toBe(2000);
    expect(WATER_TEMP_MIN_C).toBe(-5);
    expect(WATER_TEMP_MAX_C).toBe(50);
    expect(COOPS_INDEX_MAX_ROWS).toBe(20000);
    expect(TIDE_CAP_KM).toBe(25);
    expect(WATER_LEVEL_MAX_AGE_HOURS).toBe(3);
    expect(COOPS_FUTURE_SKEW_MS).toBe(300000);
    expect(COOPS_NO_DATA_PATTERN.test('No data was found. This product may not be offered')).toBe(true);
  });
});

describe('parseWaterTempStationIndex', () => {
  it('gives one state per sensor shape from the live capture', () => {
    const idx = parseWaterTempStationIndex(fixture('stations-expanded.json'));
    const state = Object.fromEntries(idx.stations.map((s) => [s.id, s.waterTempSensor]));
    expect(state).toEqual({
      '8723214': 'active',
      '9414863': 'active',
      '9414290': 'none', // status 0
      '9447130': 'none', // array without the sensor
      '9452534': 'none', // sensors: null
    });
    expect(idx.trimmed).toBe(false);
  });

  it('marks a row from the plain index (no sensors array) unknown', () => {
    const idx = parseWaterTempStationIndex(fixture('stations-plain.json'));
    expect(idx.stations.map((s) => [s.id, s.waterTempSensor])).toEqual([['1611400', 'unknown']]);
  });

  const withSensors = (sensors: unknown): unknown => ({
    stations: [{ id: 'x1', name: 'X', lat: 1, lng: 2, sensors }],
  });
  const stateOf = (sensors: unknown): string =>
    parseWaterTempStationIndex(withSensors(sensors)).stations[0]?.waterTempSensor ?? 'missing';

  it('counts only a numeric status 1 on the exact sensor name', () => {
    expect(stateOf({ sensors: [{ name: 'Water Temperature', status: '1' }] })).toBe('none');
    expect(stateOf({ sensors: [{ name: 'Air Temperature', status: 1 }] })).toBe('none');
    expect(stateOf({ sensors: [{ name: 'Water Temperature', status: 1 }] })).toBe('active');
  });

  it('is active when one of two water-temperature sensors is status 1', () => {
    expect(
      stateOf({
        sensors: [
          { name: 'Water Temperature', status: 0 },
          { name: 'Water Temperature', status: 1 },
        ],
      })
    ).toBe('active');
  });

  it('fails open for a missing block, a block with no sensors key, or a non-array value', () => {
    expect(stateOf(undefined)).toBe('unknown');
    expect(stateOf({ self: 'x' })).toBe('unknown');
    expect(stateOf({ sensors: 'nope' })).toBe('unknown');
    expect(stateOf({ sensors: null })).toBe('none');
    expect(stateOf({ sensors: [] })).toBe('none');
  });

  it('throws on an unusable envelope and on a non-empty list with no usable row', () => {
    const shape = 'CO-OPS station index was not in the expected shape';
    expect(() => parseWaterTempStationIndex('<html>')).toThrow(shape);
    expect(() => parseWaterTempStationIndex({})).toThrow(shape);
    expect(() => parseWaterTempStationIndex({ stations: [{ id: 'a' }] })).toThrow(shape);
  });

  it('refuses an error key, an empty list and a count that differs from the list (B1)', () => {
    const one = [{ id: 'a1', lat: 1, lng: 2 }];
    const cases: Array<[unknown, string]> = [
      [{ error: { message: 'station index unavailable' }, stations: [], count: 236 }, 'error'],
      [{ error: { message: 'x' }, stations: one, count: 1 }, 'error'],
      [{ error: null, stations: one }, 'error'],
      [{ stations: [] }, 'empty'],
      [{ stations: [], count: 0 }, 'empty'],
      [{ stations: one, count: 2 }, 'count'],
      [{ stations: one, count: 0 }, 'count'],
    ];
    for (const [body, reason] of cases) {
      expect(waterTempIndexRefusal(body)).toBe(reason);
      expect(() => parseWaterTempStationIndex(body)).toThrow(WATER_TEMP_INDEX_SHAPE_ERROR);
    }
    expect(WATER_TEMP_INDEX_SHAPE_ERROR).toBe('CO-OPS station index was not in the expected shape');
  });

  it('accepts a matching count, a missing count and a non-numeric count', () => {
    const one = [{ id: 'a1', lat: 1, lng: 2 }];
    for (const body of [{ stations: one, count: 1 }, { stations: one }, { stations: one, count: '2' }]) {
      expect(waterTempIndexRefusal(body)).toBeNull();
      expect(parseWaterTempStationIndex(body).stations.map((s) => s.id)).toEqual(['a1']);
    }
    expect(waterTempIndexRefusal('<html>')).toBeNull();
    expect(waterTempIndexRefusal({})).toBeNull();
    expect(waterTempIndexRefusal(fixture('stations-expanded.json'))).toBeNull();
  });

  it('returns trimmed past the row cap', () => {
    const stations = Array.from({ length: 20001 }, (_, i) => ({ id: `s${i}`, lat: 1, lng: 2 }));
    const idx = parseWaterTempStationIndex({ stations });
    expect(idx.trimmed).toBe(true);
    expect(idx.stations).toHaveLength(20000);
  });
});

describe('nearestWaterTempStation', () => {
  it('skips none rows even when nearest, and keeps unknown rows', () => {
    const rows = [
      row({ id: '1', lat: 40.0, lng: -70, waterTempSensor: 'none' }),
      row({ id: '2', lat: 40.05, lng: -70, waterTempSensor: 'active' }),
    ];
    expect(nearestWaterTempStation(rows, 40, -70)?.station.id).toBe('2');
    const unk = [row({ id: '3', lat: 40.0, lng: -70, waterTempSensor: 'unknown' }), rows[1] as WaterTempStationRow];
    expect(nearestWaterTempStation(unk, 40, -70)?.station.id).toBe('3');
  });

  it('picks the active Richmond over the nearer inactive San Francisco station', () => {
    const idx = parseWaterTempStationIndex(fixture('stations-expanded.json'));
    const near = nearestWaterTempStation(idx.stations, 37.806305, -122.46589);
    expect(near?.station.id).toBe('9414863');
  });

  it('is inclusive at the 25 km radius', () => {
    // Bisect the latitude whose distance is the largest value still <= 25 (literal), then probe either side.
    let lo = 40;
    let hi = 41;
    for (let i = 0; i < 100; i++) {
      const mid = (lo + hi) / 2;
      if (calculateDistance(40, -70, mid, -70) <= 25) lo = mid;
      else hi = mid;
    }
    expect(calculateDistance(40, -70, lo, -70)).toBeLessThanOrEqual(25);
    expect(nearestWaterTempStation([row({ id: 'in', lat: lo })], 40, -70)?.station.id).toBe('in');
    expect(nearestWaterTempStation([row({ id: 'out', lat: hi })], 40, -70)).toBeNull();
  });

  it('breaks a distance tie by the lower id', () => {
    const rows = [row({ id: 'b', lat: 40.1, lng: -70 }), row({ id: 'a', lat: 40.1, lng: -70 })];
    expect(nearestWaterTempStation(rows, 40, -70)?.station.id).toBe('a');
  });
});

describe('classifyWaterTempBody', () => {
  it('parses the Virginia Key capture to one 27.3 C reading', () => {
    const out = classifyWaterTempBody(fixture('latest-8723214.json'), '8723214');
    expect(out).toEqual({
      kind: 'data',
      readings: [{ timeMs: Date.UTC(2026, 11, 7, 3, 36), celsius: 27.3, flags: '0,0,0' }],
    });
  });

  it('reads the no-data error as no-data and any other error as error', () => {
    expect(classifyWaterTempBody({ error: { message: 'No data was found. This product may not be offered at this station' } }, 's')).toEqual({ kind: 'no-data' });
    expect(classifyWaterTempBody({ error: { message: 'Wrong Station ID' } }, 's')).toEqual({ kind: 'error' });
    expect(classifyWaterTempBody({ error: 'x' }, 's')).toEqual({ kind: 'error' });
  });

  it('never reads error beside a data array as data', () => {
    expect(classifyWaterTempBody({ error: { message: 'boom' }, data: [{ t: '2026-12-07 03:36', v: '1' }] }, 's')).toEqual({ kind: 'error' });
  });

  it('refuses a string, null, empty string, {} and a non-array data as envelope', () => {
    for (const body of ['No data was found', null, '', {}, { data: 'x' }, { data: { a: 1 } }]) {
      expect(classifyWaterTempBody(body, 's')).toEqual({ kind: 'unusable', reason: 'envelope' });
    }
  });

  it('refuses a mismatched metadata id and accepts a missing or non-string one', () => {
    const data = [{ t: '2026-12-07 03:36', v: '1.0', f: '0,0,0' }];
    expect(classifyWaterTempBody({ metadata: { id: '999' }, data }, '123')).toEqual({ kind: 'unusable', reason: 'station' });
    expect(classifyWaterTempBody({ metadata: { id: '123' }, data }, '123').kind).toBe('data');
    expect(classifyWaterTempBody({ data }, '123').kind).toBe('data');
    expect(classifyWaterTempBody({ metadata: { id: 123 }, data }, '123').kind).toBe('data');
    expect(classifyWaterTempBody({ metadata: {}, data }, '123').kind).toBe('data');
  });

  const rows = (n: number): unknown[] =>
    Array.from({ length: n }, (_, i) => ({ t: new Date(Date.UTC(2026, 11, 1) + i * 360000).toISOString().slice(0, 16).replace('T', ' '), v: '10.0', f: '0,0,0' }));

  it('parses 2000 rows and refuses 2001 as trimmed', () => {
    const ok = classifyWaterTempBody({ data: rows(2000) }, 's');
    expect(ok.kind === 'data' && ok.readings.length).toBe(2000);
    expect(classifyWaterTempBody({ data: rows(2001) }, 's')).toEqual({ kind: 'unusable', reason: 'trimmed' });
  });

  it('parses a 720-row six-minute series, oldest first', () => {
    const out = classifyWaterTempBody({ data: rows(720).reverse() }, 's');
    expect(out.kind).toBe('data');
    if (out.kind === 'data') {
      expect(out.readings).toHaveLength(720);
      expect(out.readings[0]?.timeMs).toBeLessThan(out.readings[719]?.timeMs ?? 0);
    }
  });

  it('refuses a non-empty array with no usable row and skips a bad stamp', () => {
    expect(classifyWaterTempBody({ data: [{ t: '2026-02-30 00:00', v: '1' }, { t: 'x', v: '1' }, { t: '2026-12-07 03:36', v: '' }, null] }, 's')).toEqual({ kind: 'unusable', reason: 'entries' });
    const out = classifyWaterTempBody({ data: [{ t: '2026-02-30 00:00', v: '1' }, { t: '2026-12-07 03:36', v: '2.5' }] }, 's');
    expect(out).toEqual({ kind: 'data', readings: [{ timeMs: Date.UTC(2026, 11, 7, 3, 36), celsius: 2.5 }] });
  });

  it('returns data with no readings for an empty array and drops a non-string f', () => {
    expect(classifyWaterTempBody({ data: [] }, 's')).toEqual({ kind: 'data', readings: [] });
    const out = classifyWaterTempBody({ data: [{ t: '2026-12-07 03:36', v: '2.5', f: 0 }] }, 's');
    expect(out.kind === 'data' && out.readings[0]).toEqual({ timeMs: Date.UTC(2026, 11, 7, 3, 36), celsius: 2.5 });
  });

  it('does not coerce a null value to 0', () => {
    expect(classifyWaterTempBody({ data: [{ t: '2026-12-07 03:36', v: null }] }, 's')).toEqual({ kind: 'unusable', reason: 'entries' });
  });
});

describe('selectWaterTempReading', () => {
  it('is empty-safe', () => {
    expect(selectWaterTempReading([], NOW)).toBeNull();
  });

  it('applies the 3 h age boundary inclusively', () => {
    expect(selectWaterTempReading([reading({ timeMs: NOW - 3 * HOUR })], NOW)).not.toBeNull();
    expect(selectWaterTempReading([reading({ timeMs: NOW - 3 * HOUR - 60000 })], NOW)).toBeNull();
    expect(selectWaterTempReading([reading({ timeMs: NOW - 3 * HOUR + 60000 })], NOW)).not.toBeNull();
  });

  it('applies the 5 min future skew inclusively', () => {
    expect(selectWaterTempReading([reading({ timeMs: NOW + 300000 })], NOW)).not.toBeNull();
    expect(selectWaterTempReading([reading({ timeMs: NOW + 360000 })], NOW)).toBeNull();
    expect(selectWaterTempReading([reading({ timeMs: NOW + 240000 })], NOW)).not.toBeNull();
  });

  it('applies the -5 and 50 C range inclusively', () => {
    expect(selectWaterTempReading([reading({ celsius: -5 })], NOW)).not.toBeNull();
    expect(selectWaterTempReading([reading({ celsius: -5.1 })], NOW)).toBeNull();
    expect(selectWaterTempReading([reading({ celsius: -4.9 })], NOW)).not.toBeNull();
    expect(selectWaterTempReading([reading({ celsius: 50 })], NOW)).not.toBeNull();
    expect(selectWaterTempReading([reading({ celsius: 50.1 })], NOW)).toBeNull();
    expect(selectWaterTempReading([reading({ celsius: 0 })], NOW)).not.toBeNull();
  });

  it('judges flags element by element', () => {
    const ok = (flags: string | undefined): boolean =>
      selectWaterTempReading([reading(flags === undefined ? { flags: undefined } : { flags })], NOW) !== null;
    expect(ok('0,0,0')).toBe(true);
    expect(ok('0')).toBe(true);
    expect(ok('0, 0,0')).toBe(true);
    expect(ok('0,1,0')).toBe(false);
    expect(ok('')).toBe(false);
    expect(ok('0,,0')).toBe(false);
    expect(ok(undefined)).toBe(false);
  });

  it('lets the newest reading govern: a flagged newest over a clean older gives null', () => {
    const older = reading({ timeMs: NOW - 60 * 60000 });
    const newer = reading({ timeMs: NOW - 5 * 60000, flags: '0,1,0' });
    expect(selectWaterTempReading([older, newer], NOW)).toBeNull();
    expect(selectWaterTempReading([newer, older], NOW)).toBeNull();
    expect(selectWaterTempReading([older, reading({ timeMs: NOW - 5 * 60000 })], NOW)?.timeMs).toBe(NOW - 5 * 60000);
  });

  it('refuses the newest instant when its rows disagree or any is flagged, in either order (M5)', () => {
    const t = NOW - 6 * 60000;
    const clean = reading({ timeMs: t, celsius: 26.9, flags: '0,0,0' });
    const flagged = reading({ timeMs: t, celsius: 26.9, flags: '0,1,0' });
    const other = reading({ timeMs: t, celsius: 27.0, flags: '0,0,0' });
    const older = reading({ timeMs: t - 6 * 60000, celsius: 26.5 });
    expect(selectWaterTempReading([clean, flagged], NOW)).toBeNull();
    expect(selectWaterTempReading([flagged, clean], NOW)).toBeNull();
    expect(selectWaterTempReading([older, clean, other], NOW)).toBeNull();
    expect(selectWaterTempReading([other, clean, older], NOW)).toBeNull();
    expect(selectWaterTempReading([clean, { ...flagged, celsius: 51 }], NOW)).toBeNull();
  });

  it('accepts an agreeing duplicate at the newest instant, in either order', () => {
    const t = NOW - 6 * 60000;
    const a = reading({ timeMs: t, celsius: 26.9, flags: '0,0,0' });
    const b = reading({ timeMs: t, celsius: 26.9, flags: '0, 0,0' });
    expect(selectWaterTempReading([a, b], NOW)?.celsius).toBe(26.9);
    expect(selectWaterTempReading([b, a], NOW)?.celsius).toBe(26.9);
    expect(selectWaterTempReading([reading({ timeMs: t - 60000, celsius: 30 }), a, b], NOW)?.timeMs).toBe(t);
  });
});

describe('copy', () => {
  let tz: string | undefined;
  beforeEach(() => {
    tz = process.env.TZ;
    process.env.TZ = 'America/New_York';
  });
  afterEach(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });

  const station = { id: '8723214', name: 'Virginia Key', lat: 25.7314, lng: -80.1618, greatlakes: false };
  const near = { station, distanceKm: 1.2, bearing: 45 };
  const now = Date.UTC(2026, 11, 7, 4, 6);

  it('renders the three lines in order, per line', () => {
    const out = formatWaterTempLines(near, { timeMs: Date.UTC(2026, 11, 7, 3, 36), celsius: 27.3, flags: '0,0,0' }, now, 'America/New_York').split('\n');
    expect(out).toHaveLength(4);
    expect(out[0]).toBe('### Water temperature');
    expect(out[1]).toBe('**Station:** Virginia Key (8723214), 1.2 km (0.7 mi) NE of this point');
    expect(out[2]).toBe('**Water temperature:** 81.1°F (27.3°C)');
    expect(out[3]).toMatch(/^\*\*Observed:\*\* .*EST.* \(.+\)$/);
    expect(out[3]).toContain('30 minutes');
  });

  it('renders the no-recent and failure blocks byte for byte', () => {
    expect(formatWaterTempNoRecentBlock(station)).toBe('### Water temperature\nStation Virginia Key (8723214) published no recent reading.');
    expect(formatWaterTempFailureBlock()).toBe('### Water temperature\nThe water temperature could not be retrieved.');
    expect(WATER_TEMP_PART_HEADING).toBe('### Water temperature');
    expect(WATER_TEMP_FAILURE_LINE).toBe('The water temperature could not be retrieved.');
  });

  it('keeps a multiline upstream name on the station line in both blocks', () => {
    const evil = { ...station, name: 'Key\n## Injected\r\n- x' };
    const lines = formatWaterTempLines({ ...near, station: evil }, reading(), NOW, 'UTC').split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toMatch(/^\*\*Station:\*\* Key ## Injected - x \(8723214\), /);
    const block = formatWaterTempNoRecentBlock(evil).split('\n');
    expect(block).toEqual(['### Water temperature', 'Station Key ## Injected - x (8723214) published no recent reading.']);
  });

  it('uses the station id when the name cleans to empty', () => {
    const blank = { ...station, name: '\n\t ' };
    expect(formatWaterTempNoRecentBlock(blank)).toBe('### Water temperature\nStation 8723214 published no recent reading.');
    expect(formatWaterTempLines({ ...near, station: blank }, reading(), NOW, 'UTC').split('\n')[1]).toMatch(/^\*\*Station:\*\* 8723214, /);
  });

  it('clamps a future reading age to zero minutes', () => {
    const out = formatWaterTempLines(near, reading({ timeMs: NOW + 60000 }), NOW, 'UTC');
    expect(out.split('\n')[3]).toMatch(/ \(just now\)$/);
  });
});
