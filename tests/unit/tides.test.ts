import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { calculateDistance } from '../../src/utils/distance.js';
import {
  COOPS_DATUM_ERROR_PATTERN,
  COOPS_INDEX_MAX_ROWS,
  COOPS_MAX_RESPONSE_BYTES,
  OBSERVED_COVERAGE_LINE,
  OBSERVED_SECTION_HEADING,
  OBSERVED_SECTION_INTRO,
  PART_FAILURE_LINES,
  PREDICTIONS_MAX,
  TIDE_CAP_KM,
  TIDE_WINDOW_HOURS,
  WATER_LEVEL_MAX_AGE_HOURS,
  WATER_LEVEL_MAX_ROWS,
  classifyCoopsBody,
  datumForStation,
  formatHeight,
  formatNoRecentReadingBlock,
  formatObservedSection,
  formatPartFailureBlock,
  formatTideLines,
  formatWaterLevelLines,
  nearestWithin,
  parseCoopsGmt,
  parseCoopsNumber,
  parseStationIndex,
  type CoopsStationRow,
  type NearestStation,
  type TidePrediction,
  type WaterLevelReading,
} from '../../src/utils/tides.js';

// Frozen clock anchored just after the newest fixture instant (2026-11-29 04:42Z) (G67).
const NOW = Date.UTC(2026, 10, 29, 4, 45);
const HOUR = 3600 * 1000;

const BOSTON_ROW = { id: '8443970', name: 'Boston', lat: 42.3539, lng: -71.0503, state: 'MA', greatlakes: false, tidal: true };

