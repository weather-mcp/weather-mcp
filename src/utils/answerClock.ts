/**
 * The clock of the place for an Open-Meteo answer that is printed in one UTC offset.
 *
 * Open-Meteo gives a whole forecast in the offset of the moment it is asked. The parts of an answer do not move by
 * the same amount (measured on 2026-12-25): **hourly rows move by the whole hours of the offset, cut toward zero;
 * 15-minute rows, `current.time`, sunrise and sunset move by the full offset.** So an hourly label is wrong after a
 * clock change inside the range, and in a place such as India (UTC+5:30) it is 30 minutes early on every day.
 *
 * Every reader of a forecast's `hourly.time` that prints it goes through `hoursOnPlaceClock`. The stored answer keeps
 * the labels of the source; the correction is made at each read.
 *
 * All of it rests on one test, `zoneOfAnswer`: the offset of the answer must be one that the zone has at the start or
 * at the end of the range, or had a day before its start. If it is not, the source and Node's zone data disagree about
 * the clock there, and the labels of the source stay. Pure: no I/O, no logger, no clock read. The version of Node's
 * zone data (`process.versions.tz`) is an argument.
 */

import { DateTime, IANAZone } from 'luxon';
import { dayHours, isOnClockOf } from './pastClock.js';
import { formatWallClockDate } from './timezone.js';
import { isReadable } from './unfinishedDay.js';
import { presentZone } from './zoneRules.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** The hourly rows of an answer on the clock of the place. */
export interface PlaceHours<T> {
  /** The block with its new labels, or **the same object** when no label changes. */
  block: T;
  /** The labels of the source for the rows of `block`. No clock change is in them. */
  sourceTime: readonly string[];
  /** Only where a label changes or a wall clock comes twice: the instant of each row, the zone's short name (`MDT`) where the wall clock comes twice, else `''`, and the zone to read an instant in. */
  corrected?: { instants: readonly number[]; zoneNames: readonly string[]; zoneAt: (ms: number) => string };
}

/** `2027-03-14T03:00` as the instant that it would be in UTC. NaN when it cannot be read. */
function readAsUtc(label: unknown): number {
  return isReadable(label, 'YYYY-MM-DDTHH:MM') ? Date.parse(`${label}Z`) : NaN;
}

/**
 * Whether the hourly labels of an answer are as Open-Meteo sends them for whole days: the first is 00:00, and each is
 * one hour after the one before. The labels keep one offset, so a clock change is no gap in them. Any other list is
 * damaged. An answer that has lost its ended days still passes.
 */
export function isWholeHourlyAxis(time: readonly unknown[]): boolean {
  const at = time.map(readAsUtc);
  return at.length > 0 && at.every((ms, i) => (i === 0 ? ms % DAY_MS === 0 : ms - at[i - 1] === HOUR_MS));
}

/** Above this many hours no answer is asked for (31 days at most), so a list with such a span is damaged. */
const MAX_LIST_HOURS = 1000;

/**
 * Which hours the source left out of an hourly list: `any` for the whole list, `on` for one date as the list is
 * printed. The list must hold each hour of the `dates` asked for or kept, and of every date between its own labels; an
 * hour after `until` (a label of the source) is not due. `clock` is what `hoursOnPlaceClock` got for this list, and a
 * missing hour counts for the date that its row would have there. Where that date is not certain (a label that cannot
 * be read, or a list out of order), every date counts. An hour that comes twice is not missing. `dates` that are no
 * list are passed over, and so is an entry that is no date.
 */
export function missingRows(
  time: readonly unknown[],
  dates: unknown,
  clock: { offsetSeconds?: unknown; zone?: unknown; zoneData?: string; until?: string } = {}
): { any: boolean; on: (date: string) => boolean } {
  const all = { any: true, on: () => true };
  if (time.length === 0) return { any: false, on: () => false };
  const at = time.map(readAsUtc);
  if (!at.every(Number.isFinite)) return all;
  const known = (Array.isArray(dates) ? dates : []).filter(date => isReadable(date, 'YYYY-MM-DD'));
  const days = [...at.map(ms => Math.floor(ms / DAY_MS) * DAY_MS), ...known.map(date => readAsUtc(`${date}T00:00`))];
  const first = Math.min(...days);
  const hours = (Math.max(...days) + DAY_MS - first) / HOUR_MS;
  if (hours > MAX_LIST_HOURS) return all;

  const sent = new Set(at);
  const until = clock.until === undefined ? Infinity : readAsUtc(clock.until);
  const gone = Array.from({ length: hours }, (_, i) => first + i * HOUR_MS).filter(ms => !sent.has(ms) && !(ms > until));
  if (gone.length > 0 && !at.every((ms, i) => ms % HOUR_MS === 0 && (i === 0 || ms > at[i - 1]))) return all;
  const shift = typeof clock.offsetSeconds === 'number' ? Math.trunc(clock.offsetSeconds / 3600) * HOUR_MS : 0;
  const zoneAt = zoneOfAnswer(clock.offsetSeconds, clock.zone, at[0] - shift, at[at.length - 1] - shift, clock.zoneData);
  const short = new Set(gone.map(ms => (zoneAt ? wallClock(ms - shift, zoneAt(ms - shift)) : new Date(ms).toISOString()).slice(0, 10)));
  return { any: gone.length > 0, on: date => short.has(date) };
}

