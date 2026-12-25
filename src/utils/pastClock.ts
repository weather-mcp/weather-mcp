/**
 * The clock that a place had on a past day.
 *
 * Open-Meteo prints every row of an answer in one UTC offset, the one in force when the request is made,
 * for `timezone=auto` and for an IANA name alike. A range that had another offset is asked for in UTC
 * (hourly) or in periods with the offset that they had (daily), and read here. The archive takes no date after
 * the UTC date of now, so hours of a day that UTC has not reached are asked for in UTC too (`utcHoursOf`).
 * Pure: no I/O, no logger, no clock read. The instant is an argument.
 */

import { DateTime, IANAZone } from 'luxon';
import { ApiConstants } from '../config/displayThresholds.js';
import type { OpenMeteoDailyData, OpenMeteoHistoricalResponse } from '../types/openmeteo.js';
import { finiteSampleAt } from './finiteSample.js';
import { formatWallClockDate, zoneClock, type ZoneClock } from './timezone.js';
import { UNREADABLE_TIMES, isReadable } from './unfinishedDay.js';
import { knowsRulesOf } from './zoneRules.js';

/** Consecutive dates that began in the same offset, both ends included. */
export interface PastPeriod {
  /** `GMT`, `GMT-6` or `GMT+10:30`. */
  timezone: string;
  offsetSeconds: number;
  startDate: string;
  endDate: string;
}

/** A request for hours in UTC: the UTC dates that hold the local range. */
export interface PastUtcRequest {
  form: 'utc';
  startDate: string;
  endDate: string;
}

/** A request for days, each in the offset that it began in. */
export interface PastPeriodsRequest {
  form: 'periods';
  periods: PastPeriod[];
}

/** `today`: the whole range has the offset of now. `none`: no date of the range existed at the place. */
export type PastRequest = { form: 'today' } | { form: 'none' } | PastUtcRequest | PastPeriodsRequest;

/** The one text for an answer that is not the one asked for. */
export const ANSWER_MISMATCH =
  'The answer of the weather archive does not match the days asked for, so none of it is shown.';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Every calendar date from `startDate` to `endDate` (`YYYY-MM-DD`), both included. */
function datesBetween(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  for (let ms = Date.parse(`${startDate}T00:00Z`); ms <= Date.parse(`${endDate}T00:00Z`); ms += DAY_MS) {
    dates.push(new Date(ms).toISOString().slice(0, 10));
  }
  return dates;
}

/** The UTC calendar date of an instant. */
function utcDateOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The offset of `zone` at an instant, in minutes. It can have a fraction before about 1972. */
function offsetAt(ms: number, zone: ZoneClock): number {
  return (typeof zone === 'string' ? IANAZone.create(zone) : zone).offset(ms);
}

/** Whether the place had this date. Samoa went from 29 to 31 December 2011. */
function existed(date: string, zone: ZoneClock): boolean {
  // Luxon moves a date that was skipped to the next one.
  return DateTime.fromISO(date, { zone }).toISODate() === date;
}

/** The instants at which the clock shows the first minute of `date`, in order: one, or two when midnight comes twice. */
function midnights(date: string, zone: ZoneClock): number[] {
  return DateTime.fromISO(date, { zone }).startOf('day').getPossibleOffsets().map(d => d.toMillis()).sort((a, b) => a - b);
}

/**
 * The instant at which `date` starts. With two midnights it is the first (Havana goes back from 1 AM to
 * midnight), but the second where the clock showed the date before again in between (St John's before 2012
 * went back from 12:01 AM to 11:01 PM).
 */
export function dayStart(date: string, zone: ZoneClock): number {
  const all = midnights(date, zone);
  const last = all[all.length - 1];
  return DateTime.fromMillis(last - 1, { zone }).toISODate() === date ? all[0] : last;
}

/** The instant at which `date` ends: the start of the next date that the place had. */
function dayEnd(date: string, zone: ZoneClock): number {
  return dayStart(utcDateOf(Date.parse(`${date}T00:00Z`) + DAY_MS), zone);
}

