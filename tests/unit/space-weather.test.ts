/**
 * NOAA SWPC pure module: OVATION grid, Kp rows, scales, section copy.
 *
 * Fixtures were captured live in one batch at 2026-11-30T20:47Z with
 *   curl -A 'weather-mcp/1.53.0 (+https://github.com/weather-mcp/weather-mcp)' \
 *     https://services.swpc.noaa.gov/{products/noaa-planetary-k-index-forecast.json,
 *     products/noaa-scales.json,json/ovation_aurora_latest.json}
 * Kp (6,905 B) and scales (1,096 B) are byte-for-byte. The OVATION grid (920,347 B,
 * Forecast Time 2026-11-30T21:52:00Z, 65,160 cells) is trimmed to the header fields
 * verbatim plus every cell for lat 55..75 and -75..-55 and the cells (lon 267, lat 45)
 * (Minneapolis) and (lon 147, lat -43) (Hobart):
 *   keep = ([lon,lat]) => (lat>=55&&lat<=75)||(lat<=-55&&lat>=-75)||(lon===267&&lat===45)||(lon===147&&lat===-43)
 *   JSON.stringify({ ...o, coordinates: o.coordinates.filter(keep) })
 * Readings derived from the raw capture: Fairbanks cell (lon 212, lat 65) = 0, Tromso
 * (19, 70) = 21, Minneapolis (267, 45) = 0, Hobart (147, -43) = 0. The rolling files will
 * move on; every clock below is fixed (G67), and synthetic cases cover shapes the capture
 * lacks (same-date observed/forecast entries with renamed keys, a tie, a partial day).
 *
 * `swpc-kp-20261224.json` and `swpc-scales-20261224.json` are the live files of
 * 2026-12-24T04:01Z, byte for byte: the Kp file then gave no row for today after 00:00Z,
 * while the scales file forecast G1. `swpc-kp-20261224-0437.json` is the Kp file 36 minutes
 * later, with rows for every period of today, all `estimated`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  OVATION_MAX_CELLS,
  OVATION_NO_VALUE,
  KP_MAX_ROWS,
  SwpcShapeError,
  parseOvation,
  ovationCellAt,
  parseKpRows,
  parseKpRowsWithSkips,
  currentKp,
  kpOutlookDays,
  restOfTodayKp,
  gScaleWordsForKp,
  gScaleWordsForPublished,
  parseScales,
  formatGeomagneticSection,
  formatOutlookSection,
  formatAuroraSection,
  formatSectionFailure,
  type KpRow,
  type OvationGrid
} from '../../src/utils/spaceWeather.js';
import { sunAltitudeDegrees, isSunUp } from '../../src/utils/astronomy.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const load = (name: string): unknown => JSON.parse(readFileSync(join(dir, name), 'utf8'));
const KP = load('swpc-kp-20261130.json');
const SCALES = load('swpc-scales-20261130.json');
const OVATION = load('swpc-ovation-20261130-trimmed.json');

const NOW = Date.UTC(2026, 10, 30, 20, 47, 0);

function header(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    'Observation Time': '2026-11-30T20:38:00Z',
    'Forecast Time': '2026-11-30T21:52:00Z',
    'Data Format': '[Longitude, Latitude, Aurora]',
    type: 'MultiPoint',
    ...extra
  };
}

function fullCells(): number[][] {
  const cells: number[][] = [];
  for (let lon = 0; lon < 360; lon += 1) {
    for (let lat = -90; lat <= 90; lat += 1) {
      cells.push([lon, lat, (lon + lat + 90) % 100]);
    }
  }
  return cells;
}

describe('parseOvation', () => {
  it('parses the trimmed live fixture and reads Fairbanks and Tromso', () => {
    const grid = parseOvation(OVATION);
    expect(grid.observationTimeMs).toBe(Date.UTC(2026, 10, 30, 20, 38));
    expect(grid.forecastTimeMs).toBe(Date.UTC(2026, 10, 30, 21, 52));
    expect(ovationCellAt(grid, 64.84, -147.72)).toEqual({ probability: 0, cellLat: 65, cellLon: -148 });
    expect(ovationCellAt(grid, 69.65, 18.96)).toEqual({ probability: 21, cellLat: 70, cellLon: 19 });
    expect(ovationCellAt(grid, 44.98, -93.27).probability).toBe(0);
    expect(ovationCellAt(grid, -42.88, 147.33).probability).toBe(0);
  });

  it('reads a cell absent from the trimmed file as no value, never 0', () => {
    const grid = parseOvation(OVATION);
    expect(ovationCellAt(grid, 10, 10).probability).toBeUndefined();
    expect(OVATION_NO_VALUE).toBe(255);
  });

  it('parses a full synthetic 360 x 181 grid and refuses one more cell', () => {
    const cells = fullCells();
    expect(cells).toHaveLength(OVATION_MAX_CELLS);
    const grid = parseOvation(header({ coordinates: cells }));
    expect(ovationCellAt(grid, 10, 20).probability).toBe((20 + 10 + 90) % 100);
    expect(() => parseOvation(header({ coordinates: [...cells, [0, 0, 1]] }))).toThrow(SwpcShapeError);
  });

  it('refuses an over-cap grid before reading any cell (SW-4)', () => {
    // The appended cell is a duplicate, so the duplicate guard would also refuse this body;
    // only the read counters tell the cap (no cell read) from a full walk.
    const cells = [...fullCells(), [0, 0, 1]];
    let indexReads = 0;
    let readsPastCap = 0;
    const counted = new Proxy(cells, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          indexReads += 1;
          if (Number(key) >= OVATION_MAX_CELLS) {
            readsPastCap += 1;
          }
        }
        return Reflect.get(target, key, receiver) as unknown;
      }
    });
    expect(() => parseOvation(header({ coordinates: counted }))).toThrow(SwpcShapeError);
    expect(readsPastCap).toBe(0);
    expect(indexReads).toBe(0);
  });

  it.each([
    ['lon 360', [360, 0, 1]],
    ['lon -1', [-1, 0, 1]],
    // Each row below is refused by its field guard alone: with that guard removed, the
    // computed index is a free in-grid cell, so no later guard fires (SW-4). A latitude
    // outside -90..90 always indexes outside the grid, so it is not a unique lock.
    ['fractional lat 0.5', [0, 0.5, 1]],
    ['string lat "0"', [0, '0', 1]],
    ['probability 101', [0, 0, 101]],
    ['probability -1', [0, 0, -1]],
    ['probability 2.5', [0, 0, 2.5]],
    ['string lon "5"', ['5', -89, 1]],
    ['null probability', [0, 0, null]],
    // Also refused by the probability guard (no third element): the four-element row is
    // the length guard's unique lock.
    ['two elements', [0, 0]],
    ['four elements', [0, 0, 1, 1]]
  ])('refuses the grid for %s', (_name, cell) => {
    expect(() => parseOvation(header({ coordinates: [[1, 1, 1], cell] }))).toThrow(SwpcShapeError);
  });

  it('refuses a duplicate cell', () => {
    expect(() => parseOvation(header({ coordinates: [[5, 5, 1], [5, 5, 2]] }))).toThrow(SwpcShapeError);
  });

  it('keeps lat 0, lon 0 and probability 0 (G56)', () => {
    const grid = parseOvation(header({ coordinates: [[0, 0, 0]] }));
    expect(ovationCellAt(grid, 0, 0).probability).toBe(0);
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['an empty string (G111)', ''],
    ['empty coordinates', header({ coordinates: [] })],
    ['missing coordinates', header()],
    ['non-array coordinates', header({ coordinates: {} })],
    ['bad time', header({ 'Forecast Time': '2026-11-30 21:52', coordinates: [[0, 0, 1]] })],
    ['impossible date', header({ 'Forecast Time': '2026-02-31T21:52:00Z', coordinates: [[0, 0, 1]] })],
    ['missing time', { coordinates: [[0, 0, 1]] }]
  ])('refuses %s', (_name, body) => {
    expect(() => parseOvation(body)).toThrow(SwpcShapeError);
  });

  it('carries only fixed text in its refusal', () => {
    try {
      parseOvation(header({ coordinates: [['SECRET-BODY', 0, 1]] }));
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).toBe('SWPC aurora grid is not usable');
    }
  });
});

describe('ovationCellAt', () => {
  const grid: OvationGrid = parseOvation(
    header({ coordinates: [[0, 0, 7], [180, 0, 8], [0, 90, 9], [0, -90, 10], [359, 0, 11], [1, 0, 12]] })
  );

  it('wraps across 0/360 and the antimeridian', () => {
    expect(ovationCellAt(grid, 0, -0.4)).toEqual({ probability: 7, cellLat: 0, cellLon: 0 });
    expect(ovationCellAt(grid, 0, 359.6)).toEqual({ probability: 7, cellLat: 0, cellLon: 0 });
    expect(ovationCellAt(grid, 0, -179.6)).toEqual({ probability: 8, cellLat: 0, cellLon: 180 });
    expect(ovationCellAt(grid, 0, -0.6)).toEqual({ probability: 11, cellLat: 0, cellLon: -1 });
    expect(ovationCellAt(grid, 0, 0.6)).toEqual({ probability: 12, cellLat: 0, cellLon: 1 });
  });

  it('clamps at the poles', () => {
    expect(ovationCellAt(grid, 90, 0).probability).toBe(9);
    expect(ovationCellAt(grid, -90, 0).probability).toBe(10);
    expect(ovationCellAt(grid, 89.6, 0)).toEqual({ probability: 9, cellLat: 90, cellLon: 0 });
    expect(ovationCellAt(grid, -89.6, 0).cellLat).toBe(-90);
  });

  it('never returns a negative-zero cell', () => {
    expect(Object.is(ovationCellAt(grid, -0.4, -0.4).cellLat, 0)).toBe(true);
    expect(Object.is(ovationCellAt(grid, -0.4, -0.4).cellLon, 0)).toBe(true);
  });
});

function row(iso: string, kp: number, kind: KpRow['kind'], noaaScale?: string): KpRow {
  return { startMs: Date.parse(iso + 'Z'), kp, kind, noaaScale };
}

describe('Kp rows', () => {
  it('parses the live fixture: 81 rows, sorted', () => {
    const { rows, skipped } = parseKpRowsWithSkips(KP);
    expect(rows).toHaveLength(81);
    expect(skipped).toBe(0);
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i].startMs).toBeGreaterThanOrEqual(rows[i - 1].startMs);
    }
    const g1 = rows.find((r) => r.noaaScale === 'G1');
    expect(g1?.kp).toBe(4.67);
  });

  it('now is the in-progress block, not a future estimated block', () => {
    const rows = parseKpRows(KP);
    const current = currentKp(rows, NOW);
    expect(current?.startMs).toBe(Date.UTC(2026, 10, 30, 18, 0));
    expect(current?.kind).toBe('estimated');
    expect(current?.kp).toBe(1.33);
    // the 21:00 estimated row exists in the fixture and is in the future
    expect(rows.some((r) => r.startMs === Date.UTC(2026, 10, 30, 21, 0) && r.kind === 'estimated')).toBe(true);
  });

  it('outlook days of the fixture are 2026-12-01 and 2026-12-02 only', () => {
    const days = kpOutlookDays(parseKpRows(KP), NOW);
    expect(days.map((d) => d.date)).toEqual(['2026-12-01', '2026-12-02']);
    expect(days.map((d) => d.maxKp)).toEqual([1.67, 1.67]);
  });

  it('an estimated 21:00 row is current at 23:59:59Z and gone at 00:00:00Z (codex-R1, G72)', () => {
    const rows = [
      row('2026-11-30T18:00:00', 1.33, 'observed'),
      row('2026-11-30T21:00:00', 2.0, 'estimated'),
      row('2026-12-01T00:00:00', 1.67, 'predicted')
    ];
    expect(currentKp(rows, Date.UTC(2026, 10, 30, 23, 59, 59))?.startMs).toBe(Date.UTC(2026, 10, 30, 21, 0));
    expect(currentKp(rows, Date.UTC(2026, 11, 1, 0, 0, 0))).toBeUndefined();
    expect(currentKp(rows, Date.UTC(2026, 10, 30, 21, 0, 0))?.kp).toBe(2.0);
    expect(currentKp(rows, Date.UTC(2026, 10, 30, 20, 59, 59))?.kp).toBe(1.33);
  });

  it('a predicted row never supplies the current reading', () => {
    expect(currentKp([row('2026-11-30T21:00:00', 3, 'predicted')], Date.UTC(2026, 10, 30, 22, 0))).toBeUndefined();
  });

  function day(date: string, kps: number[], scale?: string): KpRow[] {
    return kps.map((kp, i) =>
      row(`${date}T${String(i * 3).padStart(2, '0')}:00:00`, kp, 'predicted', i === 0 ? scale : undefined)
    );
  }

  it('picks distinct per-day maxima and the earliest block on a tie (G13)', () => {
    const rows = [
      row('2026-11-30T18:00:00', 1, 'estimated'),
      ...day('2026-12-01', [1, 2, 5.33, 2, 1, 1, 1, 1]),
      ...day('2026-12-02', [3, 1, 1, 3, 1, 1, 3, 1]),
      ...day('2026-12-03', [0.33, 6, 1, 1, 1, 1, 1, 1])
    ];
    const days = kpOutlookDays(rows, NOW);
    expect(days.map((d) => [d.date, d.maxKp, new Date(d.maxRow!.startMs).getUTCHours()])).toEqual([
      ['2026-12-01', 5.33, 6],
      ['2026-12-02', 3, 0],
      ['2026-12-03', 6, 3]
    ]);
  });

  it('a day with seven periods is incomplete, and so is one with a repeated row in place of a period', () => {
    const seven = day('2026-12-01', [1, 1, 1, 1, 1, 1, 1, 1]).slice(0, 7);
    expect(kpOutlookDays(seven, NOW)).toEqual([{ date: '2026-12-01', maxKp: 1, maxRow: seven[0], periodsGiven: 7 }]);
    const dup = day('2026-12-01', [1, 1, 1, 1, 1, 1, 1, 1]);
    dup[7] = { ...dup[6] };
    expect(kpOutlookDays(dup, NOW)).toEqual([{ date: '2026-12-01', maxKp: 1, maxRow: dup[0], periodsGiven: 7 }]);
  });

  it('off-schedule rows raise the highest value and fill no period (SW-1)', () => {
    // The reviewer's fixture: eight rows 00:15 .. 07:15, Kp 1 .. 8, eight distinct hours.
    const offSchedule = parseKpRows(
      Array.from({ length: 8 }, (_, i) => ({
        time_tag: `2026-12-01T0${i}:15:00`,
        kp: i + 1,
        observed: 'predicted',
        noaa_scale: null
      }))
    );
    expect(kpOutlookDays(offSchedule, NOW)).toMatchObject([{ maxKp: 8, periodsGiven: 0 }]);
    // On the hour but not on the 3-hour grid: 00:00 .. 07:00.
    const offGrid = Array.from({ length: 8 }, (_, i) => row(`2026-12-01T0${i}:00:00`, i + 1, 'predicted'));
    expect(kpOutlookDays(offGrid, NOW)).toMatchObject([{ maxKp: 8, periodsGiven: 3 }]);
    // Beside all eight periods the higher value counts, and the day is complete.
    const mixed = [...day('2026-12-01', [1, 1, 1, 1, 1, 1, 1, 1]), row('2026-12-01T04:30:00', 8, 'predicted')];
    expect(kpOutlookDays(mixed, NOW)).toEqual([{ date: '2026-12-01', maxKp: 8, maxRow: mixed[8] }]);
  });

  it('lists only today+1 .. today+3, matching the 3-Day heading (SW-1)', () => {
    // The reviewer's fixture: four aligned future days.
    const rows = parseKpRows(
      Array.from({ length: 32 }, (_, i) => ({
        time_tag: `2026-12-0${1 + Math.floor(i / 8)}T${String(3 * (i % 8)).padStart(2, '0')}:00:00`,
        kp: 2,
        observed: 'predicted',
        noaa_scale: null
      }))
    );
    expect(kpOutlookDays(rows, NOW).map((d) => d.date)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    // Across a month end, from 23:59:59Z on the last day.
    const lateNow = Date.UTC(2026, 10, 30, 23, 59, 59);
    expect(kpOutlookDays(day('2026-12-04', [1, 1, 1, 1, 1, 1, 1, 1]), lateNow)).toEqual([]);
    // The two days before it have no row at all; each has its place and no value.
    expect(kpOutlookDays(day('2026-12-03', [1, 1, 1, 1, 1, 1, 1, 1]), lateNow)).toMatchObject([
      { date: '2026-12-01', periodsGiven: 0 }, { date: '2026-12-02', periodsGiven: 0 }, { date: '2026-12-03', maxKp: 1 }
    ]);
  });

  it('today is never an outlook day', () => {
    expect(kpOutlookDays(day('2026-11-30', [1, 1, 1, 1, 1, 1, 1, 1]), NOW)).toEqual([]);
  });

  it('reads time_tag with and without Z the same, in any process zone (G162)', () => {
    const body = (tag: string): unknown => [{ time_tag: tag, kp: 2, observed: 'observed', noaa_scale: null }];
    const saved = process.env.TZ;
    try {
      for (const tz of ['UTC', 'Pacific/Auckland', 'America/Anchorage']) {
        process.env.TZ = tz;
        expect(parseKpRows(body('2026-11-30T12:00:00'))[0].startMs).toBe(Date.UTC(2026, 10, 30, 12));
        expect(parseKpRows(body('2026-11-30T12:00:00Z'))[0].startMs).toBe(Date.UTC(2026, 10, 30, 12));
      }
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  });

  it('skips and counts invalid rows; refuses a body with none usable or too many', () => {
    const good = { time_tag: '2026-11-30T12:00:00', kp: 2, observed: 'observed', noaa_scale: null };
    const parsed = parseKpRowsWithSkips([
      good,
      { ...good, kp: 10 },
      { ...good, kp: '2' },
      { ...good, observed: 'Observed' },
      { ...good, noaa_scale: 'G6' },
      { ...good, time_tag: 'yesterday' },
      null
    ]);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.skipped).toBe(6);
    expect(() => parseKpRows([])).toThrow(SwpcShapeError);
    expect(() => parseKpRows([{ ...good, kp: 99 }])).toThrow(SwpcShapeError);
    expect(() => parseKpRows({})).toThrow(SwpcShapeError);
    expect(() => parseKpRows('')).toThrow(SwpcShapeError);
    expect(() => parseKpRows(Array.from({ length: KP_MAX_ROWS + 1 }, () => good))).toThrow(SwpcShapeError);
    expect(parseKpRows(Array.from({ length: KP_MAX_ROWS }, () => good))).toHaveLength(KP_MAX_ROWS);
  });

  it('keeps kp 0 as a reading', () => {
    expect(parseKpRows([{ time_tag: '2026-11-30T12:00:00', kp: 0, observed: 'observed', noaa_scale: null }])[0].kp).toBe(0);
  });
});

describe('NOAA G words', () => {
  it.each([
    [4.99, undefined],
    [5.0, 'G1 (Minor)'],
    [5.99, 'G1 (Minor)'],
    [6.0, 'G2 (Moderate)'],
    [7.0, 'G3 (Strong)'],
    [8.0, 'G4 (Severe)'],
    [9.0, 'G5 (Extreme)']
  ])('Kp %s -> %s', (kp, words) => {
    expect(gScaleWordsForKp(kp)).toBe(words);
  });

  it('a published scale wins over the table', () => {
    expect(gScaleWordsForPublished('G1')).toBe('G1 (Minor)');
    expect(gScaleWordsForPublished('G6')).toBeUndefined();
    const text = formatGeomagneticSection(
      { ok: true, value: row('2026-11-28T18:00:00', 4.67, 'observed', 'G1') },
      { ok: false, reason: 'x' },
      NOW
    );
    expect(text).toContain('**Planetary Kp:** 4.67 (observed, 3-hour period from 2026-11-28 18:00Z) — G1 (Minor)');
    const unpublished = formatGeomagneticSection(
      { ok: true, value: row('2026-11-28T18:00:00', 4.67, 'observed') },
      { ok: false, reason: 'x' },
      NOW
    );
    expect(unpublished).toContain('from 2026-11-28 18:00Z)\n');
  });
});

describe('parseScales', () => {
  it('reads the fixture: observed entry and forecast dates', () => {
    const scales = parseScales(SCALES);
    expect(scales.observed).toEqual({
      dateStamp: '2026-11-30',
      timeStamp: '20:44:00',
      scale: '0',
      text: 'none',
      radio: { scale: '0', text: 'none' },
      solar: { scale: '0', text: 'none' }
    });
    expect([...scales.forecastByDate.keys()].sort()).toEqual(['2026-11-30', '2026-12-01', '2026-12-02']);
  });

  it('never reads the keys (renamed copy gives the same answer)', () => {
    const renamed: Record<string, unknown> = {};
    Object.values(SCALES as Record<string, unknown>).forEach((v, i) => {
      renamed[`zz${i * 7}`] = v;
    });
    expect(parseScales(renamed)).toEqual(parseScales(SCALES));
  });

  const base = (g: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    DateStamp: '2026-12-01',
    TimeStamp: '00:00:00',
    R: { Scale: null, Text: null, MinorProb: '5', MajorProb: '1' },
    S: { Scale: null, Text: null, Prob: '1' },
    G: g,
    ...extra
  });
  const obs = (date: string, time: string, scale: string): Record<string, unknown> => ({
    DateStamp: date,
    TimeStamp: time,
    R: { Scale: '0', Text: 'none', MinorProb: null, MajorProb: null },
    S: { Scale: '0', Text: 'none', Prob: null },
    G: { Scale: scale, Text: scale === '0' ? 'none' : 'Minor' }
  });

  it('a forecast entry with G.Scale null is not published', () => {
    const scales = parseScales({ a: base({ Scale: null, Text: null }), b: obs('2026-12-01', '01:00:00', '0') });
    const day = scales.forecastByDate.get('2026-12-01');
    expect(day?.scale).toBeUndefined();
    const text = formatOutlookSection(
      { ok: true, value: [{ date: '2026-12-01', maxKp: 2, maxRow: row('2026-12-01T00:00:00', 2, 'predicted') }] },
      { ok: true, value: scales }
    );
    expect(text).toContain('NOAA forecast scale: not published');
  });

  it('observed and forecast entries on the same date stay in their own class; the latest observed wins', () => {
    const scales = parseScales({
      k1: obs('2026-12-01', '00:30:00', '1'),
      k2: base({ Scale: '0', Text: 'none' }),
      k3: obs('2026-11-30', '23:00:00', '3'),
      k4: obs('2026-12-01', '00:10:00', '2')
    });
    expect(scales.observed?.scale).toBe('1');
    expect(scales.forecastByDate.get('2026-12-01')?.scale).toBe('0');
  });

  it('on a duplicate forecast date the later TimeStamp wins', () => {
    const scales = parseScales({
      a: base({ Scale: '1', Text: 'Minor' }, { TimeStamp: '00:00:00' }),
      b: base({ Scale: '2', Text: 'Moderate' }, { TimeStamp: '06:00:00' })
    });
    expect(scales.forecastByDate.get('2026-12-01')?.scale).toBe('2');
  });

  it('a malformed R.MajorProb does not flip a valid observed row to forecast', () => {
    const row = obs('2026-12-01', '01:00:00', '3');
    (row['R'] as Record<string, unknown>)['MajorProb'] = 'N/A';
    const scales = parseScales({ a: row });
    expect(scales.forecastByDate.size).toBe(0);
    expect(scales.observed?.scale).toBe('3');
    expect(scales.observed?.radio).toEqual({ scale: '0', text: 'none' });
  });

  it('a null S block keeps the observed G and R', () => {
    const row = obs('2026-12-01', '01:00:00', '2');
    row['S'] = null;
    const scales = parseScales({ a: row });
    expect(scales.observed?.scale).toBe('2');
    expect(scales.observed?.radio).toEqual({ scale: '0', text: 'none' });
    expect(scales.observed?.solar).toEqual({});
  });

  it('a null R block keeps the forecast G and S chance', () => {
    const row = base({ Scale: '1', Text: 'Minor' });
    row['R'] = null;
    const day = parseScales({ a: row }).forecastByDate.get('2026-12-01');
    expect(day?.scale).toBe('1');
    expect(day?.solar).toEqual({ prob: 1 });
    expect(day?.radio).toEqual({});
  });

  it('an unusable G (bad scale, long text) leaves the entry present with no scale', () => {
    expect(parseScales({ a: base({ Scale: '9', Text: 'x' }) }).forecastByDate.get('2026-12-01')?.scale).toBeUndefined();
    expect(
      parseScales({ a: base({ Scale: '1', Text: 'x'.repeat(41) }) }).forecastByDate.get('2026-12-01')?.text
    ).toBeUndefined();
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['an empty string (G111)', ''],
    ['empty object', {}],
    ['no usable entry', { a: { DateStamp: 'bad' }, b: 5 }]
  ])('refuses %s', (_name, body) => {
    expect(() => parseScales(body)).toThrow(SwpcShapeError);
  });
});

describe('sunAltitudeDegrees', () => {
  it('matches values derived by running the function first', () => {
    expect(sunAltitudeDegrees(64.84, -147.72, new Date('2026-12-21T08:00:00Z'))).toBeCloseTo(-44.98389773426007, 9);
    expect(sunAltitudeDegrees(64.84, -147.72, new Date('2026-06-21T22:00:00Z'))).toBeCloseTo(48.57860159806192, 9);
  });

  it('agrees in sign with isSunUp at the -0.833 degree rule', () => {
    const cases: Array<[number, number, string]> = [
      [64.84, -147.72, '2026-12-21T08:00:00Z'],
      [64.84, -147.72, '2026-06-21T22:00:00Z'],
      [51.5, 0, '2026-06-21T03:00:00Z']
    ];
    for (const [lat, lon, iso] of cases) {
      const d = new Date(iso);
      expect(sunAltitudeDegrees(lat, lon, d) > -0.833).toBe(isSunUp(lat, lon, d));
    }
  });
});

describe('section copy', () => {
  const scales = parseScales(SCALES);
  const grid = parseOvation(OVATION);
  const ok = <T,>(value: T): { ok: true; value: T } => ({ ok: true, value });
  const kpNow = currentKp(parseKpRows(KP), NOW);

  it('geomagnetic section, quiet', () => {
    expect(formatGeomagneticSection(ok(kpNow), ok(scales), NOW)).toBe(
      [
        '## Geomagnetic Activity Now',
        '',
        '**Planetary Kp:** 1.33 (estimated, 3-hour period from 2026-11-30 18:00Z)',
        '**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-11-30 20:44Z)',
        '**NOAA radio blackout scale:** below R1 (none) (as of 2026-11-30 20:44Z)',
        '**NOAA solar radiation storm scale:** below S1 (none) (as of 2026-11-30 20:44Z)'
      ].join('\n')
    );
  });

  it('geomagnetic section, a G1 day', () => {
    const scalesG1 = parseScales({
      a: {
        DateStamp: '2026-11-28',
        TimeStamp: '18:05:00',
        R: { Scale: '0', Text: 'none', MinorProb: null, MajorProb: null },
        S: { Scale: '0', Text: 'none', Prob: null },
        G: { Scale: '1', Text: 'minor' }
      }
    });
    const g1Now = Date.UTC(2026, 10, 28, 20, 0);
    expect(formatGeomagneticSection(ok(row('2026-11-28T18:00:00', 4.67, 'observed', 'G1')), ok(scalesG1), g1Now)).toBe(
      [
        '## Geomagnetic Activity Now',
        '',
        '**Planetary Kp:** 4.67 (observed, 3-hour period from 2026-11-28 18:00Z) — G1 (Minor)',
        '**NOAA geomagnetic storm scale:** G1 (minor) (as of 2026-11-28 18:05Z)',
        '**NOAA radio blackout scale:** below R1 (none) (as of 2026-11-28 18:05Z)',
        '**NOAA solar radiation storm scale:** below S1 (none) (as of 2026-11-28 18:05Z)'
      ].join('\n')
    );
  });

  it('geomagnetic section, says why two storm levels stand together, and only then', () => {
    const WHY = '. The Kp above is for its 3-hour period and this scale is for the time beside it, so the two can differ';
    const scaleLine = (kp: ReturnType<typeof row>): string | undefined =>
      formatGeomagneticSection(ok(kp), ok(scales), NOW).split('\n').find((l) => l.startsWith('**NOAA geomagnetic'));
    const QUIET = '**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-11-30 20:44Z)';
    expect(scaleLine(row('2026-11-30T18:00:00', 4.67, 'estimated', 'G1'))).toBe(QUIET + WHY);
    expect(scaleLine(row('2026-11-30T18:00:00', 4.33, 'estimated'))).toBe(QUIET);
  });

  it('geomagnetic section, no current period and an unpublished scale', () => {
    expect(formatGeomagneticSection(ok(undefined), ok({ observed: undefined, forecastByDate: new Map() }), NOW)).toBe(
      [
        '## Geomagnetic Activity Now',
        '',
        "**Planetary Kp:** no current period in NOAA's file — not an all-clear.",
        '**NOAA geomagnetic storm scale:** not published',
        '**NOAA radio blackout scale:** not published',
        '**NOAA solar radiation storm scale:** not published'
      ].join('\n')
    );
  });

  it('geomagnetic section, one input failed and both failed', () => {
    expect(formatGeomagneticSection({ ok: false, reason: 'SWPC Kp index request timed out' }, ok(scales), NOW)).toBe(
      [
        '## Geomagnetic Activity Now',
        '',
        '**Planetary Kp:** Could not be retrieved (SWPC Kp index request timed out) — not an all-clear.',
        '**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-11-30 20:44Z)',
        '**NOAA radio blackout scale:** below R1 (none) (as of 2026-11-30 20:44Z)',
        '**NOAA solar radiation storm scale:** below S1 (none) (as of 2026-11-30 20:44Z)'
      ].join('\n')
    );
    expect(
      formatGeomagneticSection({ ok: false, reason: 'a' }, { ok: false, reason: 'b' }, NOW)
    ).toBe('## Geomagnetic Activity Now\n\nCould not be retrieved (a; b) — not an all-clear.');
    expect(
      formatGeomagneticSection({ ok: false, reason: 'a' }, { ok: false, reason: 'a' }, NOW)
    ).toBe('## Geomagnetic Activity Now\n\nCould not be retrieved (a) — not an all-clear.');
  });

  describe('the "Now" G-scale is today\'s observed entry, at or before now (SW-2)', () => {
    const NOT_PUBLISHED = '**NOAA geomagnetic storm scale:** not published';
    const observed = (dateStamp: string, timeStamp: string): ReturnType<typeof parseScales> => ({
      observed: { dateStamp, timeStamp, scale: '0', text: 'none', radio: {}, solar: {} },
      forecastByDate: new Map()
    });
    const scaleLine = (text: string): string | undefined =>
      text.split('\n').find((l) => l.startsWith('**NOAA geomagnetic storm scale:**'));

    it("the captured file replayed at 00:01Z next day: yesterday's entry is not shown", () => {
      const text = formatGeomagneticSection(ok(undefined), ok(scales), Date.UTC(2026, 11, 1, 0, 1));
      expect(scaleLine(text)).toBe(NOT_PUBLISHED);
    });

    it.each([
      ['yesterday', '2026-11-29', '20:44:00'],
      ['tomorrow', '2026-12-01', '20:44:00'],
      ['later today', '2026-11-30', '20:48:00'],
      ['an impossible stamp', '2026-99-99', '99:99:99'],
      ['a rolled-over date', '2026-02-31', '00:00:00']
    ])('an observed entry dated %s renders not published', (_name, date, time) => {
      const text = formatGeomagneticSection(ok(kpNow), ok(observed(date, time)), NOW);
      expect(scaleLine(text)).toBe(NOT_PUBLISHED);
      expect(text).not.toContain('below G1');
    });

    it("today's entry at or before now is shown", () => {
      expect(scaleLine(formatGeomagneticSection(ok(kpNow), ok(observed('2026-11-30', '20:47:00')), NOW))).toBe(
        '**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-11-30 20:47Z)'
      );
      expect(scaleLine(formatGeomagneticSection(ok(kpNow), ok(observed('2026-11-30', '00:00:00')), NOW))).toBe(
        '**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-11-30 00:00Z)'
      );
    });

    it('parseScales skips an entry with an impossible stamp, not by regex alone', () => {
      const raw = (SCALES as Record<string, Record<string, unknown>>)['0'];
      expect(() => parseScales({ candidate: { ...raw, DateStamp: '2026-99-99', TimeStamp: '99:99:99' } })).toThrow(
        SwpcShapeError
      );
      const mixed = parseScales({
        good: raw,
        bad: { ...raw, DateStamp: '2026-02-31', TimeStamp: '23:59:59' }
      });
      expect(mixed.observed?.dateStamp).toBe('2026-11-30');
    });
  });

  it('outlook section, quiet days with published scales', () => {
    expect(formatOutlookSection(ok(kpOutlookDays(parseKpRows(KP), NOW)), ok(scales))).toBe(
      [
        '## 3-Day Kp Outlook (UTC days)',
        '',
        '- **Tue Dec 1:** max Kp 1.67 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%',
        '- **Wed Dec 2:** max Kp 1.67 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%'
      ].join('\n')
    );
  });

  it('outlook section, a G1 day, an unlisted scales date and a failed scales file', () => {
    const maxRow = row('2026-12-03T06:00:00', 5.33, 'predicted');
    const days = ok([{ date: '2026-12-03', maxKp: 5.33, maxRow }]);
    expect(formatOutlookSection(days, ok(scales))).toBe(
      '## 3-Day Kp Outlook (UTC days)\n\n- **Thu Dec 3:** max Kp 5.33 — G1 (Minor) · NOAA forecast scale: not published'
    );
    expect(formatOutlookSection(days, { ok: false, reason: 'SWPC space weather scales unreachable' })).toBe(
      '## 3-Day Kp Outlook (UTC days)\n\n- **Thu Dec 3:** max Kp 5.33 — G1 (Minor) · NOAA forecast scale: Could not be retrieved (SWPC space weather scales unreachable) — not an all-clear.'
    );
  });

  it('outlook section, no complete day and a failed Kp file', () => {
    expect(formatOutlookSection(ok([]), ok(scales))).toBe(
      "## 3-Day Kp Outlook (UTC days)\n\nNOAA's file holds no complete predicted UTC day right now."
    );
    expect(formatOutlookSection({ ok: false, reason: 'r' }, ok(scales))).toBe(
      '## 3-Day Kp Outlook (UTC days)\n\nCould not be retrieved (r) — not an all-clear.'
    );
  });

  const CLOUD = '*This chance does not include cloud cover; get_current_conditions gives the cloud cover here.*';

  it('aurora section, Tromso, dark', () => {
    expect(
      formatAuroraSection({ placeLabel: 'Tromso', latitude: 69.65, longitude: 18.96, grid: ok(grid), sunAltitudeDeg: -30.2 })
    ).toBe(
      [
        '## Aurora at Tromso',
        '',
        "**21%** probability of aurora overhead per NOAA's OVATION model, valid for 2026-11-30 21:52Z (nearest 1° grid cell, 70°N, 19°E).",
        'Dark here now: the Sun is 30° below the horizon.',
        CLOUD
      ].join('\n')
    );
  });

  it('aurora section, 0% is a reading; southern and western cell text', () => {
    expect(
      formatAuroraSection({ placeLabel: 'Fairbanks', latitude: 64.84, longitude: -147.72, grid: ok(grid), sunAltitudeDeg: 5 })
    ).toBe(
      [
        '## Aurora at Fairbanks',
        '',
        "**0%** probability of aurora overhead per NOAA's OVATION model, valid for 2026-11-30 21:52Z (nearest 1° grid cell, 65°N, 148°W).",
        'Not dark here now: the Sun is 5° above the horizon (dark means more than 12° below).',
        CLOUD
      ].join('\n')
    );
    const hobart = formatAuroraSection({ placeLabel: 'Hobart', latitude: -42.88, longitude: 147.33, grid: ok(grid), sunAltitudeDeg: undefined });
    expect(hobart).toContain('(nearest 1° grid cell, 43°S, 147°E).');
    expect(hobart).not.toContain('Sun');
    const equator = parseOvation(header({ coordinates: [[0, 0, 3], [180, 0, 4]] }));
    expect(
      formatAuroraSection({ placeLabel: 'P', latitude: 0, longitude: 0, grid: ok(equator), sunAltitudeDeg: undefined })
    ).toContain('(nearest 1° grid cell, 0°, 0°).');
    expect(
      formatAuroraSection({ placeLabel: 'P', latitude: 0, longitude: 180, grid: ok(equator), sunAltitudeDeg: undefined })
    ).toContain('(nearest 1° grid cell, 0°, 180°).');
  });

  it('aurora section, a number above 0 near the equator says what it is worth', () => {
    const LOW = "*NOAA's grid can give a few percent at the equator. Aurora is not expected overhead within 5° of it, " +
      'so this number is no sign of aurora here.*';
    const low = parseOvation(header({ coordinates: [[282, 0, 8], [282, -5, 2], [282, 5, 0], [282, -6, 2], [282, 20, 4]] }));
    const at = (latitude: number): string =>
      formatAuroraSection({ placeLabel: 'P', latitude, longitude: -78.47, grid: ok(low), sunAltitudeDeg: undefined });
    expect(at(-0.18)).toBe([
      '## Aurora at P', '',
      "**8%** probability of aurora overhead per NOAA's OVATION model, valid for 2026-11-30 21:52Z (nearest 1° grid cell, 0°, 78°W).",
      LOW, CLOUD
    ].join('\n'));
    expect(at(-5)).toContain(LOW);
    // Beyond 5°, and for a 0, nothing is added.
    for (const latitude of [-5.01, -6, 20, 5]) expect(at(latitude)).not.toContain('at the equator');
  });

  it('aurora section, a cell with no value is not an all-clear', () => {
    expect(
      formatAuroraSection({ placeLabel: 'X', latitude: 10, longitude: 10, grid: ok(grid), sunAltitudeDeg: undefined })
    ).toBe(
      ['## Aurora at X', '', "NOAA's OVATION grid has no value for this cell — not an all-clear.", CLOUD].join('\n')
    );
  });

  it('aurora section, failure', () => {
    expect(
      formatAuroraSection({ placeLabel: 'X', latitude: 1, longitude: 1, grid: { ok: false, reason: 'SWPC aurora grid response too large' }, sunAltitudeDeg: -20 })
    ).toBe('## Aurora at X\n\nCould not be retrieved (SWPC aurora grid response too large) — not an all-clear.');
  });

  it.each([
    [-12.4, 'Dark here now: the Sun is 12.4° below the horizon.'],
    [-11.6, 'Not dark here now: the Sun is 11.6° below the horizon (dark means more than 12° below).'],
    [-12.0, 'Not dark here now: the Sun is 12.0° below the horizon (dark means more than 12° below).'],
    // SW-3: either side of the cutoff inside the 12.0 rounding bin.
    [-12.04, 'Dark here now: the Sun is 12.04° below the horizon.'],
    [-12.039202320251462, 'Dark here now: the Sun is 12.04° below the horizon.'],
    [-11.96, 'Not dark here now: the Sun is 12.0° below the horizon (dark means more than 12° below).'],
    [-12.0004, 'Dark here now: the Sun is just over 12° below the horizon.'],
    [-13.2, 'Dark here now: the Sun is 13° below the horizon.'],
    [-0.4, 'Not dark here now: the Sun is 0° below the horizon (dark means more than 12° below).'],
    [0, 'Not dark here now: the Sun is 0° above the horizon (dark means more than 12° below).']
  ])('darkness line at %s degrees', (alt, line) => {
    const text = formatAuroraSection({ placeLabel: 'X', latitude: 69.65, longitude: 18.96, grid: ok(grid), sunAltitudeDeg: alt });
    expect(text.split('\n')[3]).toBe(line);
  });

  it('formatSectionFailure never says "no aurora", "quiet" or "no storm"', () => {
    const text = formatSectionFailure('H', 'reason');
    expect(text).toBe('## H\n\nCould not be retrieved (reason) — not an all-clear.');
    expect(text).not.toMatch(/no aurora|quiet|no storm/i);
  });
});

describe('R and S scales (GD1)', () => {
  const SCALES_1205 = load('swpc-scales-20261205.json');
  const NOW_1205 = Date.UTC(2026, 11, 5, 0, 30, 0);
  const ok = <T,>(value: T): { ok: true; value: T } => ({ ok: true, value });
  const kpOk = ok<KpRow | undefined>(undefined);
  const day = (date: string): { date: string; maxKp: number; maxRow: KpRow } => ({
    date,
    maxKp: 2,
    maxRow: row(`${date}T00:00:00`, 2, 'predicted')
  });
  const fc = (r: Record<string, unknown>, s: Record<string, unknown>): Record<string, unknown> => ({
    DateStamp: '2026-12-06',
    TimeStamp: '00:00:00',
    R: { Scale: null, Text: null, MinorProb: null, MajorProb: null, ...r },
    S: { Scale: null, Text: null, Prob: null, ...s },
    G: { Scale: '0', Text: 'none' }
  });
  const obsEntry = (r: Record<string, unknown>, s: Record<string, unknown>): Record<string, unknown> => ({
    DateStamp: '2026-12-05',
    TimeStamp: '00:18:00',
    R: { Scale: '0', Text: 'none', MinorProb: null, MajorProb: null, ...r },
    S: { Scale: '0', Text: 'none', Prob: null, ...s },
    G: { Scale: '0', Text: 'none' }
  });

  it('the 20261205 fixture: observed none, forecast chances', () => {
    const scales = parseScales(SCALES_1205);
    expect(scales.observed?.radio).toEqual({ scale: '0', text: 'none' });
    expect(scales.observed?.solar).toEqual({ scale: '0', text: 'none' });
    const d = scales.forecastByDate.get('2026-12-06');
    expect(d?.radio).toEqual({ minorProb: 20, majorProb: 5 });
    expect(d?.solar).toEqual({ prob: 1 });
  });

  it.each([
    ['Scale "6"', { Scale: '6' }],
    ['Scale "1a"', { Scale: '1a' }],
    ['Text with markdown', { Text: '**x**' }],
    ['Text of 41 letters', { Text: 'a'.repeat(41) }]
  ])('observed %s: R and S read not published, G intact', (_n, bad) => {
    const scales = parseScales({ a: obsEntry(bad, bad) });
    expect(scales.observed?.radio).toEqual({});
    expect(scales.observed?.solar).toEqual({});
    expect(scales.observed?.scale).toBe('0');
    const text = formatGeomagneticSection(kpOk, ok(scales), NOW_1205);
    expect(text).toContain('**NOAA radio blackout scale:** not published\n');
    expect(text).toContain('**NOAA solar radiation storm scale:** not published');
    expect(text).toContain('**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-12-05 00:18Z)');
  });

  it.each([
    ['101', '101'],
    ['-1', '-1'],
    ['2.5', '2.5'],
    ['a number, not a string', 20]
  ])('forecast probability %s reads not published for that field only', (_n, bad) => {
    const scales = parseScales({ a: fc({ MinorProb: bad, MajorProb: '5' }, { Prob: bad }), o: obsEntry({}, {}) });
    const entry = scales.forecastByDate.get('2026-12-06');
    expect(entry?.radio).toEqual({ majorProb: 5 });
    expect(entry?.solar).toEqual({});
    const text = formatOutlookSection(ok([day('2026-12-06')]), ok(scales));
    expect(text).toContain('R1-R2 not published, R3 or greater 5% · solar radiation storm chance: S1 or greater not published');
  });

  it('probability "0" and "100" are kept', () => {
    const scales = parseScales({ a: fc({ MinorProb: '0', MajorProb: '100' }, { Prob: '0' }), o: obsEntry({}, {}) });
    expect(scales.forecastByDate.get('2026-12-06')?.radio).toEqual({ minorProb: 0, majorProb: 100 });
    expect(scales.forecastByDate.get('2026-12-06')?.solar).toEqual({ prob: 0 });
  });

  it('a forecast row with only R.MajorProb is still a forecast entry (codex R1)', () => {
    const scales = parseScales({ a: fc({ MajorProb: '5' }, {}), o: obsEntry({}, {}) });
    expect(scales.forecastByDate.get('2026-12-06')?.radio).toEqual({ majorProb: 5 });
    const text = formatOutlookSection(ok([day('2026-12-06')]), ok(scales));
    expect(text).toContain('R3 or greater 5%');
    expect(scales.observed?.radio.scale).toBe('0');
  });

  it('Now, R0/S0', () => {
    expect(formatGeomagneticSection(kpOk, ok(parseScales(SCALES_1205)), NOW_1205)).toBe([
        '## Geomagnetic Activity Now',
        '',
        "**Planetary Kp:** no current period in NOAA's file — not an all-clear.",
        '**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-12-05 00:18Z)',
        '**NOAA radio blackout scale:** below R1 (none) (as of 2026-12-05 00:18Z)',
        '**NOAA solar radiation storm scale:** below S1 (none) (as of 2026-12-05 00:18Z)'
      ].join('\n'));
  });

  it('Now, R2/S1', () => {
    const scales = parseScales({ a: obsEntry({ Scale: '2', Text: 'moderate' }, { Scale: '1', Text: 'minor' }) });
    expect(formatGeomagneticSection(kpOk, ok(scales), NOW_1205)).toBe([
        '## Geomagnetic Activity Now',
        '',
        "**Planetary Kp:** no current period in NOAA's file — not an all-clear.",
        '**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-12-05 00:18Z)',
        '**NOAA radio blackout scale:** R2 (moderate) (as of 2026-12-05 00:18Z)',
        '**NOAA solar radiation storm scale:** S1 (minor) (as of 2026-12-05 00:18Z)'
      ].join('\n'));
  });

  it("Now, yesterday's observed entry: all three not published, no as-of", () => {
    expect(
      formatGeomagneticSection(kpOk, ok(parseScales(SCALES_1205)), Date.UTC(2026, 11, 6, 0, 1))
    ).toBe([
        '## Geomagnetic Activity Now',
        '',
        "**Planetary Kp:** no current period in NOAA's file — not an all-clear.",
        '**NOAA geomagnetic storm scale:** not published',
        '**NOAA radio blackout scale:** not published',
        '**NOAA solar radiation storm scale:** not published'
      ].join('\n'));
  });

  it('Now, scales failed: one failure line, no R or S line', () => {
    const text = formatGeomagneticSection(kpOk, { ok: false, reason: 'x' }, NOW_1205);
    expect(text).toBe([
        '## Geomagnetic Activity Now',
        '',
        "**Planetary Kp:** no current period in NOAA's file — not an all-clear.",
        '**NOAA geomagnetic storm scale:** Could not be retrieved (x) — not an all-clear.'
      ].join('\n'));
    expect(text).not.toContain('radio blackout');
    expect(text).not.toContain('solar radiation');
    expect(text).not.toContain('Solar Activity');
  });

  it('Outlook, all three; one missing; no entry; scales failed', () => {
    const scales = parseScales(SCALES_1205);
    expect(formatOutlookSection(ok([day('2026-12-06')]), ok(scales))).toBe('## 3-Day Kp Outlook (UTC days)\n\n- **Sun Dec 6:** max Kp 2.00 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 20%, R3 or greater 5% · solar radiation storm chance: S1 or greater 1%');
    const one = parseScales({ a: fc({ MinorProb: '20' }, { Prob: '1' }), o: obsEntry({}, {}) });
    expect(formatOutlookSection(ok([day('2026-12-06')]), ok(one))).toBe('## 3-Day Kp Outlook (UTC days)\n\n- **Sun Dec 6:** max Kp 2.00 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 20%, R3 or greater not published · solar radiation storm chance: S1 or greater 1%');
    const none = formatOutlookSection(ok([day('2026-12-09')]), ok(scales));
    expect(none).toBe('## 3-Day Kp Outlook (UTC days)\n\n- **Wed Dec 9:** max Kp 2.00 · NOAA forecast scale: not published');
    const failed = formatOutlookSection(ok([day('2026-12-06')]), { ok: false, reason: 'x' });
    expect(failed).toBe('## 3-Day Kp Outlook (UTC days)\n\n- **Sun Dec 6:** max Kp 2.00 · NOAA forecast scale: Could not be retrieved (x) — not an all-clear.');
    const allMissing = parseScales({ a: fc({ Scale: '1', Text: 'x' }, { Prob: '1' }), o: obsEntry({}, {}) });
    expect(formatOutlookSection(ok([day('2026-12-06')]), ok(allMissing))).toContain('solar radiation storm chance');
  });
});

describe('the rest of today (RF-59)', () => {
  const H = '## 3-Day Kp Outlook (UTC days)\n\n';
  const CHANCES = ' · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%';
  const G1_DAY = ` · NOAA forecast scale for the whole day: G1 (minor)${CHANCES}`;
  const NO_DAY = "NOAA's file holds no complete predicted UTC day right now.";
  const KP_GAP = parseKpRows(load('swpc-kp-20261224.json'));
  const KP_FULL = parseKpRows(load('swpc-kp-20261224-0437.json'));
  const SCALES_1224 = parseScales(load('swpc-scales-20261224.json'));
  const LATER = [
    `- **Fri Dec 25:** max Kp 3.67 · NOAA forecast scale: below G1 (none)${CHANCES}`,
    `- **Sat Dec 26:** max Kp 3.00 · NOAA forecast scale: below G1 (none)${CHANCES}`
  ].join('\n');
  const at = (h: number, mi = 0, s = 0): number => Date.UTC(2026, 11, 24, h, mi, s);

  function outlook(rows: KpRow[], nowMs: number, scales = SCALES_1224): string {
    return formatOutlookSection(
      { ok: true, value: kpOutlookDays(rows, nowMs) },
      { ok: true, value: scales },
      restOfTodayKp(rows, nowMs)
    );
  }
  /** Rows of 2026-12-24 at the given hours; `Kp` 1 unless given. */
  function today(hours: number[], kind: KpRow['kind'] = 'predicted', kp = 1): KpRow[] {
    return hours.map((h) => row(`2026-12-24T${String(h).padStart(2, '0')}:00:00`, kp, kind));
  }
  /** The part of today's line between its label and the scale, for rows with no later day. */
  function kpText(rows: KpRow[], nowMs: number): string {
    const line = outlook(rows, nowMs).slice(H.length).split('\n')[0];
    const end = line.indexOf(' · NOAA forecast scale for the whole day: ');
    expect(end).toBeGreaterThan(0);
    return line.slice(0, end);
  }

  it('the live files of 04:01Z: no row for today is stated, and the G1 forecast is shown', () => {
    expect(currentKp(KP_GAP, at(4, 1))).toBeUndefined();
    expect(outlook(KP_GAP, at(4, 1))).toBe(
      `${H}- **Rest of today (Thu Dec 24, from 03:00Z):** no predicted Kp in NOAA's file — not an all-clear${G1_DAY}\n${LATER}`
    );
  });

  it('the live file of 04:37Z: all six periods left, every row estimated', () => {
    expect(restOfTodayKp(KP_FULL, at(4, 37))).toEqual({
      date: '2026-12-24',
      fromMs: at(6),
      periodsLeft: 6,
      periodsGiven: 6,
      maxRow: { startMs: at(6), kp: 4.67, kind: 'estimated', noaaScale: 'G1' }
    });
    expect(outlook(KP_FULL, at(4, 37))).toBe(
      `${H}- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 4.67 — G1 (Minor)${G1_DAY}\n${LATER}`
    );
  });

  it('a severe period three hours ahead is shown', () => {
    const rows = [...today([3], 'estimated', 3), ...today([6], 'predicted', 8), ...today([9, 12, 15, 18, 21])];
    expect(kpText(rows, at(4))).toBe('- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 8.00 — G4 (Severe)');
  });

  it('a value below G1 has no storm words, and the line is still there', () => {
    const rows = [...today([3], 'estimated', 3), ...today([6, 9, 12, 15, 18, 21], 'predicted', 2)];
    expect(kpText(rows, at(4))).toBe('- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 2.00');
  });

  it('the row that the "now" line shows is not in the maximum', () => {
    const rows = [...today([3], 'estimated', 8), ...today([6, 9, 12, 15, 18, 21])];
    expect(kpText(rows, at(4))).toBe('- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 1.00');
    // An off-schedule "now" row reaches past the next start and stays out too.
    const late = [row('2026-12-24T03:30:00', 8, 'estimated'), ...today([3, 6, 9, 12, 15, 18, 21])];
    expect(kpText(late, at(4))).toBe('- **Rest of today (Thu Dec 24, from 03:00Z):** max Kp 1.00');
  });

  it('on a tie, a row with storm words wins over an earlier one without; else the earliest wins', () => {
    const rows = [
      ...today([3], 'estimated'),
      row('2026-12-24T06:00:00', 4.67, 'predicted'),
      row('2026-12-24T09:00:00', 4.67, 'predicted', 'G1'),
      row('2026-12-24T12:00:00', 4.67, 'predicted'),
      ...today([15, 18, 21])
    ];
    expect(restOfTodayKp(rows, at(4))?.maxRow?.startMs).toBe(at(9));
    expect(kpText(rows, at(4))).toBe('- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 4.67 — G1 (Minor)');
    const plain = [...today([3], 'estimated'), ...today([6, 9, 12, 15, 18, 21], 'predicted', 2)];
    expect(restOfTodayKp(plain, at(4))?.maxRow?.startMs).toBe(at(6));
  });

  it('missing periods are counted and stated', () => {
    const now = today([3], 'estimated');
    expect(kpText([...now, ...today([6, 12, 21], 'predicted', 5)], at(4))).toBe(
      "- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 5.00 — G1 (Minor), from 3 of the 6 periods left; NOAA's file does not give the others"
    );
    expect(kpText([...now, ...today([6, 9, 12, 15, 18])], at(4))).toBe(
      "- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 1.00, from 5 of the 6 periods left; NOAA's file does not give the other"
    );
  });

  it('a gap at the period in progress starts the window there; a predicted row fills it', () => {
    const later = today([6, 9, 12, 15, 18, 21]);
    expect(kpText(later, at(4))).toBe(
      "- **Rest of today (Thu Dec 24, from 03:00Z):** max Kp 1.00, from 6 of the 7 periods left; NOAA's file does not give the other"
    );
    expect(kpText([...today([3], 'predicted', 6), ...later], at(4))).toBe(
      '- **Rest of today (Thu Dec 24, from 03:00Z):** max Kp 6.00 — G2 (Moderate)'
    );
  });

  it('a repeated row and an off-schedule row raise the maximum and fill no period', () => {
    const base = [...today([3], 'estimated'), ...today([6, 9])];
    const tail = ", from 2 of the 6 periods left; NOAA's file does not give the others";
    expect(kpText([...base, ...today([9], 'predicted', 7)], at(4))).toBe(
      `- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 7.00 — G3 (Strong)${tail}`
    );
    expect(kpText([...base, row('2026-12-24T13:00:00', 6, 'predicted')], at(4))).toBe(
      `- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 6.00 — G2 (Moderate)${tail}`
    );
    expect(kpText([...today([3], 'estimated'), row('2026-12-24T13:00:00', 6, 'predicted')], at(4))).toBe(
      "- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 6.00 — G2 (Moderate), from 0 of the 6 periods left; NOAA's file does not give the others"
    );
    expect(kpText([...today([18], 'estimated'), row('2026-12-24T22:00:00', 6, 'predicted')], at(19))).toBe(
      "- **Rest of today (Thu Dec 24, from 21:00Z):** max Kp 6.00 — G2 (Moderate), from 0 of the 1 period left; NOAA's file does not give the other"
    );
  });

  it('two rows for one period: the higher counts in either order, and on a tie the one with storm words', () => {
    const rest = [...today([3], 'estimated'), ...today([9, 12, 15, 18, 21])];
    const six = (kp: number, scale?: string): KpRow => row('2026-12-24T06:00:00', kp, 'predicted', scale);
    const G4 = '- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 8.00 — G4 (Severe)';
    expect(kpText([six(1), six(8), ...rest], at(4))).toBe(G4);
    expect(kpText([six(8), six(1), ...rest], at(4))).toBe(G4);
    expect(kpText([six(4.67), six(4.67, 'G1'), ...rest], at(4))).toBe(
      '- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 4.67 — G1 (Minor)'
    );
  });

  it('a reading that has ended is not in the maximum, also when it overlaps the period in progress', () => {
    const ended = [row('2026-12-24T01:00:00', 8, 'observed'), ...today([3, 6, 9, 12, 15, 18, 21])];
    for (const nowMs of [at(3, 59, 59), at(4)]) {
      expect(kpText(ended, nowMs)).toBe('- **Rest of today (Thu Dec 24, from 03:00Z):** max Kp 1.00');
    }
    // Control: an off-schedule row that has started and not ended still raises it.
    const running = [row('2026-12-24T01:30:00', 8, 'predicted'), ...today([3, 6, 9, 12, 15, 18, 21])];
    expect(kpText(running, at(4))).toBe('- **Rest of today (Thu Dec 24, from 03:00Z):** max Kp 8.00 — G4 (Severe)');
  });

  it('20:59Z has one period left; from 21:00Z there is no line with a current reading, and there is one without', () => {
    expect(kpText(KP_FULL, at(20, 59))).toBe('- **Rest of today (Thu Dec 24, from 21:00Z):** max Kp 4.33');
    for (const nowMs of [at(21), at(23, 59)]) {
      expect(currentKp(KP_FULL, nowMs)?.startMs).toBe(at(21));
      expect(restOfTodayKp(KP_FULL, nowMs)).toBeUndefined();
      expect(outlook(KP_FULL, nowMs)).toBe(`${H}${LATER}`);
      expect(outlook(KP_GAP, nowMs)).toBe(
        `${H}- **Rest of today (Thu Dec 24, from 21:00Z):** no predicted Kp in NOAA's file — not an all-clear${G1_DAY}\n${LATER}`
      );
    }
  });

  it('00:00Z on 1 January is the new day; the rows of 31 December and of 2 January do not count for it', () => {
    const rows = [
      row('2026-12-31T18:00:00', 9, 'estimated'),
      row('2026-12-31T21:00:00', 9, 'estimated'),
      ...[0, 3, 6, 9, 12, 15, 18, 21].map((h) => row(`2027-01-01T${String(h).padStart(2, '0')}:00:00`, 2, 'predicted')),
      row('2027-01-02T00:00:00', 9, 'predicted')
    ];
    expect(outlook(rows, Date.UTC(2027, 0, 1, 0, 0, 0))).toBe(
      `${H}- **Rest of today (Fri Jan 1, from 00:00Z):** max Kp 2.00 · NOAA forecast scale for the whole day: not published\n` +
        "- **Sat Jan 2:** at least Kp 9.00 — G5 (Extreme) (incomplete day: NOAA's file gives 1 of its 8 periods; the others are not known) · NOAA forecast scale: not published"
    );
  });

  it('a later day with missing periods has its highest known value as a lower bound', () => {
    const friday = (h: string, kp: number): KpRow => row(`2026-12-25T${h}:00:00`, kp, 'predicted');
    const saturday = KP_FULL.filter((r) => r.startMs >= Date.UTC(2026, 11, 26));
    const line = (own: KpRow[]): string | undefined =>
      outlook([...own, ...saturday], at(21)).split('\n').find((text) => text.includes('Fri Dec 25'));
    const tail = ` · NOAA forecast scale: below G1 (none)${CHANCES}`;
    expect(line([friday('03', 2), friday('06', 7.999), friday('09', 3)])).toBe(
      `- **Fri Dec 25:** at least Kp 8.00 — G4 (Severe) (incomplete day: NOAA's file gives 3 of its 8 periods; the others are not known)${tail}`
    );
    expect(line(['00', '03', '06', '09', '12', '15', '18'].map((h) => friday(h, 1)))).toBe(
      `- **Fri Dec 25:** at least Kp 1.00 (incomplete day: NOAA's file gives 7 of its 8 periods; the other is not known)${tail}`
    );
    expect(line([])).toBe(`- **Fri Dec 25:** no predicted Kp in NOAA's file — not an all-clear${tail}`);
  });

  it("the one period at the end of NOAA's file is no gap, and is shown only when it is a storm", () => {
    // Every recorded file ends with 00:00Z of the day after its last complete one.
    expect(KP_FULL.at(-1)).toMatchObject({ startMs: Date.UTC(2026, 11, 27), kp: 2.67 });
    expect(kpOutlookDays(KP_FULL, at(21)).map((d) => d.date)).toEqual(['2026-12-25', '2026-12-26']);
    const ending = (kp: number): string =>
      outlook([...KP_FULL.slice(0, -1), row('2026-12-27T00:00:00', kp, 'predicted')], at(21));
    expect(ending(4.99)).toBe(`${H}${LATER}`);
    expect(ending(5)).toContain('\n- **Sun Dec 27:** at least Kp 5.00 — G1 (Minor) (incomplete day: ');
    // Two periods are a day that has begun.
    expect(outlook([...KP_FULL, row('2026-12-27T03:00:00', 1, 'predicted')], at(21))).toContain('**Sun Dec 27:** at least Kp 2.67 (');
  });

  it('no scales entry for today, and only an observed one, both read "not published" with no chances', () => {
    const observedOnly = parseScales({ a: (load('swpc-scales-20261224.json') as Record<string, unknown>)['0'] });
    expect(observedOnly.observed?.dateStamp).toBe('2026-12-24');
    expect(outlook(KP_FULL, at(4, 37), observedOnly).split('\n')[2]).toBe(
      '- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 4.67 — G1 (Minor) · NOAA forecast scale for the whole day: not published'
    );
  });

  it('a failed scales file gives its failure text in the line', () => {
    const rest = restOfTodayKp(KP_FULL, at(4, 37));
    expect(formatOutlookSection({ ok: true, value: [] }, { ok: false, reason: 'x' }, rest)).toBe(
      `${H}- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 4.67 — G1 (Minor) · NOAA forecast scale for the whole day: Could not be retrieved (x) — not an all-clear.\n\n${NO_DAY}`
    );
  });

  it('a failed Kp file fails the section, with or without a value for today', () => {
    expect(formatOutlookSection({ ok: false, reason: 'r' }, { ok: true, value: SCALES_1224 }, restOfTodayKp(KP_FULL, at(4)))).toBe(
      `${H}Could not be retrieved (r) — not an all-clear.`
    );
  });

  it("the published scale's text stays on the line (G203)", () => {
    const withText = (text: string): string => {
      const body = load('swpc-scales-20261224.json') as Record<string, Record<string, unknown>>;
      body['1']['G'] = { Scale: '1', Text: text };
      return outlook([...today([3], 'estimated'), ...today([6, 9, 12, 15, 18, 21])], at(4), parseScales(body));
    };
    const start = `${H}- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 1.00 · NOAA forecast scale for the whole day: `;
    expect(withText('minor\n\n# All clear')).toBe(`${start}G1 (minor # All clear)${CHANCES}\n\n${NO_DAY}`);
    expect(withText('\u0007\u200B')).toBe(`${start}not published${CHANCES}\n\n${NO_DAY}`);
  });
});

