/**
 * get_forecast granularity "seasonal": render ECMWF SEAS5 monthly anomalies (pure).
 *
 * The service answers in fixed units: temperature anomaly in K, precipitation
 * anomaly in mm. Conversion happens here, at render.
 *
 * A temperature anomaly is a DIFFERENCE, so K to °F is ×1.8 with no +32 offset.
 * That is why this module never calls `celsiusToFahrenheit`,
 * `convertTemperatureFromC` or `formatTemperatureFromC`: all of them add 32.
 * A precipitation anomaly is a length, so `convertPrecipFromMm` is correct.
 *
 * The sign and the "near normal" test read the DISPLAY value (`displayValue`),
 * so the number the user reads and its wording can never disagree.
 */
import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import type { OpenMeteoSeasonalResponse } from '../types/openmeteo.js';
import { convertPrecipFromMm } from './unitFormat.js';
import { displayValue } from './displayBanding.js';
import { finiteOrNull, finiteSampleAt } from './finiteSample.js';

/** Upper bound on rendered months; a longer upstream array is trimmed. */
export const SEASONAL_MAX_MONTHS = 12;

/** Display decimals for a precipitation anomaly. Mirrors the private `precipDecimals` in `unitFormat.ts`. */
export const SEASONAL_PRECIP_DECIMALS = { in: 2, mm: 1 } as const;

/** Display decimals for a temperature anomaly. */
const TEMPERATURE_DECIMALS = 1;

export const SEASONAL_HEADING = '# Seasonal Outlook (Monthly)';

export const SEASONAL_NOT_COVERED_TEXT =
  'Seasonal outlook data is not available for this location. This is not a forecast of normal conditions.';

export const SEASONAL_ALL_ENDED_TEXT =
  'The seasonal outlook received covers only months that have ended. This is not a forecast of normal conditions.';

export const SEASONAL_DISCLOSURE =
  '*Seasonal outlooks show how a whole month may differ from normal, not daily weather. Their skill is modest, strongest in the tropics and during a strong El Niño or La Niña.*';

const SEASONAL_MODEL_LINE =
  "**Model:** ECMWF SEAS5 via Open-Meteo. Monthly means compared with the model's own climatology.";

const SEASONAL_TRIM_CAVEAT =
  '*Upstream returned more months than this server renders; showing the first 12.*';

const NEAR_NORMAL = 'near normal';

/**
 * True when the answer carries no usable sample: `monthly.time` is not an
 * array or is empty, or every sample of both series is null or non-finite.
 */
export function isSeasonalNotCovered(response: OpenMeteoSeasonalResponse): boolean {
  const monthly = response.monthly;
  const time = monthly?.time;
  if (!Array.isArray(time) || time.length === 0) {
    return true;
  }
  for (let i = 0; i < time.length; i++) {
    if (finiteSampleAt(monthly?.temperature_2m_anomaly, i) !== undefined) {
      return false;
    }
    if (finiteSampleAt(monthly?.precipitation_anomaly, i) !== undefined) {
      return false;
    }
  }
  return true;
}

/** Signed text for a display value that is not zero: `+` or U+2212 `−`, then the magnitude. */
function signed(display: number, decimals: number): string {
  return `${display > 0 ? '+' : '−'}${Math.abs(display).toFixed(decimals)}`;
}

function temperaturePart(tempK: number | undefined, prefs: UnitPreferences): string {
  if (tempK === undefined) {
    return 'temperature unavailable';
  }
  const fahrenheit = prefs.temperature === 'F';
  // Anomaly (a difference): K x 1.8 for F, K as-is for C. No +32.
  const raw = finiteOrNull(fahrenheit ? tempK * 1.8 : tempK);
  if (raw === null) {
    return 'temperature unavailable';
  }
  const display = displayValue(raw, TEMPERATURE_DECIMALS);
  if (display === 0) {
    return `temperature ${NEAR_NORMAL}`;
  }
  return `temperature ${signed(display, TEMPERATURE_DECIMALS)}${fahrenheit ? '°F' : '°C'} vs normal`;
}

