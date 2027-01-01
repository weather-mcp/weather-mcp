/**
 * The modelled tide live guards' comparison logic (tests/live/marine-modelled-tide.test.ts), pure so its
 * sensitivity is proven offline in tests/unit/modelled-tide-guard.test.ts.
 *
 * No I/O and no clock (G67): `nowMs` is a parameter. Every window bound comes from the render's own
 * `tideWindowBounds`, so the guards and the printed hour windows move together.
 *
 * - `stampSemanticsCheck` (La Jolla): every official event inside the compared span has a same-kind
 *   window within `STAMP_TOLERANCE_MS`, and the median of official − modelled vertex lies in
 *   `VERTEX_OFFSET_BAND_MIN`. A red median means what Open-Meteo's hourly stamp means has moved.
 * - `statedBandCheck` (Honolulu): every window the section lists from `nowMs` has a same-kind
 *   official event within `STATED_BAND_MS`, the "about two hours" the copy states.
 */

import {
  findTideExtrema,
  MAX_TIDE_TURNS,
  SMALL_TIDE_RANGE_M,
  tideWindowBounds,
  type SeaLevelSeries,
  type TideExtremum,
} from '../../src/utils/modelledTide.js';
import { displayValue } from '../../src/utils/displayBanding.js';
import { TIDE_WINDOW_HOURS } from '../../src/utils/tides.js';

const HOUR_MS = 3_600_000;
const MIN_MS = 60_000;

/** The stamp-semantics bound. La Jolla's measured worst was 4 min outside on 2026-12-09. */
export const STAMP_TOLERANCE_MS = 30 * 60_000;
/**
 * The copy's "about two hours" in `src/utils/modelledTide.ts`. Must change together with that
 * sentence.
 */
export const STATED_BAND_MS = 120 * 60_000;
/**
 * Inclusive band for the median of official − modelled vertex, in minutes. The 2026-12-09/10 La Jolla
 * vertex measurement gave a median of 30-31 and single pairs of 16-38. A ±30 min change in what the stamp
 * means moves the median to about 0 or 60; a whole hour to about −30 or 90.
 */
export const VERTEX_OFFSET_BAND_MIN = { min: 15, max: 45 } as const;
/**
 * Leading edge margin of the La Jolla compared span. `findTideExtrema` cannot report an extremum at the
 * first stamp, and the distance check admits official − stamp of −30 … +90 min, so an official event
 * whose partner is the undetectable first sample can lie up to first + 90 min: one sample plus 90 min.
 */
export const STAMP_CHECK_LEAD_MARGIN_MS = 150 * 60_000;
/**
 * Trailing edge margin. A partner at the last (undetectable) stamp puts its official event at
 * ≥ last − 30 min, so one sample suffices.
 */
export const STAMP_CHECK_TAIL_MARGIN_MS = 60 * 60_000;

/** An official high or low (CO-OPS `TidePrediction` satisfies it). */
export interface OfficialEvent {
  timeMs: number;
  kind: 'H' | 'L';
}

export interface GuardFailure {
  reason: 'over-tolerance' | 'no-same-kind-window' | 'no-same-kind-event' | 'over-band';
  kind: 'high' | 'low';
  /** Set when an official event is involved. */
  officialIso?: string;
  /** `start..end` of the rendered window, when a window is involved. */
  windowIso?: string;
  /** Minutes outside the window, when a pair exists. */
  distanceMin?: number;
  /** One readable sentence with the ISO instants, for an `expect` message. */
  message: string;
}

export interface StampPair {
  official: OfficialEvent;
  window: TideExtremum;
  distanceMs: number;
  /** (official − modelled vertex) in minutes; undefined when the vertex cannot be computed. */
  vertexOffsetMin?: number;
}

export interface StampCheckResult {
  /** The compared span after the edge rule; undefined when the series has no detectable boundary. */
  span?: { fromMs: number; toMs: number };
  pairs: StampPair[];
  highs: number;
  lows: number;
  distanceFailures: GuardFailure[];
  medianVertexOffsetMin?: number;
  medianInBand: boolean;
}

