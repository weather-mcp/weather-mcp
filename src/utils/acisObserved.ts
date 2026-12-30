/**
 * RCC ACIS observed station days: the pure half. A MultiStnData coverage list
 * (`smry_only` counts), the nearest station with a usable record for a range,
 * and the StnData daily rows parsed to tagged values. No I/O: the service
 * imports from here, never the reverse.
 *
 * Third-party JSON, so every nested slot is narrowed from `unknown` (G197). The
 * StnData `data` rows follow our own `elems` order, the one place position is
 * the contract; each row's date is checked against the expected sequence.
 */

import { calculateDistance } from './distance.js';
import { monthDayOf } from './stationHistoryText.js';
import { singleLineText } from './upstreamText.js';
import {
  convertPrecipFromMm,
  formatDistanceFromKm,
  formatHeightFromFt,
  formatTemperatureFromC,
  precipitationLabel
} from './unitFormat.js';
import { CacheConfig } from '../config/cache.js';
import type { UnitPreferences } from '../config/units.js';
import {
  ACIS_NORMALS_MAX_STATIONS,
  ACIS_NORMALS_RADIUS_KM,
  pickStationId
} from './acisNormals.js';

/** A station qualifies when its count reaches this share of the usable days. */
export const ACIS_OBSERVED_MIN_COVERAGE = 0.8;
/** Daily rows render up to this many days; above it only the totals do. */
export const ACIS_OBSERVED_MAX_ROWS_SHOWN = 31;
/** More rows than this is not the answer we asked for (G8: refuse, never trim; totals come from the rows). */
export const ACIS_OBSERVED_MAX_ROWS = 400;
/** The StnData `elems`, in the order the row parser reads each row. */
export const ACIS_OBSERVED_ELEMS = ['maxt', 'mint', 'pcpn', 'snow', 'snwd'] as const;

type ObservedElem = (typeof ACIS_OBSERVED_ELEMS)[number];

/** The same elements as a request: `add: 't'` makes each cell `[value, hour of the reading]`. */
export const ACIS_OBSERVED_DAY_ELEMS = ACIS_OBSERVED_ELEMS.map(name => ({ name, add: 't' as const }));

/** One parsed cell. `missing` is the only unreported kind (G56: every encoding of it lands here). */
export type AcisObservedValue =
  | { kind: 'value'; n: number }
  | { kind: 'trace' }
  | { kind: 'missing' }
  /**
   * This day's amount is reported in a later accumulated total. ACIS writes "S" on the first day
   * of such a run only; `summarizeObservedDays` gives the "M" days after it this kind too.
   */
  | { kind: 'subsequent' }
  /** "<n>A": an amount accumulated over this day and the days of its run before it. */
  | { kind: 'accumulated'; n: number };

export interface AcisObservedDay {
  /** `YYYY-MM-DD` */
  date: string;
  maxt: AcisObservedValue;
  mint: AcisObservedValue;
  pcpn: AcisObservedValue;
  snow: AcisObservedValue;
  snwd: AcisObservedValue;
  /** Local hour (1-23) at which the high was read; absent at midnight, when not known, or with no high. */
  highHour?: number;
  /** The same for the low. */
  lowHour?: number;
  /** The same for the precipitation. */
  precipHour?: number;
}

export interface AcisObservedCandidate {
  sid: string;
  name: string;
  latitude: number;
  longitude: number;
  elevationFt?: number;
  /** Days with a `maxt` reading in the requested range (0 when ACIS sent "M"). */
  tempCount: number;
  /** Days with a `pcpn` reading in the requested range. */
  precipCount: number;
}

