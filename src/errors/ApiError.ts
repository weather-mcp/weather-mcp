/**
 * Custom error classes for better error handling and logging
 */

import { isRemoteCaller } from '../utils/callerAudience.js';

/**
 * Closed set of services that can raise a sanitized ApiError
 */
export type ApiServiceName =
  | 'NOAA'
  | 'OpenMeteo'
  | 'NCEI'
  | 'RainViewer'
  | 'Nominatim'
  | 'AviationWeather';

/**
 * How each service is named in text a user reads. `ApiServiceName` is an
 * identifier and stays one (logs, `error.service`); this is the brand.
 * A `Record` so a new service cannot be added without choosing its name.
 */
const SERVICE_DISPLAY_NAMES: Record<ApiServiceName, string> = {
  NOAA: 'NOAA',
  OpenMeteo: 'Open-Meteo',
  NCEI: 'NCEI',
  RainViewer: 'RainViewer',
  Nominatim: 'Nominatim',
  AviationWeather: 'AviationWeather',
};

export function serviceDisplayName(service: ApiServiceName): string {
  return SERVICE_DISPLAY_NAMES[service];
}

/**
 * The runtime list of the closed `ApiServiceName` union.
 */
export const API_SERVICE_NAMES: readonly ApiServiceName[] = Object.freeze(
  Object.keys(SERVICE_DISPLAY_NAMES) as ApiServiceName[]
);

/**
 * Each service's own home page, linked under "For more information:" when it
 * fails. A `Record` so a new service cannot be added without choosing its link.
 */
const SERVICE_HELP_LINKS: Record<ApiServiceName, string> = {
  NOAA: 'https://www.weather.gov/',
  OpenMeteo: 'https://open-meteo.com/',
  NCEI: 'https://www.ncei.noaa.gov/',
  RainViewer: 'https://www.rainviewer.com/',
  Nominatim: 'https://nominatim.org/',
  AviationWeather: 'https://aviationweather.gov/',
};

export function serviceHelpLink(service: ApiServiceName): string {
  return SERVICE_HELP_LINKS[service];
}

/**
 * Base error class for API-related errors
 */
export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly service: ApiServiceName;
  public readonly userMessage: string;
  public readonly helpLinks: string[];
  public readonly isRetryable: boolean;

  constructor(
    message: string,
    statusCode: number,
    service: ApiServiceName,
    userMessage: string,
    helpLinks: string[] = [],
    isRetryable: boolean = false
  ) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.service = service;
    this.userMessage = userMessage;
    this.helpLinks = helpLinks;
    this.isRetryable = isRetryable;

    // Maintains proper stack trace for where our error was thrown (only available on V8)
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }

  /**
   * Format error for display to user
   */
  toUserMessage(): string {
    let message = `${serviceDisplayName(this.service)} API Error: ${this.userMessage}`;

    if (this.helpLinks.length > 0) {
      message += '\n\nFor more information:\n';
      this.helpLinks.forEach(link => {
        message += `- ${link}\n`;
      });
    }

    return message;
  }
}

/**
 * Rate limit error - too many requests
 */
export class RateLimitError extends ApiError {
  public readonly retryAfter?: number;

  constructor(service: ApiServiceName, messageOrRetryAfter?: string | number, retryAfter?: number) {
    // Handle backwards compatibility: if second param is number, treat it as retryAfter
    let message: string | undefined;
    let retry: number | undefined;

    if (typeof messageOrRetryAfter === 'number') {
      message = undefined;
      retry = messageOrRetryAfter;
    } else if (typeof messageOrRetryAfter === 'string') {
      message = messageOrRetryAfter;
      retry = retryAfter;
    }

    const userMessage = message || (retry
      ? `Rate limit exceeded. Please retry after ${retry} seconds.`
      : 'Rate limit exceeded. Please retry in a few seconds.');

    super(
      `Rate limit exceeded for ${serviceDisplayName(service)}`,
      429,
      service,
      userMessage,
      [serviceHelpLink(service)],
      true // Retryable after waiting
    );

    this.name = 'RateLimitError';
    this.retryAfter = retry;
  }
}

/**
 * Service unavailable error - API is down or timing out
 */
export class ServiceUnavailableError extends ApiError {
  /**
   * The `code` of the underlying error when it was a string (for example axios's
   * `ECONNABORTED`). The retry ladders read it to tell a timeout from other
   * unavailability. It is never the error object.
   */
  public readonly causeCode?: string;

  constructor(service: ApiServiceName, messageOrError?: string | Error, originalError?: Error) {
    // Handle backwards compatibility: if second param is Error, treat it as originalError
    let message: string | undefined;
    let error: Error | undefined;

    if (typeof messageOrError === 'string') {
      message = messageOrError;
      error = originalError;
    } else if (messageOrError instanceof Error) {
      message = undefined;
      error = messageOrError;
    }

    const userMessage = message || `The ${serviceDisplayName(service)} weather service is temporarily unavailable. Please try again in a few minutes.`;

    super(
      `${serviceDisplayName(service)} API is currently unavailable`,
      503,
      service,
      userMessage,
      [serviceHelpLink(service)],
      true // Retryable
    );

    this.name = 'ServiceUnavailableError';

    const code = (error as { code?: unknown } | undefined)?.code;
    if (typeof code === 'string') this.causeCode = code;

    if (error && error.stack) {
      this.stack = `${this.stack}\nCaused by: ${error.stack}`;
    }
  }
}

