/**
 * Corrects a CAP warning whose local time label sits on UTC times: all of them (SMN Argentina,
 * `correctMislabelledUtc`), or the send time alone (INMET Brazil, `correctMislabelledSent`). Pure: no I/O and no clock; the
 * time of the read is a parameter.
 *
 * SMN Argentina writes UTC clock times with the label `-03:00`, so every time in such a document
 * reads three hours late. `correctMislabelledUtc` moves the times back, and only when the document
 * itself proves the fault.
 *
 * **Each document must prove its own fault.** A correction moves the end of a warning three hours
 * earlier. If it ran after the publisher repairs its feed, it would end a warning that is still in
 * force, which is a false all-clear. So no date, no switch and no vote of the whole feed decides. A
 * document that proves nothing keeps its published times: at worst a warning is shown too long, and
 * it is never hidden.
 *
 * After a repair of the whole document no proof holds. A true local stamp is not ahead of its own
 * publication, SMN's periods then end at 05, 11, 17 and 23 local time, and a stamp labelled `Z` does
 * not carry the label.
 *
 * **A proof about `sent` says nothing about `expires`.** A repair could reach one field before the
 * other, and an index can keep an old `pubDate`. So a document whose own times contradict the fault
 * stays as published, whichever proof holds (`contradictsFault`). Two cases show no contradiction,
 * and are corrected wrongly: a warning with no `onset` whose repaired end is still later than its
 * mislabelled `sent`, and a repaired warning with no `onset` whose `pubDate` is too old. Neither has
 * been seen.
 */

import { isDeepStrictEqual } from 'node:util';
import type { NationalCapWarning } from '../types/cap.js';
import { parseHttpDateMs } from './httpDate.js';

/**
 * How far `sent` must be ahead of a second clock before that proves the fault: 30 minutes, and
 * exactly 30 proves nothing. It keeps a small clock difference from passing as proof. Do not lower
 * it: a source can publish an issue some minutes before the time it stamps on it.
 */
export const MISLABELLED_UTC_MIN_LEAD_MS = 1_800_000;

/** A UTC offset as CAP writes it, `±HH:MM`. */
const OFFSET_LABEL = /^([+-])([01]\d|2[0-3]):([0-5]\d)$/;

/** A date and a clock time to the second, with no fraction and no zone. */
const CLOCK_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

/**
 * The last second of SMN's six-hour periods, on the UTC clock. In Argentine time the periods end at
 * 05, 11, 17 and 23, so an end at one of these hours cannot be a local time.
 */
const UTC_PERIOD_END = /T(?:02|08|14|20):59:59$/;

/** The last second of the same periods in Argentine time. An end at one of these is a true local end. */
const LOCAL_PERIOD_END = /T(?:05|11|17|23):59:59$/;

/** The offset of a label in milliseconds, or undefined when it is not `±HH:MM`. */
function labelOffsetMs(label: string): number | undefined {
  const match = OFFSET_LABEL.exec(label);
  if (match === null) return undefined;
  const size = (Number(match[2]) * 60 + Number(match[3])) * 60_000;
  return match[1] === '-' ? -size : size;
}

/** Epoch milliseconds as `YYYY-MM-DDTHH:MM:SS` on the UTC clock. */
function clockText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19);
}

/**
 * The clock time of a full stamp that carries the label, read as UTC, or undefined for any other
 * value. `Date.UTC` rolls 31 November into December and hour 24 into the next day, so the time must
 * print back as the same text (G272).
 */
function clockAsUtcMs(stamp: string | undefined, label: string): number | undefined {
  if (typeof stamp !== 'string' || !stamp.endsWith(label)) return undefined;
  const clock = stamp.slice(0, -label.length);
  const match = CLOCK_TIME.exec(clock);
  if (match === null) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  return clockText(ms) === clock ? ms : undefined;
}

/** True when the document ends with one of SMN's periods, at the hours that `periodEnd` names. */
function endsWithPeriod(warning: NationalCapWarning, label: string, periodEnd: RegExp): boolean {
  // A notice and a heat warning have no `onset`, and they can end at any minute.
  if (typeof warning.onset !== 'string' || warning.onset === '') return false;
  const { expires } = warning;
  if (expires === undefined || clockAsUtcMs(expires, label) === undefined) return false;
  return periodEnd.test(expires.slice(0, -label.length));
}

/**
 * True when the document's own times say that its `expires` is not on the UTC clock:
 * - it ends with one of SMN's periods in Argentine time; or
 * - it ends no later than it was sent, so the two are on different clocks. An end at one of the
 *   periods in UTC is the exception: SMN sends a batch again after one of its periods has ended.
 */
function contradictsFault(warning: NationalCapWarning, label: string, sentClockMs: number): boolean {
  if (endsWithPeriod(warning, label, LOCAL_PERIOD_END)) return true;
  const expiresClockMs = clockAsUtcMs(warning.expires, label);
  return (
    expiresClockMs !== undefined &&
    expiresClockMs <= sentClockMs &&
    !endsWithPeriod(warning, label, UTC_PERIOD_END)
  );
}

