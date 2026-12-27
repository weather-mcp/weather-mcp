/**
 * NOAA Climate Prediction Center drought outlooks at one point: constants, request parameters, the
 * parse of the two maps, the date rules and the line (pure: no I/O, and the caller passes the clock).
 *
 * What the service says (verified live 2026-12-27, point queries on `cpc_drought_outlk`):
 *   - layer 1 is the monthly map, layer 4 the seasonal one. Each answers `features` of
 *     `{ attributes }` with `outlook`, `fcst_date` (text, `M/D/YYYY`) and `target` (text: `Dec 2026`
 *     on the monthly map, `March 31` with **no year** on the seasonal one);
 *   - `Worsens` is in the data and not in the service's own legend, and its four `fid_*` flags are
 *     all 0, as they are for `No_Drought`. So only `outlook` is read, never a flag;
 *   - `No_Drought` is an area of its own. `features: []` is a gap in the map (Miami, San Juan) and
 *     says nothing about drought;
 *   - an ArcGIS query error is HTTP 200 with `{"error":{…}}` and no `features`.
 *
 * **What the text may claim.** The words are those of CPC's own legend, each map with its own dates:
 * the two maps have different issue dates and can disagree. A gap, a failure and an old map are "not
 * available here", never "No drought". "No drought" is never a line of its own, because the point can
 * be clear while part of the county is in drought. No probability, no advice, no merged verdict.
 * CPC's legend is headed "Forecast Category", so each part of the line says "forecast": without it,
 * "December 2026: drought removed" below a county in drought reads as a thing that has happened.
 *
 * Dates are read by pattern and counted as UTC days, never through `new Date(text)` (G162).
 */

import { cpcOutlookQueryParams } from './cpcOutlook.js';

/** The two maps: one month, and about three months. */
export type DroughtOutlookMap = 'monthly' | 'seasonal';

/** The path of each map's point query. */
export const CPC_DROUGHT_LAYER_PATHS: Readonly<Record<DroughtOutlookMap, string>> = {
  monthly: '/vector/rest/services/outlooks/cpc_drought_outlk/MapServer/1/query',
  seasonal: '/vector/rest/services/outlooks/cpc_drought_outlk/MapServer/4/query',
};

/** The largest answer measured is 1,079 B with all fields; 64 KiB is over 60 times that. */
export const CPC_DROUGHT_MAX_RESPONSE_BYTES = 64 * 1024;

/** More features than this on one point refuses the answer (G8). */
export const CPC_DROUGHT_MAX_FEATURES = 16;

/** Per request. Longer than the section's wait, so that a slow answer still serves the next call. */
export const CPC_DROUGHT_REQUEST_TIMEOUT_MS = 30_000;

/** How long the answer waits for the line. */
export const DROUGHT_OUTLOOK_WAIT_MS = 6_000;

/**
 * From the start of that wait: a map that has not answered by now is "not available here" in this answer,
 * so that a slow map does not hide the other one. Its request goes on, for the next call.
 */
export const DROUGHT_MAP_WAIT_MS = 5_000;

/** CPC issues the seasonal map on the third Thursday, at most 35 days apart; one week more for a late issue. */
export const SEASONAL_MAX_ISSUE_AGE_DAYS = 42;

/** A seasonal target further from its issue than this is not one that CPC makes (104 days on 2026-12-17). */
export const SEASONAL_MAX_TARGET_DAYS = 130;

export const MONTHLY_DROUGHT_UNUSABLE_MESSAGE = 'NOAA monthly drought outlook returned an unusable response';
export const SEASONAL_DROUGHT_UNUSABLE_MESSAGE = 'NOAA seasonal drought outlook returned an unusable response';

const DAY_MS = 86_400_000;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

/** The words of CPC's map legend. `No_Drought` has none here: the line prints it in another form. */
const OUTLOOK_WORDS = {
  No_Drought: null,
  Persistence: 'drought unchanged',
  Improvement: 'drought improves',
  Removal: 'drought removed',
  Development: 'drought develops',
  Worsens: 'drought worsens',
} as const;