export interface AcisObservedSelection {
  candidate: AcisObservedCandidate;
  distanceKm: number;
  precipOnly: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** A count cell: a non-negative integer string or number; "M", empty and anything else is 0. */
function parseCount(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 ? value : 0;
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
    return 0;
  }
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

const MISSING: AcisObservedValue = { kind: 'missing' };
const NUMBER_PATTERN = /^-?\d+(\.\d+)?$/;
const ACCUMULATED_PATTERN = /^(-?\d+(?:\.\d+)?)A$/;

/**
 * One ACIS cell. A plain number is a value; "T" is trace (precipitation, snow and snow
 * depth only); "S" is subsequent and "<n>A" accumulated (precipitation and snow only).
 * A suffixed cell on any other element is missing, and a suffixed cell is never
 * `parseFloat`ed. "M", empty and anything unparsable is missing.
 */
function parseCell(value: unknown, elem: ObservedElem): AcisObservedValue {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { kind: 'value', n: value } : MISSING;
  }
  if (typeof value !== 'string') {
    return MISSING;
  }
  const text = value.trim();
  if (NUMBER_PATTERN.test(text)) {
    const n = Number(text);
    return Number.isFinite(n) ? { kind: 'value', n } : MISSING;
  }
  const amountElem = elem === 'pcpn' || elem === 'snow';
  if (text === 'T' && (amountElem || elem === 'snwd')) {
    return { kind: 'trace' };
  }
  if (text === 'S' && amountElem) {
    return { kind: 'subsequent' };
  }
  if (amountElem) {
    const match = ACCUMULATED_PATTERN.exec(text);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n)) {
        return { kind: 'accumulated', n };
      }
    }
  }
  return MISSING;
}

/**
 * A StnData cell and the hour of its reading. With `add: 't'` a cell is `[value, hour]`. ACIS writes 24 for
 * midnight, 0 for midnight or an hour that is not known, and -1 for none. Those three give no hour, and neither
 * does a cell with no reading.
 */
function parseTimedCell(cell: unknown, elem: ObservedElem): { value: AcisObservedValue; hour?: number } {
  if (!Array.isArray(cell)) return { value: parseCell(cell, elem) };
  const value = parseCell(cell[0], elem);
  const hour: unknown = cell[1];
  return value.kind !== 'missing' && typeof hour === 'number' && Number.isInteger(hour) && hour >= 1 && hour <= 23
    ? { value, hour }
    : { value };
}

function parseObservedCandidate(entry: unknown): AcisObservedCandidate | null {
  if (!isRecord(entry) || !isRecord(entry.meta) || !Array.isArray(entry.smry)) {
    return null;
  }
  const meta = entry.meta;
  const sid = pickStationId(meta.sids);
  if (sid === undefined || !Array.isArray(meta.ll)) {
    return null;
  }
  const longitude = finiteNumber(meta.ll[0]);
  const latitude = finiteNumber(meta.ll[1]);
  if (longitude === undefined || latitude === undefined) {
    return null;
  }
  const candidate: AcisObservedCandidate = {
    sid,
    name: typeof meta.name === 'string' ? meta.name : '',
    latitude,
    longitude,
    tempCount: parseCount(entry.smry[0]),
    precipCount: parseCount(entry.smry[1])
  };
  const elevationFt = finiteNumber(meta.elev);
  if (elevationFt !== undefined) {
    candidate.elevationFt = elevationFt;
  }
  return candidate;
}

/**
 * Every station in a MultiStnData `smry_only` answer, with its temperature and
 * precipitation counts. Unfiltered: the caller selects at read time (G6). An
 * `error` key or a non-array `data` throws (G4); over the station cap the whole
 * list is refused because it decides "nearest" (G8, G208); `{"data":[]}` is an
 * honest empty list. A bad entry is skipped (G197), but a non-empty list with no
 * usable entry is not an empty list and throws (G4), so it is never cached.
 */
export function parseObservedStationList(body: unknown): AcisObservedCandidate[] {
  if (!isRecord(body) || Object.prototype.hasOwnProperty.call(body, 'error') || !Array.isArray(body.data)) {
    throw new Error('Malformed ACIS MultiStnData response');
  }
  if (body.data.length > ACIS_NORMALS_MAX_STATIONS) {
    throw new Error('ACIS MultiStnData response exceeds station cap');
  }
  const out: AcisObservedCandidate[] = [];
  for (const entry of body.data) {
    const candidate = parseObservedCandidate(entry);
    if (candidate) {
      out.push(candidate);
    }
  }
  if (body.data.length > 0 && out.length === 0) {
    throw new Error('Malformed ACIS MultiStnData response');
  }
  return out;
}