export interface ListedWindow {
  window: TideExtremum;
  nearest?: OfficialEvent;
  distanceMs?: number;
}

export interface StatedBandResult {
  /** `first ≤ nowMs ≤ last`, the render's own precondition. */
  nowInSeries: boolean;
  /** True when the render would print the small-range line instead of a list. */
  smallRange: boolean;
  /** The display range the small-range line would print. */
  smallRangeM?: number;
  windows: ListedWindow[];
  failures: GuardFailure[];
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function windowIso(e: TideExtremum): string {
  const b = tideWindowBounds(e);
  return `${iso(b.startMs)}..${iso(b.endMs)}`;
}

function kindOf(o: OfficialEvent): 'high' | 'low' {
  return o.kind === 'H' ? 'high' : 'low';
}

function finite(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 0 inside the rendered window (both ends inclusive), else the distance to the nearer bound. */
export function windowDistanceMs(e: TideExtremum, tMs: number): number {
  const b = tideWindowBounds(e);
  if (tMs < b.startMs) return b.startMs - tMs;
  if (tMs > b.endMs) return tMs - b.endMs;
  return 0;
}

/**
 * The three-point parabolic vertex of an extremum, generalised to a plateau: the outer neighbours
 * `a` (before the run) and `c` (after it), the run height `b`, half-width `(j − i) / 2 + 1` samples
 * about the run's centre. For a single sample this is `.claude/scratch/tide-guard-sensitivity/offsets.mjs`'s
 * `dx = 0.5 (a − c) / (a − 2b + c)` hours. A zero denominator gives the centre. Undefined when an index or
 * a neighbour is missing or non-finite.
 */
export function extremumVertexMs(series: SeaLevelSeries, e: TideExtremum): number | undefined {
  const { stamps, heights } = series;
  const i = stamps.findIndex((s) => s === e.startMs);
  const j = stamps.findIndex((s) => s === e.endMs);
  if (i < 1 || j < i || j + 1 >= stamps.length) return undefined;
  const a = heights[i - 1];
  const b = heights[i];
  const c = heights[j + 1];
  const si = stamps[i];
  const sj = stamps[j];
  if (!finite(a) || !finite(b) || !finite(c) || si === undefined || sj === undefined) return undefined;
  const centre = (si + sj) / 2;
  const denom = a - 2 * b + c;
  if (denom === 0) return centre;
  const half = (j - i) / 2 + 1;
  return centre + half * 0.5 * ((a - c) / denom) * HOUR_MS;
}

/**
 * Conventional median: the mean of the two middles for an even count. `offsets.mjs` took the upper
 * middle; on the live sample size the difference is well inside the band's margin. Undefined when empty.
 */
export function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] as number;
  if (sorted.length % 2 === 1) return hi;
  return ((sorted[mid - 1] as number) + hi) / 2;
}

/**
 * The compared span of the La Jolla check (codex-R2). `rawExtrema` (`src/utils/modelledTide.ts`) reports
 * a run only with a finite, strictly different neighbour on each side of the whole run, so a run of
 * equal (or null-led) samples touching an edge is never reported, however long it is. Rule: each margin
 * is applied from the innermost stamp an undetectable edge run could occupy, not from the edge stamp.
 *
 * - Lead: `L` = the first index ≥ 1 with `heights[L − 1]` and `heights[L]` finite and different — the
 *   earliest index an extremum can start at. Everything before it can be an undetectable partner, so the
 *   span starts at `stamps[L − 1] + STAMP_CHECK_LEAD_MARGIN_MS`.
 * - Tail: `T` = the last index ≤ n − 2 with `heights[T]` and `heights[T + 1]` finite and different — the
 *   latest index an extremum can end at. The span ends at `stamps[T + 1] − STAMP_CHECK_TAIL_MARGIN_MS`.
 *
 * With no edge run (`L = 1`, `T = n − 2`) this is the fixed `first + 150 min … last − 60 min`. Undefined
 * when no such index exists: the series can report no extremum at all.
 */