function row(over: Partial<CoopsStationRow> = {}): CoopsStationRow {
  return { id: '8443970', name: 'Boston', lat: 42.3539, lng: -71.0503, greatlakes: false, ...over };
}
function near(over: Partial<CoopsStationRow> = {}, distanceKm = 1.2, bearing = 45): NearestStation {
  return { station: row(over), distanceKm, bearing };
}
/** A point `km` due north of (42, -71), by latitude degrees (111.19 km per degree). */
function northOf(km: number): number {
  return 42 + km / 111.19489;
}
/** Collapse any ICU whitespace so a U+202F cannot hide in an expectation (G75). */
function flat(s: string): string {
  return s.replace(/[  ]/g, ' ');
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('exported constants are pinned to literals (G160)', () => {
  it('holds the design values', () => {
    expect(TIDE_CAP_KM).toBe(25);
    expect(COOPS_INDEX_MAX_ROWS).toBe(20000);
    expect(PREDICTIONS_MAX).toBe(200);
    expect(WATER_LEVEL_MAX_ROWS).toBe(2000);
    expect(COOPS_MAX_RESPONSE_BYTES).toBe(16777216);
    expect(WATER_LEVEL_MAX_AGE_HOURS).toBe(3);
    expect(TIDE_WINDOW_HOURS).toBe(48);
  });
});

describe('parseStationIndex', () => {
  it('throws when a non-empty array has no usable row (filtered-to-empty is not verified-empty, codex-B1)', () => {
    expect(() =>
      parseStationIndex({ stations: [{ id: 7, lat: 'x', lng: null }, { name: 'no id' }] })
    ).toThrow('CO-OPS station index was not in the expected shape');
    // A genuinely empty list stays a valid empty index.
    expect(parseStationIndex({ stations: [] })).toEqual({ stations: [], trimmed: false });
  });

  it('parses real-shaped rows by field name', () => {
    const { stations, trimmed } = parseStationIndex({
      count: 2,
      units: null,
      self: null,
      stations: [
        BOSTON_ROW,
        { id: '9087044', name: 'Calumet Harbor', lat: 41.7283, lng: -87.5381, state: 'IL', greatlakes: true },
        { id: '9410230', name: 'La Jolla', lat: 32.8669, lng: -117.2571, type: 'R', reference_id: '' },
      ],
    });
    expect(trimmed).toBe(false);
    expect(stations).toHaveLength(3);
    expect(stations[0]).toEqual({ id: '8443970', name: 'Boston', lat: 42.3539, lng: -71.0503, greatlakes: false });
    expect(stations[1].greatlakes).toBe(true);
    expect(stations[2].type).toBe('R');
    expect(stations[2].greatlakes).toBe(false);
  });

  it('skips rows with a string lat/lng, a non-finite coordinate, a missing or non-string id, or a non-object', () => {
    const { stations } = parseStationIndex({
      stations: [
        { id: '1', name: 'a', lat: '42.3', lng: -71 },
        { id: '2', name: 'b', lat: 42.3, lng: '-71' },
        { id: '3', name: 'c', lat: null, lng: -71 },
        { id: '4', name: 'd', lat: 95, lng: -71 },
        { id: '5', name: 'e', lat: 42, lng: -190 },
        { name: 'f', lat: 42, lng: -71 },
        { id: 8443970, name: 'g', lat: 42, lng: -71 },
        { id: '', name: 'h', lat: 42, lng: -71 },
        null,
        'row',
        [1, 2],
        { id: '9', name: 'kept', lat: 42, lng: -71 },
      ],
    });
    expect(stations.map((s) => s.id)).toEqual(['9']);
  });

  it('keeps a row with no name (name is empty)', () => {
    const { stations } = parseStationIndex({ stations: [{ id: '7', lat: 1, lng: 2 }] });
    expect(stations).toEqual([{ id: '7', name: '', lat: 1, lng: 2, greatlakes: false }]);
  });

  it('treats greatlakes as true only for boolean true', () => {
    const { stations } = parseStationIndex({
      stations: [
        { id: '1', lat: 1, lng: 2, greatlakes: 'true' },
        { id: '2', lat: 1, lng: 2, greatlakes: 1 },
      ],
    });
    expect(stations.every((s) => s.greatlakes === false)).toBe(true);
  });

  it.each([
    ['empty string (axios empty body, G111)', ''],
    ['null', null],
    ['undefined', undefined],
    ['empty object', {}],
    ['an HTML page', '<html></html>'],
    ['an array', []],
    ['stations is an object', { stations: {} }],
    ['stations is a string', { stations: '' }],
    ['stations is null', { stations: null }],
    ['a gateway object', { message: 'Forbidden' }],
  ])('throws on %s', (_label, body) => {
    expect(() => parseStationIndex(body)).toThrow('CO-OPS station index was not in the expected shape');
  });

  it('returns an empty index for an empty array', () => {
    expect(parseStationIndex({ stations: [] })).toEqual({ stations: [], trimmed: false });
  });

  it('is not trimmed at exactly the cap and trimmed at cap + 1 (G8)', () => {
    const make = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i), lat: 1, lng: 2 }));
    const atCap = parseStationIndex({ stations: make(20000) });
    expect(atCap.trimmed).toBe(false);
    expect(atCap.stations).toHaveLength(20000);
    const over = parseStationIndex({ stations: make(20001) });
    expect(over.trimmed).toBe(true);
    expect(over.stations).toHaveLength(20000);
    expect(over.stations[19999].id).toBe('19999');
  });
});