function nearest(
  candidates: readonly AcisObservedCandidate[],
  latitude: number,
  longitude: number,
  qualifies: (candidate: AcisObservedCandidate) => boolean
): { candidate: AcisObservedCandidate; distanceKm: number } | null {
  let best: { candidate: AcisObservedCandidate; distanceKm: number } | null = null;
  for (const candidate of candidates) {
    if (!qualifies(candidate)) {
      continue;
    }
    const distanceKm = calculateDistance(latitude, longitude, candidate.latitude, candidate.longitude);
    if (!Number.isFinite(distanceKm) || distanceKm > ACIS_NORMALS_RADIUS_KM) {
      continue;
    }
    if (
      best === null ||
      distanceKm < best.distanceKm ||
      (distanceKm === best.distanceKm && candidate.sid < best.candidate.sid)
    ) {
      best = { candidate, distanceKm };
    }
  }
  return best;
}

/**
 * The nearest station within the radius whose temperature count covers at least
 * `ceil(0.8 x usableDays)`; failing that, the nearest whose precipitation count
 * does, flagged `precipOnly`; else `null`. Ties by `sid` string order.
 */
export function selectObservedStation(
  candidates: readonly AcisObservedCandidate[],
  latitude: number,
  longitude: number,
  usableDays: number
): AcisObservedSelection | null {
  if (!Number.isFinite(usableDays) || usableDays < 1) {
    return null;
  }
  const needed = Math.ceil(ACIS_OBSERVED_MIN_COVERAGE * usableDays);
  const withTemp = nearest(candidates, latitude, longitude, c => c.tempCount >= needed);
  if (withTemp) {
    return { ...withTemp, precipOnly: false };
  }
  const withPrecip = nearest(candidates, latitude, longitude, c => c.precipCount >= needed);
  return withPrecip ? { ...withPrecip, precipOnly: true } : null;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isoDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number, w: number): string => String(n).padStart(w, '0');
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;
}

function dateMs(value: string): number {
  const match = DATE_PATTERN.exec(value);
  if (!match) {
    throw new Error('Invalid observed date range');
  }
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (!Number.isFinite(ms) || isoDate(ms) !== value) {
    throw new Error('Invalid observed date range');
  }
  return ms;
}

/**
 * The `YYYY-MM-DD` sequence from `start` to `end` inclusive, by `Date.UTC`
 * arithmetic on the parsed components, never a string read in the process zone
 * (G162). Stops one past `ACIS_OBSERVED_MAX_ROWS` so an absurd range stays bounded.
 */
export function expectedDates(start: string, end: string): string[] {
  const first = dateMs(start);
  const last = dateMs(end);
  const out: string[] = [];
  for (let ms = first; ms <= last && out.length <= ACIS_OBSERVED_MAX_ROWS; ms += 86_400_000) {
    out.push(isoDate(ms));
  }
  return out;
}

/** Days in the range dated before `todayUtc` (`YYYY-MM-DD`); today and later are not yet a record. */
export function usableRangeDays(start: string, end: string, todayUtc: string): number {
  return expectedDates(start, end).filter(date => date < todayUtc).length;
}

/**
 * A StnData answer as one parsed day per expected date. An `error` key, a
 * non-array `data`, more than `ACIS_OBSERVED_MAX_ROWS` rows, a row count other
 * than the range's, or any row whose date is not the expected one at its index
 * throws (G4, G8).
 */
