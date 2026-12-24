/**
 * NOAA product-failure mark: a request that ran after the point resolved, and failed.
 *
 * `NOAAService` marks the error it throws when the grid forecast, the hourly forecast, the
 * station list or a station's observations request fails (`markNoaaProductFailure`). The point
 * lookup is never marked, so a mark means "NOAA resolved this point and then could not provide the
 * product". It is not a coverage rejection, and a note built on it must not say NOAA does not
 * cover the place.
 *
 * A station list that arrives with no station in it is the same failure: NWS answers 200 with an
 * empty list for points it covers (both grids of the Anchorage office, December 2026).
 * `listsNoStation` recognises it and `noNearbyStationError` builds the marked error for it.
 *
 * The mark is NOT a field on the error. It lives in a WeakSet keyed by object identity, so
 * `formatErrorForUser`, `errorTextForCaller`, `Object.keys` and serialization cannot see it, and it
 * never keeps an error alive.
 *
 * Only the three NOAA fallback arms read it: get_forecast's, get_current_conditions' and
 * get_historical_weather's. Pure, zero I/O.
 */

import { DataNotFoundError } from '../errors/ApiError.js';

const productFailures = new WeakSet<object>();

/** Record that `error` is a NOAA product failure. A non-object is a no-op. Never throws. */
export function markNoaaProductFailure(error: unknown): void {
  if ((typeof error === 'object' && error !== null) || typeof error === 'function') {
    productFailures.add(error);
  }
}

/** True when `error` was passed to `markNoaaProductFailure`. False for any non-object. */
export function isNoaaProductFailure(error: unknown): boolean {
  if ((typeof error === 'object' && error !== null) || typeof error === 'function') {
    return productFailures.has(error);
  }
  return false;
}

/**
 * True when a station-list answer names no station: no body, no `features` array, or an empty one.
 * Takes `unknown` because the body is NWS's, whatever its declared type (G197).
 */
export function listsNoStation(stations: unknown): boolean {
  const features = (stations as { features?: unknown } | null | undefined)?.features;
  return !Array.isArray(features) || features.length === 0;
}

/**
 * The marked error for a point that resolved and has no station to read. Automatic routing falls
 * back on it, so a user reads this text only when NOAA was asked for by name.
 */
export function noNearbyStationError(): DataNotFoundError {
  const error = new DataNotFoundError(
    'NOAA',
    'NWS gave no weather station near this location. For model data, use source "openmeteo". ' +
      'For the nearest airport report, call get_current_conditions with source "metar".'
  );
  markNoaaProductFailure(error);
  return error;
}