describe('nearestWithin', () => {
  const at = (id: string, km: number): CoopsStationRow => row({ id, name: id, lat: northOf(km), lng: -71 });

  it('chooses a station at 24.9 km', () => {
    const r = nearestWithin([at('a', 24.9)], 42, -71, 25);
    expect(r?.station.id).toBe('a');
    expect(r?.distanceKm).toBeCloseTo(24.9, 1);
  });

  it('refuses a station at 25.1 km', () => {
    expect(nearestWithin([at('a', 25.1)], 42, -71, 25)).toBeNull();
  });

  it('treats the cap as inclusive: a station exactly at the cap distance is chosen', () => {
    const s = at('edge', 12.3);
    const d = calculateDistance(42, -71, s.lat, s.lng);
    expect(nearestWithin([s], 42, -71, d)?.station.id).toBe('edge');
    expect(nearestWithin([s], 42, -71, d - 1e-9)).toBeNull();
  });

  it('returns null on an empty list', () => {
    expect(nearestWithin([], 42, -71, 25)).toBeNull();
  });

  it('picks the nearest of several, in any list order', () => {
    const list = [at('far', 20), at('near', 3), at('mid', 10)];
    expect(nearestWithin(list, 42, -71, 25)?.station.id).toBe('near');
    expect(nearestWithin([...list].reverse(), 42, -71, 25)?.station.id).toBe('near');
  });

  it('breaks an exact tie by id, whatever the list order', () => {
    const a = row({ id: 'b-2', lat: 42.1, lng: -71 });
    const b = row({ id: 'a-1', lat: 42.1, lng: -71 });
    expect(nearestWithin([a, b], 42, -71, 25)?.station.id).toBe('a-1');
    expect(nearestWithin([b, a], 42, -71, 25)?.station.id).toBe('a-1');
  });

  it('reports a bearing in degrees from the point to the station', () => {
    const north = nearestWithin([at('n', 5)], 42, -71, 25);
    expect(north?.bearing).toBeCloseTo(0, 0);
    const east = nearestWithin([row({ lat: 42, lng: -70.9 })], 42, -71, 25);
    expect(east?.bearing).toBeGreaterThan(85);
    expect(east?.bearing).toBeLessThan(95);
  });
});

describe('datumForStation', () => {
  it('uses LWD only for a Great Lakes station', () => {
    expect(datumForStation({ greatlakes: true })).toBe('LWD');
    expect(datumForStation({ greatlakes: false })).toBe('MLLW');
  });
});

describe('parseCoopsNumber', () => {
  it('parses finite numeric strings', () => {
    expect(parseCoopsNumber('4.529')).toBe(4.529);
    expect(parseCoopsNumber('-0.3')).toBe(-0.3);
    expect(parseCoopsNumber('0')).toBe(0);
    expect(parseCoopsNumber(' 2.5 ')).toBe(2.5);
  });
  it.each([[''], ['  '], ['NaN'], ['Infinity'], ['abc'], [null], [undefined], [4.5], [{}]])('refuses %j', (v) => {
    expect(parseCoopsNumber(v)).toBeUndefined();
  });
});

describe('parseCoopsGmt (G162)', () => {
  it('reads the wall clock as UTC', () => {
    expect(parseCoopsGmt('2026-11-29 04:38')).toBe(Date.UTC(2026, 10, 29, 4, 38));
  });

  it('is independent of the process zone', () => {
    const had = Object.prototype.hasOwnProperty.call(process.env, 'TZ');
    const before = process.env.TZ;
    try {
      process.env.TZ = 'America/New_York';
      // Sentinel: proves the zone switch took effect, so the rows below are not vacuous.
      expect(new Date('2024-03-05').getDate()).toBe(4);
      expect(parseCoopsGmt('2024-03-05 00:00')).toBe(Date.UTC(2024, 2, 5, 0, 0));
      expect(parseCoopsGmt('2024-03-10 02:30')).toBe(Date.UTC(2024, 2, 10, 2, 30));
      process.env.TZ = 'Pacific/Auckland';
      expect(parseCoopsGmt('2024-03-05 00:00')).toBe(Date.UTC(2024, 2, 5, 0, 0));
    } finally {
      if (had) process.env.TZ = before;
      else delete process.env.TZ;
    }
  });

  it.each([
    ['2026-11-29T04:38'],
    ['2026-11-29 04:38:00'],
    ['2026-11-29'],
    ['2026-13-29 04:38'],
    ['2026-02-30 04:38'],
    ['2026-11-29 25:00'],
    ['2026-11-29 04:60'],
    [''],
    [null],
    [20261129],
  ])('refuses %j', (v) => {
    expect(parseCoopsGmt(v)).toBeUndefined();
  });
});