export function parseObservedDays(body: unknown, start: string, end: string): AcisObservedDay[] {
  if (!isRecord(body) || Object.prototype.hasOwnProperty.call(body, 'error') || !Array.isArray(body.data)) {
    throw new Error('Malformed ACIS StnData response');
  }
  if (body.data.length > ACIS_OBSERVED_MAX_ROWS) {
    throw new Error('ACIS StnData response exceeds row cap');
  }
  const dates = expectedDates(start, end);
  if (body.data.length !== dates.length) {
    throw new Error('ACIS StnData dates out of sequence');
  }
  return body.data.map((row: unknown, index): AcisObservedDay => {
    if (!Array.isArray(row) || row[0] !== dates[index]) {
      throw new Error('ACIS StnData dates out of sequence');
    }
    const maxt = parseTimedCell(row[1], 'maxt');
    const mint = parseTimedCell(row[2], 'mint');
    const pcpn = parseTimedCell(row[3], 'pcpn');
    return {
      date: dates[index]!,
      maxt: maxt.value,
      mint: mint.value,
      pcpn: pcpn.value,
      snow: parseTimedCell(row[4], 'snow').value,
      snwd: parseTimedCell(row[5], 'snwd').value,
      ...(maxt.hour === undefined ? {} : { highHour: maxt.hour }),
      ...(mint.hour === undefined ? {} : { lowHour: mint.hour }),
      ...(pcpn.hour === undefined ? {} : { precipHour: pcpn.hour })
    };
  });
}

// ---------------------------------------------------------------------------
// Render: the observed section text (pure)
// ---------------------------------------------------------------------------

const MM_PER_INCH = 25.4;

type AmountElem = 'pcpn' | 'snow';

/**
 * The days an accumulated amount covers. With no "S" in the range, what is known of its start:
 * `'before'` when the range starts on the amount, `'maybe-before'` when the station reported
 * nothing before it in the range (an old record can lack the "S"), `'unstated'` otherwise.
 */
type AccumulatedNote = number | 'before' | 'maybe-before' | 'unstated';

/** How one amount element accumulates across the shown rows. */
interface AccumulationInfo {
  /** Date of an accumulated day -> its note. */
  accumulated: Map<string, AccumulatedNote>;
  /** Length of the run of subsequent days that ends the shown rows (0 when none). */
  trailingSubsequent: number;
}

export interface ObservedAmountTotal {
  /** Inches over value and accumulated days. */
  sum: number;
  traceSeen: boolean;
  /** Days that reported this element: value, trace, accumulated or subsequent. */
  reportedDays: number;
  /** Days whose amount is known in the range: value, trace or accumulated (not subsequent). */
  knownDays: number;
}

export interface ObservedSummary {
  /** Rows to show, trailing unreported days already dropped. */
  shown: AcisObservedDay[];
  /** Last shown date with any reading when a trailing run was dropped, else `undefined`. */
  lastReported: string | undefined;
  totals: {
    precipitation: ObservedAmountTotal;
    snowfall: ObservedAmountTotal;
    /** Raw degrees F. */
    warmestHigh: { f: number; date: string } | undefined;
    coldestLow: { f: number; date: string } | undefined;
    highDays: number;
    lowDays: number;
  };
  accumulation: { pcpn: AccumulationInfo; snow: AccumulationInfo };
}

function isAllMissing(day: AcisObservedDay): boolean {
  return ACIS_OBSERVED_ELEMS.every(elem => day[elem].kind === 'missing');
}

/**
 * ACIS marks only the first day of a run "S"; the days between it and the "<n>A" are "M". Such a
 * day, up to the next reading or the end of the rows, is part of the run and becomes `subsequent`.
 */
function markRunDays(days: readonly AcisObservedDay[]): AcisObservedDay[] {
  const open = { pcpn: false, snow: false };
  return days.map(day => {
    const out = { ...day };
    for (const elem of ['pcpn', 'snow'] as const) {
      const kind = day[elem].kind;
      if (kind === 'missing' && open[elem]) {
        out[elem] = { kind: 'subsequent' };
      } else {
        open[elem] = kind === 'subsequent';
      }
    }
    return out;
  });
}

