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
}

export interface AlertNote {
  parts: readonly AlertPart[];
  /**
   * Set when a part was left because its wait ended: the instant (`performance.now()`) at which the request
   * behind it is over. Until then another try joins that same request, so it can only fail again.
   */
  busyUntil?: number;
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
      const hasEnded = nowMs !== undefined && content?.endsMs !== undefined && content.endsMs <= nowMs;
      found[hasEnded || wholeSources.has(part.name) ? 'over' : 'open'] = true;
    });
  }
  return found;
}

/**
 * Whether the earlier of two answers is the one to show. Never a mix: the reader gets one of them as it is.
 *
 * 1. A later answer that lacks nothing is shown. What it leaves out is over.
 * 2. A warning that is in one of the two only decides, not a count of parts: counts of different routes, or of
 *    different sources, say nothing about warnings. A warning of the earlier answer that is over does not count:
 *    the later try read its whole source, or its end has passed at `nowMs`. Without `nowMs` no end is looked at.
 * 3. When each has a warning that the other lacks, or neither has: the answer whose country is known.
 * 4. Then the earlier one only when it lacks less, and has neither a warning that is over nor lacks one that the
 *    later one has. Else the later one, which is what a summary in a row shows.
 */
export function keepsEarlier(earlier: NotedAnswer, later: NotedAnswer, nowMs?: number): boolean {
  if (!lacksSomething(later)) {
    return false;
  }
  const onlyEarlier = onlyIn(earlier, later, nowMs);
  const onlyLater = onlyIn(later, earlier);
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
