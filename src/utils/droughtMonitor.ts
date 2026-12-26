/**
 * US Drought Monitor county line: pure parse, selection and copy.
 *
 * Zero I/O. The service fetches, this module narrows and computes, the
 * handler renders. The request is `statisticsType=1` (cumulative: `d0` is the
 * share of the county at D0 or worse). Categorical shares are derived from it
 * (`cat_k = cum_k - cum_(k+1)`, `cat_4 = cum_4`). Each category with at least
 * 1% at its display value is named, worst first, so a sliver of the worst one
 * does not hide a large share of a milder one. Each percentage printed is the
 * share of the county in exactly that category.
 *
 * Verified live 2026-11-30: JSON numbers, `mapDate` `YYYY-MM-DDT00:00:00`.
 * A row is also checked against `none` when present: `none + d0` is 100, and a
 * row that contradicts itself is refused.
 */

import type {
  CensusGeographiesResponse,
  UsdmCountyRow
} from '../types/usdm.js';
import { displayValue } from './displayBanding.js';

/** Largest USDM answer measured: 1,433 bytes for six rows; 64 KiB is well over 8x the 16-row cap. */
export const USDM_MAX_RESPONSE_BYTES = 65536;
/** Largest Census answer measured: 727 bytes; 64 KiB is well over 8x. */
export const CENSUS_GEOGRAPHIES_MAX_RESPONSE_BYTES = 65536;
/** A 35-day window holds at most 6 maps; more rows than this is refused whole. */
export const USDM_MAX_ROWS = 16;
export const USDM_WINDOW_DAYS = 35;
export const USDM_TREND_DAYS = 28;
export const USDM_STALE_DAYS = 14;
/**
 * The longest wait for the line: its two requests run one after the other. Measured 2026-12-25 over four cold
 * pairs (county lookup plus map rows): 0.2 to 0.6 s.
 */
export const DROUGHT_LINE_WAIT_MS = 12_000;

const DAY_MS = 86_400_000;
const FIELD_MAX_CHARS = 80;
/** Float tolerance for the non-increasing check and the categorical differences. */
const EPSILON = 1e-9;
/** USDM publishes two decimals and `none + d0` was observed exact on 30 live rows over five units (2026-11-30): rounding only. */
const NONE_D0_TOLERANCE = 0.5;
const FIPS_PATTERN = /^\d{5}$/;
const MAP_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T00:00:00$/;

const LEVEL_NAMES: readonly string[] = [
  'Abnormally Dry',
  'Moderate Drought',
  'Severe Drought',
  'Extreme Drought',
  'Exceptional Drought'
];

/** The kind of unit USDM names in its `county` field (a county, a parish, a borough, ...). */
export type DroughtAreaNoun =
  | 'county'
  | 'parish'
  | 'borough'
  | 'planning region'
  | 'municipality'
  | 'census area'
  | 'city'
  | 'municipio'
  | 'area';

/** Ordered, case-sensitive suffixes as USDM spells them (observed live 2026-11-30). The leading space is part of each. */
const AREA_SUFFIXES: ReadonlyArray<readonly [string, DroughtAreaNoun]> = [
  [' County', 'county'],
  [' Parish', 'parish'],
  [' Borough', 'borough'],
  [' Planning Region', 'planning region'],
  [' Municipality', 'municipality'],
  [' Census Area', 'census area'],
  [' City', 'city'],
  [' Municipio', 'municipio']
];

/** The noun for the unit USDM names, from its trailing word; `area` when unrecognised. */
export function droughtAreaNoun(county: string): DroughtAreaNoun {
  const name = county.trimEnd();
  for (const [suffix, noun] of AREA_SUFFIXES) {
    if (name.endsWith(suffix)) {
      return noun;
    }
  }
  return 'area';
}

/** One category with at least 1% of the area, at display precision. */
export interface DroughtCategory {
  level: 1 | 2 | 3 | 4;
  name: string;
  shown: number;
}

export interface DroughtSummary {
  /** Newest map date, `YYYY-MM-DD`. */
  mapDate: string;
  /** `{county}, {state}` as USDM gives them. */
  place: string;
  /** The kind of unit USDM names; absent means `county`. */
  area?: DroughtAreaNoun;
  /** Cumulative D0-or-worse share, display value. */
  shown0: number;
  /** Cumulative D1-or-worse share, display value. */
  shown1: number;
  /** Worst categorical share at display value, or null when none reaches 1%. */
  worst: DroughtCategory | null;
  /** The categories below `worst` that reach 1%, worst first; absent when there is none. */
  milder?: DroughtCategory[];
  /** D1-or-worse display value from the map exactly 28 days earlier, or null when there is none. */
  thenShown1: number | null;
}

