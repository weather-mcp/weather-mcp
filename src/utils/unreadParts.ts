/**
 * A private note on an alerts answer: from which sources it is made, which warnings it shows from each, and how
 * much of each could not be read. And the choice between two answers of one call, made from their notes.
 *
 * An alerts answer can be made of several sources (MeteoAlarm with NVE, one feed per language). When one of
 * them fails, the answer says so in its own words and is no error. `get_weather_summary` can still ask once
 * more, so it has to know. The note is not in the answer: weak keys on the result object, as
 * `markSkippedBackoff` (`toolBudget.ts`), so no caller and no text can show it, and it goes with the answer.
 *
 * Pure and I/O-free.
 */

import type { MeteoAlarmWarning } from '../types/meteoalarm.js';
import { highestCapColour, type CapWarningColour } from './capActiveFilter.js';

/**
 * What one warning says, for a source that can give one identifier to different warnings (G239). `text` is all of it
 * but the areas. Those stay apart, because the copies of one message are one warning with the areas of all, so a
 * copy that was not read takes only its area away.
 */
export interface WarningContent {
  text: string;
  areas: readonly string[];
  /** When it ends (ms). Absent when it has no end, or one that names no certain moment. */
  endsMs?: number;
  /**
   * What the answer shows of it, or decides by, that is not in `text`: its drawn area, and printed fields such as the
   * sender. Read only when another answer than that of v1.127.0 would be shown (`nextChoice`).
   */
  alsoShown?: unknown;
  /** The answer places it away from the point. Read by `withLostWarning` alone, as in `AlertPart.printed`. */
  isAway?: true;
}

export interface AlertPart {
  /** The source, the same word in every answer that reads it. */
  name: string;
  /** How much another try could still bring: 1 for a source that failed, or the number of documents not reached. */
  missing: number;
  /**
   * The documents that were answered with a refusal or with nothing usable. That can pass, so they are worth one
   * more try, but not a second one: a document that is refused for good would hold every summary.
   */
  refused?: number;
  /** The whole source was read, so a warning that is not in `shown` is over. */
  whole: boolean;
  /** The identifiers of the warnings that the answer shows from this source. */
  shown: readonly string[];
  /** The content of the same warnings, in the same order. */
  contents?: readonly WarningContent[];
  /**
   * The same two lists by the language that each document states, for a source with one feed per language. `shown` goes
   * by the feed that a warning was read from. A warning whose stated language has no part that was read is in none.
   */
  asStated?: Pick<AlertPart, 'shown' | 'contents'>;
  /**
   * A source that v1.127.0 did not read. It has no say in `AlertsChoice.asBefore`, so neither its failure nor what it
   * shows can take a warning of another source away.
   */
  isAddition?: true;
  /** The source failed at this try, and what it shows is from an earlier try of the same call. Read by `withoutEarlier` alone. */
  isEarlier?: true;
  /** What it shows is a level, not a warning (NVE's avalanche danger). `withLostWarning` can leave it out for a warning. */
  isLevel?: true;
  /** For a level: the first day that was asked for, also when that day could not be read. */
  firstDay?: string;
  /** The messages that the source itself says are over: cancelled, green or a test. Read by `withLostWarning` alone. */
  over?: readonly string[];
  /**
   * For a source without `contents`, what the answer prints of it: each warning with its words (that can be fewer than
   * `shown` has) and its certain end, and each message that it names but could not read, with no words. For a level, each
   * day that was read, with what it says, also when that is no rating. Read by `withLostWarning` alone.
   */
  printed?: ReadonlyArray<{ id: string; words?: string; title?: string; endsMs?: number; isAway?: true }>;
}

/** A warning of a national feed as `AlertNote` names it: the first fields of its `WarningContent`. */
export interface ListedWarning extends Pick<WarningContent, 'text' | 'areas' | 'endsMs'> {
  /**
   * A line or a headline, not an entry of its own: a translation under another warning, without its own area (at `standard`
   * only its headline), or a line of Mexico's list of warnings not drawn over the point.
   */
  isLine?: true;
  /** In a block of an earlier try. */
  isEarlier?: true;
  /**
   * The publisher's own colour. Not in `text`: a copy that only one try read can raise it, and the warning is the same one.
   */
  colour?: CapWarningColour;
  /** Where one entry can stand for several warnings (the naming block): the time of issue, sender and link that it prints. */
  byline?: string;
}

