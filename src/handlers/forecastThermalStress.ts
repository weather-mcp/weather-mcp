/**
 * The per-day heat-stress and frostbite lines on `get_forecast`, on both forecast paths,
 * and the NWS HeatRisk line on the NOAA path.
 *
 * Positive-assertion-only and garnish: neither resolver ever rejects. A heat or
 * frostbite line is considered only on a day whose high or low passes a superset gate
 * (`FORECAST_HEAT_DAY_GATE_F`, `FORECAST_COLD_DAY_GATE_F`). The peak hour per day is
 * banded on its rounded display value, as the current-conditions lines are. Any failure
 * omits the lines with one warn, class only, skipped when the service already logged
 * the failure (`loggedFailure.ts`). No line is ever a claim of safety.
 *
 * On the day that has begun, the worst hour can be over. Then the line is for the worst hour that is
 * still to come, when that hour passes a band; else the line of the whole day stays, and says that
 * its hour has passed. So no day loses its line.
 *
 * - Open-Meteo (`resolveForecastThermalStress`): one hourly request (fixed °F and mph,
 *   no retry) supplies the inputs when a day passes, so a mild forecast makes no extra
 *   request and renders exactly as before.
 * - NOAA (`resolveNoaaForecastThermalStress`): the gridpoint the forecast already
 *   reads (cached, `maxRetries` 0), read on every call because HeatRisk is ungated.
 *   With caching on that adds no request while the read succeeds. A failed read caches
 *   nothing, so the winter section's own read tries once more: one extra request.
 *   NWS HeatRisk (levels 1-4, read at local noon) is a line on every shown date, with
 *   NWS's own wording (`nwsHeatRisk.ts`). On a date that passes the heat gate, the heat
 *   line bands off NWS's published WBGT where that series is usable (`wmoUnit:degC`, the
 *   peak's interval no longer than `NWS_WBGT_MAX_INTERVAL_MS`); otherwise it is WBGT
 *   estimated from the grid's own temperature and humidity. Frostbite bands off NWS's
 *   published wind chill where the grid publishes it for that date, and is computed from
 *   temperature and wind otherwise. The resolver must never reject: the NOAA call
 *   site's catch would otherwise turn a gridpoint 404 into a false Open-Meteo fallback.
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
  NWS_WBGT_MAX_INTERVAL_MS,
  pickDailyPublishedWbgt,
  pickDailyPublishedWindChill,
  pickDailyThermalPeaks,
  type DailyColdPeak,
  type DailyHeatPeak,
  type DailyPublishedWbgt,
  type ThermalHourSeries,
} from '../utils/thermalStress.js';
import { displayValue } from '../utils/displayBanding.js';
import { celsiusToFahrenheit, fahrenheitToCelsius, kphToMph } from '../utils/units.js';
import { intervalSpanMsAt, isAllZero, sampleGridpointHourly } from '../utils/gridpointSeries.js';
import { heatRiskLevelAt, heatRiskLine } from '../utils/nwsHeatRisk.js';
import { isSunUp } from '../utils/astronomy.js';
import { formatLuxonTime, temperatureLabel } from '../utils/unitFormat.js';
import { isCalendarDate, periodSpanMs } from '../utils/noaaForecastPeriod.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { finiteOrNull } from '../utils/finiteSample.js';
import { endsBeforeLocalMidnight, hoursOfRequest, hoursOnPlaceClock, missingRows, sourceInstants } from '../utils/answerClock.js';
import { localHourOf } from '../utils/pastDays.js';
import { clockZoneOfAnswer } from '../utils/timezone.js';

const FROSTBITE_MARK = '🥶 **Frostbite risk';

/** Does a date's text hold a frostbite line? Its worst hour can be in the night, so it stays under the first period. */
export function holdsFrostbiteLine(text: string): boolean {
  return text.includes(FROSTBITE_MARK);
}

const PASSED_HOUR_NOTE = '*That hour has passed.*';

/** What has passed of the day that has begun at the place. */
interface PlaceClock {
  /** The local date now. */
  date: string;
  /** Whether hour `i` of the series is one of today's and is over. */
  isPassed: (i: number) => boolean;
}

