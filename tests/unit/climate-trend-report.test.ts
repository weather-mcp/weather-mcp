/**
 * get_climate_trend report formatter: whole-block pins (G65). Every expected block was derived by running the
 * formatter in node (G36) and is written as a literal (G160).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import {
  formatClimateTrendReport,
  type AnnualClimateRow,
  type ClimateTrendReportInput,
} from '../../src/utils/climateTrend.js';

interface FixtureRow { year: number; temp_mean_c: number; precip_total_mm: number }
const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/climate-trend/nyc-era5-annual.json', import.meta.url), 'utf8')
) as { rows: FixtureRow[] };
const nyc: AnnualClimateRow[] = fixture.rows.map((r) => ({
  year: r.year,
  tempMeanC: r.temp_mean_c,
  precipTotalMm: r.precip_total_mm,
}));

const NONE = { temperature: [] as number[], precipitation: [] as number[] };

const ABOUT = [
    '## About these numbers',
    '',
    '- **Source:** ERA5 reanalysis (ECMWF, Copernicus) through Open-Meteo, one grid cell of about 25-30 km. It is a model reconstruction, not a station record; a local station trend can differ (cities, coasts, terrain).',
    '- **Before 1979:** fewer observations constrain the reanalysis before the satellite era, and changes in the observing system can put steps in a reanalysis series.',
    '- **Precipitation:** trends in reanalysis precipitation are less reliable than temperature trends.',
    '- **Method:** ordinary least squares on annual values; the 90 % range allows for year-to-year persistence (lag-1 autocorrelation of the residuals).',
    '- **Not a projection:** a trend describes the past. It is not a forecast or a projection of future climate.',
    '',
    '**Data source:** Open-Meteo Historical Weather API (Reanalysis)',
  ].join('\n');

/** A 4-year noise pattern with zero covariance with year and about zero lag-1 autocorrelation. */
const PAT = [1, -1, -1, 1];
function rowsOf(n: number, temp: (i: number) => number, precip: (i: number) => number): AnnualClimateRow[] {
  return Array.from({ length: n }, (_, i) => ({ year: 1990 + i, tempMeanC: temp(i), precipTotalMm: precip(i) }));
}
const lineT = (slopePerYear: number, a: number) => (i: number) => 10 + slopePerYear * i + (PAT[i % 4] as number) * a;
const flat = (): number => 1000;

function report(
  rows: AnnualClimateRow[],
  prefs: ClimateTrendReportInput['prefs'],
  incompleteYears: ClimateTrendReportInput['incompleteYears'] = NONE,
  startYear = 1990,
  lastYear = 2021
): string {
  return formatClimateTrendReport({ rows, startYear, lastYear, prefs, incompleteYears });
}

/** One section block, from its heading to the line before the next heading. */
function section(text: string, heading: string): string {
  const a = text.indexOf(heading);
  if (a < 0) throw new Error('section missing');
  const b = text.indexOf('\n## ', a + 3);
  return text.slice(a, b).replace(/\n+$/, '');
}
const temperature = (t: string): string => section(t, '## Temperature');
const precipitation = (t: string): string => section(t, '## Precipitation');

function expectedReport(head: string): string {
  return [head, '', ABOUT].join('\n');
}

const NYC_IMPERIAL_TOP = [
    '# Climate Trend',
    '',
    '*Observed trend for the ERA5 grid cell at this point, from annual values over 1950–2025.*',
    '',
    '## Temperature (annual mean)',
    '',
    '- **Trend:** +0.40 °F per decade (90 % range +0.28 to +0.51): warming.',
    '- **Change along the fitted line:** +2.98 °F over 1950–2025.',
    '- **Period mean:** 53.8 °F.',
    '- **Years counted:** 76 complete years.',
    '',
    '## Precipitation (annual total)',
    '',
    '- **Trend:** +0.39 in per decade, +0.9 % of the period mean (90 % range -0.23 to +1.02 in): no clear trend.',
    '- **Change along the fitted line:** +2.96 in over 1950–2025.',
    '- **Period mean:** 43.4 in.',
    '- **Years counted:** 76 complete years.',
  ].join('\n');