export interface AlertNote {
  parts: readonly AlertPart[];
  /** The warnings of MeteoAlarm that the answer prints or counts. Read by `withOtherReads` alone, after the choice. */
  meteoAlarm?: readonly MeteoAlarmWarning[];
  /** Where the ✅ of the answer starts in its text, from every renderer that can print one; absent when it has none. Read by `withOtherReads` alone. */
  allClearAt?: number;
  /**
   * The identifiers of the warnings of MET Norway and NVE that the answer prints by name, not those that it only counts.
   * Read by `withOtherReads` alone.
   */
  named?: readonly string[];
  /**
   * For a national feed: the warnings that the answer prints, not those that it only counts beyond its display limit. At
   * `summary` only the lines of Mexico's list can be in it, because the rest is counted there. Read by `printsAllOf` alone.
   */
  listed?: readonly ListedWarning[];
  /**
   * For a national feed that names the areas of the warnings it does not print: each area in that line, as it stands after
   * the limit, in lower case, with the warnings that have it. Read by `withSomeKept` alone.
   */
  areasNamed?: ReadonlyArray<{ area: string; texts: readonly string[] }>;
  /**
   * For a national feed: the warnings for this place, printed or only counted. Over the point, at country level, beside it,
   * naming it, in Mexico's list, their translations, and what an earlier try gave. Never those elsewhere, so an answer with
   * one of these has no ✅. Read by `hasMoreForPlace`, and for the colours by the answer that stands in place of this one.
   */
  forPlace?: readonly ListedWarning[];
  /**
   * For a national feed in a summary: makes the same answer from the read that is completed with documents of earlier tries
   * (`withKeptDocuments`), as it is at that moment. `askAlertsAgainAfter` alone calls it, after the choice, so it moves no try.
   * `inPlaceOf` is the note of the chosen answer: what that one prints of a failed edition is printed here too, also when it is over.
   */
  withKept?: (inPlaceOf?: AlertNote) => Promise<{ content: Array<{ type: string; text: string }> } | undefined>;
  /**
   * The same without the documents that take something away, for when the answer of `withKept` lacks a warning that the
   * chosen one prints: a `Cancel` or an `Update` of it, or a warning that makes a translation line of it. Each document is
   * judged alone, in an answer that has it and the kept ones that the chosen answer shows. `printsAll` is that judgement.
   * The documents left out are still counted as not loaded. Undefined when none can be added.
   */
  withSomeKept?: (
    inPlaceOf: AlertNote,
    printsAll: (answer: { content: Array<{ type: string; text: string }> }) => boolean
  ) => Promise<{ content: Array<{ type: string; text: string }> } | undefined>;
  /**
   * Set when a part was left because its wait ended: the instant (`performance.now()`) at which the request
   * behind it is over. Until then another try joins that same request, so it can only fail again.
   */
  busyUntil?: number;
  /**
   * Set when an addition was left because its wait ended. Its request still runs, so another try can only wait for it
   * again. An addition is not worth that time: it is then no reason to ask again (`lacksAddition`).
   */
  additionBusy?: true;
  /** To call just before another try: without it, a cache would give the same answer with the same gap. */
  prepareAgain?: () => void;
}

const notes = new WeakMap<object, AlertNote>();

/** Note `note` on `answer`, beside what is noted on it already, and return it, the same object. */
export function withAlertNote<T extends object>(answer: T, note: AlertNote): T {
  const before = notes.get(answer);
  notes.set(answer, { ...before, ...note, parts: [...(before?.parts ?? []), ...note.parts] });
  return answer;
}

/** What `withAlertNote` noted on `answer`; undefined when nobody did. */
export function alertNoteOf(answer: object): AlertNote | undefined {
  return notes.get(answer);
}

/** The identifier of each warning, or its whole content where it has none. */
export function warningIds<T>(warnings: readonly T[], idOf: (warning: T) => unknown): string[] {
  return warnings.map(warning => {
    const id = idOf(warning);
    return typeof id === 'string' && id !== '' ? id : JSON.stringify(warning);
  });
}

