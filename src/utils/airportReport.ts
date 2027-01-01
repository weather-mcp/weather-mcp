/**
 * The nearest airport's weather report (METAR) below a model answer of `get_current_conditions`: where it is asked for,
 * which reports can be shown, and the text. Pure, zero I/O. `AviationWeatherService.getAirportReportsNear` fetches,
 * `measuredNearby.ts` owns the limits and the choice of one station, the same as for every measured section, and
 * `metarText.ts` the words that `source: "metar"` has too.
 *
 * - No country is claimed: the station's own name has it, and an airport across a border is still one nearby.
 * - The newest report of a station decides, usable or not. An older one never stands in for it, also when the newest row
 *   is damaged: its station and time stay through the choice. Newest rows of one time that do not show the same silence
 *   their station too, because nothing tells which one is right.
 * - Most reports give whole degrees. They print without a decimal in both units, and the text says so. Humidity is not
 *   computed from them, because it would be off by some points.
 * - A missing line never means that something was not there. Only weather that the report names is printed.
 */

import type { UnitPreferences } from '../config/units.js';
import type { MetarObservation } from '../types/aviationWeather.js';
import type { StationReading } from '../types/measuredStation.js';
import { isInUS } from './geography.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_RANGES,
  selectMeasuredReading,
  valueInRange,
  type MeasuredReading
} from './measuredNearby.js';
import { FRESH_MAX_AGE_MINUTES, isObservationTime, parseWindDirection, readMetarRow } from './metarStation.js';
import { describeMetarWeather, metarSpeedText, metarWindText } from './metarText.js';
import { hasText } from './noaaForecastPeriod.js';
import { distanceText, elevationText, observedText, temperatureText } from './stationReadingText.js';
import { zoneAtInstant, zoneNameFromCoords } from './timezone.js';
import { singleLineText } from './upstreamText.js';

/** The oldest report shown: the limit up to which `source: "metar"` calls a report fresh. */
export const AIRPORT_MAX_AGE_MS = FRESH_MAX_AGE_MINUTES * 60_000;
/**
 * The most that the section waits for the report, in milliseconds. On 2027-01-01, 16 of 17 requests took 0.11 to 0.53 s and
 * one 3.55 s. Such a late answer is left out and serves the next call from the cache.
 */
export const AIRPORT_WAIT_MS = 2_000;
const KMH_PER_KNOT = 1.852;

/**
 * Whether a report is asked for below a model answer for this point. Not in the box of the US when the country is the US or is
 * not known: the answers there stay with NOAA. Not at open sea (a zone `Etc/…`) either, unless a country is known. A
 * request filter, never a claim (G53).
 */
export function isAirportReportAsked(latitude: number, longitude: number, countryCode: unknown): boolean {
  const code = typeof countryCode === 'string' ? countryCode.toLowerCase() : '';
  if (isInUS(latitude, longitude)) return code !== '' && code !== 'us' && code !== 'pr';
  return code !== '' || !zoneNameFromCoords(latitude, longitude).startsWith('Etc/');
}

/** One row of the source: the station and the time, and the report unless it cannot be read. */
export interface AirportRow {
  icaoId: string;
  obsTime: number;
  report: MetarObservation | null;
}

/** The only form of a station code that is used as a key or printed. */
const STATION_CODE = /^[A-Z0-9]{4}$/;

/**
 * A row as sent, or `null` when it does not say which station it is from, or when. Such a row can be the newest of any
 * station, so the caller then shows none.
 */
export function readAirportRow(value: unknown): AirportRow | null {
  const { icaoId, obsTime } = (value ?? {}) as Partial<Record<keyof MetarObservation, unknown>>;
  if (typeof icaoId !== 'string' || !STATION_CODE.test(icaoId)) return null;
  if (!isObservationTime(obsTime)) return null;
  return { icaoId, obsTime, report: readMetarRow(value) };
}

/** One station's newest report as a reading, or `undefined` without a plausible temperature and height, which the choice needs. */
function readingOf(report: MetarObservation): StationReading | undefined {
  const temperatureC = valueInRange(report.temp, MEASURED_RANGES.temperature);
  if (temperatureC === undefined) return undefined;
  const elevationM = valueInRange(report.elev, MEASURED_ELEVATION_RANGE_M);
  if (elevationM === undefined) return undefined;
  const dewPointC = valueInRange(report.dewp, { min: -90, max: temperatureC });
  return {
    stationId: report.icaoId,
    name: report.name,
    latitude: report.lat,
    longitude: report.lon,
    elevationM,
    observedAtMs: report.obsTime * 1000,
    temperatureC,
    ...(dewPointC === undefined ? {} : { dewPointC })
  };
}

export interface AirportReading {
  reading: MeasuredReading;
  report: MetarObservation;
}

/**
 * The report to show, or `null`, by the limits of every measured section.
 *
 * @param elevationM The elevation of the main answer, untrusted. Without a finite number nothing is chosen.
 * @param mainTemperatureC The unrounded temperature of the main answer in °C, untrusted.
 */
