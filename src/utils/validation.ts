/**
 * Input validation utilities for API parameters
 * Provides runtime type checking and sanitization
 */

import { ApiConstants, FormatConstants } from '../config/displayThresholds.js';
import { UNSAFE_TEXT_CHAR_CLASS } from './upstreamText.js';
import { CallerInputError } from '../errors/ApiError.js';
import type { UnitPreferences } from '../config/units.js';
import { AGRI_BASE_MAX_C, AGRI_BASE_MIN_C, CROPS, fahrenheitToCelsius, type Crop } from './agriculture.js';

/**
 * Allowed `source` values, one tuple per tool. Each tuple is read by the
 * handler's validateSource call and by the tool's schema `enum`, so the two
 * cannot drift. Order is the schema's order (tools-list-budget pins it).
 * They live here, not beside the schema, because the handlers import them and
 * the server module imports every handler.
 */
export const FORECAST_SOURCES = ['auto', 'noaa', 'openmeteo'] as const;
export const CURRENT_CONDITIONS_SOURCES = ['auto', 'noaa', 'openmeteo', 'metar'] as const;
export const SUMMARY_SOURCES = ['auto', 'noaa', 'openmeteo'] as const;
export const RIVER_SOURCES = ['auto', 'noaa', 'openmeteo', 'ea', 'eccc'] as const;
export const WILDFIRE_SOURCES = ['auto', 'nifc', 'firms'] as const;

/** Most code points of a refused caller value an error message echoes. */
export const CALLER_VALUE_ECHO_MAX_CHARS = 64;

const CALLER_VALUE_UNSAFE_CHARS = new RegExp(
  `[${UNSAFE_TEXT_CHAR_CLASS}${String.raw`\u2028\u2029`}]`,
  'g'
);

/**
 * Render the caller's own value for the inside of a refusal's quotes, as one bounded, visible line.
 * Caps at CALLER_VALUE_ECHO_MAX_CHARS code points (so an emoji is never split), then appends an
 * ellipsis, and only then escapes: each control, zero-width or bidi character, and U+2028 and
 * U+2029, becomes a two-character escape (newline, return, tab) or a lowercase four-digit unicode
 * escape. It never trims, and it escapes neither quotes nor backslashes: a plain value comes back
 * byte-identical, and a backslash in the value is ambiguous with an escape by design (a diagnostic,
 * not a round-trip literal). The caller renders a non-string by kind first (G204).
 */
export function quoteCallerValue(value: string): string {
  const points = Array.from(value);
  const capped = points.length > CALLER_VALUE_ECHO_MAX_CHARS
    ? points.slice(0, CALLER_VALUE_ECHO_MAX_CHARS).join('') + '\u2026'
    : value;
  return capped.replace(CALLER_VALUE_UNSAFE_CHARS, (ch) => {
    if (ch === '\n') return '\\n';
    if (ch === '\r') return '\\r';
    if (ch === '\t') return '\\t';
    return '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0');
  });
}

/**
 * Render any caller value for the inside of a refusal's quotes, by kind (G204): a string goes
 * through `quoteCallerValue`; `null` is `null`; a number or boolean is `String(x)`; anything
 * else (an object, array, function) is `[typeof]`. It never stringifies an object, so a JSON
 * value with a null `toString` cannot make the refusal itself throw.
 */
export function quoteCallerValueByKind(value: unknown): string {
  if (typeof value === 'string') return quoteCallerValue(value);
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return `[${typeof value}]`;
}

/**
 * Validate the optional `source` against a tool's allowed values.
 * Absent stays absent (the handler applies its own default). Anything else not
 * in the list, `""` and `null` included, is refused. Exact match: no case
 * folding, no trim. The error never stringifies an object.
 * @throws {Error} If the value is not undefined and not an allowed string
 */
export function validateSource<T extends string>(
  value: unknown,
  allowed: readonly T[],
  tool: string
): T | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value === 'string') {
    const match = allowed.find(candidate => candidate === value);
    if (match !== undefined) {
      return match;
    }
  }

  throw new CallerInputError(
    `Invalid source "${quoteCallerValueByKind(value)}". Valid sources for ${tool}: ${allowed.join(', ')}.`
  );
}