/**
 * The warning with its times corrected, or the same object when nothing proves the fault. The input
 * is never changed.
 *
 * The fault is proven when `sent` is a full stamp with the label and at least one of these holds:
 * - `sent`, read as labelled, is more than 30 minutes later than the index entry's `pubDate`;
 * - `sent`, read as labelled, is more than 30 minutes later than the time of the read;
 * - the warning has an `onset`, and its `expires` is the end of one of SMN's periods in UTC.
 *
 * A document whose own times contradict the fault is not corrected, whichever of these holds.
 *
 * `onset`, `effective` and `expires` are each read as UTC and written in local time with the same
 * label. One that is not a full stamp with the label stays as published. `sent` always stays as
 * published, and its corrected time goes in `issued`. The times in `otherBlocks` also stay as published,
 * because the proof is about the shown text only: such a text can count up to three hours too long, and
 * is never hidden.
 *
 * @param warning The flattened warning, as published
 * @param label The label that the publisher puts on UTC times (`NationalCapFeed.utcStampedAs`)
 * @param published The index entry's `pubDate`. Only the HTTP date form is read, because a date with
 *   no zone would be read in the server's own zone (G162)
 * @param readAt When the document was read
 */
export function correctMislabelledUtc(
  warning: NationalCapWarning,
  label: string,
  published: string | undefined,
  readAt: Date
): NationalCapWarning {
  const offsetMs = labelOffsetMs(label);
  if (offsetMs === undefined) return warning;
  const sentClockMs = clockAsUtcMs(warning.sent, label);
  if (sentClockMs === undefined) return warning;

  const sentAsLabelledMs = sentClockMs - offsetMs;
  const publishedMs = parseHttpDateMs(published);
  const aheadOfPublication =
    publishedMs !== undefined && sentAsLabelledMs - publishedMs > MISLABELLED_UTC_MIN_LEAD_MS;
  const aheadOfRead = sentAsLabelledMs - readAt.getTime() > MISLABELLED_UTC_MIN_LEAD_MS;
  if (!aheadOfPublication && !aheadOfRead && !endsWithPeriod(warning, label, UTC_PERIOD_END)) return warning;
  if (contradictsFault(warning, label, sentClockMs)) return warning;

  return withShiftedTimes(warning, label, offsetMs, sentClockMs);
}

/** `warning` with its times read as UTC and written in local time. Whether that is right is for the caller to know. */
function withShiftedTimes(warning: NationalCapWarning, label: string, offsetMs: number, sentClockMs: number): NationalCapWarning {
  const localStamp = (utcMs: number): string => `${clockText(utcMs + offsetMs)}${label}`;
  const corrected: NationalCapWarning = { ...warning, issued: localStamp(sentClockMs) };
  for (const field of ['onset', 'effective', 'expires'] as const) {
    const utcMs = clockAsUtcMs(warning[field], label);
    if (utcMs !== undefined) corrected[field] = localStamp(utcMs);
  }
  return corrected;
}

/**
 * The warning with its true send time in `issued`, or the same object when the read does not prove the
 * fault. For a publisher that writes only `sent` in UTC with a local label: its other times are right and stay.
 * `issued` is printed and decides nothing: `sent` stays as published, because references name a message by it.
 *
 * The one proof is the clock of the read: the server has a document that says it is not sent yet.
 * - `sent`, read as labelled, is more than 30 minutes later than the read; and
 * - read as UTC, it is not. A stamp that is too late either way has some other fault.
 *
 * So a document that is first read more than about two and a half hours after its issue proves nothing, and
 * neither does any document after the publisher repairs the label. An `onset` some three hours before `sent`
 * is no proof: a forecaster can issue a warning for something that began earlier.
 *
 * Only a first message (`Alert`) is corrected: no update with a clock time was seen, so nothing is known of one.
 * And only a real date with a clock time to the second and this label is corrected (`clockAsUtcMs`). `T00:00:00` is
 * not: INMET stamps its updates and nearly all cancellations with the date alone.
 *
 * @param label The label that the publisher puts on the UTC send time (`NationalCapFeed.sentUtcStampedAs`)
 * @param readAt When the document was read
 */
export function correctMislabelledSent(warning: NationalCapWarning, label: string, readAt: Date): NationalCapWarning {
  if (warning.msgType !== 'Alert') return warning;
  const offsetMs = labelOffsetMs(label);
  const sentClockMs = clockAsUtcMs(warning.sent, label);
  if (offsetMs === undefined || sentClockMs === undefined || clockText(sentClockMs).endsWith('T00:00:00')) return warning;
  const isAhead = (ms: number): boolean => ms - readAt.getTime() > MISLABELLED_UTC_MIN_LEAD_MS;
  if (!isAhead(sentClockMs - offsetMs) || isAhead(sentClockMs)) return warning;
  return { ...warning, issued: `${clockText(sentClockMs + offsetMs)}${label}` };
}

/**
 * Whether `published` is the message that `corrected` was made from (`correctMislabelledUtc`), with the same content, status
 * and times. A second read of one document can come too late to prove the fault, and then its times are as published.
 */
export function isUncorrectedCopy(published: NationalCapWarning, corrected: NationalCapWarning, label: string): boolean {
  const offsetMs = labelOffsetMs(label);
  const sentClockMs = clockAsUtcMs(published.sent, label);
  return offsetMs !== undefined && sentClockMs !== undefined && published.issued === undefined &&
    isDeepStrictEqual(withShiftedTimes(published, label, offsetMs, sentClockMs), corrected);
}
