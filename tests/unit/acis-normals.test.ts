import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  ACIS_NORMALS_MAX_ROWS,
  ACIS_NORMALS_MAX_STATIONS,
  ACIS_NORMALS_REQUEST_TIMEOUT_MS,
  buildNormalsBbox,
  formatAcisNormalsStationLine,
  isNoDataAnswer,
  normalsSlot,
  parseNormalsStationList,
  parseNormalsTable,
  selectNormalsStation,
  type AcisNormalsCandidate
} from '../../src/utils/acisNormals.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import { calculateDistance } from '../../src/utils/distance.js';

const readJson = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const multi = (): unknown => readJson('acis-multistn-boulder-normals.json');
const table2024 = (): unknown => readJson('acis-stndata-boulder-normals-2024.json');

function entry(sid: string, lon: number, lat: number, data: unknown[] = ['50', '30', '0.02']): unknown {
  return { meta: { ll: [lon, lat], sids: [sid], name: sid, elev: 100 }, data };
}
const cand = (sid: string, lat: number, lon: number): AcisNormalsCandidate => ({
  sid, name: sid, latitude: lat, longitude: lon
});

describe('buildNormalsBbox', () => {
  it('is west,south,east,north with a 0.25 deg latitude half-extent', () => {
    const [w, s, e, n] = buildNormalsBbox(40, -105).split(',').map(Number);
    expect(s).toBeCloseTo(39.75, 6);
    expect(n).toBeCloseTo(40.25, 6);
    expect(w).toBeCloseTo(-105 - 0.25 / Math.cos((40 * Math.PI) / 180), 6);
    expect(e).toBeCloseTo(-105 + 0.25 / Math.cos((40 * Math.PI) / 180), 6);
  });
  it('caps the longitude half-extent at 1 degree and clamps at the date line', () => {
    const [w, , e] = buildNormalsBbox(85, 179.5).split(',').map(Number);
    expect(e).toBe(180);
    expect(w).toBeCloseTo(178.5, 6);
    expect(buildNormalsBbox(40, -179.9).split(',')[0]).toBe('-180');
  });
});

describe('parseNormalsStationList', () => {
  it('keeps exactly the six temperature-qualifying Boulder stations', () => {
    const list = parseNormalsStationList(multi());
    expect(list.map(c => c.name).sort()).toEqual([
      'BOULDER', 'COAL CREEK CANYON', 'GROSS RESERVOIR', 'LONGMONT 2 ESE', 'NORTHGLENN', 'RALSTON RESERVOIR'
    ]);
    const boulder = list.find(c => c.name === 'BOULDER')!;
    expect(boulder).toEqual({
      sid: '050848 2', name: 'BOULDER', latitude: 39.99282, longitude: -105.26683, elevationFt: 5489
    });
  });

  it('selects BOULDER from a point beside it', () => {
    const sel = selectNormalsStation(parseNormalsStationList(multi()), 40.015, -105.27);
    expect(sel?.candidate.name).toBe('BOULDER');
    expect(sel?.distanceKm).toBeLessThan(3);
  });

  it('never chooses a precip-only station nearer than a qualifying one', () => {
    const list = parseNormalsStationList({
      data: [entry('NEAR', -105, 40, ['M', 'M', '0.02']), entry('FAR', -105, 40.1)]
    });
    expect(list.map(c => c.sid)).toEqual(['FAR']);
    expect(selectNormalsStation(list, 40, -105)?.candidate.sid).toBe('FAR');
  });

  it('prefers a threaded id, else the first', () => {
    const body = { data: [{ meta: { ll: [-105, 40], sids: ['A 1', 'BOUthr 9'], name: 'X' }, data: ['1', '2', 'M'] }] };
    expect(parseNormalsStationList(body)[0]!.sid).toBe('BOUthr 9');
  });

  it('throws on more than the station cap, and accepts exactly the cap', () => {
    const rows = (n: number): unknown[] => Array.from({ length: n }, (_, i) => entry(`S${i}`, -105, 40));
    expect(() => parseNormalsStationList({ data: rows(ACIS_NORMALS_MAX_STATIONS + 1) }))
      .toThrow('ACIS MultiStnData response exceeds station cap');
    expect(parseNormalsStationList({ data: rows(ACIS_NORMALS_MAX_STATIONS) })).toHaveLength(2000);
  });

  it('throws fixed text on a non-object body and a non-array data', () => {
    for (const body of [null, 'x', 5, [], { data: {} }, { data: 'abc' }, {}]) {
      expect(() => parseNormalsStationList(body)).toThrow('Malformed ACIS MultiStnData response');
    }
  });

  it('refuses a body with an error key before reading data', () => {
    for (const body of [
      { error: 'x', data: [] },
      { error: 'temporary backend failure', data: [entry('S1', -105, 40)] },
      { error: null, data: [] }
    ]) {
      expect(() => parseNormalsStationList(body)).toThrow('Malformed ACIS MultiStnData response');
    }
  });

  it('skips nested bad slots without throwing', () => {
    const body = {
      data: [
        null, 7, 'x',
        { meta: { ll: [-105, 40], sids: [null, 5], name: 'a' }, data: ['1', '2', 'M'] },
        { meta: { ll: [null, 40], sids: ['B'], name: 'b' }, data: ['1', '2', 'M'] },
        { meta: { ll: 'x', sids: ['C'], name: 'c' }, data: ['1', '2', 'M'] },
        { meta: { ll: [-105, 40], sids: 'D', name: 'd' }, data: ['1', '2', 'M'] },
        { meta: { ll: [-105, 40], sids: ['E'], name: 'e' }, data: [null, 5, 'M'] },
        { meta: { ll: [-105, 40], sids: ['F'], name: 'f' }, data: 'nope' },
        { meta: { ll: [-105, 40], sids: ['G'], name: 'g', elev: 'high' }, data: ['1', '2', 'M'] }
      ]
    };
    const list = parseNormalsStationList(body);
    expect(list.map(c => c.sid)).toEqual(['G']);
    expect(list[0]!.elevationFt).toBeUndefined();
  });
});

