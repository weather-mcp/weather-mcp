/**
 * One block of a summary that asked for the alerts more than once: the MeteoAlarm warnings that another try of the call
 * had and the chosen answer has not. The answers are never mixed (`askAlertsAgainAfter`), so without it such a warning is
 * lost with no word: its document can fail at the later try, or a short list stands in for the full feed.
 *
 * It says nothing on whether a warning is in force, only that another read listed it, so it needs no proof that one is.
 * A warning is left out only when it is certainly over: its own end has passed, or a try has it in `over`. That names an
 * identifier alone, so it counts only for one that a single sender uses (G239). Everything else is named: a removed
 * warning, a replaced one, and one that a short list cancels, because `over` has no `Cancel` of a short list.
 *
 * Pure and I/O-free.
 */

import type { MeteoAlarmWarning } from '../types/meteoalarm.js';
import { meteoAlarmCopySignature } from '../services/meteoalarm.js';
import { compareByColourThenSeverity } from '../utils/alertOrder.js';
import { capInstantMs } from '../utils/capTime.js';
import type { AlertNote } from '../utils/unreadParts.js';
import { singleLineText } from '../utils/upstreamText.js';
import { capitalize, formatPublishedTime } from './alertText.js';

/** Most warnings that are named; the rest are counted. */
const NAMED_LIMIT = 5;
/** Most areas of one warning; the rest are counted. */
const AREA_LIMIT = 5;

/** The ✅ lines of a MeteoAlarm answer. The block then stands directly above, because it contradicts them. */
const METEOALARM_ALL_CLEAR = /^✅ \*\*No active (?:MeteoAlarm weather warnings|weather alerts) for /m;

const warningsOf = (note?: AlertNote): readonly MeteoAlarmWarning[] => note?.meteoAlarm ?? [];

/** The same warning in two reads: all but its words and its areas. A revised headline is no other warning. */
const keyOf = (warning: MeteoAlarmWarning): string =>
  JSON.stringify([warning.identifier, warning.sender, warning.sent, meteoAlarmCopySignature(warning)]);

/** The warnings of `others` (the newest last) that `chosen` lacks, each with the areas that it lacks, the highest first. */
function onlyInOthers(chosen: AlertNote | undefined, others: ReadonlyArray<AlertNote | undefined>, nowMs: number): MeteoAlarmWarning[] {
  const notes = [chosen, ...others];
  const senders = new Map<string, Set<string | undefined>>();
  for (const { identifier, sender } of notes.flatMap(warningsOf)) {
    senders.set(identifier, (senders.get(identifier) ?? new Set()).add(sender));
  }
  const over = new Set(notes.flatMap(note => note?.parts ?? []).flatMap(part => (part.over ?? []).filter(id => !part.shown.includes(id))));
  // A warning of MET Norway or NVE has one identifier in both lists, and the chosen answer can show it from theirs
  const elsewhere = new Set((chosen?.parts ?? []).filter(({ name }) => name !== 'meteoalarm').flatMap(({ shown, printed }) =>
    printed ? printed.flatMap(({ id, words }) => (words === undefined ? [] : id)) : shown));
  const held = new Map<string, Set<string>>();
  for (const warning of warningsOf(chosen)) {
    held.set(keyOf(warning), new Set([...(held.get(keyOf(warning)) ?? []), ...warning.areaDesc]));
  }
  const found = new Map<string, MeteoAlarmWarning>();
  for (const warning of [...others].reverse().flatMap(warningsOf)) {
    const { identifier, expires, areaDesc } = warning;
    const key = keyOf(warning);
    const areas = areaDesc.filter(area => !held.get(key)?.has(area));
    const isOver = (capInstantMs(expires) ?? Infinity) <= nowMs || (over.has(identifier) && senders.get(identifier)?.size === 1);
    if (!isOver && !elsewhere.has(identifier) && (areas.length > 0 || !(held.has(key) || found.has(key)))) {
      found.set(key, { ...warning, areaDesc: [...new Set([...(found.get(key)?.areaDesc ?? []), ...areas])] });
    }
  }
  return [...found.values()].sort(compareByColourThenSeverity);
}

function warningLine({ event, colour, severity, areaDesc, sent, expires }: MeteoAlarmWarning): string {
  const level = [capitalize(singleLineText(colour) ?? ''), singleLineText(severity) ?? ''].filter(text => text !== '').join(', ');
  const areas = areaDesc.flatMap(area => singleLineText(area) ?? []);
  const more = areas.length > AREA_LIMIT ? ` and ${areas.length - AREA_LIMIT} more` : '';
  return `- ${singleLineText(event) ?? 'Weather warning'}${level && ` (${level})`}` +
    (areas.length > 0 ? `, for ${areas.slice(0, AREA_LIMIT).join('; ')}${more}` : '') +
    `, issued ${formatPublishedTime(sent) ?? '(time not stated)'}, until ${formatPublishedTime(expires) ?? '(end not stated)'}\n`;
}

/** `text`, the chosen alerts answer, with the block on what only `others` had; the same text when there is nothing to name. */
export function withOtherReads(text: string, chosen: AlertNote | undefined, others: ReadonlyArray<AlertNote | undefined>, nowMs: number): string {
  const lost = onlyInOthers(chosen, others, nowMs);
  if (lost.length === 0) {
    return text;
  }
  const [them, they] = lost.length === 1 ? ['1 warning', 'It'] : [`${lost.length} warnings`, 'Each'];
  const rest = lost.length - NAMED_LIMIT;
  const block =
    `⚠️ **Another read of MeteoAlarm in this same call also listed ${them} that this answer does not have in the same form. ` +
    `This is not an all-clear.** ${they} may be over, changed or replaced by now. Check https://www.meteoalarm.org.\n\n` +
    lost.slice(0, NAMED_LIMIT).map(warningLine).join('') + (rest > 0 ? `- …and ${rest} more\n` : '');
  const allClearAt = text.search(METEOALARM_ALL_CLEAR);
  return allClearAt < 0 ? `${text.trimEnd()}\n\n${block}` : `${text.slice(0, allClearAt)}${block}\n${text.slice(allClearAt)}`;
}