/** The wall clock at an instant, as `2027-03-14T03:00`. */
function wallClock(ms: number, zone: string): string {
  return new Date(ms + IANAZone.create(zone).offset(ms) * 60_000).toISOString().slice(0, 16);
}

/**
 * The zone to read the clock in at an instant, for an answer in one offset whose range is `firstMs` to `lastMs`.
 * It is asked for each instant, because a corrected rule can end inside the range (Havana, 7 November 2027).
 * `undefined` when the offset or the zone cannot be read, or when the offset fits the zone nowhere. The look at the
 * day before the first instant is for a stored answer that has lost its first day at a midnight with a clock change.
 */
export function zoneOfAnswer(
  offsetSeconds: unknown,
  zone: unknown,
  firstMs: number,
  lastMs: number,
  zoneData: string | undefined
): ((ms: number) => string) | undefined {
  if (typeof offsetSeconds !== 'number' || typeof zone !== 'string' || !IANAZone.isValidZone(zone)) return undefined;
  if (!Number.isFinite(firstMs) || !Number.isFinite(lastMs)) return undefined;
  const zoneAt = (ms: number): string => presentZone(zone, ms, zoneData);
  const fits = [firstMs, lastMs, firstMs - DAY_MS].some(ms => IANAZone.create(zoneAt(ms)).offset(ms) * 60 === offsetSeconds);
  return fits ? zoneAt : undefined;
}

/** `zoneOfAnswer` for an answer whose days are `dates`. An entry that is no date is passed over. */
function zoneOfDays(
  dates: readonly unknown[],
  offsetSeconds: unknown,
  zone: unknown,
  zoneData: string | undefined
): ((ms: number) => string) | undefined {
  const known = dates.filter(date => isReadable(date, 'YYYY-MM-DD'));
  if (known.length === 0 || typeof offsetSeconds !== 'number') return undefined;
  const midnight = (date: string): number => Date.parse(`${date}T00:00Z`) - offsetSeconds * 1000;
  return zoneOfAnswer(offsetSeconds, zone, midnight(known[0]), midnight(known[known.length - 1]) + DAY_MS - 1, zoneData);
}

/**
 * The hourly rows of an answer with the labels of the clock of the place, still in the form `2027-03-14T03:00`.
 *
 * A row whose new date is before the first or after the last date of the answer is dropped, from every series at
 * once. The input is never written to. The block comes back as it is when no label changes, when the labels are not
 * whole hours in order, and when `zoneOfAnswer` has no zone.
 */
export function hoursOnPlaceClock<T extends { time: string[] }>(
  block: T,
  offsetSeconds: unknown,
  zone: unknown,
  zoneData: string | undefined
): PlaceHours<T> {
  const source = block.time;
  const same: PlaceHours<T> = { block, sourceTime: source };
  if (typeof offsetSeconds !== 'number' || !Array.isArray(source) || source.length === 0) return same;
  const shift = Math.trunc(offsetSeconds / 3600) * HOUR_MS;
  const instants = source.map(label => readAsUtc(label) - shift);
  if (!instants.every(Number.isFinite)) return same;
  // Whole hours that only go up: a list with an hour twice, or with minutes, is on the clock of the place already.
  if (!source.every((label, i) => label.endsWith(':00') && (i === 0 || instants[i] > instants[i - 1]))) return same;
  const zoneAt = zoneOfAnswer(offsetSeconds, zone, instants[0], instants[instants.length - 1], zoneData);
  if (!zoneAt) return same;

  const labels = instants.map(ms => wallClock(ms, zoneAt(ms)));
  const zoneNames = instants.map((ms, i) => {
    const at = DateTime.fromMillis(ms, { zone: zoneAt(ms), locale: 'en-US' });
    // The second test is for a midnight in Havana that is read in a fixed offset, which has no hour twice.
    const isTwice = at.getPossibleOffsets().length > 1 || labels[i - 1] === labels[i] || labels[i + 1] === labels[i];
    return isTwice ? at.offsetNameShort ?? '' : '';
  });
  if (labels.every((label, i) => label === source[i])) {
    // A list can hold one of two equal hours only: Santiago's day of the change ends with the first 11 PM.
    return zoneNames.every(name => name === '') ? same : { ...same, corrected: { instants, zoneNames, zoneAt } };
  }

  const first = source[0].slice(0, 10);
  const last = source[source.length - 1].slice(0, 10);
  const keep = labels.map(label => label.slice(0, 10) >= first && label.slice(0, 10) <= last);
  const kept = <V>(list: readonly V[]): V[] => list.filter((_, i) => keep[i]);
  const out = Object.fromEntries(
    Object.entries(block).map(([key, value]) => [key, key === 'time' ? kept(labels) : Array.isArray(value) ? kept(value) : value])
  ) as T;
  return { block: out, sourceTime: kept(source), corrected: { instants: kept(instants), zoneNames: kept(zoneNames), zoneAt } };
}

