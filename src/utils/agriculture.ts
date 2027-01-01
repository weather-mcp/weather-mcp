/**
 * get_agricultural_weather: parse, compute and render (pure, zero I/O, no clock
 * read, no config import).
 *
 * Open-Meteo's DWD ICON forecast gives daily air temperature, ET0 and
 * precipitation plus hourly soil temperature and moisture by depth. This module
 * narrows the response from `unknown` by field name with exact units, computes
 * growing degree days on `degreeDays.ts`, reduces hourly soil series to daily
 * means over complete local days, and renders the report copy.
 *
 * Everything stays in the upstream's own units (degC, mm, m3/m3) until render.
 * GDD is carried in degC-days and shown in degF-days as x 1.8 with no +32. Each
 * displayed figure is rounded once, at render, through `displayValue`, never
 * summed from rounded rows (G69). A null day is excluded and counted, never read
 * as 0 (G56). A date string is never put through a local-zone `Date` read (G162).
 * A cap that is exceeded refuses the whole body and never trims it (G8).
 */
import type { UnitPreferences } from '../config/units.js';
import { displayValue } from './displayBanding.js';
import {
  computeDegreeDays,
  HOURS_PER_COMPLETE_DAY,
  type DegreeDayInput,
  type DegreeDayResult
} from './degreeDays.js';
import { pastMidnightLine } from './pastDays.js';
import { formatDayLabel } from './spaceWeather.js';
import {
  amountNumber,
  convertPrecipFromMm,
  convertTemperatureFromC,
  formatTemperatureFromC,
  precipitationLabel
} from './unitFormat.js';

export const AGRI_FORECAST_DAYS = 7;
/** Exactly this many consecutive dates are required; any other count refuses (G8). */
export const AGRI_MAX_DAILY_SAMPLES = 7;
/** 168 measured (167 or 169 on a DST day); over the cap refuses. */
export const AGRI_MAX_HOURLY_SAMPLES = 200;
/** One season plus a day: the archive axis cap. */
export const AGRI_MAX_SEASON_DAYS = 367;
export const AGRI_BASE_MIN_C = -20;
export const AGRI_BASE_MAX_C = 40;
export const SOIL_TEMPERATURE_DEPTHS = ['0cm', '6cm', '18cm', '54cm'] as const;
export const SOIL_MOISTURE_LAYERS = ['0_to_1cm', '1_to_3cm', '3_to_9cm', '9_to_27cm', '27_to_81cm'] as const;

export type SoilTemperatureDepth = typeof SOIL_TEMPERATURE_DEPTHS[number];
export type SoilMoistureLayer = typeof SOIL_MOISTURE_LAYERS[number];
export type Crop = 'corn' | 'soybean' | 'wheat' | 'cotton';
export const CROPS: readonly Crop[] = ['corn', 'soybean', 'wheat', 'cotton'];

export interface GddRule {
  baseC: number;
  capC: number | null;
  crop: Crop | null;
  custom: boolean;
}

export interface AgriculturalForecast {
  /** daily.time, YYYY-MM-DD, local. */
  dates: string[];
  tMaxC: (number | null)[];
  tMinC: (number | null)[];
  et0Mm: (number | null)[];
  precipMm: (number | null)[];
  /** hourly.time, YYYY-MM-DDTHH:MM, local. */
  hourlyTime: string[];
  soilTemperatureC: Record<SoilTemperatureDepth, (number | null)[]>;
  /** m3/m3. */
  soilMoisture: Record<SoilMoistureLayer, (number | null)[]>;
  /** When the body arrived, and its zone as sent. Set by the service; the cut at read counts from it. */
  received?: { at: number; timezone: unknown };
  /** Days that ended since the stored forecast arrived, cut at read by `dropForecastDates`. */
  pastDaysDropped?: number;
}

/** Fixed messages only, never body text. */
export class AgricultureShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgricultureShapeError';
  }
}

/** Fixed messages only. */
export class AgricultureUnitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgricultureUnitError';
  }
}

const SHAPE_MESSAGE = 'Agricultural data is not in the expected shape';
const UNIT_MESSAGE = 'Agricultural data is not in the expected units';

