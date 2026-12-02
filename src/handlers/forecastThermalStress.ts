/**
 * The per-day heat-stress and frostbite lines on `get_forecast`, on both forecast paths.
 *
 * Positive-assertion-only and garnish: neither resolver ever rejects. A day is
 * considered only when its high or low passes a superset gate
 * (`FORECAST_HEAT_DAY_GATE_F`, `FORECAST_COLD_DAY_GATE_F`), so a mild forecast makes
 * no extra request and renders exactly as before. The peak hour per day is banded on
 * its rounded display value, as the current-conditions lines are. Any failure omits
 * the lines with one warn, class only, skipped when the service already logged the
 * failure (`loggedFailure.ts`). No line is ever a claim of safety.
 *
 * - Open-Meteo (`resolveForecastThermalStress`): one hourly request (fixed °F and mph,
 *   no retry) supplies the inputs when a day passes.
 * - NOAA (`resolveNoaaForecastThermalStress`): the gridpoint the forecast already
 *   reads (cached, `maxRetries` 0). Heat is WBGT from the grid's own temperature and
 *   humidity; frostbite bands off NWS's published wind chill where the grid publishes
 *   it for that date, and is computed from temperature and wind otherwise. The
 *   resolver must never reject: the NOAA call site's catch would otherwise turn a
 *   gridpoint 404 into a false Open-Meteo fallback.
 */

import { DateTime } from 'luxon';
import type { OpenMeteoService } from '../services/openmeteo.js';
import type { NOAAService } from '../services/noaa.js';
import type { ForecastPeriod } from '../types/noaa.js';
import type { OpenMeteoForecastResponse } from '../types/openmeteo.js';
import type { UnitPreferences } from '../config/units.js';
import { DisplayThresholds } from '../config/displayThresholds.js';
import {
  FORECAST_COLD_DAY_GATE_F,
  FORECAST_HEAT_DAY_GATE_F,
  getFrostbiteRisk,
  getWbgtCategory,
  pickDailyPublishedWindChill,
  pickDailyThermalPeaks,
  type DailyColdPeak,
  type DailyHeatPeak,
  type ThermalHourSeries,
} from '../utils/thermalStress.js';
import { displayValue } from '../utils/displayBanding.js';
import { celsiusToFahrenheit, fahrenheitToCelsius, kphToMph } from '../utils/units.js';
import { isAllZero, sampleGridpointHourly } from '../utils/gridpointSeries.js';
import { isSunUp } from '../utils/astronomy.js';
import { formatLuxonTime, temperatureLabel } from '../utils/unitFormat.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { finiteOrNull } from '../utils/finiteSample.js';

const FULL_SUN_CAVEAT =
  '*Estimated from forecast temperature and humidity assuming full sun; thresholds vary with acclimatization.*';
const NIGHT_CAVEAT =
  '*Estimated from forecast temperature and humidity assuming full sun, but the sun is down at that hour, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';
const OVERCAST_CAVEAT =
  '*Estimated from forecast temperature and humidity assuming full sun, but the sky is forecast to be overcast at that hour, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';

function toF(value: number, prefs: UnitPreferences): number {
  return prefs.temperature === 'C' ? celsiusToFahrenheit(value) : value;
}

/**
 * The current-conditions rule: show the rounded °F value, converted for a metric reader.
 * `null` when the °C value overflows ((f − 32) × 5 past Number.MAX_VALUE): the line is omitted.
 */
function shownTemperature(shownF: number, prefs: UnitPreferences): string | null {
  if (prefs.temperature !== 'C') return `${shownF}${temperatureLabel(prefs)}`;
  const celsius = finiteOrNull(fahrenheitToCelsius(shownF));
  return celsius === null ? null : `${Math.round(celsius)}${temperatureLabel(prefs)}`;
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
  const shown = shownTemperature(shownF, prefs);
  if (shown === null) return null;
  const what = peak.basis === 'windChill' ? 'wind chill' : 'air temperature';
  const calm = peak.basis === 'airTempCalm' ? ' in calm air' : '';
  return (
    `🥶 **Frostbite risk (${risk.level}):** ${what} ${shown}${calm} around ` +
    `${hourLabel(peak.time, prefs)} — exposed skin can freeze in ${risk.timeToFrostbite}. ` +
    `Cover all skin and limit time outdoors.`
  );
}

