/**
 * Offline proof that the modelled tide live guards (tests/helpers/modelledTideGuard.ts) see what their
 * headers claim: a half-hour or whole-hour change in what Open-Meteo's hourly stamp means, a listed
 * window with no official partner inside the stated two-hour band, and a change to the printed bounds
 * (by mutation of `tideWindowBounds`, which the `windowDistanceMs` rows pin). The guard's window
 * selection is locked to the rendered rows of `formatModelledSection` (codex-M2), and the La Jolla
 * verdict thresholds are pinned at and 1 ms past each limit (codex-m1).
 *
 * Every boundary row is built from literals, never from the exported constants (G160); each constant is
 * pinned to its literal once.
 */

import { describe, expect, it } from 'vitest';
import {
  findTideExtrema,
  formatModelledSection,
  tideWindowBounds,
  type SeaLevelSeries,
  type TideExtremum,
} from '../../src/utils/modelledTide.js';
import {
  STAMP_CHECK_LEAD_MARGIN_MS,
  STAMP_CHECK_TAIL_MARGIN_MS,
  STAMP_TOLERANCE_MS,
  STATED_BAND_MS,
  VERTEX_OFFSET_BAND_MIN,
  extremumVertexMs,
  median,
  stampSemanticsCheck,
  statedBandCheck,
  windowDistanceMs,
  type OfficialEvent,
} from '../helpers/modelledTideGuard.js';

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 10, 0, 0);
/** Hours from T0 of the first continuous-curve high. */
const PHASE_H = 2.3;
/** M2 period in hours. */
const PERIOD_H = 12.42;
/** The fixture's official − true extremum lag: 30 min, La Jolla's measured median. */
const OFFICIAL_LAG_MS = 1_800_000;
const N = 56;

function seriesOf(heights: (number | null)[], start = T0): SeaLevelSeries {
  return { stamps: heights.map((_, i) => start + i * HOUR), heights };
}

/** 56 hourly samples of 0.5 cos(2π (t − φ) / 12.42 h). */
function cosineSeries(): SeaLevelSeries {
  const heights = Array.from({ length: N }, (_, i) => 0.5 * Math.cos((2 * Math.PI * (i - PHASE_H)) / PERIOD_H));
  return seriesOf(heights);
}

/** Every continuous-curve extremum from 24 h before the series to 24 h after it, + 30 min. */
function officialEvents(): OfficialEvent[] {
  const out: OfficialEvent[] = [];
  for (let k = -6; k <= 16; k++) {
    const tH = PHASE_H + (k * PERIOD_H) / 2;
    if (tH < -24 || tH > N - 1 + 24) continue;
    out.push({ timeMs: Math.round(T0 + tH * HOUR + OFFICIAL_LAG_MS), kind: k % 2 === 0 ? 'H' : 'L' });
  }
  return out;
}

/** Every stamp moved by Δ, heights and official events unchanged: the stamp now means something else. */
function relabel(s: SeaLevelSeries, deltaMs: number): SeaLevelSeries {
  return { stamps: s.stamps.map((t) => t + deltaMs), heights: s.heights };
}

function single(startMs: number, kind: 'high' | 'low' = 'high'): TideExtremum {
  return { kind, startMs, endMs: startMs, height: 1 };
}

describe('constants (pinned to literals, G160)', () => {
  it('holds the planned values', () => {
    expect(STAMP_TOLERANCE_MS).toBe(1_800_000);
    expect(STATED_BAND_MS).toBe(7_200_000);
    expect(VERTEX_OFFSET_BAND_MIN).toEqual({ min: 15, max: 45 });
    expect(STAMP_CHECK_LEAD_MARGIN_MS).toBe(9_000_000);
    expect(STAMP_CHECK_TAIL_MARGIN_MS).toBe(3_600_000);
  });
});

describe('tideWindowBounds (the render and the guards share it)', () => {
  it('a single-sample extremum is [s, s + 1 h]', () => {
    expect(tideWindowBounds(single(T0))).toEqual({ startMs: T0, endMs: T0 + 3_600_000 });
  });

  it('a two-sample plateau is [s, s + 2 h]', () => {
    const e: TideExtremum = { kind: 'high', startMs: T0, endMs: T0 + 3_600_000, height: 1 };
    expect(tideWindowBounds(e)).toEqual({ startMs: T0, endMs: T0 + 7_200_000 });
  });
});

