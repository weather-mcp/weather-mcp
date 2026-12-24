/**
 * Reading the times of a CAP message. Pure, no import.
 *
 * `new Date()` is too kind for a time that can end a warning. It reads 30 February as 2 March, and a
 * time with no zone in the zone of the server, so a warning could end at a moment that the publisher
 * never gave (G162, G272).
 */

/** A date, a clock time (seconds and fraction optional) and `Z` or an offset (colon optional). */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * Whether an ISO-like stamp's leading `YYYY-MM-DD` names a real calendar date. The digits are
 * rebuilt as a UTC midnight and read back, so the stamp's own offset never enters the check.
 * A stamp with no ISO date prefix (RFC 822) is not this check's concern and passes.
 */
export function isoDatePartRoundTrips(text: string): boolean {
  const match = /^\s*(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (!match) {
    return true;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const rebuilt = new Date(Date.UTC(year, month - 1, day));
  return (
    rebuilt.getUTCFullYear() === year && rebuilt.getUTCMonth() === month - 1 && rebuilt.getUTCDate() === day
  );
}

/**
 * The moment a CAP time names, in ms, or `undefined` when it does not name exactly one: a date that is
 * not in the calendar, a time with no zone, a date alone, an impossible clock time, other text, or a
 * value that is not a string. `T24:00:00` is the next midnight, as in ISO 8601. The years 0000 to 0099
 * name no moment either, because `Date.UTC` reads them as 1900 to 1999: a warning is then kept.
 */
export function capInstantMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !INSTANT.test(value) || !isoDatePartRoundTrips(value)) {
    return undefined;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}
