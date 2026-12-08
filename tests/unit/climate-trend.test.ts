/**
 * Pure climate-trend module. Expected numbers were derived by running the module in node (G36)
 * and are written as literals (G160), never imported constants.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  ClimateTrendShapeError,
  ClimateTrendUnitError,
  CLIMATE_TREND_RATE_LIMIT_MESSAGE,
  expectedDayCount,
  fitAnnualTrend,
  getClimateTrendTableCacheKey,
  lastCompleteYear,
  maxStartYear,
  parseClimateTrendDaily,
  roundCoordinate,
  studentTQuantile,
} from '../../src/utils/climateTrend.js';

interface FixtureRow { year: number; temp_mean_c: number; precip_total_mm: number }
const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/climate-trend/nyc-era5-annual.json', import.meta.url), 'utf8')
) as { rows: FixtureRow[] };

function points(key: 'temp_mean_c' | 'precip_total_mm', from: number, skip?: number): { year: number; value: number }[] {
  return fixture.rows
    .filter((r) => r.year >= from && r.year !== skip)
    .map((r) => ({ year: r.year, value: r[key] }));
}

interface Body {
  daily_units?: Record<string, string>;
  daily: Record<string, unknown>;
}

/** A synthetic body for 1950..lastYear: temperature 10 every day, precipitation 1 every day. */
function buildBody(lastYear: number): Body {
  const time: string[] = [];
  for (let y = 1950; y <= lastYear; y++) {
    const d = new Date(Date.UTC(y, 0, 1));
    while (d.getUTCFullYear() === y) {
      time.push(d.toISOString().slice(0, 10));
      d.setUTCDate(d.getUTCDate() + 1);
    }
  }
  return {
    daily_units: { time: 'iso8601', temperature_2m_mean: '°C', precipitation_sum: 'mm' },
    daily: {
      time,
      temperature_2m_mean: time.map(() => 10),
      precipitation_sum: time.map(() => 1),
    },
  };
}

describe('fitAnnualTrend known answer (NYC ERA5 fixture)', () => {
  it('temperature from 1950', () => {
    const fit = fitAnnualTrend(points('temp_mean_c', 1950));
    expect(fit.n).toBe(76);
    expect(fit.slopePerYear * 10).toBeCloseTo(0.221, 3);
    expect(fit.slopePerYear).toBeCloseTo(0.02210066302, 9);
    expect(fit.r1).toBeCloseTo(0.2073393415, 8);
    expect(fit.nEff).toBeCloseTo(49.8966678, 6);
    expect(fit.range?.low).toBeCloseTo(0.01562832247, 8);
    expect(fit.range?.high).toBeCloseTo(0.02857300357, 8);
  });

  it('temperature from 1996 has n 30', () => {
    const fit = fitAnnualTrend(points('temp_mean_c', 1996));
    expect(fit.n).toBe(30);
    expect(fit.slopePerYear).toBeCloseTo(0.04131659622, 9);
    expect(fit.r1).toBeCloseTo(0.04841777601, 8);
    expect(fit.nEff).toBeCloseTo(27.22909416, 6);
  });

  it('precipitation from 1950: range straddles zero', () => {
    const fit = fitAnnualTrend(points('precip_total_mm', 1950));
    expect(fit.slopePerYear * 10).toBeCloseTo(10.014, 3);
    expect(fit.slopePerYear).toBeCloseTo(1.00137799043, 8);
    expect(fit.r1).toBeCloseTo(0.07862144108, 8);
    expect(fit.nEff).toBeCloseTo(64.92061794, 6);
    expect(fit.range?.low).toBeCloseTo(-0.57765005828, 7);
    expect(fit.range?.high).toBeCloseTo(2.58040603911, 7);
    expect(fit.range!.low).toBeLessThan(0);
  });

  it('precipitation from 1979: negative r1 floored to 0, nEff is n', () => {
    const fit = fitAnnualTrend(points('precip_total_mm', 1979));
    expect(fit.n).toBe(47);
    expect(fit.r1).toBe(0);
    expect(fit.nEff).toBe(47);
    expect(fit.range?.low).toBeCloseTo(-1.92233660139, 7);
    expect(fit.range?.high).toBeCloseTo(4.36417286408, 7);
  });

  it('with 2014 removed, only one-year-apart pairs enter r1 (codex-R2)', () => {
    const fit = fitAnnualTrend(points('temp_mean_c', 1950, 2014));
    expect(fit.n).toBe(75);
    expect(fit.r1).toBeCloseTo(0.18473959179, 8);
    expect(fit.nEff).toBeCloseTo(51.61010152, 6);
  });
});