function accumulationFor(shown: readonly AcisObservedDay[], elem: AmountElem): AccumulationInfo {
  const accumulated = new Map<string, AccumulatedNote>();
  let run = 0;
  let missing = 0;
  shown.forEach((day, index) => {
    const kind = day[elem].kind;
    if (kind === 'subsequent') {
      run += 1;
      missing = 0;
      return;
    }
    if (kind === 'accumulated') {
      const noStart = index === 0 ? 'before' : missing === index ? 'maybe-before' : 'unstated';
      accumulated.set(day.date, run > 0 ? run + 1 : noStart);
    }
    run = 0;
    missing = kind === 'missing' ? missing + 1 : 0;
  });
  return { accumulated, trailingSubsequent: run };
}

function totalFor(shown: readonly AcisObservedDay[], elem: AmountElem): ObservedAmountTotal {
  const total: ObservedAmountTotal = { sum: 0, traceSeen: false, reportedDays: 0, knownDays: 0 };
  for (const day of shown) {
    const cell = day[elem];
    if (cell.kind === 'missing') {
      continue;
    }
    total.reportedDays += 1;
    if (cell.kind === 'value' || cell.kind === 'accumulated') {
      total.knownDays += 1;
      total.sum += cell.n;
    } else if (cell.kind === 'trace') {
      total.knownDays += 1;
      total.traceSeen = true;
    }
  }
  return total;
}

/**
 * Marks the days inside a run first (`markRunDays`; the rows can be cached, so on copies). Then
 * drops the trailing all-`missing` run dated inside the correction window (7 days
 * before `todayUtc`): that is feed lag, not a dead station. An all-`missing` run that
 * ends an older range stays. Last, totals over what is shown, in raw inches and
 * degrees F; nothing is rounded here.
 */
export function summarizeObservedDays(rows: readonly AcisObservedDay[], todayUtc: string): ObservedSummary {
  const days = markRunDays(rows);
  const windowStartMs = dateMs(todayUtc) - CacheConfig.historicalCorrectionWindow;
  let end = days.length;
  while (end > 0 && isAllMissing(days[end - 1]!) && dateMs(days[end - 1]!.date) >= windowStartMs) {
    end -= 1;
  }
  const shown = days.slice(0, end);
  // The last retained row with any reading: a missing run can straddle the window start.
  let lastReported: string | undefined;
  if (end < days.length) {
    for (let i = end - 1; i >= 0; i -= 1) {
      if (!isAllMissing(shown[i]!)) {
        lastReported = shown[i]!.date;
        break;
      }
    }
  }

  let warmestHigh: { f: number; date: string } | undefined;
  let coldestLow: { f: number; date: string } | undefined;
  let highDays = 0;
  let lowDays = 0;
  for (const day of shown) {
    if (day.maxt.kind === 'value') {
      highDays += 1;
      if (warmestHigh === undefined || day.maxt.n > warmestHigh.f) {
        warmestHigh = { f: day.maxt.n, date: day.date };
      }
    }
    if (day.mint.kind === 'value') {
      lowDays += 1;
      if (coldestLow === undefined || day.mint.n < coldestLow.f) {
        coldestLow = { f: day.mint.n, date: day.date };
      }
    }
  }
  return {
    shown,
    lastReported,
    totals: {
      precipitation: totalFor(shown, 'pcpn'),
      snowfall: totalFor(shown, 'snow'),
      warmestHigh,
      coldestLow,
      highDays,
      lowDays
    },
    accumulation: { pcpn: accumulationFor(shown, 'pcpn'), snow: accumulationFor(shown, 'snow') }
  };
}

/** Liquid amounts follow the precipitation unit (in / mm); snowfall and depth read in / cm, as everywhere else. */
type AmountMeasure = 'liquid' | 'snow';

const CM_PER_INCH = 2.54;