/** One try of the alerts. `lookupFailed`: it was routed without the country, because that lookup failed. */
export interface NotedAnswer {
  note?: AlertNote;
  lookupFailed: boolean;
}

export function missingOf({ note }: NotedAnswer): number {
  return (note?.parts ?? []).reduce((sum, part) => sum + part.missing + (part.refused ?? 0), 0);
}

/** Whether another try can bring more: a part is missing, or the place was not looked up. */
export function lacksSomething(answer: NotedAnswer): boolean {
  return answer.lookupFailed || missingOf(answer) > 0;
}

/** Whether it is worth asking a second time: not for documents that were refused alone. */
export function lacksMoreThanRefused({ note, lookupFailed }: NotedAnswer): boolean {
  return lookupFailed || (note?.parts ?? []).some(part => part.missing > 0);
}

/** `answer` as v1.127.0 noted it. */
export function withoutAdditions({ note, lookupFailed }: NotedAnswer): NotedAnswer {
  return { note: note && { ...note, parts: note.parts.filter(part => !part.isAddition) }, lookupFailed };
}

/** Whether an addition of `answer` failed, so that another try could read it. Not when one of them still runs. */
export function lacksAddition({ note }: NotedAnswer): boolean {
  return !note?.additionBusy && (note?.parts ?? []).some(part => part.isAddition && part.missing > 0);
}

/**
 * A test for the warnings of the source `name`: whether `parts` have the warning too. Two warnings of one source are one
 * only when their contents agree too, where the source gives them. Between two sources the identifier decides, because
 * each words a warning in its own way.
 */
function heldBy(parts: readonly AlertPart[], name: string): (id: string, content?: WarningContent) => boolean {
  const ids = new Set<string>();
  const idsBesideContents = new Set<string>();
  const areasByText = new Map<string, Set<string>>();
  for (const part of parts) {
    const compared = part.name === name ? part.contents : undefined;
    part.shown.forEach(id => (compared ? idsBesideContents : ids).add(id));
    for (const { text, areas } of compared ?? []) {
      areasByText.set(text, new Set([...(areasByText.get(text) ?? []), ...areas]));
    }
  }
  return (id, content) => {
    if (ids.has(id)) {
      return true;
    }
    if (!content) {
      return idsBesideContents.has(id);
    }
    const areas = areasByText.get(content.text);
    return areas !== undefined && content.areas.every(area => areas.has(area));
  };
}

const hasEndedAt = (nowMs: number, content?: WarningContent): boolean => content?.endsMs !== undefined && content.endsMs <= nowMs;

/**
 * What `answer` shows and `other` does not: `open`, a warning that can still be in force; `over`, one that has
 * ended, because `other` read the whole source that had it, or because its end is not after `nowMs`. Each warning
 * is judged alone, so one that has ended never speaks for another one of its source.
 */
function onlyIn(answer: NotedAnswer, other: NotedAnswer, nowMs?: number): { open: boolean; over: boolean } {
  const otherParts = other.note?.parts ?? [];
  const wholeSources = new Set(otherParts.filter(part => part.whole).map(part => part.name));
  const found = { open: false, over: false };
  for (const part of answer.note?.parts ?? []) {
    const isHeld = heldBy(otherParts, part.name);
    part.shown.forEach((id, index) => {
      const content = part.contents?.[index];
      if (isHeld(id, content)) {
        return;
      }
      const hasEnded = nowMs !== undefined && hasEndedAt(nowMs, content);
      found[hasEnded || wholeSources.has(part.name) ? 'over' : 'open'] = true;
    });
  }
  return found;
}

/** The parts of `answer` with their warnings by stated language. */
function asStated({ note, lookupFailed }: NotedAnswer): NotedAnswer {
  return { note: { parts: (note?.parts ?? []).map(part => ({ ...part, ...part.asStated })) }, lookupFailed };
}

