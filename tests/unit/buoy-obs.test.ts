import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { calculateDistance } from '../../src/utils/distance.js';
import {
  BUOY_CAP_KM,
  BUOY_FUTURE_SKEW_MS,
  BUOY_MAX_AGE_HOURS,
  NDBC_MAX_RESPONSE_BYTES,
  NDBC_MAX_ROWS,
  formatBuoyLines,
  parseLatestObs,
  selectNearestBuoy,
  type BuoyRow,
  type NearestBuoy,
} from '../../src/utils/buoyObs.js';
import { PART_HEADINGS } from '../../src/utils/tides.js';

/*
 * Fixture: tests/fixtures/ndbc-latest-obs.txt, 23 rows trimmed from the live capture of 2026-11-29 05:21Z.
 * Frozen clock (G67): NOW is 05:02Z, just after the newest fixture row (46181 and 15009's neighbours, 05:00Z).
 * Rows edited after capture (a header comment is not possible in this format):
 *   - 44029: the live row carried only WTMP 10.4; that value is blanked to MM, giving the all-`MM` row.
 *   - BUZM3: time moved 04:00 -> 01:00, giving a row 4 h 2 min old against NOW (stale).
 * Live rows used as captured: 44025 (waves only), 22101 and 22103 (DPD 0 beside a real height),
 * 46181 (WVHT 0.0 and PTDY -1.0), 44013 (full row), KATP (integer ATMP/DEWP), BUZM3's `+1.5` PTDY.
 */
