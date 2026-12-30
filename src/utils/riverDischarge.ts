/**
 * Pure logic for the global (Open-Meteo Flood / GloFAS v4) river path.
 *
 * GloFAS discharge is modeled per ~0.05-degree grid cell, and a cell that
 * misses the river channel reports local runoff rather than the river — the
 * live probe behind this module found 0.63 m³/s at 35.125,-90.075 and
 * 11,640 m³/s one cell west at 35.125,-90.125, both nominally "Memphis".
 * Everything here exists to pick the right cell and then describe it
 * honestly. No I/O, no service calls — only the response type is imported.
 *
 * See docs/plans/global-rivers-plan.md D3 (channel snapping) and D4 (presentation).
 */

import { IANAZone } from 'luxon';
import { calculateDistance, bearingDegrees, compassPoint } from './distance.js';
import { cubicMetersPerSecondToCubicFeetPerSecond } from './units.js';
import { addCalendarDays, localDateOf } from './pastDays.js';
import type { UnitPreferences } from '../config/units.js';
import type { OpenMeteoFloodResponse } from '../types/openmeteo.js';

/** Probe offsets in degrees — one GloFAS cell pitch either side of center. */
export const PROBE_OFFSETS_DEG = [-0.05, 0, 0.05] as const;

/**
 * Index of the requested (center) point in the array returned by
 * `buildProbeGrid`. The grid is emitted in a stable latitude-major order, so
 * the middle offset in both axes always lands at index 4.
 */
export const PROBE_GRID_CENTER_INDEX = 4;

/** Below this mean discharge the winning cell is not a real river. */
export const MINOR_DRAINAGE_THRESHOLD_CMS = 0.1;

/**
 * A neighbouring cell is named beside the chosen one only when its values from today on reach this discharge
 * (m³/s) and this multiple of its own past mean. Project limits, not flood levels.
 */
const SURGE_MIN_CMS = 1;
const SURGE_RATIO = 10;

/**
 * What a mean of up to 31 values can lose to binary arithmetic, with much room. The step of the data is 0.01 m³/s,
 * and that of a mean of 31 values 0.0003, so no real difference is this small.
 */
const LIMIT_TOLERANCE_CMS = 1e-6;

/** Forecast rows printed below detail "full". */
const SUMMARY_ROWS = 7;

/** Label for a winner below the minor-drainage threshold. */
export const MINOR_DRAINAGE_LABEL =
  'minor local drainage — no significant river within ~8 km';

/**
 * Relative change (percent) below which discharge reads "steady". Deliberately
 * not `computeStageTrend`'s ±0.05 ft rule — that threshold is a stage height in
 * feet and means nothing applied to a volumetric flow in m³/s.
 */
export const TREND_STEADY_THRESHOLD_PCT = 10;

/** Ratio at or above which today's discharge is called out as elevated. */
export const CONTEXT_ELEVATED_RATIO = 1.25;

/** Ratio below which today's discharge is called out as well below average. */
export const CONTEXT_LOW_RATIO = 0.75;

/** Days of history requested from the Flood API (`past_days`). */
export const PAST_DAYS = 31;

/** A single coordinate in the probe grid. */
export interface ProbePoint {
  latitude: number;
  longitude: number;
}

/** The highest value of a cell from today on. */
export interface PeakAhead {
  /** Discharge in m³/s. */
  value: number;
  /** Its day, always a real calendar date (`YYYY-MM-DD`); absent when the day's own label is none. */
  date?: string;
}

/** Another cell whose values from today on rise far above its own past. */
export interface SurgingNeighbor {
  /** True for the requested point's own cell. */
  isCenter: boolean;
  distanceKm: number;
  bearing: string;
  peak: PeakAhead;
}

/** One printed forecast day; a value that the model did not give is undefined. */
export interface ForecastRow {
  date: string;
  median: number;
  p25?: number;
  p75?: number;
  min?: number;
  max?: number;
}

/**
 * One cell's series, split by the local date of the place. The choice of the cell and every river number of the
 * answer read this and never the series again, so they cannot differ about which day is today.
 */
