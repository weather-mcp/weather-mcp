/**
 * The order of a warning list: severity first, then the earliest expiry. Pure, no I/O.
 *
 * MeteoAlarm lists put the awareness colour before both (`compareByColourThenSeverity`). The colour is
 * the level that all its countries share. The CAP severity is what each country makes of it, and one
 * country can use one severity with two colours: in a storm in January 2026 Israel had `Minor` warnings
 * in yellow and in orange, and `Moderate` ones in yellow. By severity a long list can leave an orange
 * warning out and show a yellow one.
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

/** MeteoAlarm's awareness colours, highest first. Green is no warning and is not listed. */
const COLOUR_ORDER: Record<string, number> = { red: 0, orange: 1, yellow: 2 };
const YELLOW = 2;

/**
 * Rank of a MeteoAlarm entry's level; lower is higher. The colour is read by own key only. An entry with
 * a missing or unknown colour takes the rank of its severity and never one below yellow, the lowest
 * warning level, so what cannot be read never moves a warning down the list.
 */
export function awarenessRank({ colour, severity }: { colour?: string; severity?: string }): number {
  return typeof colour === 'string' && Object.prototype.hasOwnProperty.call(COLOUR_ORDER, colour)
    ? COLOUR_ORDER[colour]
    : Math.min(capSeverityRank(severity), YELLOW);
}

/**
 * Whether a warning is of the highest levels of its source: red, or `Extreme` or `Severe` where it has no colour known here.
 * A known colour decides alone, because each country chooses its own severity.
 */
export function isHighestLevel({ colour, severity }: { colour?: string; severity?: string }): boolean {
  return typeof colour === 'string' && Object.hasOwn(COLOUR_ORDER, colour)
    ? COLOUR_ORDER[colour] === 0
    : capSeverityRank(severity) <= CAP_SEVERITY_ORDER.Severe;
}

/** The order of a MeteoAlarm list: the highest colour first, then `compareBySeverityThenExpiry`. */
export function compareByColourThenSeverity(
  a: { colour?: string; severity?: string; expires?: string },
  b: { colour?: string; severity?: string; expires?: string }
): number {
  return awarenessRank(a) - awarenessRank(b) || compareBySeverityThenExpiry(a, b);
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
