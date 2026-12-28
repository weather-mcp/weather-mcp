import type { ObservationResponse } from '../types/noaa.js';
import { isCalendarDate } from './noaaForecastPeriod.js';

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
 * True when an observation is one the NOAA readers can read without a guard: a
 * non-null object whose `properties` is a non-null, non-array object with a
 * `timestamp` string that names a zoned instant `Date.parse` reads as finite,
 * on a day that the calendar has. The calendar is asked too, because
 * `Date.parse` reads 31 November as 1 December (G355); the day is the one as
 * written, in the report's own offset. This is the one test of "has a readable
 * time" for every reader: current conditions (the newest report, the station's
 * list, the walk to other stations, office stations), the raw text and the
 * hourly amounts, and the historical rows with their newest-stamp scan. The
 * service runs it on every member before caching a list (G7). It reads no
 * other field.
 * Absent other fields are guarded by the reader; type checks on other fields
 * (e.g. `unitCode`) live in `readableObservation`, not here.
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
    && Number.isFinite(Date.parse(timestamp))
    && isCalendarDate(timestamp.slice(0, 10));
}

/** Quantities whose reader also reads `unitCode`, so a number needs a string unit. */
const UNIT_READ_FIELDS = [
  'temperature',
  'dewpoint',
  'windSpeed',
  'windGust',
  'heatIndex',
  'windChill',
  'maxTemperatureLast24Hours',
  'minTemperatureLast24Hours',
  'precipitationLastHour',
  'precipitationLast3Hours',
  'precipitationLast6Hours',
  'snowDepth',
] as const;

/** Quantities whose reader looks at the value only. */
const VALUE_READ_FIELDS = [
  'relativeHumidity',
  'windDirection',
  'barometricPressure',
  'seaLevelPressure',
  'visibility',
] as const;

/** Text fields that must be a string when present. */
const TEXT_FIELDS = ['station', 'textDescription'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * One quantity rule. Readable: null or absent; an object whose `value` is
 * null; an object whose `value` is a finite number (JSON `1e400` reads as Infinity) and, when the reader needs it,
 * whose `unitCode` is a string. An object with no `value` is not readable.
 * A `0` is a reading (G4).
 */
function isReadableQuantity(quantity: unknown, needsUnit: boolean): boolean {
  if (quantity === null || quantity === undefined) {
    return true;
  }
  if (!isPlainObject(quantity)) {
    return false;
  }
  const value = quantity['value'];
  if (value === null) {
    return true;
  }
  if (!Number.isFinite(value)) {
    return false;
  }
  return !needsUnit || typeof quantity['unitCode'] === 'string';
}

/**
 * Returns the observation with every field the readers cannot read removed,
 * and our own names of the fields it removed (never upstream text). Third-party
 * JSON can carry a quantity with a wrong type, and the readers then throw or
 * print a wrong value (G197). Nothing unreadable: the same object and `[]`.
 * Otherwise a copy, because the input is the cached body (G7). Judges type
 * and that a number is finite, never whether it is likely. A body with no
 * usable `properties` is returned as is: the handler owns that case. Pure.
 */
export function readableObservation(
  observation: ObservationResponse,
): { observation: ObservationResponse; unreadable: string[] } {
  const body: unknown = observation;
  if (!isPlainObject(body) || !isPlainObject(body['properties'])) {
    return { observation, unreadable: [] };
  }
  const properties = body['properties'];
  const unreadable: string[] = [];
  const removed: string[] = [];

  const checkQuantities = (fields: readonly string[], needsUnit: boolean): void => {
    for (const field of fields) {
      if (!isReadableQuantity(properties[field], needsUnit)) {
        removed.push(field);
        unreadable.push(field);
      }
    }
  };
  checkQuantities(UNIT_READ_FIELDS, true);
  checkQuantities(VALUE_READ_FIELDS, false);
  for (const field of TEXT_FIELDS) {
    const text = properties[field];
    if (text !== undefined && text !== null && typeof text !== 'string') {
      removed.push(field);
      unreadable.push(field);
    }
  }

  let cloudLayers: unknown[] | undefined;
  const layers = properties['cloudLayers'];
  if (layers !== null && layers !== undefined) {
    if (!Array.isArray(layers)) {
      removed.push('cloudLayers');
      unreadable.push('cloudLayers');
    } else {
      const kept: unknown[] = [];
      let changed = false;
      let droppedMember = false;
      let badBase = false;
      let badAmount = false;
      for (const layer of layers as unknown[]) {
        if (!isPlainObject(layer)) {
          droppedMember = true;
          changed = true;
          continue;
        }
        const baseBad = !isReadableQuantity(layer['base'], true);
        const amount = layer['amount'];
        const amountBad = amount !== undefined && amount !== null && typeof amount !== 'string';
        if (baseBad || amountBad) {
          const copy: Record<string, unknown> = { ...layer };
          if (baseBad) {
            delete copy['base'];
            badBase = true;
          }
          if (amountBad) {
            delete copy['amount'];
            badAmount = true;
          }
          kept.push(copy);
          changed = true;
        } else {
          kept.push(layer);
        }
      }
      if (droppedMember) {
        unreadable.push('cloudLayers');
      }
      if (badBase) {
        unreadable.push('cloudLayers.base');
      }
      if (badAmount) {
        unreadable.push('cloudLayers.amount');
      }
      if (changed) {
        cloudLayers = kept;
      }
    }
  }

  if (unreadable.length === 0) {
    return { observation, unreadable };
  }
  const copy: Record<string, unknown> = { ...properties };
  for (const field of removed) {
    delete copy[field];
  }
  if (cloudLayers !== undefined) {
    copy['cloudLayers'] = cloudLayers;
  }
  return {
    observation: { ...body, properties: copy } as unknown as ObservationResponse,
    unreadable,
  };
}