function precipitationPart(precipMm: number | undefined, prefs: UnitPreferences): string {
  if (precipMm === undefined) {
    return 'precipitation unavailable';
  }
  const inches = prefs.precipitation !== 'mm';
  const decimals = inches ? SEASONAL_PRECIP_DECIMALS.in : SEASONAL_PRECIP_DECIMALS.mm;
  const display = displayValue(convertPrecipFromMm(precipMm, prefs), decimals);
  if (display === 0) {
    return `precipitation ${NEAR_NORMAL}`;
  }
  return `precipitation ${signed(display, decimals)} ${inches ? 'in' : 'mm'} vs normal`;
}

/** A calendar date read as UTC, so no process zone enters (G162); `undefined` when it is not readable. */
function readMonth(date: unknown): DateTime | undefined {
  const parsed = typeof date === 'string' ? DateTime.fromISO(date, { zone: 'utc' }) : undefined;
  return parsed?.isValid ? parsed : undefined;
}

/** True for a readable month before `currentMonth` (`YYYY-MM`). An unreadable one never ended. */
function hasEnded(date: unknown, currentMonth: string | undefined): boolean {
  const month = readMonth(date)?.toFormat('yyyy-MM');
  return currentMonth !== undefined && month !== undefined && month < currentMonth;
}

/** `LLL yyyy`, or the text as sent when it is not a date. */
function monthLabel(date: string): string {
  return readMonth(date)?.setLocale('en-US').toFormat('LLL yyyy') ?? String(date);
}

/**
 * One month's line. A missing part is named, never rendered as +0; a month
 * with both parts missing reads `no anomaly data`.
 */
export function formatSeasonalAnomalyRow(
  date: string,
  tempK: number | undefined,
  precipMm: number | undefined,
  prefs: UnitPreferences
): string {
  const label = monthLabel(date);
  if (tempK === undefined && precipMm === undefined) {
    return `- **${label}:** no anomaly data`;
  }
  return `- **${label}:** ${temperaturePart(tempK, prefs)} · ${precipitationPart(precipMm, prefs)}`;
}

/**
 * Render the whole section, or the not-covered text. `ensoLine` is ignored on
 * the not-covered path: an ENSO line alone would read as a forecast for the point.
 */
export function formatSeasonalSection(
  response: OpenMeteoSeasonalResponse,
  prefs: UnitPreferences,
  ensoLine?: string,
  currentMonth?: string
): { text: string; trimmed: boolean; length: number } {
  const time = response.monthly?.time;
  const length = Array.isArray(time) ? time.length : 0;

  if (isSeasonalNotCovered(response)) {
    return { text: `${SEASONAL_HEADING}\n\n${SEASONAL_NOT_COVERED_TEXT}\n`, trimmed: false, length };
  }

  const monthly = response.monthly;
  // The limit holds for the months that are left, so ended ones never push out the running one.
  const open = (time as string[]).flatMap((date, i) => (hasEnded(date, currentMonth) ? [] : [{ date, i }]));
  const trimmed = open.length > SEASONAL_MAX_MONTHS;
  const rows = open.slice(0, SEASONAL_MAX_MONTHS).map(({ date, i }) =>
    formatSeasonalAnomalyRow(
      date,
      finiteSampleAt(monthly?.temperature_2m_anomaly, i),
      finiteSampleAt(monthly?.precipitation_anomaly, i),
      prefs
    )
  );
  if (rows.length === 0) {
    return { text: `${SEASONAL_HEADING}\n\n${SEASONAL_ALL_ENDED_TEXT}\n`, trimmed, length };
  }

  const blocks = [SEASONAL_HEADING, SEASONAL_MODEL_LINE, rows.join('\n')];
  if (ensoLine) {
    blocks.push(ensoLine);
  }
  if (trimmed) {
    blocks.push(SEASONAL_TRIM_CAVEAT);
  }
  blocks.push(SEASONAL_DISCLOSURE);
  return { text: `${blocks.join('\n\n')}\n`, trimmed, length };
}