describe('classifyCoopsBody', () => {
  it('classifies a predictions body as data, sorted, by field name', () => {
    const r = classifyCoopsBody({
      predictions: [
        { t: '2026-11-29 10:50', v: '0.312', type: 'L' },
        { t: '2026-11-29 04:38', v: '4.529', type: 'H' },
      ],
    });
    expect(r).toEqual({
      kind: 'data',
      product: 'predictions',
      predictions: [
        { timeMs: Date.UTC(2026, 10, 29, 4, 38), feet: 4.529, kind: 'H' },
        { timeMs: Date.UTC(2026, 10, 29, 10, 50), feet: 0.312, kind: 'L' },
      ],
    });
  });

  it('classifies a water-level body as data and keeps the quality flag', () => {
    const r = classifyCoopsBody({
      metadata: { id: '8518750', name: 'The Battery', lat: '40.7006', lon: '-74.0142' },
      data: [{ t: '2026-11-29 04:42', v: '4.262', s: '0.016', f: '1,0,0,0', q: 'p' }],
    });
    expect(r).toEqual({
      kind: 'data',
      product: 'water_level',
      readings: [{ timeMs: Date.UTC(2026, 10, 29, 4, 42), feet: 4.262, quality: 'p' }],
    });
  });

  it('treats an empty predictions array as honest empty data', () => {
    expect(classifyCoopsBody({ predictions: [] })).toEqual({ kind: 'data', product: 'predictions', predictions: [] });
  });

  it('skips unusable entries and keeps the usable ones', () => {
    const r = classifyCoopsBody({
      predictions: [
        { t: 'bad', v: '1.0', type: 'H' },
        { t: '2026-11-29 04:38', v: '', type: 'H' },
        { t: '2026-11-29 05:38', v: '2.0', type: 'X' },
        null,
        { t: '2026-11-29 06:38', v: '3.0', type: 'H' },
      ],
    });
    expect(r.kind).toBe('data');
    expect(r.kind === 'data' && r.product === 'predictions' && r.predictions).toHaveLength(1);
  });

  it('is unusable when a non-empty array has no usable entry', () => {
    expect(classifyCoopsBody({ predictions: [{ t: 'x', v: 'y', type: 'H' }] })).toEqual({
      kind: 'unusable',
      reason: 'entries',
    });
    expect(classifyCoopsBody({ data: [{ t: '2026-11-29 04:42', v: 'NaN' }] })).toEqual({
      kind: 'unusable',
      reason: 'entries',
    });
  });

  it('is unusable (trimmed) one past each cap (predictions 200, water level 2000) and data at exactly the cap', () => {
    const make = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ t: '2026-11-29 04:38', v: String(i), type: 'H' }));
    expect(classifyCoopsBody({ predictions: make(200) }).kind).toBe('data');
    expect(classifyCoopsBody({ predictions: make(201) })).toEqual({ kind: 'unusable', reason: 'trimmed' });
    const reads = (n: number) => Array.from({ length: n }, () => ({ t: '2026-11-29 04:38', v: '1' }));
    expect(classifyCoopsBody({ data: reads(2000) }).kind).toBe('data');
    expect(classifyCoopsBody({ data: reads(2001) })).toEqual({ kind: 'unusable', reason: 'trimmed' });
  });

  it('classifies "No data was found" as no-data', () => {
    expect(
      classifyCoopsBody({
        error: { message: 'No data was found. This product may not be offered at this station at the requested time.' },
      })
    ).toEqual({ kind: 'no-data' });
  });

  it('classifies "No Predictions data was found" as no-data, not as a datum refusal', () => {
    expect(
      classifyCoopsBody({ error: { message: 'No Predictions data was found. Please make sure the Datum input is valid.' } })
    ).toEqual({ kind: 'no-data' });
  });

  it('classifies a datum refusal as datum-unavailable (object body)', () => {
    expect(classifyCoopsBody({ error: { message: 'There is no MLLW for the station: 9999999' } })).toEqual({
      kind: 'datum-unavailable',
    });
    expect(classifyCoopsBody({ error: { message: 'there is no lwd for the station: 1' } })).toEqual({
      kind: 'datum-unavailable',
    });
  });

  it('classifies the plain-text 400 datum answer as datum-unavailable', () => {
    expect(classifyCoopsBody(' The supported Datum values are: MSL, NAVD')).toEqual({ kind: 'datum-unavailable' });
  });

  it('other plain text and the empty string are unusable', () => {
    expect(classifyCoopsBody('<html>bad gateway</html>')).toEqual({ kind: 'unusable', reason: 'envelope' });
    expect(classifyCoopsBody('')).toEqual({ kind: 'unusable', reason: 'envelope' });
  });

  it('classifies any other error object as error', () => {
    expect(classifyCoopsBody({ error: { message: 'Wrong Begin Date: Date is invalid' } })).toEqual({ kind: 'error' });
    expect(classifyCoopsBody({ error: {} })).toEqual({ kind: 'error' });
    expect(classifyCoopsBody({ error: 'oops' })).toEqual({ kind: 'error' });
    expect(classifyCoopsBody({ error: null })).toEqual({ kind: 'error' });
  });

  it('never reads a 200 with an error object as data, even beside a data or predictions array', () => {
    const goodData = [{ t: '2026-11-29 04:42', v: '4.262', q: 'p' }];
    expect(classifyCoopsBody({ error: { message: 'No data was found.' }, data: goodData }).kind).toBe('no-data');
    expect(classifyCoopsBody({ error: { message: 'Server broke' }, data: goodData }).kind).toBe('error');
    expect(
      classifyCoopsBody({
        error: { message: 'Server broke' },
        predictions: [{ t: '2026-11-29 04:38', v: '4.5', type: 'H' }],
      }).kind
    ).toBe('error');
    expect(classifyCoopsBody({ error: { message: 'There is no MLLW for the station: 1' }, data: goodData }).kind).toBe(
      'datum-unavailable'
    );
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 7],
    ['an array', []],
    ['an empty object', {}],
    ['a gateway object', { message: 'Forbidden' }],
    ['predictions is a string', { predictions: '' }],
    ['data is an object', { data: {} }],
    ['metadata only', { metadata: { id: '1' } }],
  ])('is unusable (envelope) for %s', (_l, body) => {
    expect(classifyCoopsBody(body)).toEqual({ kind: 'unusable', reason: 'envelope' });
  });

  it('keeps the datum pattern matching both measured refusal texts', () => {
    expect(COOPS_DATUM_ERROR_PATTERN.test('There is no MLLW for the station: 9999999')).toBe(true);
    expect(COOPS_DATUM_ERROR_PATTERN.test(' The supported Datum values are: MSL, NAVD')).toBe(true);
    expect(COOPS_DATUM_ERROR_PATTERN.test('No Predictions data was found. Please make sure the Datum input is valid.')).toBe(
      false
    );
  });
});