describe('windowDistanceMs boundary rows (literals)', () => {
  const e = single(T0);
  it.each([
    ['at the start', T0, 0],
    ['inside', T0 + 1_800_000, 0],
    ['at the end', T0 + 3_600_000, 0],
    ['30 min before the start', T0 - 1_800_000, 1_800_000],
    ['30 min past the end', T0 + 3_600_000 + 1_800_000, 1_800_000],
    ['31 min past the end', T0 + 3_600_000 + 1_860_000, 1_860_000],
  ])('%s', (_label, t, expected) => {
    expect(windowDistanceMs(e, t)).toBe(expected);
  });
});

describe('extremumVertexMs', () => {
  it('symmetric neighbours give the stamp', () => {
    const s = seriesOf([0, 1, 0]);
    expect(extremumVertexMs(s, single(T0 + 3_600_000))).toBe(T0 + 3_600_000);
  });

  it('a sampled parabola gives its vertex: −(t − 0.3 h)² → stamp + 1_080_000 ms', () => {
    // t = −1, 0, +1 h about the middle stamp.
    const s = seriesOf([-1.69, -0.09, -0.49]);
    const v = extremumVertexMs(s, single(T0 + 3_600_000));
    expect(v).toBeDefined();
    expect(Math.round(v as number)).toBe(T0 + 3_600_000 + 1_080_000);
  });

  it('a two-sample plateau with symmetric neighbours gives the midpoint', () => {
    const s = seriesOf([0, 1, 1, 0]);
    const e: TideExtremum = { kind: 'high', startMs: T0 + 3_600_000, endMs: T0 + 7_200_000, height: 1 };
    expect(extremumVertexMs(s, e)).toBe(T0 + 5_400_000);
  });

  it('a missing neighbour gives undefined', () => {
    expect(extremumVertexMs(seriesOf([1, 0]), single(T0))).toBeUndefined();
    expect(extremumVertexMs(seriesOf([null, 1, 0]), single(T0 + 3_600_000))).toBeUndefined();
  });
});

