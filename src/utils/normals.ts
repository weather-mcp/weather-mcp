/**
 * Utility functions for computing climate normals from historical data
 *
 * Climate normals are 30-year averages (1991-2020) used to provide
 * context for current weather conditions.
 *
 * Cascade, first answer wins:
 * 1. NCEI (US only, requires token) for official normals
 * 2. RCC ACIS (US only, keyless): NCEI 1991-2020 normals for the nearest
 *    qualifying station within 25 km
 * 3. Open-Meteo (global, no token) computed normals
 * Steps 1 and 2 are garnish: any failure falls through to the next step.
 */

import { DateTime } from 'luxon';
import type { OpenMeteoHistoricalResponse, ClimateNormals } from '../types/openmeteo.js';
import { celsiusToFahrenheit } from './units.js';
import { UnitPreferences, IMPERIAL_PREFERENCES } from '../config/units.js';
import { temperatureLabel, precipitationLabel } from './unitFormat.js';
import type { OpenMeteoService } from '../services/openmeteo.js';
import type { NCEIService } from '../services/ncei.js';
import { NceiTokenRejectedError } from '../services/ncei.js';
import type { AcisService } from '../services/acis.js';
import {
  ACIS_NORMALS_REQUEST_TIMEOUT_MS,
  acisStationListTimeoutMs,
  formatAcisNormalsStationLine,
  normalsSlot,
  selectNormalsStation
} from './acisNormals.js';
import { MIN_RETRY_ATTEMPT_MS, remainingToolBudgetMs } from './toolBudget.js';
import { logger, redactCoordinatesForLogging, describeErrorForLogging } from './logger.js';
import { isInUS } from './geography.js';
import { isUsStationPoint } from './nwsJurisdiction.js';
import { DataNotFoundError } from '../errors/ApiError.js';
import { MONTH_NAMES } from './records.js';
/**
 * The daily series are declared `(number | null)[]`, as Open-Meteo sends them.
 * `finiteSampleAt` turns a published `null` — and a missing or short array —
 * into "no sample", mirroring `modelComparison.ts`'s `extractModelSeries`
 * guard. This is the D2 fix: the prior compute
 * (`computeNormalsFrom30YearData`) filtered on `!== undefined` only, so a JSON
 * `null` reached `reduce` and `sum + null` coerced to `+ 0`, dragging every
 * mean down.
 */
import { finiteOrNull, finiteSampleAt } from './finiteSample.js';

/**
 * Climate normals are stored canonically in imperial units (°F, inches).
 * These helpers convert them to the caller's preferred units for display, or
 * return `null` when the conversion overflows (a finite stored value can leave
 * the double range once converted); the caller omits that line.
 */
function normalTempToPref(fahrenheit: number, prefs: UnitPreferences): number | null {
  return finiteOrNull(
    prefs.temperature === 'C' ? Math.round(((fahrenheit - 32) * 5) / 9) : Math.round(fahrenheit)
  );
}

function normalPrecipToPref(inches: number, prefs: UnitPreferences): number | null {
  return finiteOrNull(
    prefs.precipitation === 'mm'
      ? Math.round(inches * 25.4 * 10) / 10
      : Math.round(inches * 100) / 100
  );
}

/**
 * Convert millimeters to inches
 */
function millimetersToInches(mm: number): number {
  return mm / 25.4;
}

// ---------------------------------------------------------------------------
// Full-year normals table (D1/D2/D5) — one archive pull per location,
// computing all 366 MM-DD slots in one pass. Types live here (not
// `src/types/`), mirroring the `modelComparison.ts` exported-result
// precedent for a pure util module (A3).
// ---------------------------------------------------------------------------

/**
 * One slot of the 366-slot climate-normals table. Values are **unrounded**,
 * canonical imperial (°F, inches) — D5 moves all rounding to render time, so
 * these are the raw converted means, not the display-ready numbers
 * `formatNormals`/`normalTempToPref`/`normalPrecipToPref` produce.
 *
 * `sampleCount` is the number of samples the slot's mean was computed from —
 * specifically the minimum count across the three variables, since a slot is
 * available only when *every* variable clears its minimum (A1, all-or-nothing:
 * `ClimateNormals` has no partial-data shape), so the minimum is the binding
 * constraint.
 */
