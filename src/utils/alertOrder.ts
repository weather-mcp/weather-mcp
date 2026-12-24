/**
 * The order of a warning list: severity first, then the earliest expiry. Pure, no I/O.
 *
 * Severity and expiry are upstream text, so anything that cannot be read sorts last and the
 * comparator never returns NaN.
 */

import { capInstantMs } from './capTime.js';

/** CAP severity, most severe first. */
const CAP_SEVERITY_ORDER: Record<string, number> = {
  'Extreme': 0,
  'Severe': 1,
  'Moderate': 2,
  'Minor': 3,
  'Unknown': 4
};

const UNRANKED = 4;

/** Rank of a CAP severity word; lower is more severe. Read by own key only. */
export function capSeverityRank(severity: string | undefined): number {
  return typeof severity === 'string' && Object.prototype.hasOwnProperty.call(CAP_SEVERITY_ORDER, severity)
    ? CAP_SEVERITY_ORDER[severity]
    : UNRANKED;
}

/** The moment of an expiry, or `Infinity` when it names no certain one (`capInstantMs`). */
function expiryTime(expires: string | undefined): number {
  return capInstantMs(expires) ?? Infinity;
}

export function compareBySeverityThenExpiry(
  a: { severity?: string; expires?: string },
  b: { severity?: string; expires?: string }
): number {
  const bySeverity = capSeverityRank(a.severity) - capSeverityRank(b.severity);
  if (bySeverity !== 0) {
    return bySeverity;
  }
  const aExpires = expiryTime(a.expires);
  const bExpires = expiryTime(b.expires);
  // Compared, not subtracted: Infinity - Infinity is NaN.
  return aExpires < bExpires ? -1 : aExpires > bExpires ? 1 : 0;
}