describe('selectNormalsStation', () => {
  const kmPerDeg = calculateDistance(0, 0, 1, 0);
  it('respects the 25 km radius at both edges', () => {
    const at = (km: number): AcisNormalsCandidate => cand('X', 40 + km / kmPerDeg, -105);
    expect(selectNormalsStation([at(25.1)], 40, -105)).toBeNull();
    expect(selectNormalsStation([at(24.9)], 40, -105)?.distanceKm).toBeCloseTo(24.9, 3);
  });
  it('chooses the nearest even when it is the last row (G208)', () => {
    const list = Array.from({ length: 50 }, (_, i) => cand(`S${i}`, 40.1 + i * 0.001, -105));
    list.push(cand('LAST', 40.001, -105));
    expect(selectNormalsStation(list, 40, -105)?.candidate.sid).toBe('LAST');
  });
  it('breaks ties by station id', () => {
    const a = cand('B', 40.1, -105);
    const b = cand('A', 40.1, -105);
    expect(selectNormalsStation([a, b], 40, -105)?.candidate.sid).toBe('A');
    expect(selectNormalsStation([b, a], 40, -105)?.candidate.sid).toBe('A');
  });
  it('returns null for an empty list', () => {
    expect(selectNormalsStation([], 40, -105)).toBeNull();
  });
});