/**
 * Invalid location error - coordinates not supported or out of range
 */
export class InvalidLocationError extends ApiError {
  public readonly latitude?: number;
  public readonly longitude?: number;

  constructor(
    service: ApiServiceName,
    message: string,
    latitude?: number,
    longitude?: number
  ) {
    super(
      message,
      400,
      service,
      message,
      [],
      false // Not retryable
    );

    this.name = 'InvalidLocationError';
    this.latitude = latitude;
    this.longitude = longitude;
  }
}

/**
 * Data not found error - requested data doesn't exist
 */
export class DataNotFoundError extends ApiError {
  constructor(service: ApiServiceName, message: string) {
    super(
      message,
      404,
      service,
      message,
      [],
      false // Not retryable
    );

    this.name = 'DataNotFoundError';
  }
}

/**
 * Validation error - invalid input parameters
 */
export class ValidationError extends Error {
  public readonly field?: string;
  public readonly value?: unknown;

  constructor(message: string, field?: string, value?: unknown) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
    this.value = value;

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }
}

/**
 * A refusal of a value the caller sent on this call (`source: "nooa"`, a date
 * string, a saved alias that does not exist).
 *
 * `formatErrorForUser` returns its text as written, under the usual `Error: `
 * prefix. The generic tail's three network-code replacements (`ECONNREFUSED`,
 * `ETIMEDOUT`, `ENOTFOUND`) are for unmapped runtime and library errors; here
 * they would rewrite the caller's own words, so `source: "ETIMEDOUT"` would read
 * as a connection timeout.
 *
 * It is not an `ApiError`, so `ApiServiceName` is untouched, and not a
 * `ValidationError`, whose `Validation Error: ` prefix would change the visible
 * text of every refusal that converts to it.
 *
 * It does not set `this.name`, on purpose: the name stays the inherited
 * `'Error'`. The dispatch catch logs the class name through
 * `describeErrorForLogging`, and `tests/unit/log-privacy.test.ts` pins `'Error'`
 * for these refusals. Identify it with `instanceof`, never by name.
 */
export class CallerInputError extends Error {
  constructor(message: string) {
    super(message);

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }
}

/**
 * The user-facing text shown when the optional `mqtt` package is absent.
 *
 * This single string reaches the user through three surfaces, so it is defined
 * once and never reworded per-surface:
 *   1. `get_lightning_activity` — as `Error: <this>` via `formatErrorForUser`
 *   2. `get_weather_summary` — inline in its `## lightning (unavailable)` section
 *   3. `docs/ERROR_HANDLING.md` — quoted verbatim
 *
 * It names the package, states plainly that it is not installed, and gives the
 * remedy. It carries no file path and no stack: the reader needs the fix, not
 * our node_modules layout.
 */
export const MQTT_UNAVAILABLE_MESSAGE =
  'This server was installed without the optional "mqtt" package, which lightning ' +
  'detection requires. Reinstall without --omit=optional ' +
  '(e.g. npm install -g @dangahagan/weather-mcp) to enable it.';

/**
 * The optional `mqtt` package could not be resolved.
 *
 * Deliberately a plain `Error` and **not** an `ApiError`: `ApiServiceName` is a
 * closed union that does not include Blitzortung, and this is a local packaging
 * state rather than an upstream service failure. `formatErrorForUser` has no
 * branch for it, so it falls through to the generic sanitiser and the user sees
 * `Error: <message>`.
 *
 * This is a **contract** failure, not garnish. Lightning is safety data, so an
 * absent module must never degrade into an empty strike list — that would render
 * as an all-clear built from a missing dependency.
 */
export class MqttUnavailableError extends Error {
  constructor(message: string = MQTT_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = 'MqttUnavailableError';

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }
}

/**
 * The user-facing text shown when the optional `mqtt` package is installed but
 * cannot be loaded.
 *
 * A different state from `MQTT_UNAVAILABLE_MESSAGE`, and deliberately a
 * different message: telling someone to reinstall without `--omit=optional`
 * when they never omitted it sends them after the wrong fix. Reaches the same
 * two surfaces (`get_lightning_activity`, `get_weather_summary`).
 *
 * Fixed text with no path and no stack — the underlying failure can carry a
 * `Require stack:` of absolute paths, and none of that belongs in a tool result.
 */
export const MQTT_LOAD_FAILED_MESSAGE =
  'The optional "mqtt" package is installed but could not be loaded, so lightning ' +
  'detection is unavailable. This usually means a damaged or partial install; ' +
  'reinstalling the server (e.g. npm install -g @dangahagan/weather-mcp) repairs it.';