/**
 * Whether the earlier of two answers is the better one. Never a mix: the reader gets one of them as it is.
 *
 * 1. A later answer that lacks nothing is shown. What it leaves out is over.
 * 2. A warning that is in one of the two only decides, not a count of parts: counts of different routes, or of
 *    different sources, say nothing about warnings. A warning of the earlier answer that is over does not count:
 *    the later try read its whole source, or its end has passed at `nowMs`.
 * 3. When each has a warning that the other lacks, or neither has: the answer whose country is known.
 * 4. Then the earlier one only when it lacks less, and has neither a warning that is over nor lacks one that the
 *    later one has. Else the later one, which is what a summary in a row shows.
 *
 * Without `nowMs` it is the rule of v1.127.0: no end is looked at, and a warning belongs to the language it states. With
 * it, a warning belongs to the feed it was read from. `nextChoice` says which of the two results counts.
 */
export function keepsEarlier(earlier: NotedAnswer, later: NotedAnswer, nowMs?: number): boolean {
  if (!lacksSomething(later)) {
    return false;
  }
  const [first, second] = nowMs === undefined ? [asStated(earlier), asStated(later)] : [earlier, later];
  const onlyEarlier = onlyIn(first, second, nowMs);
  const onlyLater = onlyIn(second, first);
  // The later try is newer, so what the earlier one did not have there has begun, and is not over
  const laterHasMore = onlyLater.open || onlyLater.over;
  if (onlyEarlier.open !== laterHasMore) {
    return onlyEarlier.open;
  }
  if (earlier.lookupFailed !== later.lookupFailed) {
    return later.lookupFailed;
  }
  return !laterHasMore && !onlyEarlier.over && missingOf(later) > missingOf(earlier);
}

/**
 * Whether two values of `alsoShown` are the same as JSON. No list is written out, at any depth: a summary compares each kept
 * warning, and an outline can have thousands of points.
 */
function isSameShown(one: unknown, other: unknown): boolean {
  if (one === other) {
    return true;
  }
  return Array.isArray(one) || Array.isArray(other)
    ? Array.isArray(one) && Array.isArray(other) && one.length === other.length && one.every((entry, index) => isSameShown(entry, other[index]))
    : JSON.stringify([one]) === JSON.stringify([other]);
}

/**
 * Whether `answer` shows every warning of `other` that has no certain end, or one after `nowMs`, in the same words
 * and with the same `alsoShown`. A source that gives no contents is compared by its identifiers. What an addition
 * shows is not asked for: a warning goes before it.
 */
function holdsAllInForce(answer: NotedAnswer, other: NotedAnswer, nowMs: number): boolean {
  if (answer === other) {
    return true;
  }
  const heldIds = new Set<string>();
  const heldByText = new Map<string, WarningContent[]>();
  for (const part of answer.note?.parts ?? []) {
    part.shown.forEach((id, index) => {
      const content = part.contents?.[index];
      if (!content) {
        heldIds.add(JSON.stringify([part.name, id]));
      } else if (heldByText.has(content.text)) {
        heldByText.get(content.text)?.push(content);
      } else {
        heldByText.set(content.text, [content]);
      }
    });
  }
  return (withoutAdditions(other).note?.parts ?? []).every(part =>
    part.shown.every((id, index) => {
      const content = part.contents?.[index];
      if (hasEndedAt(nowMs, content)) {
        return true;
      }
      if (!content) {
        return heldIds.has(JSON.stringify([part.name, id]));
      }
      // Copies that differ in `alsoShown` do not stand for one another, those that agree give their areas together
      const same = (heldByText.get(content.text) ?? []).filter(held => isSameShown(held.alsoShown, content.alsoShown));
      return same.length > 0 && content.areas.every(area => same.some(({ areas }) => areas.includes(area)));
    })
  );
}

/** The better of the tries so far, by two rules. A try is an answer, or an error (it has `error`). */
export interface AlertsChoice<T> {
  /** What v1.127.0 would show. */
  asBefore: T;
  /** What is shown. */
  shown: T;
  /** v1.127.0 would not ask again: a further try is for an addition alone, one that failed (`lacksAddition`). */
  isFinal: boolean;
}

/**
 * The choice after one more try. An answer goes before an error. `shown` differs from `asBefore` only when it has every
 * warning of it that has not certainly ended. So a new reason to let an answer go can remove ended warnings alone.
 *
 * Once `isFinal`, `asBefore` stays, also against a later answer that lacks nothing: v1.127.0 never saw that one. It is
 * shown only when it has every such warning of `shown`, which has those of `asBefore`.
 */
