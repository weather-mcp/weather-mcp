import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  ACIS_OBSERVED_ELEMS,
  ACIS_OBSERVED_MAX_ROWS,
  ACIS_OBSERVED_MAX_ROWS_SHOWN,
  ACIS_OBSERVED_MIN_COVERAGE,
  expectedDates,
  parseObservedDays,
  parseObservedStationList,
  selectObservedStation,
  usableRangeDays,
  type AcisObservedCandidate
} from '../../src/utils/acisObserved.js';
import { ACIS_NORMALS_MAX_STATIONS } from '../../src/utils/acisNormals.js';

const readJson = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const dca = (): unknown => readJson('acis-stndata-dca-observed.json');
const boulder = (): unknown => readJson('acis-multistn-boulder-smry.json');
const accumulated = (): unknown => readJson('acis-stndata-accumulated.json');

function entry(sid: string, lon: number, lat: number, smry: unknown[]): unknown {
  return { meta: { ll: [lon, lat], sids: [sid], name: sid, elev: 100 }, smry };
}
const cand = (sid: string, lat: number, lon: number, tempCount: number, precipCount: number): AcisObservedCandidate => ({
  sid, name: sid, latitude: lat, longitude: lon, tempCount, precipCount
});
/** A one-row-per-date StnData body from raw rows. */
const body = (rows: unknown[]): unknown => ({ data: rows });

describe('constants', () => {
  it('pins the request element order, coverage and caps', () => {
    expect(ACIS_OBSERVED_ELEMS).toEqual(['maxt', 'mint', 'pcpn', 'snow', 'snwd']);
    expect(ACIS_OBSERVED_MIN_COVERAGE).toBe(0.8);
    expect(ACIS_OBSERVED_MAX_ROWS_SHOWN).toBe(31);
    expect(ACIS_OBSERVED_MAX_ROWS).toBe(400);
  });
});

describe('parseObservedStationList', () => {
  it('reads the live Boulder smry_only fixture by field name, counts as integers, "M" as 0', () => {
    const list = parseObservedStationList(boulder());
    expect(list).toHaveLength(170);
    const b = list.find(c => c.sid === '050848 2')!;
    expect(b).toEqual({
      sid: '050848 2', name: 'BOULDER', latitude: 39.99282, longitude: -105.26683,
      elevationFt: 5489, tempCount: 30, precipCount: 30
    });
    const cocorahs = list.find(c => c.name === 'THORNTON 2.1 N')!;
    expect(cocorahs.tempCount).toBe(0);
    expect(cocorahs.precipCount).toBe(30);
  });

  it('treats {"data":[]} as an honest empty list', () => {
    expect(parseObservedStationList({ data: [] })).toEqual([]);
  });

  it.each([
    ['a string', 'maintenance'],
    ['null', null],
    ['an array', []],
    ['an error body', { error: 'bad request' }],
    ['an error beside an empty list', { error: 'x', data: [] }],
    ['a non-array data', { data: { a: 1 } }],
    ['no data', {}]
  ])('throws a fixed message for %s', (_n, input) => {
    expect(() => parseObservedStationList(input)).toThrow('Malformed ACIS MultiStnData response');
  });

  it('refuses the whole list over the station cap', () => {
    const data = Array.from({ length: ACIS_NORMALS_MAX_STATIONS + 1 }, (_, i) => entry(`S${i}`, -105, 40, ['30', '30']));
    expect(() => parseObservedStationList({ data })).toThrow('ACIS MultiStnData response exceeds station cap');
  });

  it('accepts a list exactly at the cap', () => {
    const data = Array.from({ length: ACIS_NORMALS_MAX_STATIONS }, (_, i) => entry(`S${i}`, -105, 40, ['30', '30']));
    expect(parseObservedStationList({ data })).toHaveLength(ACIS_NORMALS_MAX_STATIONS);
  });

  it('refuses a non-empty list with no usable entry (codex-M5, G4): it is not an empty list', () => {
    expect(() => parseObservedStationList({ data: [null] })).toThrow('Malformed ACIS MultiStnData response');
    expect(() =>
      parseObservedStationList({ data: [null, { meta: { sids: ['A 2'], ll: 'malformed' }, smry: ['1', '1'] }] })
    ).toThrow('Malformed ACIS MultiStnData response');
  });

  it('skips a bad entry and keeps the good one (G197)', () => {
    const list = parseObservedStationList({
      data: [
        null, 'x', 5, [], {},
        { meta: 'x', smry: ['1', '1'] },
        { meta: { sids: ['A'], ll: [1, 2] }, smry: 'x' },
        { meta: { sids: [], ll: [1, 2] }, smry: ['1', '1'] },
        { meta: { sids: ['A'], ll: 'x' }, smry: ['1', '1'] },
        { meta: { sids: ['A'], ll: [null, 2] }, smry: ['1', '1'] },
        entry('OK', -105, 40, ['3', '4'])
      ]
    });
    expect(list.map(c => c.sid)).toEqual(['OK']);
  });

  it('reads any non-count smry slot as 0', () => {
    const [c] = parseObservedStationList({
      data: [entry('A', -105, 40, [null, '12.5']), entry('B', -105, 40, ['-3', ''])]
    });
    expect(c).toMatchObject({ tempCount: 0, precipCount: 0 });
    const list = parseObservedStationList({ data: [entry('C', -105, 40, [7, 'abc']), entry('D', -105, 40, [])] });
    expect(list.map(x => [x.tempCount, x.precipCount])).toEqual([[7, 0], [0, 0]]);
  });

  it('prefers a threaded sid and keeps an absent elevation absent', () => {
    const [c] = parseObservedStationList({
      data: [{ meta: { sids: ['X 6', 'KXXXthr 9'], ll: [-105, 40] }, smry: ['1', '1'] }]
    });
    expect(c!.sid).toBe('KXXXthr 9');
    expect(c).not.toHaveProperty('elevationFt');
    expect(c!.name).toBe('');
  });
});