export interface NormalsTableSlot {
  tempHigh: number;
  tempLow: number;
  precipitation: number;
  sampleCount: number;
}

/**
 * A full climate-normals table, keyed `"MM-DD"` (zero-padded, e.g. `"01-05"`,
 * `"02-29"`). `computeNormalsTable` always populates all 366 keys (using a
 * leap-year calendar so `"02-29"` exists), so a valid key's value is always
 * one of `NormalsTableSlot | null` — `null` marks an explicitly unavailable
 * slot (too few qualifying samples), distinguishable from an absent/mistyped
 * key, which would read `undefined` and never occurs for a real `"MM-DD"`.
 */
export type NormalsTable = Record<string, NormalsTableSlot | null>;

/** Minimum non-null samples required for a slot to be available (D2, half of 30 years). */
const NORMALS_MIN_SAMPLES = 15;

/**
 * Feb 29 carve-out (D2): only 8 leap days exist in 1991-2020, so the
 * default 15-sample rule would make this slot permanently unavailable.
 */
const NORMALS_MIN_SAMPLES_FEB29 = 6;

const FEB_29_KEY = '02-29';

/** Reference leap year used only to enumerate every calendar MM-DD, including Feb 29. */
const LEAP_YEAR_FOR_CALENDAR = 2020;

/** Sum of a numeric array; only ever called with a non-empty array in this module. */
function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** Build an empty table with all 366 `"MM-DD"` keys present and unavailable (`null`). */
function buildEmptyNormalsTable(): NormalsTable {
  const table: NormalsTable = {};
  for (let month = 1; month <= 12; month++) {
    const daysInMonth = new Date(LEAP_YEAR_FOR_CALENDAR, month, 0).getDate();
    for (let day = 1; day <= daysInMonth; day++) {
      const key = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      table[key] = null;
    }
  }
  return table;
}

interface NormalsSampleBucket {
  tempHighC: number[];
  tempLowC: number[];
  precipitationMm: number[];
}

/**
 * Compute a full 366-slot climate-normals table from one full-year
 * (1991-01-01…2020-12-31) archive response, per D1/D2/D5.
 *
 * A single pass buckets each day's samples by its `"MM-DD"` key; each
 * variable's mean uses only its own non-null, non-undefined samples (a day
 * with a null precipitation reading still contributes its temperature
 * samples). A slot is unavailable (`null`) when *any* of the three
 * variables has fewer than `NORMALS_MIN_SAMPLES` (15) qualifying samples —
 * except `"02-29"`, whose minimum is `NORMALS_MIN_SAMPLES_FEB29` (6).
 * Available slots store unrounded canonical-imperial floats (°F/inches);
 * rounding happens only at render time (D5).
 *
 * A response with no `daily`/`daily.time` returns the all-unavailable table
 * defensively (the open-ocean HTTP-200-with-nulls precedent extended to a
 * missing/malformed payload) rather than throwing — the table is garnish
 * data indexed per-date downstream, and an all-null table degrades the same
 * way a partially-null one does.
 */