export function nextChoice<T extends NotedAnswer>({ asBefore, shown, isFinal }: AlertsChoice<T>, last: T, nowMs: number): AlertsChoice<T> {
  const isBetter = (earlier: T, keeps: () => boolean): boolean => !('error' in earlier) && ('error' in last || keeps());
  const before =
    isFinal || isBetter(asBefore, () => keepsEarlier(withoutAdditions(asBefore), withoutAdditions(last))) ? asBefore : last;
  const candidate = isBetter(shown, () => keepsEarlier(shown, last, nowMs)) ? shown : last;
  const atLeast = isFinal ? shown : before;
  // A last try that lacks a warning of `atLeast` does not undo a choice that has them all
  return { asBefore: before, shown: [candidate, shown].find(one => holdsAllInForce(one, atLeast, nowMs)) ?? atLeast, isFinal };
}

/** `answer` as it is noted without what a source gave to an earlier try; the same object when it has none of that. */
export function withoutEarlier<T extends NotedAnswer>(answer: T): T {
  const { note } = answer;
  if (!note?.parts.some(part => part.isEarlier)) {
    return answer;
  }
  const parts = note.parts.map(part => (part.isEarlier ? { ...part, shown: [], contents: [] } : part));
  return { ...answer, note: { ...note, parts, listed: note.listed?.filter(entry => !entry.isEarlier) } };
}

/**
 * Whether `entry` says what `other` says, for all of its areas: a kept copy can add an area to a warning. An entry that
 * can stand for several warnings must also print the same time of issue, sender and link (`byline`). A lower colour does
 * not say the same.
 */
const covers = (entry: ListedWarning, other: ListedWarning): boolean =>
  entry.text === other.text && (other.byline === undefined || entry.byline === other.byline) &&
  highestCapColour([entry.colour, other.colour]) === entry.colour && other.areas.every(area => entry.areas.includes(area));

/**
 * Whether `answer` can stand for `other`, the choice that is made without the warnings of earlier tries: it shows all that
 * is in force there, and what `other` prints of it, it prints too. A warning over the display limit is only counted.
 * `canAddAreas`: for an answer with kept documents alone. In the choice between tries another list of areas is another
 * text, or that choice could take an older answer, with a warning that has ended.
 */
export function printsAllOf(answer: NotedAnswer, other: NotedAnswer, nowMs: number, canAddAreas = false): boolean {
  const listed = answer.note?.listed ?? [];
  return holdsAllInForce(answer, other, nowMs) && (other.note?.listed ?? []).every(warning =>
    hasEndedAt(nowMs, warning) || listed.some(entry =>
      covers(entry, warning) && (canAddAreas || entry.areas.join('\n') === warning.areas.join('\n')) && (warning.isLine || !entry.isLine)));
}

/**
 * Whether `answer` has a warning for this place that `other` lacks there, or has with fewer areas or a lower colour, and
 * that has not ended at `nowMs`. So it is worth
 * showing in place of `other`, and it has no ✅.
 */
export function hasMoreForPlace(answer: NotedAnswer, other: NotedAnswer, nowMs: number): boolean {
  const held = other.note?.forPlace ?? [];
  return (answer.note?.forPlace ?? []).some(warning =>
    !hasEndedAt(nowMs, warning) && !held.some(entry => covers(entry, warning)));
}

const withoutLevels = ({ note, lookupFailed }: NotedAnswer): NotedAnswer => ({
  note: note && { ...note, parts: note.parts.filter(part => !part.isLevel) }, lookupFailed
});

/** `answer` with only those warnings for which a level may go: not those that it places away from the point, and of a source without `contents` only what it prints and has not ended. */
function withReasons({ note, lookupFailed }: NotedAnswer, nowMs: number): NotedAnswer {
  const parts = (note?.parts ?? []).map(part => part.printed !== undefined ? {
    ...part, shown: part.printed.flatMap(({ id, words, isAway, endsMs = Infinity }) => (words !== undefined && !isAway && endsMs > nowMs ? id : []))
  } : {
    ...part,
    shown: part.shown.filter((_, index) => !part.contents?.[index]?.isAway),
    contents: part.contents?.filter(({ isAway }) => !isAway)
  });
  return { note: { parts }, lookupFailed };
}