describe('formatHeight', () => {
  it('renders feet to 1 dp and metres to 2 dp', () => {
    expect(formatHeight(4.529)).toBe('4.5 ft (1.38 m)');
    expect(formatHeight(0)).toBe('0.0 ft (0.00 m)');
    expect(formatHeight(2.585)).toBe('2.6 ft (0.79 m)');
  });
  it('renders negatives and never a negative zero', () => {
    expect(formatHeight(-1.2)).toBe('-1.2 ft (-0.37 m)');
    expect(formatHeight(-0.04)).toBe('0.0 ft (-0.01 m)');
    expect(formatHeight(-0.001)).toBe('0.0 ft (0.00 m)');
  });
});

describe('formatTideLines', () => {
  const p = (hoursFromNow: number, feet: number, kind: 'H' | 'L'): TidePrediction => ({
    timeMs: NOW + hoursFromNow * HOUR,
    feet,
    kind,
  });

  it('lists the window only: now inclusive, now + 48 h exclusive (frozen clock)', () => {
    const out = formatTideLines(
      near(),
      [p(-0.01, 9, 'H'), p(0, 4.5, 'H'), p(6, 0.3, 'L'), p(47.99, 4.4, 'H'), p(48, 8, 'L'), p(60, 7, 'H')],
      Date.now(),
      'America/New_York'
    );
    const items = out.split('\n').filter((l) => l.startsWith('- '));
    expect(items).toHaveLength(3);
    expect(items[0]).toContain('High');
    expect(items[0]).toContain('4.5 ft (1.37 m)');
    expect(items[1]).toContain('Low');
    expect(items[1]).toContain('0.3 ft (0.09 m)');
    expect(items[2]).toContain('4.4 ft');
    expect(out).not.toContain('9.0 ft');
    expect(out).not.toContain('8.0 ft');
  });

  it('sorts the window by time whatever the input order', () => {
    const out = formatTideLines(near(), [p(10, 4, 'H'), p(2, 1, 'L')], NOW, 'UTC');
    const items = out.split('\n').filter((l) => l.startsWith('- '));
    expect(items[0]).toContain('Low');
    expect(items[1]).toContain('High');
  });

  it('renders heading, station label, distance with bearing, datum and the unit pair', () => {
    const out = formatTideLines(near({}, 1.2, 45), [p(1, 4.529, 'H')], NOW, 'America/New_York');
    const lines = out.split('\n');
    expect(lines[0]).toBe('### Tide predictions');
    expect(lines[1]).toBe('**Station:** Boston (8443970), 1.2 km (0.7 mi) NE of this point');
    expect(lines[2]).toContain('MLLW (mean lower low water)');
    expect(lines[3]).toMatch(/^- High: .+, 4\.5 ft \(1\.38 m\)$/);
  });

  it('renders the no-recent-reading line when nothing falls in the window or the list is empty', () => {
    const expected = '### Tide predictions\nStation Boston (8443970) published no recent reading.';
    expect(formatTideLines(near(), [], NOW, 'UTC')).toBe(expected);
    expect(formatTideLines(near(), [p(-5, 1, 'L'), p(49, 1, 'H')], NOW, 'UTC')).toBe(expected);
  });

  it('labels the zone for America/Los_Angeles and Pacific/Honolulu, with whitespace around AM/PM matched by /\\s/ (G75)', () => {
    // 2026-11-29 04:38Z is 8:38 PM PST on Nov 28 and 6:38 PM HST on Nov 28.
    const t = Date.UTC(2026, 10, 29, 4, 38);
    const pred: TidePrediction[] = [{ timeMs: t, feet: 4.5, kind: 'H' }];
    const la = formatTideLines(near(), pred, t - HOUR, 'America/Los_Angeles');
    expect(la).toMatch(/Nov 28, 2026, 8:38\sPM PST/);
    const hi = formatTideLines(near(), pred, t - HOUR, 'Pacific/Honolulu');
    expect(hi).toMatch(/Nov 28, 2026, 6:38\sPM HST/);
  });

  it('uses the zone offset in force at each instant (daylight time)', () => {
    const t = Date.UTC(2026, 6, 1, 12, 0);
    const out = formatTideLines(near(), [{ timeMs: t, feet: 1, kind: 'L' }], t - HOUR, 'America/Los_Angeles');
    expect(out).toMatch(/Jul 1, 2026, 5:00\sAM PDT/);
  });

  it('falls back to the bare id when the station has no name', () => {
    const out = formatTideLines(near({ name: '' }), [p(1, 1, 'H')], NOW, 'UTC');
    expect(out).toContain('**Station:** 8443970, ');
  });
});

