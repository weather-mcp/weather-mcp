/**
 * The climate-trend table's archive-store kind and its structural validator (one definition, read and write).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  CLIMATE_TREND_TABLE_KIND,
  isAnnualClimateTable,
  parseClimateTrendDaily,
  type AnnualClimateTable,
} from '../../src/utils/climateTrend.js';

interface FixtureRow { year: number; temp_mean_c: number; precip_total_mm: number }
const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/climate-trend/nyc-era5-annual.json', import.meta.url), 'utf8')
) as { rows: FixtureRow[] };

/** The NYC ERA5 fixture (1950-2025) as an annual table. */
function fixtureTable(): AnnualClimateTable {
  return {
    lastYear: 2025,
    rows: fixture.rows.map((r) => ({ year: r.year, tempMeanC: r.temp_mean_c, precipTotalMm: r.precip_total_mm })),
    incompleteYears: { temperature: [], precipitation: [] },
  };
}

/** A synthetic 1950..lastYear body, every day finite. */
function buildBody(lastYear: number): { daily_units: Record<string, string>; daily: Record<string, unknown[]> } {
  const time: string[] = [];
  for (let t = Date.UTC(1950, 0, 1); t <= Date.UTC(lastYear, 11, 31); t += 86_400_000) {
    time.push(new Date(t).toISOString().slice(0, 10));
  }
  return {
    daily_units: { temperature_2m_mean: '°C', precipitation_sum: 'mm' },
    daily: { time, temperature_2m_mean: time.map(() => 10.25), precipitation_sum: time.map(() => 1.5) },
  };
}

describe('CLIMATE_TREND_TABLE_KIND', () => {
  it('names the kind, version and validator', () => {
    expect(CLIMATE_TREND_TABLE_KIND.name).toBe('climate-trend');
    expect(CLIMATE_TREND_TABLE_KIND.version).toBe(1);
    expect(CLIMATE_TREND_TABLE_KIND.isValid).toBe(isAnnualClimateTable);
  });
});

