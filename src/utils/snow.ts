/**
 * Utility functions for extracting and formatting snow data
 * from NOAA API responses.
 *
 * Each extracted member carries the rounded inch amount (`value`/`unit`) and
 * the physical amount in millimetres (`mm`). `formatSnowData` prints the inches
 * when the caller's precipitation unit is not `mm` (or no preferences are
 * given), and under `precipitation: 'mm'` prints snow in cm and ice in mm from
 * `mm`. The presence gates are in inches and never depend on the unit setting.
 */

import { GridpointDataSeries, GridpointProperties, GridpointValue, ObservationProperties } from '../types/noaa.js';
import type { UnitPreferences } from '../config/units.js';
import { finiteOrNull } from './finiteSample.js';
import { accumulationInWindow } from './gridpointSeries.js';
import { logger } from './logger.js';
import { formatNamedDate } from './timezone.js';

/**
 * The unit the two gridpoint accumulation series (snowfallAmount,
 * iceAccumulation) are read in. Any other unit, or none, omits the line.
 */
const GRIDPOINT_ACCUMULATION_UOM = 'wmoUnit:mm';

/**
 * Snow data extracted from observations or gridpoint forecasts
 */
export interface SnowData {
  snowDepth?: {
    value: number; // in inches
    unit: string; // "in"
    mm?: number; // physical amount in millimetres, before inch conversion and rounding; absent on hand-built data
  };
  snowfallAmount?: {
    value: number; // in inches
    unit: string; // "in"
    period?: string; // time period (e.g., "Next 6 hours", "Today")
    mm?: number; // physical amount in millimetres, before inch conversion and rounding; absent on hand-built data
  };
  iceAccumulation?: {
    value: number; // in inches
    unit: string; // "in"
    period?: string;
    mm?: number; // physical amount in millimetres, before inch conversion and rounding; absent on hand-built data
  };
}

/**
 * Convert millimeters to inches
 */
function mmToInches(mm: number): number {
  return mm / 25.4;
}

/**
 * Extract current snow depth from observation data
 */
export function extractSnowDepth(observation: ObservationProperties): SnowData['snowDepth'] | undefined {
  const value = observation.snowDepth?.value;
  if (!observation.snowDepth || typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }

  // NOAA returns snow depth in various units, but typically centimeters or meters
  const unit = observation.snowDepth.unitCode;

  let inches: number;
  let mm: number;
  if (unit?.includes('cm') || unit?.includes('centimeter')) {
    inches = value / 2.54; // cm to inches
    mm = value * 10;
  } else if (unit?.includes('m') && !unit?.includes('mm')) {
    inches = value * 39.3701; // meters to inches
    mm = value * 1000;
  } else if (unit?.includes('mm') || unit?.includes('millimeter')) {
    inches = mmToInches(value);
    mm = value;
  } else {
    // Assume centimeters if unit unclear
    inches = value / 2.54;
    mm = value * 10;
  }

  // Only return if there's actually snow on the ground
  if (inches < 0.1) {
    return undefined;
  }

  return {
    value: Math.round(inches * 10) / 10, // Round to 1 decimal
    unit: 'in',
    mm
  };
}

/**
 * True when a gridpoint series is present and its `values` is a non-empty
 * array. A 200 body is not type-checked (G197), so a `values` of `null`, an
 * object or a string reads as an absent series: no line and no warn, the same
 * as a missing or empty one, and the peer series is unaffected. The `uom`
 * guard runs after this and before any sample is read.
 */
function hasSeriesEntries(series: GridpointDataSeries | undefined): series is GridpointDataSeries {
  return series !== undefined && series !== null && Array.isArray(series.values) && series.values.length > 0;
}

/**
 * True when one series entry can be summed: an object with a string
 * `validTime` and a finite numeric `value`. Anything else (`null`, a numeric
 * string such as `"40"`, `NaN`, `Infinity`, a missing `validTime`) is skipped,
 * never coerced into the total.
 */
function isUsableSample(entry: unknown): entry is GridpointValue & { value: number } {
  if (typeof entry !== 'object' || entry === null) {
    return false;
  }
  const { value, validTime } = entry as { value?: unknown; validTime?: unknown };
  return typeof validTime === 'string' && typeof value === 'number' && Number.isFinite(value);
}