function heatLine(peak: DailyHeatPeak, prefs: UnitPreferences): string | null {
  const shownF = displayValue(peak.wbgtF, 0);
  if (shownF < DisplayThresholds.thermalStress.showWbgtF) return null;
  const category = getWbgtCategory(shownF);
  if (!category) return null;
  const shown = shownTemperature(shownF, prefs);
  if (shown === null) return null;
  const caveat =
    peak.sunExposure === 'night' ? NIGHT_CAVEAT : peak.sunExposure === 'overcast' ? OVERCAST_CAVEAT : FULL_SUN_CAVEAT;
  return (
    `🥵 **Heat stress (${category.level}):** estimated WBGT ${shown} around ` +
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

const HOUR_MS = 3_600_000;

/** A period temperature as a °F bound: the rounding bound for whole-°C SI output (G69). */
function periodBoundsF(period: ForecastPeriod): { high: number; low: number } | null {
  const t = period.temperature;
  if (typeof t !== 'number' || !Number.isFinite(t)) return null;
  if (period.temperatureUnit === 'F') return { high: t, low: t };
  if (period.temperatureUnit === 'C') {
    return { high: celsiusToFahrenheit(t + 0.5), low: celsiusToFahrenheit(t - 0.5) };
  }
  return null;
}

/**
 * The local dates whose periods pass a thermal gate. A passing period marks the
 * date of its start and the date of its end minus 1 ms, so a night period's
 * early-morning low on D+1 is inside a marked date (A2). Sorted, unique.
 */
export function noaaThermalGateDates(periods: readonly ForecastPeriod[], timeZone: string): string[] {
  const dates = new Set<string>();
  for (const period of periods) {
    const bounds = periodBoundsF(period);
    if (!bounds) continue;
    if (bounds.high < FORECAST_HEAT_DAY_GATE_F && bounds.low > FORECAST_COLD_DAY_GATE_F) continue;
    const start = DateTime.fromISO(period.startTime, { zone: timeZone });
    const end = DateTime.fromISO(period.endTime, { zone: timeZone }).minus({ milliseconds: 1 });
    for (const dt of [start, end]) {
      const date = dt.isValid ? dt.toISODate() : null;
      if (date) dates.add(date);
    }
  }
  return [...dates].sort();
}

/** Every whole-hour instant of each local date (23 or 25 on DST days), and its wall-clock key. */
function hoursOf(dates: readonly string[], timeZone: string): { instantsMs: number[]; time: string[] } {
  const instantsMs: number[] = [];
  const time: string[] = [];
  for (const date of dates) {
    const start = DateTime.fromISO(date, { zone: timeZone }).startOf('day');
    const end = start.plus({ days: 1 }).startOf('day');
    if (!start.isValid || !end.isValid) continue;
    for (let ms = start.toMillis(); ms < end.toMillis(); ms += HOUR_MS) {
      instantsMs.push(ms);
      time.push(DateTime.fromMillis(ms, { zone: timeZone }).toFormat("yyyy-MM-dd'T'HH:mm"));
    }
  }
  return { instantsMs, time };
}

const identity = (v: number): number => v;

/**
 * The NOAA path's per-day lines, keyed by local date. Never rejects: any failure
 * returns an empty map after at most one warn.
 */
export async function resolveNoaaForecastThermalStress(
  noaaService: Pick<NOAAService, 'getGridpointData'>,
  grid: { gridId: string; gridX: number; gridY: number },
  latitude: number,
  longitude: number,
  timeZone: string,
  gatePeriods: readonly ForecastPeriod[],
  prefs: UnitPreferences
): Promise<Map<string, string>> {
  const lines = new Map<string, string>();
  try {
    const dates = noaaThermalGateDates(gatePeriods, timeZone);
    if (dates.length === 0) return lines;

    let gridpoint: Awaited<ReturnType<NOAAService['getGridpointData']>>;
    try {
      gridpoint = await noaaService.getGridpointData(grid.gridId, grid.gridX, grid.gridY, 0);
    } catch (error) {
      if (!wasLogged(error)) {
        logger.warn('Forecast thermal-stress gridpoint unavailable; lines omitted', {
          service: 'NOAA',
          errorClass: error instanceof Error ? error.name : typeof error,
        });
      }
      return lines;
    }

    const props = gridpoint?.properties;
    if (!props) return lines;
    const { instantsMs, time } = hoursOf(dates, timeZone);
    if (instantsMs.length === 0) return lines;

    // An all-zero windSpeed series is the "not forecast" fill (G163, A4), not a calm week.
    const windSeries = isAllZero(props.windSpeed) ? undefined : props.windSpeed;
    const series: ThermalHourSeries = {
      time,
      temperatureF: sampleGridpointHourly(props.temperature, 'temperature', 'wmoUnit:degC', celsiusToFahrenheit, instantsMs),
      relativeHumidity: sampleGridpointHourly(props.relativeHumidity, 'relativeHumidity', 'wmoUnit:percent', identity, instantsMs),
      windMph: sampleGridpointHourly(windSeries, 'windSpeed', 'wmoUnit:km_h-1', kphToMph, instantsMs),
      isDay: instantsMs.map((ms) => (isSunUp(latitude, longitude, new Date(ms)) ? 1 : 0)),
      cloudCover: sampleGridpointHourly(props.skyCover, 'skyCover', 'wmoUnit:percent', identity, instantsMs),
    };
    const windChillF = sampleGridpointHourly(props.windChill, 'windChill', 'wmoUnit:degC', celsiusToFahrenheit, instantsMs);

    const peaks = pickDailyThermalPeaks(series, dates, DisplayThresholds.temperature.showHeatIndex);
    const published = pickDailyPublishedWindChill(time, windChillF, dates);
    for (const date of dates) {
      const cold = published.get(date) ?? peaks.get(date)?.cold;
      const heat = peaks.get(date)?.heat;
      // Cold before heat: the current-conditions order.
      const rendered = [cold ? coldLine(cold, prefs) : null, heat ? heatLine(heat, prefs) : null]
        .filter((line): line is string => line !== null)
        .map((line) => `${line}\n`)
        .join('');
      if (rendered) lines.set(date, rendered);
    }
    return lines;
  } catch (error) {
    logger.warn('Forecast thermal-stress lines failed; omitted', {
      service: 'NOAA',
      errorClass: error instanceof Error ? error.name : typeof error,
    });
    return new Map();
  }
}

/**
 * The hourly forecast's thermal-stress block: hourly output has no day headings, so
 * every qualifying day's lines go in one block. Shared by both forecast paths.
 * Returns '' for an empty map.
 */
export function renderThermalStressByDay(lines: Map<string, string>, timeZone: string | undefined): string {
  if (lines.size === 0) return '';
  let output = `**Heat and cold stress by day (estimates):**\n`;
  for (const [date, text] of lines) {
    const label = DateTime.fromISO(date, { zone: timeZone }).toLocaleString({
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });
    for (const line of text.split('\n').filter((l) => l.length > 0)) {
      output += `- **${label}:** ${line}\n`;
    }
  }
  output += `\n`;
  return output;
}
