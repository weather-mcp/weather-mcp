/**
 * NOAA product-failure mark: a request that ran after the point resolved, and failed. A grid or
 * hourly forecast that answers with no usable period counts as failed.
 *
 * `NOAAService` marks the error it throws when the grid forecast, the hourly forecast, the
 * station list or a station's observations request fails (`markNoaaProductFailure`). The point
 * lookup is never marked, so a mark means "NOAA resolved this point and then could not provide the
 * product". It is not a coverage rejection, and a note built on it must not say NOAA does not
 * cover the place. The service's error for a 404 does say that, so a 404 of a forecast request becomes a new
 * object here, `noaaForecastNotFoundError`: the point lookup has just answered.
 *
 * A station list that arrives with no station in it is the same failure: NWS answers 200 with an
 * empty list for points it covers (both grids of the Anchorage office, December 2026).
 * The forecast office's own stations are asked for next (`NOAAService.getOfficeStations`);
 * `noNearbyStationError` builds the marked error when none is near, `officeStationsUnreadableError`
 * the one when that list could not be read, and `noOfficeReadingError` the one when none of them has
 * a usable report. `unreadableStationListError` is for a 200 answer that holds no usable station
 * and is not an empty list.
 *
 * The mark is NOT a field on the error. It lives in a WeakSet keyed by object identity, so
 * `formatErrorForUser`, `errorTextForCaller`, `Object.keys` and serialization cannot see it, and it
 * never keeps an error alive.
 *
 * Only the three NOAA fallback arms read it: get_forecast's, get_current_conditions' and
 * get_historical_weather's. Pure, zero I/O.
 */

import { DataNotFoundError } from '../errors/ApiError.js';
import type { StationResponse } from '../types/noaa.js';
import { toolText } from './toolMention.js';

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

/**
 * The marked error for a forecast request that NWS answered with 404 although it had resolved the point. NWS does
 * so for points at sea and on the Great Lakes (off New Jersey and Lake Superior, December 2026). The text is true
 * on land too, so the body of the 404 is not read. It is not an empty forecast (`isNoaaEmptyForecast` is false).
 */
export function noaaForecastNotFoundError(): DataNotFoundError {
  const error = new DataNotFoundError(
    'NOAA',
    'NWS knows this location but gave no forecast for it. It has none for points at sea or on the Great Lakes. For model data, use source "openmeteo".'
  );
  markNoaaProductFailure(error);
  return error;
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

/** Both station-list errors end with the sources that can still answer. */
const otherSources = (): string =>
  'For model data, use source "openmeteo".' +
  toolText(' For the nearest airport report, call get_current_conditions with source "metar".');

function stationListError(reason: string): DataNotFoundError {
  const error = new DataNotFoundError('NOAA', `${reason} ${otherSources()}`);
  markNoaaProductFailure(error);
  return error;
}

/**
 * The marked error for a point that resolved and whose station list is empty. Automatic routing
 * falls back on it, so a user reads this text only when NOAA was asked for by name.
 */
export function noNearbyStationError(): DataNotFoundError {
  return stationListError('NWS gave no weather station near this location.');
}

/**
 * The marked error for a point whose station list is empty and whose forecast office's own list was
 * not read whole. That is not "no station near": it is not known.
 */
export function officeStationsUnreadableError(): DataNotFoundError {
  return stationListError(
    'NWS gave no station list for this point, and the station list of its forecast office could not be read.'
  );
}

/** The marked error for near office stations of which none gave a temperature that is fresh enough to show. */
export function noOfficeReadingError(): DataNotFoundError {
  return stationListError(
    'NWS gave no station list for this point, and no station of its forecast office near it gave a recent temperature.'
  );
}

/** The marked error for a damaged station list. It gives no reason, because none is known. */
export function unreadableStationListError(): DataNotFoundError {
  return stationListError('NWS sent a station list that cannot be read.');
}

/**
 * True when a station-list entry can be asked for a report: an object whose `properties` holds a
 * station code. It reads no other field. Takes `unknown`, because the body is NWS's (G197).
 */
export function isUsableStationEntry(entry: unknown): entry is StationResponse {
  const properties = (entry as { properties?: { stationIdentifier?: unknown } | null } | null | undefined)?.properties;
  const code = properties?.stationIdentifier;
  return typeof code === 'string' && code.trim() !== '';
}
