/**
 * get_climate_trend: pure helpers. The ERA5 archive's daily series is parsed by field name into a
 * complete-year annual table, and an annual series is fitted with OLS and a lag-1-adjusted 90 % range
 * (Student t, real degrees of freedom). No I/O, no clock read, no config import.
 */

import type { UnitPreferences } from '../config/units.js';
import { displayValue } from './displayBanding.js';
import { convertPrecipFromMm, convertTemperatureFromC, precipitationLabel, temperatureLabel } from './unitFormat.js';

export const CLIMATE_TREND_FIRST_YEAR = 1950;
/** WMO climate-period length. */
export const CLIMATE_TREND_MIN_YEARS = 30;
/** Below this effective sample size the range is withheld. */
export const CLIMATE_TREND_MIN_EFFECTIVE_N = 10;
/** Two-sided interval; the quantile used is 0.95. */
export const CLIMATE_TREND_INTERVAL = 0.9;
export const CLIMATE_TREND_DAILY_VARIABLES = ['temperature_2m_mean', 'precipitation_sum'] as const;
export const CLIMATE_TREND_MODEL = 'era5';

export const CLIMATE_TREND_RATE_LIMIT_MESSAGE =
  'The Open-Meteo archive refused the request: rate limit reached. A climate trend uses about two thirds of the free per-minute allowance and about 4 % of the daily one. Retry after a minute, within the hour if the hourly limit is reached, or after 00:00 UTC if the daily limit is reached.';

export interface AnnualClimateRow {
  year: number;
  tempMeanC: number | null;
  precipTotalMm: number | null;
}

export interface AnnualClimateTable {
  lastYear: number;
  rows: AnnualClimateRow[];
  incompleteYears: { temperature: number[]; precipitation: number[] };
}

/** Fixed messages only, never body text. */
export class ClimateTrendShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClimateTrendShapeError';
  }
}

/** Fixed messages only. */
export class ClimateTrendUnitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClimateTrendUnitError';
  }
}

/** The last complete year is the previous UTC calendar year. */
export function lastCompleteYear(now: Date): number {
  return now.getUTCFullYear() - 1;
}

export function maxStartYear(lastYear: number): number {
  return lastYear - (CLIMATE_TREND_MIN_YEARS - 1);
}

export function roundCoordinate(x: number): number {
  return Math.round(x * 100) / 100;
}