/** The instant at which the clock hour that runs at `ms` began. `zone` is one that can be read, as it is at `ms`. */
export function clockHourBegan(ms: number, zone: string): number {
  return ms - (ms + IANAZone.create(zone).offset(ms) * 60_000) % HOUR_MS;
}

/**
 * The instant of each hourly label as the source means it, by the offset of its answer. `undefined` when the offset
 * cannot be read, or when the labels are not whole days in one offset (`isWholeHourlyAxis`).
 */
export function sourceInstants(time: readonly unknown[], offsetSeconds: unknown): number[] | undefined {
  if (typeof offsetSeconds !== 'number' || !Number.isFinite(offsetSeconds) || !isWholeHourlyAxis(time)) return undefined;
  return time.map(label => readAsUtc(label) - Math.trunc(offsetSeconds / 3600) * HOUR_MS);
}

/**
 * The first row that is not over at `ms`: at or after the running local `hour` (`2027-03-14T23`), and not before the
 * instant at which that clock hour began. The label alone cannot tell the two passes of an hour that comes twice, and
 * neither can the age: where the rows stand on the half hour (Adelaide), the last row of the first pass is only 30
 * minutes old when the second begins. A list that ends at 10 or
 * 10:30 PM has no row for the last hour of its day; the answer is then its length, so that a reader does not begin
 * again at midnight. `undefined` for a block with no `corrected`, and for a clock that is on no day of the list.
 */
export function firstHourNotOver(hours: PlaceHours<{ time: string[] }>, ms: number, hour: string | undefined): number | undefined {
  const { block: { time }, corrected } = hours;
  if (!corrected || hour === undefined) return undefined;
  const began = clockHourBegan(ms, corrected.zoneAt(ms));
  const index = time.findIndex((label, i) => label.slice(0, 13) >= hour && corrected.instants[i] >= began);
  if (index !== -1) return index;
  return time[time.length - 1]?.slice(0, 10) === hour.slice(0, 10) ? time.length : undefined;
}

/**
 * The row to begin an hourly forecast at: `firstHourNotOver`, or the row before it where that one runs at `ms`. In a
 * zone with a part hour the rows stand at a quarter or at half past, so at 4:06 the running hour is the row of 3:45
 * and not that of 4:45. Where the rows stand on the full hour the two are the same.
 */
export function runningHourRow(hours: PlaceHours<{ time: string[] }>, ms: number, hour: string | undefined): number | undefined {
  const index = firstHourNotOver(hours, ms, hour);
  if (index === undefined || index === 0) return index;
  const instants = hours.corrected?.instants ?? [];
  const age = ms - instants[index - 1];
  return !(instants[index] <= ms) && age >= 0 && age < HOUR_MS ? index - 1 : index;
}

/**
 * Whether the source's `days` days, from now, end before the last clock hour of the place, so that one day more must be
 * asked for. The source's labels move by the whole hours of the offset, cut toward zero: behind UTC with a part hour
 * (Newfoundland, the Marquesas) its day ends at 10:30 PM. Ahead of UTC that happens only where the clock goes back
 * inside the range (Adelaide). False for every zone of whole hours, and for a zone that cannot be read.
 */
