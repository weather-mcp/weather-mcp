/**
 * The NWS snow level while a forecast period is wet: the lowest height above sea level at which NWS
 * expects the precipitation to be snow.
 *
 * Pure: no I/O and no clock; callers pass the windows. Heights are metres inside this module.
 */

import type { UnitPreferences } from '../config/units.js';
import { GRIDPOINT_MAX_ENTRIES, parseValidTime } from './gridpointSeries.js';
import { logger } from './logger.js';
import { isCalendarDate } from './noaaForecastPeriod.js';
import { metersToFeet } from './units.js';

/** Printed once under the data source line when at least one period has a snow level line. */
export const SNOW_LEVEL_NOTE =
  '*Snow level is the lowest height at which NWS expects the precipitation to be snow; rain and snow can mix near it. ' +
  'A range is how the level changes while it is wet, not a band where it snows. ' +
  'The forecast text of each period says what to expect at this point. ' +
  'A period with no snow level line can still have snow.*';

/**
 * No line when the lowest level is higher than this above the point. Our limit: San Francisco had a line in
 * 11 of 14 periods for plain rain.
 */
export const SNOW_LEVEL_MAX_ABOVE_POINT_M = 1000;

// A height outside these limits is no snow level on this planet's surface.
const LOWEST_LEVEL_M = -100;
const HIGHEST_LEVEL_M = 9000;

export interface SnowLevelWindow {
  fromMs: number;
  toMs: number;
}

export interface SnowLevelRange {
  lowM: number;
  highM: number;
}

interface Series {
  uom?: unknown;
  values?: unknown;
}

interface TimedValue {
  startMs: number;
  endMs: number;
  value: unknown;
  /** False when the start is a date that the calendar does not have; `Date.parse` reads 31 November as 1 December. */
  realDate: boolean;
}

/** The entries whose time can be read; an entry that is no object is skipped. */
function timedValues(values: unknown): TimedValue[] {
  const out: TimedValue[] = [];
  for (const entry of Array.isArray(values) ? (values as unknown[]) : []) {
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }
    const { validTime, value } = entry as { validTime?: unknown; value?: unknown };
    const interval = parseValidTime(validTime);
    if (interval) {
      out.push({ ...interval, value, realDate: isCalendarDate(String(validTime).split('/')[0]) });
    }
  }
  return out;
}

const overlaps = (interval: TimedValue, fromMs: number, toMs: number): boolean =>
  interval.endMs > fromMs && interval.startMs < toMs;

/** Written so that NaN fails too. */
const isUsableLevel = (value: unknown): value is number =>
  typeof value === 'number' && value >= LOWEST_LEVEL_M && value <= HIGHEST_LEVEL_M;

/** The levels over one wet piece, or null when they do not cover it end to end with usable values. */
function levelsOver(levels: readonly TimedValue[], fromMs: number, toMs: number): number[] | null {
  const over = levels.filter(level => overlaps(level, fromMs, toMs)).sort((a, b) => a.startMs - b.startMs);
  const first = over[0];
  const last = over[over.length - 1];
  if (!first || !last || first.startMs > fromMs || last.endMs < toMs) {
    return null;
  }
  const heights: number[] = [];
  let previousEndMs = first.startMs;
  for (const { startMs, endMs, value } of over) {
    if (startMs !== previousEndMs || !isUsableLevel(value)) {
      return null;
    }
    heights.push(value);
    previousEndMs = endMs;
  }
  return heights;
}

/**
 * The lowest and highest snow level over the wet part of each window, in metres, or null for a window
 * with none. The level of a dry hour says nothing about the snow that falls in another, so only the
 * level intervals under precipitation count. All or nothing: a wet piece that is not covered end to end
 * by usable levels makes its whole window null, because a range from half a storm would look like the
 * whole. All windows are read in one call, so that a series that cannot be used warns once.
 *
 * The caller passes a window only for a period with a printed amount. The allocator that gave the amount
 * has already checked that the precipitation series is complete there and in millimetres.
 */
export function wetSnowLevelRangesM(
  levelSeries: Series | null | undefined,
  precipSeries: Series | null | undefined,
  windows: ReadonlyArray<SnowLevelWindow | null>
): (SnowLevelRange | null)[] {
  const none = windows.map(() => null);
  if (!windows.some(window => window !== null && window.toMs > window.fromMs)) {
    return none;
  }
  const values = levelSeries?.values;
  if (!Array.isArray(values) || values.length === 0) {
    return none;
  }
  if (levelSeries?.uom !== 'wmoUnit:m') {
    logger.warn('Unrecognised gridpoint unit; line omitted', {
      field: 'snowLevel',
      uom: typeof levelSeries?.uom === 'string' ? levelSeries.uom : null
    });
    return none;
  }
  if (values.length > GRIDPOINT_MAX_ENTRIES) {
    logger.warn('Gridpoint series exceeds max entries', {
      length: values.length,
      maxEntries: GRIDPOINT_MAX_ENTRIES,
      securityEvent: true
    });
    return none;
  }
  const levels = timedValues(values).filter(level => level.realDate);
  // An office fills a grid that it does not forecast with 0; a 0 in a series that varies is a height. Only
  // an entry that is usable itself shows that the series varies.
  if (!levels.some(({ value }) => isUsableLevel(value) && value !== 0)) {
    return none;
  }
  const precipitation = timedValues(precipSeries?.values);

  return windows.map(window => {
    if (window === null || !(window.toMs > window.fromMs)) {
      return null;
    }
    const { fromMs, toMs } = window;
    const inWindow = precipitation.filter(interval => overlaps(interval, fromMs, toMs));
    // To skip an entry with an impossible date would drop its wet piece without a word.
    if (inWindow.some(interval => !interval.realDate)) {
      return null;
    }
    const heights: number[] = [];
    for (const { startMs, endMs, value } of inWindow) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        continue;
      }
      const piece = levelsOver(levels, Math.max(startMs, fromMs), Math.min(endMs, toMs));
      if (piece === null) {
        return null;
      }
      heights.push(...piece);
    }
    return heights.length === 0 ? null : { lowM: Math.min(...heights), highM: Math.max(...heights) };
  });
}

/**
 * `**Snow Level:** 4,800 to 6,100 ft above sea level (this point: 6,227 ft)`, with no line break, or ''
 * without a range, without the height of the point, or when the level stays far above the point (plain
 * rain). Levels are in steps of 100 ft or 50 m; the point's height is the one of the elevation line.
 */
export function snowLevelLine(
  range: SnowLevelRange | null | undefined,
  pointM: number | null | undefined,
  prefs: UnitPreferences
): string {
  if (!range || typeof pointM !== 'number' || !Number.isFinite(pointM)) {
    return '';
  }
  if (Math.round(range.lowM - pointM) > SNOW_LEVEL_MAX_ABOVE_POINT_M) {
    return '';
  }
  const metric = prefs.distance === 'km';
  const unit = metric ? 'm' : 'ft';
  const step = metric ? 50 : 100;
  const format = new Intl.NumberFormat('en-US');
  // `+ 0` turns -0 into 0, which would print as "-0"
  const show = (meters: number, to: number): string =>
    format.format(Math.round((metric ? meters : metersToFeet(meters)) / to) * to + 0);
  const low = show(range.lowM, step);
  const high = show(range.highM, step);
  const levels = low === high ? high : `${low} to ${high}`;
  return `**Snow Level:** ${levels} ${unit} above sea level (this point: ${show(pointM, 1)} ${unit})`;
}
