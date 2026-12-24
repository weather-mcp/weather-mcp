/**
 * The `status` word of a public warning message (CAP 1.2, which NWS alerts use too). Pure, no import,
 * so any alert source can use it.
 */

/** A CAP 1.2 status word that says a message is not a real warning. */
export type NotActualStatus = 'Test' | 'Exercise' | 'System' | 'Draft';

/** Whether `status` is exactly one of the four words that say a message is not a real warning. */
export function isNotActualStatus(status: unknown): status is NotActualStatus {
  return status === 'Test' || status === 'Exercise' || status === 'System' || status === 'Draft';
}

/**
 * How a CAP `status` reads.
 *  - `'actual'`: absent (`undefined`) or the exact word `Actual`.
 *  - `'not-actual'`: one of the four other words (`isNotActualStatus`).
 *  - `'unreadable'`: anything else, `null`, `''` and `actual` in lower case included.
 *
 * Only the four exact words may drop a message in silence. A damaged word can be `Actual` or `Test`,
 * so such a message is neither shown as real nor forgotten: the caller counts it as not loaded.
 */
export function readCapStatus(status: unknown): 'actual' | 'not-actual' | 'unreadable' {
  if (status === undefined || status === 'Actual') {
    return 'actual';
  }
  return isNotActualStatus(status) ? 'not-actual' : 'unreadable';
}