function shapeError(): AgricultureShapeError {
  return new AgricultureShapeError(SHAPE_MESSAGE);
}

function unitError(): AgricultureUnitError {
  return new AgricultureUnitError(UNIT_MESSAGE);
}

// ---------------------------------------------------------------------------
// Dates (Date.UTC components only, G162)
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HOUR_STAMP_RE = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;
const DAY_MS = 86_400_000;

function utcMsOfDate(date: string): number | null {
  if (!DATE_RE.test(date)) {
    return null;
  }
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  const ms = Date.UTC(y, m - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) {
    return null;
  }
  return ms;
}

function dateOfUtcMs(ms: number): string {
  const d = new Date(ms);
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** YYYY-MM-DD minus one day, by `Date.UTC` components (G162). */
export function previousDate(date: string): string {
  const ms = utcMsOfDate(date);
  if (ms === null) {
    throw shapeError();
  }
  return dateOfUtcMs(ms - DAY_MS);
}

// ---------------------------------------------------------------------------
// Narrowing from unknown (G197)
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDateKey(value: unknown): value is string {
  return typeof value === 'string' && utcMsOfDate(value) !== null;
}

/** A named series: an array of exactly `length` finite numbers or nulls. */
function narrowSeries(block: Record<string, unknown>, name: string, length: number): (number | null)[] {
  const raw = block[name];
  if (!Array.isArray(raw) || raw.length !== length) {
    throw shapeError();
  }
  const out: (number | null)[] = [];
  for (const sample of raw as unknown[]) {
    if (sample === null) {
      out.push(null);
    } else if (typeof sample === 'number' && Number.isFinite(sample)) {
      out.push(sample);
    } else {
      throw shapeError();
    }
  }
  return out;
}

function requireUnit(units: unknown, name: string, expected: string): void {
  if (!isRecord(units) || units[name] !== expected) {
    throw unitError();
  }
}

function narrowDailyAxis(daily: Record<string, unknown>): string[] {
  const raw = daily['time'];
  if (!Array.isArray(raw) || raw.length !== AGRI_MAX_DAILY_SAMPLES) {
    throw shapeError();
  }
  const dates: string[] = [];
  for (const entry of raw as unknown[]) {
    if (!isDateKey(entry)) {
      throw shapeError();
    }
    dates.push(entry);
  }
  for (let i = 1; i < dates.length; i++) {
    if (previousDate(dates[i]) !== dates[i - 1]) {
      throw shapeError();
    }
  }
  return dates;
}

function narrowHourlyAxis(hourly: Record<string, unknown>): string[] {
  const raw = hourly['time'];
  if (!Array.isArray(raw) || raw.length > AGRI_MAX_HOURLY_SAMPLES) {
    throw shapeError();
  }
  const stamps: string[] = [];
  for (const entry of raw as unknown[]) {
    if (typeof entry !== 'string' || !HOUR_STAMP_RE.test(entry) || !isDateKey(entry.slice(0, 10))) {
      throw shapeError();
    }
    stamps.push(entry);
  }
  return stamps;
}

/**
 * The forecast body, narrowed by field name with exact units. More samples than
 * the caps allow refuse the whole body (G8). `timezone_abbreviation` is never
 * read (G130).
 */
export function parseAgriculturalForecast(body: unknown): AgriculturalForecast {
  if (!isRecord(body)) {
    throw shapeError();
  }
  const daily = body['daily'];
  const hourly = body['hourly'];
  if (!isRecord(daily) || !isRecord(hourly)) {
    throw shapeError();
  }
  const dates = narrowDailyAxis(daily);
  const hourlyTime = narrowHourlyAxis(hourly);
  const tMaxC = narrowSeries(daily, 'temperature_2m_max', dates.length);
  const tMinC = narrowSeries(daily, 'temperature_2m_min', dates.length);
  const et0Mm = narrowSeries(daily, 'et0_fao_evapotranspiration', dates.length);
  const precipMm = narrowSeries(daily, 'precipitation_sum', dates.length);
  const soilTemperatureC = {} as Record<SoilTemperatureDepth, (number | null)[]>;
  for (const depth of SOIL_TEMPERATURE_DEPTHS) {
    soilTemperatureC[depth] = narrowSeries(hourly, `soil_temperature_${depth}`, hourlyTime.length);
  }
  const soilMoisture = {} as Record<SoilMoistureLayer, (number | null)[]>;
  for (const layer of SOIL_MOISTURE_LAYERS) {
    soilMoisture[layer] = narrowSeries(hourly, `soil_moisture_${layer}`, hourlyTime.length);
  }

  const dailyUnits = body['daily_units'];
  requireUnit(dailyUnits, 'temperature_2m_max', '°C');
  requireUnit(dailyUnits, 'temperature_2m_min', '°C');
  requireUnit(dailyUnits, 'et0_fao_evapotranspiration', 'mm');
  requireUnit(dailyUnits, 'precipitation_sum', 'mm');
  const hourlyUnits = body['hourly_units'];
  for (const depth of SOIL_TEMPERATURE_DEPTHS) {
    requireUnit(hourlyUnits, `soil_temperature_${depth}`, '°C');
  }
  for (const layer of SOIL_MOISTURE_LAYERS) {
    requireUnit(hourlyUnits, `soil_moisture_${layer}`, 'm³/m³');
  }

  return { dates, tMaxC, tMinC, et0Mm, precipMm, hourlyTime, soilTemperatureC, soilMoisture };
}

/** One copy of each named series, cut by `cut`. */
function cutSeries<K extends string>(
  series: Record<K, (number | null)[]>,
  names: readonly K[],
  cut: (values: (number | null)[]) => (number | null)[]
): Record<K, (number | null)[]> {
  const out = {} as Record<K, (number | null)[]>;
  for (const name of names) {
    out[name] = cut(series[name]);
  }
  return out;
}

/**
 * The forecast without its first `count` dates, carrying `pastDaysDropped: count`.
 *
 * A count that is not a positive whole number returns the same object.
 * `undefined` when no date is left; the caller reads that as a miss. The hours
 * are kept by position, worked out once from `hourlyTime`, because a day can
 * have 23 or 25 of them and a fall-back day repeats a stamp (G215). The input is
 * never written to.
 */
export function dropForecastDates(
  forecast: AgriculturalForecast,
  count: number
): AgriculturalForecast | undefined {
  if (!(count > 0) || !Number.isInteger(count)) {
    return forecast;
  }
  if (count >= forecast.dates.length) {
    return undefined;
  }
  const newFirst = forecast.dates[count];
  const kept = forecast.hourlyTime.map(stamp => stamp.slice(0, 10) >= newFirst);
  const cutHours = <T>(values: readonly T[]): T[] => values.filter((_, i) => kept[i]);
  return {
    ...forecast,
    dates: forecast.dates.slice(count),
    tMaxC: forecast.tMaxC.slice(count),
    tMinC: forecast.tMinC.slice(count),
    et0Mm: forecast.et0Mm.slice(count),
    precipMm: forecast.precipMm.slice(count),
    hourlyTime: cutHours(forecast.hourlyTime),
    soilTemperatureC: cutSeries(forecast.soilTemperatureC, SOIL_TEMPERATURE_DEPTHS, cutHours),
    soilMoisture: cutSeries(forecast.soilMoisture, SOIL_MOISTURE_LAYERS, cutHours),
    pastDaysDropped: count
  };
}

/**
 * The archive body's daily max and min, one ordered row per date of the
 * inclusive range [startDate, endDate]. A short, duplicate, shifted or extra
 * axis refuses; a null max or min stays a counted missing day.
 */
export function seasonDaysFromArchive(body: unknown, startDate: string, endDate: string): DegreeDayInput[] {
  const startMs = utcMsOfDate(startDate);
  const endMs = utcMsOfDate(endDate);
  if (startMs === null || endMs === null || endMs < startMs) {
    throw shapeError();
  }
  const count = Math.round((endMs - startMs) / DAY_MS) + 1;
  if (count > AGRI_MAX_SEASON_DAYS) {
    throw shapeError();
  }
  if (!isRecord(body)) {
    throw shapeError();
  }
  const daily = body['daily'];
  if (!isRecord(daily)) {
    throw shapeError();
  }
  const time = daily['time'];
  if (!Array.isArray(time) || time.length !== count) {
    throw shapeError();
  }
  for (let i = 0; i < count; i++) {
    if (time[i] !== dateOfUtcMs(startMs + i * DAY_MS)) {
      throw shapeError();
    }
  }
  const max = narrowSeries(daily, 'temperature_2m_max', count);
  const min = narrowSeries(daily, 'temperature_2m_min', count);
  const units = body['daily_units'];
  requireUnit(units, 'temperature_2m_max', '°C');
  requireUnit(units, 'temperature_2m_min', '°C');
  return max.map((value, i) => ({ max: value, min: min[i] }));
}

// ---------------------------------------------------------------------------
// Computation
// ---------------------------------------------------------------------------

export function fahrenheitToCelsius(f: number): number {
  return (f - 32) / 1.8;
}

/** A custom base wins and has no cap; otherwise the crop table; otherwise base 10, no cap. */
export function resolveGddRule(crop: Crop | undefined, baseTemperatureC: number | undefined): GddRule {
  if (baseTemperatureC !== undefined) {
    return { baseC: baseTemperatureC, capC: null, crop: crop ?? null, custom: true };
  }
  switch (crop) {
    case 'corn':
    case 'soybean':
      return { baseC: 10, capC: 30, crop, custom: false };
    case 'wheat':
      return { baseC: 0, capC: null, crop, custom: false };
    case 'cotton':
      return { baseC: 15.6, capC: null, crop, custom: false };
    default:
      return { baseC: 10, capC: null, crop: null, custom: false };
  }
}

function clampTo(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

function usable(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value);
}

function clampDay(day: DegreeDayInput, rule: GddRule): DegreeDayInput {
  if (rule.capC === null || !usable(day.max) || !usable(day.min)) {
    return day;
  }
  return { max: clampTo(day.max, rule.baseC, rule.capC), min: clampTo(day.min, rule.baseC, rule.capC) };
}

/** `cooling` of the result is the GDD total in degC-days; a null day is excluded and counted. */
export function gddDays(days: readonly DegreeDayInput[], rule: GddRule): DegreeDayResult {
  return computeDegreeDays(days.map(day => clampDay(day, rule)), rule.baseC);
}

/**
 * Mean of the finite samples of each date. A date is complete only with 24
 * distinct hour stamps that each carry a finite sample and no stamp repeated (a
 * repeat, even with a null sample, makes the date incomplete): otherwise null.
 */
export function soilDailyMeans(
  time: readonly string[],
  series: readonly (number | null)[],
  dates: readonly string[]
): (number | null)[] {
  return dates.map(date => {
    let sum = 0;
    let n = 0;
    let repeated = false;
    const stamps = new Set<string>();
    for (let i = 0; i < time.length; i++) {
      if (time[i].slice(0, 10) !== date) {
        continue;
      }
      if (stamps.has(time[i])) {
        repeated = true;
      }
      stamps.add(time[i]);
      const sample = series[i];
      if (usable(sample)) {
        sum += sample;
        n += 1;
      }
    }
    return !repeated && n >= HOURS_PER_COMPLETE_DAY ? sum / n : null;
  });
}

export type SoilState = 'data' | 'water-or-ice' | 'not-available';

/**
 * `water-or-ice` when at least one finite sample exists and every finite sample
 * in all five layers is exactly 0; `not-available` when every sample is null.
 * Here 0 is the signal, and only in all layers together (G56).
 */
export function classifySoilMoisture(f: AgriculturalForecast): SoilState {
  let finite = 0;
  let nonZero = false;
  for (const layer of SOIL_MOISTURE_LAYERS) {
    for (const sample of f.soilMoisture[layer]) {
      if (usable(sample)) {
        finite += 1;
        if (sample !== 0) {
          nonZero = true;
        }
      }
    }
  }
  if (finite === 0) {
    return 'not-available';
  }
  return nonZero ? 'data' : 'water-or-ice';
}

export function classifySoilTemperature(f: AgriculturalForecast): 'data' | 'not-available' {
  for (const depth of SOIL_TEMPERATURE_DEPTHS) {
    if (f.soilTemperatureC[depth].some(usable)) {
      return 'data';
    }
  }
  return 'not-available';
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export type SeasonOutcome =
  | { kind: 'none' }
  | { kind: 'forecast-days-only'; startDate: string }
  | { kind: 'ok'; startDate: string; endDate: string; result: DegreeDayResult }
  | { kind: 'failed'; startDate: string };

export interface AgriculturalReportInput {
  forecast: AgriculturalForecast;
  rule: GddRule;
  prefs: UnitPreferences;
  /** The custom base as the caller sent it, in the call's temperature unit. */
  customBase?: number;
  season: SeasonOutcome;
}

const DASH = '—';

/** `Dec 7`: the day label without its weekday. */
function monthDay(date: string, withYear = false): string {
  return formatDayLabel(date).slice(4) + (withYear ? `, ${date.slice(0, 4)}` : '');
}

function temperatureNumber(valueInUnit: number, decimals: number): string {
  const rounded = displayValue(valueInUnit, decimals);
  return String(rounded);
}

function degreeDayFactor(prefs: UnitPreferences): number {
  return prefs.temperature === 'F' ? 1.8 : 1;
}

function degreeDayLabel(prefs: UnitPreferences): string {
  return `°${prefs.temperature}-days`;
}

function dayGdd(forecast: AgriculturalForecast, rule: GddRule): (number | null)[] {
  return forecast.dates.map((_, i) => {
    const result = gddDays([{ max: forecast.tMaxC[i], min: forecast.tMinC[i] }], rule);
    return result.usedDays === 1 ? result.cooling : null;
  });
}

function sumUsable(values: readonly (number | null)[]): { total: number; used: number } {
  let total = 0;
  let used = 0;
  for (const value of values) {
    if (usable(value)) {
      total += value;
      used += 1;
    }
  }
  return { total, used };
}

function ruleText(input: AgriculturalReportInput): { base: string; capText: string; label: string } {
  const { rule, prefs, customBase } = input;
  const unit = `°${prefs.temperature}`;
  let base: string;
  if (rule.custom) {
    const sent = customBase !== undefined ? customBase : convertTemperatureFromC(rule.baseC, prefs);
    base = `${temperatureNumber(sent, 1)} ${unit}`;
  } else {
    base = `${temperatureNumber(convertTemperatureFromC(rule.baseC, prefs), prefs.temperature === 'F' ? 0 : 1)} ${unit}`;
  }
  let capText = '';
  if (rule.capC !== null) {
    capText = `, upper cap ${temperatureNumber(convertTemperatureFromC(rule.capC, prefs), 0)} ${unit}`;
  }
  let label: string;
  if (rule.custom) {
    label = 'custom base; simple average';
  } else if (rule.capC !== null) {
    label = `${rule.crop ?? 'crop'}; modified method: daily high and low held between base and cap`;
  } else if (rule.crop !== null) {
    label = `${rule.crop}; simple average`;
  } else {
    label = 'default base; simple average';
  }
  return { base, capText, label };
}

function dailySection(input: AgriculturalReportInput): string {
  const { forecast, rule, prefs } = input;
  const factor = degreeDayFactor(prefs);
  const decimals = prefs.precipitation === 'mm' ? 1 : 2;
  const gdd = dayGdd(forecast, rule);
  const et0 = forecast.et0Mm.map(v => (usable(v) ? v : null));
  const precip = forecast.precipMm.map(v => (usable(v) ? v : null));
  const unit = precipitationLabel(prefs);

  const rows = forecast.dates.map((date, i) => {
    const g = gdd[i];
    const e = et0[i];
    const p = precip[i];
    const gCell = g === null ? DASH : displayValue(g * factor, 1).toFixed(1);
    const eCell = e === null ? DASH : amountNumber(convertPrecipFromMm(e, prefs), decimals);
    const pCell = p === null ? DASH : amountNumber(convertPrecipFromMm(p, prefs), decimals);
    return `| ${formatDayLabel(date)} | ${gCell} | ${eCell} | ${pCell} |`;
  });

  const days = forecast.dates.length;
  const cell = (total: number, used: number, fmt: (v: number) => string): string =>
    used === days ? fmt(total) : `${used === 0 ? DASH : fmt(total)} (${used} of ${days} days)`;
  const g = sumUsable(gdd);
  const e = sumUsable(et0);
  const p = sumUsable(precip);
  const totalRow = `| **${days}-day total** | ${cell(g.total, g.used, v => displayValue(v * factor, 0).toFixed(0))} | ${cell(
    e.total, e.used, v => amountNumber(convertPrecipFromMm(v, prefs), decimals)
  )} | ${cell(p.total, p.used, v => amountNumber(convertPrecipFromMm(v, prefs), decimals))} |`;

  return [
    '## Daily',
    '',
    `| Date | GDD (${degreeDayLabel(prefs)}) | ET0 (${unit}) | Precipitation (${unit}) |`,
    '|---|---|---|---|',
    ...rows,
    totalRow
  ].join('\n');
}

function gddSection(input: AgriculturalReportInput): string {
  const { forecast, rule, prefs, season } = input;
  const factor = degreeDayFactor(prefs);
  const unit = degreeDayLabel(prefs);
  const { base, capText, label } = ruleText(input);
  const week = gddDays(
    forecast.dates.map((_, i) => ({ max: forecast.tMaxC[i], min: forecast.tMinC[i] })),
    rule
  );
  // A total of no day is not 0: nothing is known.
  const total = (result: DegreeDayResult): string =>
    result.usedDays === 0 ? 'not available' : `${displayValue(result.cooling * factor, 0).toFixed(0)} ${unit}`;
  const disclosure = rule.custom
    ? ''
    : ' Crop bases and caps are project heuristics from common published conventions, not an official rating.';
  const lines = [
    '## Growing Degree Days',
    '',
    `**Base:** ${base}${capText} (${label}).${disclosure}`,
    `**Next ${forecast.dates.length} days:** ${total(week)} (${week.usedDays} of ${week.totalDays} days).`
  ];
  const lastDate = forecast.dates[forecast.dates.length - 1];
  // A season that crosses a year names the years: `Dec 30` could be either end of it.
  const withYear = season.kind !== 'none' && season.startDate.slice(0, 4) !== lastDate.slice(0, 4);
  const day = (date: string): string => monthDay(date, withYear);
  switch (season.kind) {
    case 'none':
      break;
    case 'forecast-days-only': {
      const from = forecast.dates.findIndex(d => d >= season.startDate);
      const slice = from === -1 ? [] : forecast.dates.map((_, i) => i).filter(i => i >= from);
      const result = gddDays(slice.map(i => ({ max: forecast.tMaxC[i], min: forecast.tMinC[i] })), rule);
      // The day count is part of the line: a null day is named, never read as 0 (G56).
      lines.push(
        `**Since ${day(season.startDate)} (forecast days only):** ${total(result)} through ${day(lastDate)} (${result.usedDays} of ${result.totalDays} days).`
      );
      break;
    }
    case 'ok':
      lines.push(
        `**Since ${day(season.startDate)} (through ${day(season.endDate)}, Open-Meteo archive):** ${total(season.result)} (${season.result.usedDays} of ${season.result.totalDays} days).`
      );
      // Without one of its two parts the sum would be the other part under a wrong name.
      if (season.result.usedDays > 0 && week.usedDays > 0) {
        const projected = { ...week, cooling: season.result.cooling + week.cooling };
        // The last day that is in the sum: just after midnight the last forecast day can have no value yet.
        const hasValue = forecast.dates.map((_, i) => gddDays([{ max: forecast.tMaxC[i], min: forecast.tMinC[i] }], rule).usedDays === 1);
        const lastUsed = hasValue.lastIndexOf(true);
        const missing = hasValue.slice(0, lastUsed).filter(has => !has).length;
        const gap = missing === 0 ? '' : `, without ${missing} forecast day${missing === 1 ? '' : 's'} that ${missing === 1 ? 'has' : 'have'} no value`;
        lines.push(`**Projected through ${day(forecast.dates[lastUsed])}:** ${total(projected)}${gap}.`);
      }
      break;
    case 'failed':
      lines.push(
        `**Since ${day(season.startDate)}:** could not be retrieved from the Open-Meteo archive${week.usedDays === 0 ? '' : `; the ${forecast.dates.length}-day total above still stands`}.`
      );
      break;
  }
  // Each summary line is a list item: single-newline prose lines would merge into one paragraph.
  return lines.map((line, i) => (i < 2 ? line : `- ${line}`)).join('\n');
}

const NOT_AVAILABLE_LINE = 'Not available from the model at this point.';

function soilTemperatureSection(input: AgriculturalReportInput): string {
  const { forecast, prefs } = input;
  const heading = '## Soil Temperature (daily mean)';
  if (classifySoilTemperature(forecast) === 'not-available') {
    return `${heading}\n\n${NOT_AVAILABLE_LINE}`;
  }
  const inches = prefs.precipitation === 'inch';
  const header = ['0 cm (surface)', inches ? '6 cm (2 in)' : '6 cm', inches ? '18 cm (7 in)' : '18 cm', inches ? '54 cm (21 in)' : '54 cm'];
  const means = SOIL_TEMPERATURE_DEPTHS.map(depth =>
    soilDailyMeans(forecast.hourlyTime, forecast.soilTemperatureC[depth], forecast.dates)
  );
  const rows = forecast.dates.map((date, i) => {
    const cells = means.map(series => {
      const v = series[i];
      return v === null ? DASH : formatTemperatureFromC(v, prefs);
    });
    return `| ${formatDayLabel(date)} | ${cells.join(' | ')} |`;
  });
  return [heading, '', `| Date | ${header.join(' | ')} |`, '|---|---|---|---|---|', ...rows].join('\n');
}

function soilMoistureSection(input: AgriculturalReportInput): string {
  const { forecast } = input;
  const heading = '## Soil Moisture (daily mean, % water by volume)';
  if (classifySoilMoisture(forecast) === 'not-available') {
    return `${heading}\n\n${NOT_AVAILABLE_LINE}`;
  }
  const header = ['0–1 cm', '1–3 cm', '3–9 cm', '9–27 cm', '27–81 cm'];
  const means = SOIL_MOISTURE_LAYERS.map(layer =>
    soilDailyMeans(forecast.hourlyTime, forecast.soilMoisture[layer], forecast.dates)
  );
  const rows = forecast.dates.map((date, i) => {
    const cells = means.map(series => {
      const v = series[i];
      return v === null ? DASH : `${displayValue(v * 100, 0).toFixed(0)}%`;
    });
    return `| ${formatDayLabel(date)} | ${cells.join(' | ')} |`;
  });
  return [heading, '', `| Date | ${header.join(' | ')} |`, '|---|---|---|---|---|---|', ...rows].join('\n');
}

const WATER_OR_ICE_SECTION =
  "## Soil\n\nNo soil data: the model's grid cell at this point is water or ice. Soil temperatures are not shown, because they would be water-surface or ice temperatures.";

/** The whole report text, without the location line (the handler prepends it). */
export function formatAgriculturalReport(input: AgriculturalReportInput): string {
  const soil = classifySoilMoisture(input.forecast) === 'water-or-ice'
    ? [WATER_OR_ICE_SECTION]
    : [soilTemperatureSection(input), soilMoistureSection(input)];
  const days = input.forecast.dates.length;
  const dropped = input.forecast.pastDaysDropped;
  // Trimmed: the blocks are joined with a blank line already.
  const shortLine = pastMidnightLine(dropped, days, days + (dropped ?? 0)).trim();
  return [
    '# Agricultural Weather',
    `*Modelled by DWD ICON via Open-Meteo for the grid cell at this point, not measured in the field; next ${days} days.*`,
    ...(shortLine === '' ? [] : [shortLine]),
    dailySection(input),
    gddSection(input),
    ...soil,
    '*ET0 is the FAO-56 reference evapotranspiration of a well-watered grass surface. A crop\'s water use is ET0 × that crop\'s coefficient, which is not computed here.*',
    '*Source: Open-Meteo (DWD ICON model)*'
  ].join('\n\n');
}