export function getClimateTrendTableCacheKey(lat: number, lon: number, lastYear: number): string {
  return `climate-trend-table:${roundCoordinate(lat)}:${roundCoordinate(lon)}:${lastYear}`;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInYear(year: number): number {
  return isLeapYear(year) ? 366 : 365;
}

/** Days in 1950-01-01 through lastYear-12-31. */
export function expectedDayCount(lastYear: number): number {
  let total = 0;
  for (let y = CLIMATE_TREND_FIRST_YEAR; y <= lastYear; y++) total += daysInYear(y);
  return total;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Year of a real calendar date string in range, else null. */
function yearOfValidDate(time: unknown, lastYear: number): number | null {
  if (typeof time !== 'string' || !DATE_PATTERN.test(time)) return null;
  const year = Number(time.slice(0, 4));
  const month = Number(time.slice(5, 7));
  const day = Number(time.slice(8, 10));
  const d = new Date(Date.UTC(year, month - 1, day));
  // Date.UTC maps years 0-99 to 1900-1999; the range check below excludes them anyway.
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  if (year < CLIMATE_TREND_FIRST_YEAR || year > lastYear) return null;
  return year;
}

/**
 * Physical bounds on one daily value. A finite value outside them is an upstream fault, not weather, and
 * one such value can overflow the fit's sums into an infinite range (G236), so the body is refused.
 */
export const CLIMATE_TREND_DAILY_TEMP_BOUNDS_C = { min: -100, max: 70 } as const;
export const CLIMATE_TREND_DAILY_PRECIP_MAX_MM = 2000;

function isPhysicalDailyTemperature(c: number): boolean {
  return c >= CLIMATE_TREND_DAILY_TEMP_BOUNDS_C.min && c <= CLIMATE_TREND_DAILY_TEMP_BOUNDS_C.max;
}

function isPhysicalDailyPrecipitation(mm: number): boolean {
  return mm >= 0 && mm <= CLIMATE_TREND_DAILY_PRECIP_MAX_MM;
}

/**
 * Parse the archive body (daily time, temperature_2m_mean, precipitation_sum) into one annual row per year.
 * An unusable body throws; a year is counted for a variable only when every day has a finite value.
 */
export function parseClimateTrendDaily(body: unknown, lastYear: number): AnnualClimateTable {
  if (!isPlainObject(body)) throw new ClimateTrendShapeError('Climate trend body is not an object');
  const daily = body['daily'];
  if (!isPlainObject(daily)) throw new ClimateTrendShapeError('Climate trend body has no daily block');
  const time = daily['time'];
  if (!Array.isArray(time)) throw new ClimateTrendShapeError('Climate trend body has no time series');
  // The full 1950-01-01..lastYear-12-31 axis, exactly: a longer one is refused and never trimmed (G8); a
  // shorter one would be a truncated record, and the archive's lag shows as null values on a full axis.
  if (time.length > expectedDayCount(lastYear)) {
    throw new ClimateTrendShapeError('Climate trend body exceeds the expected length');
  }
  if (time.length < expectedDayCount(lastYear)) {
    throw new ClimateTrendShapeError('Climate trend body is shorter than the expected length');
  }
  const temps = daily['temperature_2m_mean'];
  const precs = daily['precipitation_sum'];
  if (!Array.isArray(temps) || temps.length !== time.length) {
    throw new ClimateTrendShapeError('Climate trend temperature series is unusable');
  }
  if (!Array.isArray(precs) || precs.length !== time.length) {
    throw new ClimateTrendShapeError('Climate trend precipitation series is unusable');
  }
  const units = body['daily_units'];
  if (
    !isPlainObject(units) ||
    units['temperature_2m_mean'] !== '°C' ||
    units['precipitation_sum'] !== 'mm'
  ) {
    throw new ClimateTrendUnitError('Climate trend units are not °C and mm');
  }

  const seen = new Set<string>();
  let validDates = 0;
  const tempSum = new Map<number, number>();
  const tempCount = new Map<number, number>();
  const precSum = new Map<number, number>();
  const precCount = new Map<number, number>();

  for (let i = 0; i < time.length; i++) {
    const slot: unknown = time[i];
    const year = yearOfValidDate(slot, lastYear);
    if (year === null) continue;
    const date = slot as string;
    if (seen.has(date)) throw new ClimateTrendShapeError('Climate trend body repeats a date');
    seen.add(date);
    validDates++;
    const t: unknown = temps[i];
    if (typeof t === 'number' && Number.isFinite(t)) {
      if (!isPhysicalDailyTemperature(t)) {
        throw new ClimateTrendShapeError('Climate trend temperature value is out of range');
      }
      tempSum.set(year, (tempSum.get(year) ?? 0) + t);
      tempCount.set(year, (tempCount.get(year) ?? 0) + 1);
    }
    const p: unknown = precs[i];
    if (typeof p === 'number' && Number.isFinite(p)) {
      if (!isPhysicalDailyPrecipitation(p)) {
        throw new ClimateTrendShapeError('Climate trend precipitation value is out of range');
      }
      precSum.set(year, (precSum.get(year) ?? 0) + p);
      precCount.set(year, (precCount.get(year) ?? 0) + 1);
    }
  }

  if (validDates === 0) throw new ClimateTrendShapeError('Climate trend body has no valid dates');

  const rows: AnnualClimateRow[] = [];
  const incompleteYears = { temperature: [] as number[], precipitation: [] as number[] };
  for (let year = CLIMATE_TREND_FIRST_YEAR; year <= lastYear; year++) {
    const need = daysInYear(year);
    let tempMeanC: number | null = null;
    let precipTotalMm: number | null = null;
    if ((tempCount.get(year) ?? 0) === need) tempMeanC = (tempSum.get(year) ?? 0) / need;
    // An annual sum that overflowed is no annual value (finite days can still sum to Infinity).
    if (tempMeanC === null || !Number.isFinite(tempMeanC)) {
      tempMeanC = null;
      incompleteYears.temperature.push(year);
    }
    if ((precCount.get(year) ?? 0) === need) precipTotalMm = precSum.get(year) ?? 0;
    if (precipTotalMm === null || !Number.isFinite(precipTotalMm)) {
      precipTotalMm = null;
      incompleteYears.precipitation.push(year);
    }
    rows.push({ year, tempMeanC, precipTotalMm });
  }
  return { lastYear, rows, incompleteYears };
}

// ---- Stored table ---------------------------------------------------------------------------------

function hasExactKeys(value: object, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => keys.includes(key));
}

const TABLE_KEYS = ['lastYear', 'rows', 'incompleteYears'] as const;
const ROW_KEYS = ['year', 'tempMeanC', 'precipTotalMm'] as const;
const INCOMPLETE_KEYS = ['temperature', 'precipitation'] as const;

function isNullOrFinite(v: unknown): v is number | null {
  return v === null || (typeof v === 'number' && Number.isFinite(v));
}

/** True when `list` is an array equal, element for element, to `expected`. */
function equalsYearList(list: unknown, expected: readonly number[]): boolean {
  return (
    Array.isArray(list) &&
    list.length === expected.length &&
    expected.every((year, i) => list[i] === year)
  );
}

/**
 * True when `value` is an annual table in the exact shape `parseClimateTrendDaily` produces: exactly the
 * three table fields; an integer `lastYear` at least 29 years after 1950; one row per year from 1950 through
 * `lastYear`, in order, each with exactly the three row fields and each value `null` or finite and inside
 * the parser's daily bounds (a temperature mean within them, a precipitation total within 0 to the daily
 * maximum times the year's days); and
 * `incompleteYears` naming, in ascending order, exactly the years whose value is `null` for that variable.
 * For a table read from outside the process, and checked again before one is written.
 */
export function isAnnualClimateTable(value: unknown): value is AnnualClimateTable {
  if (!isPlainObject(value) || !hasExactKeys(value, TABLE_KEYS)) return false;
  const lastYear = value['lastYear'];
  if (
    typeof lastYear !== 'number' ||
    !Number.isSafeInteger(lastYear) ||
    lastYear < CLIMATE_TREND_FIRST_YEAR + (CLIMATE_TREND_MIN_YEARS - 1)
  ) {
    return false;
  }
  const rows = value['rows'];
  if (!Array.isArray(rows) || rows.length !== lastYear - CLIMATE_TREND_FIRST_YEAR + 1) return false;
  const nullTemperature: number[] = [];
  const nullPrecipitation: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row: unknown = rows[i];
    if (!isPlainObject(row) || !hasExactKeys(row, ROW_KEYS)) return false;
    const year = CLIMATE_TREND_FIRST_YEAR + i;
    if (row['year'] !== year) return false;
    const t = row['tempMeanC'];
    const p = row['precipTotalMm'];
    if (!isNullOrFinite(t) || !isNullOrFinite(p)) return false;
    // The parser's daily bounds, carried to the annual mean and total.
    if (t !== null && !isPhysicalDailyTemperature(t)) return false;
    if (p !== null && !(p >= 0 && p <= CLIMATE_TREND_DAILY_PRECIP_MAX_MM * daysInYear(year))) return false;
    if (t === null) nullTemperature.push(year);
    if (p === null) nullPrecipitation.push(year);
  }
  const incomplete = value['incompleteYears'];
  if (!isPlainObject(incomplete) || !hasExactKeys(incomplete, INCOMPLETE_KEYS)) return false;
  return (
    equalsYearList(incomplete['temperature'], nullTemperature) &&
    equalsYearList(incomplete['precipitation'], nullPrecipitation)
  );
}