/**
 * The clock for the hours of a series, or `null` when the zone cannot be read: Luxon would take this computer's zone
 * for a missing one (G297), and then no hour is called passed. With the present rules of the zone.
 *
 * An hour is judged by its instant: in autumn two hours have one label, and in a zone with a part hour the row that runs
 * can have the hour before in its label. The row is over when the hourly list leaves it out. Without the instants the labels
 * decide, and then neither of two such hours has passed while the second one runs.
 */
function placeClock(nowMs: number, zone: string, time: readonly string[], instants: readonly number[] | undefined): PlaceClock | null {
  const hour = localHourOf(nowMs, zone);
  if (hour === undefined) return null;
  const date = hour.slice(0, 10);
  return {
    date,
    isPassed: (i) => typeof time[i] === 'string' && time[i].slice(0, 10) === date &&
      (instants ? instants[i] + HOUR_MS <= nowMs : time[i] < `${hour}:00`)
  };
}

/**
 * Whether an hour of `date` that is still to come has no input for one side, so that a worse hour cannot be ruled out.
 * `published` has NWS's own values for that side, and one of those is enough.
 */
function hasUnknownHourAhead(
  side: 'heat' | 'cold', series: ThermalHourSeries, date: string, clock: PlaceClock | null, published?: readonly (number | null)[]
): boolean {
  if (clock === null) return false;
  const isKnown = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
  return series.time.some((time, i) => {
    if (typeof time !== 'string' || time.slice(0, 10) !== date || clock.isPassed(i) || isKnown(published?.[i])) return false;
    const temperature = series.temperatureF[i];
    if (!isKnown(temperature)) return true;
    // The two limits of `pickDailyThermalPeaks`: beyond them an hour has no line, whatever the other value is.
    return side === 'heat'
      ? temperature >= DisplayThresholds.temperature.showHeatIndex && !isKnown(series.relativeHumidity[i])
      : temperature <= 50 && !isKnown(series.windMph[i]);
  });
}

/** The dates whose hours are partly over: today at the place, when it is shown. */
function begunDates(dates: readonly string[], clock: PlaceClock | null): string[] {
  return dates.filter((date) => date === clock?.date);
}

/**
 * The line for one side (heat or cold) of a day, and whether an hour ahead is unknown. `whole` is the line of the day's
 * worst hour, `index` is the position of that hour, and `ahead` makes the line of the worst hour that is still to come.
 * An hour that has passed gives way to one ahead, and is marked when no hour ahead passes a band. `isUnknown` tells
 * whether an hour ahead has no input.
 */
function preferAhead(
  whole: string | null, index: number | undefined, clock: PlaceClock | null, ahead: () => string | null, isUnknown: () => boolean
): { text: string | null; isUnknown: boolean } {
  if (whole === null || index === undefined || !clock?.isPassed(index)) return { text: whole, isUnknown: false };
  return { text: ahead() ?? `${whole} ${PASSED_HOUR_NOTE}`, isUnknown: isUnknown() };
}

const FULL_SUN_CAVEAT =
  '*Estimated from forecast temperature and humidity assuming full sun; thresholds vary with acclimatization.*';
const NIGHT_CAVEAT =
  '*Estimated from forecast temperature and humidity assuming full sun, but the sun is down at that hour, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';
const OVERCAST_CAVEAT =
  '*Estimated from forecast temperature and humidity assuming full sun, but the sky is forecast to be overcast at that hour, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';

const WORST_HOUR_CAVEAT = '*Hours of this day are missing from the data, so a worse hour is possible.*';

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
    `${FROSTBITE_MARK} (${risk.level}):** ${what} ${shown}${calm} around ` +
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
 * The heat line from NWS's published WBGT: the same display-value banding as
 * `heatLine`, with no "estimated" and no full-sun caveat. `null` below the
 * showing threshold (decision 4: the published value still decides that day).
 */
function publishedHeatLine(peak: DailyPublishedWbgt, prefs: UnitPreferences): string | null {
  const shownF = displayValue(peak.wbgtF, 0);
  if (shownF < DisplayThresholds.thermalStress.showWbgtF) return null;
  const category = getWbgtCategory(shownF);
  if (!category) return null;
  const shown = shownTemperature(shownF, prefs);
  if (shown === null) return null;
  return (
    `🥵 **Heat stress (${category.level}):** WBGT ${shown} around ` +
    `${hourLabel(peak.time, prefs)} (NWS forecast) — ${lowerFirst(category.description)} ` +
    `*Thresholds vary with acclimatization.*`
  );
}