function amountText(inches: number, decimals: number, prefs: UnitPreferences, measure: AmountMeasure): string {
  if (measure === 'snow') {
    return prefs.precipitation === 'mm'
      ? `${(inches * CM_PER_INCH).toFixed(decimals)} cm`
      : `${inches.toFixed(decimals)} in`;
  }
  return `${convertPrecipFromMm(inches * MM_PER_INCH, prefs).toFixed(decimals)} ${precipitationLabel(prefs)}`;
}

function tempText(f: number, prefs: UnitPreferences): string {
  return formatTemperatureFromC(((f - 32) * 5) / 9, prefs);
}

function dayWord(k: number): string {
  return k === 1 ? '1 day' : `${k} days`;
}

function amountCell(
  cell: AcisObservedValue,
  decimals: number,
  prefs: UnitPreferences,
  measure: AmountMeasure,
  accumulatedNote: AccumulatedNote | undefined
): string {
  switch (cell.kind) {
    case 'value':
      return amountText(cell.n, decimals, prefs, measure);
    case 'trace':
      return 'trace';
    case 'subsequent':
      return 'in a later total';
    case 'accumulated': {
      const note =
        accumulatedNote === 'before' || accumulatedNote === undefined
          ? 'accumulated, including days before this range'
          : accumulatedNote === 'maybe-before'
            ? 'accumulated, may include days before this range'
            : accumulatedNote === 'unstated'
              ? 'accumulated over more than one day'
              : `accumulated over ${dayWord(accumulatedNote)}`;
      return `${amountText(cell.n, decimals, prefs, measure)} (${note})`;
    }
    default:
      return 'missing';
  }
}

function depthCell(cell: AcisObservedValue, prefs: UnitPreferences): string {
  if (cell.kind === 'value') {
    return amountText(cell.n, 1, prefs, 'snow');
  }
  return cell.kind === 'trace' ? 'trace' : 'missing';
}

function tempCell(cell: AcisObservedValue, prefs: UnitPreferences): string {
  return cell.kind === 'value' ? tempText(cell.n, prefs) : 'missing';
}

function overDays(count: number, shownDays: number): string {
  return count < shownDays ? ` over ${count} of ${shownDays} days` : '';
}

function amountTotalText(
  total: ObservedAmountTotal,
  decimals: number,
  shownDays: number,
  prefs: UnitPreferences,
  measure: AmountMeasure
): string {
  if (total.reportedDays === 0) {
    return 'not reported';
  }
  if (total.knownDays === 0) {
    // Every reported day is "S": the amount is in a later total, so no number is known (never 0).
    return 'pending (reported in a later total)';
  }
  const over = overDays(total.reportedDays, shownDays);
  if (total.sum === 0 && total.traceSeen) {
    return `trace${over}`;
  }
  return `${amountText(total.sum, decimals, prefs, measure)}${total.traceSeen ? ' (plus trace)' : ''}${over}`;
}

function tableCells(day: AcisObservedDay, summary: ObservedSummary, precipOnly: boolean, prefs: UnitPreferences): string[] {
  const cells = precipOnly ? [] : [tempCell(day.maxt, prefs), tempCell(day.mint, prefs)];
  cells.push(
    amountCell(day.pcpn, 2, prefs, 'liquid', summary.accumulation.pcpn.accumulated.get(day.date)),
    amountCell(day.snow, 1, prefs, 'snow', summary.accumulation.snow.accumulated.get(day.date)),
    depthCell(day.snwd, prefs)
  );
  return cells;
}