describe('fitAnnualTrend edge cases', () => {
  it('a constant series gives slope 0, r1 0 and no NaN', () => {
    const pts = Array.from({ length: 30 }, (_, i) => ({ year: 1990 + i, value: 5 }));
    const fit = fitAnnualTrend(pts);
    expect(fit.slopePerYear).toBe(0);
    expect(fit.r1).toBe(0);
    expect(fit.nEff).toBe(30);
    expect(Number.isNaN(fit.range?.low)).toBe(false);
    expect(Number.isNaN(fit.range?.high)).toBe(false);
  });

  it('withholds the range just below nEff 10 and gives it just above', () => {
    // Cosine series of 30 years: frequency 1.02 gives nEff 9.603, 1.04 gives 10.582 (derived in node).
    const series = (w: number): { year: number; value: number }[] =>
      Array.from({ length: 30 }, (_, i) => ({ year: 1990 + i, value: Math.cos(w * i) }));
    const below = fitAnnualTrend(series(1.02));
    expect(below.nEff).toBeCloseTo(9.603, 2);
    expect(below.range).toBeNull();
    const above = fitAnnualTrend(series(1.04));
    expect(above.nEff).toBeCloseTo(10.582, 2);
    expect(above.range).not.toBeNull();
    // Across the sweep the range is present exactly when nEff reaches 10.
    for (let w = 0.1; w < 1.2; w += 0.05) {
      const fit = fitAnnualTrend(series(w));
      expect(fit.range === null).toBe(fit.nEff < 10);
    }
  });
});

describe('studentTQuantile', () => {
  it.each([
    [1, 6.313752],
    [2, 2.919986],
    [5, 2.015048],
    [8, 1.859548],
    [10, 1.812461],
    [30, 1.697261],
    [120, 1.657651],
  ])('df %d at 0.95', (df, expected) => {
    expect(Math.abs(studentTQuantile(0.95, df) - expected)).toBeLessThan(1e-5);
  });

  it('rises monotonically as a non-integer df falls', () => {
    let prev = 0;
    for (let df = 60.5; df >= 2.5; df -= 1.5) {
      const q = studentTQuantile(0.95, df);
      expect(q).toBeGreaterThan(prev);
      prev = q;
    }
  });

  it('refuses an impossible argument', () => {
    expect(() => studentTQuantile(0.95, 0)).toThrow(RangeError);
    expect(() => studentTQuantile(1, 5)).toThrow(RangeError);
  });
});

