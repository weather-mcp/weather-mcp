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