function totalsLine(summary: ObservedSummary, precipOnly: boolean, prefs: UnitPreferences): string {
  const { totals, shown } = summary;
  const m = shown.length;
  const dates = shown.map(({ date }) => date);
  const parts = [
    `precipitation ${amountTotalText(totals.precipitation, 2, m, prefs, 'liquid')}`,
    `snowfall ${amountTotalText(totals.snowfall, 1, m, prefs, 'snow')}`
  ];
  if (!precipOnly) {
    if (totals.warmestHigh) {
      parts.push(
        `warmest high ${tempText(totals.warmestHigh.f, prefs)} (${monthDayOf(totals.warmestHigh.date, dates)})${overDays(totals.highDays, m)}`
      );
    }
    if (totals.coldestLow) {
      parts.push(
        `coldest low ${tempText(totals.coldestLow.f, prefs)} (${monthDayOf(totals.coldestLow.date, dates)})${overDays(totals.lowDays, m)}`
      );
    }
  }
  let line = `**Totals:** ${parts.join(' · ')}`;
  const { pcpn, snow } = summary.accumulation;
  const notes = [...pcpn.accumulated.values(), ...snow.accumulated.values()];
  if (notes.includes('before')) {
    line += ' — includes an amount accumulated over days before this range';
  } else if (notes.includes('maybe-before')) {
    line += ' — may include an amount accumulated over days before this range';
  }
  const trailing = Math.max(pcpn.trailingSubsequent, snow.trailingSubsequent);
  if (trailing > 0) {
    line +=
      trailing === 1
        ? ' — the last day is reported in a later total'
        : ` — the last ${trailing} days are reported in a later total`;
  }
  return line;
}

/** Below this hour a reading comes before the warm part of the day, so its high is most often of the day before. */
const MORNING_READING_BEFORE = 12;
/** From this hour on a reading is as good as midnight, as at stations that send 23 for the end of the day. */
const LATE_READING_FROM = 22;

/** `7 AM`, `07:00`, or `between 7 AM and 8 AM`; an hour moves by one when the clocks change. */
function readingHoursText(hours: readonly number[], prefs: UnitPreferences): string {
  const text = (hour: number): string =>
    prefs.timeFormat === '24h' ? `${String(hour).padStart(2, '0')}:00` : `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? 'AM' : 'PM'}`;
  const low = Math.min(...hours);
  const high = Math.max(...hours);
  return low === high ? `at about ${text(low)}` : `between about ${text(low)} and ${text(high)}`;
}

/**
 * What a date means at a station that is read during the day, or `undefined` at one that is read at midnight.
 *
 * Many volunteer stations are read at 7 or 8 AM, and the high of that reading stands at the date of the reading.
 * Checked 2026-12-30 on 67 days around Minneapolis: the highs of four stations read between 5 and 8 AM agree with those of
 * the airport on the day before (correlation 0.99, against 0.80 to 0.84 on the same date).
 */
function readingTimeNote({ shown, accumulation }: ObservedSummary, precipOnly: boolean, prefs: UnitPreferences): string | undefined {
  /** One element: for each shown day `undefined` with no value, else its hour, or `null` when it was not read during the day. */
  const hoursOf = (value: 'maxt' | 'mint' | 'pcpn', hour: 'highHour' | 'lowHour' | 'precipHour'): Array<number | null | undefined> =>
    shown.map(day => {
      // A day whose amount stands in a later total has no reading of its own.
      if (day[value].kind === 'missing' || day[value].kind === 'subsequent') return undefined;
      const at = day[hour];
      return at !== undefined && at < LATE_READING_FROM ? at : null;
    });
  const isHour = (hour: number | null | undefined): hour is number => typeof hour === 'number';
  const highs = precipOnly ? [] : hoursOf('maxt', 'highHour');
  const lows = precipOnly ? [] : hoursOf('mint', 'lowHour');
  const amounts = hoursOf('pcpn', 'precipHour');
  const all = [...highs, ...lows, ...amounts].filter(isHour);
  if (all.length === 0) return undefined;

  const high = highs.some(hour => isHour(hour) && hour < MORNING_READING_BEFORE)
    ? ' A high from a morning reading is most often that of the day before the date.'
    : '';
  if (highs.some((hour, index) => hour !== undefined && lows[index] !== undefined && hour !== lows[index])) {
    return `*Some of these values were read during the day (${readingHoursText(all, prefs)} local time). Such a value is for the time before its reading, not for a calendar day.${high}*`;
  }

  const temps = highs.map((hour, index) => hour ?? (hour === undefined ? lows[index] : null));
  /** When a group was read, or `''` when none of its values was read during the day. */
  const readingText = (hours: ReadonlyArray<number | null | undefined>): string => {
    const known = hours.filter(isHour);
    if (known.length === 0) return '';
    return `read ${readingHoursText(known, prefs)} local time${hours.includes(null) ? ' on some of these days' : ''}`;
  };
  const tempsText = readingText(temps);
  const amountsText = readingText(amounts);
  // One sentence for the station needs the same days too, where only some of them have such an hour.
  const isSame = tempsText === amountsText
    && temps.every((hour, index) => hour === undefined || amounts[index] === undefined || (hour === null) === (amounts[index] === null));
  const hasHigh = highs.some(hour => hour !== undefined);
  const hasLow = lows.some(hour => hour !== undefined);
  const tempName = hasHigh && hasLow ? 'high and low are' : hasHigh ? 'high is' : 'low is';
  const reads = isSame
    ? `This station is ${tempsText}`
    : `The ${[
        tempsText === '' ? '' : `${tempName} ${tempsText}`,
        amountsText === '' ? '' : `precipitation is ${amountsText}`
      ].filter(text => text !== '').join(' and the ')}`;
  // An amount for several days covers more than the last of them.
  const hasRun = [accumulation.pcpn, accumulation.snow].some(run => run.accumulated.size > 0 || run.trailingSubsequent > 0);
  return `*${reads}, for the ${hasRun ? 'time' : '24 hours'} before the reading, not for a calendar day.${high}*`;
}