export function computeNormalsTable(response: OpenMeteoHistoricalResponse): NormalsTable {
  const table = buildEmptyNormalsTable();

  const daily = response.daily;
  if (!daily || !daily.time) {
    return table;
  }

  const buckets = new Map<string, NormalsSampleBucket>();

  for (let i = 0; i < daily.time.length; i++) {
    const isoDate: string = daily.time[i]; // "YYYY-MM-DD"
    const monthDay = isoDate.substring(5);

    // Only real calendar MM-DD keys were pre-populated in the table; skip
    // anything else defensively (malformed date strings).
    if (table[monthDay] === undefined) {
      continue;
    }

    let bucket = buckets.get(monthDay);
    if (!bucket) {
      bucket = { tempHighC: [], tempLowC: [], precipitationMm: [] };
      buckets.set(monthDay, bucket);
    }

    const tempHighC = finiteSampleAt(daily.temperature_2m_max, i);
    if (tempHighC !== undefined) bucket.tempHighC.push(tempHighC);

    const tempLowC = finiteSampleAt(daily.temperature_2m_min, i);
    if (tempLowC !== undefined) bucket.tempLowC.push(tempLowC);

    const precipitationMm = finiteSampleAt(daily.precipitation_sum, i);
    if (precipitationMm !== undefined) bucket.precipitationMm.push(precipitationMm);
  }

  for (const [monthDay, bucket] of buckets) {
    const minSamples = monthDay === FEB_29_KEY ? NORMALS_MIN_SAMPLES_FEB29 : NORMALS_MIN_SAMPLES;
    const sampleCount = Math.min(bucket.tempHighC.length, bucket.tempLowC.length, bucket.precipitationMm.length);

    if (
      bucket.tempHighC.length < minSamples ||
      bucket.tempLowC.length < minSamples ||
      bucket.precipitationMm.length < minSamples
    ) {
      // Already `null` from buildEmptyNormalsTable(); explicit for clarity.
      table[monthDay] = null;
      continue;
    }

    const avgTempHighC = sum(bucket.tempHighC) / bucket.tempHighC.length;
    const avgTempLowC = sum(bucket.tempLowC) / bucket.tempLowC.length;
    const avgPrecipitationMm = sum(bucket.precipitationMm) / bucket.precipitationMm.length;

    // Guard after the conversion: an average finite in Celsius can overflow in Fahrenheit.
    const tempHigh = finiteOrNull(celsiusToFahrenheit(avgTempHighC));
    const tempLow = finiteOrNull(celsiusToFahrenheit(avgTempLowC));
    const precipitation = finiteOrNull(millimetersToInches(avgPrecipitationMm));
    if (tempHigh === null || tempLow === null || precipitation === null) {
      table[monthDay] = null;
      continue;
    }

    table[monthDay] = { tempHigh, tempLow, precipitation, sampleCount };
  }

  return table;
}

const NORMALS_SLOT_KEYS = ['tempHigh', 'tempLow', 'precipitation', 'sampleCount'];
const EXPECTED_NORMALS_KEYS: ReadonlySet<string> = new Set(Object.keys(buildEmptyNormalsTable()));

function hasExactKeys(value: object, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => keys.includes(key));
}

/**
 * True when `value` is a normals table in the exact shape `computeNormalsTable`
 * produces: all 366 `"MM-DD"` keys and no other, each `null` or a slot with
 * exactly the four slot fields, three finite numbers and a safe-integer
 * `sampleCount` at or above the slot's minimum. For a table read from outside
 * the process. Negative precipitation is not refused, as the compute does not.
 */
export function isNormalsTable(value: unknown): value is NormalsTable {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  if (!hasExactKeys(value, [...EXPECTED_NORMALS_KEYS])) {
    return false;
  }
  const table = value as Record<string, unknown>;
  for (const key of EXPECTED_NORMALS_KEYS) {
    const slot = table[key];
    if (slot === null) {
      continue;
    }
    if (typeof slot !== 'object' || slot === undefined || Array.isArray(slot)) {
      return false;
    }
    if (!hasExactKeys(slot, NORMALS_SLOT_KEYS)) {
      return false;
    }
    const s = slot as Record<string, unknown>;
    if (
      !Number.isFinite(s.tempHigh) ||
      !Number.isFinite(s.tempLow) ||
      !Number.isFinite(s.precipitation)
    ) {
      return false;
    }
    const count = s.sampleCount;
    const min = key === FEB_29_KEY ? NORMALS_MIN_SAMPLES_FEB29 : NORMALS_MIN_SAMPLES;
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < min) {
      return false;
    }
  }
  return true;
}

/** The 1991-2020 normals period: first and last date and the day count of its full axis. */
export const NORMALS_PERIOD_FIRST_DAY = '1991-01-01';
export const NORMALS_PERIOD_LAST_DAY = '2020-12-31';
export const NORMALS_PERIOD_DAY_COUNT = 10_958;

/**
 * True when an archive response carries the whole 1991-2020 daily axis (10,958
 * days, first 1991-01-01, last 2020-12-31) and all three daily arrays have that
 * length. Gates the disk write: a short or empty body still yields a table for
 * this call, but never one worth keeping for later processes. Pure; the
 * structural `isNormalsTable` stays as it is.
 */
