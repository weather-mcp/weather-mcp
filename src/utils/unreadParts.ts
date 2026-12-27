/**
 * A private note on an alerts answer: how many of its parts could not be read.
 *
 * An alerts answer can be made of several sources (MeteoAlarm with NVE, one feed per language). When one of
 * them fails, the answer says so in its own words and is no error. `get_weather_summary` can still ask once
 * more, so it has to know. The note is not in the answer: weak keys on the result object, as
 * `markSkippedBackoff` (`toolBudget.ts`), so no caller and no text can show it, and it goes with the answer.
 *
 * Pure and I/O-free.
 */

export interface UnreadParts {
  /** How many parts are missing. At least 1. */
  count: number;
  /**
   * Set when a part was left because its wait ended: the instant (`performance.now()`) at which the request
   * behind it is over. Until then another try joins that same request, so it can only fail again.
   */
  busyUntil?: number;
}

const notes = new WeakMap<object, UnreadParts>();

/** Note `parts` on `answer` and return it, the same object. A count of 0 notes nothing. */
export function withUnreadParts<T extends object>(answer: T, parts: UnreadParts): T {
  if (parts.count > 0) {
    notes.set(answer, parts);
  }
  return answer;
}

/** What `withUnreadParts` noted on `answer`; undefined when every part was read, or nobody noted it. */
export function unreadPartsOf(answer: object): UnreadParts | undefined {
  return notes.get(answer);
}
