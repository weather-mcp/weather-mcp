/**
 * Zulu (UTC) time formatting for aviation text — pure, no I/O.
 *
 * Every field is read through the `getUTC*` accessors, so the output never
 * depends on the process time zone (G162). A non-finite input returns
 * `undefined` and the caller omits the line; this module never prints
 * `Invalid Date`.
 */

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function validDate(ms: number): Date | undefined {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    return undefined;
  }
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function datePart(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function timePart(date: Date): string {
  return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}Z`;
}

/** An instant as `YYYY-MM-DD HH:MMZ`, or `undefined` when `ms` is not a usable instant. */
export function formatZulu(ms: number): string | undefined {
  const date = validDate(ms);
  return date === undefined ? undefined : `${datePart(date)} ${timePart(date)}`;
}

/**
 * A range as `YYYY-MM-DD HH:MMZ to HH:MMZ` when both ends fall on one UTC day,
 * and with both dates otherwise. `undefined` when either end is unusable.
 */
export function formatZuluRange(fromMs: number, toMs: number): string | undefined {
  const from = validDate(fromMs);
  const to = validDate(toMs);
  if (from === undefined || to === undefined) {
    return undefined;
  }
  if (datePart(from) === datePart(to)) {
    return `${datePart(from)} ${timePart(from)} to ${timePart(to)}`;
  }
  return `${datePart(from)} ${timePart(from)} to ${datePart(to)} ${timePart(to)}`;
}