export function isCompleteNormalsResponse(response: unknown): boolean {
  if (response === null || typeof response !== 'object') {
    return false;
  }
  const daily = (response as { daily?: unknown }).daily;
  if (daily === null || typeof daily !== 'object') {
    return false;
  }
  const d = daily as Record<string, unknown>;
  const time = d.time;
  if (
    !Array.isArray(time) ||
    time.length !== NORMALS_PERIOD_DAY_COUNT ||
    time[0] !== NORMALS_PERIOD_FIRST_DAY ||
    time[NORMALS_PERIOD_DAY_COUNT - 1] !== NORMALS_PERIOD_LAST_DAY
  ) {
    return false;
  }
  return ['temperature_2m_max', 'temperature_2m_min', 'precipitation_sum'].every((name) => {
    const series = d[name];
    return Array.isArray(series) && series.length === NORMALS_PERIOD_DAY_COUNT;
  });
}

/**
 * The normals table's kind for the archive table store (structurally an
 * `ArchiveTableKind<NormalsTable>`). Bump `version` whenever the 1991-2020
 * request or the table shape changes, so stale files on disk are not read.
 * Version 1 counted UTC days; version 2 counts days in the standard time of the place.
 */
export const NORMALS_TABLE_KIND = {
  name: 'normals',
  version: 2,
  isValid: isNormalsTable
} as const;

/**
 * Generate the per-location cache key for a full normals table (D1) — one
 * entry per location instead of up to 366 per-date keys.
 *
 * @param latitude - Latitude (rounded to 2 decimals)
 * @param longitude - Longitude (rounded to 2 decimals)
 * @returns Cache key string
 */
export function getNormalsTableCacheKey(latitude: number, longitude: number): string {
  const lat = Math.round(latitude * 100) / 100;
  const lon = Math.round(longitude * 100) / 100;
  return `normals-table:${lat}:${lon}`;
}

/**
 * Calculate departure from normal
 *
 * @param actual - Actual temperature value
 * @param normal - Normal (average) temperature value
 * @returns Departure with sign (e.g., +10, -5), or '' when the difference is not finite
 */
export function calculateDeparture(actual: number, normal: number): string {
  const difference = finiteOrNull(actual - normal);
  if (difference === null) {
    return '';
  }
  const departure = Math.round(difference);
  return departure >= 0 ? `+${departure}` : `${departure}`;
}

/**
 * The section heading used for climate normals — success and failure alike.
 *
 * Before D6 the success path rendered `## 📊 Climate Context` while all five
 * failure blocks rendered `## Climate Normals`, so the same section changed
 * name depending on whether the data arrived. One constant, one heading.
 */
const CLIMATE_SECTION_HEADING = '## 📊 Climate Context';

/**
 * Append a records line to a rendered climate section. The records line opens
 * the heading only when the normals left none (an empty section); otherwise it
 * follows the section as the call sites always wrote it.
 */
export function composeClimateSection(section: string, recordsLine: string | undefined): string {
  if (!recordsLine) return section;
  if (section === '') return `\n${CLIMATE_SECTION_HEADING}\n\n${recordsLine}\n`;
  return `${section}\n${recordsLine}\n`;
}

/**
 * The two failure notes. A `DataNotFoundError` is a cached, stable answer about
 * the place; anything else is a pull that did not complete, so its note says
 * nothing about the place. Both are fixed strings: never render the error text.
 */
function notFoundNote(month: number, day: number): string {
  return `⚠️ No climate normals for ${MONTH_NAMES[month - 1]} ${day} at this location — too few samples in the 1991-2020 record.`;
}

const RETRIEVAL_FAILURE_NOTE = '⚠️ Climate normals could not be retrieved right now; try again later.';

/**
 * Format climate normals for display
 *
 * @param normals - Climate normals data
 * @param currentTemp - Optional current temperature for comparison
 * @returns Formatted markdown string
 */