describe('selectObservedStation', () => {
  it('picks a temperature station ahead of a nearer precip-only site (Boulder fixture)', () => {
    const list = parseObservedStationList(boulder());
    // BOULDER 1.3 NW is a CoCoRaHS site about 1 km away; BOULDER is 2.5 km away with temperature.
    const near = list.find(c => c.sid === 'US1COBO0072 6')!;
    expect(near.tempCount).toBe(0);
    const sel = selectObservedStation(list, 40.015, -105.27, 30)!;
    expect(sel.candidate.sid).toBe('050848 2');
    expect(sel.precipOnly).toBe(false);
    expect(sel.distanceKm).toBeGreaterThan(2);
    expect(sel.distanceKm).toBeLessThan(3);
  });

  it('falls back to the nearest precipitation-only station and says so', () => {
    const list = [cand('P1', 40.1, -105, 0, 30), cand('P2', 40.02, -105, 0, 30), cand('T-low', 40.01, -105, 5, 5)];
    const sel = selectObservedStation(list, 40, -105, 30)!;
    expect(sel.precipOnly).toBe(true);
    expect(sel.candidate.sid).toBe('P2');
  });

  it('returns null when nothing qualifies, nothing is in range or the list is empty', () => {
    expect(selectObservedStation([cand('A', 40, -105, 3, 3)], 40, -105, 30)).toBeNull();
    expect(selectObservedStation([cand('far', 41, -105, 30, 30)], 40, -105, 30)).toBeNull();
    expect(selectObservedStation([], 40, -105, 30)).toBeNull();
  });

  it('returns null for a range with no usable days', () => {
    expect(selectObservedStation([cand('A', 40, -105, 0, 0)], 40, -105, 0)).toBeNull();
    expect(selectObservedStation([cand('A', 40, -105, 9, 9)], 40, -105, Number.NaN)).toBeNull();
  });

  it('uses ceil(0.8 x days) as the inclusive threshold', () => {
    // 7 days -> ceil(5.6) = 6
    expect(selectObservedStation([cand('A', 40, -105, 6, 0)], 40, -105, 7)).not.toBeNull();
    expect(selectObservedStation([cand('A', 40, -105, 5, 0)], 40, -105, 7)).toBeNull();
    // 5 days -> exactly 4
    expect(selectObservedStation([cand('A', 40, -105, 4, 0)], 40, -105, 5)).not.toBeNull();
    expect(selectObservedStation([cand('A', 40, -105, 3, 0)], 40, -105, 5)).toBeNull();
  });

  it('breaks an exact distance tie by sid order and honours the 25 km radius', () => {
    const tie = [cand('B', 40.1, -105, 30, 30), cand('A', 40.1, -105, 30, 30)];
    expect(selectObservedStation(tie, 40, -105, 30)!.candidate.sid).toBe('A');
    // 0.3 deg latitude = 33 km: out; 0.2 deg = 22 km: in.
    expect(selectObservedStation([cand('out', 40.3, -105, 30, 30)], 40, -105, 30)).toBeNull();
    expect(selectObservedStation([cand('in', 40.2, -105, 30, 30)], 40, -105, 30)).not.toBeNull();
  });
});

