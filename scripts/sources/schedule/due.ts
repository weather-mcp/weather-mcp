import type { SourceProductId } from '../../../src/sources/schema.js';
import { formatAge, formatTime } from '../history/render.js';
import type { HistoryState } from '../history/schema.js';

/** Which products a scheduled run checks, and the windows in which none was checked. Pure. */

export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Half the hourly step, so a schedule that runs a few minutes early does not skip a product for an hour. */
export const DUE_SLACK_MS = 30 * 60 * 1000;
/** A gap longer than the interval plus this is a missed window. */
export const MISSED_GRACE_MS = 60 * 60 * 1000;
/** The summary lists windows that ended this recently, or are open. */
export const MISSED_SHOWN_MS = 14 * 24 * 60 * 60 * 1000;
export const MISSED_SHOWN_MAX = 50;

export type IntervalOverrides = Partial<Record<SourceProductId, number>>;

/** By product ID. Ships empty. */
export const INTERVAL_OVERRIDES: IntervalOverrides = {};

export interface MissedWindow {
  readonly product: SourceProductId;
  /** The last result before the gap. */
  readonly from: string;
  /** The first result after it, or null while it is open. */
  readonly to: string | null;
}

export function intervalFor(product: SourceProductId, overrides: IntervalOverrides): number {
  const own = Object.prototype.hasOwnProperty.call(overrides, product) ? overrides[product] : undefined;
  return own ?? CHECK_INTERVAL_MS;
}

/** Stored times are UTC instants with `Z`, so `Date.parse` reads them as instants. */
const msOf = (time: string): number => Date.parse(time);

/** The newest `lastRunAt` over every series of the product. */
function lastRunMs(state: HistoryState, product: SourceProductId): number | null {
  let newest: number | null = null;
  for (const series of state.series) {
    if (series.product !== product) continue;
    const ms = msOf(series.lastRunAt);
    if (newest === null || ms > newest) newest = ms;
  }
  return newest;
}

/** In the order of `products`. */
export function dueProducts(
  state: HistoryState,
  products: readonly SourceProductId[],
  nowMs: number,
  overrides: IntervalOverrides = INTERVAL_OVERRIDES
): SourceProductId[] {
  return products.filter(product => {
    const last = lastRunMs(state, product);
    if (last === null) return true;
    const age = nowMs - last;
    return age >= 0 && age >= intervalFor(product, overrides) - DUE_SLACK_MS;
  });
}

/** Per product in the order of `products`, then old to new. */
export function missedWindows(
  state: HistoryState,
  products: readonly SourceProductId[],
  nowMs: number,
  overrides: IntervalOverrides = INTERVAL_OVERRIDES
): MissedWindow[] {
  const windows: MissedWindow[] = [];
  for (const product of products) {
    const limit = intervalFor(product, overrides) + MISSED_GRACE_MS;
    const times = state.series
      .filter(series => series.product === product)
      .flatMap(series => series.results.map(result => result.at))
      .sort((a, b) => msOf(a) - msOf(b));
    times.forEach((time, index) => {
      const next = times[index + 1];
      if (next !== undefined && msOf(next) - msOf(time) > limit) windows.push({ product, from: time, to: next });
    });
    const newest = times[times.length - 1];
    if (newest !== undefined && nowMs - msOf(newest) > limit) windows.push({ product, from: newest, to: null });
  }
  return windows;
}

const endMs = (window: MissedWindow, nowMs: number): number => (window.to === null ? nowMs : msOf(window.to));

function windowLine(window: MissedWindow, nowMs: number): string {
  const product = `\`${window.product}\``;
  if (window.to === null) {
    return `- ${product}: no result since ${formatTime(window.from)}, ${formatAge(nowMs - msOf(window.from))} ago.`;
  }
  const length = formatAge(msOf(window.to) - msOf(window.from));
  return `- ${product}: no result from ${formatTime(window.from)} to ${formatTime(window.to)} (${length}).`;
}

/** The windows that ended in the last 14 days or are open, newest first. */
export function renderMissed(windows: readonly MissedWindow[], nowMs: number): string {
  const shown = windows
    .filter(window => window.to === null || nowMs - msOf(window.to) <= MISSED_SHOWN_MS)
    .sort((a, b) => endMs(b, nowMs) - endMs(a, nowMs) || msOf(b.from) - msOf(a.from));
  const lines = shown.slice(0, MISSED_SHOWN_MAX).map(window => windowLine(window, nowMs));
  if (shown.length > MISSED_SHOWN_MAX) lines.push(`- and ${shown.length - MISSED_SHOWN_MAX} more`);
  return `## Missed check windows\n\n${lines.length === 0 ? 'None.' : lines.join('\n')}\n`;
}