const NYC_METRIC_TOP = [
    '# Climate Trend',
    '',
    '*Observed trend for the ERA5 grid cell at this point, from annual values over 1950–2025.*',
    '',
    '## Temperature (annual mean)',
    '',
    '- **Trend:** +0.22 °C per decade (90 % range +0.16 to +0.29): warming.',
    '- **Change along the fitted line:** +1.66 °C over 1950–2025.',
    '- **Period mean:** 12.1 °C.',
    '- **Years counted:** 76 complete years.',
    '',
    '## Precipitation (annual total)',
    '',
    '- **Trend:** +10.0 mm per decade, +0.9 % of the period mean (90 % range -5.8 to +25.8 mm): no clear trend.',
    '- **Change along the fitted line:** +75.1 mm over 1950–2025.',
    '- **Period mean:** 1102 mm.',
    '- **Years counted:** 76 complete years.',
  ].join('\n');
const NOT_ENOUGH_TOP = [
    '# Climate Trend',
    '',
    '*Observed trend for the ERA5 grid cell at this point, from annual values over 1950–2025.*',
    '',
    '## Temperature (annual mean)',
    '',
    '- **Trend:** +0.40 °F per decade (90 % range +0.28 to +0.52): warming.',
    '- **Change along the fitted line:** +2.98 °F over 1950–2024.',
    '- **Period mean:** 53.8 °F.',
    '- **Years counted:** 75 complete years.',
    '- **Excluded (incomplete data):** 2025.',
    '',
    '## Precipitation (annual total)',
    '',
    '- **Not enough complete years:** 26 of the 30 needed for a trend.',
    '- **Excluded (incomplete data):** 1950, 1951, 1952, 1953, 1954, 1955, 1956, 1957, 1958, 1959 and 40 more.',
  ].join('\n');
const WITHHELD_TOP = [
    '# Climate Trend',
    '',
    '*Observed trend for the ERA5 grid cell at this point, from annual values over 1990–2029.*',
    '',
    '## Temperature (annual mean)',
    '',
    '- **Trend:** -0.51 °F per decade — uncertain: strong year-to-year persistence (range withheld).',
    '- **Change along the fitted line:** -1.97 °F over 1990–2029.',
    '- **Period mean:** 51.1 °F.',
    '- **Years counted:** 40 complete years.',
    '',
    '## Precipitation (annual total)',
    '',
    '- **Trend:** 0.00 in per decade, 0.0 % of the period mean (90 % range 0.00 to 0.00 in): no clear trend.',
    '- **Change along the fitted line:** 0.00 in over 1990–2029.',
    '- **Period mean:** 39.4 in.',
    '- **Years counted:** 40 complete years.',
  ].join('\n');
const EX3 = [
    '## Precipitation (annual total)',
    '',
    '- **Trend:** +0.42 in per decade, +1.0 % of the period mean (90 % range -0.18 to +1.01 in): no clear trend.',
    '- **Change along the fitted line:** +3.11 in over 1950–2025.',
    '- **Period mean:** 43.4 in.',
    '- **Years counted:** 73 complete years.',
    '- **Excluded (incomplete data):** 2001, 2002, 2003.',
  ].join('\n');
const EX10 = [
    '## Precipitation (annual total)',
    '',
    '- **Trend:** +0.35 in per decade, +0.8 % of the period mean (90 % range -0.31 to +1.01 in): no clear trend.',
    '- **Change along the fitted line:** +2.62 in over 1950–2025.',
    '- **Period mean:** 43.2 in.',
    '- **Years counted:** 66 complete years.',
    '- **Excluded (incomplete data):** 2001, 2002, 2003, 2004, 2005, 2006, 2007, 2008, 2009, 2010.',
  ].join('\n');
const EX11 = [
    '## Precipitation (annual total)',
    '',
    '- **Trend:** +0.24 in per decade, +0.6 % of the period mean (90 % range -0.44 to +0.92 in): no clear trend.',
    '- **Change along the fitted line:** +1.81 in over 1950–2025.',
    '- **Period mean:** 43.0 in.',
    '- **Years counted:** 65 complete years.',
    '- **Excluded (incomplete data):** 2001, 2002, 2003, 2004, 2005, 2006, 2007, 2008, 2009, 2010 and 1 more.',
  ].join('\n');
const C25_I = [
    '## Temperature (annual mean)',
    '',
    '- **Trend:** +0.45 °F per decade (90 % range +0.27 to +0.63): warming.',
    '- **Change along the fitted line:** +1.39 °F over 1990–2021.',
    '- **Period mean:** 50.7 °F.',
    '- **Years counted:** 32 complete years.',
  ].join('\n');
const C25_M = [
    '## Temperature (annual mean)',
    '',
    '- **Trend:** +0.25 °C per decade (90 % range +0.15 to +0.35): warming.',
    '- **Change along the fitted line:** +0.77 °C over 1990–2021.',
    '- **Period mean:** 10.4 °C.',
    '- **Years counted:** 32 complete years.',
  ].join('\n');