export function formatNormals(
  normals: ClimateNormals,
  currentTemp?: { high?: number; low?: number },
  prefs: UnitPreferences = IMPERIAL_PREFERENCES
): string {
  // currentTemp values arrive already in the caller's units; convert the
  // stored (imperial) normals into the same units for a like-for-like display.
  const tempU = temperatureLabel(prefs);
  const normalHigh = normalTempToPref(normals.tempHigh, prefs);
  const normalLow = normalTempToPref(normals.tempLow, prefs);

  // An ACIS station can publish temperature normals without a precipitation
  // normal; the line is then omitted, as an overflow omits it.
  const normalPrecip =
    normals.precipitation !== null ? normalPrecipToPref(normals.precipitation, prefs) : null;

  // Every line whose display conversion overflowed is omitted; with none left
  // there is no section at all.
  if (normalHigh === null && normalLow === null && normalPrecip === null) {
    return '';
  }

  let output = `\n${CLIMATE_SECTION_HEADING}\n\n`;
  if (normalHigh !== null) {
    output += `**Normal High:** ${normalHigh}${tempU}\n`;
  }
  if (normalLow !== null) {
    output += `**Normal Low:** ${normalLow}${tempU}\n`;
  }
  if (normalPrecip !== null) {
    output += `**Normal Precipitation:** ${normalPrecip} ${precipitationLabel(prefs)} (for one day)\n`;
  }

  if (currentTemp) {
    // A departure compares against the normal, so it goes with an omitted normal.
    if (currentTemp.high !== undefined && normalHigh !== null) {
      const departure = calculateDeparture(currentTemp.high, normalHigh);
      if (departure !== '') {
        output += `**High Departure:** ${departure}${tempU}`;
        if (departure.startsWith('+')) {
          output += ` (warmer than normal)`;
        } else if (departure.startsWith('-')) {
          output += ` (cooler than normal)`;
        }
        output += `\n`;
      }
    }

    if (currentTemp.low !== undefined && normalLow !== null) {
      const departure = calculateDeparture(currentTemp.low, normalLow);
      if (departure !== '') {
        output += `**Low Departure:** ${departure}${tempU}`;
        if (departure.startsWith('+')) {
          output += ` (warmer than normal)`;
        } else if (departure.startsWith('-')) {
          output += ` (cooler than normal)`;
        }
        output += `\n`;
      }
    }
  }

  const isNcei = normals.source === 'NCEI';
  output += isNcei
    ? `\n*Climate normals based on 1981-2010 data*\n`
    : `\n*Climate normals based on 1991-2020 data*\n`;
  if (normals.source === 'ACIS' || isNcei) {
    output += isNcei
      ? `\n*Source: NCEI 1981-2010 station normals*\n`
      : `\n*Source: NCEI 1991-2020 station normals via RCC ACIS*\n`;
    if (normals.station) {
      output += `\n${formatAcisNormalsStationLine(
        normals.station.name,
        normals.station.distanceKm,
        normals.station.elevationFt,
        prefs
      )}\n`;
    }
  } else {
    output += `\n*Source: ${normals.source}*\n`;
  }

  return output;
}

/**
 * Render the climate-normals section for a location and date, or one of two
 * failure notes (D6). A `DataNotFoundError` (too few samples in the record for
 * this date; cached, so stable) renders the not-found note naming the date;
 * any other failure (the pull did not complete; nothing cached, the next call
 * retries) renders the retrieval note, which says nothing about the place.
 *
 * This owns the try/catch, the `getClimateNormals` call, and both outcomes —
 * the five handler blocks that used to duplicate it (two in
 * `forecastHandler`, three in `currentConditionsHandler`) differ only in how
 * they derive `month`/`day` and `currentTemps`, so that derivation stays with
 * them and everything downstream of it lives here.
 *
 * Normals are garnish: this function never throws, so a failure renders the
 * note and leaves the parent forecast/current response intact.
 *
 * @param currentTemps - Actual/forecast high and low **already in the
 *   caller's units**, for the departure lines. Pass `{}` where no comparable
 *   temperatures exist (the METAR path).
 * @param acisService - RCC ACIS service (optional), passed through to
 *   `getClimateNormals`; omitted, the cascade is NCEI then Open-Meteo
 * @param countryCode - the resolved country, or undefined for raw coordinates;
 *   passed through to `getClimateNormals`
 * @returns The section markdown, ready to append to the handler's output
 */
