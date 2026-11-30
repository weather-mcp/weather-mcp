/**
 * Transport-failure classifiers for the live smoke tests of the weather and fire services
 * (GOTCHAS G9). Sibling of `liveAlertTransport.ts`, which covers the alert feeds.
 *
 * A live smoke test may skip (log and pass) only when the upstream could not be reached or
 * answered with a server-side fault. Anything else — a 4xx, an unexpected body shape, an
 * unclassified failure, an assertion error — must be rethrown, or a real contract regression
 * reads as a network flake.
 *
 * Each classifier matches the service's own fixed, pre-written transport messages by exact
 * equality (a `Set` lookup, plus at most one anchored pattern for the 5xx status). It never
 * uses `includes`, and it never trims or folds case: a looser match would accept a regression
 * text that happens to contain a transport phrase.
 *
 * There is one function per service, not one shared union: each service's vocabulary differs,
 * and a union would accept each service's text for the others.
 *
 * Some classifiers also read `userMessage`. `ServiceUnavailableError.message` is one fixed
 * string per class, and for RainViewer (every failure, shape and 4xx included) and
 * AviationWeather (an unclassifiable failure included) it covers more than transport, so the
 * fixed `userMessage` decides. It is read duck-typed, so this module imports nothing from
 * `src/`.
 *
 * The strings are copied here on purpose. `tests/unit/live-service-transport.test.ts` is the
 * lock: it drives the real services and pins every message, so a reworded service message
 * turns a named row red.
 */

/** The `userMessage` of an error, only when it is a string. */
function userMessageOf(err: Error): string | undefined {
  const value = (err as { userMessage?: unknown }).userMessage;
  return typeof value === 'string' ? value : undefined;
}

const OPENMETEO_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'Open-Meteo API is currently unavailable',
  'Rate limit exceeded for Open-Meteo',
]);

const NOAA_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'NOAA API is currently unavailable',
  'Rate limit exceeded for NOAA',
]);

const ACIS_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'ACIS request timed out',
  'Unable to connect to ACIS API',
  'ACIS API returned status 429',
]);

const ACIS_SERVER_ERROR = /^ACIS API returned status 5\d\d$/;

const FIRMS_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'FIRMS service request timed out. The service may be temporarily unavailable.',
  'FIRMS service is temporarily unavailable. Please try again later.',
  'FIRMS service rate limit reached. Please try again later.',
  'Failed to reach FIRMS service. Please check your network connection.',
]);

const AVIATION_UNAVAILABLE = 'AviationWeather API is currently unavailable';
const AVIATION_UNKNOWN_DETAIL = 'Unknown error occurred while contacting AviationWeather API';
const AVIATION_RATE_LIMIT = 'AviationWeather API request failed with status 429';

const RAINVIEWER_UNAVAILABLE = 'RainViewer API is currently unavailable';
const RAINVIEWER_TRANSPORT_DETAILS: ReadonlySet<string> = new Set([
  'Failed to fetch radar data: the request timed out',
  'Failed to fetch radar data: unable to connect to RainViewer',
  'Failed to fetch radar data: RainViewer returned HTTP 429',
]);
const RAINVIEWER_SERVER_ERROR = /^Failed to fetch radar data: RainViewer returned HTTP 5\d\d$/;

/** Open-Meteo: 5xx, timeout, connection failure and 429 only. */
export function isOpenMeteoTransportFailure(err: unknown): boolean {
  return err instanceof Error && OPENMETEO_TRANSPORT_MESSAGES.has(err.message);
}

/** NOAA: 5xx, timeout, connection failure and 429 only. */
export function isNoaaTransportFailure(err: unknown): boolean {
  return err instanceof Error && NOAA_TRANSPORT_MESSAGES.has(err.message);
}

/** ACIS: timeout, connection refused, 429 and a body-less 5xx only. */
export function isAcisTransportFailure(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return ACIS_TRANSPORT_MESSAGES.has(err.message) || ACIS_SERVER_ERROR.test(err.message);
}

/** FIRMS: timeout, 429, 5xx and no-response only. */
export function isFirmsTransportFailure(err: unknown): boolean {
  return err instanceof Error && FIRMS_TRANSPORT_MESSAGES.has(err.message);
}

/** AviationWeather: an unavailable error with a known cause, or the fixed 429 text. */
export function isAviationWeatherTransportFailure(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  if (err.message === AVIATION_RATE_LIMIT) {
    return true;
  }
  return err.message === AVIATION_UNAVAILABLE && userMessageOf(err) !== AVIATION_UNKNOWN_DETAIL;
}

/** RainViewer: the one unavailable class, narrowed by its fixed `userMessage`. */
export function isRainViewerTransportFailure(err: unknown): boolean {
  if (!(err instanceof Error) || err.message !== RAINVIEWER_UNAVAILABLE) {
    return false;
  }
  const detail = userMessageOf(err);
  if (detail === undefined) {
    return false;
  }
  return RAINVIEWER_TRANSPORT_DETAILS.has(detail) || RAINVIEWER_SERVER_ERROR.test(detail);
}
