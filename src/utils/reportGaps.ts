/**
 * Long holes in a station's list of reports, so that missing hours do not read as quiet ones (pure, zero I/O).
 *
 * NOAA leaves out single hourly reports of nearly every station, and a station can send every 5 or 20 minutes, every
 * hour or every 3 hours. So the limit goes by the step of the reports themselves.
 */

const MINUTE_MS = 60_000;

/**
 * The rule (a project limit): a hole is longer than `steps` usual steps. The usual step is the median time between two
 * reports, taken as at least `minStepMinutes` (extra reports in bad weather, or 5-minute ones, make the median short)
 * and at most `maxStepMinutes`, which also stands for a list too short to have a step. So an hourly station has a hole
 * from 3.5 hours on, a 3-hourly one from 10.5 hours on. Measured on 21 stations, 24 to 31 December 2026.
 */
export const REPORT_GAP_RULE = { steps: 3.5, minStepMinutes: 60, maxStepMinutes: 180 } as const;

export interface ReportGap {
  fromMs: number;
  toMs: number;
}

/**
 * The holes between the reports, and the one between `startMs` and the first report, in order of time. `startMs` is
 * `undefined` when older reports can have been cut off. The hours after the last report are the caller's.
 */
export function findReportGaps(timesMs: readonly number[], startMs: number | undefined): ReportGap[] {
  const times = [...new Set(timesMs)].filter(Number.isFinite).sort((a, b) => a - b);
  if (times.length === 0) return [];
  const steps = times.slice(1).map((ms, i) => ms - times[i]).sort((a, b) => a - b);
  // The lower of two middle steps: with few reports a hole must not become the usual step.
  const usual = steps.length > 0 ? steps[Math.floor((steps.length - 1) / 2)] / MINUTE_MS : REPORT_GAP_RULE.maxStepMinutes;
  const step = Math.min(Math.max(usual, REPORT_GAP_RULE.minStepMinutes), REPORT_GAP_RULE.maxStepMinutes);
  const limitMs = REPORT_GAP_RULE.steps * step * MINUTE_MS;
  const points = startMs === undefined ? times : [startMs, ...times];
  return points.slice(1)
    .map((toMs, i) => ({ fromMs: points[i], toMs }))
    .filter(gap => gap.toMs - gap.fromMs > limitMs);
}
