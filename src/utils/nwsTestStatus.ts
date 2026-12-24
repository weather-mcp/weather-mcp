// Whether NWS marks an alert message as not real, and the words that say so (pure; no I/O).
//
// The event name does not say that a message is real: `/alerts/active` includes messages with the
// status Test, and on 2026-12-17 one of them was a Tsunami Warning for the whole West Coast (G77).
//
// Both rules here err towards "real", because a real warning that is called a test does more harm
// than a test that is shown as a warning:
// - only the four exact CAP words count (`capTestWord.ts`). An absent, damaged or unknown status is
//   no mark;
// - a message with a VTEC text that is not clearly a test's is real whatever its status says. Two forms
//   leave the mark: a clean test code (`/T.`) and a hydrologic code (`/00000.0.`), both with no other
//   class in the text. A damaged code (`/O NEW`, `/o.NEW`) can be an operational one. NWS puts `/T.` in
//   the code of a test product, and no code in its monitoring messages.

import { CAP_TEST_WORDS, capTestWord, type CapTestWord } from './capTestWord.js';

export type NwsTestStatus = CapTestWord;

/**
 * The start of an event's VTEC code: one capital for the product class. `T` is test, `O` is
 * operational. `E` (experimental) and `X` (experimental in an operational product) are no test.
 */
const TEST_CODE = /^\/T\./;

/** The hydrologic code that can follow a flood code starts with a gauge or `00000`, not with a class. */
const HYDROLOGIC_CODE = /^\/[A-Za-z0-9]{5}\./;

/** A class other than test anywhere in the text. A small `t` is no test: NWS writes capitals. */
const OTHER_CLASS = /\/(?!T\.)[A-Za-z]\./;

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
    const text = typeof entry === 'string' ? entry.trim() : '';
    if (text === '') {
      return false;
    }
    const isKnownForm = TEST_CODE.test(text) || HYDROLOGIC_CODE.test(text);
    return !isKnownForm || OTHER_CLASS.test(text);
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

/** The line in place of the count when no message is real. It is never an all-clear. */
export function nwsOnlyTestsLine(statuses: readonly NwsTestStatus[]): string {
  const one = statuses.length === 1;
  return (
    `ℹ️ **Every message that NWS sent for this location is marked ${joinStatuses(statuses)} ` +
    `(${statuses.length} ${one ? 'message' : 'messages'}).** ` +
    `*${one ? 'It is' : 'They are'} listed below. This is not an all-clear.*`
  );
}