/** The length of a local day in hours, to a quarter of an hour. */
export function dayHours(date: string, zone: ZoneClock): number {
  return Math.round((dayEnd(date, zone) - dayStart(date, zone)) / (HOUR_MS / 4)) / 4;
}

/**
 * Whether a whole date has the offset `nowOffset`: that offset at its first midnight, and exactly 24 hours from
 * there. The length finds every change, also on a date with two midnights, and on one with none (Santiago,
 * 6 September 2026: the same offset at both ends, and 23 hours).
 */
export function isOnClockOf(nowOffset: number, date: string, zone: ZoneClock): boolean {
  if (!existed(date, zone)) return false;
  const start = midnights(date, zone)[0];
  return offsetAt(start, zone) === nowOffset && dayEnd(date, zone) - start === DAY_MS;
}

/** An offset in the form that Open-Meteo takes, for a whole number of minutes. */
function gmtLabel(minutes: number): string {
  if (minutes === 0) return 'GMT';
  const size = Math.abs(minutes);
  const rest = size % 60;
  return `GMT${minutes < 0 ? '-' : '+'}${Math.floor(size / 60)}${rest === 0 ? '' : `:${String(rest).padStart(2, '0')}`}`;
}

/**
 * The standard time of a zone as an offset that Open-Meteo takes: the smaller offset of 1 January and 1 July 2020.
 *
 * For a table over closed years that is kept for ever. With a zone name the archive uses the offset of the moment it
 * is asked, so a table made in July would differ from one made in January. 2020 is over, so every Node gives the
 * same label.
 */
export function standardOffsetLabel(zone: string): string {
  return gmtLabel(Math.min(offsetAt(Date.UTC(2020, 0, 1), zone), offsetAt(Date.UTC(2020, 6, 1), zone)));
}

/**
 * The UTC dates that hold the local dates `startDate` to `endDate`, never after the UTC date of `nowMs` (the
 * archive refuses a later one) and never before the first date of the archive. Both dates existed at the place.
 */
export function utcHoursOf(startDate: string, endDate: string, zone: ZoneClock, nowMs: number): PastUtcRequest {
  const first = utcDateOf(midnights(startDate, zone)[0]);
  const last = utcDateOf(dayEnd(endDate, zone) - 1);
  const now = utcDateOf(nowMs);
  const earliest = ApiConstants.historicalEarliestDate;
  return { form: 'utc', startDate: first < earliest ? earliest : first, endDate: last > now ? now : last };
}

/**
 * How to ask the archive for the local dates `startDate` to `endDate` (`YYYY-MM-DD`) of a place in `zoneName`.
 *
 * - `today`: every date has the offset of `nowMs` from end to end. The request of `timezone=auto` is right.
 *   A zone that this Node does not know, or whose present rules its zone data (`zoneData`) is too old for,
 *   gives this too: the archive's own offset is then the better one. The caller still has to keep the end of
 *   the request at the UTC date of `nowMs`.
 * - `utc` (hourly): `utcHoursOf`.
 * - `periods` (daily): dates that begin in the same offset, rounded to 15 minutes, form one period. A date
 *   that the place skipped is in none, and neither is one after the UTC date of `nowMs`.
 * - `none`: the place had no date of the range.
 */