/**
 * The annual climate table's kind for the archive table store (structurally an
 * `ArchiveTableKind<AnnualClimateTable>`). Bump `version` whenever the archive request or the table
 * shape changes, so stale files on disk are not read.
 */
export const CLIMATE_TREND_TABLE_KIND = {
  name: 'climate-trend',
  version: 1,
  isValid: isAnnualClimateTable,
} as const;

// ---- Student t quantile -------------------------------------------------------------------------

function logGamma(x: number): number {
  // Lanczos approximation (g = 7, n = 9).
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (x < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }
  const xm = x - 1;
  let a = c[0] as number;
  const t = xm + 7.5;
  for (let i = 1; i < 9; i++) a += (c[i] as number) / (xm + i);
  return 0.5 * Math.log(2 * Math.PI) + (xm + 0.5) * Math.log(t) - t + Math.log(a);
}

function betaContinuedFraction(a: number, b: number, x: number): number {
  const tiny = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-14) break;
  }
  return h;
}

/** Regularized incomplete beta I_x(a, b). */
function regularizedBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)
  );
  if (x < (a + 1) / (a + b + 2)) return (front * betaContinuedFraction(a, b, x)) / a;
  return 1 - (front * betaContinuedFraction(b, a, 1 - x)) / b;
}

function studentTCdf(t: number, df: number): number {
  const x = df / (df + t * t);
  const tail = 0.5 * regularizedBeta(x, df / 2, 0.5);
  return t >= 0 ? 1 - tail : tail;
}

