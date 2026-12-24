// Whether NWS marks an alert message as not real, and the words that say so (pure; no I/O).
//
// The event name does not say that a message is real: `/alerts/active` includes messages with the
// status Test, and on 2026-12-17 one of them was a Tsunami Warning for the whole West Coast (G77).
//
// Both rules here err towards "real", because a real warning that is called a test does more harm
// than a test that is shown as a warning:
// - only the four exact CAP words count (`capTestWord.ts`). An absent, damaged or unknown status is
//   no mark;
// - a message with a VTEC code of any class but test (`/T.`) is real whatever its status says. NWS
//   puts `/T.` in the code of a test product, and no code in its monitoring messages.

import { CAP_TEST_WORDS, capTestWord, type CapTestWord } from './capTestWord.js';

export type NwsTestStatus = CapTestWord;

/**
 * The start of an event's VTEC code: one letter for the product class. `O` is operational and `T`
 * is test. `E` (experimental) and `X` (experimental in an operational product) are no test. The
 * hydrologic code that can follow a flood code starts with a gauge or a severity, not with a class.
 */
const VTEC_CLASS = /^\s*\/([A-Z])\./;

/** The value of an own key of a plain object, else undefined. */
function ownValue(record: unknown, key: string): unknown {
  if (typeof record !== 'object' || record === null || Array.isArray(record)) {
    return undefined;
  }
  return Object.hasOwn(record, key) ? (record as Record<string, unknown>)[key] : undefined;
}

/** Does any VTEC entry of the message name a product of another class than test? */
function hasNonTestVtec(properties: unknown): boolean {
  const vtec = ownValue(ownValue(properties, 'parameters'), 'VTEC');
  const entries: unknown[] = Array.isArray(vtec) ? vtec : [vtec];
  return entries.some((entry) => {
    const productClass = typeof entry === 'string' ? VTEC_CLASS.exec(entry)?.[1] : undefined;
    return productClass !== undefined && productClass !== 'T';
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