/**
 * The series total in mm and the instant that the series reaches. With a window,
 * each period counts by the share of it that lies in the window (an open side is
 * unbounded); a null total is not finite. With no window (no production caller),
 * every usable entry is summed, whether or not its time can be read, and no reach
 * is given, because no dates are printed.
 */
function accumulationTotal(
  series: GridpointDataSeries,
  startTime?: Date,
  endTime?: Date
): { totalMm: number | null; reachMs: number | null } {
  if (startTime || endTime) {
    return accumulationInWindow(series, startTime?.getTime() ?? -Infinity, endTime?.getTime() ?? Infinity);
  }
  return {
    totalMm: series.values.filter(isUsableSample).reduce((total, entry) => total + entry.value, 0),
    reachMs: null
  };
}

/**
 * Print the days that an accumulation total covers as two calendar dates (`Nov 7, 2025 - Nov 14, 2025`). The
 * second is the last day that the series reaches (`reachMs`), at most the end of the window: a later day has no
 * NWS amount, so the total says nothing about it. With `timeZone`, the dates are the location's; without it, the
 * server's.
 */
function formatPeriod(startTime: Date, endTime: Date, reachMs: number | null, timeZone?: string): string {
  // A series that ends at local midnight covers the day before, hence the 1 ms.
  const lastDay = reachMs !== null && reachMs < endTime.getTime() ? new Date(reachMs - 1) : endTime;
  return `${formatNamedDate(startTime, timeZone)} - ${formatNamedDate(lastDay, timeZone)}`;
}

/**
 * Extract snowfall forecast from gridpoint data for a specific time period. A
 * forecast period counts by the share of it that lies in that time.
 *
 * The `period` ends at the last day that the series reaches, at most at `endTime`.
 * @param timeZone - IANA zone the period's two dates print in (the location's). Absent: the server's zone.
 */
export function extractSnowfallForecast(
  gridpoint: GridpointProperties,
  startTime?: Date,
  endTime?: Date,
  timeZone?: string
): SnowData['snowfallAmount'] | undefined {
  if (!hasSeriesEntries(gridpoint.snowfallAmount)) {
    return undefined;
  }

  const snowfallSeries = gridpoint.snowfallAmount;
  if (snowfallSeries.uom !== GRIDPOINT_ACCUMULATION_UOM) {
    logger.warn('Unrecognised gridpoint unit; line omitted', { field: 'snowfallAmount', uom: snowfallSeries.uom ?? null });
    return undefined;
  }

  const { totalMm: totalSnowfall, reachMs } = accumulationTotal(snowfallSeries, startTime, endTime);
  if (totalSnowfall === null) {
    return undefined;
  }

  // NOAA returns snowfall in millimeters
  const inches = mmToInches(totalSnowfall);

  // Only return if there's meaningful snowfall
  if (inches < 0.1) {
    return undefined;
  }

  return {
    value: Math.round(inches * 10) / 10, // Round to 1 decimal
    unit: 'in',
    period: startTime && endTime ? formatPeriod(startTime, endTime, reachMs, timeZone) : undefined,
    mm: totalSnowfall
  };
}

/**
 * Extract ice accumulation forecast from gridpoint data. A forecast period
 * counts by the share of it that lies between startTime and endTime.
 *
 * The `period` ends at the last day that the series reaches, at most at `endTime`.
 * @param timeZone - IANA zone the period's two dates print in (the location's). Absent: the server's zone.
 */
export function extractIceAccumulation(
  gridpoint: GridpointProperties,
  startTime?: Date,
  endTime?: Date,
  timeZone?: string
): SnowData['iceAccumulation'] | undefined {
  if (!hasSeriesEntries(gridpoint.iceAccumulation)) {
    return undefined;
  }

  const iceSeries = gridpoint.iceAccumulation;
  if (iceSeries.uom !== GRIDPOINT_ACCUMULATION_UOM) {
    logger.warn('Unrecognised gridpoint unit; line omitted', { field: 'iceAccumulation', uom: iceSeries.uom ?? null });
    return undefined;
  }

  const { totalMm: totalIce, reachMs } = accumulationTotal(iceSeries, startTime, endTime);
  if (totalIce === null) {
    return undefined;
  }

  // NOAA returns ice accumulation in millimeters
  const inches = mmToInches(totalIce);

  // Only return if there's meaningful ice accumulation
  if (inches < 0.05) {
    return undefined;
  }

  return {
    value: Math.round(inches * 100) / 100, // Round to 2 decimals (ice is often small amounts)
    unit: 'in',
    period: startTime && endTime ? formatPeriod(startTime, endTime, reachMs, timeZone) : undefined,
    mm: totalIce
  };
}

