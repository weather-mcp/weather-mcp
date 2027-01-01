/**
 * Drops the days that have ended from a stored Open-Meteo forecast body.
 *
 * A cached body keeps its first day for up to its whole lifetime, so after
 * local midnight an answer read from it starts with yesterday. The stored body
 * stays whole; the reader counts the local midnights since the body arrived
 * (`localMidnightsBetween`) and cuts that many dates off the front
 * (`dropPastDates`). Pure: no I/O, no logger, no clock read. Both instants are
 * arguments. The module also holds the text that says so: `pastMidnightLine`,
 * the line a forecast renders when the cut left it short. `hasReusableTimeAxes`
 * is the write-side check that a body's time axes can be cut at all, and
 * `localHourOf` gives the running local hour, where the air-quality forecast and
 * the hourly forecast start. A local date or hour is read in the zone's present
 * rules, also where Node's zone data is older (`presentZone`); the version of
 * that data is all that the module reads from its process.
 *
 * Both instants come from this computer's clock, so a clock that is wrong by a
 * fixed amount moves the cut by that amount and never removes a run of good
 * days. Comparing the body's first date with today's date was rejected: a clock
 * one day ahead would remove a good day from every answer (D1).
 */

import { DateTime, IANAZone } from 'luxon';
import { presentZone } from './zoneRules.js';

/** A body with optional `daily` and `hourly` blocks; each holds a `time` array. */
export interface PastDaysBody {
  timezone?: unknown;
  daily?: object;
  hourly?: object;
}

const DATE_PART = /^\d{4}-\d{2}-\d{2}/;

/** The `YYYY-MM-DD` part of a wall-clock string, or `undefined`. */
function datePartOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return DATE_PART.test(value) ? value.slice(0, 10) : undefined;
}

/** A `YYYY-MM-DD` string as a UTC day number, or `NaN`. */
function dayNumber(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Math.floor(Date.UTC(y as number, (m as number) - 1, d as number) / 86_400_000);
}

/**
 * A calendar date plus N days, as `YYYY-MM-DD`, or `undefined` for an
 * unreadable date or a count that is not a whole number. Pure calendar
 * arithmetic on UTC dates: no zone, no daylight saving (G162).
 */
export function addCalendarDays(date: string, days: number): string | undefined {
  const part = datePartOf(date);
  if (part === undefined || !Number.isInteger(days)) return undefined;
  const ms = (dayNumber(part) + days) * 86_400_000;
  if (!Number.isFinite(ms)) return undefined;
  const out = new Date(ms);
  if (Number.isNaN(out.getTime())) return undefined;
  return out.toISOString().slice(0, 10);
}

/** The local `YYYY-MM-DD` date of an instant, or `undefined` for an unreadable instant or zone. */
export function localDateOf(ms: number | undefined, timezone: unknown): string | undefined {
  if (ms === undefined || !Number.isFinite(ms)) return undefined;
  if (typeof timezone !== 'string' || timezone === '') return undefined;
  const at = DateTime.fromMillis(ms, { zone: presentZone(timezone, ms, process.versions.tz) });
  return at.isValid ? at.toISODate() ?? undefined : undefined;
}

/**
 * The running local hour of an instant as `YYYY-MM-DDTHH`, which compares with the first 13 characters
 * of an Open-Meteo time. `undefined` for an unreadable instant or zone. Luxon reads `local`, `system`
 * and `default` as this computer's own zone, so only an IANA name counts.
 */
export function localHourOf(ms: number | undefined, timezone: unknown): string | undefined {
  if (ms === undefined || !Number.isFinite(ms)) return undefined;
  if (typeof timezone !== 'string' || !IANAZone.isValidZone(timezone)) return undefined;
  const at = DateTime.fromMillis(ms, { zone: presentZone(timezone, ms, process.versions.tz) });
  return at.isValid ? at.toISO()?.slice(0, 13) : undefined;
}

/**
 * How many local midnights lie between two instants in a time zone: the
 * difference of the two local calendar dates. A 23 or 25 hour day counts as
 * one, and a zone whose clock skips midnight still counts the date change.
 *
 * Never below 0. 0 for an instant that is not finite and for a zone that
 * cannot be read. `timezone` is `unknown` because Luxon reads an `undefined`
 * zone as the server's own and calls it valid.
 */
export function localMidnightsBetween(fromMs: number, toMs: number, timezone: unknown): number {
  const fromDate = localDateOf(fromMs, timezone);
  const toDate = localDateOf(toMs, timezone);
  if (fromDate === undefined || toDate === undefined) return 0;
  const diff = dayNumber(toDate) - dayNumber(fromDate);
  return Number.isFinite(diff) && diff > 0 ? diff : 0;
}

function timesOf(block: object | undefined): unknown[] | undefined {
  if (block === undefined || block === null) return undefined;
  const time = (block as Record<string, unknown>)['time'];
  return Array.isArray(time) ? time : undefined;
}

/**
 * One block without its leading entries before `newFirst`. `undefined` when an
 * entry met on the way is not a readable time, or when entries were present
 * and none is left. A block with no `time` array passes through as it is.
 */
