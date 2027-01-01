// Whether NWS marks an alert message as not real, and the words that say so (pure; no I/O).
//
// The event name does not say that a message is real: `/alerts/active` includes messages with the
// status Test, and on 2026-12-17 one of them was a Tsunami Warning for the whole West Coast (G77).
//
// Both rules here err towards "real", because a real warning that is called a test does more harm
// than a test that is shown as a warning:
// - only the four exact CAP words count (`capTestWord.ts`). An absent, damaged or unknown status is
//   no mark;
// - a message with a VTEC text that is not clearly a test's is real whatever its status says. A text
//   leaves the mark only when all of it is whole test codes (`/T.…/`), whole hydrologic codes
//   (`/00000.0.…/`) and white space. A damaged code (`/O NEW`, `/o.NEW`) can be an operational one, also
//   behind a clean test code. NWS puts `/T.` in
//   the code of a test product, and no code in its monitoring messages.

import { CAP_TEST_WORDS, capTestWord, type CapTestWord } from './capTestWord.js';

export type NwsTestStatus = CapTestWord;

/**
 * A text made only of whole codes and white space. A code starts and ends with `/` and has neither a
 * `/` nor a space inside. An event's code starts with one capital for the product class. `T` is test, `O`
 * is operational; `E` (experimental) and `X` (experimental in an operational product) are no test, and
 * neither is a small `t`, because NWS writes capitals. The hydrologic code that can follow a flood code
 * starts with a gauge or `00000`, five characters, not with a class.
 */
const ONLY_TEST_CODES = /^\s*(?:\/(?:T|[A-Za-z0-9]{5})\.[^/\s]+\/\s*)*$/;

/** The value of an own key of a plain object, else undefined. */
function ownValue(record: unknown, key: string): unknown {
  if (typeof record !== 'object' || record === null || Array.isArray(record)) {
    return undefined;
  }
  return Object.hasOwn(record, key) ? (record as Record<string, unknown>)[key] : undefined;
}

/**
 * Does any VTEC text of the message say, or leave open, that it is not a test? A blank text and an entry
 * that is no text are no code.
 */
function hasNonTestVtec(properties: unknown): boolean {
  const vtec = ownValue(ownValue(properties, 'parameters'), 'VTEC');
  const entries: unknown[] = Array.isArray(vtec) ? vtec : [vtec];
  return entries.some((entry) => {
    return typeof entry === 'string' && !ONLY_TEST_CODES.test(entry);
  });
}

/** The status word when NWS marks the message, readably and without contradiction, as not real; else undefined. */
export function nwsTestStatus(properties: unknown): NwsTestStatus | undefined {
  const word = capTestWord(ownValue(properties, 'status'));
  return word !== undefined && !hasNonTestVtec(properties) ? word : undefined;
}

/** The first words of a heading that says the message is not a real alert. */
export function nwsTestStatusLabel(status: NwsTestStatus): string {
  switch (status) {
    case 'Test':
      return 'TEST';
    case 'Exercise':
      return 'EXERCISE';
    case 'System':
      return 'SYSTEM MESSAGE';
    case 'Draft':
      return 'DRAFT';
  }
}

/** The distinct statuses in a fixed order: `Test`, `Test or Exercise`, `Test, Exercise or System`. */
function joinStatuses(statuses: readonly NwsTestStatus[]): string {
  const distinct = CAP_TEST_WORDS.filter((word) => statuses.includes(word));
  const last = distinct[distinct.length - 1] ?? '';
  return distinct.length > 1 ? `${distinct.slice(0, -1).join(', ')} or ${last}` : last;
}

/** What follows the count of real alerts, one status per marked message; `''` when none is marked. */
export function nwsTestCountClause(statuses: readonly NwsTestStatus[]): string {
  if (statuses.length === 0) {
    return '';
  }
  const marked = joinStatuses(statuses);
  return statuses.length === 1
    ? `, and 1 message marked ${marked} that is not a real alert`
    : `, and ${statuses.length} messages marked ${marked} that are not real alerts`;
}

/**
 * The line in place of the count when every real message of the active list is a cancellation. It is never an all-clear.
 * With `someUnread` the list also held entries that could not be read. The messages marked as not real (`tests`) are
 * counted in a sentence of their own, because they are no cancellations.
 */
export function nwsOnlyCancelledLine(count: number, someUnread: boolean, tests: readonly NwsTestStatus[] = []): string {
  const marked = tests.length === 0
    ? ''
    : ` The list also has ${nwsTestCountClause(tests).replace(', and ', '')}.`;
  return (
    `ℹ️ **Every ${tests.length > 0 ? 'real ' : ''}alert message${someUnread ? ' that could be read' : ''} for this location is a cancellation ` +
    `(${count} ${count === 1 ? 'message' : 'messages'}).** *${count === 1 ? 'It is' : 'They are'} listed below. This is not an all-clear.*${marked}`
  );
}

/**
 * The line in place of the count when no message is real. It is never an all-clear. With `someUnread` the list
 * also held entries that could not be read, so the line speaks only for the others.
 */
export function nwsOnlyTestsLine(statuses: readonly NwsTestStatus[], someUnread = false): string {
  const one = statuses.length === 1;
  return (
    `ℹ️ **Every message that ${someUnread ? 'could be read' : 'NWS sent'} for this location is marked ${joinStatuses(statuses)} ` +
    `(${statuses.length} ${one ? 'message' : 'messages'}).** ` +
    `*${one ? 'It is' : 'They are'} listed below. This is not an all-clear.*`
  );
}
