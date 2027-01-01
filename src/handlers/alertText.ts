/**
 * The texts that the warning lists of `get_alerts` share: published times, level marks, counts, the line on what a
 * limit left out, and the notes on a warning that is drawn beside the point or whose area is not wholly known.
 * Pure. A section in a file of its own (`landslideSection.ts`) cannot import them from `alertsHandler.ts`, which
 * imports the section.
 */

import { isHighestLevel } from '../utils/alertOrder.js';
import { decodeDoubledAmpersand, singleLineText } from '../utils/upstreamText.js';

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

/** How many characters of a hazard's name a line prints. */
const HAZARD_NAME_CHARS = 80;

/** What a name must not have on the line of hazards, and what stands there instead: the same look, but no Markdown. */
const HAZARD_NAME_MARKS: ReadonlyArray<readonly [RegExp, string]> = [
  [/[|｜¦│∣]/g, '/'], // Stands between two names.
  [/\\/g, '/'],
  [/`/g, "'"],
  [/\*|[✅✔✓☑🗸🗹]\uFE0F?/gu, ''], // A check mark is the sign of an all-clear in these answers.
  [/_/g, ' '],
  [/~/g, '∼'],
  [/\[/g, '('],
  [/\]/g, ')'],
  [/</g, '‹'],
  [/>/g, '›']
];

/**
 * A publisher's name as the line of hazards prints it, but for its length: nothing in it formats, strikes out or looks
 * like something outside it. An ordinary name stays as published. An entity (`&#124;`) would show as its character, so
 * it is parted last, when no removed mark can complete one; `&amp;` is only a `&` that was escaped twice.
 */
export function hazardName(name: string | undefined): string | undefined {
  const plain = HAZARD_NAME_MARKS.reduce((text, [mark, instead]) => text.replace(mark, instead), decodeDoubledAmpersand(name ?? ''));
  return singleLineText(plain)?.replace(/&(?=#?\w+;)/g, '& ');
}

/** `name` with at most `HAZARD_NAME_CHARS` characters. */
export function cutHazardName(name: string): string {
  const chars = [...name];
  return chars.length > HAZARD_NAME_CHARS ? `${chars.slice(0, HAZARD_NAME_CHARS).join('').trimEnd()}…` : name;
}

/** How many of the gravest warnings have a line of their own at detail="summary". */
const GRAVEST_CAP = 3;

/** One warning for the lines of the gravest ones. `times` has the labels and the texts that `get_alerts` prints for it. */
export interface GravestEntry {
  colour?: string;
  severity?: string;
  name?: string;
  /** Why it is for the point although it is not known to be drawn over it. */
  note?: string;
  times: ReadonlyArray<readonly [label: string, text: string | undefined]>;
}

/**
 * At detail="summary", where the warnings are only counted: a line with the start and the end for each of the gravest
 * ones for the point, three at most, then the count of the others of these levels. Only the highest levels have a line
 * (`isHighestLevel`), those drawn over the point first. Warnings whose lines are the same share one. '' when none has a time.
 * Like the line of hazards it is never in the private note, so it has no say in the summary's choice between tries.
 *
 * `entries` has the most severe first. `printed` are those that a line stands for.
 */
export function gravestWarnings<T extends GravestEntry>(entries: readonly T[]): { lines: string; printed: T[] } {
  const grave = entries.filter(isHighestLevel);
  if (!grave.some(({ times }) => times.some(([, text]) => text !== undefined))) {
    return { lines: '', printed: [] };
  }
  grave.sort((a, b) => Number(a.note !== undefined) - Number(b.note !== undefined));
  const levelOf = ({ colour, severity }: T): string => (colour === 'red' ? 'Red' : severity ?? 'Unknown');
  const byText = new Map<string, { entry: T; times: string; same: T[] }>();
  for (const entry of grave) {
    const times = entry.times.flatMap(([label, text]) => (text === undefined ? [] : [`**${label}:** ${text}`])).join(' | ');
    const key = JSON.stringify([levelOf(entry), entry.name, entry.note, times]);
    const known = byText.get(key);
    if (known) {
      known.same.push(entry);
    } else {
      byText.set(key, { entry, times, same: [entry] });
    }
  }
  const groups = [...byText.values()];
  const shown = groups.slice(0, GRAVEST_CAP);
  const lines = shown.map(({ entry, times, same }) => {
    const notes = [...(same.length > 1 ? [`${same.length} warnings`] : []), ...(entry.note === undefined ? [] : [entry.note])];
    return `- ${levelOf(entry)}: ${cutHazardName(hazardName(entry.name) ?? 'not named')}` +
      `${notes.length > 0 ? ` (${notes.join('; ')})` : ''} — ${times === '' ? 'start and end not given' : times}\n`;
  });
  const rest = new Map<string, number>();
  for (const { same } of groups.slice(GRAVEST_CAP)) {
    rest.set(levelOf(same[0]), (rest.get(levelOf(same[0])) ?? 0) + same.length);
  }
  if (rest.size > 0) {
    lines.push(`- …and ${[...rest].map(([level, count]) => `${count} more ${level}`).join(', ')}\n`);
  }
  return { lines: lines.join(''), printed: shown.flatMap(({ same }) => same) };
}