export interface CellDays {
  /** The local date that split the series. */
  today: string;
  /** The daily run on the 31 days before today: its mean, and how many of those days have a value. */
  history: { mean: number | undefined; days: number };
  /** The newest daily run of today or before. */
  current?: { value: number; date: string };
  /** The daily run of the last seven days up to today, nulls included. */
  recent: Array<number | null>;
  /** The highest value from today on among the daily run, the ensemble median and the p75. */
  peak?: PeakAhead;
  /** The forecast days from today on; undefined when the answer has no series for them. */
  forecast?: { rows: ForecastRow[]; trimmedDays: number };
}

/** The cell selected as the river channel, plus how far we had to move. */
export interface ChannelCellPick {
  /** Index into the cells array (and into the probe grid that produced it). */
  index: number;
  /** Everything that the answer says about this cell. */
  days: CellDays;
  /** Mean discharge (m³/s) over the past-31-day window, nulls ignored. Undefined when no past day has a value. */
  meanDischarge?: number;
  /** True when the requested point's own cell won. */
  isCenter: boolean;
  /** Distance from the requested point to the winning cell, in km (0 if center). */
  snapDistanceKm: number;
  /** 8-point compass direction from the requested point to the winner (undefined if center). */
  snapBearing?: string;
  /** Set only when the values from today on chose this cell, because no cell had a river over the past window. */
  peakAhead?: PeakAhead;
  /** A cell beside this one with a rise that the answer does not show. */
  surgingNeighbor?: SurgingNeighbor;
}

/** Direction of travel in the recent discharge series. */
export interface DischargeTrend {
  direction: 'rising' | 'falling' | 'steady';
  /**
   * Signed percent change from the window's first real value to its last.
   * Undefined when the baseline is zero, where a ratio is meaningless.
   */
  percentChange?: number;
  /** Days actually spanned between the first and last real values. */
  windowDays: number;
}

/** Today's discharge expressed against its own recent history. */
export interface DischargeContext {
  ratio: number;
  label: string;
}

/** Clamp a latitude into the valid range (poles do not wrap). */
function clampLatitude(latitude: number): number {
  return Math.max(-90, Math.min(90, latitude));
}

/**
 * Wrap a longitude into [-180, 180). Longitude is cyclic, so a probe that runs
 * off the antimeridian continues on the far side rather than being clipped.
 */
function wrapLongitude(longitude: number): number {
  return (((longitude + 180) % 360) + 360) % 360 - 180;
}

/**
 * Round to 4 decimal places (~11 m) to keep float noise like 35.074999999999996
 * out of request URLs and cache keys. Far finer than the ~5 km model grid.
 */