describe('formatWaterLevelLines', () => {
  const reading = (minutesAgo: number, feet = 4.262, quality?: string): WaterLevelReading => ({
    timeMs: NOW - minutesAgo * 60000,
    feet,
    ...(quality !== undefined ? { quality } : {}),
  });

  it('renders the latest reading with datum, time, age and the preliminary note', () => {
    const out = flat(formatWaterLevelLines(near(), [reading(3, 4.262, 'p')], 'MLLW', NOW, 'America/New_York'));
    const lines = out.split('\n');
    expect(lines[0]).toBe('### Water level now');
    expect(lines[1]).toBe('**Station:** Boston (8443970), 1.2 km (0.7 mi) NE of this point');
    expect(lines[2]).toBe('**Water level:** 4.3 ft (1.30 m) above MLLW (preliminary, not quality-controlled)');
    expect(lines[3]).toMatch(/^\*\*Observed:\*\* Nov 28, 2026, 11:42 PM EST \(3 minutes ago\)$/);
  });

  it('omits the preliminary note for verified or unflagged data', () => {
    expect(formatWaterLevelLines(near(), [reading(3, 4.262, 'v')], 'MLLW', NOW, 'UTC')).not.toContain('preliminary');
    expect(formatWaterLevelLines(near(), [reading(3)], 'MLLW', NOW, 'UTC')).not.toContain('preliminary');
  });

  it('names the low water datum for a Great Lakes station', () => {
    const out = formatWaterLevelLines(near({ greatlakes: true }), [reading(5, 2.585)], 'LWD', NOW, 'America/Chicago');
    expect(out).toContain('above LWD (low water datum)');
    expect(out).not.toContain('MLLW');
  });

  it('chooses the newest reading, not the last in the list', () => {
    const out = formatWaterLevelLines(near(), [reading(6, 1.0), reading(1, 9.0), reading(30, 5.0)], 'MLLW', NOW, 'UTC');
    expect(out).toContain('9.0 ft');
  });

  it('pins the 3 h boundary: 3 h exactly still renders, 3 h + 1 min is no recent reading', () => {
    const at3h = formatWaterLevelLines(near(), [reading(180)], 'MLLW', NOW, 'UTC');
    expect(at3h).toContain('**Water level:**');
    const past = formatWaterLevelLines(near(), [reading(181)], 'MLLW', NOW, 'UTC');
    expect(past).toBe('### Water level now\nStation Boston (8443970) published no recent reading.');
    const under = formatWaterLevelLines(near(), [reading(179)], 'MLLW', NOW, 'UTC');
    expect(under).toContain('**Water level:**');
  });

  it('renders no-recent-reading for an empty list', () => {
    expect(formatWaterLevelLines(near(), [], 'MLLW', NOW, 'UTC')).toBe(
      '### Water level now\nStation Boston (8443970) published no recent reading.'
    );
  });

  it('two different heights at the newest time are no recent reading, in both orders', () => {
    const rows = [reading(30, 5.0), reading(3, 1.2), reading(3, 9.9)];
    for (const list of [rows, [...rows].reverse()]) {
      expect(formatWaterLevelLines(near(), list, 'MLLW', NOW, 'UTC')).toBe(
        '### Water level now\nStation Boston (8443970) published no recent reading.'
      );
    }
  });

  it('two equal heights at the newest time show the height, and two heights at an older time do not matter', () => {
    const rows = [reading(30, 5.0), reading(30, 9.9), reading(3, 1.2), reading(3, 1.2)];
    for (const list of [rows, [...rows].reverse()]) {
      expect(formatWaterLevelLines(near(), list, 'MLLW', NOW, 'UTC')).toContain('**Water level:** 1.2 ft (0.37 m) above MLLW');
    }
  });

  it('refuses a reading stamped more than 5 minutes ahead and accepts one 5 minutes ahead', () => {
    expect(formatWaterLevelLines(near(), [reading(-6)], 'MLLW', NOW, 'UTC')).toContain('no recent reading');
    const edge = formatWaterLevelLines(near(), [reading(-5)], 'MLLW', NOW, 'UTC');
    expect(edge).toContain('**Water level:**');
    expect(edge).toContain('just now');
  });

  it('labels the zone for Pacific/Honolulu', () => {
    const out = formatWaterLevelLines(near(), [reading(10)], 'MLLW', NOW, 'Pacific/Honolulu');
    expect(out).toMatch(/Nov 28, 2026, 6:3\d\sPM HST/);
  });
});

