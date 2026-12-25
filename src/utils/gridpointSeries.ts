/**
 * NWS gridpoint series: validTime intervals, the value at an instant, the
 * length of the interval holding an instant (intervalSpanMsAt), the
 * maximum over a window, two strict readers of a severe weather window
 * (percentChanceOverlapping for a percent chance, lightningLevelsOverlapping
 * for the lightning activity level), the all-zero predicate over a whole series, the
 * unit guard that converts a current value only from its published unit, and
 * the hourly sampler (sampleGridpointHourly), which reads one series at many
 * instants with one bound and one unit check, and the period allocator
 * (allocatePeriodPrecipitationMm), which spreads precipitation intervals over
 * forecast periods by overlap, and the windowed sum (accumulationInWindow, and
 * accumulationInWindowMm for the total alone), which counts each interval by its
 * share inside one window and says where the series ends.
 * Pure: reads no clock; callers pass the instants.
 */
import { logger } from './logger.js';

export interface GridpointInterval {
  startMs: number;
  endMs: number;
}

/** Defense-in-depth cap on the entries read from one gridpoint series. */
export const GRIDPOINT_MAX_ENTRIES = 500;

interface SeriesLike {
  uom?: unknown;
  values?: ReadonlyArray<{ validTime?: unknown; value?: unknown }>;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const DURATION_RE = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/;
// A start must carry its own zone: a naive one would be read in the server's zone.
const ZONED_START_RE = /(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Parse an ISO 8601 `start/duration` validTime. Returns null for anything
 * that is not a zoned start plus a day/hour/minute duration of positive length.
 */
export function parseValidTime(validTime: unknown): GridpointInterval | null {
  if (typeof validTime !== 'string') {
    return null;
  }
  const parts = validTime.split('/');
  if (parts.length !== 2) {
    return null;
  }
  const [start, duration] = parts as [string, string];
  if (!ZONED_START_RE.test(start)) {
    return null;
  }
  const startMs = Date.parse(start);
  if (!Number.isFinite(startMs)) {
    return null;
  }
  const match = DURATION_RE.exec(duration);
  if (!match) {
    return null;
  }
  const [, d, h, m] = match;
  if (d === undefined && h === undefined && m === undefined) {
    return null;
  }
  // A T must introduce at least one time component (P1DT is malformed).
  if (duration.includes('T') && h === undefined && m === undefined) {
    return null;
  }
  const total = Number(d ?? 0) * DAY_MS + Number(h ?? 0) * HOUR_MS + Number(m ?? 0) * MINUTE_MS;
  if (!Number.isFinite(total) || total <= 0) {
    return null;
  }
  return { startMs, endMs: startMs + total };
}

function boundedValues(series: SeriesLike | undefined, maxEntries: number): ReadonlyArray<{ validTime?: unknown; value?: unknown }> {
  return usableEntries(boundedEntries(series, maxEntries));
}

/** The first maxEntries entries as they came, whatever their type. */
function boundedEntries(series: SeriesLike | undefined, maxEntries: number): ReadonlyArray<unknown> {
  const values: unknown = series?.values;
  if (!Array.isArray(values) || values.length === 0) {
    return [];
  }
  if (values.length > maxEntries) {
    logger.warn('Gridpoint series exceeds max entries', {
      length: values.length,
      maxEntries,
      securityEvent: true
    });
    return values.slice(0, maxEntries);
  }
  return values;
}

/** A third-party array can hold `null` or a scalar where an entry belongs; skip it rather than throw on `.validTime`. */
function usableEntries(
  values: ReadonlyArray<unknown>
): ReadonlyArray<{ validTime?: unknown; value?: unknown }> {
  return values.filter(
    (entry): entry is { validTime?: unknown; value?: unknown } => typeof entry === 'object' && entry !== null
  );
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * The value of the interval containing nowMs (start inclusive, end exclusive).
 * The first containing interval decides; no containing interval gives null.
 */
export function valueAt(
  series: SeriesLike | undefined,
  nowMs: number,
  maxEntries: number = GRIDPOINT_MAX_ENTRIES
): number | null {
  for (const entry of boundedValues(series, maxEntries)) {
    const interval = parseValidTime(entry.validTime);
    if (interval && interval.startMs <= nowMs && nowMs < interval.endMs) {
      return finiteOrNull(entry.value);
    }
  }
  return null;
}

/**
 * The length in ms of the interval containing instantMs (the `valueAt` rule:
 * first containing interval decides, start inclusive, end exclusive). No
 * containing interval gives null. The value is not read, so a null value
 * still has a span.
 */
export function intervalSpanMsAt(
  series: SeriesLike | undefined,
  instantMs: number,
  maxEntries: number = GRIDPOINT_MAX_ENTRIES
): number | null {
  for (const entry of boundedValues(series, maxEntries)) {
    const interval = parseValidTime(entry.validTime);
    if (interval && interval.startMs <= instantMs && instantMs < interval.endMs) {
      return interval.endMs - interval.startMs;
    }
  }
  return null;
}

/**
 * The largest finite value among intervals overlapping [fromMs, toMs]
 * (an interval counts when endMs > fromMs and startMs <= toMs).
 */
export function maxOverlapping(
  series: SeriesLike | undefined,
  fromMs: number,
  toMs: number,
  maxEntries: number = GRIDPOINT_MAX_ENTRIES
): number | null {
  let max: number | null = null;
  for (const entry of boundedValues(series, maxEntries)) {
    const interval = parseValidTime(entry.validTime);
    if (!interval || !(interval.endMs > fromMs && interval.startMs <= toMs)) {
      continue;
    }
    const v = finiteOrNull(entry.value);
    if (v !== null && (max === null || v > max)) {
      max = v;
    }
  }
  return max;
}

interface PublishedWindow {
  /** The values of the intervals inside the window, as they came. */
  values: unknown[];
  /**
   * True when a value that may belong to the window was not read: an entry holds one but no time that can be
   * read, or the series is longer than the limit, and the entries beyond it are not looked at.
   */
  incomplete: boolean;
}

/**
 * The published values of the intervals overlapping [fromMs, toMs], by the window rule of
 * maxOverlapping. `null` and an absent value are "no value" and are left out, whatever their time.
 * Anything else is kept as it came, for the caller to judge.
 */
function publishedOverlapping(
  series: SeriesLike | undefined,
  fromMs: number,
  toMs: number,
  maxEntries: number
): PublishedWindow {
  const all: unknown = series?.values;
  const published: PublishedWindow = { values: [], incomplete: Array.isArray(all) && all.length > maxEntries };
  for (const entry of boundedEntries(series, maxEntries)) {
    const { validTime, value } =
      typeof entry === 'object' && entry !== null
        ? (entry as { validTime?: unknown; value?: unknown })
        : { validTime: undefined, value: entry };
    if (value == null) {
      continue;
    }
    const interval = parseValidTime(validTime);
    if (!interval) {
      published.incomplete = true;
    } else if (interval.endMs > fromMs && interval.startMs <= toMs) {
      published.values.push(value);
    }
  }
  return published;
}

function uomForLog(series: SeriesLike | undefined): string | null {
  return typeof series?.uom === 'string' ? series.uom : null;
}

const NOT_USABLE = 'Gridpoint value or time not usable; treated as unknown';

export interface PercentChance {
  /** The largest readable chance, or null when the chance is unknown. */
  percent: number | null;
  /** True when a bad entry beside it means that the real chance can be higher. */
  atLeast: boolean;
}

/**
 * The largest percent chance among intervals overlapping [fromMs, toMs]. An entry is bad when its
 * value is not a number from 0 to 100, or when its time cannot be read. A series cut at maxEntries
 * counts as one with a bad entry. Beside a bad entry the largest readable value is a lower bound, except that 100 is exact, and a bound of 0 says nothing,
 * so it is unknown. An absent unit is accepted here, unlike in gridpointToDisplayUnit, because NWS
 * sends none on these series. Any unit but percent makes the whole chance unknown. A bad series
 * warns once, with no value. Never throws.
 */
export function percentChanceOverlapping(
  series: SeriesLike | undefined,
  field: string,
  fromMs: number,
  toMs: number,
  maxEntries: number = GRIDPOINT_MAX_ENTRIES
): PercentChance {
  const { values, incomplete } = publishedOverlapping(series, fromMs, toMs, maxEntries);
  if (values.length === 0 && !incomplete) {
    return { percent: null, atLeast: false };
  }
  const uom = series?.uom;
  if (uom != null && uom !== 'wmoUnit:percent') {
    logger.warn('Unrecognised gridpoint unit; line omitted', { field, uom: uomForLog(series) });
    return { percent: null, atLeast: false };
  }
  let bad = incomplete;
  let max: number | null = null;
  for (const value of values) {
    const chance = finiteOrNull(value);
    if (chance === null || chance < 0 || chance > 100) {
      bad = true;
    } else if (max === null || chance > max) {
      max = chance;
    }
  }
  if (!bad) {
    return { percent: max, atLeast: false };
  }
  logger.warn(NOT_USABLE, { field, uom: uomForLog(series) });
  return max === null || max === 0 ? { percent: null, atLeast: false } : { percent: max, atLeast: max < 100 };
}

export interface LightningLevels {
  /** The largest level from 0 to 5, or null when there is none. */
  highest: number | null;
  /** True when a level 6 is there. It means dry lightning, not "more than 5". */
  dry: boolean;
  /** True when a value is there that is not a whole number from 0 to 6, or whose time cannot be read, or when the series was cut. */
  unreadable: boolean;
}

/**
 * The NWS lightning activity levels among intervals overlapping [fromMs, toMs]. The scale has its
 * own meaning: 1 is "no thunderstorms". A level has no unit, so none is checked. A bad level does
 * not hide the readable ones, and warns once, with no value. Never throws.
 */
export function lightningLevelsOverlapping(
  series: SeriesLike | undefined,
  fromMs: number,
  toMs: number,
  maxEntries: number = GRIDPOINT_MAX_ENTRIES
): LightningLevels {
  const { values, incomplete } = publishedOverlapping(series, fromMs, toMs, maxEntries);
  const levels: LightningLevels = { highest: null, dry: false, unreadable: incomplete };
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 6) {
      levels.unreadable = true;
    } else if (value === 6) {
      levels.dry = true;
    } else if (levels.highest === null || value > levels.highest) {
      levels.highest = value;
    }
  }
  if (levels.unreadable) {
    logger.warn(NOT_USABLE, {
      field: 'lightningActivityLevel',
      uom: uomForLog(series)
    });
  }
  return levels;
}

/** The total of accumulationInWindow alone. */
export function accumulationInWindowMm(
  series: SeriesLike | undefined,
  fromMs: number,
  toMs: number,
  maxEntries: number = GRIDPOINT_MAX_ENTRIES
): number | null {
  return accumulationInWindow(series, fromMs, toMs, maxEntries).totalMm;
}

/**
 * `totalMm` is the sum of an accumulation series over [fromMs, toMs]: each
 * interval adds its value times the share of its length inside the window. An
 * entry with an unreadable validTime or a non-finite value is skipped and the
 * rest still counts, so a gap does not hide a storm. 0 when nothing counts, null
 * only when the total is not finite.
 *
 * `reachMs` is where the series ends: the latest end of an entry that can count,
 * inside the window or not, or null when there is none. A 0 counts, because it is
 * a forecast of nothing; a null is no forecast. Many offices publish snow and ice
 * for about three days, so a caller that prints the total with dates needs it.
 *
 * The unit is the caller's check. Never throws.
 */
export function accumulationInWindow(
  series: SeriesLike | undefined,
  fromMs: number,
  toMs: number,
  maxEntries: number = GRIDPOINT_MAX_ENTRIES
): { totalMm: number | null; reachMs: number | null } {
  let total = 0;
  let reachMs: number | null = null;
  for (const entry of boundedValues(series, maxEntries)) {
    const interval = parseValidTime(entry.validTime);
    const value = finiteOrNull(entry.value);
    if (!interval || value === null) {
      continue;
    }
    reachMs = Math.max(reachMs ?? interval.endMs, interval.endMs);
    const shared = Math.min(interval.endMs, toMs) - Math.max(interval.startMs, fromMs);
    if (shared > 0) {
      // Divide first: an interval wholly inside adds exactly its value.
      total += value * (shared / (interval.endMs - interval.startMs));
    }
  }
  return { totalMm: finiteOrNull(total), reachMs };
}

/**
 * True when the series holds at least one finite value and every finite value
 * is 0. Entries are read through the same bounded walk as valueAt; validTime
 * is not parsed (the question is about the whole series, not an instant).
 * Non-finite values (null, NaN) are skipped, not counted as zero.
 */
export function isAllZero(
  series: SeriesLike | undefined,
  maxEntries: number = GRIDPOINT_MAX_ENTRIES
): boolean {
  let sawFinite = false;
  for (const entry of boundedValues(series, maxEntries)) {
    const v = finiteOrNull(entry.value);
    if (v === null) {
      continue;
    }
    if (v !== 0) {
      return false;
    }
    sawFinite = true;
  }
  return sawFinite;
}

/**
 * Convert a current NWS gridpoint value from its published unit to the
 * display unit. A null value (no interval contains now) stays null with no
 * warn: an absent or stale series is not a unit problem. A value in any unit
 * other than the expected one, including none, is null, so the line is left
 * out rather than printed under a guessed unit; that case warns once.
 */
export function gridpointToDisplayUnit(
  field: string,
  uom: string | undefined,
  value: number | null,
  expectedUom: string,
  convert: (v: number) => number
): number | null {
  if (value === null) {
    return null;
  }
  if (uom !== expectedUom) {
    logger.warn('Unrecognised gridpoint unit; line omitted', { field, uom: uom ?? null });
    return null;
  }
  return convert(value);
}

/**
 * Read one series at many instants. The series is bounded once, each validTime
 * is parsed once, and the unit is checked once: a wrong or missing `uom` gives
 * all null with a single warn, however many instants. An absent or empty series
 * gives all null with no warn. For each instant the first containing interval
 * decides (start inclusive, end exclusive). A value is read through
 * finiteOrNull, then convert; 0 is a reading and is kept. The result has the
 * same length as instantsMs.
 */
export function sampleGridpointHourly(
  series: { uom?: string; values?: ReadonlyArray<{ validTime?: unknown; value?: unknown }> } | undefined,
  field: string,
  expectedUom: string,
  convert: (v: number) => number,
  instantsMs: readonly number[],
  maxEntries: number = GRIDPOINT_MAX_ENTRIES
): (number | null)[] {
  const out: (number | null)[] = instantsMs.map(() => null);
  const values = series?.values;
  if (!values || values.length === 0) {
    return out;
  }
  if (series?.uom !== expectedUom) {
    logger.warn('Unrecognised gridpoint unit; line omitted', { field, uom: series?.uom ?? null });
    return out;
  }
  const intervals: { interval: GridpointInterval; value: unknown }[] = [];
  for (const entry of boundedValues(series, maxEntries)) {
    const interval = parseValidTime(entry.validTime);
    if (interval) {
      intervals.push({ interval, value: entry.value });
    }
  }
  return instantsMs.map((t) => {
    for (const { interval, value } of intervals) {
      if (interval.startMs <= t && t < interval.endMs) {
        const v = finiteOrNull(value);
        return v === null ? null : convert(v);
      }
    }
    return null;
  });
}

/**
 * Allocate a liquid-precipitation (QPF) series to forecast periods by overlap.
 * Each interval's value is spread evenly over its length, so a period gets the
 * share of every interval it overlaps. A period is null unless the overlapping
 * intervals cover it end to end with no gap and no overlap, and every one has
 * a finite value >= 0. 0 is a reading (dry), never "not forecast". Absent,
 * empty or non-array values, a unit other than `wmoUnit:mm` (one warn), and a
 * series over maxEntries (the cap warn; a trim could hide an overlapping
 * interval) give all null. Total: never throws. Same length as periods.
 */
export function allocatePeriodPrecipitationMm(
  series: { uom?: unknown; values?: unknown } | undefined,
  periods: ReadonlyArray<{ startTime?: unknown; endTime?: unknown }>,
  maxEntries: number = GRIDPOINT_MAX_ENTRIES
): (number | null)[] {
  if (!Array.isArray(periods)) {
    return [];
  }
  const out: (number | null)[] = periods.map(() => null);
  const values = series?.values;
  if (!Array.isArray(values) || values.length === 0) {
    return out;
  }
  if (series?.uom !== 'wmoUnit:mm') {
    logger.warn('Unrecognised gridpoint unit; line omitted', {
      field: 'quantitativePrecipitation',
      uom: typeof series?.uom === 'string' ? series.uom : null
    });
    return out;
  }
  if (values.length > maxEntries) {
    logger.warn('Gridpoint series exceeds max entries', {
      length: values.length,
      maxEntries,
      securityEvent: true
    });
    return out;
  }
  const intervals: { startMs: number; endMs: number; value: unknown }[] = [];
  for (const entry of usableEntries(values)) {
    const interval = parseValidTime(entry.validTime);
    if (interval) {
      intervals.push({ ...interval, value: entry.value });
    }
  }
  return periods.map((period) => {
    if (typeof period !== 'object' || period === null) {
      return null;
    }
    const startMs = zonedInstantMs(period.startTime);
    const endMs = zonedInstantMs(period.endTime);
    if (startMs === null || endMs === null || !(endMs > startMs)) {
      return null;
    }
    const overlap = intervals
      .filter((iv) => iv.endMs > startMs && iv.startMs < endMs)
      .sort((a, b) => a.startMs - b.startMs);
    const first = overlap[0];
    const last = overlap[overlap.length - 1];
    if (!first || !last || first.startMs > startMs || last.endMs < endMs) {
      return null;
    }
    let total = 0;
    for (let i = 0; i < overlap.length; i++) {
      const iv = overlap[i] as (typeof overlap)[number];
      const prev = overlap[i - 1];
      if (prev && iv.startMs !== prev.endMs) {
        return null;
      }
      const v = finiteOrNull(iv.value);
      if (v === null || v < 0) {
        return null;
      }
      const shared = Math.min(iv.endMs, endMs) - Math.max(iv.startMs, startMs);
      total += (v * shared) / (iv.endMs - iv.startMs);
    }
    return finiteOrNull(total);
  });
}

/** A period boundary: a string with its own zone that parses to a finite instant, else null. */
function zonedInstantMs(t: unknown): number | null {
  if (typeof t !== 'string' || !ZONED_START_RE.test(t)) {
    return null;
  }
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? ms : null;
}