function cutBlock(block: object, newFirst: string): object | undefined {
  const times = timesOf(block);
  if (times === undefined || times.length === 0) return block;
  let lead = 0;
  while (lead < times.length) {
    const date = datePartOf(times[lead]);
    if (date === undefined) return undefined;
    if (date >= newFirst) break;
    lead += 1;
  }
  if (lead === times.length) return undefined;
  if (lead === 0) return block;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(block)) {
    out[key] = Array.isArray(value) ? value.slice(lead) : value;
  }
  return out;
}

/**
 * The body without its first `count` dates, carrying `pastDaysDropped: count`.
 *
 * - `count <= 0`, a count that is not a whole number and a body with no
 *   readable first date return the same object.
 * - The first date is that of `daily.time[0]`, or of `hourly.time[0]` with no
 *   `daily`. The new first date is it plus `count` calendar days.
 * - Every array member of each block (`time`, named series, `_<model>` and
 *   `_memberNN` series) loses the same leading count, found from that block's
 *   own `time`; non-array members pass through. The count is positional, never
 *   a lookup by time string, because a fall-back day repeats one (G215).
 * - `undefined` when a block that had entries has none left, or an entry on the
 *   way to the cut is not a readable time. The caller reads that as a miss.
 *
 * The input is never written to.
 */
export function dropPastDates<T extends PastDaysBody>(body: T, count: number): T | undefined {
  if (!(count > 0) || !Number.isInteger(count)) return body;
  const firstTimes = timesOf(body.daily) ?? timesOf(body.hourly);
  const first = datePartOf(firstTimes?.[0]);
  if (first === undefined) return body;
  const newFirst = addCalendarDays(first, count);
  if (newFirst === undefined) return body;

  const copy: Record<string, unknown> = { ...(body as object) };
  for (const name of ['daily', 'hourly'] as const) {
    const block = body[name];
    if (block === undefined || block === null) continue;
    const cut = cutBlock(block, newFirst);
    if (cut === undefined) return undefined;
    copy[name] = cut;
  }
  copy['pastDaysDropped'] = count;
  return copy as T;
}

/**
 * A body without the dates that ended between `askedMs` and `nowMs`, for a daily list whose answer was on its way over
 * local midnight. The same object when no midnight passed, when the list does not hold the day of the request (the
 * source answered after midnight, or the clock of this computer is wrong), and when `daily` is missing. Unlike
 * `dropPastDates` it can leave no date at all: the list then says so.
 */
export function withoutEndedDates<T extends { daily?: { time: string[] }; pastDaysDropped?: number }>(
  body: T, askedMs: number, nowMs: number, timezone: unknown
): T {
  const asked = localDateOf(askedMs, timezone);
  const today = localDateOf(nowMs, timezone);
  const { daily } = body;
  if (!daily || asked === undefined || today === undefined || asked >= today || !daily.time.includes(asked)) return body;
  const next = daily.time.findIndex(date => datePartOf(date) !== undefined && date >= today);
  const ended = next === -1 ? daily.time.length : next;
  return {
    ...body,
    daily: Object.fromEntries(Object.entries(daily).map(([key, value]) => [key, Array.isArray(value) ? value.slice(ended) : value])),
    pastDaysDropped: (body.pastDaysDropped ?? 0) + ended
  };
}

/**
 * Whether a body's time axes can be cut by `dropPastDates` later, so a caller
 * can refuse to store one that cannot.
 *
 * - A `daily` or `hourly` block that is `undefined` or `null` is absent and
 *   skipped, as `dropPastDates` skips it. A body with neither block is `true`.
 * - A present block needs a non-empty `time` array: no array, or an empty one,
 *   is `false`.
 * - Every entry must be readable (`datePartOf`), not only the first.
 * - `daily`: the date parts strictly increase.
 * - `hourly`: the whole strings never decrease. They may repeat, because a
 *   fall-back day carries one local hour twice (G215).
 *
 * Strings only: no `Date`, no zone (G162). The input is never written to.
 */
export function hasReusableTimeAxes(body: PastDaysBody): boolean {
  for (const name of ['daily', 'hourly'] as const) {
    const block = body[name];
    if (block === undefined || block === null) continue;
    const times = timesOf(block);
    if (times === undefined || times.length === 0) return false;
    let previous: string | undefined;
    for (const entry of times) {
      const date = datePartOf(entry);
      if (date === undefined) return false;
      const key = name === 'daily' ? date : (entry as string);
      if (previous !== undefined && (name === 'daily' ? key <= previous : key < previous)) return false;
      previous = key;
    }
  }
  return true;
}

/**
 * The line under the header of a stored forecast that lost days at local
 * midnight and no longer covers the request, as its own paragraph (G233). Empty
 * when no day was dropped or when enough days are left. The one source of this
 * text, so the render sites cannot differ.
 */
export function pastMidnightLine(pastDaysDropped: number | undefined, shown: number, days: number): string {
  if (!pastDaysDropped || shown >= days) return '';
  return `*This forecast was loaded before midnight local time, so it covers ${shown} of the ${days} days requested.*\n\n`;
}