export async function renderNormalsSection(
  openMeteoService: OpenMeteoService,
  nceiService: NCEIService | undefined,
  latitude: number,
  longitude: number,
  month: number,
  day: number,
  currentTemps: { high?: number; low?: number },
  prefs: UnitPreferences = IMPERIAL_PREFERENCES,
  acisService?: AcisService,
  countryCode?: string
): Promise<string> {
  // Declared outside the try so the catch can read it. A rejected NCEI token is
  // the one garnish failure that must reach the user (a configured key is silent
  // otherwise), so it is appended to whichever text this returns.
  const outcome: { nceiTokenRejected?: boolean } = {};
  try {
    const normals = await getClimateNormals(
      openMeteoService,
      nceiService,
      latitude,
      longitude,
      month,
      day,
      outcome,
      acisService,
      countryCode
    );

    const section = formatNormals(normals, currentTemps, prefs);
    if (section === '') {
      // Every line overflowed: no section. A rejected key still shows (garnish rule).
      return outcome.nceiTokenRejected
        ? `\n${CLIMATE_SECTION_HEADING}\n\n*Note: NCEI_API_TOKEN was rejected.*\n`
        : '';
    }
    const label = normals.source === 'ACIS' ? 'RCC ACIS station' : 'Open-Meteo';
    return outcome.nceiTokenRejected
      ? `${section}\n*Note: NCEI_API_TOKEN was rejected; these are ${label} normals.*\n`
      : section;
  } catch (error) {
    const rejectedNote = outcome.nceiTokenRejected ? `*Note: NCEI_API_TOKEN was rejected.*\n` : '';
    // Normals failing must never fail the request that asked for them.
    if (error instanceof DataNotFoundError) {
      // The 1991-2020 record has too few samples for this date here. The all-null
      // slot is cached (CacheConfig.ttl.normals), so the answer is stable: say so,
      // and do not invite a retry.
      return `\n${CLIMATE_SECTION_HEADING}\n\n${notFoundNote(month, day)}\n${rejectedNote}`;
    }
    // Anything else: the pull did not complete. Nothing was cached and the next
    // call retries, so say nothing about the place.
    return `\n${CLIMATE_SECTION_HEADING}\n\n${RETRIEVAL_FAILURE_NOTE}\n${rejectedNote}`;
  }
}

/**
 * The location's calendar day for an ISO string, read in the location's zone —
 * never the server's.
 *
 * A date-only (`YYYY-MM-DD`) or naive (`YYYY-MM-DDTHH:MM`) string is wall clock
 * in `timeZone`, so its literal date wins. A string carrying an offset or `Z`
 * names an instant and converts to the day it is in `timeZone`.
 *
 * @param iso - ISO 8601 date or date-time string
 * @param timeZone - IANA zone of the location
 * @returns month (1-12) and day (1-31), or null when the string or zone is unparseable
 */
export function getDateComponents(iso: string, timeZone: string): { month: number; day: number } | null {
  const dt = DateTime.fromISO(iso, { zone: timeZone });
  if (!dt.isValid) return null;
  return { month: dt.month, day: dt.day };
}

/**
 * The least tool budget the ACIS step may start with: 20,000 ms. That is its two
 * requests at their own cap (2 × 5,000 ms), plus one attempt's worth
 * (`MIN_RETRY_ATTEMPT_MS`, 5,000 ms) for the Open-Meteo fallback, plus one more
 * for the records request that every caller makes after the normals section
 * (`getRecordsLine`). With less, the step is skipped, so a slow ACIS cannot spend
 * the budget the fallback and the records line need (G220). The gate counts the
 * station list at its 5 s floor; above the gate the list takes what
 * `ACIS_NORMALS_LIST_RESERVE_MS` spares, up to 20 s (`acisStationListTimeoutMs`).
 */
const ACIS_NORMALS_MIN_BUDGET_MS = 2 * ACIS_NORMALS_REQUEST_TIMEOUT_MS + 2 * MIN_RETRY_ATTEMPT_MS;
/**
 * The records station pick (`/StnMeta`) at its measured tail: 10,000 ms. Live cold
 * `/StnMeta` reads took p50 4.14 s, max 8.62 s (n = 20, 2026-12-07); a cold pick can
 * also be two serial reads (an empty first box, then the wider one).
 */