/**
 * Millimetres to centimetres for the metric snow lines; null when the stored
 * amount is absent or the result is not finite (that line is omitted).
 */
function metricCm(mm: number | undefined): number | null {
  return mm === undefined ? null : finiteOrNull(mm / 10);
}

/**
 * Millimetres for the metric ice line; null when absent or not finite.
 */
function metricMm(mm: number | undefined): number | null {
  return mm === undefined ? null : finiteOrNull(mm);
}

/**
 * Format snow data for display.
 *
 * With no `prefs`, or a precipitation unit other than `mm`, prints the stored
 * inch values (`value`/`unit`) exactly as before. With `precipitation: 'mm'`,
 * prints snow depth and snowfall in cm and ice accumulation in mm, from each
 * member's `mm`; a member with no usable `mm` omits its line, and never falls
 * back to inches. Which members are present never depends on the unit: the
 * extractors' gates decide that.
 */
export function formatSnowData(snowData: SnowData, prefs?: UnitPreferences): string {
  if (prefs?.precipitation === 'mm') {
    return formatSnowDataMetric(snowData);
  }

  const parts: string[] = [];

  if (snowData.snowDepth) {
    parts.push(`**Snow Depth:** ${snowData.snowDepth.value}${snowData.snowDepth.unit} on ground`);
  }

  if (snowData.snowfallAmount) {
    const period = snowData.snowfallAmount.period ? ` (${snowData.snowfallAmount.period})` : '';
    parts.push(`**Snowfall Forecast:** ${snowData.snowfallAmount.value}${snowData.snowfallAmount.unit}${period}`);
  }

  if (snowData.iceAccumulation) {
    const period = snowData.iceAccumulation.period ? ` (${snowData.iceAccumulation.period})` : '';
    parts.push(`**Ice Accumulation:** ${snowData.iceAccumulation.value}${snowData.iceAccumulation.unit}${period}`);
  }

  return parts.length > 0 ? `\n## ❄️ Winter Weather\n\n${parts.join('\n')}\n` : '';
}

/**
 * The metric render of `formatSnowData`: snow in cm, ice in mm, one decimal,
 * a space before the unit.
 */
function formatSnowDataMetric(snowData: SnowData): string {
  const parts: string[] = [];

  if (snowData.snowDepth) {
    const cm = metricCm(snowData.snowDepth.mm);
    if (cm !== null) {
      parts.push(`**Snow Depth:** ${cm.toFixed(1)} cm on ground`);
    }
  }

  if (snowData.snowfallAmount) {
    const cm = metricCm(snowData.snowfallAmount.mm);
    if (cm !== null) {
      const period = snowData.snowfallAmount.period ? ` (${snowData.snowfallAmount.period})` : '';
      parts.push(`**Snowfall Forecast:** ${cm.toFixed(1)} cm${period}`);
    }
  }

  if (snowData.iceAccumulation) {
    const mm = metricMm(snowData.iceAccumulation.mm);
    if (mm !== null) {
      const period = snowData.iceAccumulation.period ? ` (${snowData.iceAccumulation.period})` : '';
      parts.push(`**Ice Accumulation:** ${mm.toFixed(1)} mm${period}`);
    }
  }

  return parts.length > 0 ? `\n## ❄️ Winter Weather\n\n${parts.join('\n')}\n` : '';
}

/**
 * Check if there's any significant winter weather to report
 */
export function hasWinterWeather(snowData: SnowData): boolean {
  return !!(snowData.snowDepth || snowData.snowfallAmount || snowData.iceAccumulation);
}
