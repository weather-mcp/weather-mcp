/**
 * The ends that an English text of MET Malaysia gives, for a comparison with the published ones. Written apart from the
 * reader in `src/utils/malaysiaWarnings.ts`, so that one wrong rule cannot hide in both.
 */

const DAY_MS = 86_400_000;

/** `latestMs`: the last end; a day with no hour is its last second. `unread`: each "until" that has another form. */
export function endsInText(text: string): { latestMs: number | undefined; unread: string[] } {
  const ends: number[] = [];
  const unread: string[] = [];
  for (const { index } of text.matchAll(/\buntil\b/gi)) {
    const rest = text.slice(index);
    const found = /^until (?:(\d+):(\d+) (AM|PM); )?\w+day, (\d+) (\w+) (\d{4})/i.exec(rest);
    const midnight = found ? Date.parse(`${found[4]} ${found[5]} ${found[6]} 00:00:00 GMT+0800`) : NaN;
    if (!found || Number.isNaN(midnight)) {
      unread.push(rest.slice(0, 60));
      continue;
    }
    const [, hour, minute, half] = found;
    ends.push(hour
      ? midnight + (((Number(hour) % 12) + (half.toUpperCase() === 'PM' ? 12 : 0)) * 60 + Number(minute)) * 60_000
      : midnight + DAY_MS - 1000);
  }
  return { latestMs: ends.length > 0 ? Math.max(...ends) : undefined, unread };
}