export function endsBeforeLocalMidnight(zone: unknown, nowMs: number, days: number, zoneData: string | undefined): boolean {
  if (typeof zone !== 'string' || !IANAZone.isValidZone(zone)) return false;
  const offsetAt = (ms: number): number => IANAZone.create(presentZone(zone, ms, zoneData)).offset(ms);
  const end = DateTime.fromMillis(nowMs, { zone }).startOf('day').plus({ days }).toMillis() - 1;
  const atEnd = offsetAt(end);
  return atEnd % 60 !== 0 && atEnd < Math.trunc(offsetAt(nowMs) / 60) * 60;
}

/** The rows up to and with the date `last`, from every series at once; the same object when no row is later. */
export function hoursThrough<T extends { time: string[] }>(hours: PlaceHours<T>, last: string): PlaceHours<T> {
  const { block, sourceTime, corrected } = hours;
  const after = block.time.findIndex(label => label.slice(0, 10) > last);
  if (after === -1) return hours;
  return {
    block: Object.fromEntries(
      Object.entries(block).map(([key, value]) => [key, Array.isArray(value) ? value.slice(0, after) : value])
    ) as T,
    sourceTime: sourceTime.slice(0, after),
    ...(corrected && {
      corrected: { ...corrected, instants: corrected.instants.slice(0, after), zoneNames: corrected.zoneNames.slice(0, after) }
    })
  };
}

/** How many hours of the date `last` come after the last row, where the rows stand on a part hour. Else 0. */
export function hoursAfterLastRow(time: readonly string[], last: string | undefined): number {
  const label = time[time.length - 1];
  if (!isReadable(label, 'YYYY-MM-DDTHH:MM') || label.slice(0, 10) !== last || label.endsWith(':00')) return 0;
  return 23 - Number(label.slice(11, 13));
}

/** A sunrise or sunset on the clock of the place. `dates` are the days of the answer. What cannot be read comes back as it is. */
export function sunOnPlaceClock(
  time: string,
  dates: readonly unknown[],
  offsetSeconds: unknown,
  zone: unknown,
  zoneData: string | undefined
): string {
  const zoneAt = zoneOfDays(dates, offsetSeconds, zone, zoneData);
  if (!zoneAt || typeof offsetSeconds !== 'number') return time;
  const ms = readAsUtc(time) - offsetSeconds * 1000;
  return Number.isFinite(ms) ? wallClock(ms, zoneAt(ms)) : time;
}

/** `30 minutes`, `one hour`, `2 hours`. */
function sizeText(hours: number): string {
  return hours < 1 ? `${hours * 60} minutes` : hours === 1 ? 'one hour' : `${hours} hours`;
}

/**
 * The paragraph for daily values over a clock change, with its blank line, or `''` when each of the shown `dates`
 * is the 24 hours that the source counts. Open-Meteo has no days of 23 or 25 hours.
 */
export function clockChangeLine(
  dates: readonly unknown[],
  offsetSeconds: unknown,
  zone: unknown,
  zoneData: string | undefined,
  withSunTimes: boolean
): string {
  const zoneAt = zoneOfDays(dates, offsetSeconds, zone, zoneData);
  if (!zoneAt || typeof offsetSeconds !== 'number') return '';
  const shown = dates.filter(date => isReadable(date, 'YYYY-MM-DD'));
  // The zone at the end of the day, so that the day on which a corrected rule ends is read with the rule after it.
  const zoneOn = (date: string): string => zoneAt(Date.parse(`${date}T00:00Z`) + DAY_MS - offsetSeconds * 1000);
  const off = shown.filter(date => !isOnClockOf(offsetSeconds / 60, date, zoneOn(date)));
  if (off.length === 0) return '';

  // From the day before the first one: a stored answer can have lost the day of the change. By the calendar, because
  // that day can be missing in the middle too. A forecast has 16 days at most, so a wild date ends the search.
  const calendar = Array.from({ length: 18 }, (_, i) => new Date(Date.parse(`${shown[0]}T00:00Z`) + (i - 1) * DAY_MS).toISOString().slice(0, 10));
  const change = calendar.find(date => date <= shown[shown.length - 1] && dayHours(date, zoneOn(date)) !== 24);
  if (change === undefined) return '';
  const days = !shown.includes(change) ? 'the days after it are'
    : off.some(date => date !== change) ? 'that day and the days after it are'
      : 'that day are';
  return `*The clocks change at this location on ${formatWallClockDate(change)}. The source keeps one clock for all days of a ` +
    `forecast, so the values for ${days} for 24 hours that are up to ${sizeText(Math.abs(dayHours(change, zoneOn(change)) - 24))} ` +
    `off the local day.${withSunTimes ? ' Sunrise and sunset are in local time.' : ''}*\n\n`;
}
