/**
 * The per-day heat-stress and frostbite lines on `get_forecast` (Open-Meteo path).
 *
 * Positive-assertion-only and garnish: `resolveForecastThermalStress` never rejects.
 * A day is considered only when its daily high or low passes a superset gate
 * (`FORECAST_HEAT_DAY_GATE_F`, `FORECAST_COLD_DAY_GATE_F`), so a mild forecast makes
 * no extra request and renders exactly as before. When a day passes, one hourly
 * request (fixed °F and mph, no retry) supplies the inputs; the peak hour per day is
 * banded on its rounded display value, as the current-conditions lines are. Any
 * failure omits the lines with one warn, class only, skipped when the service already
 * logged the failure (`loggedFailure.ts`). No line is ever a claim of safety.
 */

import { DateTime } from 'luxon';
import type { OpenMeteoService } from '../services/openmeteo.js';
import type { OpenMeteoForecastResponse } from '../types/openmeteo.js';
import type { UnitPreferences } from '../config/units.js';
import { DisplayThresholds } from '../config/displayThresholds.js';
import {
  FORECAST_COLD_DAY_GATE_F,
  FORECAST_HEAT_DAY_GATE_F,
  getFrostbiteRisk,
  getWbgtCategory,
  pickDailyThermalPeaks,
  type DailyColdPeak,
  type DailyHeatPeak,
  type ThermalHourSeries,
} from '../utils/thermalStress.js';
import { displayValue } from '../utils/displayBanding.js';
import { celsiusToFahrenheit, fahrenheitToCelsius } from '../utils/units.js';
import { formatLuxonTime, temperatureLabel } from '../utils/unitFormat.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

const FULL_SUN_CAVEAT =
  '*Estimated from forecast temperature and humidity assuming full sun; thresholds vary with acclimatization.*';
const NIGHT_CAVEAT =
  '*Estimated from forecast temperature and humidity assuming full sun, but the sun is down at that hour, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';
const OVERCAST_CAVEAT =
  '*Estimated from forecast temperature and humidity assuming full sun, but the sky is forecast to be overcast at that hour, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';

function toF(value: number, prefs: UnitPreferences): number {
  return prefs.temperature === 'C' ? celsiusToFahrenheit(value) : value;
}

/** The current-conditions rule: show the rounded °F value, converted for a metric reader. */
function shownTemperature(shownF: number, prefs: UnitPreferences): string {
  const value = prefs.temperature === 'C' ? Math.round(fahrenheitToCelsius(shownF)) : shownF;
  return `${value}${temperatureLabel(prefs)}`;
}

/** The hour of a local wall-clock string, read and printed in UTC so no process zone moves it (G162). */
function hourLabel(time: string, prefs: UnitPreferences): string {
  // Luxon's ICU output can carry U+202F / U+00A0 before AM/PM (G75, G188); render plain spaces.
  return formatLuxonTime(DateTime.fromISO(time, { zone: 'UTC' }), prefs).replace(/[\u202f\u00a0]/g, ' ');
}

function lowerFirst(text: string): string {
  return text.length > 0 ? text[0].toLowerCase() + text.slice(1) : text;
}

function coldLine(peak: DailyColdPeak, prefs: UnitPreferences): string | null {
  const shownF = displayValue(peak.effectiveF, 0);
  if (shownF > DisplayThresholds.thermalStress.showFrostbiteAtWindChillF) return null;
  const risk = getFrostbiteRisk(shownF);
  if (!risk) return null;
  const what = peak.basis === 'windChill' ? 'wind chill' : 'air temperature';
  const calm = peak.basis === 'airTempCalm' ? ' in calm air' : '';
  return (
    `🥶 **Frostbite risk (${risk.level}):** ${what} ${shownTemperature(shownF, prefs)}${calm} around ` +
    `${hourLabel(peak.time, prefs)} — exposed skin can freeze in ${risk.timeToFrostbite}. ` +
    `Cover all skin and limit time outdoors.`
  );
}

