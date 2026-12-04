/**
 * Verdict for the national CAP live document smoke (GOTCHAS G9).
 *
 * A live smoke may pass on a transport failure and must fail on a contract regression. Two
 * refreshes that load nothing are contract regressions, not quiet feeds: the index listed
 * documents and every one was refused or could not be read, and the index listed entries and
 * every one was dropped before the document stage. This helper names both.
 *
 * Rules, read from `NationalCapResult.documentOutcomes` and `unavailableCount` (typed counts,
 * never message text):
 * - outcomes absent: `'missing'`. The service always sets the field, so its absence is a regression.
 * - anything loaded: `'pass'`. One bad document in a live feed is the publisher's own fault and is
 *   already disclosed through `unavailableCount`, so it must not turn the release red.
 * - nothing loaded, at least one unreachable or unsettled: `'transport'` (logged, passes). Only a
 *   failure with no answer, or a "try later" answer (429, 5xx), lands here; a definitive 4xx is
 *   `refused`, never `unreachable`.
 * - nothing loaded, none unreachable or unsettled, at least one `unusable` or `refused`:
 *   `'fail-all-unusable'`.
 * - nothing loaded, no document outcome at all, and `unavailableCount` above zero:
 *   `'fail-index-dropped'`. With no unreachable or unsettled document, `unavailableCount` minus
 *   `unusable + refused` is the entries dropped at the index (normalisation drops plus SACHET HTML
 *   unpaired links), and normalisation never drops an entry for age or duplication.
 * - all zero with `unavailableCount` 0: `'pass'`, an honest empty index.
 *
 * Both parameters have no default (G95): every caller passes `unavailableCount` explicitly.
 *
 * The caller classifies with this function and asserts AFTER its try/catch, guarded on the result
 * (G9: no `expect` inside a catch). This module imports nothing from `src/`; the parameter type
 * is structural. `tests/unit/live-cap-document-outcome.test.ts` is the lock.
 */

export type CapDocumentSmokeVerdict =
  | 'missing'
  | 'fail-all-unusable'
  | 'fail-index-dropped'
  | 'transport'
  | 'pass';

export function capDocumentSmokeVerdict(
  o:
    | { loaded: number; unusable: number; refused: number; unreachable: number; unsettled: number }
    | undefined,
  unavailableCount: number
): CapDocumentSmokeVerdict {
  if (o === undefined) {
    return 'missing';
  }
  if (o.loaded !== 0) {
    return 'pass';
  }
  if (o.unreachable > 0 || o.unsettled > 0) {
    return 'transport';
  }
  if (o.unusable + o.refused > 0) {
    return 'fail-all-unusable';
  }
  if (unavailableCount > 0) {
    return 'fail-index-dropped';
  }
  return 'pass';
}
