/**
 * get_climate_trend: pure helpers. The ERA5 archive's daily series is parsed by field name into a
 * complete-year annual table, and an annual series is fitted with OLS and a lag-1-adjusted 90 % range
 * (Student t, real degrees of freedom). No I/O, no clock read, no config import.
 */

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
  'The Open-Meteo archive refused the request: rate limit reached. A climate trend uses about two thirds of the free per-minute allowance and about 4 % of the daily one. Retry after a minute, or after 00:00 UTC if the daily limit is reached.';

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
 * Parse the archive body (daily time, temperature_2m_mean, precipitation_sum) into one annual row per year.
 * An unusable body throws; a year is counted for a variable only when every day has a finite value.
 */
export function parseClimateTrendDaily(body: unknown, lastYear: number): AnnualClimateTable {
  if (!isPlainObject(body)) throw new ClimateTrendShapeError('Climate trend body is not an object');
  const daily = body['daily'];
  if (!isPlainObject(daily)) throw new ClimateTrendShapeError('Climate trend body has no daily block');
  const time = daily['time'];
  if (!Array.isArray(time)) throw new ClimateTrendShapeError('Climate trend body has no time series');
  if (time.length > expectedDayCount(lastYear)) {
    throw new ClimateTrendShapeError('Climate trend body exceeds the expected length');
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
    const t: unknown = temps[i];
    if (typeof t === 'number' && Number.isFinite(t)) {
      tempSum.set(year, (tempSum.get(year) ?? 0) + t);
      tempCount.set(year, (tempCount.get(year) ?? 0) + 1);
    }
    const p: unknown = precs[i];
    if (typeof p === 'number' && Number.isFinite(p)) {
      precSum.set(year, (precSum.get(year) ?? 0) + p);
      precCount.set(year, (precCount.get(year) ?? 0) + 1);
    }
  }

  const rows: AnnualClimateRow[] = [];
  const incompleteYears = { temperature: [] as number[], precipitation: [] as number[] };
  for (let year = CLIMATE_TREND_FIRST_YEAR; year <= lastYear; year++) {
    const need = daysInYear(year);
    let tempMeanC: number | null = null;
    let precipTotalMm: number | null = null;
    if ((tempCount.get(year) ?? 0) === need) tempMeanC = (tempSum.get(year) ?? 0) / need;
    else incompleteYears.temperature.push(year);
    if ((precCount.get(year) ?? 0) === need) precipTotalMm = precSum.get(year) ?? 0;
    else incompleteYears.precipitation.push(year);
    rows.push({ year, tempMeanC, precipTotalMm });
  }
  return { lastYear, rows, incompleteYears };
}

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
  const intercept = mean - slopePerYear * meanYear;
  const resid = points.map((p) => p.value - (intercept + slopePerYear * p.year));
  const sse = resid.reduce((s, e) => s + e * e, 0);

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
    range = { low: slopePerYear - t * se, high: slopePerYear + t * se };
  }
  return { n, slopePerYear, mean, r1, nEff, range };
}