const A_I = [
    '## Temperature (annual mean)',
    '',
    '- **Trend:** +0.07 °F per decade (90 % range +0.01 to +0.13): warming.',
    '- **Change along the fitted line:** +0.21 °F over 1990–2021.',
    '- **Period mean:** 50.1 °F.',
    '- **Years counted:** 32 complete years.',
  ].join('\n');
const A_M = [
    '## Temperature (annual mean)',
    '',
    '- **Trend:** +0.04 °C per decade (90 % range 0.00 to +0.07): no clear trend.',
    '- **Change along the fitted line:** +0.12 °C over 1990–2021.',
    '- **Period mean:** 10.1 °C.',
    '- **Years counted:** 32 complete years.',
  ].join('\n');
const B_I = [
    '## Temperature (annual mean)',
    '',
    '- **Trend:** +0.07 °F per decade (90 % range +0.01 to +0.13): warming.',
    '- **Change along the fitted line:** +0.22 °F over 1990–2021.',
    '- **Period mean:** 50.1 °F.',
    '- **Years counted:** 32 complete years.',
  ].join('\n');
const B_M = [
    '## Temperature (annual mean)',
    '',
    '- **Trend:** +0.04 °C per decade (90 % range +0.01 to +0.07): warming.',
    '- **Change along the fitted line:** +0.12 °C over 1990–2021.',
    '- **Period mean:** 10.1 °C.',
    '- **Years counted:** 32 complete years.',
  ].join('\n');
const C_I = [
    '## Temperature (annual mean)',
    '',
    '- **Trend:** -0.07 °F per decade (90 % range -0.13 to -0.01): cooling.',
    '- **Change along the fitted line:** -0.21 °F over 1990–2021.',
    '- **Period mean:** 49.9 °F.',
    '- **Years counted:** 32 complete years.',
  ].join('\n');
const C_M = [
    '## Temperature (annual mean)',
    '',
    '- **Trend:** -0.04 °C per decade (90 % range -0.07 to 0.00): no clear trend.',
    '- **Change along the fitted line:** -0.12 °C over 1990–2021.',
    '- **Period mean:** 9.9 °C.',
    '- **Years counted:** 32 complete years.',
  ].join('\n');
const D_M = [
    '## Precipitation (annual total)',
    '',
    '- **Trend:** -50.0 mm per decade, -5.4 % of the period mean (90 % range -56.7 to -43.3 mm): drier.',
    '- **Change along the fitted line:** -155.0 mm over 1990–2021.',
    '- **Period mean:** 923 mm.',
    '- **Years counted:** 32 complete years.',
  ].join('\n');
const D_I = [
    '## Precipitation (annual total)',
    '',
    '- **Trend:** -1.97 in per decade, -5.4 % of the period mean (90 % range -2.23 to -1.70 in): drier.',
    '- **Change along the fitted line:** -6.10 in over 1990–2021.',
    '- **Period mean:** 36.3 in.',
    '- **Years counted:** 32 complete years.',
  ].join('\n');

const nonEnough = nyc.map((r) => ({
  ...r,
  precipTotalMm: r.year < 2000 ? null : r.precipTotalMm,
  tempMeanC: r.year === 2025 ? null : r.tempMeanC,
}));
const nullPrecip = (years: number[]): AnnualClimateRow[] =>
  nyc.map((r) => (years.includes(r.year) ? { ...r, precipTotalMm: null } : r));
const range = (from: number, count: number): number[] => Array.from({ length: count }, (_, i) => from + i);

