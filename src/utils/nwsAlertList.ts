// Whether the body of an NWS alerts request is an alert list, and which of its entries can be read (pure).
//
// Three outcomes stay apart (G4): an honest empty list, a body that is no list, and a list with an entry
// that cannot be read. Only the first may give an all-clear.

import type { AlertCollectionResponse } from '../types/noaa.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Is the body an alert list: an object with a `features` array? What the entries hold is not checked. */
export function isNwsAlertList(body: unknown): body is AlertCollectionResponse {
  return isPlainObject(body) && Array.isArray(body.features);
}

/**
 * Can the entry be shown: an object whose `properties` is an object? One with empty `properties` can, because
 * NWS sent a message there and each of its lines has a text of its own for a missing value.
 */
export function isReadableNwsAlert(entry: unknown): boolean {
  return isPlainObject(entry) && isPlainObject(entry.properties);
}
