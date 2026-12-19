/**
 * Reading the dates that HTTP servers send in headers (`Retry-After`, `Expires`, `Date`). Pure: a
 * function that needs the clock takes it as a parameter.
 */

/** The one date form that HTTP servers send, such as `Tue, 15 Dec 2026 13:00:00 GMT`. */
const HTTP_DATE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/** The epoch milliseconds of an HTTP date, or undefined for anything else, a header's `0` included. */
export function parseHttpDateMs(value: unknown): number | undefined {
  // The form is tested first, because `Date.parse` accepts text such as `-5`. The second test is
  // for a date that does not exist: `Date.parse` reads 31 February as a day in March (G272).
  if (typeof value !== 'string' || !HTTP_DATE.test(value)) return undefined;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) || at.toUTCString() !== value ? undefined : at.getTime();
}

/**
 * How long after it arrived an answer stays current, from its `Expires` and `Date` headers. 0 when
 * `Expires` is missing, unreadable or not in the future.
 *
 * The length comes from two server times, so a wrong local clock does not change it. `nowMs` is
 * used only when there is no readable `Date`.
 */
export function expiresLifetimeMs(expires: unknown, date: unknown, nowMs: number): number {
  const expiresAt = parseHttpDateMs(expires);
  if (expiresAt === undefined) return 0;
  return Math.max(0, expiresAt - (parseHttpDateMs(date) ?? nowMs));
}