describe('section and part copy (GD3)', () => {
  it('pins the section strings', () => {
    expect(OBSERVED_SECTION_HEADING).toBe('## 🌊 Observed Water Levels, Tides and Buoys');
    expect(OBSERVED_SECTION_INTRO).toBe('*Observed and preliminary data from NOAA CO-OPS and NDBC — not for navigation.*');
    expect(OBSERVED_COVERAGE_LINE).toBe(
      'No NOAA tide or water-level station lies within 25 km of this point, and no reporting NDBC buoy within 50 km. Observed water levels and buoys are US-centred (NOAA CO-OPS, NDBC).'
    );
    expect(PART_FAILURE_LINES).toEqual({
      tide: 'Tide predictions could not be retrieved.',
      waterLevel: 'The current water level could not be retrieved.',
      buoy: 'Buoy observations could not be retrieved.',
    });
  });

  it('renders failure and no-recent-reading blocks under the part heading', () => {
    expect(formatPartFailureBlock('tide')).toBe('### Tide predictions\nTide predictions could not be retrieved.');
    expect(formatPartFailureBlock('buoy')).toBe('### Buoy observation\nBuoy observations could not be retrieved.');
    expect(formatNoRecentReadingBlock('waterLevel', { id: '1', name: 'X' })).toBe(
      '### Water level now\nStation X (1) published no recent reading.'
    );
  });

  it('assembles the section: nothing, coverage only, or blocks', () => {
    expect(formatObservedSection([])).toBe('');
    expect(formatObservedSection([], true)).toBe(
      `${OBSERVED_SECTION_HEADING}\n${OBSERVED_SECTION_INTRO}\n\n${OBSERVED_COVERAGE_LINE}`
    );
    const out = formatObservedSection(['### Tide predictions\na', '### Buoy observation\nb']);
    expect(out).toBe(
      `${OBSERVED_SECTION_HEADING}\n${OBSERVED_SECTION_INTRO}\n\n### Tide predictions\na\n\n### Buoy observation\nb`
    );
    expect(out).not.toContain(OBSERVED_COVERAGE_LINE);
    // coverage is ignored when a part rendered: it would contradict the part
    expect(formatObservedSection(['### Tide predictions\na'], true)).not.toContain(OBSERVED_COVERAGE_LINE);
  });
});