/**
 * The `## Observed at <station>` section, imperial or metric per `prefs`. Leading
 * newline, heading, source line, the table (when the requested range, `requestedDays`,
 * is up to 31 days; never the shown row count) or one sentence above it,
 * the totals line, and the record-end sentence when a trailing run was dropped.
 * `missing` and `trace` are words in a cell and never a number. The station name is
 * upstream text and goes through `singleLineText` after the server-owned heading prefix
 * (G203). Returns `''` when no shown day holds any reading.
 */
export function formatObservedSection(
  station: Pick<AcisObservedCandidate, 'name' | 'elevationFt'>,
  distanceKm: number,
  precipOnly: boolean,
  summary: ObservedSummary,
  requestedDays: number,
  prefs: UnitPreferences
): string {
  if (summary.shown.length === 0 || summary.shown.every(isAllMissing)) {
    return '';
  }
  const name = singleLineText(station.name);
  const heading = name
    ? `## Observed at ${name} (official daily record)`
    : '## Observed station record (official daily record)';
  const elevation =
    station.elevationFt !== undefined && Number.isFinite(station.elevationFt)
      ? `, elevation ${formatHeightFromFt(station.elevationFt, prefs)}`
      : '';
  const lines = [
    '',
    heading,
    `*${formatDistanceFromKm(distanceKm, prefs)} from the point${elevation}; official daily climate record via RCC ACIS.*`
  ];
  if (precipOnly) {
    lines.push('*This station reports precipitation only.*');
  }
  const readingTime = readingTimeNote(summary, precipOnly, prefs);
  if (readingTime !== undefined) lines.push(readingTime);
  lines.push('');
  if (requestedDays <= ACIS_OBSERVED_MAX_ROWS_SHOWN) {
    const header = precipOnly
      ? ['Date', 'Precip', 'Snow', 'Depth']
      : ['Date', 'High', 'Low', 'Precip', 'Snow', 'Depth'];
    lines.push(`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`);
    for (const day of summary.shown) {
      lines.push(`| ${[day.date, ...tableCells(day, summary, precipOnly, prefs)].join(' | ')} |`);
    }
  } else {
    lines.push(`Daily rows are shown for ranges up to ${ACIS_OBSERVED_MAX_ROWS_SHOWN} days.`);
  }
  lines.push('', totalsLine(summary, precipOnly, prefs));
  if (summary.lastReported !== undefined) {
    lines.push(`The station's record runs to ${summary.lastReported}.`);
  }
  return lines.join('\n');
}