describe('parseNormalsTable', () => {
  it('has 366 slots and reads 12-04 and the real 02-29', () => {
    const table = parseNormalsTable(table2024());
    expect(Object.keys(table.slots)).toHaveLength(366);
    expect(normalsSlot(table, 12, 4)).toEqual({ tempHigh: 48, tempLow: 22, precipitation: 0.02 });
    const leap = normalsSlot(table, 2, 29);
    expect(leap).toEqual({ tempHigh: 52, tempLow: 25, precipitation: null });
    expect(normalsSlot(table, 2, 30)).toBeNull();
    expect(normalsSlot(table, 13, 1)).toBeNull();
  });

  it('leaves a missing row as a null slot with neighbours unshifted', () => {
    const body = table2024() as { data: string[][] };
    const without = { data: body.data.filter(r => r[0] !== '2024-12-04') };
    const table = parseNormalsTable(without);
    const full = parseNormalsTable(table2024());
    expect(normalsSlot(table, 12, 4)).toBeNull();
    expect(normalsSlot(table, 12, 3)).toEqual(normalsSlot(full, 12, 3));
    expect(normalsSlot(table, 12, 5)).toEqual(normalsSlot(full, 12, 5));
  });

  it('keys by the row date, not the index', () => {
    const table = parseNormalsTable({ data: [['2024-03-05', '60', '40', '0.1'], ['2024-03-01', '55', '35', '0.2']] });
    expect(normalsSlot(table, 3, 5)?.tempHigh).toBe(60);
    expect(normalsSlot(table, 3, 1)?.tempHigh).toBe(55);
  });

  it('gives null precipitation for "M", "T", empty and non-finite values', () => {
    for (const p of ['M', 'T', '', 'abc', null, 'NaN', 'Infinity']) {
      const table = parseNormalsTable({ data: [['2024-07-01', '80', '60', p]] });
      expect(normalsSlot(table, 7, 1)).toEqual({ tempHigh: 80, tempLow: 60, precipitation: null });
    }
  });

  it('nulls a slot when either temperature is not finite', () => {
    const table = parseNormalsTable({
      data: [['2024-07-01', 'M', '60', '0'], ['2024-07-02', '80', 'M', '0'], ['2024-07-03', '80', '60', '0']]
    });
    expect(normalsSlot(table, 7, 1)).toBeNull();
    expect(normalsSlot(table, 7, 2)).toBeNull();
    expect(normalsSlot(table, 7, 3)).not.toBeNull();
  });

  it('throws on zero usable slots, bad envelopes, the row cap and a no-data answer', () => {
    expect(() => parseNormalsTable({ data: [] })).toThrow('ACIS StnData response has no usable normals');
    expect(() => parseNormalsTable({ data: [['2024-07-01', 'M', 'M', 'M']] })).toThrow('no usable normals');
    for (const body of [null, 'x', [], { data: {} }, {}]) {
      expect(() => parseNormalsTable(body)).toThrow('Malformed ACIS StnData response');
    }
    expect(() => parseNormalsTable({ error: 'no data available' })).toThrow('ACIS has no normals for this station');
  });

  // Literal 400 / 401 (G160): one valid row, the rest skipped, so only the cap decides.
  it('accepts exactly 400 rows and refuses 401', () => {
    const rows = (n: number): unknown[] => [
      ['2024-07-04', '90', '70', '0'],
      ...Array.from({ length: n - 1 }, () => ['2023-07-01', '1', '1', '1'])
    ];
    expect(rows(400)).toHaveLength(400);
    expect(normalsSlot(parseNormalsTable({ data: rows(400) }), 7, 4)?.tempHigh).toBe(90);
    expect(() => parseNormalsTable({ data: rows(401) })).toThrow('ACIS StnData response exceeds row cap');
    expect(ACIS_NORMALS_MAX_ROWS).toBe(400);
  });

  it('refuses any other error body, even beside a usable data array', () => {
    for (const body of [
      { error: 'temporary backend failure', data: [['2024-12-04', '48', '22', '0.02']] },
      { error: 'no data available', data: [['2024-12-04', '48', '22', '0.02']] },
      { error: 'x', data: [] },
      { error: null, data: [['2024-12-04', '48', '22', '0.02']] }
    ]) {
      expect(() => parseNormalsTable(body)).toThrow('Malformed ACIS StnData response');
    }
  });

  it('skips rows with a wrong year, a bad date or a non-array shape', () => {
    const table = parseNormalsTable({
      data: [null, 'x', [5], ['2023-07-01', '1', '1', '1'], ['2024-02-30', '1', '1', '1'], ['2024-07-04', '90', '70', '0']]
    });
    expect(normalsSlot(table, 7, 1)).toBeNull();
    expect(normalsSlot(table, 7, 4)?.tempHigh).toBe(90);
  });
});

describe('isNoDataAnswer', () => {
  it('matches exactly the no-data body', () => {
    expect(isNoDataAnswer({ error: 'no data available' })).toBe(true);
    expect(isNoDataAnswer({ error: 'invalid sdate/edate' })).toBe(false);
    expect(isNoDataAnswer({ error: 'no data available', data: [] })).toBe(false);
    expect(isNoDataAnswer(null)).toBe(false);
  });
});

describe('formatAcisNormalsStationLine', () => {
  it('renders imperial and metric', () => {
    expect(formatAcisNormalsStationLine('BOULDER', 16.09344, 5489, IMPERIAL_PREFERENCES))
      .toBe('**Normals station:** BOULDER — 10.0 mi away, elevation 5489ft');
    expect(formatAcisNormalsStationLine('BOULDER', 16.1, 5489, METRIC_PREFERENCES))
      .toBe('**Normals station:** BOULDER — 16.1 km away, elevation 1673m');
  });
  it('drops the elevation clause when there is none', () => {
    expect(formatAcisNormalsStationLine('BOULDER', 16.1, undefined, METRIC_PREFERENCES))
      .toBe('**Normals station:** BOULDER — 16.1 km away');
  });
  it('writes "unnamed station" for an empty name', () => {
    expect(formatAcisNormalsStationLine('  \n ', 1, undefined, METRIC_PREFERENCES))
      .toContain('**Normals station:** unnamed station — ');
  });
  it('keeps a hostile name on one line under its label', () => {
    const line = formatAcisNormalsStationLine('A*B`C\n# Head', 1, 100, METRIC_PREFERENCES);
    expect(line.split('\n')).toHaveLength(1);
    expect(line.startsWith('**Normals station:** A*B`C # Head — ')).toBe(true);
  });
});

describe('constants', () => {
  it('exports the per-request timeout', () => {
    expect(ACIS_NORMALS_REQUEST_TIMEOUT_MS).toBe(5000);
  });
});