describe('a long date=latest water-level answer (measured 2026-12-13: 719 rows)', () => {
  const START = Date.UTC(2026, 11, 10, 20, 0);
  const STATION = near();
  const stamp = (ms: number): string => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  /** 719 rows at 6-minute steps; the last row carries a value no other row has. */
  function rows(lastValue = '9.123'): Array<{ t: string; v: string; q: string }> {
    return Array.from({ length: 719 }, (_, i) => ({
      t: stamp(START + i * 6 * 60000),
      v: i === 718 ? lastValue : '2.000',
      q: 'p',
    }));
  }
  function render(list: Array<{ t: string; v: string; q: string }>, nowMs: number): string {
    const out = classifyCoopsBody({ data: list });
    if (out.kind !== 'data' || out.product !== 'water_level') throw new Error(`unexpected ${out.kind}`);
    return formatWaterLevelLines(STATION, out.readings, 'MLLW', nowMs, 'UTC', out.unusableAtMs);
  }
  const NOW_LONG = Date.UTC(2026, 11, 13, 19, 55);

  it('has the measured shape', () => {
    const list = rows();
    expect(list).toHaveLength(719);
    expect(list[718]?.t).toBe('2026-12-13 19:48');
  });

  it('shows the newest reading and its age of 7 minutes', () => {
    const out = flat(render(rows(), NOW_LONG));
    const lines = out.split('\n');
    expect(lines[2]).toBe('**Water level:** 9.1 ft (2.78 m) above MLLW (preliminary, not quality-controlled)');
    expect(lines[3]).toBe('**Observed:** Dec 13, 2026, 7:48 PM UTC (7 minutes ago)');
  });

  it('gives the same output in reverse order', () => {
    expect(render(rows().reverse(), NOW_LONG)).toBe(render(rows(), NOW_LONG));
  });

  it('a blank newest value gives the no-recent-reading block', () => {
    expect(render(rows(''), NOW_LONG)).toBe(formatNoRecentReadingBlock('waterLevel', STATION.station));
  });

  it('a newest row 3 h 1 min old gives the no-recent-reading block', () => {
    expect(render(rows(), Date.UTC(2026, 11, 13, 22, 49))).toBe(
      formatNoRecentReadingBlock('waterLevel', STATION.station)
    );
  });
});
