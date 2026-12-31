/**
 * Reading the values of a US river gauge (NOAA NWPS). Pure: no I/O and no clock.
 *
 * NWPS sends two numbers, `primary` and `secondary`, and names the unit of each beside them. At about 1 % of the
 * gauges the first number is the flow, and one gauge can send its observation in one order and its forecast in the
 * other. So the unit decides what a number is, never its position, and a number with no readable unit has no name.
 */

import type { FloodCategories, HistoricCrest, NWPSGauge, StageFlowDataPoint, StageFlowSeries } from '../types/noaa.js';
import { capInstantMs } from './capTime.js';
import { displayValue } from './displayBanding.js';

/**
 * NWPS emits large negative sentinels (e.g. -999, -999999) for missing stage/flow
 * values. Any real river stage or flow is well above this threshold, so treat values
 * at or below it as "no data".
 */
const NWPS_SENTINEL_THRESHOLD = -900;

/**
 * True only for a real, present numeric reading (not null, not a missing-data sentinel).
 */
export function isRealValue(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > NWPS_SENTINEL_THRESHOLD;
}

/**
 * What NWPS writes in the crest list for a height or a flow that was not recorded, besides -9999 and a flow of 0.
 * In 10,299 rows of 165 gauges (2026-12-27) the only stages of 0 or below were -0.999 (152) and -1 (16), each with a
 * real flow beside it, and -1 (108) was the only negative flow above the sentinel. For crests only, never for a
 * reading: a tide gauge can stand at exactly -1 ft.
 */
const CREST_NOT_RECORDED: ReadonlySet<number> = new Set([-1, -0.999]);

/**
 * One crest as text: "28.55 ft (9100 cfs)", "28.55 ft" with no flow on record, or "9100 cfs" with no height on record.
 * `null` when there is nothing to print.
 *
 * NWPS writes "no flow" as -9999, 0 and -1 (G56): 20 of PRTO3's 26 recent crests have `flow: 0`, the 1996 flood at
 * 28.55 ft among them. A crest is a peak, so a flow of 0 is never a measurement. A height of -1 with no flow beside
 * it is printed as sent, because nothing shows that it is not a height.
 */
export function crestText(crest: HistoricCrest, stageUnits: string, flowUnits: string): string | null {
  const { stage, flow } = crest;
  if (!isRealValue(stage)) return null;
  const flowText = isRealValue(flow) && flow !== 0 && !CREST_NOT_RECORDED.has(flow)
    ? smallFlowText(flow, flowUnits) ?? `${flow.toFixed(0)} ${flowUnits}`
    : null;
  if (flowText !== null && CREST_NOT_RECORDED.has(stage)) return flowText;
  const stageText = `${stage.toFixed(2)} ${stageUnits}`;
  return flowText === null ? stageText : `${stageText} (${flowText})`;
}

/** The recent crests that can be read. An entry that is no object is left out: a crest is history and has no flood level. */
export function recentCrests(flood: NWPSGauge['flood']): HistoricCrest[] {
  const recent: unknown = flood?.crests?.recent;
  return Array.isArray(recent) ? (recent as unknown[]).filter(isRecord) as unknown as HistoricCrest[] : [];
}

/** A flood stage as NOAA publishes it: one decimal, or two where one is not NOAA's number (7.45, never 7.5). */
export function thresholdStageText(stage: number): string {
  const short = stage.toFixed(1);
  return Number(short) === stage ? short : stage.toFixed(2);
}

/**
 * True when a gauge's validTime names one moment, and a plausible one. NWPS uses a year-0001 placeholder (renders as
 * "Dec 31, 1") for stale/absent forecasts, so reject anything that predates 2000. A date that is not in the calendar
 * or a time with no zone names no moment either: `Date.parse` alone reads 30 February as 2 March (G355).
 */
export function hasPlausibleValidTime(validTime: string | undefined): boolean {
  const parsed = capInstantMs(validTime);
  return parsed !== undefined && new Date(parsed).getUTCFullYear() >= 2000;
}

/**
 * True when a time was sent and names no moment: a date that is not in the calendar, no zone, or other text. What
 * carries it cannot be placed in time, but its flood level may not be dropped without a word. An absent time and a
 * year before 2000 (the year-0001 placeholder) are NOAA's "nothing here" and give `false`.
 */