/** The series without the temperatures of the hours that have passed, so that no picker can choose one. */
function hoursFrom(series: ThermalHourSeries, clock: PlaceClock | null): ThermalHourSeries {
  return { ...series, temperatureF: withoutPassed(series.temperatureF, clock) };
}

/** Values with `null` at every hour that has passed. The positions stay. */
function withoutPassed(values: readonly (number | null)[], clock: PlaceClock | null): (number | null)[] {
  return values.map((value, i) => (clock?.isPassed(i) ? null : value));
}

/**
 * Maps the NOAA resolver marks when it set a line from an NWS product (HeatRisk or
 * published WBGT); read only by `renderThermalStressByDay` for its header.
 */
const NWS_SOURCED = new WeakSet<Map<string, string>>();

/**
 * The dates of the daily series that the hourly list can show, up to the last day of `hoursOfRequest`: when a day ended
 * on the way, the day more stands in for it. The ended day is still in it; the handler leaves it out. A daily list is
 * asked for no day more, so it has all its dates.
 */
function datesOfRequest(
  time: readonly string[], request: { zone: unknown; askedMs: number; nowMs: number; days: number; daysAsked: number }
): string[] {
  const asked = time.slice(0, request.daysAsked);
  const labels = asked.map(date => `${date}T00:00`);
  const { lastDate } = hoursOfRequest({ block: { time: labels }, sourceTime: labels }, request);
  return lastDate === undefined ? asked.slice(0, request.days) : asked.filter(date => !isCalendarDate(date) || date <= lastDate);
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
  prefs: UnitPreferences,
  // Read once, after the wait for the hours: a slow read can cross the hour.
  clock: () => number = () => Date.now(),
  // When the forecast was asked for, and for how many days; absent, now and `days`.
  { askedMs = Date.now(), daysAsked = days }: { askedMs?: number; daysAsked?: number } = {}
): Promise<Map<string, string>> {
  const lines = new Map<string, string>();
  try {
    const daily = forecast.daily;
    if (!Array.isArray(daily?.time)) return lines;
    const datesAt = (nowMs: number): string[] => datesOfRequest(daily.time, {
      zone: clockZoneOfAnswer(forecast.timezone, forecast.utc_offset_seconds, latitude, longitude, forecast.receivedAt ?? nowMs),
      askedMs, nowMs, days, daysAsked
    });
    const passesGate = (date: string): boolean => {
      const i = daily.time.indexOf(date);
      const max = daily.temperature_2m_max?.[i];
      const min = daily.temperature_2m_min?.[i];
      const hot = max != null && Number.isFinite(max) && toF(max, prefs) >= FORECAST_HEAT_DAY_GATE_F;
      const cold = min != null && Number.isFinite(min) && toF(min, prefs) <= FORECAST_COLD_DAY_GATE_F;
      return hot || cold;
    };
    if (!datesAt(Date.now()).some(passesGate)) return lines;

    let hours: OpenMeteoForecastResponse;
    try {
      // As for the hourly list: in a zone with a part hour the last hour of the last day is in the source's next day.
      const needsDayMore = days < 16 && endsBeforeLocalMidnight(forecast.timezone, Date.now(), days, process.versions.tz);
      hours = await openMeteoService.getThermalStressHours(latitude, longitude, needsDayMore ? days + 1 : days);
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
    const sourceSeries: ThermalHourSeries = {
      time: hourly.time.slice(0, n),
      temperatureF: (hourly.temperature_2m ?? []).slice(0, n),
      relativeHumidity: (hourly.relative_humidity_2m ?? []).slice(0, n),
      windMph: (hourly.wind_speed_10m ?? []).slice(0, n),
      isDay: (hourly.is_day ?? []).slice(0, n),
      cloudCover: (hourly.cloud_cover ?? []).slice(0, n),
    };

    const nowMs = clock();
    // This answer has an offset of its own: it can have been stored on the other side of a clock change. It also
    // decides where the zone name cannot be read, as for the rows of the hourly list.
    const zone = clockZoneOfAnswer(hours.timezone, hours.utc_offset_seconds, latitude, longitude, hours.receivedAt ?? nowMs);
    const placeHours = hoursOnPlaceClock(sourceSeries, hours.utc_offset_seconds, zone, process.versions.tz);
    // Then the last hour of a day of the source can be the next local day, so every shown day is looked at. No hour of
    // a day that fails the gates can reach a band.
    // The days are read again: midnight can have passed while these hours were on their way.
    const shownDates = datesAt(nowMs);
    const dates = placeHours.block === sourceSeries ? shownDates.filter(passesGate) : shownDates;

    const missing = missingRows(sourceSeries.time, shownDates, {
      offsetSeconds: hours.utc_offset_seconds, zone, zoneData: process.versions.tz
    });
    const peaks = pickDailyThermalPeaks(placeHours.block, dates, DisplayThresholds.temperature.showHeatIndex);
    // Where no label changes, the source's own offset gives the instants.
    const today = placeClock(
      nowMs, zone, placeHours.block.time, placeHours.corrected?.instants ?? sourceInstants(placeHours.sourceTime, hours.utc_offset_seconds)
    );
    const aheadPeaks = pickDailyThermalPeaks(
      hoursFrom(placeHours.block, today), begunDates(dates, today), DisplayThresholds.temperature.showHeatIndex
    );
    for (const date of dates) {
      const peak = peaks.get(date);
      if (!peak) continue;
      const ahead = aheadPeaks.get(date);
      // Cold before heat: the current-conditions order.
      const sides = [
        preferAhead(peak.cold ? coldLine(peak.cold, prefs) : null, peak.cold?.sampleIndex, today, () =>
          ahead?.cold ? coldLine(ahead.cold, prefs) : null, () => hasUnknownHourAhead('cold', placeHours.block, date, today)),
        preferAhead(peak.heat ? heatLine(peak.heat, prefs) : null, peak.heat?.sampleIndex, today, () =>
          ahead?.heat ? heatLine(ahead.heat, prefs) : null, () => hasUnknownHourAhead('heat', placeHours.block, date, today))
      ];
      const rendered = sides
        .map(({ text }) => text)
        .filter((line): line is string => line !== null)
        .map((line) => `${line}\n`)
        .join('');
      if (rendered) lines.set(date, missing.on(date) || sides.some(({ isUnknown }) => isUnknown) ? `${rendered}${WORST_HOUR_CAVEAT}\n` : rendered);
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

/** The local dates of each period that passes `passes`: its start and its end minus 1 ms. */
function gateDatesWhere(
  periods: readonly ForecastPeriod[],
  timeZone: string,
  passes: (bounds: { high: number; low: number }) => boolean
): string[] {
  const dates = new Set<string>();
  for (const period of periods) {
    const bounds = periodBoundsF(period);
    if (!bounds || !passes(bounds)) continue;
    const start = DateTime.fromISO(period.startTime, { zone: timeZone });
    const end = DateTime.fromISO(period.endTime, { zone: timeZone }).minus({ milliseconds: 1 });
    for (const dt of [start, end]) {
      const date = dt.isValid ? dt.toISODate() : null;
      if (date) dates.add(date);
    }
  }
  return [...dates].sort();
}

/**
 * The local dates whose periods pass a thermal gate. A passing period marks the
 * date of its start and the date of its end minus 1 ms, so a night period's
 * early-morning low on D+1 is inside a marked date (A2). Sorted, unique.
 */
export function noaaThermalGateDates(periods: readonly ForecastPeriod[], timeZone: string): string[] {
  return gateDatesWhere(
    periods,
    timeZone,
    (b) => b.high >= FORECAST_HEAT_DAY_GATE_F || b.low <= FORECAST_COLD_DAY_GATE_F
  );
}

/** The dates of `noaaThermalGateDates` marked by a period passing the heat gate only. */
function noaaHeatGateDates(periods: readonly ForecastPeriod[], timeZone: string): string[] {
  return gateDatesWhere(periods, timeZone, (b) => b.high >= FORECAST_HEAT_DAY_GATE_F);
}

/**
 * The local start dates of the periods shown (decision 1): the daily render attaches a
 * date's text after the first period that starts on it, so a night period's end date
 * would never render. Invalid dates skipped. Sorted, unique.
 */
export function noaaDisplayedDates(periods: readonly ForecastPeriod[], timeZone: string): string[] {
  const dates = new Set<string>();
  for (const period of periods) {
    const start = DateTime.fromISO(period.startTime, { zone: timeZone });
    const date = start.isValid ? start.toISODate() : null;
    if (date) dates.add(date);
  }
  return [...dates].sort();
}

/** Every whole-hour instant of each local date (23 or 25 on DST days) that `isPart` keeps, and its wall-clock key. */
function hoursOf(
  dates: readonly string[], timeZone: string, isPart: (date: string, ms: number) => boolean
): { instantsMs: number[]; time: string[] } {
  const instantsMs: number[] = [];
  const time: string[] = [];
  for (const date of dates) {
    const start = DateTime.fromISO(date, { zone: timeZone }).startOf('day');
    const end = start.plus({ days: 1 }).startOf('day');
    if (!start.isValid || !end.isValid) continue;
    for (let ms = start.toMillis(); ms < end.toMillis(); ms += HOUR_MS) {
      if (!isPart(date, ms)) continue;
      instantsMs.push(ms);
      time.push(DateTime.fromMillis(ms, { zone: timeZone }).toFormat("yyyy-MM-dd'T'HH:mm"));
    }
  }
  return { instantsMs, time };
}

/** The lines of one day on the NOAA path, and the position of the hour that each is for. */
interface DayLines {
  cold: string | null;
  coldIndex: number | undefined;
  heat: string | null;
  heatIndex: number | undefined;
  /** The heat line bands off NWS's published WBGT. */
  isHeatPublished: boolean;
}

const identity = (v: number): number => v;

/**
 * The NOAA path's per-day lines, keyed by local date: frostbite, NWS HeatRisk, heat,
 * in that order. Never rejects: any failure returns an empty map after at most one warn.
 */
export async function resolveNoaaForecastThermalStress(
  noaaService: Pick<NOAAService, 'getGridpointData'>,
  grid: { gridId: string; gridX: number; gridY: number },
  latitude: number,
  longitude: number,
  timeZone: string,
  gatePeriods: readonly ForecastPeriod[],
  prefs: UnitPreferences,
  // Read once, after the wait for the gridpoint: a slow read can cross the hour.
  clock: () => number = () => Date.now()
): Promise<Map<string, string>> {
  const lines = new Map<string, string>();
  try {
    const gateDates = noaaThermalGateDates(gatePeriods, timeZone);
    const shownDates = noaaDisplayedDates(gatePeriods, timeZone);
    if (gateDates.length === 0 && shownDates.length === 0) return lines;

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

    let nwsSourced = false;

    // HeatRisk: ungated, every shown date, the level holding at local noon (G162: the
    // instant is built in the named zone). Past the series' end is null, no line (G210).
    const heatRisk = new Map<string, string>();
    for (const date of shownDates) {
      const noon = DateTime.fromISO(date, { zone: timeZone }).set({ hour: 12 });
      if (!noon.isValid) continue;
      const level = heatRiskLevelAt(props.heatRisk, noon.toMillis());
      if (level !== null) heatRisk.set(date, heatRiskLine(level));
    }

    // Frostbite and heat: gate dates only; no gated hours means no sampling (codex-R2).
    const cold = new Map<string, string>();
    const heat = new Map<string, string>();
    const unknownDates = new Set<string>();
    // A date with no period of its own is the morning after the last night: only the hours inside a period are part
    // of the answer there, for the peak and for the check on missing hours alike.
    const spans = gatePeriods.map(periodSpanMs);
    const { instantsMs, time } = hoursOf(gateDates, timeZone, (date, ms) =>
      shownDates.includes(date) || spans.some((span) => span !== null && ms >= span.from && ms < span.to));
    if (instantsMs.length > 0) {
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

      // Published WBGT only on dates passing the heat gate (codex-R1), sampled on its own
      // uom (G163: a wrong one warns once and every sample is null).
      const heatDates = noaaHeatGateDates(gatePeriods, timeZone);
      const wbgtF =
        heatDates.length > 0
          ? sampleGridpointHourly(
              props.wetBulbGlobeTemperature,
              'wetBulbGlobeTemperature',
              'wmoUnit:degC',
              celsiusToFahrenheit,
              instantsMs
            )
          : time.map(() => null);

      /** The two lines of each date, with the hour that each is for. */
      const linesOf = (dates: readonly string[], from: PlaceClock | null): Map<string, DayLines> => {
        const peaks = pickDailyThermalPeaks(hoursFrom(series, from), dates, DisplayThresholds.temperature.showHeatIndex);
        const published = pickDailyPublishedWindChill(time, withoutPassed(windChillF, from), dates);
        const publishedWbgt = pickDailyPublishedWbgt(
          time, withoutPassed(wbgtF, from), dates.filter((date) => heatDates.includes(date))
        );
        const out = new Map<string, DayLines>();
        for (const date of dates) {
          const coldPeak = published.get(date) ?? peaks.get(date)?.cold;

          // The interval holding the peak, read at that sample's own instant (codex-R3,
          // G182: a repeated fall-back hour has two instants under one key).
          const pub = publishedWbgt.get(date);
          const instant = pub ? instantsMs[pub.sampleIndex] : undefined;
          const span = instant === undefined ? null : intervalSpanMsAt(props.wetBulbGlobeTemperature, instant);
          // Published wins where usable, even when it renders nothing (decision 4).
          const isPublished = pub !== undefined && span !== null && span <= NWS_WBGT_MAX_INTERVAL_MS;
          const heatPeak = peaks.get(date)?.heat;
          out.set(date, {
            cold: coldPeak ? coldLine(coldPeak, prefs) : null,
            coldIndex: coldPeak?.sampleIndex,
            heat: isPublished ? publishedHeatLine(pub, prefs) : heatPeak ? heatLine(heatPeak, prefs) : null,
            heatIndex: isPublished ? pub.sampleIndex : heatPeak?.sampleIndex,
            isHeatPublished: isPublished,
          });
        }
        return out;
      };

      const today = placeClock(clock(), timeZone, time, instantsMs);
      const whole = linesOf(gateDates, null);
      const left = linesOf(begunDates(gateDates, today), today);
      for (const date of gateDates) {
        const day = whole.get(date);
        if (!day) continue;
        const rest = left.get(date);
        const { text: coldText, isUnknown: isColdUnknown } = preferAhead(day.cold, day.coldIndex, today, () => rest?.cold ?? null, () =>
          hasUnknownHourAhead('cold', series, date, today, windChillF));
        if (coldText !== null) cold.set(date, coldText);
        const { text: heatText, isUnknown: isHeatUnknown } = preferAhead(day.heat, day.heatIndex, today, () => rest?.heat ?? null, () =>
          hasUnknownHourAhead('heat', series, date, today, wbgtF));
        // The morning after the last night gives a cold line only.
        const hasHeat = shownDates.includes(date);
        if (isColdUnknown || (isHeatUnknown && hasHeat)) unknownDates.add(date);
        if (heatText === null || !hasHeat) continue;
        heat.set(date, heatText);
        if (heatText === rest?.heat ? rest.isHeatPublished : day.isHeatPublished) nwsSourced = true;
      }
    }
    if (heatRisk.size > 0) nwsSourced = true;

    // Sorted union (decision 8); with no HeatRisk line this is the gate dates' order.
    const keys = [...new Set([...gateDates, ...heatRisk.keys()])].sort();
    for (const date of keys) {
      // Cold, then HeatRisk, then heat.
      const rendered = [cold.get(date), heatRisk.get(date), heat.get(date), unknownDates.has(date) ? WORST_HOUR_CAVEAT : undefined]
        .filter((line): line is string => line !== undefined)
        .map((line) => `${line}\n`)
        .join('');
      if (rendered) lines.set(date, rendered);
    }
    if (nwsSourced && lines.size > 0) NWS_SOURCED.add(lines);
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
  let output = NWS_SOURCED.has(lines)
    ? `**Heat and cold stress by day:**\n`
    : `**Heat and cold stress by day (estimates):**\n`;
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
