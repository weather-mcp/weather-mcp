import { PROBE_IDS, SOURCE_PRODUCT_IDS } from '../../../src/sources/schema.js';
import {
  REPORT_MAX_BYTES,
  fieldsOf,
  integerFrom,
  listOf,
  oneOf,
  orNull,
  outcomeOf,
  readReport,
  revision,
  time,
} from '../history/schema.js';
import type { CheckedReport } from '../history/schema.js';
import { StoreError, readJson } from '../history/store.js';
import { PROBE_OUTCOMES, PROBE_REASONS, PROBE_REPORT_VERSION, PROBE_SCOPES } from '../probe/report.js';
import type { ProbeReport, ProbeResult } from '../probe/report.js';

/**
 * Reads the report of a second check. The history's own reader drops a field that it does not use, also one with
 * text in it. This report comes from another place, so every field of it must be good, used or not.
 */

const count = integerFrom(0);

const wholeReport = fieldsOf<ProbeReport>(
  {
    reportVersion: oneOf([PROBE_REPORT_VERSION]),
    revision,
    startedAt: time,
    elapsedMs: count,
    results: listOf(
      fieldsOf<ProbeResult>(
        {
          product: oneOf(SOURCE_PRODUCT_IDS),
          probe: oneOf(PROBE_IDS),
          probeVersion: integerFrom(1),
          scope: oneOf(PROBE_SCOPES),
          outcome: oneOf(PROBE_OUTCOMES),
          reason: oneOf(PROBE_REASONS),
          httpStatus: orNull(count),
          retryAfterSeconds: orNull(count),
          requests: count,
          elapsedMs: count,
          checkedAt: time,
          sample: orNull(fieldsOf({ asked: count, usable: count }, 'refuse')),
          // A reading can carry a time a little ahead of the clock.
          dataAgeMinutes: orNull(integerFrom(Number.MIN_SAFE_INTEGER)),
        },
        'refuse'
      )
    ),
  },
  'refuse'
);

export function readSecondReport(path: string): CheckedReport {
  const parsed = readJson(path, 'The report file', REPORT_MAX_BYTES, true);
  const whole = outcomeOf(() => wholeReport(parsed, ''));
  const outcome = whole.ok ? readReport(whole.value) : whole;
  if (!outcome.ok) throw new StoreError('damaged', `The report file ${path} is damaged. ${outcome.problem}`);
  return outcome.value;
}