function heatLine(peak: DailyHeatPeak, prefs: UnitPreferences): string | null {
  const shownF = displayValue(peak.wbgtF, 0);
  if (shownF < DisplayThresholds.thermalStress.showWbgtF) return null;
  const category = getWbgtCategory(shownF);
  if (!category) return null;
  const caveat =
    peak.sunExposure === 'night' ? NIGHT_CAVEAT : peak.sunExposure === 'overcast' ? OVERCAST_CAVEAT : FULL_SUN_CAVEAT;
  return (
    `🥵 **Heat stress (${category.level}):** estimated WBGT ${shownTemperature(shownF, prefs)} around ` +
    `${hourLabel(peak.time, prefs)} — ${lowerFirst(category.description)} ${caveat}`
  );
}

/**
 * Local date ('YYYY-MM-DD') → the rendered line(s) for that day, each ending `\n`.
 * Empty when no day passes a gate, the fetch fails, or the zones disagree. Never rejects.
 */
export async function resolveForecastThermalStress(
  openMeteoService: OpenMeteoService,
  latitude: number,
  longitude: number,
  days: number,
  forecast: OpenMeteoForecastResponse,
  prefs: UnitPreferences
): Promise<Map<string, string>> {
  const lines = new Map<string, string>();
  try {
    const daily = forecast.daily;
    if (!daily?.time) return lines;
    const passing: string[] = [];
    const count = Math.min(daily.time.length, days);
    for (let i = 0; i < count; i++) {
      const max = daily.temperature_2m_max?.[i];
      const min = daily.temperature_2m_min?.[i];
      const hot = max != null && Number.isFinite(max) && toF(max, prefs) >= FORECAST_HEAT_DAY_GATE_F;
      const cold = min != null && Number.isFinite(min) && toF(min, prefs) <= FORECAST_COLD_DAY_GATE_F;
      if (hot || cold) passing.push(daily.time[i]);
    }
    if (passing.length === 0) return lines;

    let hours: OpenMeteoForecastResponse;
    try {
      hours = await openMeteoService.getThermalStressHours(latitude, longitude, days);
    } catch (error) {
      if (!wasLogged(error)) {
        logger.warn('Forecast thermal-stress hours unavailable; lines omitted', {
          service: 'OpenMeteo',
          errorClass: error instanceof Error ? error.name : typeof error,
        });
      }
      return lines;
    }

    if (hours.timezone !== forecast.timezone) {
      logger.debug('Forecast thermal-stress zones differ; lines omitted', { service: 'OpenMeteo' });
      return lines;
    }

    const hourly = hours.hourly;
    if (!hourly?.time) return lines;
    const maxEntries = days * 24 + 24;
    if (hourly.time.length > maxEntries) {
      logger.warn('Forecast thermal-stress hourly series exceeds max entries; trimmed', {
        length: hourly.time.length,
        maxEntries,
        securityEvent: true,
      });
    }
    const n = Math.min(hourly.time.length, maxEntries);
    const series: ThermalHourSeries = {
      time: hourly.time.slice(0, n),
      temperatureF: (hourly.temperature_2m ?? []).slice(0, n),
      relativeHumidity: (hourly.relative_humidity_2m ?? []).slice(0, n),
      windMph: (hourly.wind_speed_10m ?? []).slice(0, n),
      isDay: (hourly.is_day ?? []).slice(0, n),
      cloudCover: (hourly.cloud_cover ?? []).slice(0, n),
    };

    const peaks = pickDailyThermalPeaks(series, passing, DisplayThresholds.temperature.showHeatIndex);
    for (const date of passing) {
      const peak = peaks.get(date);
      if (!peak) continue;
      // Cold before heat: the current-conditions order.
      const rendered = [peak.cold ? coldLine(peak.cold, prefs) : null, peak.heat ? heatLine(peak.heat, prefs) : null]
        .filter((line): line is string => line !== null)
        .map((line) => `${line}\n`)
        .join('');
      if (rendered) lines.set(date, rendered);
    }
    return lines;
  } catch (error) {
    logger.warn('Forecast thermal-stress lines failed; omitted', {
      service: 'OpenMeteo',
      errorClass: error instanceof Error ? error.name : typeof error,
    });
    return new Map();
  }
}