export function isUnreadableValidTime(validTime: unknown): boolean {
  if (typeof validTime !== 'string') return validTime !== undefined && validTime !== null;
  if (validTime.trim() === '' || capInstantMs(validTime) !== undefined) return false;
  const year = /^\s*(\d{4})-/.exec(validTime);
  return year === null || Number(year[1]) >= 2000;
}

/**
 * True for the time of a series point that is NOAA's "nothing here": absent, empty, or the first moment of the year
 * 0001 in any spelling (no seconds, a fraction of zeros, an offset of zero). A point with a value and any other time before 2000 is a finding: it cannot be placed in time, so it is
 * counted and never dropped without a word.
 */
export function isPlaceholderTime(validTime: unknown): boolean {
  if (typeof validTime !== 'string') return validTime === undefined || validTime === null;
  return /^(?:0001-01-01T00:00(?::00(?:[.,]0+)?)?(?:Z|[+-]00(?::?00)?)?)?$/i.test(validTime.trim());
}

/** Over this age a reading is old: the limit of the English gauges too, and this server's own number. */
const OLD_READING_MS = 6 * 3600_000;

/**
 * The age of an old reading as text ("44 hours", "22 days"), in whole hours under 48 and then in whole days, both
 * rounded down. `null` when the reading is not old: 6 hours or less, a time ahead of the clock, or no readable time.
 */
export function readingAge(validTime: string | undefined, now: number): string | null {
  const time = capInstantMs(validTime);
  if (time === undefined || now - time <= OLD_READING_MS) return null;
  const hours = Math.floor((now - time) / 3600_000);
  return hours < 48 ? `${hours} hours` : `${Math.floor(hours / 24)} days`;
}

/** What a number of a gauge measures. */
export type NwpsQuantity = 'stage' | 'flow';

/** The two numbers of one status or one series point, under the names that their units give. */
export interface NwpsReading {
  stageFt?: number;
  flowKcfs?: number;
  /** What NOAA sends first; `null` when the first unit cannot be read. */
  first: NwpsQuantity | null;
  /** Real values that are neither: no readable unit, or a second value of the same kind. */
  unnamed: number[];
}

type NwpsUnit = 'ft' | 'kcfs' | 'cfs';

function readUnit(unit: unknown): NwpsUnit | null {
  const text = typeof unit === 'string' ? unit.trim().toLowerCase() : '';
  return text === 'ft' || text === 'kcfs' || text === 'cfs' ? text : null;
}

function quantityOf(unit: NwpsUnit | null): NwpsQuantity | null {
  if (unit === null) return null;
  return unit === 'ft' ? 'stage' : 'flow';
}

/** What a status or a series sends first, from its first unit alone. */
export function firstQuantity(primaryUnit: unknown): NwpsQuantity | null {
  return quantityOf(readUnit(primaryUnit));
}

/** Name the two numbers by their units. A sentinel is no value, whatever its unit. */
export function readNwps(
  primary: number | null | undefined,
  primaryUnit: unknown,
  secondary: number | null | undefined,
  secondaryUnit: unknown
): NwpsReading {
  const reading: NwpsReading = { first: firstQuantity(primaryUnit), unnamed: [] };
  for (const [value, unit] of [[primary, readUnit(primaryUnit)], [secondary, readUnit(secondaryUnit)]] as const) {
    if (!isRealValue(value)) continue;
    const quantity = quantityOf(unit);
    if (quantity === 'stage' && reading.stageFt === undefined) {
      reading.stageFt = value;
    } else if (quantity === 'flow' && reading.flowKcfs === undefined) {
      reading.flowKcfs = unit === 'cfs' ? value / 1000 : value;
    } else {
      reading.unnamed.push(value);
    }
  }
  return reading;
}

/** One point of a series, read with the units of its own series. */
export function readSeriesPoint(point: StageFlowDataPoint, series: StageFlowSeries): NwpsReading {
  return readNwps(point.primary, series.primaryUnits, point.secondary, series.secondaryUnits);
}

/** The points of a series that can be read, and what of it cannot. */
export interface NwpsSeriesPoints {
  points: StageFlowDataPoint[];
  /** True when a series was sent and has no list of points: nothing of it can be read. */
  unreadable: boolean;
  /** How many entries of the list are no point, or have text or an object where the number belongs. */
  damagedPoints: number;
}