function roundCoord(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Build the 3x3 probe grid centered on a point — the neighborhood fetched in a
 * single multi-coordinate Flood API request so channel snapping costs one HTTP
 * call rather than nine.
 *
 * Emitted in latitude-major order (south row first, west to east within each
 * row), which puts the requested point at `PROBE_GRID_CENTER_INDEX`.
 *
 * @param latitude - Requested latitude
 * @param longitude - Requested longitude
 * @returns Nine probe points; near a pole, latitude clamping may make some of
 *   them coincide, which is harmless (duplicate cells simply tie).
 */
export function buildProbeGrid(latitude: number, longitude: number): ProbePoint[] {
  const points: ProbePoint[] = [];
  for (const dLat of PROBE_OFFSETS_DEG) {
    for (const dLon of PROBE_OFFSETS_DEG) {
      points.push({
        latitude: roundCoord(clampLatitude(latitude + dLat)),
        longitude: roundCoord(wrapLongitude(longitude + dLon))
      });
    }
  }
  return points;
}

function realNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** True for `YYYY-MM-DD` of a day that exists. */
function isCalendarDate(value: unknown): value is string {
  return typeof value === 'string' && value.length === 10 && addCalendarDays(value, 0) === value;
}

/** The local date at a cell: by its zone, or by the offset of the answer where Node cannot read the zone. */
export function localDateAtCell(cell: OpenMeteoFloodResponse, now: Date): string {
  const byZone = typeof cell.timezone === 'string' && IANAZone.isValidZone(cell.timezone)
    ? localDateOf(now.getTime(), cell.timezone)
    : undefined;
  return byZone ?? new Date(now.getTime() + (realNumber(cell.utc_offset_seconds) ?? 0) * 1000).toISOString().slice(0, 10);
}

/** True when every cell that has dates still has today or a later day, and one cell has. */
export function hasDaysAhead(cells: OpenMeteoFloodResponse[], now: Date): boolean {
  const dated = cells.filter(cell => Array.isArray(cell?.daily?.time) && cell.daily.time.length > 0);
  return dated.length > 0 && dated.every(cell => {
    const today = localDateAtCell(cell, now);
    return cell.daily?.time.some(date => isCalendarDate(date) && date >= today);
  });
}

/**
 * Split one cell's series by the local date of the place. A day whose label is no calendar date is never history and
 * never printed as a day. After a day from today on it is ahead too, so its value can still be the peak, without a date.
 */
export function splitCellDays(cell: OpenMeteoFloodResponse | undefined, now: Date): CellDays | undefined {
  const daily = cell?.daily;
  if (!cell || !daily || !Array.isArray(daily.time)) {
    return undefined;
  }
  const today = localDateAtCell(cell, now);
  const firstPast = addCalendarDays(today, -PAST_DAYS) ?? today;
  const listOf = (series: unknown): unknown[] | undefined => (Array.isArray(series) ? series : undefined);
  const run = listOf(daily.river_discharge);
  const median = listOf(daily.river_discharge_median);
  const p75 = listOf(daily.river_discharge_p75);

  const past: Array<number | null> = [];
  const untilToday: Array<number | null> = [];
  const ahead: number[] = [];
  let current: CellDays['current'];
  let peak: PeakAhead | undefined;
  let isAhead = false;
  daily.time.forEach((label, i) => {
    const date = isCalendarDate(label) ? label : undefined;
    const value = realNumber(run?.[i]);
    if (date !== undefined) {
      isAhead = date >= today;
      if (isAhead) ahead.push(i);
      if (date < today && date >= firstPast) past.push(value ?? null);
      if (date <= today && date >= firstPast) {
        untilToday.push(value ?? null);
        if (value !== undefined) current = { value, date };
      }
    }
    if (isAhead) {
      for (const candidate of [value, realNumber(median?.[i]), realNumber(p75?.[i])]) {
        if (candidate !== undefined && candidate > (peak?.value ?? -Infinity)) peak = { value: candidate, date };
      }
    }
  });

  const days: CellDays = {
    today,
    history: { mean: meanOfReal(past), days: past.filter(value => value !== null).length },
    recent: untilToday.slice(-7)
  };
  if (current) days.current = current;
  if (peak) days.peak = peak;
  const central = median ?? run;
  if (central) {
    const covered = ahead.filter(i => i < central.length);
    let trimmedDays = 0;
    while (trimmedDays < covered.length && realNumber(central[covered[covered.length - 1 - trimmedDays]]) === undefined) {
      trimmedDays++;
    }
    const rows = covered.flatMap((i): ForecastRow[] => {
      const value = realNumber(central[i]);
      return value === undefined ? [] : [{
        date: daily.time[i],
        median: value,
        p25: realNumber(daily.river_discharge_p25?.[i]),
        p75: realNumber(p75?.[i]),
        min: realNumber(daily.river_discharge_min?.[i]),
        max: realNumber(daily.river_discharge_max?.[i])
      }];
    });
    days.forecast = { rows, trimmedDays };
  }
  return days;
}

/** The forecast rows that an answer prints. */
export function printedForecastRows(rows: ForecastRow[], isFull: boolean): ForecastRow[] {
  return isFull ? rows : rows.slice(0, SUMMARY_ROWS);
}

/** The highest value from today on that the answer prints for a cell, the min/max range left out: it is no estimate. */
function printedPeak(days: CellDays, isFull: boolean): number {
  const values = days.current?.date === days.today ? [days.current.value] : [];
  for (const row of printedForecastRows(days.forecast?.rows ?? [], isFull)) {
    values.push(row.median);
    if (row.p25 !== undefined && row.p75 !== undefined) values.push(row.p25, row.p75);
  }
  return Math.max(-Infinity, ...values);
}

/**
 * Mean of the real (non-null, finite) values in a series.
 * Returns undefined when there are none — an all-null cell has no mean, which
 * is different from a mean of zero.
 */
function meanOfReal(values: Array<number | null>): number | undefined {
  let sum = 0;
  let count = 0;
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      sum += value;
      count++;
    }
  }
  return count === 0 ? undefined : sum / count;
}