const ACIS_RECORDS_STATION_PICK_RESERVE_MS = 10_000;
/**
 * What must remain after the ACIS station list: 25,000 ms. The normals table at its
 * cap (5,000 ms), one Open-Meteo attempt (5,000 ms), the records station pick
 * (`/StnMeta`, `ACIS_RECORDS_STATION_PICK_RESERVE_MS`) and the records table
 * (`/StnData`, 5,000 ms). Reads slower than that still share the remainder. From
 * 46,000 ms left the list takes its 20 s ceiling; up to 31,000 ms left it keeps the
 * 5 s floor, as before the cap was budget-aware.
 */
const ACIS_NORMALS_LIST_RESERVE_MS =
  ACIS_NORMALS_REQUEST_TIMEOUT_MS +
  MIN_RETRY_ATTEMPT_MS +
  ACIS_RECORDS_STATION_PICK_RESERVE_MS +
  MIN_RETRY_ATTEMPT_MS; // 25,000

/**
 * The ACIS step: the nearest qualifying station within the radius, measured from
 * the caller's exact coordinate, and its normal for the date. `null` when there is
 * no station or no normal for the date (one `info`); a throw is the caller's to
 * catch. Both requests run in the caller's context; each is single-flight and
 * cached in the service. `listTimeoutMs` is the station-list cap the caller computed
 * from its budget; `undefined` (no budget scope) keeps the service's own cap and the
 * old two-argument call (G93).
 */
async function getAcisNormals(
  acisService: AcisService,
  latitude: number,
  longitude: number,
  month: number,
  day: number,
  listTimeoutMs?: number
): Promise<ClimateNormals | null> {
  const candidates =
    listTimeoutMs === undefined
      ? await acisService.findNormalsStations(latitude, longitude)
      : await acisService.findNormalsStations(latitude, longitude, listTimeoutMs);
  const selection = selectNormalsStation(candidates, latitude, longitude);
  if (selection === null) {
    logger.info('No ACIS normals station within the radius; using Open-Meteo', {
      ...redactCoordinatesForLogging(latitude, longitude),
      month,
      day
    });
    return null;
  }
  const table = await acisService.getNormalsTable(selection.candidate.sid);
  const slot = normalsSlot(table, month, day);
  if (slot === null) {
    logger.info('ACIS normals station has no normal for this date; using Open-Meteo', {
      ...redactCoordinatesForLogging(latitude, longitude),
      month,
      day
    });
    return null;
  }
  const { candidate, distanceKm } = selection;
  logger.info('Using RCC ACIS station climate normals', {
    ...redactCoordinatesForLogging(latitude, longitude),
    month,
    day
  });
  return {
    tempHigh: slot.tempHigh,
    tempLow: slot.tempLow,
    precipitation: slot.precipitation,
    source: 'ACIS',
    station: {
      name: candidate.name,
      distanceKm,
      ...(candidate.elevationFt !== undefined ? { elevationFt: candidate.elevationFt } : {})
    },
    month,
    day
  };
}

/**
 * Get climate normals from the first source that answers.
 *
 * Strategy:
 * 1. If the point may take US station data (`isUsStationPoint`: the `isInUS` box
 *    and a resolved country NWS serves, or none) and an NCEI token is
 *    available, try NCEI first
 * 2. If the same predicate holds and an ACIS service is passed, try RCC ACIS station
 *    normals (skipped when the tool budget left is at most
 *    `ACIS_NORMALS_MIN_BUDGET_MS`)
 * 3. Fall back to Open-Meteo computed normals (always works)
 *
 * Steps 1 and 2 are garnish: a failure, no station, or no normal for the date
 * falls through with one log line and nothing rendered about why.
 *
 * @param openMeteoService - Open-Meteo service instance
 * @param nceiService - NCEI service instance (optional)
 * @param latitude - Latitude
 * @param longitude - Longitude
 * @param month - Month (1-12)
 * @param day - Day of month (1-31)
 * @param outcome - Optional out-parameter; `nceiTokenRejected` is set when NCEI refused the token
 * @param acisService - RCC ACIS service (optional); omitted, the ACIS step never runs
 * @param countryCode - the resolved country, or undefined for raw coordinates; a
 *   country NWS does not serve skips the NCEI and ACIS steps
 * @returns Climate normals with source indication
 */