describe('isAnnualClimateTable', () => {
  it.each([
    ['tempMeanC', 1e155],
    ['tempMeanC', -100.5],
    ['tempMeanC', 70.5],
    ['precipTotalMm', -1],
    ['precipTotalMm', 2000 * 365 + 1],
    ['precipTotalMm', 1e155],
  ] as const)('refuses a finite %s of %s outside the parser bounds (1961, 365 days)', (field, value) => {
    const table = fixtureTable();
    (table.rows[11] as unknown as Record<string, number>)[field] = value;
    expect(isAnnualClimateTable(table)).toBe(false);
  });

  it('accepts annual values at the bounds (1952 is a leap year: 366 days of the daily maximum)', () => {
    const table = fixtureTable();
    table.rows[2] = { year: 1952, tempMeanC: 70, precipTotalMm: 2000 * 366 };
    table.rows[3] = { year: 1953, tempMeanC: -100, precipTotalMm: 0 };
    expect(isAnnualClimateTable(table)).toBe(true);
  });

  it('accepts the fixture-derived table', () => {
    expect(isAnnualClimateTable(fixtureTable())).toBe(true);
  });

  it('accepts a parsed table, and one with incomplete years, and its JSON round trip', () => {
    const complete = parseClimateTrendDaily(buildBody(1990), 1990);
    expect(isAnnualClimateTable(complete)).toBe(true);
    expect(isAnnualClimateTable(JSON.parse(JSON.stringify(complete)))).toBe(true);

    const body = buildBody(1990);
    const time = body.daily['time'] as string[];
    body.daily['temperature_2m_mean']![time.indexOf('1960-03-01')] = null;
    body.daily['precipitation_sum']![time.indexOf('1955-07-04')] = null;
    body.daily['precipitation_sum']![time.indexOf('1990-12-31')] = null;
    const partial = parseClimateTrendDaily(body, 1990);
    expect(partial.incompleteYears).toEqual({ temperature: [1960], precipitation: [1955, 1990] });
    expect(isAnnualClimateTable(partial)).toBe(true);
  });

  it('accepts the shortest table (1950-1979)', () => {
    expect(isAnnualClimateTable(parseClimateTrendDaily(buildBody(1979), 1979))).toBe(true);
  });

  it('refuses non-objects', () => {
    for (const v of [undefined, null, 0, '', 'table', [], [fixtureTable()]]) {
      expect(isAnnualClimateTable(v)).toBe(false);
    }
  });

  it('refuses a bad lastYear', () => {
    for (const lastYear of [1978, 2025.5, Number.NaN, Infinity, '2025', null]) {
      const t = fixtureTable() as unknown as Record<string, unknown>;
      t['lastYear'] = lastYear;
      expect(isAnnualClimateTable(t)).toBe(false);
    }
  });

  it('refuses a lastYear that disagrees with the row count', () => {
    const t = fixtureTable();
    t.lastYear = 2024;
    expect(isAnnualClimateTable(t)).toBe(false);
  });

  it('refuses a wrong row count', () => {
    const short = fixtureTable();
    short.rows.pop();
    expect(isAnnualClimateTable(short)).toBe(false);
    const long = fixtureTable();
    long.rows.push({ year: 2026, tempMeanC: 1, precipTotalMm: 1 });
    expect(isAnnualClimateTable(long)).toBe(false);
    const notArray = fixtureTable() as unknown as Record<string, unknown>;
    notArray['rows'] = {};
    expect(isAnnualClimateTable(notArray)).toBe(false);
  });

  it('refuses a row with the wrong year, or rows out of order', () => {
    const wrong = fixtureTable();
    wrong.rows[10]!.year = 1961;
    expect(isAnnualClimateTable(wrong)).toBe(false);
    const swapped = fixtureTable();
    [swapped.rows[3], swapped.rows[4]] = [swapped.rows[4]!, swapped.rows[3]!];
    expect(isAnnualClimateTable(swapped)).toBe(false);
  });

  it('refuses a non-finite or non-number value', () => {
    for (const bad of [Number.NaN, Infinity, -Infinity, '12.5', undefined]) {
      const t = fixtureTable() as unknown as { rows: Record<string, unknown>[] };
      t.rows[5]!['tempMeanC'] = bad;
      expect(isAnnualClimateTable(t)).toBe(false);
      const p = fixtureTable() as unknown as { rows: Record<string, unknown>[] };
      p.rows[5]!['precipTotalMm'] = bad;
      expect(isAnnualClimateTable(p)).toBe(false);
    }
  });

  it('refuses a non-object row', () => {
    const t = fixtureTable() as unknown as { rows: unknown[] };
    t.rows[0] = null;
    expect(isAnnualClimateTable(t)).toBe(false);
  });

  it('refuses incompleteYears that disagree with the rows', () => {
    const nullRow = fixtureTable();
    nullRow.rows[20]!.tempMeanC = null;
    expect(isAnnualClimateTable(nullRow)).toBe(false); // null value, year not listed
    nullRow.incompleteYears.temperature = [1970];
    expect(isAnnualClimateTable(nullRow)).toBe(true);
    nullRow.incompleteYears.precipitation = [1970];
    expect(isAnnualClimateTable(nullRow)).toBe(false); // listed, but the value is present

    const extra = fixtureTable();
    extra.incompleteYears.temperature = [1951];
    expect(isAnnualClimateTable(extra)).toBe(false);

    const outOfRange = fixtureTable();
    outOfRange.incompleteYears.precipitation = [1949];
    expect(isAnnualClimateTable(outOfRange)).toBe(false);

    const twoNull = fixtureTable();
    twoNull.rows[1]!.precipTotalMm = null;
    twoNull.rows[2]!.precipTotalMm = null;
    twoNull.incompleteYears.precipitation = [1952, 1951];
    expect(isAnnualClimateTable(twoNull)).toBe(false); // out of order
    twoNull.incompleteYears.precipitation = [1951, 1951, 1952];
    expect(isAnnualClimateTable(twoNull)).toBe(false); // repeated
    twoNull.incompleteYears.precipitation = [1951, 1952];
    expect(isAnnualClimateTable(twoNull)).toBe(true);

    const notInt = fixtureTable() as unknown as { incompleteYears: Record<string, unknown> };
    notInt.incompleteYears['temperature'] = ['1951'];
    expect(isAnnualClimateTable(notInt)).toBe(false);
  });

  it('refuses a missing or non-array incompleteYears list', () => {
    const missing = fixtureTable() as unknown as { incompleteYears: Record<string, unknown> };
    delete missing.incompleteYears['precipitation'];
    expect(isAnnualClimateTable(missing)).toBe(false);
    const notArray = fixtureTable() as unknown as { incompleteYears: Record<string, unknown> };
    notArray.incompleteYears['temperature'] = {};
    expect(isAnnualClimateTable(notArray)).toBe(false);
    const nullBlock = fixtureTable() as unknown as Record<string, unknown>;
    nullBlock['incompleteYears'] = null;
    expect(isAnnualClimateTable(nullBlock)).toBe(false);
  });

  it('refuses extra or missing fields at every level', () => {
    const extraTop = fixtureTable() as unknown as Record<string, unknown>;
    extraTop['source'] = 'x';
    expect(isAnnualClimateTable(extraTop)).toBe(false);
    const missingTop = fixtureTable() as unknown as Record<string, unknown>;
    delete missingTop['incompleteYears'];
    expect(isAnnualClimateTable(missingTop)).toBe(false);

    const extraRow = fixtureTable() as unknown as { rows: Record<string, unknown>[] };
    extraRow.rows[0]!['days'] = 365;
    expect(isAnnualClimateTable(extraRow)).toBe(false);
    const missingRow = fixtureTable() as unknown as { rows: Record<string, unknown>[] };
    delete missingRow.rows[0]!['precipTotalMm'];
    expect(isAnnualClimateTable(missingRow)).toBe(false);

    const extraIncomplete = fixtureTable() as unknown as { incompleteYears: Record<string, unknown> };
    extraIncomplete.incompleteYears['wind'] = [];
    expect(isAnnualClimateTable(extraIncomplete)).toBe(false);
  });
});