export function planPastRequest(startDate: string, endDate: string, zoneName: string, nowMs: number, hourly: boolean, zoneData: string | undefined): PastRequest {
  if (!IANAZone.isValidZone(zoneName) || !knowsRulesOf(zoneName, zoneData)) return { form: 'today' };
  const zone = zoneClock(zoneName, zoneData);
  const all = datesBetween(startDate, endDate);
  const nowOffset = offsetAt(nowMs, zone);
  if (all.every(date => isOnClockOf(nowOffset, date, zone))) return { form: 'today' };
  const dates = all.filter(date => existed(date, zone));
  if (dates.length === 0) return { form: 'none' };

  if (hourly) return utcHoursOf(dates[0], dates[dates.length - 1], zone, nowMs);

  const utcDate = utcDateOf(nowMs);
  const periods: PastPeriod[] = [];
  let previous = '';
  for (const date of dates) {
    if (date > utcDate) break;
    const minutes = Math.round(offsetAt(dayStart(date, zone), zone) / 15) * 15;
    const open = periods[periods.length - 1];
    const follows = previous !== '' && Date.parse(`${date}T00:00Z`) - Date.parse(`${previous}T00:00Z`) === DAY_MS;
    if (open && follows && open.offsetSeconds === minutes * 60) open.endDate = date;
    else periods.push({ timezone: gmtLabel(minutes), offsetSeconds: minutes * 60, startDate: date, endDate: date });
    previous = date;
  }
  return { form: 'periods', periods };
}

/** The local calendar date of a UTC time of an answer (`YYYY-MM-DDTHH:MM`). */
function localDateOfRow(utcTime: string, zone: ZoneClock): string {
  return DateTime.fromISO(`${utcTime}Z`, { zone }).toISODate() ?? '';
}

/** Whether `times` holds every hour of the UTC dates of the request once and in order, and nothing else. */
export function hasHoursOf(times: readonly unknown[], request: PastUtcRequest): boolean {
  const first = Date.parse(`${request.startDate}T00:00Z`);
  const count = (Date.parse(`${request.endDate}T00:00Z`) + DAY_MS - first) / HOUR_MS;
  return times.length === count && times.every((time, i) => time === new Date(first + i * HOUR_MS).toISOString().slice(0, 16));
}

/**
 * The UTC answer with only the rows whose local date is in the range. Each list of `hourly` loses the same
 * places, and an entry that is no finite number becomes `null`. A series that is no list is left out. Throws for a time that cannot be read. The input is never written to.
 */
export function keepLocalDays<B extends { hourly?: { time: readonly unknown[] } }>(
  body: B,
  startDate: string,
  endDate: string,
  zone: ZoneClock
): B {
  if (!body.hourly) return body;
  if (!Array.isArray(body.hourly.time)) throw new Error(UNREADABLE_TIMES);
  const keep = body.hourly.time.map((time: unknown) => {
    if (!isReadable(time, 'YYYY-MM-DDTHH:MM')) throw new Error(UNREADABLE_TIMES);
    const date = localDateOfRow(time, zone);
    return date >= startDate && date <= endDate;
  });
  const hourly = Object.fromEntries(
    Object.entries(body.hourly)
      .filter(([, value]) => Array.isArray(value))
      .map(([key, value]) => {
        const kept = (value as unknown as unknown[]).filter((_, i) => keep[i]);
        return [key, key === 'time' ? kept : kept.map(entry => (typeof entry === 'number' && Number.isFinite(entry) ? entry : null))];
      })
  );
  return { ...body, hourly };
}

/** A UTC time as local time with its offset, `2026-11-01T01:00-06:00`: the two 1 AM hours differ. */
export function localLabel(utcTime: string, zone: ZoneClock): string {
  return DateTime.fromISO(`${utcTime}Z`, { zone }).toISO({ suppressSeconds: true, suppressMilliseconds: true }) ?? '';
}

/** How many whole UTC hours have this local date: 24, or 23 or 25 where the clocks change by an hour. */
export function hoursOfDate(date: string, zone: ZoneClock): number {
  // No offset reaches 16 hours, so every hour of the date is in this window.
  const midnight = Date.parse(`${date}T00:00Z`);
  let hours = 0;
  for (let ms = midnight - 16 * HOUR_MS; ms < midnight + 40 * HOUR_MS; ms += HOUR_MS) {
    if (localDateOfRow(new Date(ms).toISOString().slice(0, 16), zone) === date) hours++;
  }
  return hours;
}

