/**
 * How the `status` of a CAP message reads. Pure; the four words that say "not real" come from
 * `capTestWord.ts`, which the NWS path can use without this module.
 */

import { capTestWord } from './capTestWord.js';

/**
 * How a CAP `status` reads.
 *  - `'actual'`: absent (`undefined`) or the exact word `Actual`.
 *  - `'not-actual'`: one of the four other words (`CAP_TEST_WORDS`).
 *  - `'unreadable'`: anything else, `null`, `''` and `actual` in lower case included.
 *
 * Only the four exact words may take a message off the list without a count. A damaged word can be `Actual` or
 * `Test`, so such a message is neither shown as real nor forgotten: the caller counts it as not loaded.
 */
export function readCapStatus(status: unknown): 'actual' | 'not-actual' | 'unreadable' {
  if (status === undefined || status === 'Actual') {
    return 'actual';
  }
  return capTestWord(status) === undefined ? 'unreadable' : 'not-actual';
}

/**
 * The status for the record of a message whose `info` has no content. One of the four words that say "not
 * real" stays: the message is no warning, and ends none. Every other status becomes `''`, which reads as
 * unreadable: the message is never shown, ends nothing as an `Update`, and counts as not loaded.
 *
 * The record is needed although it shows nothing. The filter counts messages by identifier, and without
 * this one a bare reference could fit another message of the same identifier, and end it.
 */
export function statusWithoutContent(status: string | undefined): string | undefined {
  return readCapStatus(status) === 'not-actual' ? status : '';
}