function stampCheckSpan(series: SeaLevelSeries): { fromMs: number; toMs: number } | undefined {
  const { stamps, heights } = series;
  const n = Math.min(stamps.length, heights.length);
  const differs = (k: number): boolean => {
    const x = heights[k];
    const y = heights[k + 1];
    return finite(x) && finite(y) && x !== y;
  };
  let lead = -1;
  for (let k = 0; k < n - 1; k++) {
    if (differs(k)) {
      lead = k; // stamps[L − 1] with L = k + 1
      break;
    }
  }
  let tail = -1;
  for (let k = n - 2; k >= 0; k--) {
    if (differs(k)) {
      tail = k + 1; // stamps[T + 1]
      break;
    }
  }
  const from = stamps[lead];
  const to = stamps[tail];
  if (lead < 0 || tail < 0 || from === undefined || to === undefined) return undefined;
  return { fromMs: from + STAMP_CHECK_LEAD_MARGIN_MS, toMs: to - STAMP_CHECK_TAIL_MARGIN_MS };
}

/**
 * The La Jolla check. Each official event inside the compared span (see `stampCheckSpan`) is paired with
 * its nearest same-kind `findTideExtrema` window by `windowDistanceMs` (a tie keeps the earlier window).
 * A pair over `STAMP_TOLERANCE_MS`, or an event with no same-kind window, is a distance failure.
 */
export function stampSemanticsCheck(
  series: SeaLevelSeries,
  official: readonly OfficialEvent[]
): StampCheckResult {
  const span = stampCheckSpan(series);
  const empty: StampCheckResult = {
    pairs: [],
    highs: 0,
    lows: 0,
    distanceFailures: [],
    medianInBand: false,
  };
  if (span === undefined) return empty;
  const windows = findTideExtrema(series);
  const selected = official.filter((o) => o.timeMs >= span.fromMs && o.timeMs <= span.toMs);
  const pairs: StampPair[] = [];
  const distanceFailures: GuardFailure[] = [];
  for (const o of selected) {
    const kind = kindOf(o);
    let best: TideExtremum | undefined;
    let bestD = Infinity;
    for (const w of windows) {
      if (w.kind !== kind) continue;
      const d = windowDistanceMs(w, o.timeMs);
      if (d < bestD) {
        bestD = d;
        best = w;
      }
    }
    if (best === undefined) {
      distanceFailures.push({
        reason: 'no-same-kind-window',
        kind,
        officialIso: iso(o.timeMs),
        message: `official ${kind} at ${iso(o.timeMs)} has no modelled ${kind} window`,
      });
      continue;
    }
    const vertex = extremumVertexMs(series, best);
    const pair: StampPair = { official: o, window: best, distanceMs: bestD };
    if (vertex !== undefined) pair.vertexOffsetMin = (o.timeMs - vertex) / MIN_MS;
    pairs.push(pair);
    if (bestD > STAMP_TOLERANCE_MS) {
      const min = Math.round(bestD / MIN_MS);
      distanceFailures.push({
        reason: 'over-tolerance',
        kind,
        officialIso: iso(o.timeMs),
        windowIso: windowIso(best),
        distanceMin: min,
        message: `official ${kind} at ${iso(o.timeMs)} is ${min} min from the nearest modelled window ${windowIso(best)}`,
      });
    }
  }
  const offsets = pairs.flatMap((p) => (p.vertexOffsetMin === undefined ? [] : [p.vertexOffsetMin]));
  const med = median(offsets);
  const result: StampCheckResult = {
    span,
    pairs,
    highs: selected.filter((o) => o.kind === 'H').length,
    lows: selected.filter((o) => o.kind === 'L').length,
    distanceFailures,
    medianInBand: med !== undefined && med >= VERTEX_OFFSET_BAND_MIN.min && med <= VERTEX_OFFSET_BAND_MIN.max,
  };
  if (med !== undefined) result.medianVertexOffsetMin = med;
  return result;
}

