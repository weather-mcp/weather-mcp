/**
 * Transport-failure classifiers for the live smoke tests of the weather and fire services
 * (GOTCHAS G9): Open-Meteo, NOAA, ACIS, FIRMS, AviationWeather, RainViewer, the Environment
 * Agency flood warnings, the CPC outlooks, SWPC, SNOTEL, the US Drought Monitor (with its Census
 * county lookup), the SPC, the NWS smoke forecast and the NOAA drought outlooks. Sibling of `liveAlertTransport.ts`, which covers the alert feeds.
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
 * and a union would accept each service's text for the others. The one exception is
 * `isDirectAxiosTransportFailure`, which classifies a raw axios error from a test's own direct
 * request (no service mapper in between) by its status and code, not by message text.
 * `fanOutFailureToThrow` is not a classifier: it picks which failure of a fan-out to throw, using
 * the service's own classifier.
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

const EA_FLOOD_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'Environment Agency flood-monitoring request timed out',
  'Unable to connect to the Environment Agency flood-monitoring API',
  'Environment Agency flood-monitoring rate limit exceeded',
]);
const EA_FLOOD_SERVER_ERROR = /^Environment Agency flood-monitoring server error \(status 5\d\d\)$/;

const CPC_OUTLOOK_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'CPC outlook request timed out',
  'Unable to connect to the CPC outlook service',
]);
const CPC_OUTLOOK_THROTTLE_OR_SERVER_ERROR = /^CPC outlook returned status (429|5\d\d)$/;

const SWPC_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'SWPC aurora grid request timed out',
  'SWPC Kp index request timed out',
  'SWPC space weather scales request timed out',
  'SWPC watches and warnings request timed out',
  'Unable to connect to SWPC',
  'SWPC rate limit reached',
  'SWPC aurora grid unavailable (server error)',
  'SWPC Kp index unavailable (server error)',
  'SWPC space weather scales unavailable (server error)',
  'SWPC watches and warnings unavailable (server error)',
]);

const SNOTEL_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'SNOTEL request timed out',
  'Unable to connect to SNOTEL',
]);
const SNOTEL_THROTTLE_OR_SERVER_ERROR = /^SNOTEL returned status (429|5\d\d)$/;

const USDM_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'Census county lookup request timed out',
  'Unable to connect to Census county lookup',
  'US Drought Monitor request timed out',
  'Unable to connect to US Drought Monitor',
]);
const USDM_THROTTLE_OR_SERVER_ERROR =
  /^(Census county lookup|US Drought Monitor) returned status (429|5\d\d)$/;

const SPC_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'SPC outlook request timed out',
  'SPC storm reports request timed out',
  'Unable to connect to the SPC',
]);
const SPC_THROTTLE_OR_SERVER_ERROR = /^SPC (outlook|storm reports) returned status (429|5\d\d)$/;

const SMOKE_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'NWS smoke forecast request timed out',
  'Unable to connect to the NWS smoke forecast service',
  'NWS smoke forecast rate limit exceeded',
]);
const SMOKE_SERVER_ERROR = /^NWS smoke forecast server error \(status 5\d\d\)$/;

const DROUGHT_OUTLOOK_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set(
  ['NOAA monthly drought outlook', 'NOAA seasonal drought outlook'].flatMap((label) => [
    `${label} request timed out`,
    `Unable to connect to the ${label} service`,
    `${label} rate limit exceeded`,
  ])
);
const DROUGHT_OUTLOOK_SERVER_ERROR = /^NOAA (?:monthly|seasonal) drought outlook server error \(status 5\d\d\)$/;

/** An Error whose message is in `messages` or matches `pattern` exactly. */
function matchesExactly(err: unknown, messages: ReadonlySet<string>, pattern?: RegExp): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return messages.has(err.message) || (pattern !== undefined && pattern.test(err.message));
}

/**
 * Environment Agency flood warnings: timeout, connection failure (the shared connection set,
 * `isConnectionFailureCode`), 429 and 5xx only.
 */
export function isEnvironmentAgencyFloodTransportFailure(err: unknown): boolean {
  return matchesExactly(err, EA_FLOOD_TRANSPORT_MESSAGES, EA_FLOOD_SERVER_ERROR);
}