/**
 * The optional `mqtt` package resolved but failed to load.
 *
 * Distinct from {@link MqttUnavailableError} so the two remedies stay distinct,
 * but the same **contract** posture: lightning is safety data, and a module that
 * failed to load is not an empty feed. Without this, the loader's "real fault"
 * rethrow fell through `getLightningStrikes`'s generic catch to `return []` and
 * rendered a green safety verdict built from a broken dependency — verified
 * against the built dist with a corrupted `mqtt` and with one of its transitive
 * dependencies removed.
 *
 * Note that a corrupt CommonJS package reports `MODULE_NOT_FOUND`, not
 * `ERR_MODULE_NOT_FOUND`, so it never reaches the absence branch — see
 * `loadMqtt` in `src/services/blitzortung.ts`.
 */
export class MqttLoadFailedError extends Error {
  constructor(message: string = MQTT_LOAD_FAILED_MESSAGE) {
    super(message);
    this.name = 'MqttLoadFailedError';

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }
}

/**
 * Check if an error is retryable
 */
export function isRetryableError(error: Error): boolean {
  if (error instanceof ApiError) {
    return error.isRetryable;
  }

  // Network errors are generally retryable
  if (
    error.message.includes('ECONNREFUSED') ||
    error.message.includes('ETIMEDOUT') ||
    error.message.includes('ENOTFOUND')
  ) {
    return true;
  }

  return false;
}

/**
 * What a remote caller reads in place of a runtime or library error's own text.
 * It names no class, path or value. The operator's log has the class and code.
 */
export const REMOTE_INTERNAL_ERROR_MESSAGE =
  "The server could not complete this request because of an internal error. The server's log has the details.";

/** Built-in error classes the runtime throws. None is ever a message this project wrote for a user. */
const RUNTIME_ERROR_CLASSES: ReadonlyArray<new (...args: never[]) => Error> = [
  TypeError,
  RangeError,
  ReferenceError,
  SyntaxError,
  URIError,
  EvalError,
  AggregateError,
];

/** A string own-or-inherited property, read so that a hostile getter cannot throw out of the caller. */
function readStringProperty(value: object, key: string): string | undefined {
  try {
    const found: unknown = (value as Record<string, unknown>)[key];
    return typeof found === 'string' ? found : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The text of a caught error that the current caller may read.
 *
 * A local caller (stdio, and any path that sets no audience) gets the error's
 * own message, unchanged. A remote caller (the HTTP entry) gets:
 *
 * - the error's `remoteMessage`, when it carries one — the same statement with
 *   no host detail (the saved-location store's errors do);
 * - {@link REMOTE_INTERNAL_ERROR_MESSAGE} for anything that is not an `Error`,
 *   for a built-in runtime class (`TypeError` and its siblings), and for any
 *   non-`ApiError` carrying a string `code` or `syscall` — an `fs` error, a
 *   Node `ERR_*` error, a module-load failure, a raw axios error. Those
 *   messages are written by the runtime or a library, and they carry absolute
 *   paths, property names and addresses;
 * - the error's own message otherwise. A plain `Error` with a fixed,
 *   pre-written message is this project's convention for peripheral services,
 *   and several are contract disclosures on safety data, so they pass through.
 *
 * Every site that puts a caught error's text into a tool result goes through
 * this function, never through `error.message`.
 */
export function errorTextForCaller(error: unknown): string {
  if (!isRemoteCaller()) {
    return error instanceof Error ? error.message : String(error);
  }

  if (typeof error === 'object' && error !== null) {
    const remoteMessage = readStringProperty(error, 'remoteMessage');
    if (remoteMessage) {
      return remoteMessage;
    }
  }

  if (!(error instanceof Error)) {
    return REMOTE_INTERNAL_ERROR_MESSAGE;
  }

  if (RUNTIME_ERROR_CLASSES.some((runtimeClass) => error instanceof runtimeClass)) {
    return REMOTE_INTERNAL_ERROR_MESSAGE;
  }

  if (
    !(error instanceof ApiError) &&
    (readStringProperty(error, 'code') !== undefined || readStringProperty(error, 'syscall') !== undefined)
  ) {
    return REMOTE_INTERNAL_ERROR_MESSAGE;
  }

  return error.message;
}

/**
 * Format error for user display
 */
export function formatErrorForUser(error: Error): string {
  if (error instanceof ApiError) {
    return error.toUserMessage();
  }

  if (error instanceof ValidationError) {
    return `Validation Error: ${error.message}`;
  }

  // The caller's own value, quoted in a refusal: never reworded as a network error.
  if (error instanceof CallerInputError) {
    return `Error: ${errorTextForCaller(error)}`;
  }

  // Sanitize generic errors to avoid leaking sensitive information. A remote
  // caller reads a path-free message, or a fixed sentence for a runtime error.
  const sanitizedMessage = errorTextForCaller(error)
    .replace(/ECONNREFUSED/, 'Connection refused')
    .replace(/ETIMEDOUT/, 'Connection timed out')
    .replace(/ENOTFOUND/, 'Service not found');

  return `Error: ${sanitizedMessage}`;
}