export async function getClimateNormals(
  openMeteoService: OpenMeteoService,
  nceiService: NCEIService | undefined,
  latitude: number,
  longitude: number,
  month: number,
  day: number,
  outcome?: { nceiTokenRejected?: boolean },
  acisService?: AcisService,
  countryCode?: string
): Promise<ClimateNormals> {
  // The US station sources (NCEI, ACIS) need the box and a resolved country NWS
  // serves, or none: a place resolved to Canada inside the box is not given a US station.
  const usStationPoint = isUsStationPoint(latitude, longitude, countryCode);

  // Try NCEI if available and the point may take US station data
  if (nceiService && nceiService.isAvailable() && usStationPoint) {
    try {
      logger.info('Attempting to fetch climate normals from NCEI', {
        ...redactCoordinatesForLogging(latitude, longitude),
        month,
        day
      });

      const normals = await nceiService.getClimateNormals(latitude, longitude, month, day);
      logger.info('Successfully retrieved climate normals from NCEI', {
        ...redactCoordinatesForLogging(latitude, longitude),
        month,
        day
      });

      return normals;
    } catch (error) {
      // NCEI failed, fall back to Open-Meteo
      if (error instanceof NceiTokenRejectedError) {
        if (outcome) outcome.nceiTokenRejected = true;
        logger.warn('NCEI token rejected; using Open-Meteo normals', {
          ...redactCoordinatesForLogging(latitude, longitude),
          month,
          day,
          reason: 'token-rejected',
          securityEvent: true
        });
      } else {
        logger.warn('NCEI climate normals failed, falling back to Open-Meteo', {
          ...redactCoordinatesForLogging(latitude, longitude),
          month,
          day,
          ...describeErrorForLogging(error),
          // NCEI's mapper wraps a transport failure as ServiceUnavailableError and keeps the
          // axios code as causeCode; keep it here so a timeout is not just a generic class.
          ...(typeof (error as { code?: unknown }).code !== 'string' &&
          typeof (error as { causeCode?: unknown }).causeCode === 'string'
            ? { code: (error as { causeCode: string }).causeCode }
            : {})
        });
      }
    }
  }

  // RCC ACIS station normals: keyless, US only. Skipped when the tool budget
  // left could not cover both ACIS requests and still leave Open-Meteo and the
  // records request a full attempt each.
  let acisRan = false;
  if (acisService && usStationPoint) {
    const remaining = remainingToolBudgetMs();
    if (remaining !== undefined && remaining <= ACIS_NORMALS_MIN_BUDGET_MS) {
      logger.info('Skipping ACIS climate normals; too little tool budget left', {
        ...redactCoordinatesForLogging(latitude, longitude),
        month,
        day,
        remainingMs: Math.round(remaining)
      });
    } else {
      acisRan = true;
      // From the same read as the gate, before any await (G20, G195).
      const listTimeoutMs = acisStationListTimeoutMs(remaining, ACIS_NORMALS_LIST_RESERVE_MS);
      try {
        const normals = await getAcisNormals(acisService, latitude, longitude, month, day, listTimeoutMs);
        if (normals !== null) {
          return normals;
        }
      } catch (error) {
        logger.warn('ACIS climate normals failed, falling back to Open-Meteo', {
          ...redactCoordinatesForLogging(latitude, longitude),
          month,
          day,
          ...describeErrorForLogging(error)
        });
      }
    }
  }

  // Use Open-Meteo (default, always works)
  logger.info('Using Open-Meteo for climate normals', {
    ...redactCoordinatesForLogging(latitude, longitude),
    month,
    day,
    reason: acisRan
      ? 'ACIS fallback'
      : isInUS(latitude, longitude) && !usStationPoint
        ? 'Resolved country outside US'
        : nceiService && nceiService.isAvailable()
        ? 'NCEI fallback'
        : !isInUS(latitude, longitude)
          ? 'Location outside US'
          : 'NCEI token not configured'
  });

  return await openMeteoService.getClimateNormals(latitude, longitude, month, day);
}