/** CPC 6-10 / 8-14 day outlooks: timeout, connection failure, 429 and 5xx only. */
export function isCpcOutlookTransportFailure(err: unknown): boolean {
  return matchesExactly(err, CPC_OUTLOOK_TRANSPORT_MESSAGES, CPC_OUTLOOK_THROTTLE_OR_SERVER_ERROR);
}

/** NOAA SWPC (all four products): timeout, connection failure, 429 and 5xx only. */
export function isSwpcTransportFailure(err: unknown): boolean {
  return matchesExactly(err, SWPC_TRANSPORT_MESSAGES);
}

/** USDA NRCS SNOTEL: timeout, connection failure, 429 and 5xx only. */
export function isSnotelTransportFailure(err: unknown): boolean {
  return matchesExactly(err, SNOTEL_TRANSPORT_MESSAGES, SNOTEL_THROTTLE_OR_SERVER_ERROR);
}

/** US Drought Monitor and its Census county lookup: timeout, connection failure, 429 and 5xx only. */
export function isUsdmTransportFailure(err: unknown): boolean {
  return matchesExactly(err, USDM_TRANSPORT_MESSAGES, USDM_THROTTLE_OR_SERVER_ERROR);
}

/** SPC outlooks and storm reports: timeout, connection failure, 429 and 5xx only. */
export function isSpcTransportFailure(err: unknown): boolean {
  return matchesExactly(err, SPC_TRANSPORT_MESSAGES, SPC_THROTTLE_OR_SERVER_ERROR);
}

/** NWS smoke forecast: timeout, connection failure, 429 and 5xx only. */
export function isSmokeTransportFailure(err: unknown): boolean {
  return matchesExactly(err, SMOKE_TRANSPORT_MESSAGES, SMOKE_SERVER_ERROR);
}

/** NOAA drought outlooks, either map: timeout, connection failure, 429 and 5xx only. */
export function isDroughtOutlookTransportFailure(err: unknown): boolean {
  return matchesExactly(err, DROUGHT_OUTLOOK_TRANSPORT_MESSAGES, DROUGHT_OUTLOOK_SERVER_ERROR);
}

const DIRECT_AXIOS_TIMEOUT_CODES: ReadonlySet<string> = new Set([
  'ECONNABORTED',
  'ETIMEDOUT',
  'ERR_CANCELED',
]);

/**
 * Copied from `CONNECTION_FAILURE_CODES` (`src/utils/connectionFailure.ts`), because this module
 * imports nothing from `src/`. The lock asserts this copy covers every code there (G138).
 */
const DIRECT_AXIOS_CONNECTION_CODES: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'ECONNRESET',
  'EAI_AGAIN',
  'EPIPE',
  'ENETUNREACH',
  'EHOSTUNREACH',
]);

/**
 * A raw axios error from a live test's own direct request (the CPC freshness check, the EA national
 * sample). This is the one classifier here that is not per service: no service mapper stands
 * between the request and the test, so there is no fixed message to match.
 *
 * Only an axios error (`isAxiosError === true`) can qualify. The response is checked before the
 * code: with a response, only 429 and 500-599 are transport. Without one, only a timeout code or a
 * connection-failure code is. `ERR_BAD_OPTION`, an axios error with no code, and anything else are
 * refused.
 */
export function isDirectAxiosTransportFailure(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const candidate = err as { isAxiosError?: unknown; response?: unknown; code?: unknown };
  if (candidate.isAxiosError !== true) {
    return false;
  }
  if (candidate.response !== undefined && candidate.response !== null) {
    const status = (candidate.response as { status?: unknown }).status;
    return (
      typeof status === 'number' &&
      Number.isInteger(status) &&
      (status === 429 || (status >= 500 && status <= 599))
    );
  }
  const code = candidate.code;
  return (
    typeof code === 'string' &&
    (DIRECT_AXIOS_TIMEOUT_CODES.has(code) || DIRECT_AXIOS_CONNECTION_CODES.has(code))
  );
}

/**
 * The failure a live test over a fan-out should throw (G9's fan-out clause): the first one the
 * service's classifier refuses, else the first failure (every one is transport, so the caller's
 * catch skips on it), else `undefined` when nothing failed. Throwing only the first failure would
 * let a skippable 503 on one request hide a 404 or a shape error on another.
 */
export function fanOutFailureToThrow(
  failures: readonly unknown[],
  isTransport: (err: unknown) => boolean
): unknown {
  return failures.find((err) => !isTransport(err)) ?? failures[0];
}