/**
 * Validate that latitude is a valid number within range
 * @param lat - Latitude value to validate
 * @throws {Error} If latitude is invalid
 */
export function validateLatitude(lat: unknown): asserts lat is number {
  if (typeof lat !== 'number' || !Number.isFinite(lat)) {
    throw new Error(`Invalid latitude: must be a finite number, received ${typeof lat}`);
  }
  if (lat < -90 || lat > 90) {
    throw new Error(`Invalid latitude: ${lat}. Must be between -90 and 90.`);
  }
}

/**
 * Validate that longitude is a valid number within range
 * @param lon - Longitude value to validate
 * @throws {Error} If longitude is invalid
 */
export function validateLongitude(lon: unknown): asserts lon is number {
  if (typeof lon !== 'number' || !Number.isFinite(lon)) {
    throw new Error(`Invalid longitude: must be a finite number, received ${typeof lon}`);
  }
  if (lon < -180 || lon > 180) {
    throw new Error(`Invalid longitude: ${lon}. Must be between -180 and 180.`);
  }
}

/**
 * Validate coordinate pair
 * @param args - Arguments object potentially containing coordinates
 * @returns Validated coordinates
 * @throws {Error} If coordinates are invalid
 */
export function validateCoordinates(args: unknown): { latitude: number; longitude: number } {
  if (typeof args !== 'object' || args === null) {
    throw new Error('Invalid arguments: expected object with latitude and longitude');
  }

  const { latitude, longitude } = args as Record<string, unknown>;

  validateLatitude(latitude);
  validateLongitude(longitude);

  return { latitude, longitude };
}

/**
 * Validate a positive integer within optional range
 * @param value - Value to validate
 * @param name - Parameter name for error messages
 * @param min - Minimum allowed value (inclusive)
 * @param max - Maximum allowed value (inclusive)
 * @returns Validated number
 * @throws {Error} If value is invalid
 */
export function validatePositiveInteger(
  value: unknown,
  name: string,
  min: number = 1,
  max: number = Number.MAX_SAFE_INTEGER
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid ${name}: must be a finite number, received ${typeof value}`);
  }
  if (!Number.isInteger(value)) {
    throw new Error(`Invalid ${name}: must be an integer, received ${value}`);
  }
  if (value < min || value > max) {
    throw new Error(`Invalid ${name}: ${value}. Must be between ${min} and ${max}.`);
  }
  return value;
}

/**
 * Validate a boolean value
 * @param value - Value to validate
 * @param name - Parameter name for error messages
 * @returns Validated boolean
 * @throws {Error} If value is invalid
 */
export function validateBoolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid ${name}: must be a boolean, received ${typeof value}`);
  }
  return value;
}

/** Matches the YYYY-MM-DD form and captures year, month and day. */
const DATE_STRING_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Milliseconds since the epoch of UTC midnight on a YYYY-MM-DD date, or undefined when the
 * string is not that form or names a day the month does not have. All three parts go to
 * setUTCFullYear, which takes the year as written: Date.UTC would map 0-99 onto 19xx.
 * Never a parse by `new Date(string)`.
 */
function utcDayMs(value: string): number | undefined {
  const parts = DATE_STRING_PATTERN.exec(value);
  if (!parts) return undefined;
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined;
  }
  return date.getTime();
}

/**
 * Validate a calendar date written as YYYY-MM-DD
 *
 * The form is checked by pattern and then by a UTC round-trip, so a day the month
 * does not have (2024-02-30) is refused and never rolled into the next month. The two
 * failures have their own messages. The year is taken as written (0000-9999), so no
 * year floor applies here: the 1940 floor for get_historical_weather lives in
 * validateHistoricalDateRange. The string is returned as given: no coercion.
 * @param value - Value to validate
 * @param name - Parameter name for error messages
 * @returns Validated date string
 * @throws {Error} If value is not a string
 * @throws {CallerInputError} If value is not the YYYY-MM-DD form or not a calendar date
 */
