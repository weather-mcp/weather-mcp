/**
 * NOAA product-failure mark: a request that ran after the point resolved, and failed. A grid or
 * hourly forecast that answers with no usable period counts as failed.
 *
 * `NOAAService` marks the error it throws when the grid forecast, the hourly forecast, the
 * station list or a station's observations request fails (`markNoaaProductFailure`). The point
 * lookup is never marked, so a mark means "NOAA resolved this point and then could not provide the
 * product". It is not a coverage rejection, and a note built on it must not say NOAA does not
 * cover the place.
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
const emptyForecasts = new WeakSet<object>();

/**
 * Record that `error` is a NOAA product failure of one kind: the forecast request answered, and
 * its body held no usable period. get_forecast reads it to keep its safety lines on that error.
 */
function markNoaaEmptyForecast(error: object): void {
  productFailures.add(error);
  emptyForecasts.add(error);
}

/** The marked error for a NOAA forecast that holds nothing to show. */
export function noaaEmptyForecastError(): DataNotFoundError {
  const error = new DataNotFoundError(
    'NOAA',
    'NOAA returned no forecast periods for this location. Try again later, or use source "openmeteo".'
  );
  markNoaaEmptyForecast(error);
  return error;
}

/** True when `error` came from `noaaEmptyForecastError`. False for any non-object. */
export function isNoaaEmptyForecast(error: unknown): boolean {
  return typeof error === 'object' && error !== null && emptyForecasts.has(error);
}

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