/**
 * The windows `tidePart` lists (codex-R1). Replicates `tidePart` in `src/utils/modelledTide.ts`
 * (`:278-311`, the function is private): the `first ≤ nowMs ≤ last` precondition, the 48-hour sample
 * window, its completeness, the display range and the strict `SMALL_TIDE_RANGE_M` cutoff (a complete
 * window under it prints the small-range line and lists nothing), then the listing filter through
 * `tideWindowBounds`, and nothing listed over `MAX_TIDE_TURNS`. Keep it in step with that function: the codex-M2 rows in
 * `tests/unit/modelled-tide-guard.test.ts` render the same series through `formatModelledSection` and
 * fail when the two list different rows.
 */
function listedWindows(
  series: SeaLevelSeries,
  nowMs: number
): { nowInSeries: boolean; smallRange: boolean; smallRangeM?: number; listed: TideExtremum[] } {
  const { stamps, heights } = series;
  const first = stamps[0];
  const last = stamps[stamps.length - 1];
  if (first === undefined || last === undefined || nowMs < first || nowMs > last) {
    return { nowInSeries: false, smallRange: false, listed: [] };
  }
  const horizonMs = nowMs + TIDE_WINDOW_HOURS * HOUR_MS;
  const inWindow: number[] = [];
  let windowComplete = last >= horizonMs - HOUR_MS;
  stamps.forEach((s, i) => {
    if (s + HOUR_MS <= nowMs || s > horizonMs) return;
    const h = heights[i];
    if (h === null || h === undefined) {
      windowComplete = false;
      return;
    }
    inWindow.push(displayValue(h, 2));
  });
  if (inWindow.length === 0) return { nowInSeries: true, smallRange: false, listed: [] };
  const range = displayValue(Math.max(...inWindow) - Math.min(...inWindow), 2);
  if (windowComplete && range < SMALL_TIDE_RANGE_M) {
    return { nowInSeries: true, smallRange: true, smallRangeM: range, listed: [] };
  }
  const listed = findTideExtrema(series).filter((e) => {
    const b = tideWindowBounds(e);
    return b.endMs > nowMs && b.startMs <= horizonMs;
  });
  return { nowInSeries: true, smallRange: false, listed: listed.length > MAX_TIDE_TURNS ? [] : listed };
}

/**
 * The Honolulu check. Each window the section would list at `nowMs` is paired with its nearest
 * same-kind official event by `windowDistanceMs` (a tie keeps the earlier event). A window with no
 * same-kind event, or one over `STATED_BAND_MS`, is a failure. No edge margin: the caller's official
 * list spans the series with room on both sides. On the small-range line the section lists no window,
 * so neither does this check.
 */
export function statedBandCheck(
  series: SeaLevelSeries,
  official: readonly OfficialEvent[],
  nowMs: number
): StatedBandResult {
  const sel = listedWindows(series, nowMs);
  const windows: ListedWindow[] = [];
  const failures: GuardFailure[] = [];
  for (const w of sel.listed) {
    let best: OfficialEvent | undefined;
    let bestD = Infinity;
    for (const o of official) {
      if (kindOf(o) !== w.kind) continue;
      const d = windowDistanceMs(w, o.timeMs);
      if (d < bestD || (d === bestD && best !== undefined && o.timeMs < best.timeMs)) {
        bestD = d;
        best = o;
      }
    }
    if (best === undefined) {
      windows.push({ window: w });
      failures.push({
        reason: 'no-same-kind-event',
        kind: w.kind,
        windowIso: windowIso(w),
        message: `listed ${w.kind} window ${windowIso(w)} has no official ${w.kind}`,
      });
      continue;
    }
    windows.push({ window: w, nearest: best, distanceMs: bestD });
    if (bestD > STATED_BAND_MS) {
      const min = Math.round(bestD / MIN_MS);
      failures.push({
        reason: 'over-band',
        kind: w.kind,
        officialIso: iso(best.timeMs),
        windowIso: windowIso(w),
        distanceMin: min,
        message: `listed ${w.kind} window ${windowIso(w)} is ${min} min from the nearest official ${w.kind} at ${iso(best.timeMs)}`,
      });
    }
  }
  const result: StatedBandResult = {
    nowInSeries: sel.nowInSeries,
    smallRange: sel.smallRange,
    windows,
    failures,
  };
  if (sel.smallRangeM !== undefined) result.smallRangeM = sel.smallRangeM;
  return result;
}