export function validateDateString(value: unknown, name: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid ${name}: must be a string, received ${typeof value}`);
  }

  if (!DATE_STRING_PATTERN.test(value)) {
    throw new CallerInputError(
      `Invalid ${name}: "${quoteCallerValue(value)}" is not a valid date format; use YYYY-MM-DD (for example 2024-07-04).`
    );
  }

  if (utcDayMs(value) === undefined) {
    throw new CallerInputError(
      `Invalid ${name}: "${quoteCallerValue(value)}" is not a valid YYYY-MM-DD calendar date.`
    );
  }

  return value;
}

/**
 * The get_historical_weather date contract. First failure wins:
 * 1. each date is a YYYY-MM-DD calendar date (validateDateString);
 * 2. start_date is not before ApiConstants.historicalEarliestDate;
 * 3. start_date is not after end_date;
 * 4. neither date is after `now` (UTC midnight of the date against the instant);
 * 5. the range, both ends included, is at most ApiConstants.historicalMaxSpanDays.
 * Steps 2 and 3 compare the strings: after step 1 both are NNNN-NN-NN, so lexical
 * order is date order.
 * @param start - Caller's start_date
 * @param end - Caller's end_date
 * @param now - The instant the future check reads
 * @returns The two dates, unchanged
 * @throws {CallerInputError} For a format, calendar, before-floor or over-span refusal
 * @throws {Error} For a non-string date, a reversed range or a future date
 */
export function validateHistoricalDateRange(
  start: unknown,
  end: unknown,
  now: Date
): { start_date: string; end_date: string } {
  const start_date = validateDateString(start, 'start_date');
  const end_date = validateDateString(end, 'end_date');

  const earliest = ApiConstants.historicalEarliestDate;
  if (start_date < earliest) {
    throw new CallerInputError(
      `Invalid start_date: "${quoteCallerValue(start_date)}" is before ${earliest}, the earliest date get_historical_weather covers.`
    );
  }

  if (start_date > end_date) {
    throw new Error('Invalid date range: start_date must be before or equal to end_date');
  }

  // Both are calendar dates after step 1, so utcDayMs is defined for each.
  const startMs = utcDayMs(start_date) as number;
  const endMs = utcDayMs(end_date) as number;
  const today = now.toISOString().split('T')[0];
  if (startMs > now.getTime()) {
    throw new Error(`Start date (${start_date}) cannot be in the future. Current date is ${today}.`);
  }
  if (endMs > now.getTime()) {
    throw new Error(`End date (${end_date}) cannot be in the future. Current date is ${today}.`);
  }

  const maxDays = ApiConstants.historicalMaxSpanDays;
  const days = (endMs - startMs) / 86_400_000 + 1;
  if (days > maxDays) {
    throw new CallerInputError(
      `Invalid date range: ${quoteCallerValue(start_date)} to ${quoteCallerValue(end_date)} is ${days} days; ` +
        `get_historical_weather returns at most ${maxDays} days per call. Split the range into calls of a year or less.`
    );
  }

  return { start_date, end_date };
}

/**
 * Validate forecast days parameter
 * @param args - Arguments object potentially containing days parameter
 * @returns Validated days value (defaults to 7 if not provided)
 * @throws {Error} If days parameter is invalid
 */
export function validateForecastDays(args: unknown): number {
  if (typeof args !== 'object' || args === null) {
    return FormatConstants.defaultForecastDays;
  }

  const { days } = args as Record<string, unknown>;

  if (days === undefined) {
    return FormatConstants.defaultForecastDays;
  }

  return validatePositiveInteger(days, 'days', 1, FormatConstants.maxForecastDays);
}

/**
 * Validate granularity parameter
 * @param value - Value to validate
 * @returns Validated granularity ('daily', 'hourly', 'minutely' or 'seasonal')
 * @throws {Error} If value is invalid
 */
export function validateGranularity(value: unknown): 'daily' | 'hourly' | 'minutely' | 'seasonal' {
  if (value === undefined) {
    return 'daily'; // default
  }

  if (typeof value !== 'string') {
    throw new Error(`Invalid granularity: must be a string, received ${typeof value}`);
  }

  if (value !== 'daily' && value !== 'hourly' && value !== 'minutely' && value !== 'seasonal') {
    throw new CallerInputError(
      `Invalid granularity: "${quoteCallerValue(value)}". Must be one of "daily", "hourly", "minutely" or "seasonal".`
    );
  }

  return value;
}

/**
 * Output verbosity levels for high-volume weather tools.
 * - summary: shortest useful answer (fewest entries, headline-only)
 * - standard: sensible default balancing detail and token cost
 * - full: everything the source provides (long descriptions, all entries)
 */
export type DetailLevel = 'summary' | 'standard' | 'full';

/**
 * Validate the shared `detail` output-control parameter.
 * @param value - Value to validate (from tool args)
 * @param defaultValue - Level to use when omitted (defaults to 'standard')
 * @returns Validated detail level
 * @throws {Error} If value is present but not a valid level
 */
export function validateDetail(
  value: unknown,
  defaultValue: DetailLevel = 'standard'
): DetailLevel {
  if (value === undefined) {
    return defaultValue;
  }

  if (typeof value !== 'string') {
    throw new Error(`Invalid detail: must be a string, received ${typeof value}`);
  }

  if (value !== 'summary' && value !== 'standard' && value !== 'full') {
    throw new CallerInputError(
      `Invalid detail: "${quoteCallerValue(value)}". Must be one of "summary", "standard", or "full".`
    );
  }

  return value;
}

/**
 * Validate optional boolean with default
 * @param value - Value to validate
 * @param name - Parameter name for error messages
 * @param defaultValue - Default value if undefined
 * @returns Validated boolean
 * @throws {Error} If value is invalid
 */
export function validateOptionalBoolean(
  value: unknown,
  name: string,
  defaultValue: boolean
): boolean {
  if (value === undefined) {
    return defaultValue;
  }
  return validateBoolean(value, name);
}

/**
 * Validate an optional ICAO station identifier (`get_aviation_weather`'s `station`).
 *
 * The accepted set is the whole defence for the AWC `ids=` query value: exactly four
 * ASCII letters or digits. No comma (a second station), no URL metacharacter and no
 * non-ASCII letter passes. The pattern is tested on the trimmed input *before*
 * upper-casing, because `toUpperCase` maps some non-ASCII letters onto ASCII
 * (`'ı'` → `'I'`, `'ſ'` → `'S'`), and those must be refused, not normalised.
 *
 * @param value - Value to validate (from tool args)
 * @returns The upper-cased identifier, or `undefined` when omitted (`undefined`,
 *   `null`, or a string that is empty after trimming — empty means omitted)
 * @throws {Error} If value is present and not a four-character identifier
 */
export function validateStationId(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== 'string') {
    throw new Error(`Invalid station: must be a string, received ${typeof value}`);
  }

  const trimmed = value.trim();
  if (trimmed === '') {
    return undefined;
  }

  if (!/^[A-Za-z0-9]{4}$/.test(trimmed)) {
    // 16 UTF-16 units, backed off by one when the last is a high surrogate, so the slice never
    // ends in half of a pair; then the shared echo single-lines it.
    const head = trimmed.slice(0, 16);
    const last = head.charCodeAt(head.length - 1);
    const echoed = last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
    throw new CallerInputError(
      `Invalid station: "${quoteCallerValue(echoed)}". Must be a four-character ICAO airport identifier, for example KJFK or EGLL.`
    );
  }

  return trimmed.toUpperCase();
}

/**
 * Validate historical weather parameters
 * @param args - Arguments object
 * @param now - The instant the date contract's future check reads (default: the current time)
 * @returns Validated parameters
 * @throws {Error} If parameters are invalid
 */
export function validateHistoricalWeatherParams(args: unknown, now: Date = new Date()): {
  latitude: number;
  longitude: number;
  start_date: string;
  end_date: string;
  limit?: number;
} {
  if (typeof args !== 'object' || args === null) {
    throw new Error('Invalid arguments: expected object with coordinates and date range');
  }

  const { latitude, longitude, start_date, end_date, limit } = args as Record<string, unknown>;

  validateLatitude(latitude);
  validateLongitude(longitude);

  const { start_date: validatedStartDate, end_date: validatedEndDate } =
    validateHistoricalDateRange(start_date, end_date, now);

  const result: {
    latitude: number;
    longitude: number;
    start_date: string;
    end_date: string;
    limit?: number;
  } = {
    latitude,
    longitude,
    start_date: validatedStartDate,
    end_date: validatedEndDate,
  };

  if (limit !== undefined) {
    result.limit = validatePositiveInteger(limit, 'limit', 1, FormatConstants.maxHistoricalLimit);
  }

  return result;
}

const MS_PER_DAY = 86_400_000;
/** start_date may reach back this many UTC days from today (one season, A1). */
const AGRI_START_DATE_DAYS_BACK = 366;

/**
 * Validate get_agricultural_weather's `crop`, `base_temperature` and `start_date`.
 * Absent (undefined) stays absent. Nothing is coerced: a numeric string is refused.
 * - crop: one of CROPS, exact match.
 * - base_temperature: a finite number in the caller's unit (F when prefs.temperature is F,
 *   else C), converted to C, then AGRI_BASE_MIN_C..AGRI_BASE_MAX_C inclusive. Both ends
 *   convert exactly ((104 - 32) / 1.8 === 40, (-4 - 32) / 1.8 === -20), so no epsilon.
 * - start_date: a calendar date within [utcToday - 366, utcToday + 1] from `now` (A1).
 * @throws {CallerInputError} For a refused crop, base_temperature or start_date value
 * @throws {Error} For a non-string start_date (validateDateString)
 */
export function validateAgriculturalWeatherParams(
  args: unknown,
  prefs: UnitPreferences,
  now: Date
): { crop?: Crop; baseTemperatureC?: number; startDate?: string } {
  const record: Record<string, unknown> =
    typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
  const result: { crop?: Crop; baseTemperatureC?: number; startDate?: string } = {};

  const crop = record.crop;
  if (crop !== undefined) {
    const match = CROPS.find(candidate => candidate === crop);
    if (match === undefined) {
      throw new CallerInputError(
        `Invalid crop "${quoteCallerValueByKind(crop)}". Valid crops: ${CROPS.join(', ')}.`
      );
    }
    result.crop = match;
  }

  const base = record.base_temperature;
  if (base !== undefined) {
    const fahrenheit = prefs.temperature === 'F';
    const baseC = typeof base === 'number' && Number.isFinite(base)
      ? (fahrenheit ? fahrenheitToCelsius(base) : base)
      : undefined;
    if (baseC === undefined || baseC < AGRI_BASE_MIN_C || baseC > AGRI_BASE_MAX_C) {
      const range = fahrenheit ? '-4 to 104 \u00b0F' : '-20 to 40 \u00b0C';
      throw new CallerInputError(
        `Invalid base_temperature "${quoteCallerValueByKind(base)}". Must be a number from ${range}.`
      );
    }
    result.baseTemperatureC = baseC;
  }

  const startValue = record.start_date;
  if (startValue !== undefined) {
    const startDate = validateDateString(startValue, 'start_date');
    const startMs = utcDayMs(startDate) as number;
    const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    if (startMs > todayMs + MS_PER_DAY) {
      throw new CallerInputError(`Invalid start_date: "${quoteCallerValue(startDate)}" is in the future.`);
    }
    if (startMs < todayMs - AGRI_START_DATE_DAYS_BACK * MS_PER_DAY) {
      throw new CallerInputError(
        `Invalid start_date: "${quoteCallerValue(startDate)}" is more than 366 days ago (one season).`
      );
    }
    result.startDate = startDate;
  }

  return result;
}