describe('parseClimateTrendDaily', () => {
  it('parses a synthetic 1950-1981 body', () => {
    const table = parseClimateTrendDaily(buildBody(1981), 1981);
    expect(table.lastYear).toBe(1981);
    expect(table.rows).toHaveLength(32);
    expect(table.rows[0]).toEqual({ year: 1950, tempMeanC: 10, precipTotalMm: 365 });
    expect(table.rows[2]).toEqual({ year: 1952, tempMeanC: 10, precipTotalMm: 366 });
    expect(table.incompleteYears).toEqual({ temperature: [], precipitation: [] });
  });

  it('counts 2000 as a leap year (366 days) and needs all of them', () => {
    const body = buildBody(2001);
    const full = parseClimateTrendDaily(body, 2001);
    expect(full.rows.find((r) => r.year === 2000)?.precipTotalMm).toBe(366);
    const time = body.daily['time'] as string[];
    const idx = time.indexOf('2000-06-15');
    (body.daily['precipitation_sum'] as (number | null)[])[idx] = null;
    const table = parseClimateTrendDaily(body, 2001);
    expect(table.incompleteYears.precipitation).toContain(2000);
    expect(table.incompleteYears.temperature).not.toContain(2000);
    expect(table.rows.find((r) => r.year === 2000)).toEqual({ year: 2000, tempMeanC: 10, precipTotalMm: null });
  });

  it('an empty time series is unusable, never empty (G4)', () => {
    const body: Body = {
      daily_units: { temperature_2m_mean: '°C', precipitation_sum: 'mm' },
      daily: { time: [], temperature_2m_mean: [], precipitation_sum: [] },
    };
    expect(() => parseClimateTrendDaily(body, 1981)).toThrow(ClimateTrendShapeError);
  });

  it('a series with no valid in-range date is unusable (G4)', () => {
    const body: Body = {
      daily_units: { temperature_2m_mean: '°C', precipitation_sum: 'mm' },
      daily: {
        time: ['not-a-date', '1949-12-31', '2999-01-01'],
        temperature_2m_mean: [1, 2, 3],
        precipitation_sum: [1, 2, 3],
      },
    };
    expect(() => parseClimateTrendDaily(body, 1981)).toThrow(ClimateTrendShapeError);
  });

  it('a finite daily value outside the physical bounds refuses the body (no overflow reaches the fit)', () => {
    const body = buildBody(1981);
    const time = body.daily['time'] as string[];
    const precs = body.daily['precipitation_sum'] as number[];
    precs[time.indexOf('1960-06-01')] = 1e155;
    expect(() => parseClimateTrendDaily(body, 1981)).toThrow(ClimateTrendShapeError);
  });

  it.each([
    ['temperature_2m_mean', -100.1],
    ['temperature_2m_mean', 70.1],
    ['precipitation_sum', -0.1],
    ['precipitation_sum', 2000.1],
  ] as const)('%s = %s is out of range and refuses', (field, value) => {
    const body = buildBody(1981);
    (body.daily[field] as number[])[100] = value;
    expect(() => parseClimateTrendDaily(body, 1981)).toThrow(ClimateTrendShapeError);
  });

  it('the bounds themselves are accepted', () => {
    const body = buildBody(1981);
    (body.daily['temperature_2m_mean'] as number[])[10] = -100;
    (body.daily['temperature_2m_mean'] as number[])[11] = 70;
    (body.daily['precipitation_sum'] as number[])[10] = 0;
    (body.daily['precipitation_sum'] as number[])[11] = 2000;
    expect(() => parseClimateTrendDaily(body, 1981)).not.toThrow();
  });

  it('a shortened time axis (a prefix ending 2001-01-01) refuses and never fits', () => {
    const body = buildBody(2025);
    const time = body.daily['time'] as string[];
    const cut = time.indexOf('2001-01-01') + 1;
    time.length = cut;
    (body.daily['temperature_2m_mean'] as number[]).length = cut;
    (body.daily['precipitation_sum'] as number[]).length = cut;
    expect(() => parseClimateTrendDaily(body, 2025)).toThrow(ClimateTrendShapeError);
  });

  it('a perfectly linear series has zero lag-1 autocorrelation whatever its offset', () => {
    for (const offset of [0, 0.1, 1000.1]) {
      const pts = Array.from({ length: 76 }, (_, i) => ({ year: 1950 + i, value: offset + 0.03 * i }));
      const fit = fitAnnualTrend(pts);
      expect(fit.r1).toBe(0);
      expect(fit.nEff).toBe(76);
      expect(fit.slopePerYear).toBeCloseTo(0.03, 12);
    }
  });

  it('the day-count cap refuses and is never trimmed (G8)', () => {
    const body = buildBody(1981);
    const time = body.daily['time'] as string[];
    time.push('1982-01-01');
    (body.daily['temperature_2m_mean'] as number[]).push(1);
    (body.daily['precipitation_sum'] as number[]).push(1);
    expect(time.length).toBe(expectedDayCount(1981) + 1);
    expect(() => parseClimateTrendDaily(body, 1981)).toThrow(ClimateTrendShapeError);
  });

  it('expectedDayCount counts 1950-01-01 through the last year', () => {
    expect(expectedDayCount(1951)).toBe(730);
    expect(expectedDayCount(1952)).toBe(1096);
  });

  it('a series one shorter than time refuses', () => {
    const body = buildBody(1981);
    (body.daily['temperature_2m_mean'] as number[]).pop();
    expect(() => parseClimateTrendDaily(body, 1981)).toThrow(ClimateTrendShapeError);
    const body2 = buildBody(1981);
    (body2.daily['precipitation_sum'] as number[]).pop();
    expect(() => parseClimateTrendDaily(body2, 1981)).toThrow(ClimateTrendShapeError);
  });

  it('a missing series refuses', () => {
    const body = buildBody(1981);
    delete body.daily['precipitation_sum'];
    expect(() => parseClimateTrendDaily(body, 1981)).toThrow(ClimateTrendShapeError);
  });

  it.each([
    ['null', null],
    ['a string', 'x'],
    ['the empty string', ''],
    ['an array', []],
    ['no daily', {}],
    ['daily as an array', { daily: [] }],
    ['daily with no time array', { daily: { time: 'x' } }],
  ])('refuses %s', (_name, body) => {
    expect(() => parseClimateTrendDaily(body, 1981)).toThrow(ClimateTrendShapeError);
  });

  it('a wrong or missing unit throws ClimateTrendUnitError', () => {
    const wrong = buildBody(1981);
    wrong.daily_units = { temperature_2m_mean: '°F', precipitation_sum: 'mm' };
    expect(() => parseClimateTrendDaily(wrong, 1981)).toThrow(ClimateTrendUnitError);
    const wrongP = buildBody(1981);
    wrongP.daily_units = { temperature_2m_mean: '°C', precipitation_sum: 'inch' };
    expect(() => parseClimateTrendDaily(wrongP, 1981)).toThrow(ClimateTrendUnitError);
    const missing = buildBody(1981);
    delete missing.daily_units;
    expect(() => parseClimateTrendDaily(missing, 1981)).toThrow(ClimateTrendUnitError);
  });

  it('a duplicate date refuses', () => {
    const body = buildBody(1981);
    const time = body.daily['time'] as string[];
    time[5] = time[4] as string;
    expect(() => parseClimateTrendDaily(body, 1981)).toThrow(ClimateTrendShapeError);
  });

  it('an impossible date and an out-of-range date make the row missing, not the body', () => {
    const body = buildBody(1981);
    const time = body.daily['time'] as string[];
    const i = time.indexOf('2001-02-28');
    expect(i).toBe(-1); // not in range of this body; use two real slots instead
    time[10] = '2001-02-29';
    time[11] = '1949-12-31';
    time[12] = '1982-01-01';
    const table = parseClimateTrendDaily(body, 1981);
    // The three rows are gone, so 1950 lost days and is incomplete for both variables.
    expect(table.rows[0]).toEqual({ year: 1950, tempMeanC: null, precipTotalMm: null });
    expect(table.incompleteYears.temperature).toEqual([1950]);
    expect(table.incompleteYears.precipitation).toEqual([1950]);
    expect(table.rows[1]?.tempMeanC).toBe(10);
  });

  it('a non-matching date string makes the row missing', () => {
    const body = buildBody(1981);
    (body.daily['time'] as unknown[])[3] = 20500101;
    (body.daily['time'] as unknown[])[4] = '1950-1-5';
    const table = parseClimateTrendDaily(body, 1981);
    expect(table.incompleteYears.temperature).toEqual([1950]);
  });

  it('one null temperature in 1960 makes 1960 incomplete for temperature only', () => {
    const body = buildBody(1981);
    const time = body.daily['time'] as string[];
    (body.daily['temperature_2m_mean'] as (number | null)[])[time.indexOf('1960-06-15')] = null;
    const table = parseClimateTrendDaily(body, 1981);
    const row = table.rows.find((r) => r.year === 1960);
    expect(row).toEqual({ year: 1960, tempMeanC: null, precipTotalMm: 366 });
    expect(table.incompleteYears).toEqual({ temperature: [1960], precipitation: [] });
  });

  it('a string sample counts as missing', () => {
    const body = buildBody(1981);
    const time = body.daily['time'] as string[];
    (body.daily['precipitation_sum'] as unknown[])[time.indexOf('1970-03-03')] = '12.3';
    const table = parseClimateTrendDaily(body, 1981);
    expect(table.rows.find((r) => r.year === 1970)?.precipTotalMm).toBeNull();
    expect(table.incompleteYears.precipitation).toEqual([1970]);
  });

  it('groups by date text, never by position', () => {
    const body = buildBody(1981);
    (body.daily['time'] as string[]).reverse();
    (body.daily['temperature_2m_mean'] as number[]).reverse();
    (body.daily['precipitation_sum'] as number[]).reverse();
    const table = parseClimateTrendDaily(body, 1981);
    expect(table.rows[0]).toEqual({ year: 1950, tempMeanC: 10, precipTotalMm: 365 });
  });

  it('ignores timezone_abbreviation (G130)', () => {
    const body = buildBody(1981) as Body & { timezone_abbreviation?: string };
    body.timezone_abbreviation = '+05';
    expect(() => parseClimateTrendDaily(body, 1981)).not.toThrow();
  });
});

describe('lastCompleteYear and maxStartYear', () => {
  const original = process.env.TZ;
  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it.each(['Pacific/Kiritimati', 'America/Los_Angeles'])('2026-01-01T00:30Z is 2025 in %s (G162)', (tz) => {
    process.env.TZ = tz;
    expect(lastCompleteYear(new Date('2026-01-01T00:30:00Z'))).toBe(2025);
  });

  it('maxStartYear(2025) is 1996', () => {
    expect(maxStartYear(2025)).toBe(1996);
  });
});

describe('cache key and constants', () => {
  it('builds the key from numbers rounded to 2 dp', () => {
    expect(getClimateTrendTableCacheKey(40.7128, -74.006, 2025)).toBe('climate-trend-table:40.71:-74.01:2025');
    expect(roundCoordinate(-74.006)).toBe(-74.01);
  });

  it('the rate-limit message is exact', () => {
    expect(CLIMATE_TREND_RATE_LIMIT_MESSAGE).toBe(
      'The Open-Meteo archive refused the request: rate limit reached. A climate trend uses about two thirds of the free per-minute allowance and about 4 % of the daily one. Retry after a minute, within the hour if the hourly limit is reached, or after 00:00 UTC if the daily limit is reached.'
    );
  });
});