/**
 * The points of a series: the one place that looks at its shape. A damaged series may not cost the gauge its report,
 * and may not go without a word either, so the caller gets what is damaged beside the points. A series or a list that
 * is absent, `null` or empty is NOAA's "nothing here" and is not damaged.
 */
export function seriesPoints(series: StageFlowSeries | null | undefined): NwpsSeriesPoints {
  if (series === undefined || series === null) return { points: [], unreadable: false, damagedPoints: 0 };
  if (!isRecord(series)) return { points: [], unreadable: true, damagedPoints: 0 };
  const data: unknown = series.data;
  if (data === undefined || data === null) return { points: [], unreadable: false, damagedPoints: 0 };
  if (!Array.isArray(data)) return { points: [], unreadable: true, damagedPoints: 0 };

  const points = (data as unknown[]).filter(isRecord) as unknown as StageFlowDataPoint[];
  const badNumbers = points.filter(point => hasLostNumber(point, series)).length;
  return { points, unreadable: false, damagedPoints: data.length - points.length + badNumbers };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True for a point, not NOAA's row for "nothing here", that has nothing to show, because a value of it was sent and is no number. */
function hasLostNumber(point: StageFlowDataPoint, series: StageFlowSeries): boolean {
  const values: unknown[] = [point.primary, point.secondary];
  if (values.every(value => value === undefined || value === null || typeof value === 'number')) return false;
  if (isPlaceholderTime(point.validTime)) return false;
  const { first, stageFt, flowKcfs } = readSeriesPoint(point, series);
  return (first === 'flow' ? flowKcfs ?? stageFt : stageFt) === undefined;
}

/** A flow in whole cfs, as every line prints it but one under half a cfs (`flowCfsText`). */
export function flowCfs(kcfs: number): number {
  return displayValue(kcfs * 1000, 0);
}

/** A flow above 0 that rounds to 0, with one decimal or as a bound, so that it never reads as none. Else `undefined`. */
function smallFlowText(flow: number, units: string): string | undefined {
  if (flow <= 0 || displayValue(flow, 0) !== 0) return undefined;
  const shown = printedFlow(flow);
  return shown === undefined ? `under 0.1 ${units}` : `${shown.toFixed(1)} ${units}`;
}

/** The number that is printed for a flow: whole, or in tenths where that would be 0. `undefined` for "under 0.1". */
function printedFlow(flow: number): number | undefined {
  const whole = displayValue(flow, 0);
  if (flow <= 0 || whole !== 0) return whole;
  const tenths = displayValue(flow, 1);
  return tenths > 0 ? tenths : undefined;
}

/** The number that a flood mark compares: the printed one, or the flow as sent where only "under 0.1" is printed. */
function comparedFlow(kcfs: number): number {
  return printedFlow(kcfs * 1000) ?? onLevelScale(kcfs * 1000);
}

/**
 * The one scale on which a flow and its flood level are compared: cfs with three decimals, so that a tie is a tie in
 * either unit. A level up to 0.001 cfs above the flow can so count as met (1 cfs at 1.0004): the cautious side, and
 * no mark is lost. What would round to 0 stays as sent, or a dry river would be at a level of 0.0004 cfs.
 */
function onLevelScale(cfs: number): number {
  return Number(cfs.toFixed(3)) || Number(cfs.toPrecision(12));
}

/** The same flow as text. */
export function flowCfsText(kcfs: number): string {
  return smallFlowText(kcfs * 1000, 'cfs') ?? `${flowCfs(kcfs)} cfs`;
}

/** kcfs as cfs with no rounding but that of float noise (1.1 * 1000 is 1100.0000000000002). */
function unroundedCfs(kcfs: number): number {
  return Number((kcfs * 1000).toFixed(3));
}

type Flood = NonNullable<NWPSGauge['flood']>;
export type FloodLevel = 'major' | 'moderate' | 'minor' | 'action';

/** From the worst down: the first level that is met is the level of a reading. */
const LEVELS_WORST_FIRST: readonly FloodLevel[] = ['major', 'moderate', 'minor', 'action'];

/**
 * A published threshold, or `undefined` where NOAA publishes none. NWPS writes "not recorded" for a flow as -9999
 * and also as 0 (G56), and a flood level at 0 cfs would mark every reading, so a flow counts only above 0. A stage
 * of 0 or below is a real height.
 */
export function publishedThreshold(
  categories: FloodCategories | undefined,
  level: keyof FloodCategories,
  quantity: NwpsQuantity
): number | undefined {
  const value = categories?.[level]?.[quantity];
  if (!isRealValue(value)) return undefined;
  return quantity === 'flow' && value <= 0 ? undefined : value;
}

/** Whether NOAA publishes at least one flood level of this kind for the gauge. */
export function hasRealThreshold(categories: FloodCategories | undefined, quantity: NwpsQuantity): boolean {
  return LEVELS_WORST_FIRST.some(level => publishedThreshold(categories, level, quantity) !== undefined);
}

/** True when the gauge's stage thresholds name feet as their unit. */
export function stageThresholdsInFeet(flood: Flood): boolean {
  return readUnit(flood.stageUnits) === 'ft';
}

/** A published flow threshold in cfs, or `undefined` when there is none or its unit cannot be read. */
export function flowThresholdCfs(flood: Flood, level: keyof FloodCategories): number | undefined {
  const value = publishedThreshold(flood.categories, level, 'flow');
  const unit = readUnit(flood.flowUnits);
  if (value === undefined || quantityOf(unit) !== 'flow') return undefined;
  return unit === 'kcfs' ? unroundedCfs(value) : value;
}

/** The flood level of a reading, and which of its two numbers was compared. */
export interface FloodLevelResult {
  /** `null` when nothing could be compared. That is not "below action". */
  comparedAs: NwpsQuantity | null;
  level: FloodLevel | null;
}

/**
 * The flood level of a reading: a stage against stages, a flow against flows, never one against the other.
 *
 * What NOAA sends first is compared. A flow-first reading falls back to its stage when it has no flow or the gauge has
 * no usable flow threshold; a stage-first one never uses its flow. The reading is rounded as it is printed, and the
 * thresholds stay as published (a flow to 0.001 cfs, `onLevelScale`), because rounding them would move the official level. A level that NOAA leaves out is
 * skipped: on a gauge with action and minor only, a reading above minor is MINOR.
 */
export function deriveFloodLevel(reading: NwpsReading, flood: Flood | undefined): FloodLevelResult {
  const { first, stageFt, flowKcfs } = reading;
  if (!flood || first === null) return { comparedAs: null, level: null };

  if (first === 'flow' && flowKcfs !== undefined) {
    const thresholds = LEVELS_WORST_FIRST.map(level => [level, flowThresholdCfs(flood, level)] as const);
    if (thresholds.some(([, threshold]) => threshold !== undefined)) {
      const scaled = thresholds.map(([level, cfs]) => [level, cfs === undefined ? undefined : onLevelScale(cfs)] as const);
      return { comparedAs: 'flow', level: highestMet(comparedFlow(flowKcfs), scaled) };
    }
  }

  const stageUsable = first === 'stage' || stageThresholdsInFeet(flood);
  if (stageFt !== undefined && stageUsable && hasRealThreshold(flood.categories, 'stage')) {
    const thresholds = LEVELS_WORST_FIRST.map(level => [level, publishedThreshold(flood.categories, level, 'stage')] as const);
    return { comparedAs: 'stage', level: highestMet(displayValue(stageFt, 2), thresholds) };
  }
  return { comparedAs: null, level: null };
}

function highestMet(shown: number, thresholds: ReadonlyArray<readonly [FloodLevel, number | undefined]>): FloodLevel | null {
  return thresholds.find(([, threshold]) => threshold !== undefined && shown >= threshold)?.[0] ?? null;
}

/**
 * Tenths of a percent of the level, cut. Both numbers become whole millionths first: 32.37 / 32.5 * 1000 is
 * 995.9999999999999 in floating point, and the cut would lose a tenth. A number too large or a level too small for
 * that is divided as it is.
 */
function tenthsOfPercent(value: number, level: number): number {
  const [part, whole] = [Math.round(value * 1e6), Math.round(level * 1e6)];
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return Math.floor((value / level) * 1000);
  return Number((BigInt(part) * 1000n) / BigInt(whole));
}

/**
 * A reading as a percentage of a flood level above 0. `shown` is the reading as it is printed. One that is under the
 * level, as sent and as printed, never reads 100%: from 99.5% on it has one decimal, cut and not rounded. One that is
 * at the level or over it, as sent or as printed, never reads less than 100%.
 */
function percentOfLevelText(reading: number, shown: number, level: number): string {
  const percent = (reading / level) * 100;
  if (reading < level) {
    if (shown >= level) return '100%';
    if (tenthsOfPercent(reading, level) >= 995) return `${(Math.min(999, tenthsOfPercent(shown, level)) / 10).toFixed(1)}%`;
  }
  const whole = percent.toFixed(0);
  return `${whole === '-0' ? '0' : whole}%`;
}

/** A stage as a percentage of a stage level above 0, both in feet. */
export function stagePercentText(stageFt: number, level: number): string {
  return percentOfLevelText(stageFt, displayValue(stageFt, 2), level);
}

/** A flow as a percentage of a flow level in cfs. A flow that prints as "under 0.1 cfs" is above 0, so it is never 0%. */
export function flowPercentText(kcfs: number, level: number): string {
  const flow = kcfs * 1000;
  const shown = printedFlow(flow);
  const text = percentOfLevelText(flow, shown ?? flow, level);
  return shown === undefined && text === '0%' ? 'under 1%' : text;
}

/** One dated number of a series. */
export interface TimedValue {
  time: number;
  value: number;
}

/**
 * The two readings that a trend compares: the latest, and the earliest inside the lookback window (or the nearest
 * one before it when the series is sparse), with the hours between them, rounded for the text. `farApartMs` is the
 * exact time between them when that is more than a day. `undefined` with fewer than two readings.
 */
export function pickTrendWindow(
  points: readonly TimedValue[],
  windowHours: number
): { latest: TimedValue; baseline: TimedValue; hours: number; farApartMs?: number } | undefined {
  const sorted = [...points].sort((a, b) => a.time - b.time);
  if (sorted.length < 2) {
    return undefined;
  }

  const latest = sorted[sorted.length - 1];
  const cutoff = latest.time - windowHours * 3600_000;
  const inWindow = sorted.filter(p => p.time >= cutoff && p.time < latest.time);
  const baseline = inWindow.length > 0 ? inWindow[0] : sorted[sorted.length - 2];

  if (baseline.time >= latest.time) {
    return undefined;
  }
  const elapsedMs = latest.time - baseline.time;
  return {
    latest,
    baseline,
    hours: Math.max(1, Math.round(elapsedMs / 3600_000)),
    ...(elapsedMs > TREND_MAX_MS ? { farApartMs: elapsedMs } : {})
  };
}

/** Up to this long between its two readings, a trend says what the river does now (project limit: a day). */
const TREND_MAX_MS = 24 * 3600_000;

/**
 * The clause for two readings that are too far apart for "rising", "falling" or "steady": the river can have gone up
 * and down between them. `undefined` when they are close enough (no `farApartMs`). `change` is the signed amount with
 * its unit.
 */
export function farApartChange(change: string, farApartMs: number | undefined): string | undefined {
  if (farApartMs === undefined) return undefined;
  const hours = farApartMs / 3600_000;
  const span = hours < 48 ? `${Math.round(hours)} hours` : `${Math.floor(hours / 24)} days`;
  return `(${change} since the reading before it, ${span} earlier)`;
}

/**
 * The trend of a flow (values in kcfs) as an inline clause, e.g. "↘ falling (-3344 cfs / 6h)". The word is "steady"
 * when the change is under 5 % of the earlier value or under 1 cfs. The 5 % is this server's own number, so the
 * signed amount is always there for the reader to judge.
 */
export function flowTrend(points: readonly TimedValue[], windowHours: number): string | undefined {
  const window = pickTrendWindow(points, windowHours);
  if (!window) return undefined;

  const from = unroundedCfs(window.baseline.value);
  const delta = unroundedCfs(window.latest.value) - from;
  // Times 20 in place of 5 %: 0.05 * 1100 is 55.00000000000001, which would make an exact 5 % "steady".
  const steady = Math.abs(delta) * 20 < Math.abs(from) || Math.abs(delta) < 1;
  const word = steady ? '→ steady' : delta > 0 ? '↗ rising' : '↘ falling';
  const amount = Number(delta.toFixed(0));
  const change = `${amount < 0 ? '-' : '+'}${Math.abs(amount)} cfs`;
  return farApartChange(change, window.farApartMs) ?? `${word} (${change} / ${window.hours}h)`;
}