export function selectAirportReport(
  rows: readonly AirportRow[],
  latitude: number,
  longitude: number,
  elevationM: unknown,
  nowMs: number,
  mainTemperatureC: unknown
): AirportReading | null {
  /** `shown` is all that the text is made of. `null`: this station has nothing to show. */
  const newest = new Map<string, AirportRow & { reading: StationReading | undefined; shown: string | null }>();
  for (const row of rows) {
    const held = newest.get(row.icaoId);
    const reading = row.report === null ? undefined : readingOf(row.report);
    const shown = row.report === null || reading === undefined ? null : JSON.stringify([reading, windOf(row.report), row.report.wxString || null]);
    if (held === undefined || row.obsTime > held.obsTime) {
      newest.set(row.icaoId, { ...row, reading, shown });
    } else if (row.obsTime === held.obsTime && shown !== held.shown) {
      newest.set(row.icaoId, { ...held, reading: undefined, shown: null });
    }
  }
  const readings = [...newest.values()].flatMap((row) => row.reading ?? []);
  const reading = selectMeasuredReading(
    readings, latitude, longitude, elevationM, nowMs, mainTemperatureC, AIRPORT_MAX_AGE_MS
  );
  const report = reading === null ? null : newest.get(reading.stationId)?.report;
  return reading === null || !report ? null : { reading, report };
}

/**
 * The wind, when its speed is plausible. An implausible gust or direction is left out, and so is a gust that is not above
 * the wind, and the direction of a wind of speed 0 (G445). Direction 0 with speed 0 and no gust is the code for calm.
 */
function windOf(report: MetarObservation): Pick<MetarObservation, 'wspd' | 'wgst' | 'wdir'> | undefined {
  const isSpeed = (knots: unknown): boolean =>
    typeof knots === 'number' && valueInRange(knots * KMH_PER_KNOT, MEASURED_RANGES.wind) !== undefined;
  if (!isSpeed(report.wspd)) return undefined;
  // The source sends a number or a text, and the decoder reads degrees from both.
  const direction = parseWindDirection(report.wdir);
  const { wspd } = report;
  const wgst = isSpeed(report.wgst) && Number(report.wgst) > Number(wspd) ? report.wgst : null;
  if (wspd === 0) return { wspd, wgst, wdir: direction === 0 && wgst === null ? 0 : undefined };
  return { wspd, wgst, wdir: direction === 'variable' ? 'VRB' : valueInRange(direction, MEASURED_RANGES.direction) };
}

/** `windOf` in words. A gust that would print the same number as the wind is left out. */
function windText(report: MetarObservation, prefs: UnitPreferences): string | undefined {
  const wind = windOf(report);
  if (wind === undefined) return undefined;
  const isSame = metarSpeedText(Number(wind.wgst), prefs) === metarSpeedText(Number(wind.wspd), prefs);
  return metarWindText(isSame ? { ...wind, wgst: null } : wind, prefs);
}

/**
 * The section text, with no blank line at either end. Every line is a list item (G233). A value that the report did not
 * give gets no line, and no line ever says that there was no rain or cloud.
 *
 * @param timezone The point's IANA zone by name; an unknown one falls back to UTC. It is read with the rules in force at the
 *   time of the report, as the main report's clock is, also where this Node's zone data is older (G359).
 */
export function formatAirportSection({ reading, report }: AirportReading, prefs: UnitPreferences, timezone: string): string {
  const { temperatureC, dewPointC } = reading;
  const decimalsOf = (celsius: number): number => (Number.isInteger(celsius) ? 0 : 1);
  const name = singleLineText(reading.name) ?? reading.stationId;
  const station = name === reading.stationId ? name : `${name} (${reading.stationId})`;
  const height = reading.elevationM === undefined ? '' : `, elevation ${elevationText(reading.elevationM, prefs)}`;
  const lines = [
    `- **Station:** ${station}, ${distanceText(reading.distanceKm, prefs)}${height}`,
    `- **Time of the report:** ${observedText(reading, prefs, zoneAtInstant(timezone, reading.observedAtMs))}`,
    `- **Temperature:** ${temperatureText(temperatureC, prefs, decimalsOf(temperatureC))}`
  ];
  if (dewPointC !== undefined) lines.push(`- **Dew point:** ${temperatureText(dewPointC, prefs, decimalsOf(dewPointC))}`);
  const wind = windText(report, prefs);
  if (wind !== undefined) lines.push(`- **Wind:** ${wind}`);
  const weather = hasText(report.wxString) ? singleLineText(describeMetarWeather(report.wxString)) : undefined;
  if (weather !== undefined) lines.push(`- **Weather:** ${weather}`);

  const isWhole = decimalsOf(temperatureC) === 0 && decimalsOf(dewPointC ?? 0) === 0;
  const rounding = isWhole ? ' Temperatures in it are rounded to whole degrees Celsius.' : '';
  return [
    '## Measured nearby (airport report)',
    lines.join('\n'),
    `*One airport's weather report (METAR), separate from the main report above.${rounding} This server did not check the values, and a nearer airport can be missing here. It can differ from conditions at your point.*`,
    '*Source: NOAA Aviation Weather Center (aviationweather.gov). This server chose the station and converted the units.*'
  ].join('\n\n');
}