export type DroughtOutlookWord = keyof typeof OUTLOOK_WORDS;

export interface DroughtOutlookArea {
  readonly kind: 'area';
  readonly word: DroughtOutlookWord;
  /** The issue day, `YYYY-MM-DD`. */
  readonly issued: string;
  /** The last day of the map's validity, `YYYY-MM-DD`. */
  readonly validTo: string;
}

export interface MonthlyDroughtOutlookArea extends DroughtOutlookArea {
  /** The full English name of the target month. */
  readonly month: string;
  readonly year: number;
}

/** The map has no area at the point. That says nothing about drought. */
export interface DroughtOutlookGap {
  readonly kind: 'gap';
}

export type MonthlyDroughtOutlook = DroughtOutlookGap | MonthlyDroughtOutlookArea;
export type SeasonalDroughtOutlook = DroughtOutlookGap | DroughtOutlookArea;

/** The query parameters of either map. Throws on a non-finite coordinate. */
export function cpcDroughtQueryParams(latitude: number, longitude: number): Record<string, string> {
  return { ...cpcOutlookQueryParams(latitude, longitude), outFields: 'outlook,fcst_date,target' };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 00:00 UTC of a real calendar day, or `undefined`: `Date.UTC` rolls 30 February over (G272). */
function utcDay(year: number, month: number, day: number): number | undefined {
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  return back.getUTCFullYear() === year && back.getUTCMonth() === month - 1 && back.getUTCDate() === day ? ms : undefined;
}

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The month number (1-12) of a full or three-letter English name. */
function monthNumber(name: string): number | undefined {
  const index = MONTH_NAMES.findIndex((full) => name === full || name === full.slice(0, 3));
  return index === -1 ? undefined : index + 1;
}

function parseIssueDay(text: string): number | undefined {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  return match ? utcDay(Number(match[3]), Number(match[1]), Number(match[2])) : undefined;
}

interface RawArea {
  readonly word: DroughtOutlookWord;
  readonly issuedMs: number;
  readonly target: string;
}

/**
 * The one area at the point, `null` for a gap, `undefined` for an answer that cannot be used. Every
 * feature must be readable, and all of them must agree in the word and in both dates.
 */
function readArea(body: unknown): RawArea | null | undefined {
  if (!isRecord(body) || Object.hasOwn(body, 'error') || !Array.isArray(body.features)) return undefined;
  // A transfer-limited answer is partial, and may be empty: never a gap (G8).
  if (body.exceededTransferLimit === true) return undefined;
  const features: unknown[] = body.features;
  if (features.length > CPC_DROUGHT_MAX_FEATURES) return undefined;

  let first: { outlook: string; fcstDate: string; target: string } | null = null;
  for (const feature of features) {
    if (!isRecord(feature) || !isRecord(feature.attributes)) return undefined;
    const { outlook, fcst_date: fcstDate, target } = feature.attributes;
    if (typeof outlook !== 'string' || typeof fcstDate !== 'string' || typeof target !== 'string') return undefined;
    if (first === null) {
      first = { outlook, fcstDate, target };
    } else if (outlook !== first.outlook || fcstDate !== first.fcstDate || target !== first.target) {
      return undefined;
    }
  }
  if (first === null) return null;

  // By own key: `constructor` is not a word (G117).
  if (!Object.hasOwn(OUTLOOK_WORDS, first.outlook)) return undefined;
  const issuedMs = parseIssueDay(first.fcstDate);
  if (issuedMs === undefined) return undefined;
  return { word: first.outlook as DroughtOutlookWord, issuedMs, target: first.target };
}

/** The monthly map (layer 1). Its target is the month of issue or the next one. Throws the fixed text. */
export function parseMonthlyDroughtOutlook(body: unknown): MonthlyDroughtOutlook {
  const unusable = (): Error => new Error(MONTHLY_DROUGHT_UNUSABLE_MESSAGE);
  const area = readArea(body);
  if (area === undefined) throw unusable();
  if (area === null) return { kind: 'gap' };

  const match = /^([A-Za-z]+) (\d{4})$/.exec(area.target);
  const month = match ? monthNumber(match[1]!) : undefined;
  if (!match || month === undefined) throw unusable();
  const year = Number(match[2]);
  const issued = new Date(area.issuedMs);
  const monthsAhead = (year - issued.getUTCFullYear()) * 12 + (month - 1 - issued.getUTCMonth());
  if (monthsAhead !== 0 && monthsAhead !== 1) throw unusable();
  return {
    kind: 'area',
    word: area.word,
    issued: isoDay(area.issuedMs),
    // Day 0 of the month after is the last day of the target month.
    validTo: isoDay(Date.UTC(year, month, 0)),
    month: MONTH_NAMES[month - 1]!,
    year,
  };
}

/**
 * The seasonal map (layer 4). Its target has no year: the first year that puts it on or after the issue
 * day is taken, and a target too far from the issue refuses the answer. Throws the fixed text.
 */
export function parseSeasonalDroughtOutlook(body: unknown): SeasonalDroughtOutlook {
  const unusable = (): Error => new Error(SEASONAL_DROUGHT_UNUSABLE_MESSAGE);
  const area = readArea(body);
  if (area === undefined) throw unusable();
  if (area === null) return { kind: 'gap' };

  const match = /^([A-Za-z]+) (\d{1,2})$/.exec(area.target);
  const month = match ? monthNumber(match[1]!) : undefined;
  if (!match || month === undefined) throw unusable();
  const issueYear = new Date(area.issuedMs).getUTCFullYear();
  const targetMs = [issueYear, issueYear + 1]
    .map((year) => utcDay(year, month, Number(match[2])))
    .find((ms) => ms !== undefined && ms >= area.issuedMs);
  if (targetMs === undefined || (targetMs - area.issuedMs) / DAY_MS > SEASONAL_MAX_TARGET_DAYS) throw unusable();
  return { kind: 'area', word: area.word, issued: isoDay(area.issuedMs), validTo: isoDay(targetMs) };
}

/**
 * True when the map can be used today (UTC): issued today or before, still valid, and, for the seasonal
 * map, issued at most 42 days ago. Without that last limit a frozen map would pass for three months.
 */
export function isDroughtMapCurrent(area: DroughtOutlookArea, map: DroughtOutlookMap, nowMs: number): boolean {
  const today = isoDay(nowMs);
  if (area.validTo < today || area.issued > today) return false;
  if (map === 'monthly') return true;
  return (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${area.issued}T00:00:00Z`)) / DAY_MS <= SEASONAL_MAX_ISSUE_AGE_DAYS;
}

/** What one map says: a sentence of the line. */
function describeArea(map: DroughtOutlookMap, period: string, area: DroughtOutlookArea): string {
  const words = OUTLOOK_WORDS[area.word] ?? `marked "No drought" on the ${map} map`;
  return `Forecast ${period}: ${words} (issued ${area.issued}).`;
}

/**
 * The line, without a trailing newline, or `''` when no usable map has a drought word at the point.
 * `'failed'` is a map whose request or answer failed, or that did not answer in time.
 */
export function formatDroughtOutlookLine(
  monthly: MonthlyDroughtOutlook | 'failed',
  seasonal: SeasonalDroughtOutlook | 'failed',
  nowMs: number
): string {
  const month = monthly !== 'failed' && monthly.kind === 'area' && isDroughtMapCurrent(monthly, 'monthly', nowMs) ? monthly : null;
  const season = seasonal !== 'failed' && seasonal.kind === 'area' && isDroughtMapCurrent(seasonal, 'seasonal', nowMs) ? seasonal : null;
  if (![month, season].some((area) => area !== null && area.word !== 'No_Drought')) return '';

  const monthText = month ? describeArea('monthly', `for ${month.month} ${month.year}`, month) : 'Monthly outlook: not available here.';
  const seasonText = season ? describeArea('seasonal', `through ${season.validTo}`, season) : 'Seasonal outlook: not available here.';
  return `**Drought outlook (NOAA Climate Prediction Center, at this point, not the whole county):** ${monthText} ${seasonText}`;
}
