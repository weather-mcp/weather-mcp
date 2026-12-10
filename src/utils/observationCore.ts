import type { ObservationResponse } from '../types/noaa.js';

/** A NWS quantitative value as third-party JSON may deliver it. */
interface LooseQuantity {
  value?: number | null;
}

/** The slice of an observation's properties this module reads. */
export interface ObservationCoreProps {
  temperature?: LooseQuantity | null;
  dewpoint?: LooseQuantity | null;
  windSpeed?: LooseQuantity | null;
  barometricPressure?: LooseQuantity | null;
}

/** The fields that make an observation a reading. */
export const OBSERVATION_CORE_FIELDS = [
  'temperature',
  'dewpoint',
  'windSpeed',
  'barometricPressure',
] as const;

/**
 * True when every core field's value is null or absent. NWS can answer 200
 * for `observations/latest` with a nulled body, and a 200 alone is not a
 * reading (G4). A `0` is a reading, so the test is `== null`, never
 * `=== undefined`. A missing `props` counts as empty.
 */
export function isObservationCoreEmpty(props: ObservationCoreProps | null | undefined): boolean {
  if (props == null || typeof props !== 'object') {
    return true;
  }
  for (const field of OBSERVATION_CORE_FIELDS) {
    if (props[field]?.value != null) {
      return false;
    }
  }
  return true;
}

/**
 * First entry whose core is not empty, in list order (NWS lists newest
 * first, so the first usable entry is the newest). Non-array input and
 * null or non-object entries yield no pick.
 */
export function pickUsableObservation(features: unknown): ObservationResponse | null {
  if (!Array.isArray(features)) {
    return null;
  }
  for (const entry of features as unknown[]) {
    if (entry == null || typeof entry !== 'object') {
      continue;
    }
    const candidate = entry as ObservationResponse;
    if (!isObservationCoreEmpty(candidate.properties)) {
      return candidate;
    }
  }
  return null;
}

/**
 * An ISO 8601 instant with a zone (`Z` or an offset). An offset-free wall
 * clock or a date-only string parses in the host's zone (G162), so it is not
 * an instant. Same shape as `ZONED_ISO_INSTANT` in `aviationHazards.ts`,
 * duplicated so this module imports no aviation code.
 */
const ZONED_ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * True when an observation-list member is one the NOAA historical readers can
 * read without a guard: a non-null object whose `properties` is a non-null,
 * non-array object with a `timestamp` string that names a zoned instant
 * `Date.parse` reads as finite. Two readers depend on it: the historical
 * loop's per-observation heading and its newest-stamp scan. The service runs
 * it on every member before caching a list (G7). It reads no other field.
 * Absent other fields are guarded by the reader; type checks on other fields
 * (e.g. `unitCode`) are out of scope.
 */
export function isUsableObservationMember(entry: unknown): entry is ObservationResponse {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    return false;
  }
  const properties = (entry as { properties?: unknown }).properties;
  if (properties === null || typeof properties !== 'object' || Array.isArray(properties)) {
    return false;
  }
  const timestamp = (properties as { timestamp?: unknown }).timestamp;
  return typeof timestamp === 'string'
    && ZONED_ISO_INSTANT.test(timestamp)
    && Number.isFinite(Date.parse(timestamp));
}