/** `A`, `A and B`, `A, B and C`. */
function joinWords(words: string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/**
 * The note for a daily answer in which a shown day does not have 24 hours, without a line break; `''` when
 * every one of `dates` has 24. The API has no days of 23 or 25 hours.
 */
export function clockChangeNote(dates: readonly string[], zone: ZoneClock): string {
  const changed = dates.map(date => ({ date, hours: dayHours(date, zone) })).filter(day => day.hours !== 24);
  if (changed.length === 0) return '';
  const most = Math.max(...changed.map(day => Math.abs(day.hours - 24)));
  const span = most <= 1 ? 'one hour' : `${most} hours`;
  const days = joinWords(changed.map(day => `${formatWallClockDate(day.date)} (${day.hours} hours)`));
  return `*The clocks changed at this location on ${days}. The daily values for such a day are for 24 hours, ` +
    `so they miss up to ${span} of it or include up to ${span} of the day beside it.*`;
}

/**
 * One daily answer from the bodies of the periods, in order. Each body must have the offset and exactly the
 * dates of its period, and the units of the first body; anything else throws. Every series gets one value for each date, `null` where the
 * body has no number, so a value never moves to another date. Place and units are those of the first body.
 */
export function joinPeriods(bodies: readonly unknown[], periods: readonly PastPeriod[]): OpenMeteoHistoricalResponse {
  if (bodies.length !== periods.length || periods.length === 0) throw new Error(ANSWER_MISMATCH);
  const parts = periods.map((period, index) => {
    const body = bodies[index] as OpenMeteoHistoricalResponse | null | undefined;
    const dates = datesBetween(period.startDate, period.endDate);
    const times: unknown = body?.daily?.time;
    if (
      !body?.daily ||
      body.utc_offset_seconds !== period.offsetSeconds ||
      !Array.isArray(times) ||
      times.length !== dates.length ||
      dates.some((date, i) => times[i] !== date)
    ) {
      throw new Error(ANSWER_MISMATCH);
    }
    return { body, daily: body.daily as unknown as Record<string, (number | null)[]>, dates };
  });
  const units = parts.map(part => JSON.stringify(part.body.daily_units));
  if (units.some(unit => unit !== units[0])) throw new Error(ANSWER_MISMATCH);
  const names = new Set(parts.flatMap(part => Object.keys(part.daily).filter(name => name !== 'time')));
  const daily: Record<string, unknown> = { time: parts.flatMap(part => part.dates) };
  for (const name of names) {
    daily[name] = parts.flatMap(part => part.dates.map((_, i) => finiteSampleAt(part.daily[name], i) ?? null));
  }
  return { ...parts[0].body, daily: daily as unknown as OpenMeteoDailyData };
}

/**
 * The joined answer without the days whose 24 hours are not over at `nowMs`, and those days. A day of 23 hours
 * is over at the local midnight, but its daily values are for 24 hours, so for one hour more they hold a forecast.
 */
export function dropOpenDays(
  body: OpenMeteoHistoricalResponse,
  periods: readonly PastPeriod[],
  nowMs: number
): { body: OpenMeteoHistoricalResponse; open: string[] } {
  if (!body.daily) return { body, open: [] };
  const isOver = (date: string): boolean => {
    const period = periods.find(p => date >= p.startDate && date <= p.endDate);
    return Date.parse(`${date}T00:00Z`) + DAY_MS - (period?.offsetSeconds ?? 0) * 1000 <= nowMs;
  };
  const keep = body.daily.time.map(isOver);
  if (keep.every(Boolean)) return { body, open: [] };
  const daily = Object.fromEntries(
    Object.entries(body.daily).map(([key, value]) => [key, Array.isArray(value) ? value.filter((_, i) => keep[i]) : value])
  ) as unknown as OpenMeteoDailyData;
  return { body: { ...body, daily }, open: body.daily.time.filter((_, i) => !keep[i]) };
}

/** The note for a day that `dropOpenDays` left out though its date is over, without a line break. */
export function openDayNote(open: readonly string[]): string {
  if (open.length === 0) return '';
  return `*${joinWords(open.map(formatWallClockDate))} is not shown: the clocks changed that day, and its daily values are for 24 hours that are not over yet. Ask again in an hour or two.*`;
}