/** Index of the highest defined score, the center first on an exact tie, else the lowest index; -1 with none. */
function indexOfHighest(scores: Array<number | undefined>, centerIndex: number): number {
  let best = -1;
  let bestScore = -Infinity;
  scores.forEach((score, i) => {
    if (score !== undefined && (score > bestScore || (score === bestScore && i === centerIndex))) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

/** `value >= limit` for a value or a limit that comes from a mean. */
function reaches(value: number, limit: number): boolean {
  return value >= limit - LIMIT_TOLERANCE_CMS;
}

/** True when a peak is far above the cell's own past (project limits). Without a past there is nothing to compare. */
function isSurge(peak: number, mean: number | undefined): boolean {
  return mean !== undefined && peak >= SURGE_MIN_CMS && reaches(peak, SURGE_RATIO * mean);
}

/**
 * Pick the cell that actually carries the river.
 *
 * Each cell is split by its local date first (`splitCellDays`). The highest mean over the past 31 days wins. When
 * even that is below `MINOR_DRAINAGE_THRESHOLD_CMS`, or no cell has a past, the past says nothing about a dry bed that
 * floods today or in the forecast, so the highest value from today on decides, if it reaches that same limit. With no
 * past at all, any water ahead is shown.
 *
 * A real river keeps its choice; a neighbor with a rise of its own is only named beside it, unless this answer prints
 * a greater rise.
 *
 * Ties resolve to the center cell when it is among the tied, otherwise to the lowest index.
 *
 * @param cells - One Flood API response per probe point, in probe-grid order
 * @param centerIndex - Index of the requested point (`PROBE_GRID_CENTER_INDEX`)
 * @param now - The one clock of the answer
 * @param requested - The point that distances are measured from; the center cell's own coordinates without it,
 *   which can lie some km from the point
 * @param isFull - True when the answer prints every forecast day (detail "full")
 * @returns The winning cell, or null when no cell has a past value and none has water from today on
 */
export function pickChannelCell(
  cells: OpenMeteoFloodResponse[],
  centerIndex: number = PROBE_GRID_CENTER_INDEX,
  now: Date = new Date(),
  requested?: ProbePoint,
  isFull: boolean = false
): ChannelCellPick | null {
  const split = cells.map(cell => splitCellDays(cell, now));

  let index = indexOfHighest(split.map(days => days?.history.mean), centerIndex);
  let peakAhead: PeakAhead | undefined;
  const bestMean = split[index]?.history.mean;
  if (bestMean === undefined || !reaches(bestMean, MINOR_DRAINAGE_THRESHOLD_CMS)) {
    const wettest = indexOfHighest(split.map(days => days?.peak?.value), centerIndex);
    const peak = split[wettest]?.peak;
    if (peak && (bestMean === undefined ? peak.value > 0 : peak.value >= MINOR_DRAINAGE_THRESHOLD_CMS)) {
      index = wettest;
      peakAhead = peak;
    }
  }

  const winner = cells[index];
  const days = split[index];
  if (!winner || !days) {
    return null;
  }

  const origin = requested ?? cells[centerIndex];
  const offsetTo = (cell: OpenMeteoFloodResponse): { distanceKm: number; bearing: string } | undefined =>
    origin && {
      distanceKm: calculateDistance(origin.latitude, origin.longitude, cell.latitude, cell.longitude),
      bearing: compassPoint(bearingDegrees(origin.latitude, origin.longitude, cell.latitude, cell.longitude))
    };

  const isCenter = index === centerIndex;
  const pick: ChannelCellPick = { index, days, meanDischarge: days.history.mean, isCenter, snapDistanceKm: 0 };
  if (peakAhead) {
    pick.peakAhead = peakAhead;
  }
  const snap = isCenter ? undefined : offsetTo(winner);
  if (snap) {
    pick.snapDistanceKm = snap.distanceKm;
    pick.snapBearing = snap.bearing;
  }

  // The note on a peak prints it; else only a rise among the printed values counts as shown.
  const printed = printedPeak(days, isFull);
  const shownRise = peakAhead?.value ?? (isSurge(printed, days.history.mean) ? printed : 0);
  const surging = indexOfHighest(
    split.map((other, i) => {
      const peak = i === index ? undefined : other?.peak?.value;
      return peak !== undefined && peak >= shownRise && isSurge(peak, other?.history.mean) ? peak : undefined;
    }),
    centerIndex
  );
  const neighborPeak = split[surging]?.peak;
  const place = neighborPeak && offsetTo(cells[surging]);
  if (neighborPeak && place) {
    pick.surgingNeighbor = { isCenter: surging === centerIndex, ...place, peak: neighborPeak };
  }
  return pick;
}

/**
 * Label a winning cell that is below the minor-drainage threshold, so a
 * plausible-looking 0.04 m³/s is not presented as a river.
 *
 * @returns The label, or undefined when the discharge is river-scale
 */
export function describeMinorDrainage(meanDischarge: number | undefined): string | undefined {
  return meanDischarge !== undefined && !reaches(meanDischarge, MINOR_DRAINAGE_THRESHOLD_CMS)
    ? MINOR_DRAINAGE_LABEL
    : undefined;
}

/** "450 m³/s on 2026-12-31", or without the day when that is not known. */
function formatPeak(peak: PeakAhead, prefs: UnitPreferences): string {
  return `${formatDischarge(peak.value, prefs)}${peak.date === undefined ? '' : ` on ${peak.date}`}`;
}

/** Said with every surge: the number is a model's, and GloFAS publishes no flood level to set it against. */
const SURGE_CAVEAT = 'Modeled values, the p75 of the ensemble included; not a flood level and not a warning.';

/**
 * The line above a cell that the values from today on chose, because no cell near by had a river in the past window.
 * It prints the mean itself, as the line on recent history does, so the two cannot contradict each other.
 */
export function formatPeakAheadNote(peak: PeakAhead, history: CellDays['history'], prefs: UnitPreferences): string {
  const past = history.mean === undefined
    ? `The model has no values here for the past ${PAST_DAYS} days`
    : `The model's ${formatMeanLabel(history.days)} here is ${formatDischarge(history.mean, prefs)}`;
  return `⚠️ **${past}, but its values from today on reach ${formatPeak(peak, prefs)}.** ${SURGE_CAVEAT}`;
}

/** The one line that names a surge in another cell than the one shown. */
export function formatSurgingNeighborNote(
  neighbor: SurgingNeighbor,
  isChosenByMean: boolean,
  prefs: UnitPreferences
): string {
  const km = Math.round(neighbor.distanceKm);
  const where = neighbor.isCenter
    ? 'at the requested point itself'
    : `${km < 1 ? 'less than 1' : `~${km}`} km ${neighbor.bearing} of requested point`;
  const shown = isChosenByMean ? 'the channel with the highest mean of the past 31 days' : 'another channel';
  return `⚠️ **Another channel nearby rises sharply in the model:** ${where}, the model's values from today on reach ` +
    `${formatPeak(neighbor.peak, prefs)}. The figures below are for ${shown}. ${SURGE_CAVEAT}`;
}

/** "31-day mean", or how many days it really has. */
export function formatMeanLabel(daysWithValue: number): string {
  return daysWithValue >= PAST_DAYS ? `${PAST_DAYS}-day mean` : `mean of ${daysWithValue} of the last ${PAST_DAYS} days`;
}

/**
 * Classify the direction of a recent discharge series.
 *
 * Compares the first real value in the window to the last, using a relative
 * ±10% threshold (exactly ±10% counts as a trend, mirroring the `<` convention
 * in `computeStageTrend`).
 *
 * @param recentSeries - The trailing window (see `recentWindowValues`)
 * @returns The trend, or undefined with fewer than two real points
 */
export function classifyDischargeTrend(
  recentSeries: Array<number | null> | undefined
): DischargeTrend | undefined {
  if (!recentSeries) {
    return undefined;
  }

  const real: Array<{ index: number; value: number }> = [];
  for (let i = 0; i < recentSeries.length; i++) {
    const value = recentSeries[i];
    if (typeof value === 'number' && Number.isFinite(value)) {
      real.push({ index: i, value });
    }
  }

  if (real.length < 2) {
    return undefined;
  }

  const first = real[0];
  const last = real[real.length - 1];
  const windowDays = last.index - first.index;

  if (first.value === 0) {
    // No baseline to divide by: report direction from the raw change only.
    return {
      direction: last.value > 0 ? 'rising' : 'steady',
      windowDays
    };
  }

  const percentChange = ((last.value - first.value) / first.value) * 100;
  const direction: DischargeTrend['direction'] =
    Math.abs(percentChange) < TREND_STEADY_THRESHOLD_PCT
      ? 'steady'
      : percentChange > 0
        ? 'rising'
        : 'falling';

  return { direction, percentChange, windowDays };
}

/**
 * Render a trend as an inline clause, e.g. "↗ rising (+23% / 6d)".
 * Steady trends omit the near-zero magnitude, matching the NWPS wording style.
 */
export function formatDischargeTrend(trend: DischargeTrend): string {
  if (trend.direction === 'steady') {
    return `→ steady (last ${trend.windowDays}d)`;
  }
  const arrow = trend.direction === 'rising' ? '↗' : '↘';
  if (trend.percentChange === undefined) {
    return `${arrow} ${trend.direction} (last ${trend.windowDays}d)`;
  }
  const signed = `${trend.percentChange >= 0 ? '+' : ''}${trend.percentChange.toFixed(0)}%`;
  return `${arrow} ${trend.direction} (${signed} / ${trend.windowDays}d)`;
}

/**
 * Express today's discharge against its own past-31-day mean — the closest
 * available stand-in for the flood categories GloFAS does not provide.
 *
 * Buckets: >= 1.25x elevated, 0.75x-1.25x near average, < 0.75x well below.
 *
 * @returns The ratio and its wording, or undefined when the mean is unusable
 */
export function classifyAgainstRecentMean(
  today: number,
  mean31: number | undefined
): DischargeContext | undefined {
  if (mean31 === undefined || !Number.isFinite(mean31) || mean31 <= 0) {
    return undefined;
  }
  if (!Number.isFinite(today)) {
    return undefined;
  }

  const ratio = today / mean31;

  if (ratio >= CONTEXT_ELEVATED_RATIO) {
    return { ratio, label: `~${ratio.toFixed(1)}× the recent average` };
  }
  if (ratio < CONTEXT_LOW_RATIO) {
    return { ratio, label: 'well below the recent average' };
  }
  return { ratio, label: 'near the recent average' };
}

/**
 * Disclose that the reported discharge came from a neighboring cell rather than
 * the requested point.
 *
 * @returns The note, or undefined when the requested point's own cell won (or
 *   the snap is under half a kilometre, which rounds to nothing worth saying)
 */
export function formatSnapNote(
  distanceKm: number | undefined,
  bearing: string | undefined
): string | undefined {
  if (distanceKm === undefined || bearing === undefined || !Number.isFinite(distanceKm)) {
    return undefined;
  }
  const rounded = Math.round(distanceKm);
  if (rounded < 1) {
    return undefined;
  }
  return `Nearest modeled river channel: ~${rounded} km ${bearing} of requested point`;
}

/**
 * Render a discharge value at a sensible precision for its magnitude — large
 * rivers run to five figures, minor drainage to two decimal places.
 */
export function formatDischargeValue(cms: number): string {
  if (cms >= 100) {
    return Math.round(cms).toLocaleString('en-US');
  }
  if (cms >= 1) {
    return cms.toFixed(1);
  }
  return cms.toFixed(2);
}

/**
 * Discharge in the API's native m³/s, with ft³/s alongside under imperial
 * preferences. Discharge takes no per-call unit parameter (design D5); it
 * follows WEATHER_UNITS, using the same imperial/metric resolution as distance.
 */
export function formatDischarge(cms: number, prefs: UnitPreferences): string {
  const metric = `${formatDischargeValue(cms)} m³/s`;
  if (prefs.distance !== 'mi') {
    return metric;
  }
  const cfs = cubicMetersPerSecondToCubicFeetPerSecond(cms);
  return `${metric} (${formatDischargeValue(cfs)} ft³/s)`;
}

/** Below this a flow would print as 0.00 m³/s. */
const SMALL_FLOW_CMS = 0.005;

/** `formatDischarge` for a measured flow, with words for one too small for two decimals. A true 0 stays `0.00 m³/s`. */
export function formatMeasuredDischarge(cms: number, prefs: UnitPreferences): string {
  if (cms > 0 && cms < SMALL_FLOW_CMS) {
    return prefs.distance === 'mi' ? 'less than 0.01 m³/s (less than 0.2 ft³/s)' : 'less than 0.01 m³/s';
  }
  return formatDischarge(cms, prefs);
}