/** Quantile of the Student t distribution for p in (0.5, 1) and real df > 0, by bisection on [0, 1000]. */
export function studentTQuantile(p: number, df: number): number {
  if (!(df > 0) || !Number.isFinite(df) || !(p > 0.5) || !(p < 1)) {
    throw new RangeError('studentTQuantile needs 0.5 < p < 1 and df > 0');
  }
  let lo = 0;
  let hi = 1000;
  while (hi - lo > 1e-9) {
    const mid = (lo + hi) / 2;
    if (studentTCdf(mid, df) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

// ---- Trend fit ----------------------------------------------------------------------------------

export interface TrendFit {
  n: number;
  slopePerYear: number;
  mean: number;
  r1: number;
  nEff: number;
  range: { low: number; high: number } | null;
}

/**
 * OLS of value against year. r1 sums residual products only over counted pairs exactly one year apart,
 * over the sum of squares of all residuals, floored at 0. The caller checks n >= CLIMATE_TREND_MIN_YEARS.
 */
export function fitAnnualTrend(points: readonly { year: number; value: number }[]): TrendFit {
  const n = points.length;
  const meanYear = points.reduce((s, p) => s + p.year, 0) / n;
  const mean = points.reduce((s, p) => s + p.value, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const p of points) {
    sxx += (p.year - meanYear) ** 2;
    sxy += (p.year - meanYear) * (p.value - mean);
  }
  const slopePerYear = sxx === 0 ? 0 : sxy / sxx;
  // Centred form: with year near 2000, `value - (intercept + slope * year)` loses the residual to roundoff.
  const resid = points.map((p) => p.value - mean - slopePerYear * (p.year - meanYear));
  // Residuals at roundoff size are a perfect fit, not a signal: below this floor sse counts as 0, so
  // roundoff can never read as autocorrelation (the floor scales with the values, not their offset).
  const scale = points.reduce((m, p) => Math.max(m, Math.abs(p.value)), 0);
  const roundoff = 64 * Number.EPSILON * scale;
  const rawSse = resid.reduce((s, e) => s + e * e, 0);
  const sse = rawSse <= n * roundoff * roundoff ? 0 : rawSse;

  let cross = 0;
  const byYear = new Map<number, number>();
  points.forEach((p, i) => byYear.set(p.year, resid[i] as number));
  points.forEach((p, i) => {
    const next = byYear.get(p.year + 1);
    if (next !== undefined) cross += (resid[i] as number) * next;
  });
  let r1 = sse === 0 ? 0 : cross / sse;
  if (!Number.isFinite(r1) || r1 < 0) r1 = 0;
  const nEff = (n * (1 - r1)) / (1 + r1);

  let range: TrendFit['range'] = null;
  if (nEff >= CLIMATE_TREND_MIN_EFFECTIVE_N && sxx > 0) {
    const se = Math.sqrt(sse / (nEff - 2) / sxx);
    const t = studentTQuantile(1 - (1 - CLIMATE_TREND_INTERVAL) / 2, nEff - 2);
    const low = slopePerYear - t * se;
    const high = slopePerYear + t * se;
    if (Number.isFinite(low) && Number.isFinite(high)) range = { low, high };
  }
  return { n, slopePerYear, mean, r1, nEff, range };
}

// ---- Report -------------------------------------------------------------------------------------

export interface ClimateTrendReportInput {
  /** The table's rows, already sliced to year >= startYear. */
  rows: readonly AnnualClimateRow[];
  startYear: number;
  lastYear: number;
  prefs: UnitPreferences;
  /** The table's incomplete years (any year; those outside the range are ignored here). */
  incompleteYears: { temperature: readonly number[]; precipitation: readonly number[] };
}

const MAX_EXCLUDED_LISTED = 10;

/** Signed fixed-point text of a display value; a display value of 0 prints unsigned. */
function signed(raw: number, decimals: number): string {
  const v = displayValue(raw, decimals);
  if (v === 0) return (0).toFixed(decimals);
  return `${v > 0 ? '+' : '-'}${Math.abs(v).toFixed(decimals)}`;
}

function verdictWord(low: number, high: number, up: string, down: string): string {
  if (low > 0 && high > 0) return up;
  if (low < 0 && high < 0) return down;
  return 'no clear trend';
}

interface VariableView {
  heading: string;
  /** Raw per-year slope to the caller's unit, per decade, and the decimals it renders at. */
  perDecade: (slopePerYear: number) => number;
  decimals: number;
  unitLabel: string;
  meanText: (mean: number) => string;
  up: string;
  down: string;
  /** Share of the period mean, precipitation only. */
  showShare: boolean;
}

function renderVariable(
  view: VariableView,
  counted: readonly { year: number; value: number }[],
  excluded: readonly number[]
): string[] {
  const lines: string[] = [`## ${view.heading}`, ''];
  if (counted.length < CLIMATE_TREND_MIN_YEARS) {
    lines.push(
      `- **Not enough complete years:** ${counted.length} of the ${CLIMATE_TREND_MIN_YEARS} needed for a trend.`
    );
  } else {
    const fit = fitAnnualTrend(counted);
    const first = counted[0]?.year as number;
    const last = counted[counted.length - 1]?.year as number;
    const d = view.decimals;
    const rate = view.perDecade(fit.slopePerYear);
    let trend = `${signed(rate, d)} ${view.unitLabel} per decade`;
    if (view.showShare && fit.mean > 0) {
      trend += `, ${signed(((fit.slopePerYear * 10) / fit.mean) * 100, 1)} % of the period mean`;
    }
    if (fit.range === null) {
      lines.push(`- **Trend:** ${trend} — uncertain: strong year-to-year persistence (range withheld).`);
    } else {
      const low = view.perDecade(fit.range.low);
      const high = view.perDecade(fit.range.high);
      const verdict = verdictWord(displayValue(low, d), displayValue(high, d), view.up, view.down);
      lines.push(`- **Trend:** ${trend} (90 % range ${signed(low, d)} to ${signed(high, d)}${view.showShare ? ` ${view.unitLabel}` : ''}): ${verdict}.`);
    }
    const change = view.perDecade(fit.slopePerYear) / 10 * (last - first);
    lines.push(`- **Change along the fitted line:** ${signed(change, d)} ${view.unitLabel} over ${first}–${last}.`);
    lines.push(`- **Period mean:** ${view.meanText(fit.mean)}.`);
    lines.push(`- **Years counted:** ${counted.length} complete years.`);
  }
  if (excluded.length > 0) {
    const listed = excluded.slice(0, MAX_EXCLUDED_LISTED).join(', ');
    const more = excluded.length - MAX_EXCLUDED_LISTED;
    lines.push(
      `- **Excluded (incomplete data):** ${listed}${more > 0 ? ` and ${more} more` : ''}.`
    );
  }
  return lines;
}

export function formatClimateTrendReport(input: ClimateTrendReportInput): string {
  const { rows, startYear, lastYear, prefs, incompleteYears } = input;
  const inRange = (y: number): boolean => y >= startYear && y <= lastYear;
  const fahrenheit = prefs.temperature === 'F';
  const precipDecimals = prefs.precipitation === 'mm' ? 1 : 2;
  const precipMeanDecimals = prefs.precipitation === 'mm' ? 0 : 1;

  const tempPoints: { year: number; value: number }[] = [];
  const precipPoints: { year: number; value: number }[] = [];
  for (const r of rows) {
    if (!inRange(r.year)) continue;
    if (r.tempMeanC !== null) tempPoints.push({ year: r.year, value: r.tempMeanC });
    if (r.precipTotalMm !== null) precipPoints.push({ year: r.year, value: r.precipTotalMm });
  }

  const temperature = renderVariable(
    {
      heading: 'Temperature (annual mean)',
      // A rate is a difference: x1.8, never +32.
      perDecade: (slope) => slope * 10 * (fahrenheit ? 1.8 : 1),
      decimals: 2,
      unitLabel: temperatureLabel(prefs),
      meanText: (mean) =>
        `${displayValue(convertTemperatureFromC(mean, prefs), 1).toFixed(1)} ${temperatureLabel(prefs)}`,
      up: 'warming',
      down: 'cooling',
      showShare: false,
    },
    tempPoints,
    incompleteYears.temperature.filter(inRange)
  );
  const precipitation = renderVariable(
    {
      heading: 'Precipitation (annual total)',
      perDecade: (slope) => convertPrecipFromMm(slope * 10, prefs),
      decimals: precipDecimals,
      unitLabel: precipitationLabel(prefs),
      meanText: (mean) =>
        `${displayValue(convertPrecipFromMm(mean, prefs), precipMeanDecimals).toFixed(precipMeanDecimals)} ${precipitationLabel(prefs)}`,
      up: 'wetter',
      down: 'drier',
      showShare: true,
    },
    precipPoints,
    incompleteYears.precipitation.filter(inRange)
  );

  const out: string[] = [
    '# Climate Trend',
    '',
    `*Observed trend for the ERA5 grid cell at this point, from annual values over ${startYear}–${lastYear}.*`,
    '',
    ...temperature,
    '',
    ...precipitation,
    '',
    '## About these numbers',
    '',
    '- **Source:** ERA5 reanalysis (ECMWF, Copernicus) through Open-Meteo, one grid cell of about 25-30 km. It is a model reconstruction, not a station record; a local station trend can differ (cities, coasts, terrain).',
    '- **Before 1979:** fewer observations constrain the reanalysis before the satellite era, and changes in the observing system can put steps in a reanalysis series.',
    '- **Precipitation:** trends in reanalysis precipitation are less reliable than temperature trends.',
    '- **Method:** ordinary least squares on annual values; the 90 % range allows for year-to-year persistence (lag-1 autocorrelation of the residuals).',
    '- **Not a projection:** a trend describes the past. It is not a forecast or a projection of future climate.',
    '',
    '**Data source:** Open-Meteo Historical Weather API (Reanalysis)',
  ];
  return out.join('\n');
}
