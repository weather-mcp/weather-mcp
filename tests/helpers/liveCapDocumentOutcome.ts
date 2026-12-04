/**
 * Verdict for the national CAP live document smoke (GOTCHAS G9).
 *
 * A live smoke may pass on a transport failure and must fail on a contract regression. A refresh
 * whose every document was fetched but none could be read is a contract regression: the index
 * listed documents and the parser rejected all of them. This helper names that case.
 *
 * Rules, read from `NationalCapResult.documentOutcomes` (a typed count, never message text):
 * - absent: `'missing'`. The service always sets the field, so its absence is a regression.
 * - nothing loaded, at least one unusable, none unreachable or unsettled: `'fail-all-unusable'`.
 * - nothing loaded, at least one unreachable or unsettled: `'transport'` (logged, passes).
 * - anything else passes: an honest empty index (all zero), and any mixed refresh. One bad
 *   document in a live feed is the publisher's own fault and is already disclosed through
 *   `unavailableCount`, so it must not turn the release red.
 *
 * The caller classifies with this function and asserts AFTER its try/catch, guarded on the result
 * (G9: no `expect` inside a catch). This module imports nothing from `src/`; the parameter type
 * is structural. `tests/unit/live-cap-document-outcome.test.ts` is the lock.
 */

export type CapDocumentSmokeVerdict = 'missing' | 'fail-all-unusable' | 'transport' | 'pass';

export function capDocumentSmokeVerdict(
  o: { loaded: number; unusable: number; unreachable: number; unsettled: number } | undefined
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
  if (o.unusable > 0) {
    return 'fail-all-unusable';
  }
  return 'pass';
}
