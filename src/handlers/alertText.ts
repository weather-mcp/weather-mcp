/**
 * The texts that the warning lists of `get_alerts` share: published times, level marks, counts, the line on what a
 * limit left out, and the notes on a warning that is drawn beside the point or whose area is not wholly known.
 * Pure. A section in a file of its own (`landslideSection.ts`) cannot import them from `alertsHandler.ts`, which
 * imports the section.
 */

import { singleLineText } from '../utils/upstreamText.js';

export type Detail = 'summary' | 'standard' | 'full';

/** Display caps for the international renderers (country feeds routinely carry 50+ warnings). */
export const STANDARD_DISPLAY_CAP = 10;
export const FULL_DISPLAY_CAP = 25;

/** The area note of a warning whose outline is missing or was not read whole. */
export const UNCERTAIN_AREA_NOTE = 'no usable area published; it may apply to your point';

/**
 * A multi-line upstream prose field worth rendering: a string with something left once controls,
 * zero-width and bidi characters and whitespace are set aside. A blank or controls-only body would
 * otherwise render a fence that looks empty. The fenced text itself is still the raw value.
 */
export function hasText(value: unknown): value is string {
  return singleLineText(value) !== undefined;
}

/**
 * Render a source-published ISO 8601 timestamp in the offset it was
 * published with (`2026-08-13T09:21:00+02:00` → `2026-08-13 09:21 (+02:00)`)
 * — the licence terms favour times as issued, and it skips the NOAA
 * station-timezone side-call entirely. `Z` prints as UTC. A time with no
 * offset prints `(time zone not given)`, never a zone that nobody stated.
 * Unparseable strings render raw. A value that is no text (a number, an object of a
 * damaged feed) is no time and gives `undefined`, never an exception.
 */
export function formatPublishedTime(iso: unknown): string | undefined {
  if (typeof iso !== 'string' || iso === '') {
    return undefined;
  }
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(iso);
  if (!match) {
    return singleLineText(iso);
  }
  const [, date, time, offset] = match;
  const zone = offset === undefined ? 'time zone not given' : offset === 'Z' ? 'UTC' : offset;
  return `${date} ${time} (${zone})`;
}

export function capSeverityEmoji(severity: string | undefined): string {
  return severity === 'Extreme' ? '🔴' :
         severity === 'Severe' ? '🟠' :
         severity === 'Moderate' ? '🟡' :
         severity === 'Minor' ? '🔵' : '⚪';
}

export function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * "…and N more warnings, mostly Minor" remainder line for capped lists. When a
 * severity more severe than the most common one is left out, the line names it too.
 * `severityRank` ranks the caller's severity words, lower being more severe; it is
 * required for the same reason as `detail`.
 * Typed on the only field it reads so every CAP-shaped renderer can share it. It
 * reads no colour itself: `note` is a finished text for the place after the number,
 * and only MeteoAlarm gives one (`leftOutColours`).
 * `detail` is required rather than defaulted so a renderer that forgets it is a
 * compile error: at detail="full" the cap cannot be raised any further, so the
 * "use detail=full" hint would tell the reader to do what they have already done.
 */
export function remainderNote(
  remainder: Array<{ severity?: string }>,
  noun: string,
  detail: Detail,
  severityRank: (severity: string) => number,
  note = ''
): string {
  const counts = new Map<string, number>();
  for (const warning of remainder) {
    const severity = singleLineText(warning.severity) ?? 'Unknown';
    counts.set(severity, (counts.get(severity) ?? 0) + 1);
  }
  let top = 'Unknown';
  let topCount = -1;
  for (const [severity, count] of counts) {
    if (count > topCount) {
      top = severity;
      topCount = count;
    }
  }
  let highest = top;
  for (const severity of counts.keys()) {
    if (severityRank(severity) < severityRank(highest)) {
      highest = severity;
    }
  }
  const including = highest !== top ? `, including ${counts.get(highest)} ${highest}` : '';
  const plural = remainder.length > 1 ? 's' : '';
  const hint = detail !== 'full' ? ` Use detail="full" to see more.` : '';
  return `*…and ${remainder.length} more ${noun}${plural}${note}, mostly ${top}${including}.${hint}*\n\n`;
}

/**
 * " (2 red, 17 orange)" for the red and orange warnings left out, or '' when there is none.
 * The list is ordered by colour, so its cut can leave out orange warnings unseen. A missing or
 * unknown colour is not counted and never named. Compared with the two words only (G117).
 */
export function leftOutColours(remainder: Array<{ colour?: string }>): string {
  const parts = ['red', 'orange'].flatMap(colour => {
    const count = remainder.filter(warning => warning.colour === colour).length;
    return count > 0 ? [`${count} ${colour}`] : [];
  });
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

/** "Orange: 1 | Yellow: 2", in the order of the list. MeteoAlarm's colour is text from the feed. */
export function colourCounts(entries: ReadonlyArray<{ colour?: string }>): string {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const colour = singleLineText(entry.colour);
    const label = colour ? capitalize(colour) : 'Unknown';
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) => `${label}: ${count}`).join(' | ');
}

/** The area note of a warning that is for the point although it is drawn beside it. */
export function nearAreaNote(nearKm: number): string {
  return `drawn beside your point, within ${nearKm} km, not over it`;
}

/** Under the heading of a group for the point: how many of its warnings are drawn beside it. */
export function nearCountLine(near: number, nearKm: number | undefined): string {
  return near > 0
    ? `*${near} of them ${near === 1 ? 'is' : 'are'} not drawn over your point, but within ${nearKm} km of it.*\n\n`
    : '';
}

/** Under the heading of a group for the point: how many of its warnings have an area that is not wholly known. */
export function uncertainCountLine(uncertain: number): string {
  if (uncertain === 0) {
    return '';
  }
  return uncertain === 1
    ? '*1 of them has no usable area published, so it may apply to your point.*\n\n'
    : `*${uncertain} of them have no usable area published, so they may apply to your point.*\n\n`;
}
