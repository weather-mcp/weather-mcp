/**
 * NASA GIBS scan time — pure, no I/O, no logging.
 *
 * A GIBS tile response for a time-varying layer carries the instant of the
 * scan it was cut from in a `layer-time-actual` header, e.g.
 * `layer-time-actual: 2026-12-06T08:10:00Z` (verified live 2026-12-06 on
 * GOES-East, GOES-West and Himawari-9). GIBS backends can disagree, so a time
 * labels only the response it came on, never the layer in general.
 *
 * The value is read by components, never by `new Date(string)` (G162), and a
 * value that is not exactly the live shape is no value (G4): the caller then
 * says the time was not reported rather than printing a guess.
 */

import { pictureAgeText } from './radarFrame.js';

export const GIBS_SCAN_TIME_HEADER = 'layer-time-actual';
export const SCAN_TIME_FUTURE_SKEW_MS = 5 * 60_000;
export const SCAN_TIME_MAX_CHARS = 64;

const NOT_REPORTED_SENTENCE = 'The tile service did not report the scan time.';
const SCAN_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;

/**
 * One `layer-time-actual` value as an instant, or `null` when it is not a
 * string of exactly `YYYY-MM-DDTHH:MM:SSZ`, names a date that does not exist,
 * or lies more than five minutes after `nowMs`.
 */
export function parseLayerTimeActual(value: unknown, nowMs: number): Date | null {
  if (typeof value !== 'string' || value.length > SCAN_TIME_MAX_CHARS || !Number.isFinite(nowMs)) {
    return null;
  }
  const match = SCAN_TIME_PATTERN.exec(value);
  if (match === null) {
    return null;
  }
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [
    number, number, number, number, number, number,
  ];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const at = new Date(ms);
  if (
    Number.isNaN(ms) ||
    at.getUTCFullYear() !== year ||
    at.getUTCMonth() !== month - 1 ||
    at.getUTCDate() !== day ||
    at.getUTCHours() !== hour ||
    at.getUTCMinutes() !== minute ||
    at.getUTCSeconds() !== second
  ) {
    return null;
  }
  if (ms > nowMs + SCAN_TIME_FUTURE_SKEW_MS) {
    return null;
  }
  return at;
}

export type ScanTimeSummary =
  | { kind: 'single'; at: Date }
  | { kind: 'range'; earliest: Date; latest: Date }
  | { kind: 'none' };

/**
 * The scan times of a window's satellite tiles as one summary: `none` when the
 * list is empty or any tile has no time, `single` when all agree, else the
 * earliest and latest.
 */
export function summarizeScanTimes(times: readonly (Date | null)[]): ScanTimeSummary {
  if (times.length === 0) {
    return { kind: 'none' };
  }
  const known: Date[] = [];
  for (const time of times) {
    if (time === null || !Number.isFinite(time.getTime())) {
      return { kind: 'none' };
    }
    known.push(time);
  }
  let earliest = known[0] as Date;
  let latest = earliest;
  for (const time of known) {
    if (time.getTime() < earliest.getTime()) earliest = time;
    if (time.getTime() > latest.getTime()) latest = time;
  }
  if (earliest.getTime() === latest.getTime()) {
    return { kind: 'single', at: earliest };
  }
  return { kind: 'range', earliest, latest };
}

/**
 * From this age on a satellite scan is called old. A project limit, and wider than for radar: GIBS passes a scan on later.
 */
export const SATELLITE_OLD_AFTER_MINUTES = 180;

const OLD_RULE = `The satellite scans every 10 minutes; this server calls a picture old from ${SATELLITE_OLD_AFTER_MINUTES / 60} hours on.`;

/** The line for a scan that must not be read as the present state, or `undefined` for a recent or unreported one. */
export function satelliteScanWarning(at: Date | null | undefined, renderedAt: Date): string | undefined {
  if (!at || !(renderedAt.getTime() - at.getTime() >= SATELLITE_OLD_AFTER_MINUTES * 60_000)) {
    return undefined;
  }
  return `⚠️ **This satellite picture is old and does not show the present state.** ${OLD_RULE}`;
}

/** The same for the attached map, by the scans that it was made from, which are not the scan of the link. */
export function compositeScanWarning(summary: ScanTimeSummary, renderedAt: Date): string | undefined {
  if (summary.kind === 'none') return undefined;
  const [earliest, latest] = summary.kind === 'single' ? [summary.at, summary.at] : [summary.earliest, summary.latest];
  if (satelliteScanWarning(earliest, renderedAt) === undefined) return undefined;
  const isOldInPart = satelliteScanWarning(latest, renderedAt) === undefined;
  return `⚠️ **${isOldInPart ? 'A part of the attached map' : 'The attached map'} is old and does not show the present state.** ${OLD_RULE}`;
}

/** The single-frame `**Scan time:**` line. */
export function singleFrameScanTimeLine(at: Date | null | undefined, renderedAt: Date): string {
  if (at === null || at === undefined || !Number.isFinite(at.getTime()) || !Number.isFinite(renderedAt.getTime())) {
    return '**Scan time:** not reported by the tile service';
  }
  const minutes = Math.max(0, Math.floor((renderedAt.getTime() - at.getTime()) / 60_000));
  const age = minutes < SATELLITE_OLD_AFTER_MINUTES ? `${minutes} min` : pictureAgeText(minutes);
  return `**Scan time:** ${at.toISOString()} (about ${age} old, as the tile service reported when this answer was made)`;
}

/** The composite credit-line sentence for a window's scan time summary. */
export function compositeScanTimeSentence(summary: ScanTimeSummary | undefined): string {
  if (summary === undefined || summary.kind === 'none') {
    return NOT_REPORTED_SENTENCE;
  }
  const finite = (d: Date): boolean => Number.isFinite(d.getTime());
  if (
    (summary.kind === 'single' && !finite(summary.at)) ||
    (summary.kind === 'range' && !(finite(summary.earliest) && finite(summary.latest)))
  ) {
    return NOT_REPORTED_SENTENCE;
  }
  if (summary.kind === 'single') {
    return `Scan time ${summary.at.toISOString()}.`;
  }
  return `Scan times ${summary.earliest.toISOString()} to ${summary.latest.toISOString()} (the tiles come from different scans).`;
}
