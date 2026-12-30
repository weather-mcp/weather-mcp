/**
 * Past weather for a day that is not over at the place.
 *
 * The Open-Meteo archive has a value for every hour of the present date, and the values of the hours
 * still to come are a forecast. A past weather answer holds only the past, so those rows are cut
 * (`cutToNow`) and a note says so (`unfinishedDayNote`). The stored answer stays whole: the caller cuts
 * a copy at each call. Pure: no I/O, no logger, no clock read. The instant is an argument.
 */

import { DateTime, IANAZone } from 'luxon';
import { formatWallClockDate, formatWallClockDateTime } from './timezone.js';
import { toolText } from './toolMention.js';

/** The wall clock at a place: its date, `YYYY-MM-DDTHH:MM`, and the zone name to print beside it. */
export interface PlaceClock {
  date: string;
  clock: string;
  /** The latest hourly label whose value is not after now. It is before `clock` ahead of UTC by a part hour. */
  rowClock: string;
  zone: string;
}

/** An archive answer as far as the cut reads it. */
export interface PastWeatherBody {
  hourly?: { time: readonly unknown[] };
  daily?: { time: readonly unknown[] };
}

const MAX_OFFSET_SECONDS = 86_400;

/** The one text for a time list that cannot be read. `pastClock.ts` and the archive client use it too. */
export const UNREADABLE_TIMES = 'The times in the answer of the weather archive could not be read, so none of it is shown.';

/** `UTC-05:00` for -18000. */
export function offsetLabel(seconds: number): string {
  const minutes = Math.floor(Math.abs(seconds) / 60);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `UTC${seconds < 0 ? '-' : '+'}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/**
 * The wall clock of the place at `nowMs`. The offset of the answer decides, because the rows are printed
 * in it, and the zone name never contradicts it: the answer's own name, else `ownZone` when that zone has
 * the same offset now, else a label made from the offset. Without a usable offset both the clock and the
 * name come from `ownZone`. `offsetSeconds` and `answerZone` are upstream values, so both are checked;
 * Luxon reads `local` and a missing zone as this computer's own, so only an IANA name counts (G297).
 *
 * Open-Meteo shifts its rows by the whole hours of the offset, cut toward zero (measured on 2026-12-24, and
 * `(offset / 3600) * 3600` in its source). At Delhi (UTC+5:30) the row 17:00 is 12:00Z, which is 17:30 there:
 * ahead of UTC a row stands for a time that is later than its label by the part hour, so `rowClock` takes it
 * off. Behind UTC the time is earlier than the label, and the label decides.
 */
export function placeClock(nowMs: number, offsetSeconds: unknown, answerZone: unknown, ownZone: string): PlaceClock {
  const own = DateTime.fromMillis(nowMs, { zone: ownZone });
  const ownOffset = own.isValid ? own.offset * 60 : 0;
  let offset = ownOffset;
  let zone = own.isValid ? ownZone : 'UTC';
  if (typeof offsetSeconds === 'number' && Math.abs(offsetSeconds) <= MAX_OFFSET_SECONDS) {
    offset = offsetSeconds;
    if (typeof answerZone === 'string' && IANAZone.isValidZone(answerZone)) zone = answerZone;
    else if (offset !== ownOffset) zone = offsetLabel(offset);
  }
  const wallClock = (seconds: number): string => new Date(nowMs + seconds * 1000).toISOString().slice(0, 16);
  const clock = wallClock(offset);
  return { date: clock.slice(0, 10), clock, rowClock: wallClock(offset - Math.max(0, offset % 3600)), zone };
}

/** Whether a time of the answer has exactly the length of `form` and names a real date (and minute). */
export function isReadable(entry: unknown, form: 'YYYY-MM-DDTHH:MM' | 'YYYY-MM-DD'): entry is string {
  if (typeof entry !== 'string' || entry.length !== form.length) return false;
  // Read as UTC and written back: a form or a date that does not exist does not come back the same.
  const ms = Date.parse(entry.length === 10 ? `${entry}T00:00Z` : `${entry}Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, form.length) === entry;
}

/** One block with every array cut to the leading entries that `isPast` accepts; other members pass through. */
function cutBlock<T extends { time: readonly unknown[] }>(
  block: T,
  form: 'YYYY-MM-DDTHH:MM' | 'YYYY-MM-DD',
  isPast: (entry: string) => boolean
): T {
  if (!Array.isArray(block.time)) throw new Error(UNREADABLE_TIMES);
  const firstOut = block.time.findIndex(entry => {
    // Ending the list here would leave out past rows under a note that gives another reason.
    if (!isReadable(entry, form)) throw new Error(UNREADABLE_TIMES);
    return !isPast(entry);
  });
  if (firstOut === -1) return block;
  if (block.time.slice(firstOut).some(entry => isReadable(entry, form) && isPast(entry))) throw new Error(UNREADABLE_TIMES);
  return Object.fromEntries(
    Object.entries(block).map(([key, value]) => [key, Array.isArray(value) ? value.slice(0, firstOut) : value])
  ) as T;
}

/**
 * The answer without what is not over at the place. `endDate` is the last date asked for (`YYYY-MM-DD`).
 *
 * - A range that ended before the present date of the place is over: the same object, `unfinished: false`.
 * - Else `unfinished` is true, also when no row goes (from 11 PM on). `hourly` keeps the rows up to
 *   `rowClock`, the running hour included; `daily` keeps the dates before the present date.
 * - Throws for a time list, or a time before the cut, that cannot be read, and for a past row after the cut.
 *
 * The input is never written to.
 */
export function cutToNow<B extends PastWeatherBody>(
  body: B,
  endDate: string,
  place: PlaceClock
): { body: B; unfinished: boolean } {
  if (endDate < place.date) return { body, unfinished: false };
  return {
    body: {
      ...body,
      ...(body.hourly && {
        hourly: cutBlock(body.hourly, 'YYYY-MM-DDTHH:MM', entry => entry <= place.rowClock),
      }),
      ...(body.daily && {
        daily: cutBlock(body.daily, 'YYYY-MM-DD', entry => entry < place.date),
      }),
    },
    unfinished: true,
  };
}

/**
 * The note under the header of an unfinished range, without a line break. `form` is `'hourly'`, or for
 * the daily form the last date that is shown.
 */
export function unfinishedDayNote(place: PlaceClock, form: string, timeFormat: '12h' | '24h'): string {
  const day = formatWallClockDate(place.date);
  const time = formatWallClockDateTime(place.clock, timeFormat).split(', ').pop();
  const lead = `${day} is not over at this location: it is ${time} there (${place.zone}).`;
  const rest = toolText(' For the rest of the day, use `get_forecast`.');
  return form === 'hourly'
    ? `*${lead} Hours still to come are not shown, and the lines above do not count them: the source has only forecast values for them.${rest} The newest hours shown are model values, not measurements, and can still change.*`
    : `*${lead} The days below end with ${formatWallClockDate(form)}, and the lines above count no later day, because its values would be partly a forecast. For the hours of ${day} so far, ask for that date alone.${rest}*`;
}