/**
 * Whether `answer` prints all that `other` prints of its sources without `contents`, in the same words. A message with no
 * words is there too when `answer` read it, or names it with the same title; one with no title needs its identifier alone.
 */
function holdsAllPrinted(answer: NotedAnswer, other: NotedAnswer): boolean {
  return (other.note?.parts ?? []).every(({ name, printed = [] }) => {
    const held = (answer.note?.parts ?? []).flatMap(part => (part.name === name ? part.printed ?? [] : []));
    return printed.every(({ id, words, title }) =>
      held.some(entry => entry.id === id && (
        words === undefined ? entry.words !== undefined || title === undefined || entry.title === title : entry.words === words
      ))
    );
  });
}

/**
 * `answer` without the warnings that one of the `later` tries showed to be over: it has them no more, and read the whole
 * source, or a message in one of its lists says so.
 */
function withoutRetired({ note, lookupFailed }: NotedAnswer, later: readonly NotedAnswer[]): NotedAnswer {
  const parts = (note?.parts ?? []).map(part => {
    const reads = later.map(({ note: { parts: read = [] } = {} }) => ({
      isHeld: heldBy(read, part.name),
      isWhole: read.some(({ name, whole }) => whole && name === part.name),
      over: new Set(read.flatMap(({ over = [] }) => over))
    }));
    const stays = part.shown.map((id, index) =>
      reads.every(({ isHeld, isWhole, over }) => (!isWhole && !over.has(id)) || isHeld(id, part.contents?.[index])));
    return { ...part, shown: part.shown.filter((_, index) => stays[index]), contents: part.contents?.filter((_, index) => stays[index]) };
  });
  return { note: { parts }, lookupFailed };
}

/**
 * Whether `answer` gives, for one day, another level than the newest of the `later` tries that read that day, or has the
 * levels of days that began earlier than those that a later try read: over midnight its "today" is over.
 */
function hasOlderLevel(answer: NotedAnswer, later: readonly NotedAnswer[]): boolean {
  const firstDays = ({ note }: NotedAnswer): string[] =>
    (note?.parts ?? []).flatMap(({ isLevel, firstDay, printed = [] }) => (isLevel && firstDay !== undefined && printed.length > 0 ? firstDay : []));
  if (firstDays(answer).some(own => later.flatMap(firstDays).some(day => day > own))) {
    return true;
  }
  const daysOf = ({ note }: NotedAnswer): Array<[day: string, words: string | undefined]> =>
    (note?.parts ?? []).flatMap(part => (part.isLevel ? part.printed ?? [] : [])).map(({ id, words }) => [id, words]);
  const newest = new Map(later.flatMap(daysOf));
  return daysOf(answer).some(([day, words]) => newest.has(day) && newest.get(day) !== words);
}

/**
 * The answer to show, from all `tries` of one call and the one that `nextChoice` chose. Another try replaces it only when
 * it has every warning of it that has not certainly ended, and every message that it names, in the same words, and one
 * more warning that can still be in force and that it does not place away from the point. So a level can be lost here,
 * for a warning that matters at the point, and never a warning that the chosen one shows, near or far.
 * The answer then says that the level could not be read: an older level never stands for a newer one that differs. A
 * warning that a try after it showed to be over is not one more. Each is judged alone, so a live one beside it still is.
 *
 * Only between two answers that have a part with a level (`isLevel`): everywhere else the chosen one stays.
 */
export function withLostWarning<T extends NotedAnswer>(chosen: T, tries: readonly T[], nowMs: number): T {
  const hasLevelPart = ({ note }: T): boolean => (note?.parts ?? []).some(part => part.isLevel);
  // From the newest, so that it is the one shown of two that are equally good
  return tries.reduceRight((best, other, index) => {
    const later = tries.slice(index + 1);
    if (other === best || !hasLevelPart(best) || !hasLevelPart(other) || hasOlderLevel(other, later)) {
      return best;
    }
    const [warnings, others] = [withoutLevels(best), withoutLevels(other)];
    return onlyIn(withoutRetired(withReasons(others, nowMs), later), warnings, nowMs).open &&
      holdsAllInForce(others, warnings, nowMs) && holdsAllPrinted(others, warnings) ? other : best;
  }, chosen);
}
