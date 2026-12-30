/**
 * One block of a summary that asked for the alerts more than once: the MeteoAlarm warnings that another try of the call
 * had and the chosen answer has not. The answers are never mixed (`askAlertsAgainAfter`), so without it such a warning is
 * lost with no word: its document can fail at the later try, or a short list stands in for the full feed.
 *
 * It says nothing on whether a warning is in force, only that another read listed it, so it needs no proof that one is.
 * **In any doubt the warning is named.** It is left out only when its own end has passed, when a try proves that this very
 * message is over (`provenEnds`), or when the chosen answer prints it by name from MET Norway or NVE. So a removed or replaced
 * warning is named, and so is one that a short list cancels, because no try notes a `Cancel` of a short list.
 *
 * Pure and I/O-free.
 */

import type { MeteoAlarmWarning } from '../types/meteoalarm.js';
import { meteoAlarmCopySignature } from '../services/meteoalarm.js';
import { capSeverityRank, compareByColourThenSeverity } from '../utils/alertOrder.js';
import type { CapReference } from '../utils/capActiveFilter.js';
import { capInstantMs } from '../utils/capTime.js';
import type { AlertNote } from '../utils/unreadParts.js';
import { singleLineText } from '../utils/upstreamText.js';
import { capitalize, formatPublishedTime } from './alertText.js';

/** Most warnings that are named; the rest are counted. */
const NAMED_LIMIT = 5;
/** Most areas of one warning; the rest are counted. */
const AREA_LIMIT = 5;

type Notes = ReadonlyArray<AlertNote | undefined>;

const warningsOf = (note?: AlertNote): readonly MeteoAlarmWarning[] => note?.meteoAlarm?.warnings ?? [];

/**
 * A time in one notation, when it names one certain moment. One with parts below a millisecond stays as it is, because the
 * clock here would cut them off.
 */
function momentOf(time: string | undefined): string | undefined {
  const ms = capInstantMs(time);
  if (time === undefined || ms === undefined) {
    return undefined;
  }
  return /\.\d{4}/.test(time) ? time : new Date(ms).toISOString();
}

/** Every full time in `text` in one notation, so that `Z` and `+01:00` make no second warning. */
const withMoments = (text: string): string =>
  text.replace(/(?<![\w.:+-])\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})(?![\w.:+-])/g, time => momentOf(time) ?? time);

/** The message as far as it is stated: another text is another message. */
const messageOf = ({ identifier, sender, sent }: CapReference): string => JSON.stringify([identifier, sender, momentOf(sent) ?? sent]);

/** The same warning in two reads: all but its words and its areas. A revised headline is no other warning. */
const keyOf = (warning: MeteoAlarmWarning): string => messageOf(warning) + withMoments(meteoAlarmCopySignature(warning));

/** Whether an end can be proven for it: it has an identifier, a sender and a time of issue that names one certain moment. */
const isCertain = ({ identifier, sender, sent }: CapReference): boolean =>
  identifier.trim() !== '' && (sender ?? '').trim() !== '' && momentOf(sent) !== undefined;

/** Every identifier that a source of this try lists as a warning, or names as one that it could not read. */
const listedIds = (note?: AlertNote): string[] => [
  ...warningsOf(note).map(({ identifier }) => identifier),
  ...(note?.parts ?? []).flatMap(({ shown, printed = [] }) => [...shown, ...printed.map(({ id }) => id)])
];

/**
 * The messages that MeteoAlarm's own list has as over, with nothing against it: no source of the same try or of a later one
 * lists the identifier, and none of these MeteoAlarm lists has an entry that could not be read. MET Norway and NVE state an
 * identifier alone, which can be that of another sender (G239), so an end of theirs counts for nothing here.
 */
function provenEnds(notes: Notes): Set<string> {
  return new Set(notes.flatMap((note, index) => {
    const since = notes.slice(index);
    const listed = new Set(since.flatMap(listedIds));
    return since.some(later => later?.meteoAlarm?.hasUnread)
      ? []
      : (note?.meteoAlarm?.ends ?? []).filter(end => isCertain(end) && !listed.has(end.identifier)).map(messageOf);
  }));
}

