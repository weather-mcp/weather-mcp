/**
 * The lines that every "measured nearby" station section shares: temperature, precipitation, distance,
 * elevation, wind and the time of the reading, each in the caller's units. Pure, zero I/O.
 *
 * The Canadian section (`swobReadings.ts`), the one for the European countries and Greenland (`measuredNearby.ts`),
 * the WIS2 section and the airport report import it, so one kind of reading reads the same in all.
 * It knows no provider and imports none of them. The unit bands and rounding go through
 * `displayValue`, so a printed number and a test on it cannot disagree.
 */

import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import { kmToMiles } from './distance.js';
import { displayValue } from './displayBanding.js';
import { formatObservationAge } from './timezone.js';
import {
  convertDistanceFromKm,
  convertPrecipFromMm,
  convertTemperatureFromC,
  convertWindFromMps,
  distanceLabel,
  temperatureLabel,
  windSpeedLabel
} from './unitFormat.js';
import { metersToFeet, windDirectionFromDegrees } from './units.js';

/** The three wind values of a reading. Each is absent when the station gave no usable one. */
export interface StationWind {
  /** The mean, km/h. */
  windKmh?: number;
  /** The period of the mean when it is an hour. Absent: 10 minutes. */
  windPeriodMinutes?: 60;
  windDirectionDeg?: number;
  /** The gust, km/h. */
  gustKmh?: number;
}

/** When a reading was taken, and how old it is. */
export interface StationClock {
  observedAtMs: number;
  /** Whole minutes, floored, never below 0. */
  ageMinutes: number;
}

/** A number to a fixed count of decimals, rounded as the bands round it. */
export function fixed(value: number, decimals: number): string {
  const text = displayValue(value, decimals).toFixed(decimals);
  // toFixed prints a rounded-away negative as "-0.0"; keep the sign out of the line.
  return /^-0(?:\.0+)?$/.test(text) ? text.slice(1) : text;
}

function withThousands(value: number): string {
  return fixed(value, 0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Temperature in the preferred unit first and the other in brackets, both from the published °C. */
export function temperatureText(celsius: number, prefs: UnitPreferences, decimals = 1): string {
  const own = `${fixed(convertTemperatureFromC(celsius, prefs), decimals)}${temperatureLabel(prefs)}`;
  const otherPrefs: UnitPreferences = { ...prefs, temperature: prefs.temperature === 'F' ? 'C' : 'F' };
  const other = `${fixed(convertTemperatureFromC(celsius, otherPrefs), decimals)}${temperatureLabel(otherPrefs)}`;
  return `${own} (${other})`;
}

/** Precipitation in the preferred unit; inches carry the published millimetres beside them. */
export function precipitationText(mm: number, prefs: UnitPreferences): string {
  if (prefs.precipitation === 'mm') return `${fixed(mm, 1)} mm`;
  return `${fixed(convertPrecipFromMm(mm, prefs), 2)} in (${fixed(mm, 1)} mm)`;
}

/** A distance in the preferred unit first and the other in brackets, then `away`. */
export function distanceText(km: number, prefs: UnitPreferences): string {
  const own = `${fixed(convertDistanceFromKm(km, prefs), 1)} ${distanceLabel(prefs)}`;
  const other = prefs.distance === 'km' ? `${fixed(kmToMiles(km), 1)} mi` : `${fixed(km, 1)} km`;
  return `${own} (${other}) away`;
}

/** An elevation in metres, feet beside it, in the order of the distance unit. */
export function elevationText(metres: number, prefs: UnitPreferences): string {
  const feet = `${withThousands(metersToFeet(metres))} ft`;
  const metric = `${withThousands(metres)} m`;
  return prefs.distance === 'km' ? `${metric} (${feet})` : `${feet} (${metric})`;
}

/** The wind number as displayed, in the preferred unit: one decimal in m/s, none elsewhere. */
function windDisplay(kmh: number, prefs: UnitPreferences): { value: number; text: string } {
  const decimals = prefs.windSpeed === 'ms' ? 1 : 0;
  const raw = prefs.windSpeed === 'kmh' ? kmh : convertWindFromMps(kmh / 3.6, prefs);
  return { value: displayValue(raw, decimals), text: `${fixed(raw, decimals)} ${windSpeedLabel(prefs)}` };
}

/** The wind line's text with the period of the mean, or `undefined` when the mean is not usable. */
export function windLine(reading: StationWind, prefs: UnitPreferences): string | undefined {
  if (reading.windKmh === undefined) return undefined;
  const mean = windDisplay(reading.windKmh, prefs);
  const period = reading.windPeriodMinutes === 60 ? '(1-hour average)' : '(10-minute average)';
  let text: string;
  if (mean.value === 0) {
    text = `calm ${period}`;
  } else if (reading.windDirectionDeg === undefined) {
    text = `${mean.text} ${period}`;
  } else {
    text = `${mean.text} from the ${windDirectionFromDegrees(reading.windDirectionDeg)} ${period}`;
  }
  if (reading.gustKmh !== undefined) {
    const gust = windDisplay(reading.gustKmh, prefs);
    if (gust.value > mean.value) text += `, gusting to ${gust.text}`;
  }
  return text;
}

/** The reading's time in `timezone` (UTC when unknown) and its age. The month is English everywhere (G334). */
export function observedText(reading: StationClock, prefs: UnitPreferences, timezone: string): string {
  let zoned = DateTime.fromMillis(reading.observedAtMs, { zone: timezone, locale: 'en-US' });
  if (!zoned.isValid) zoned = DateTime.fromMillis(reading.observedAtMs, { zone: 'UTC', locale: 'en-US' });
  // Luxon's own tokens: `HH` is 00-23 and `a` carries no separator, unlike an ICU `hour12: false` (G75).
  const clock = zoned.toFormat(prefs.timeFormat === '24h' ? 'LLL d, yyyy, HH:mm' : 'LLL d, yyyy, h:mm a');
  return `${clock} ${zoned.offsetNameShort} (${formatObservationAge(reading.ageMinutes)})`;
}
