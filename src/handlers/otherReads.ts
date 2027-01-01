/**
 * One block of a summary that asked for the alerts more than once: the MeteoAlarm warnings that another try of the call
 * had and the chosen answer has not. The answers are never mixed (`askAlertsAgainAfter`), so without it such a warning is
 * lost with no word: its document can fail at the later try, or a short list stands in for the full feed.
 *
 * It says nothing on whether a warning is in force, only that another read listed it. It is left out only when its own
 * certain end has passed, or when the chosen answer has it from MeteoAlarm, or one that is equal but for its time of issue
 * (`newestOfEqual`), or prints it by name from MET Norway or NVE. So
 * one that was cancelled, removed or replaced between two reads is named: the text says that it may be, and to look for a
 * certain cancellation here had a fault in each of three reviews.
 *
 * Pure and I/O-free.
 */

import type { MeteoAlarmWarning } from '../types/meteoalarm.js';
import { meteoAlarmContent, meteoAlarmCopySignature, newestOfEqual } from '../services/meteoalarm.js';
import { capSeverityRank, compareByColourThenSeverity } from '../utils/alertOrder.js';
import type { CapReference } from '../utils/capActiveFilter.js';
import { capInstantMs } from '../utils/capTime.js';
import type { AlertNote } from '../utils/unreadParts.js';
import { joinNames, singleLineText } from '../utils/upstreamText.js';
import { capitalize, formatPublishedTime } from './alertText.js';

/** Most warnings that are named; the rest are counted. */
const NAMED_LIMIT = 5;
/** Most areas of one warning; the rest are counted. */
const AREA_LIMIT = 5;

type Notes = ReadonlyArray<AlertNote | undefined>;

const warningsOf = (note?: AlertNote): readonly MeteoAlarmWarning[] => note?.meteoAlarm ?? [];

/** A time in one notation; one that names no certain moment, or has parts below a millisecond, stays as it is. */
function momentOf(time: string | undefined): string | undefined {
  const ms = capInstantMs(time);
  return ms === undefined || /\.\d{4}/.test(time ?? '') ? time : new Date(ms).toISOString();
}

/** The message as far as it is stated: another text is another message. */
const messageOf = ({ identifier, sender, sent }: CapReference): unknown[] => [identifier, sender, momentOf(sent)];

/** The same warning in two reads: all but its words and its areas. A revised headline is no other warning. */
const keyOf = (warning: MeteoAlarmWarning): string => JSON.stringify([...messageOf(warning), meteoAlarmCopySignature({
  ...warning, expires: momentOf(warning.expires), onset: momentOf(warning.onset),
  referenceIdentities: warning.referenceIdentities?.map(reference => ({ ...reference, sent: momentOf(reference.sent) }))
})]);

const contentOf = (warning: MeteoAlarmWarning): string =>
  meteoAlarmContent({ ...warning, expires: momentOf(warning.expires), onset: momentOf(warning.onset) });

/** The warnings of the other tries that the chosen one lacks, each with the areas that it lacks, the highest first. */
function onlyInOthers(notes: Notes, chosenAt: number, nowMs: number): MeteoAlarmWarning[] {
  const chosen = notes[chosenAt];
  const named = new Set(chosen?.named);
  // MET Norway and NVE print an identifier alone: it means this warning when no try lists another message with it (G239)
  const isPrinted = ({ identifier }: MeteoAlarmWarning): boolean => named.has(identifier) &&
    new Set(notes.flatMap(warningsOf).filter(other => other.identifier === identifier).map(other => JSON.stringify(messageOf(other)))).size === 1;
  const told = new Set(warningsOf(chosen).map(contentOf));
  const held = new Map<string, Set<string>>();
  for (const warning of warningsOf(chosen)) {
    held.set(keyOf(warning), new Set([...(held.get(keyOf(warning)) ?? []), ...warning.areaDesc]));
  }
  const found = new Map<string, MeteoAlarmWarning>();
  for (const warning of notes.filter((_, index) => index !== chosenAt).reverse().flatMap(warningsOf)) {
    const key = keyOf(warning);
    const areas = warning.areaDesc.filter(area => !held.get(key)?.has(area));
    // A full millisecond over, because the clock here cuts off what is below one
    const isOver = (capInstantMs(warning.expires) ?? Infinity) < nowMs;
    if (!isOver && !isPrinted(warning) && !told.has(contentOf(warning)) && (areas.length > 0 || !(held.has(key) || found.has(key)))) {
      found.set(key, { ...warning, areaDesc: [...new Set([...(found.get(key)?.areaDesc ?? []), ...areas])] });
    }
  }
  return newestOfEqual([...found.values()]).sort(compareByColourThenSeverity);
}

/** The event stands behind a fixed word: at the start of a list item it could open a heading or a fence (G203). */
function warningLine({ event, colour, severity, areaDesc, sent, expires }: MeteoAlarmWarning): string {
  const level = [capitalize(singleLineText(colour) ?? ''), singleLineText(severity) ?? ''].filter(text => text !== '').join(', ');
  const areas = areaDesc.flatMap(area => singleLineText(area) ?? []);
  const more = areas.length > AREA_LIMIT ? ` and ${areas.length - AREA_LIMIT} more` : '';
  return `- **Warning:** ${singleLineText(event) ?? 'Weather warning'}${level && ` (${level})`}` +
    (areas.length > 0 ? `, for ${joinNames(areas.slice(0, AREA_LIMIT))}${more}` : '') +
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
  const at = notes[chosenAt]?.allClearAt;
  return at === undefined ? `${text.trimEnd()}\n\n${block}` : `${text.slice(0, at)}${block}\n${text.slice(at)}`;
}