describe('formatClimateTrendReport known answers (NYC ERA5 fixture)', () => {
  it('renders the imperial report whole', () => {
    expect(report(nyc, IMPERIAL_PREFERENCES, NONE, 1950, 2025)).toBe(expectedReport(NYC_IMPERIAL_TOP));
  });

  it('renders the metric report whole', () => {
    expect(report(nyc, METRIC_PREFERENCES, NONE, 1950, 2025)).toBe(expectedReport(NYC_METRIC_TOP));
  });

  it('keeps every standalone line a list item, a heading or the italic or source line (G233)', () => {
    for (const text of [
      report(nyc, IMPERIAL_PREFERENCES, NONE, 1950, 2025),
      report(nonEnough, IMPERIAL_PREFERENCES, { temperature: [1949, 2025], precipitation: range(1950, 50) }, 1950, 2025),
    ]) {
      for (const line of text.split('\n')) {
        expect(line === '' || /^(#|\*Observed|- \*\*|\*\*Data source)/.test(line)).toBe(true);
      }
    }
  });
});

describe('formatClimateTrendReport sections', () => {
  it('renders a not-enough section beside a fitted one, naming the excluded years', () => {
    const inc = { temperature: [1949, 2025], precipitation: range(1950, 50) };
    expect(report(nonEnough, IMPERIAL_PREFERENCES, inc, 1950, 2025)).toBe(expectedReport(NOT_ENOUGH_TOP));
  });

  it('lists three excluded years in order, with no truncation', () => {
    const inc = { temperature: [], precipitation: [2001, 2002, 2003] };
    expect(precipitation(report(nullPrecip([2001, 2002, 2003]), IMPERIAL_PREFERENCES, inc, 1950, 2025))).toBe(EX3);
  });

  it('lists exactly ten excluded years without "and N more"', () => {
    const years = range(2001, 10);
    const text = report(nullPrecip(years), IMPERIAL_PREFERENCES, { temperature: [], precipitation: years }, 1950, 2025);
    expect(precipitation(text)).toBe(EX10);
  });

  it('lists the first ten of eleven excluded years and counts the rest', () => {
    const years = range(2001, 11);
    const text = report(nullPrecip(years), IMPERIAL_PREFERENCES, { temperature: [], precipitation: years }, 1950, 2025);
    expect(precipitation(text)).toBe(EX11);
  });

  it('withholds the range when the effective sample is too small, and gives no verdict', () => {
    const rows = rowsOf(40, (i) => 10 + 3 * Math.sin(i * 0.2) + 0.01 * i, flat);
    expect(report(rows, IMPERIAL_PREFERENCES, NONE, 1990, 2029)).toBe(expectedReport(WITHHELD_TOP));
  });
});

describe('formatClimateTrendReport units and verdict seams', () => {
  const lineRows = (slopePerYear: number): AnnualClimateRow[] => rowsOf(32, lineT(slopePerYear, 0.1), flat);

  it('renders a 0.25 degC per decade rate as +0.45 degF, never shifted by 32', () => {
    const rows = rowsOf(32, lineT(0.025, 0.3), flat);
    expect(temperature(report(rows, IMPERIAL_PREFERENCES))).toBe(C25_I);
    expect(temperature(report(rows, METRIC_PREFERENCES))).toBe(C25_M);
  });

  it('reads the verdict off the displayed bounds of each unit (low bound +0.00 degC but +0.01 degF)', () => {
    expect(temperature(report(lineRows(0.0038), IMPERIAL_PREFERENCES))).toBe(A_I);
    expect(temperature(report(lineRows(0.0038), METRIC_PREFERENCES))).toBe(A_M);
  });

  it('reads warming when both displayed bounds clear zero in both units', () => {
    expect(temperature(report(lineRows(0.0039), IMPERIAL_PREFERENCES))).toBe(B_I);
    expect(temperature(report(lineRows(0.0039), METRIC_PREFERENCES))).toBe(B_M);
  });

  it('reads no clear trend when the high bound displays 0.00, and prints no negative zero', () => {
    expect(temperature(report(lineRows(-0.00379), IMPERIAL_PREFERENCES))).toBe(C_I);
    const metric = temperature(report(lineRows(-0.00379), METRIC_PREFERENCES));
    expect(metric).toBe(C_M);
    expect(metric).toContain('(90 % range -0.07 to 0.00): no clear trend.');
  });

  it('gives the precipitation share against the period mean, in both units', () => {
    const rows = rowsOf(32, () => 10, (i) => 1000 - 5 * i + (PAT[i % 4] as number) * 20);
    expect(precipitation(report(rows, METRIC_PREFERENCES))).toBe(D_M);
    expect(precipitation(report(rows, IMPERIAL_PREFERENCES))).toBe(D_I);
  });

  it('never prints a negative zero in any rendered report', () => {
    const texts = [
      report(lineRows(-0.00379), METRIC_PREFERENCES),
      report(lineRows(-0.00379), IMPERIAL_PREFERENCES),
      report(rowsOf(40, (i) => 10 + 3 * Math.sin(i * 0.2) + 0.01 * i, flat), IMPERIAL_PREFERENCES, NONE, 1990, 2029),
      report(rowsOf(32, () => 10, () => 1000), METRIC_PREFERENCES),
    ];
    for (const t of texts) expect(t).not.toMatch(/(^|[^\d.])-0\.0+(?!\d)/);
  });
});