interface ValidRow {
  mapMs: number;
  mapDate: string;
  place: string;
  area: DroughtAreaNoun;
  cum: [number, number, number, number, number];
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

function isoDate(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;
}

function usDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`;
}

/** The request window: today (UTC) and today minus 35 days, as `M/D/YYYY`, plus today as ISO. */
export function usdmQueryDates(nowMs: number): { startdate: string; enddate: string; enddateIso: string } {
  const d = new Date(nowMs);
  const todayMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return {
    startdate: usDate(todayMs - USDM_WINDOW_DAYS * DAY_MS),
    enddate: usDate(todayMs),
    enddateIso: isoDate(todayMs)
  };
}

function parseJson(body: string, what: string): unknown {
  if (typeof body !== 'string' || body.length === 0) {
    throw new Error(`${what} answer was empty`);
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error(`${what} answer was not JSON`);
  }
}

/**
 * The county FIPS from a Census geographies answer. `null` when the point is
 * not in a county (`geographies: {}`, as for Toronto); throws on a malformed
 * answer.
 */
export function parseCensusCountyFips(body: string): string | null {
  const parsed = parseJson(body, 'Census county lookup') as CensusGeographiesResponse | null;
  const geographies = parsed?.result?.geographies;
  if (geographies === null || geographies === undefined || typeof geographies !== 'object') {
    throw new Error('Census county lookup answer had an unexpected shape');
  }
  const counties = geographies.Counties;
  if (counties === undefined || counties === null) {
    return null;
  }
  if (!Array.isArray(counties)) {
    throw new Error('Census county lookup answer had an unexpected shape');
  }
  if (counties.length === 0) {
    return null;
  }
  for (const county of counties) {
    const geoid = county?.GEOID;
    if (typeof geoid === 'string' && FIPS_PATTERN.test(geoid)) {
      return geoid;
    }
  }
  throw new Error('Census county lookup answer had an unexpected shape');
}

function readPercent(value: unknown): number | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
    return undefined;
  }
  return value;
}

function readText(value: unknown): string | undefined {
  // Whitespace-only is empty for the rendered line ("   , IL"); the untrimmed value is kept otherwise.
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > FIELD_MAX_CHARS) {
    return undefined;
  }
  return value;
}

function parseMapDateMs(value: string): number | undefined {
  const m = MAP_DATE_PATTERN.exec(value);
  if (m === null) {
    return undefined;
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) {
    return undefined;
  }
  return ms;
}

function readRow(row: unknown): ValidRow | undefined {
  if (row === null || typeof row !== 'object' || Array.isArray(row)) {
    return undefined;
  }
  const r = row as UsdmCountyRow;
  const mapDateText = readText(r.mapDate);
  const county = readText(r.county);
  const state = readText(r.state);
  if (mapDateText === undefined || county === undefined || state === undefined) {
    return undefined;
  }
  const mapMs = parseMapDateMs(mapDateText);
  if (mapMs === undefined) {
    return undefined;
  }
  const d0 = readPercent(r.d0);
  const d1 = readPercent(r.d1);
  const d2 = readPercent(r.d2);
  const d3 = readPercent(r.d3);
  const d4 = readPercent(r.d4);
  if (d0 === undefined || d1 === undefined || d2 === undefined || d3 === undefined || d4 === undefined) {
    return undefined;
  }
  const cum: [number, number, number, number, number] = [d0, d1, d2, d3, d4];
  for (let k = 0; k < 4; k++) {
    // A rise means the categorical statistic came back: refuse, never guess.
    if (cum[k + 1]! - cum[k]! > EPSILON) {
      return undefined;
    }
  }
  // The statistics are complementary (`none + d0 = 100`). A body that contradicts itself is refused,
  // never guessed. Absent (`null` or missing) skips the check; a present value must be a percent.
  if (r.none !== null && r.none !== undefined) {
    const none = readPercent(r.none);
    if (none === undefined || Math.abs(none + d0 - 100) > NONE_D0_TOLERANCE) {
      return undefined;
    }
  }
  return { mapMs, mapDate: isoDate(mapMs), place: `${county}, ${state}`, area: droughtAreaNoun(county), cum };
}

const ROW_SHAPE_ERROR = 'US Drought Monitor answer had an unexpected shape';

/**
 * The USDM county rows from a response body. Refuses (throws a fixed `Error`)
 * on non-JSON, a non-array, more than `USDM_MAX_ROWS` rows (never trimmed: the
 * trend selection would read a trimmed set as complete) or any bad row.
 */
export function parseUsdmCountyRows(body: string): UsdmCountyRow[] {
  const parsed = parseJson(body, 'US Drought Monitor');
  if (!Array.isArray(parsed)) {
    throw new Error(ROW_SHAPE_ERROR);
  }
  if (parsed.length > USDM_MAX_ROWS) {
    throw new Error(`US Drought Monitor answer held more than ${USDM_MAX_ROWS} rows`);
  }
  for (const row of parsed) {
    if (readRow(row) === undefined) {
      throw new Error(ROW_SHAPE_ERROR);
    }
  }
  return parsed as UsdmCountyRow[];
}

/**
 * Summarise the newest map. `null` for no rows, `'stale'` when the newest map
 * is more than `USDM_STALE_DAYS` before `nowMs`. Rows are sorted here, never
 * trusted to arrive in order.
 */
export function summarizeDrought(
  rows: UsdmCountyRow[],
  nowMs: number
): DroughtSummary | null | 'stale' {
  if (rows.length === 0) {
    return null;
  }
  const valid: ValidRow[] = [];
  for (const row of rows) {
    const read = readRow(row);
    if (read === undefined) {
      throw new Error(ROW_SHAPE_ERROR);
    }
    valid.push(read);
  }
  valid.sort((a, b) => b.mapMs - a.mapMs);
  const newest = valid[0]!;
  if (nowMs - newest.mapMs > USDM_STALE_DAYS * DAY_MS) {
    return 'stale';
  }

  const shown0 = displayValue(newest.cum[0], 0);
  const shown1 = displayValue(newest.cum[1], 0);

  const categories: DroughtCategory[] = [];
  for (let k = 4; k >= 1; k--) {
    const next = k === 4 ? 0 : newest.cum[k + 1]!;
    // The binary subtraction can fall just below an exact half (1.40 - 0.90 is 0.4999...): take the noise off first.
    const cat = Math.max(0, Math.round((newest.cum[k]! - next) * 1e6) / 1e6);
    const shown = displayValue(cat, 0);
    if (shown >= 1) {
      categories.push({ level: k as 1 | 2 | 3 | 4, name: LEVEL_NAMES[k]!, shown });
    }
  }
  const [worst = null, ...milder] = categories;

  const thenMs = newest.mapMs - USDM_TREND_DAYS * DAY_MS;
  const then = valid.find((r) => r.mapMs === thenMs);
  const thenShown1 = then === undefined ? null : displayValue(then.cum[1], 0);

  return {
    mapDate: newest.mapDate,
    place: newest.place,
    area: newest.area,
    shown0,
    shown1,
    worst,
    ...(milder.length > 0 ? { milder } : {}),
    thenShown1
  };
}

function trendText(shown1: number, thenShown1: number | null): string {
  if (thenShown1 === null || (shown1 === 0 && thenShown1 === 0)) {
    return '';
  }
  if (shown1 === thenShown1) {
    return ' Drought area (D1–D4) unchanged from four weeks earlier.';
  }
  const direction = shown1 > thenShown1 ? 'up' : 'down';
  return ` Drought area (D1–D4) ${direction} from ${thenShown1}% four weeks earlier.`;
}

/** The one drought line, without a trailing newline. */
export function formatDroughtLine(summary: DroughtSummary): string {
  const head = `\u{1F3DC}\uFE0F **Drought (US Drought Monitor, map of ${summary.mapDate}):** ${summary.place} — `;
  const noun = summary.area ?? 'county';
  const trend = trendText(summary.shown1, summary.thenShown1);
  if (summary.worst !== null) {
    const w = summary.worst;
    const milder = (summary.milder ?? []).map((m) => `, ${m.shown}% in D${m.level} ${m.name}`).join('');
    return `${head}${w.shown}% of the ${noun} in D${w.level} ${w.name}${milder}, ${summary.shown0}% at least abnormally dry (D0).${trend}`;
  }
  if (summary.shown1 >= 1) {
    return `${head}${summary.shown1}% of the ${noun} in drought (D1–D4), ${summary.shown0}% at least abnormally dry (D0).${trend}`;
  }
  if (summary.shown0 >= 1) {
    return `${head}${summary.shown0}% of the ${noun} abnormally dry (D0), none in drought.${trend}`;
  }
  return `${head}no drought or abnormal dryness in the ${noun}.${trend}`;
}
