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

import { calculateDistance, bearingDegrees, compassPoint } from './distance.js';
import { cubicMetersPerSecondToCubicFeetPerSecond } from './units.js';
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
  /** Its day (`YYYY-MM-DD`), when the series names it. */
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

/** The cell selected as the river channel, plus how far we had to move. */
export interface ChannelCellPick {
  /** Index into the cells array (and into the probe grid that produced it). */
  index: number;
  /** Mean discharge (m³/s) over the past-31-day window, nulls ignored. Undefined when no past day has a value. */
  meanDischarge?: number;
  /** True when the requested point's own cell won. */
  isCenter: boolean;
  /** Distance from the requested point to the winning cell, in km (0 if center). */
  snapDistanceKm: number;
  /** 8-point compass direction from the requested point to the winner (undefined if center). */
  snapBearing?: string;
  /**
   * Set only when no cell had a river over the past window and the values from today on chose this one: then it is
   * not minor drainage, whatever its mean.
   */
  peakAhead?: PeakAhead;
  /** A cell beside this one with a surge that this one does not have. */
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

/**
 * Locate today's entry in a daily `time` array.
 *
 * The series spans `past_days=31` plus the forecast horizon, so today is
 * nowhere near index 0 — everything downstream (current level, trend window,
 * forecast start) depends on finding it correctly. Dates come back in the
 * response's own local timezone (`timezone=auto`), so the comparison is made
 * against local "today", derived from `utc_offset_seconds`.
 *
 * @param time - Daily date strings (`YYYY-MM-DD`)
 * @param utcOffsetSeconds - The response's UTC offset
 * @param now - Injectable clock, for deterministic tests
 * @returns Index of today, or of the latest date at/before today; 0 when the
 *   whole series lies in the future or the array is empty.
 */
export function findTodayIndex(
  time: string[] | undefined,
  utcOffsetSeconds: number = 0,
  now: Date = new Date()
): number {
  if (!time || time.length === 0) {
    return 0;
  }

  const localToday = new Date(now.getTime() + utcOffsetSeconds * 1000)
    .toISOString()
    .slice(0, 10);

  const exact = time.indexOf(localToday);
  if (exact !== -1) {
    return exact;
  }

  // Stale or shifted series: fall back to the latest day at or before today.
  let fallback = -1;
  for (let i = 0; i < time.length; i++) {
    if (time[i] <= localToday) {
      fallback = i;
    }
  }
  return fallback === -1 ? 0 : fallback;
}

/**
 * The past-history slice of a daily series: everything before today.
 * Falls back to the whole series when today sits at index 0, so a response
 * without history still yields a usable basis for cell selection.
 */
export function pastWindowValues(
  series: Array<number | null> | undefined,
  todayIndex: number
): Array<number | null> {
  if (!series) {
    return [];
  }
  return todayIndex > 0 ? series.slice(0, todayIndex) : series.slice();
}

/**
 * The trailing slice used for the observed trend: the last `days` entries up to
 * and including today.
 */
export function recentWindowValues(
  series: Array<number | null> | undefined,
  todayIndex: number,
  days: number = 7
): Array<number | null> {
  if (!series) {
    return [];
  }
  const end = Math.min(series.length, todayIndex + 1);
  return series.slice(Math.max(0, end - days), end);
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

/** The past-window mean of a cell and its highest value from today on; undefined where there is no value. */
interface CellSummary {
  mean: number | undefined;
  peak: PeakAhead | undefined;
}

/** The highest of the values that the answer prints for a day: the daily run, the ensemble median and the p75. */
function peakFrom(cell: OpenMeteoFloodResponse, todayIndex: number): PeakAhead | undefined {
  const daily = cell.daily;
  let peak: PeakAhead | undefined;
  for (const series of [daily?.river_discharge, daily?.river_discharge_median, daily?.river_discharge_p75]) {
    for (let i = todayIndex; i < (series?.length ?? 0); i++) {
      const value = series?.[i];
      if (typeof value === 'number' && Number.isFinite(value) && (peak === undefined || value > peak.value)) {
        peak = { value, date: daily?.time?.[i] };
      }
    }
  }
  return peak;
}

function summarizeCell(cell: OpenMeteoFloodResponse | undefined, now: Date): CellSummary {
  const series = cell?.daily?.river_discharge;
  if (!cell || !series) {
    return { mean: undefined, peak: undefined };
  }
  const todayIndex = findTodayIndex(cell.daily?.time, cell.utc_offset_seconds, now);
  return { mean: meanOfReal(pastWindowValues(series, todayIndex)), peak: peakFrom(cell, todayIndex) };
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

/** True when a cell's values from today on rise far above its own past (project limits). */
function isSurging({ mean, peak }: CellSummary): boolean {
  return peak !== undefined && peak.value >= SURGE_MIN_CMS && peak.value >= SURGE_RATIO * (mean ?? 0);
}

/**
 * Pick the cell that actually carries the river.
 *
 * Each cell is scored by its mean discharge over the past-31-day window,
 * ignoring null days; cells whose series is entirely null are excluded outright
 * (ocean, desert). The highest mean wins.
 *
 * When even the highest mean is below `MINOR_DRAINAGE_THRESHOLD_CMS`, the past says nothing about a dry bed that
 * floods today or in the forecast, so the highest value from today on decides, if it reaches that same limit.
 * A real river keeps its choice; a neighbor with a surge of its own is only named beside it.
 *
 * Ties resolve to the center cell when it is among the tied, otherwise to the
 * lowest index — deterministic either way, so identical input always produces
 * identical output.
 *
 * @param cells - One Flood API response per probe point, in probe-grid order
 * @param centerIndex - Index of the requested point (`PROBE_GRID_CENTER_INDEX`)
 * @param now - Injectable clock, for deterministic tests
 * @param requested - The requested point, from which the snap is measured; the center cell's own coordinates
 *   without it, which can lie some km from the point
 * @returns The winning cell, or null when no cell has a past value and none has water from today on
 */
export function pickChannelCell(
  cells: OpenMeteoFloodResponse[],
  centerIndex: number = PROBE_GRID_CENTER_INDEX,
  now: Date = new Date(),
  requested?: ProbePoint
): ChannelCellPick | null {
  const summaries = cells.map(cell => summarizeCell(cell, now));

  let index = indexOfHighest(summaries.map(summary => summary.mean), centerIndex);
  let peakAhead: PeakAhead | undefined;
  if ((summaries[index]?.mean ?? 0) < MINOR_DRAINAGE_THRESHOLD_CMS) {
    const wettest = indexOfHighest(summaries.map(summary => summary.peak?.value), centerIndex);
    const peak = summaries[wettest]?.peak;
    if (peak && peak.value >= MINOR_DRAINAGE_THRESHOLD_CMS) {
      index = wettest;
      peakAhead = peak;
    }
  }

  const winner = cells[index];
  if (!winner) {
    return null;
  }

  const origin = requested ?? cells[centerIndex];
  const offsetTo = (cell: OpenMeteoFloodResponse): { distanceKm: number; bearing: string } | undefined =>
    origin && {
      distanceKm: calculateDistance(origin.latitude, origin.longitude, cell.latitude, cell.longitude),
      bearing: compassPoint(bearingDegrees(origin.latitude, origin.longitude, cell.latitude, cell.longitude))
    };

  const isCenter = index === centerIndex;
  const pick: ChannelCellPick = { index, meanDischarge: summaries[index].mean, isCenter, snapDistanceKm: 0 };
  if (peakAhead) {
    pick.peakAhead = peakAhead;
  }
  const snap = isCenter ? undefined : offsetTo(winner);
  if (snap) {
    pick.snapDistanceKm = snap.distanceKm;
    pick.snapBearing = snap.bearing;
  }

  const surging = indexOfHighest(
    summaries.map((summary, i) => (i !== index && isSurging(summary) ? summary.peak?.value : undefined)),
    centerIndex
  );
  const neighborPeak = summaries[surging]?.peak;
  const chosen = summaries[index];
  const isShownAlready = isSurging(chosen) && (chosen.peak?.value ?? 0) >= (neighborPeak?.value ?? 0);
  const place = surging === -1 ? undefined : offsetTo(cells[surging]);
  if (neighborPeak && place && !isShownAlready) {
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
  return meanDischarge !== undefined && meanDischarge < MINOR_DRAINAGE_THRESHOLD_CMS ? MINOR_DRAINAGE_LABEL : undefined;
}

/** "450 m³/s on 2026-12-31", or without the day when the series does not name it. */
function formatPeak(peak: PeakAhead, prefs: UnitPreferences): string {
  return `${formatDischarge(peak.value, prefs)}${peak.date ? ` on ${peak.date}` : ''}`;
}

/** Said with every surge: the number is a model's, and GloFAS publishes no flood level to set it against. */
const SURGE_CAVEAT = 'Modeled values, the p75 of the ensemble included; not a flood level and not a warning.';

/** The line above a cell that the values from today on chose, because no cell near by had a river in the past window. */
export function formatPeakAheadNote(peak: PeakAhead, meanDischarge: number | undefined, prefs: UnitPreferences): string {
  const limit = formatDischarge(MINOR_DRAINAGE_THRESHOLD_CMS, prefs);
  const past = meanDischarge === undefined
    ? 'The model has no values here for the past 31 days'
    : `The model has less than ${limit} here on average over the past 31 days`;
  return `⚠️ **${past}, but its values from today on reach ${formatPeak(peak, prefs)}.** ${SURGE_CAVEAT}`;
}

/** The one line that names a surge in another cell than the one shown. */
export function formatSurgingNeighborNote(neighbor: SurgingNeighbor, prefs: UnitPreferences): string {
  const km = Math.round(neighbor.distanceKm);
  const where = neighbor.isCenter || km < 1
    ? 'at the requested point itself'
    : `~${km} km ${neighbor.bearing} of requested point`;
  return `⚠️ **Another channel nearby rises sharply in the model:** ${where}, the model's values from today on reach ` +
    `${formatPeak(neighbor.peak, prefs)}. The figures below are for the channel with the highest mean of the past 31 days. ${SURGE_CAVEAT}`;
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