describe('expectedDates and usableRangeDays', () => {
  it('walks a month end, a year end and a leap day', () => {
    expect(expectedDates('2026-11-29', '2026-12-02')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
    expect(expectedDates('2025-12-31', '2026-01-01')).toEqual(['2025-12-31', '2026-01-01']);
    expect(expectedDates('2024-02-28', '2024-03-01')).toEqual(['2024-02-28', '2024-02-29', '2024-03-01']);
    expect(expectedDates('2025-02-28', '2025-03-01')).toEqual(['2025-02-28', '2025-03-01']);
    expect(expectedDates('2026-06-01', '2026-06-01')).toEqual(['2026-06-01']);
    expect(expectedDates('2026-06-02', '2026-06-01')).toEqual([]);
  });

  it('rejects a malformed or impossible date', () => {
    expect(() => expectedDates('2026-02-30', '2026-03-02')).toThrow('Invalid observed date range');
    expect(() => expectedDates('2026-1-1', '2026-03-02')).toThrow('Invalid observed date range');
    expect(() => expectedDates('2026-03-01', 'x')).toThrow('Invalid observed date range');
  });

  it('stays bounded for an absurd range', () => {
    expect(expectedDates('1900-01-01', '2026-01-01')).toHaveLength(ACIS_OBSERVED_MAX_ROWS + 1);
  });

  it('counts only the dates before today', () => {
    expect(usableRangeDays('2026-11-28', '2026-12-04', '2026-12-05')).toBe(7);
    expect(usableRangeDays('2026-11-28', '2026-12-04', '2026-12-04')).toBe(6);
    expect(usableRangeDays('2026-12-05', '2026-12-05', '2026-12-05')).toBe(0);
    expect(usableRangeDays('2026-12-06', '2026-12-08', '2026-12-05')).toBe(0);
  });

  describe('is identical in every process zone (G162)', () => {
    const saved = process.env.TZ;
    afterEach(() => {
      if (saved === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = saved;
      }
    });
    it('under TZ=UTC and TZ=America/New_York', () => {
      const results: string[][] = [];
      for (const zone of ['UTC', 'America/New_York']) {
        process.env.TZ = zone;
        if (zone === 'America/New_York') {
          // Sentinel: a date-only string read in this zone lands on the previous local day.
          expect(new Date('2024-03-05').getDate()).toBe(4);
        }
        results.push(expectedDates('2024-03-09', '2024-03-12'));
        expect(usableRangeDays('2024-03-09', '2024-03-12', '2024-03-11')).toBe(2);
      }
      expect(results[0]).toEqual(['2024-03-09', '2024-03-10', '2024-03-11', '2024-03-12']);
      expect(results[1]).toEqual(results[0]);
    });
  });
});

describe('parseObservedDays', () => {
  it('parses the live DCA fixture to 7 days with tagged values', () => {
    const days = parseObservedDays(dca(), '2026-11-28', '2026-12-04');
    expect(days).toHaveLength(7);
    expect(days[0]).toEqual({
      date: '2026-11-28',
      maxt: { kind: 'value', n: 62 },
      mint: { kind: 'value', n: 43 },
      pcpn: { kind: 'value', n: 0 },
      snow: { kind: 'value', n: 0 },
      snwd: { kind: 'missing' }
    });
    expect(days[2]!.pcpn).toEqual({ kind: 'value', n: 0.6 });
    const last = days[6]!;
    expect(last.date).toBe('2026-12-04');
    for (const key of ['maxt', 'mint', 'pcpn', 'snow', 'snwd'] as const) {
      expect(last[key]).toEqual({ kind: 'missing' });
    }
  });

  it('parses T as trace in pcpn, snow and snow depth, never as 0', () => {
    const days = parseObservedDays(body([['2026-01-01', '30', '20', 'T', 'T', 'T']]), '2026-01-01', '2026-01-01');
    expect(days[0]!.pcpn).toEqual({ kind: 'trace' });
    expect(days[0]!.snow).toEqual({ kind: 'trace' });
    expect(days[0]!.snwd).toEqual({ kind: 'trace' });
  });

  it('treats "T" in a temperature as missing', () => {
    const [d] = parseObservedDays(body([['2026-01-01', 'T', 'T', '0', '0', '0']]), '2026-01-01', '2026-01-01');
    expect(d!.maxt).toEqual({ kind: 'missing' });
    expect(d!.mint).toEqual({ kind: 'missing' });
  });

  it('reads every missing encoding as missing (G56) and keeps real zeros and negatives', () => {
    const rows = [
      ['2026-01-01', 'M', '', null, undefined, 'abc'],
      ['2026-01-02', '-5', '0', 3, 'NaN', ' 1.5 '],
      ['2026-01-03']
    ];
    const days = parseObservedDays(body(rows), '2026-01-01', '2026-01-03');
    expect(days[0]).toMatchObject({
      maxt: { kind: 'missing' }, mint: { kind: 'missing' }, pcpn: { kind: 'missing' },
      snow: { kind: 'missing' }, snwd: { kind: 'missing' }
    });
    expect(days[1]).toMatchObject({
      maxt: { kind: 'value', n: -5 }, mint: { kind: 'value', n: 0 }, pcpn: { kind: 'value', n: 3 },
      snow: { kind: 'missing' }, snwd: { kind: 'value', n: 1.5 }
    });
    expect(days[2]!.maxt).toEqual({ kind: 'missing' });
  });

  it('reads S as subsequent and <n>A as accumulated for pcpn and snow (live NATIONAL ARBORETUM capture)', () => {
    const raw = accumulated() as { data: string[][] };
    // Pin the live cells so a changed fixture cannot make the rows below vacuous.
    expect(raw.data[5]).toEqual(['2026-09-20', 'M', 'M', 'S', '0.0', '0']);
    expect(raw.data[6]).toEqual(['2026-09-21', 'M', 'M', '0.03A', '0.0', '0']);
    const days = parseObservedDays(raw, '2026-09-15', '2026-09-25');
    expect(days).toHaveLength(11);
    expect(days[5]!.pcpn).toEqual({ kind: 'subsequent' });
    expect(days[6]!.pcpn).toEqual({ kind: 'accumulated', n: 0.03 });
    expect(days[7]!.pcpn).toEqual({ kind: 'value', n: 0.59 });
    expect(days[3]!.pcpn).toEqual({ kind: 'value', n: 0.16 });
    expect(days[0]!.maxt).toEqual({ kind: 'missing' });
  });

  it('applies S and A to snow too, and never to temperature or snow depth', () => {
    const [d] = parseObservedDays(
      body([['2026-01-01', 'S', '12A', 'S', '2.5A', '4A']]), '2026-01-01', '2026-01-01'
    );
    expect(d).toMatchObject({
      maxt: { kind: 'missing' }, mint: { kind: 'missing' },
      pcpn: { kind: 'subsequent' }, snow: { kind: 'accumulated', n: 2.5 }, snwd: { kind: 'missing' }
    });
    const [e] = parseObservedDays(body([['2026-01-01', '1', '1', '0.5A', 'S', 'S']]), '2026-01-01', '2026-01-01');
    expect(e).toMatchObject({ pcpn: { kind: 'accumulated', n: 0.5 }, snow: { kind: 'subsequent' }, snwd: { kind: 'missing' } });
  });

  it('never parseFloats a suffixed cell: only "S" and "<n>A" are tagged, any other suffix is missing', () => {
    for (const cell of ['0.03B', '0.03a', 'A', '0.03AA', 's', 'SS', '0.03 A', '0.03E', '1A2', 'TA', '--A']) {
      const [d] = parseObservedDays(body([['2026-01-01', '1', '1', cell, cell, '0']]), '2026-01-01', '2026-01-01');
      expect(d!.pcpn, cell).toEqual({ kind: 'missing' });
      expect(d!.snow, cell).toEqual({ kind: 'missing' });
    }
  });

  it('accepts a trimmed <n>A cell and a whole-number accumulation', () => {
    const [d] = parseObservedDays(body([['2026-01-01', '1', '1', ' 2A ', '0A', '0']]), '2026-01-01', '2026-01-01');
    expect(d!.pcpn).toEqual({ kind: 'accumulated', n: 2 });
    expect(d!.snow).toEqual({ kind: 'accumulated', n: 0 });
  });

  it.each([
    ['a string', 'x'],
    ['null', null],
    ['an array', []],
    ['an error body', { error: 'bad request' }],
    ['an error beside usable rows', { error: 'x', data: [['2026-01-01', '1', '1', '0', '0', '0']] }],
    ['a no-data answer', { error: 'no data available' }],
    ['a non-array data', { data: 'x' }],
    ['no data', {}]
  ])('throws a fixed message for %s', (_n, input) => {
    expect(() => parseObservedDays(input, '2026-01-01', '2026-01-01')).toThrow('Malformed ACIS StnData response');
  });

  it('throws over the row cap, before any date check', () => {
    const rows = Array.from({ length: ACIS_OBSERVED_MAX_ROWS + 1 }, () => ['x']);
    expect(() => parseObservedDays(body(rows), '2024-01-01', '2026-01-01')).toThrow('ACIS StnData response exceeds row cap');
  });

  it('throws on an out-of-sequence, repeated, malformed or non-array row', () => {
    const ok = ['2026-01-01', '1', '1', '0', '0', '0'];
    const range = ['2026-01-01', '2026-01-03'] as const;
    const row = (d: string): string[] => [d, '1', '1', '0', '0', '0'];
    const msg = 'ACIS StnData dates out of sequence';
    expect(() => parseObservedDays(body([ok, row('2026-01-03'), row('2026-01-02')]), ...range)).toThrow(msg);
    expect(() => parseObservedDays(body([ok, row('2026-01-01'), row('2026-01-03')]), ...range)).toThrow(msg);
    expect(() => parseObservedDays(body([ok, row('2026-01-02'), ['bad']]), ...range)).toThrow(msg);
    expect(() => parseObservedDays(body([ok, row('2026-01-02'), 'x']), ...range)).toThrow(msg);
    expect(() => parseObservedDays(body([ok, row('2026-01-02'), null]), ...range)).toThrow(msg);
    expect(() => parseObservedDays(body([[20260101, '1', '1', '0', '0', '0'], row('2026-01-02'), row('2026-01-03')]), ...range)).toThrow(msg);
  });

  it('throws when the answer is one row short, one row long, or empty (codex-R3)', () => {
    const msg = 'ACIS StnData dates out of sequence';
    const row = (d: string): string[] => [d, '1', '1', '0', '0', '0'];
    expect(() => parseObservedDays(body([row('2026-01-01'), row('2026-01-02')]), '2026-01-01', '2026-01-03')).toThrow(msg);
    expect(() => parseObservedDays(
      body([row('2026-01-01'), row('2026-01-02'), row('2026-01-03'), row('2026-01-04')]), '2026-01-01', '2026-01-03'
    )).toThrow(msg);
    expect(() => parseObservedDays(body([]), '2026-01-01', '2026-01-03')).toThrow(msg);
    // The DCA fixture is 7 rows: asking for a 8-day range over it is a short answer.
    expect(() => parseObservedDays(dca(), '2026-11-28', '2026-12-05')).toThrow(msg);
    // A real date sequence that starts a day late is out of sequence too.
    expect(() => parseObservedDays(dca(), '2026-11-27', '2026-12-03')).toThrow(msg);
  });
});