describe('median', () => {
  it('odd count: the middle', () => {
    expect(median([3, 1, 2])).toBe(2);
  });
  it('even count: the mean of the two middles', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
  it('empty: undefined', () => {
    expect(median([])).toBeUndefined();
  });
});

describe('stampSemanticsCheck and statedBandCheck on the unshifted fixture', () => {
  const s = cosineSeries();
  const official = officialEvents();
  const nowMs = T0 + 3_600_000;

  it('passes both La Jolla checks with a median near 30 min', () => {
    const r = stampSemanticsCheck(s, official);
    expect(r.highs).toBeGreaterThanOrEqual(1);
    expect(r.lows).toBeGreaterThanOrEqual(1);
    expect(r.distanceFailures).toEqual([]);
    expect(r.medianVertexOffsetMin).toBeGreaterThanOrEqual(25);
    expect(r.medianVertexOffsetMin).toBeLessThanOrEqual(35);
    expect(r.medianInBand).toBe(true);
    // Non-vacuity: a pair whose official event is less than 30 min after its window start, so the
    // +60 relabel below can fail on distance.
    expect(r.pairs.some((p) => p.official.timeMs - p.window.startMs < 1_800_000)).toBe(true);
  });

  it('passes the Honolulu check, with a listed window starting within 2 h of now', () => {
    const r = statedBandCheck(s, official, nowMs);
    expect(r.nowInSeries).toBe(true);
    expect(r.smallRange).toBe(false);
    expect(r.failures).toEqual([]);
    expect(r.windows.length).toBeGreaterThan(0);
    expect(r.windows.some((w) => w.window.startMs - nowMs <= 7_200_000)).toBe(true);
  });
});

describe('stamp relabels', () => {
  const official = officialEvents();

  it('+30 min: no distance failure (the gap the band closes), median out of band (≈ 0)', () => {
    const r = stampSemanticsCheck(relabel(cosineSeries(), 1_800_000), official);
    expect(r.pairs.length).toBeGreaterThan(0);
    expect(r.distanceFailures).toEqual([]);
    expect(r.medianInBand).toBe(false);
    expect(Math.abs(r.medianVertexOffsetMin as number)).toBeLessThan(5);
  });

  it('+60 min: median out of band (≈ −30) and at least one distance failure', () => {
    const r = stampSemanticsCheck(relabel(cosineSeries(), 3_600_000), official);
    expect(r.medianInBand).toBe(false);
    expect(r.medianVertexOffsetMin as number).toBeLessThan(-25);
    expect(r.medianVertexOffsetMin as number).toBeGreaterThan(-35);
    expect(r.distanceFailures.length).toBeGreaterThan(0);
    expect(r.distanceFailures.every((f) => f.reason === 'over-tolerance')).toBe(true);
    expect(r.distanceFailures[0]?.message).toMatch(/official (high|low) at \d{4}-.*Z is \d+ min from/);
  });
});

describe('stampSemanticsCheck edge rule (codex-R2): an edge-clipped plateau is no distance failure', () => {
  it('a tail plateau of two equal samples: its official event is outside the compared span', () => {
    const s = seriesOf([0.0, 0.3, 0.5, 0.3, 0.0, -0.3, -0.5, -0.3, 0.0, 0.3, 0.6, 0.6]);
    const official: OfficialEvent[] = [
      { timeMs: T0 + 9_000_000, kind: 'H' }, // 2.5 h: the interior high at index 2
      { timeMs: T0 + 23_400_000, kind: 'L' }, // 6.5 h: the interior low at index 6
      { timeMs: T0 + 36_000_000, kind: 'H' }, // 10 h: the clipped plateau's first stamp
    ];
    // Undetectable: findTideExtrema reports only the interior pair.
    expect(findTideExtrema(s).map((e) => e.startMs)).toEqual([T0 + 7_200_000, T0 + 21_600_000]);
    // The clipped event would pair 7 h from the interior high: a red for an edge reason.
    expect(windowDistanceMs(findTideExtrema(s)[0] as TideExtremum, T0 + 36_000_000)).toBeGreaterThan(1_800_000);

    const r = stampSemanticsCheck(s, official);
    // Tail margin from the plateau's innermost stamp (10 h) − 1 h; lead from the first stamp + 2.5 h.
    expect(r.span).toEqual({ fromMs: T0 + 9_000_000, toMs: T0 + 32_400_000 });
    expect(r.pairs.map((p) => p.official.timeMs)).toEqual([T0 + 9_000_000, T0 + 23_400_000]);
    expect(r.distanceFailures).toEqual([]);
  });

  it('a lead plateau of two equal samples: its official event is outside the compared span', () => {
    const s = seriesOf([0.6, 0.6, 0.3, 0.0, -0.3, -0.5, -0.3, 0.0, 0.3, 0.5, 0.3, 0.0]);
    const official: OfficialEvent[] = [
      { timeMs: T0 + 10_800_000, kind: 'H' }, // 3 h: the clipped plateau's partner, past a bare first + 2.5 h
      { timeMs: T0 + 19_800_000, kind: 'L' }, // 5.5 h: the low at index 5
      { timeMs: T0 + 34_200_000, kind: 'H' }, // 9.5 h: the high at index 9
    ];
    const r = stampSemanticsCheck(s, official);
    expect(r.span).toEqual({ fromMs: T0 + 12_600_000, toMs: T0 + 36_000_000 });
    expect(r.pairs.map((p) => p.official.timeMs)).toEqual([T0 + 19_800_000, T0 + 34_200_000]);
    expect(r.distanceFailures).toEqual([]);
  });

  it('with no edge run the span is first + 2.5 h … last − 1 h', () => {
    const r = stampSemanticsCheck(cosineSeries(), []);
    expect(r.span).toEqual({ fromMs: T0 + 9_000_000, toMs: T0 + 55 * 3_600_000 - 3_600_000 });
  });

  it('an official event with no same-kind window is a distance failure', () => {
    // One high at index 2, monotone after it: no low anywhere. Span T0 + 2.5 h … T0 + 7 h.
    const s = seriesOf([0, 0.2, 1, 0.8, 0.6, 0.4, 0.2, 0, -0.2]);
    const r = stampSemanticsCheck(s, [{ timeMs: T0 + 18_000_000, kind: 'L' }]);
    expect(r.lows).toBe(1);
    expect(r.distanceFailures.map((f) => f.reason)).toEqual(['no-same-kind-window']);
  });
});

describe('statedBandCheck: every listed window', () => {
  const s = cosineSeries();
  const official = officialEvents();
  const nowMs = T0 + 3_600_000;

  it('a listed window with no same-kind event within 120 min fails, naming that window', () => {
    const before = statedBandCheck(s, official, nowMs);
    const firstListed = before.windows[0];
    expect(firstListed).toBeDefined();
    const w = (firstListed as { window: TideExtremum }).window;
    // It starts within 2 h of now (the case the old edge margin hid).
    expect(w.startMs).toBe(T0 + 7_200_000);
    const kind = w.kind === 'high' ? 'H' : 'L';
    const pruned = official.filter((o) => !(o.kind === kind && windowDistanceMs(w, o.timeMs) <= 7_200_000));
    expect(pruned.length).toBe(official.length - 1);

    const r = statedBandCheck(s, pruned, nowMs);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]?.reason).toBe('over-band');
    expect(r.failures[0]?.windowIso).toBe(
      `${new Date(T0 + 7_200_000).toISOString()}..${new Date(T0 + 10_800_000).toISOString()}`
    );
  });

  it('a window that starts before now and ends after it is listed', () => {
    const r = statedBandCheck(s, official, T0 + 9_000_000);
    expect(r.windows[0]?.window.startMs).toBe(T0 + 7_200_000);
  });

  it('120-min boundary (literals): exactly 7_200_000 ms passes, 7_260_000 fails', () => {
    // One high at index 5: window [T0 + 5 h, T0 + 6 h]. Incomplete 48 h window, so it lists.
    const bump = seriesOf([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    const at = (t: number): OfficialEvent[] => [{ timeMs: t, kind: 'H' }];
    expect(statedBandCheck(bump, at(T0 + 21_600_000 + 7_200_000), T0).failures).toEqual([]);
    expect(statedBandCheck(bump, at(T0 + 18_000_000 - 7_200_000), T0).failures).toEqual([]);
    const late = statedBandCheck(bump, at(T0 + 21_600_000 + 7_260_000), T0);
    expect(late.failures.map((f) => [f.reason, f.distanceMin])).toEqual([['over-band', 121]]);
  });

  it('a listed window with no same-kind event at all fails', () => {
    const bump = seriesOf([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    const r = statedBandCheck(bump, [{ timeMs: T0 + 18_000_000, kind: 'L' }], T0);
    expect(r.failures.map((f) => f.reason)).toEqual(['no-same-kind-event']);
  });

  it('now outside the series lists nothing and says so', () => {
    const r = statedBandCheck(s, official, T0 - 1);
    expect(r).toMatchObject({ nowInSeries: false, windows: [], failures: [] });
  });
});

describe('statedBandCheck small-range branch (codex-R1): mirrors the render', () => {
  // The render's lock (tests/unit/modelled-tide.test.ts "small range seam"): 52 samples, now = T0 + 1 h.
  const heightsFor = (range: number): number[] => [0, 0, range, ...new Array<number>(49).fill(0)];
  const nearHigh: OfficialEvent[] = [{ timeMs: T0 + 9_000_000, kind: 'H' }];

  it('a complete window with a display range of 0.19 m lists no window and has no failure', () => {
    for (const official of [nearHigh, []]) {
      const r = statedBandCheck(seriesOf(heightsFor(0.194)), official, T0 + 3_600_000);
      expect(r).toMatchObject({ nowInSeries: true, smallRange: true, smallRangeM: 0.19, windows: [], failures: [] });
    }
  });

  it('0.204 m lists the high', () => {
    const r = statedBandCheck(seriesOf(heightsFor(0.204)), nearHigh, T0 + 3_600_000);
    expect(r.smallRange).toBe(false);
    expect(r.windows.map((w) => w.window.startMs)).toEqual([T0 + 7_200_000]);
    expect(r.failures).toEqual([]);
  });
});

describe('stampSemanticsCheck verdict thresholds (literals, G160; codex-m1)', () => {
  // Symmetric peaks (0, 1, 0), so each high's vertex is its stamp exactly: highs at 3 h, 7 h and 11 h,
  // lows between them. Compared span T0 + 2.5 h … T0 + 13 h. The official input is whole milliseconds,
  // so the smallest representable step is 1 ms: 1/60_000 min of vertex offset.
  const s = seriesOf([0, -1, 0, 1, 0, -1, 0, 1, 0, -1, 0, 1, 0, -1, 0]);
  const H3 = T0 + 10_800_000;
  const H7 = T0 + 25_200_000;
  const H11 = T0 + 39_600_000;
  const highs = (offsets: [number, number, number]): OfficialEvent[] =>
    [H3, H7, H11].map((h, k) => ({ timeMs: h + offsets[k], kind: 'H' }));

  it('the fixture has three highs whose vertex is the stamp', () => {
    expect(findTideExtrema(s).filter((e) => e.kind === 'high').map((e) => e.startMs)).toEqual([H3, H7, H11]);
    expect(stampSemanticsCheck(s, []).span).toEqual({ fromMs: T0 + 9_000_000, toMs: T0 + 46_800_000 });
  });

  // Two pairs at +30 min (inside their windows) hold the median at 30; the third is the distance probe.
  it.each([
    ['exactly 30 min past the end: no distance failure', 3_600_000 + 1_800_000, 0],
    ['30 min + 1 ms past the end: one distance failure', 3_600_000 + 1_800_001, 1],
    ['exactly 30 min before the start: no distance failure', -1_800_000, 0],
    ['30 min + 1 ms before the start: one distance failure', -1_800_001, 1],
  ])('%s', (_label, third, failures) => {
    const r = stampSemanticsCheck(s, highs([1_800_000, 1_800_000, third]));
    expect(r.pairs).toHaveLength(3);
    expect(r.medianVertexOffsetMin).toBe(30);
    expect(r.medianInBand).toBe(true);
    expect(r.distanceFailures.map((f) => f.reason)).toEqual(failures === 0 ? [] : ['over-tolerance']);
  });

  // Every pair at the same offset, inside its window: no distance failure, the median is the offset.
  it.each([
    ['median exactly 15 min is in band', 900_000, true],
    ['median 15 min − 1 ms is out of band', 899_999, false],
    ['median exactly 45 min is in band', 2_700_000, true],
    ['median 45 min + 1 ms is out of band', 2_700_001, false],
  ])('%s', (_label, offsetMs, inBand) => {
    const r = stampSemanticsCheck(s, highs([offsetMs, offsetMs, offsetMs]));
    expect(r.pairs).toHaveLength(3);
    expect(r.distanceFailures).toEqual([]);
    expect(r.medianVertexOffsetMin).toBe(offsetMs / 60_000);
    expect(r.medianInBand).toBe(inBand);
  });

  it('−30 min relabel: median out of band on the upper side (≈ 60)', () => {
    const r = stampSemanticsCheck(relabel(cosineSeries(), -1_800_000), officialEvents());
    expect(r.pairs.length).toBeGreaterThan(0);
    expect(r.medianInBand).toBe(false);
    expect(r.medianVertexOffsetMin as number).toBeGreaterThan(55);
    expect(r.medianVertexOffsetMin as number).toBeLessThan(65);
  });
});

describe('statedBandCheck lists exactly the rows formatModelledSection prints (codex-M2)', () => {
  // The guard's listedWindows is a hand copy of the private tidePart; these rows lock the two together
  // by rendering the same series at the same nowMs and comparing the printed High/Low rows.
  const renderedRows = (series: SeaLevelSeries, nowMs: number): string[] => {
    const text = formatModelledSection({ tide: series, suppressTideList: false }, nowMs, 'UTC');
    return [...text.matchAll(/^- (High|Low): /gm)].map((m) => m[1] as string);
  };
  const guardRows = (series: SeaLevelSeries, nowMs: number): string[] =>
    statedBandCheck(series, [], nowMs).windows.map((w) => (w.window.kind === 'high' ? 'High' : 'Low'));
  /** 60 zero samples from T0 with the given index → height overrides. */
  const spiky = (overrides: Record<number, number>): SeaLevelSeries =>
    seriesOf(Array.from({ length: 60 }, (_, i) => overrides[i] ?? 0));
  const NOW = T0 + 14_400_000; // T0 + 4 h: the horizon is T0 + 52 h

  it.each([
    ['a high starting exactly at now + 48 h is listed', spiky({ 10: -1, 52: 1 }), NOW, ['Low', 'High']],
    ['a high starting at now + 49 h is not listed', spiky({ 10: -1, 53: 1 }), NOW, ['Low']],
    ['a high whose window ends exactly at now is not listed', spiky({ 3: 1, 10: -1 }), NOW, ['Low']],
    ['a high whose window ends 1 ms after now is listed', spiky({ 3: 1, 10: -1 }), NOW - 1, ['High', 'Low']],
  ])('%s', (_label, series, nowMs, expected) => {
    expect(renderedRows(series, nowMs)).toEqual(expected);
    expect(guardRows(series, nowMs)).toEqual(expected);
  });

  // The render lock's small-range seam (tests/unit/modelled-tide.test.ts): 52 samples, now = T0 + 1 h.
  it.each([
    [0.19, true, []],
    [0.204, false, ['High']],
  ])('small-range edge: range %s m → small %s', (range, small, expected) => {
    const series = seriesOf([0, 0, range, ...new Array<number>(49).fill(0)]);
    const nowMs = T0 + 3_600_000;
    const text = formatModelledSection({ tide: series, suppressTideList: false }, nowMs, 'UTC');
    expect(text.includes('so highs and lows are not listed')).toBe(small);
    expect(statedBandCheck(series, [], nowMs).smallRange).toBe(small);
    expect(renderedRows(series, nowMs)).toEqual(expected);
    expect(guardRows(series, nowMs)).toEqual(expected);
  });
});