/** The warnings of the other tries that the chosen one lacks, each with the areas that it lacks, the highest first. */
function onlyInOthers(notes: Notes, chosenAt: number, nowMs: number): MeteoAlarmWarning[] {
  const chosen = notes[chosenAt];
  const ends = provenEnds(notes);
  const named = new Set(chosen?.named);
  // MET Norway and NVE print an identifier alone: it means this warning when no entry of any try gives it to another message
  const isPrinted = ({ identifier }: MeteoAlarmWarning): boolean => named.has(identifier) &&
    new Set(notes.flatMap(note => note?.meteoAlarm?.messages ?? []).filter(message => message.identifier === identifier).map(messageOf)).size === 1;
  const held = new Map<string, Set<string>>();
  for (const warning of warningsOf(chosen)) {
    held.set(keyOf(warning), new Set([...(held.get(keyOf(warning)) ?? []), ...warning.areaDesc]));
  }
  const found = new Map<string, MeteoAlarmWarning>();
  for (const warning of notes.filter((_, index) => index !== chosenAt).reverse().flatMap(warningsOf)) {
    const key = keyOf(warning);
    const areas = warning.areaDesc.filter(area => !held.get(key)?.has(area));
    const isOver = (capInstantMs(warning.expires) ?? Infinity) <= nowMs || ends.has(messageOf(warning));
    if (!isOver && !isPrinted(warning) && (areas.length > 0 || !(held.has(key) || found.has(key)))) {
      found.set(key, { ...warning, areaDesc: [...new Set([...(found.get(key)?.areaDesc ?? []), ...areas])] });
    }
  }
  return [...found.values()].sort(compareByColourThenSeverity);
}

/** The event stands behind a fixed word: at the start of a list item it could open a heading or a fence (G203). */
function warningLine({ event, colour, severity, areaDesc, sent, expires }: MeteoAlarmWarning): string {
  const level = [capitalize(singleLineText(colour) ?? ''), singleLineText(severity) ?? ''].filter(text => text !== '').join(', ');
  const areas = areaDesc.flatMap(area => singleLineText(area) ?? []);
  const more = areas.length > AREA_LIMIT ? ` and ${areas.length - AREA_LIMIT} more` : '';
  return `- **Warning:** ${singleLineText(event) ?? 'Weather warning'}${level && ` (${level})`}` +
    (areas.length > 0 ? `, for ${areas.slice(0, AREA_LIMIT).join('; ')}${more}` : '') +
    `, issued ${formatPublishedTime(sent) ?? '(time not stated)'}, until ${formatPublishedTime(expires) ?? '(end not stated)'}\n`;
}

/** The count of those left out, with their highest severity when it is above that of each one named (G372). */
function restLine(named: readonly MeteoAlarmWarning[], rest: readonly MeteoAlarmWarning[]): string {
  if (rest.length === 0) {
    return '';
  }
  const rankOf = (warnings: readonly MeteoAlarmWarning[]): number => Math.min(...warnings.map(({ severity }) => capSeverityRank(severity)));
  const top = rankOf(rest);
  const highest = rest.filter(({ severity }) => capSeverityRank(severity) === top);
  return `- …and ${rest.length} more${top < rankOf(named) ? `, including ${highest.length} ${highest[0].severity}` : ''}\n`;
}

/**
 * `text`, the answer of the try `notes[chosenAt]`, with the block on what only the other tries had; the same text when there
 * is nothing to name. `notes` has one entry for each try, in their order. The place is the one that the renderer noted for
 * its ✅, because the block contradicts it, else the end of the answer; never one found in the text.
 */
export function withOtherReads(text: string, notes: Notes, chosenAt: number, nowMs: number): string {
  const lost = onlyInOthers(notes, chosenAt, nowMs);
  if (lost.length === 0) {
    return text;
  }
  const [them, they] = lost.length === 1 ? ['1 warning', 'It'] : [`${lost.length} warnings`, 'Each'];
  const named = lost.slice(0, NAMED_LIMIT);
  const block =
    `⚠️ **Another read of MeteoAlarm in this same call also listed ${them} that this answer does not have in the same form. ` +
    `This is not an all-clear.** ${they} may be over, changed or replaced by now. Check https://www.meteoalarm.org.\n\n` +
    named.map(warningLine).join('') + restLine(named, lost.slice(NAMED_LIMIT));
  const at = notes[chosenAt]?.meteoAlarm?.allClearAt;
  return at === undefined ? `${text.trimEnd()}\n\n${block}` : `${text.slice(0, at)}${block}\n${text.slice(at)}`;
}