const FIXTURE = readFileSync(new URL('../fixtures/ndbc-latest-obs.txt', import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 10, 29, 5, 2);
const HOUR = 3600 * 1000;

const HEADER = '#STN       LAT      LON  YYYY MM DD hh mm WDIR WSPD   GST WVHT  DPD APD MWD   PRES  PTDY  ATMP  WTMP  DEWP  VIS   TIDE';
const UNITS = '#text      deg      deg   yr mo day hr mn degT  m/s   m/s   m   sec sec degT   hPa   hPa  degC  degC  degC  nmi     ft';

/** One line in the live column order; every unspecified column is MM. */
function line(id: string, lat: number, lon: number, hhmm: string, cols: Partial<Record<string, string>> = {}): string {
  const c = { WDIR: 'MM', WSPD: 'MM', GST: 'MM', WVHT: 'MM', DPD: 'MM', APD: 'MM', MWD: 'MM', PRES: 'MM', PTDY: 'MM', ATMP: 'MM', WTMP: 'MM', DEWP: 'MM', VIS: 'MM', TIDE: 'MM', ...cols };
  const [hh, mm] = hhmm.split(':');
  return [id, lat, lon, '2026', '11', '29', hh, mm, c.WDIR, c.WSPD, c.GST, c.WVHT, c.DPD, c.APD, c.MWD, c.PRES, c.PTDY, c.ATMP, c.WTMP, c.DEWP, c.VIS, c.TIDE].join(' ');
}

function file(...lines: string[]): string {
  return [HEADER, UNITS, ...lines].join('\n') + '\n';
}

function buoy(over: Partial<BuoyRow> = {}): BuoyRow {
  return { id: 'T1', lat: 40, lon: -70, timeMs: NOW - 10 * 60000, wvht: 1, ...over };
}

/** A point `km` north of (lat, lon), checked against the code's own distance function. */
function northOf(lat: number, lon: number, km: number): number {
  const p = lat + km / 111.195;
  expect(calculateDistance(p, lon, lat, lon)).toBeCloseTo(km, 1);
  return p;
}

const fixtureRows = parseLatestObs(FIXTURE).rows;
const byId = (id: string): BuoyRow => {
  const r = fixtureRows.find((x) => x.id === id);
  if (!r) throw new Error(`fixture lacks ${id}`);
  return r;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('constants (G160: literals, not the exports)', () => {
  it('are pinned to the designed values', () => {
    expect(BUOY_CAP_KM).toBe(50);
    expect(BUOY_MAX_AGE_HOURS).toBe(3);
    expect(NDBC_MAX_ROWS).toBe(5000);
    expect(NDBC_MAX_RESPONSE_BYTES).toBe(1048576);
    expect(BUOY_FUTURE_SKEW_MS).toBe(300000);
  });
});

describe('parseLatestObs on the live fixture', () => {
  it('keeps all 23 data rows, skips both header lines (the units line starts #text), and is not trimmed', () => {
    expect(FIXTURE).toContain('#text');
    const parsed = parseLatestObs(FIXTURE);
    expect(parsed.rows).toHaveLength(23);
    expect(parsed.trimmed).toBe(false);
    expect(parsed.rows.some((r) => r.id.startsWith('#'))).toBe(false);
  });

  it('reads a full row by name', () => {
    expect(byId('44013')).toEqual({
      id: '44013', lat: 42.346, lon: -70.651, timeMs: Date.UTC(2026, 10, 29, 4, 40),
      wdir: 250, wspd: 8, gst: 10, pres: 1004.6, atmp: 9.6, wtmp: 10.7,
    });
  });

  it('reads a waves-only row with no wind, temperature or pressure', () => {
    expect(byId('44025')).toEqual({
      id: '44025', lat: 40.258, lon: -73.175, timeMs: Date.UTC(2026, 10, 29, 4, 10), wvht: 2, dpd: 5,
    });
  });

  it('treats a wave period of 0 s as absent and a wave height of 0.0 as a reading (G56)', () => {
    expect(byId('22101').wvht).toBe(0.5);
    expect(byId('22101')).not.toHaveProperty('dpd');
    expect(byId('46181').wvht).toBe(0);
    expect(byId('46181').dpd).toBe(3);
  });

  it('keeps a calm wind of 0 as a reading', () => {
    expect(byId('46181').wspd).toBe(0);
    expect(byId('46181').wdir).toBe(60);
  });

  it('reads the all-MM row with no value column', () => {
    const r = byId('44029');
    expect(Object.keys(r).sort()).toEqual(['id', 'lat', 'lon', 'timeMs']);
  });

  it('builds times as UTC instants whatever the process zone (G162)', () => {
    const prior = process.env.TZ;
    try {
      process.env.TZ = 'America/New_York';
      expect(new Date('2024-03-05').getDate()).toBe(4);
      const r = parseLatestObs(FIXTURE).rows.find((x) => x.id === '44013');
      expect(r?.timeMs).toBe(Date.UTC(2026, 10, 29, 4, 40));
    } finally {
      if (prior === undefined) delete process.env.TZ;
      else process.env.TZ = prior;
    }
  });
});

describe('parseLatestObs by header name and envelope', () => {
  it('maps columns by name when STN stays first but the rest are shuffled', () => {
    const text = [
      '#STN WTMP WVHT mm hh DD MM YYYY LON LAT',
      '#text degC m - - - - - - deg deg',
      'SHUF 12.5 1.8 30 03 29 11 2026 -70.5 41.5',
    ].join('\n');
    const { rows } = parseLatestObs(text);
    expect(rows).toEqual([
      { id: 'SHUF', lat: 41.5, lon: -70.5, timeMs: Date.UTC(2026, 10, 29, 3, 30), wvht: 1.8, wtmp: 12.5 },
    ]);
  });

  it('throws on an empty body, whitespace and a body with no #STN header', () => {
    expect(() => parseLatestObs('')).toThrow('not in the expected shape');
    expect(() => parseLatestObs('   \n  ')).toThrow('not in the expected shape');
    expect(() => parseLatestObs('<html><body>maintenance</body></html>')).toThrow('not in the expected shape');
    expect(() => parseLatestObs('#text deg deg\n44013 42.3 -70.6')).toThrow('not in the expected shape');
    expect(() => parseLatestObs('#WTMP STN\n#text -\n12.5 X')).toThrow('not in the expected shape');
  });

  it('throws when a required column is missing from the header', () => {
    const noLat = '#STN LON YYYY MM DD hh mm WVHT\n#text deg yr mo day hr mn m\nX -70 2026 11 29 04 00 1.0\n';
    expect(() => parseLatestObs(noLat)).toThrow('not in the expected shape');
  });

  it('accepts a header with no data lines as an honest empty file', () => {
    expect(parseLatestObs(`${HEADER}\n${UNITS}\n`)).toEqual({ rows: [], trimmed: false });
  });

  it('throws when there are data lines and none is usable', () => {
    expect(() => parseLatestObs(file('<html>', 'garbage line'))).toThrow('no usable rows');
  });

  it('skips a row whose token count differs from the header, and keeps the rest', () => {
    const text = file('SHORT 40 -70 2026 11 29 04 00 1 2', line('GOOD', 40, -70, '04:00', { WVHT: '1.0' }));
    expect(parseLatestObs(text).rows.map((r) => r.id)).toEqual(['GOOD']);
  });

  it.each([
    ['a latitude of MM', line('X', NaN, -70, '04:00', { WVHT: '1' }).replace('NaN', 'MM')],
    ['a latitude out of range', line('X', 91, -70, '04:00', { WVHT: '1' })],
    ['a longitude out of range', line('X', 40, -181, '04:00', { WVHT: '1' })],
    ['an impossible time (hour 25)', line('X', 40, -70, '25:00', { WVHT: '1' })],
    ['an impossible date (Feb 30)', line('X', 40, -70, '04:00', { WVHT: '1' }).replace('2026 11 29', '2026 02 30')],
  ])('skips a row with %s', (_name, bad) => {
    const parsed = parseLatestObs(file(bad, line('OK', 40, -70, '04:00', { WVHT: '1' })));
    expect(parsed.rows.map((r) => r.id)).toEqual(['OK']);
  });

  it.each([['NaN'], ['Infinity'], ['1e5'], ['-'], ['9,9'], ['--1'], ['0x10'], ['MM']])(
    'treats the token %j as absent, never as a number (G56)',
    (field) => {
      const parsed = parseLatestObs(file(line('X', 40, -70, '04:00', { WVHT: '1', WTMP: field, PRES: field, WSPD: field })));
      expect(parsed.rows[0]).toEqual({ id: 'X', lat: 40, lon: -70, timeMs: Date.UTC(2026, 10, 29, 4, 0), wvht: 1 });
    }
  );

  it.each([
    ['WDIR 361', { WDIR: '361' }, 'wdir'],
    ['WSPD -1', { WSPD: '-1' }, 'wspd'],
    ['WVHT -0.5', { WVHT: '-0.5' }, 'wvht'],
    ['DPD 0', { DPD: '0' }, 'dpd'],
    ['PRES 0', { PRES: '0' }, 'pres'],
    ['PRES 99999', { PRES: '99999' }, 'pres'],
    ['ATMP -99', { ATMP: '-99' }, 'atmp'],
    ['WTMP 999', { WTMP: '999' }, 'wtmp'],
  ])('drops an implausible %s', (_name, cols, key) => {
    const r = parseLatestObs(file(line('X', 40, -70, '04:00', { WVHT: '1', ...cols }))).rows[0];
    expect(r).not.toHaveProperty(key);
  });

  it('accepts a value of exactly 0 for wind speed and wave height', () => {
    const r = parseLatestObs(file(line('X', 40, -70, '04:00', { WVHT: '0.0', WSPD: '0.0' }))).rows[0];
    expect(r?.wvht).toBe(0);
    expect(r?.wspd).toBe(0);
  });

  it('skips every # line after the header, even one with a full set of tokens (R9)', () => {
    const sneaky = line('#SNEAK', 40, -70, '04:00', { WVHT: '9' });
    const text = [HEADER, UNITS, sneaky, line('REAL', 40, -70, '04:00', { WVHT: '1' }), '# trailing comment'].join('\n');
    expect(parseLatestObs(text).rows.map((r) => r.id)).toEqual(['REAL']);
  });

  it('trims one row past the cap and not at the cap', () => {
    const make = (n: number): string => file(...Array.from({ length: n }, (_v, i) => line(`S${i}`, 40, -70, '04:00', { WVHT: '1' })));
    const atCap = parseLatestObs(make(5000));
    expect(atCap.trimmed).toBe(false);
    expect(atCap.rows).toHaveLength(5000);
    const past = parseLatestObs(make(5001));
    expect(past.trimmed).toBe(true);
    expect(past.rows).toHaveLength(5000);
    expect(past.rows[4999]?.id).toBe('S4999');
  });
});

describe('selectNearestBuoy', () => {
  it('picks the nearest fresh buoy at Boston harbour (fixture)', () => {
    const near = selectNearestBuoy(fixtureRows, 42.35, -70.9, NOW);
    expect(near?.row.id).toBe('44013');
    expect(near?.distanceKm).toBeGreaterThan(15);
    expect(near?.distanceKm).toBeLessThan(25);
    expect(near?.bearing).toBeGreaterThan(60);
    expect(near?.bearing).toBeLessThan(120);
  });

  it('never chooses the all-MM row even when it is nearest (fixture)', () => {
    // 44029 sits exactly here; 44013 is ~21 km away and has values.
    expect(calculateDistance(42.523, -70.566, 42.523, -70.566)).toBe(0);
    const near = selectNearestBuoy(fixtureRows, 42.523, -70.566, NOW);
    expect(near?.row.id).toBe('44013');
  });

  it('refuses the stale fixture row BUZM3 (4 h 2 min old) and finds nothing within 50 km', () => {
    expect(selectNearestBuoy(fixtureRows, 41.397, -71.033, NOW)).toBeNull();
  });

  it('accepts a row 2 h 59 min old, accepts exactly 3 h, refuses 3 h 1 min (literal hours, G160)', () => {
    const rowTime = Date.UTC(2026, 10, 29, 1, 0);
    const rows = [buoy({ timeMs: rowTime })];
    expect(selectNearestBuoy(rows, 40, -70, rowTime + (2 * 60 + 59) * 60000)?.row.id).toBe('T1');
    expect(selectNearestBuoy(rows, 40, -70, rowTime + 3 * 3600000)?.row.id).toBe('T1');
    expect(selectNearestBuoy(rows, 40, -70, rowTime + (3 * 60 + 1) * 60000)).toBeNull();
  });

  it('lets a farther fresh row win over a nearer stale one', () => {
    const rows = [
      buoy({ id: 'NEAR_STALE', lat: 40.01, timeMs: NOW - 4 * HOUR }),
      buoy({ id: 'FAR_FRESH', lat: 40.2, timeMs: NOW - 20 * 60000 }),
    ];
    expect(selectNearestBuoy(rows, 40, -70, NOW)?.row.id).toBe('FAR_FRESH');
  });

  it('skips a nearer row with no renderable value for a farther one that has one', () => {
    const rows = [
      { id: 'EMPTY', lat: 40.01, lon: -70, timeMs: NOW - 60000 },
      { id: 'WINDDIR_ONLY', lat: 40.02, lon: -70, timeMs: NOW - 60000, wdir: 90, gst: 3, atmp: 5, dpd: 4 },
      buoy({ id: 'HAS', lat: 40.3 }),
    ];
    expect(selectNearestBuoy(rows, 40, -70, NOW)?.row.id).toBe('HAS');
  });

  it.each([
    ['WVHT', { wvht: 1 }],
    ['WSPD', { wspd: 3 }],
    ['WTMP', { wtmp: 9 }],
    ['PRES', { pres: 1010 }],
  ])('qualifies a row carrying only %s', (_n, vals) => {
    const rows: BuoyRow[] = [{ id: 'ONE', lat: 40, lon: -70, timeMs: NOW - 60000, ...vals }];
    expect(selectNearestBuoy(rows, 40, -70, NOW)?.row.id).toBe('ONE');
  });

  it('accepts a row at 49.9 km and refuses one at 50.1 km (literal caps)', () => {
    const at = (km: number): BuoyRow[] => [buoy({ lat: northOf(40, -70, km) })];
    expect(selectNearestBuoy(at(49.9), 40, -70, NOW)?.row.id).toBe('T1');
    expect(selectNearestBuoy(at(50.1), 40, -70, NOW)).toBeNull();
  });

  it('accepts a row exactly at the cap distance (inclusive)', () => {
    const rows = [buoy({ lat: 40.3 })];
    const d = calculateDistance(40, -70, 40.3, -70);
    expect(selectNearestBuoy(rows, 40, -70, NOW, d)?.row.id).toBe('T1');
    expect(selectNearestBuoy(rows, 40, -70, NOW, d - 0.001)).toBeNull();
  });

  it('honours an explicit cap and age argument', () => {
    const rows = [buoy({ lat: 40.1, timeMs: NOW - 2 * HOUR })];
    expect(selectNearestBuoy(rows, 40, -70, NOW, 5)).toBeNull();
    expect(selectNearestBuoy(rows, 40, -70, NOW, 50, 1)).toBeNull();
    expect(selectNearestBuoy(rows, 40, -70, NOW, 50, 3)?.row.id).toBe('T1');
  });

  it('accepts a row 5 minutes ahead of now and refuses one 6 minutes ahead (clock skew)', () => {
    expect(selectNearestBuoy([buoy({ timeMs: NOW + 5 * 60000 })], 40, -70, NOW)?.row.id).toBe('T1');
    expect(selectNearestBuoy([buoy({ timeMs: NOW + 6 * 60000 })], 40, -70, NOW)).toBeNull();
  });

  it('breaks an exact distance tie by id', () => {
    const rows = [buoy({ id: 'B' }), buoy({ id: 'A' })];
    expect(selectNearestBuoy(rows, 40, -70, NOW)?.row.id).toBe('A');
  });

  it('returns null for an empty row set', () => {
    expect(selectNearestBuoy([], 40, -70, NOW)).toBeNull();
  });
});

describe('formatBuoyLines', () => {
  const nearOf = (row: BuoyRow, distanceKm = 12.3, bearing = 90): NearestBuoy => ({ row, distanceKm, bearing });
  const norm = (s: string): string => s.replace(/[  ]/g, ' ');

  it('renders a full row: station, time with zone and age, wind, temperatures, pressure', () => {
    const text = norm(formatBuoyLines(nearOf(byId('44013')), NOW, 'America/New_York'));
    expect(text.split('\n')).toEqual([
      '### Buoy observation',
      '**Station:** NDBC station 44013, 12.3 km (7.6 mi) E of this point',
      expect.stringMatching(/^\*\*Observed:\*\* Nov 28, 2026, 11:40\s+PM EST \(22 minutes ago\)$/),
      '**Wind:** from WSW (250°), 15.6 knots (28.8 km/h), gusting 19.4 knots (36.0 km/h)',
      '**Water temperature:** 51.3°F (10.7°C)',
      '**Air temperature:** 49.3°F (9.6°C)',
      '**Sea-Level Pressure:** 1004.6 hPa (29.67 inHg)',
    ]);
  });

  it('starts with the shared part heading', () => {
    expect(formatBuoyLines(nearOf(byId('44013')), NOW, 'UTC').split('\n')[0]).toBe(PART_HEADINGS.buoy);
  });

  it('renders a waves-only row as a wave line and no wind, temperature or pressure line (G96)', () => {
    const lines = norm(formatBuoyLines(nearOf(byId('44025')), NOW, 'America/New_York')).split('\n');
    expect(lines[0]).toBe('### Buoy observation');
    expect(lines).toContain('**Waves:** height 2.0m (6.6ft), dominant period 5.0s');
    const joined = lines.join('\n');
    expect(joined).not.toMatch(/Wind|Water temperature|Air temperature|Pressure/);
    expect(lines).toHaveLength(4);
  });

  it('omits the period for a wave period of 0 and shows only the height', () => {
    const lines = formatBuoyLines(nearOf(byId('22101')), NOW, 'Asia/Seoul').split('\n');
    expect(lines).toContain('**Waves:** height 0.5m (1.6ft)');
    expect(lines.join('\n')).not.toContain('dominant period');
  });

  it('renders a calm sea of 0.0 m and a calm wind of 0 knots as readings', () => {
    const text = formatBuoyLines(nearOf(byId('46181')), NOW, 'America/Vancouver');
    expect(text).toContain('**Waves:** height 0.0m (0.0ft), dominant period 3.0s');
    expect(text).toContain('0.0 knots (0.0 km/h)');
  });

  it('prints a calm without a direction, and only a calm', () => {
    const wind = (over: Partial<BuoyRow>): string | undefined =>
      formatBuoyLines(nearOf(buoy(over)), NOW, 'UTC').split('\n').find(l => l.startsWith('**Wind:**'));
    expect(wind({ wdir: 0, wspd: 0 })).toBe('**Wind:** calm');
    expect(wind({ wdir: 0, wspd: 0, gst: 0 })).toBe('**Wind:** calm');
    expect(wind({ wdir: 0, wspd: 0, gst: 2 })).toContain('from N (0°), 0.0 knots (0.0 km/h), gusting');
    expect(wind({ wdir: 0, wspd: 0.02 })).toContain('from N (0°)');
    expect(wind({ wdir: 0, wspd: 5 })).toContain('from N (0°), 9.7 knots');
    expect(wind({ wdir: 200, wspd: 0 })).toContain('from SSW (200°)');
    expect(wind({ wspd: 0 })).toBe('**Wind:** 0.0 knots (0.0 km/h)');
  });

  it('prints a negative temperature and never a negative zero', () => {
    const cold = buoy({ wtmp: -1.5, atmp: -0.01 });
    const text = formatBuoyLines(nearOf(cold), NOW, 'UTC');
    expect(text).toContain('**Water temperature:** 29.3°F (-1.5°C)');
    expect(text).toContain('**Air temperature:** 32.0°F (0.0°C)');
  });

  it('renders gust or direction alone without inventing a speed', () => {
    expect(formatBuoyLines(nearOf(buoy({ wdir: 90 })), NOW, 'UTC')).toContain('**Wind:** from E (90°)');
    expect(formatBuoyLines(nearOf(buoy({ gst: 10 })), NOW, 'UTC')).toContain('**Wind:** gusting 19.4 knots (36.0 km/h)');
  });

  it('names the observation age in minutes for a fresh row and clamps a row slightly ahead to just now', () => {
    expect(norm(formatBuoyLines(nearOf(buoy({ timeMs: NOW - 12 * 60000 })), NOW, 'UTC'))).toContain('(12 minutes ago)');
    expect(formatBuoyLines(nearOf(buoy({ timeMs: NOW + 3 * 60000 })), NOW, 'UTC')).toContain('(just now)');
  });

  it('renders the full-fixture row set without throwing for every selected row', () => {
    for (const r of fixtureRows) {
      const text = formatBuoyLines({ row: r, distanceKm: 1, bearing: 0 }, NOW, 'UTC');
      expect(text.startsWith('### Buoy observation\n**Station:** NDBC station ')).toBe(true);
      expect(text).not.toMatch(/undefined|NaN|MM/);
    }
  });
});