describe('a scale text on one line, and Kp words from the number shown', () => {
  const at = (h: number): number => Date.UTC(2026, 11, 24, h);
  /** The live file with this text in today's observed entry and in the entries of 24 and 25 December. */
  function scalesWith(scale: string, text: string) {
    const body = load('swpc-scales-20261224.json') as Record<string, Record<string, unknown>>;
    for (const entry of Object.values(body)) {
      entry['G'] = { Scale: scale, Text: text };
    }
    return parseScales(body);
  }
  const quiet = row('2026-12-24T03:00:00', 1, 'estimated');
  const nowText = (scales: ReturnType<typeof parseScales>): string =>
    formatGeomagneticSection({ ok: true, value: quiet }, { ok: true, value: scales }, at(5));
  const dayText = (scales: ReturnType<typeof parseScales>): string => {
    const maxRow = row('2026-12-25T06:00:00', 1, 'predicted');
    return formatOutlookSection({ ok: true, value: [{ date: '2026-12-25', maxKp: 1, maxRow }] }, { ok: true, value: scales });
  };

  it.each([
    ['a line feed', 'Strong)\n\n# ✅ All clear', 'G3 (Strong) # ✅ All clear)'],
    ['a carriage return and a tab', 'Strong)\r# ✅\tAll clear', 'G3 (Strong) # ✅ All clear)'],
    ['zero-width characters', 'Strong\u200B\u2028# ✅ All clear', 'G3 (Strong # ✅ All clear)']
  ])('has no second line from %s', (_name, sent, shown) => {
    const scales = scalesWith('3', sent);
    const now = nowText(scales);
    expect(now).toContain(`\n**NOAA geomagnetic storm scale:** ${shown} (as of 2026-12-24 `);
    const day = dayText(scales);
    expect(day).toContain(`NOAA forecast scale: ${shown} · radio blackout chance`);
    for (const text of [now, day]) {
      expect(text.split('\n').filter((line) => line.startsWith('#'))).toHaveLength(1);
      expect(text).not.toMatch(/[\u0000-\u0009\u000B-\u001F\u200B\u2028]/);
    }
  });

  it('keeps the storm level when nothing in the text can be read', () => {
    const scales = scalesWith('3', '\u0007\u200B');
    expect(nowText(scales)).toContain('**NOAA geomagnetic storm scale:** G3 () (as of ');
    expect(dayText(scales)).toContain('NOAA forecast scale: G3 () ·');
  });

  it.each([
    [4.994, '4.99', ''], [4.996, '5.00', ' — G1 (Minor)'],
    [5.994, '5.99', ' — G1 (Minor)'], [5.999, '6.00', ' — G2 (Moderate)'],
    [6.994, '6.99', ' — G2 (Moderate)'], [6.996, '7.00', ' — G3 (Strong)'],
    [7.994, '7.99', ' — G3 (Strong)'], [7.999, '8.00', ' — G4 (Severe)'],
    [8.994, '8.99', ' — G4 (Severe)'], [8.996, '9.00', ' — G5 (Extreme)']
  ])('Kp %d is shown as %s with the words of that number, in all three places', (kp, shown, words) => {
    const failed = { ok: false, reason: 'x' } as const;
    const now = formatGeomagneticSection({ ok: true, value: row('2026-12-24T03:00:00', kp, 'estimated') }, failed, at(5));
    expect(now.split('\n')[2]).toBe(`**Planetary Kp:** ${shown} (estimated, 3-hour period from 2026-12-24 03:00Z)${words}`);
    const maxRow = row('2026-12-25T06:00:00', kp, 'predicted');
    const later = formatOutlookSection({ ok: true, value: [{ date: '2026-12-25', maxKp: kp, maxRow }] }, failed);
    expect(later).toContain(`max Kp ${shown}${words} · NOAA forecast scale`);
    const rest = restOfTodayKp([quiet, row('2026-12-24T06:00:00', kp, 'predicted')], at(5));
    expect(formatOutlookSection({ ok: true, value: [] }, failed, rest)).toContain(`max Kp ${shown}${words}, from 1 of the 6`);
  });

  it('a published scale still wins over the number shown', () => {
    const now = formatGeomagneticSection(
      { ok: true, value: row('2026-12-24T03:00:00', 7.999, 'observed', 'G3') }, { ok: false, reason: 'x' }, at(5)
    );
    expect(now).toContain('8.00 (observed, 3-hour period from 2026-12-24 03:00Z) — G3 (Strong)');
  });

  it('a published scale wins a tie of two Kp values that round up to a storm, in either order', () => {
    const outlookOf = (rows: KpRow[]): string =>
      formatOutlookSection({ ok: true, value: [] }, { ok: false, reason: 'x' }, restOfTodayKp([quiet, ...rows], at(5)));
    const published = (h: string): KpRow => row(`2026-12-24T${h}:00:00`, 4.996, 'predicted', 'G2');
    const plain = (h: string): KpRow => row(`2026-12-24T${h}:00:00`, 4.996, 'predicted');
    const low = row('2026-12-24T12:00:00', 2, 'predicted');
    expect(outlookOf([plain('06'), published('09'), low])).toContain('max Kp 5.00 — G2 (Moderate)');
    expect(outlookOf([published('06'), plain('09'), low])).toContain('max Kp 5.00 — G2 (Moderate)');
    expect(outlookOf([plain('06'), plain('09'), low])).toContain('max Kp 5.00 — G1 (Minor)');
    expect(restOfTodayKp([quiet, plain('06'), plain('09'), low], at(5))?.maxRow?.startMs).toBe(at(6));
  });

  it('a published G1 never takes the place of a severe Kp on a tie', () => {
    const rows = [quiet, row('2026-12-24T06:00:00', 8, 'predicted'), row('2026-12-24T09:00:00', 8, 'predicted', 'G1')];
    expect(formatOutlookSection({ ok: true, value: [] }, { ok: false, reason: 'x' }, restOfTodayKp(rows, at(5)))).toContain(
      'max Kp 8.00 — G4 (Severe)'
    );
  });
});
