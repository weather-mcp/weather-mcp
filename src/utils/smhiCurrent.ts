/**
 * The hourly station values of SMHI (Sweden), one national list for each quantity: the parser and the join of
 * the five lists. Pure, zero I/O. `SmhiCurrentService` fetches; `measuredNearby.ts` owns the limits, the choice
 * and the text.
 *
 * Posture (G4, G8, G197, G242, G269):
 * - Only stations that SMHI owns: `owner` exactly `SMHI`. The others belong to the armed forces and airports.
 * - Only values with the quality `G`. `Y` is "suspect or aggregated".
 * - **A height of exactly 0 is no height.** SMHI writes it for a station whose height it does not know: Kiruna
 *   had it on 2026-12-27, a town at about 500 m. Such a station is never chosen.
 * - Values are text (`"-6.0"`). Only a plain decimal counts, so `""` is never 0. An empty `value` list is a
 *   station with no report. The newest entry of the list decides, alone: when it cannot be used, no older one
 *   stands in for it. Two entries of the same newest time that differ in value or quality are no value: nothing
 *   says which one holds.
 * - Refused: no `station` list, more than `SMHI_MAX_STATIONS` entries, another parameter or unit than the one
 *   asked for, and a list with no entry of SMHI's own.
 * - The five lists are made at different moments. A value joins a temperature only by station **and** time.
 */

import type { StationReading } from '../types/measuredStation.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_FUTURE_SKEW_MS,
  MEASURED_RADIUS_KM,
  MEASURED_RANGES,
  MEASURED_SLOW_MAX_AGE_MS,
  decimalOf,
  isPlausiblePosition,
  valueInRange,
  windKmhFromMps
} from './measuredNearby.js';
import { calculateDistance } from './distance.js';
import { SMHI_MAX_STATIONS, SMHI_OWNER } from './smhiObserved.js';

/** Largest list the service accepts (60 kB measured). */
export const SMHI_CURRENT_MAX_RESPONSE_BYTES = 1024 * 1024;

export type SmhiQuantity = 'temperature' | 'wind' | 'direction' | 'humidity' | 'precipitation';

interface QuantitySpec {
  /** SMHI's number of the parameter. */
  readonly parameter: number;
  readonly unit: string;
  /** The subject of the fixed texts. */
  readonly label: string;
}

export const SMHI_QUANTITIES: Readonly<Record<SmhiQuantity, QuantitySpec>> = {
  temperature: { parameter: 1, unit: 'celsius', label: 'Swedish station temperatures' },
  wind: { parameter: 4, unit: 'meter per sekund', label: 'Swedish station winds' },
  direction: { parameter: 3, unit: 'grader', label: 'Swedish station wind directions' },
  humidity: { parameter: 6, unit: 'procent', label: 'Swedish station humidities' },
  precipitation: { parameter: 7, unit: 'millimeter', label: 'Swedish station precipitation' }
};

/** Fixed message: a list was not usable. */
export function smhiCurrentUnusableMessage(quantity: SmhiQuantity): string {
  return `${SMHI_QUANTITIES[quantity].label} returned an unusable response`;
}

/** One usable value of one of SMHI's own stations. The number is not range-tested here. */
export interface SmhiValue {
  stationId: string;
  name: string;
  latitude: number;
  longitude: number;
  elevationM?: number;
  observedAtMs: number;
  value: number;
}

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The newest entry of a value list, or `undefined` when there is none, a time cannot be read, or two different
 * entries share the newest time.
 */
function newestEntry(list: unknown): Fields | undefined {
  if (!Array.isArray(list)) return undefined;
  let newest: Fields | undefined;
  let contradictory = false;
  for (const entry of list as unknown[]) {
    // An entry with no readable time could be the newest one.
    if (!isFields(entry) || typeof entry.date !== 'number' || !Number.isFinite(entry.date)) return undefined;
    if (newest === undefined || entry.date > (newest.date as number)) {
      newest = entry;
      contradictory = false;
    } else if (entry.date === newest.date && (entry.value !== newest.value || entry.quality !== newest.quality)) {
      contradictory = true;
    }
  }
  return contradictory ? undefined : newest;
}

function valueOf(entry: Fields): SmhiValue | undefined {
  const { key, name, latitude, longitude, height } = entry;
  if (typeof key !== 'string' || !/^\d{1,9}$/.test(key) || !isPlausiblePosition(latitude, longitude)) return undefined;
  const newest = newestEntry(entry.value);
  if (newest === undefined || newest.quality !== 'G') return undefined;
  const value = decimalOf(newest.value);
  if (value === undefined) return undefined;
  const elevationM = height === 0 ? undefined : valueInRange(height, MEASURED_ELEVATION_RANGE_M);
  return {
    stationId: key,
    name: typeof name === 'string' ? name : '',
    latitude: latitude as number,
    longitude: longitude as number,
    ...(elevationM === undefined ? {} : { elevationM }),
    observedAtMs: newest.date as number,
    value
  };
}

/**
 * The parser of one quantity's list: one entry for each of SMHI's own stations with a usable value. It throws
 * a fixed error on every refusal named in the module comment. A station number that stands there twice is left
 * out: nothing says which entry holds.
 */
export function smhiCurrentParser(quantity: SmhiQuantity): (body: unknown) => SmhiValue[] {
  const { parameter, unit } = SMHI_QUANTITIES[quantity];
  return (body) => {
    const unusable = (): Error => new Error(smhiCurrentUnusableMessage(quantity));
    if (!isFields(body) || !Array.isArray(body.station) || body.station.length > SMHI_MAX_STATIONS) throw unusable();
    if (!isFields(body.parameter) || body.parameter.key !== String(parameter) || body.parameter.unit !== unit) {
      throw unusable();
    }
    const own = (body.station as unknown[]).filter((entry): entry is Fields => isFields(entry) && entry.owner === SMHI_OWNER);
    if (own.length === 0) throw unusable();
    const seen = new Set<unknown>();
    const repeated = new Set<unknown>();
    for (const { key } of own) {
      if (seen.has(key)) repeated.add(key);
      seen.add(key);
    }
    const values: SmhiValue[] = [];
    for (const entry of own) {
      const value = repeated.has(entry.key) ? undefined : valueOf(entry);
      if (value !== undefined) values.push(value);
    }
    return values;
  };
}

/**
 * Whether a station that the section could choose at `nowMs` is within its radius of the true point. A filter for
 * the later requests only: the section tests the age again when it chooses.
 */
export function hasSmhiStationNear(
  temperatures: readonly SmhiValue[],
  latitude: number,
  longitude: number,
  nowMs: number
): boolean {
  return temperatures.some(
    (entry) =>
      nowMs - entry.observedAtMs <= MEASURED_SLOW_MAX_AGE_MS &&
      entry.observedAtMs - nowMs <= MEASURED_FUTURE_SKEW_MS &&
      entry.elevationM !== undefined &&
      valueInRange(entry.value, MEASURED_RANGES.temperature) !== undefined &&
      calculateDistance(latitude, longitude, entry.latitude, entry.longitude) <= MEASURED_RADIUS_KM
  );
}

/** The four lists beside the temperatures. One that is missing leaves its value out. */
export type SmhiOthers = Partial<Record<Exclude<SmhiQuantity, 'temperature'>, readonly SmhiValue[]>>;

/** One reading for each station with a usable temperature, with the values of the same station and time. */
export function joinSmhiCurrent(temperatures: readonly SmhiValue[], others: SmhiOthers): StationReading[] {
  const keyOf = (entry: SmhiValue): string => `${entry.stationId}@${entry.observedAtMs}`;
  const table = (list: readonly SmhiValue[] = []): Map<string, number> =>
    new Map(list.map((entry) => [keyOf(entry), entry.value]));
  const wind = table(others.wind);
  const direction = table(others.direction);
  const humidity = table(others.humidity);
  const precipitation = table(others.precipitation);

  const readings: StationReading[] = [];
  for (const entry of temperatures) {
    const temperatureC = valueInRange(entry.value, MEASURED_RANGES.temperature);
    if (temperatureC === undefined) continue;
    const { stationId, name, latitude, longitude, elevationM, observedAtMs } = entry;
    const reading: StationReading = { stationId, name, latitude, longitude, elevationM, observedAtMs, temperatureC };
    const key = keyOf(entry);
    const humidityPct = valueInRange(humidity.get(key), MEASURED_RANGES.humidity);
    if (humidityPct !== undefined) reading.humidityPct = humidityPct;
    const windKmh = windKmhFromMps(wind.get(key));
    if (windKmh !== undefined) {
      reading.windKmh = windKmh;
      const windDirectionDeg = valueInRange(direction.get(key), MEASURED_RANGES.direction);
      if (windDirectionDeg !== undefined) reading.windDirectionDeg = windDirectionDeg;
    }
    const mm = valueInRange(precipitation.get(key), MEASURED_RANGES.precipitation);
    // SMHI's sum of the hour that ends at the time of the value.
    if (mm !== undefined) reading.precipitation = { mm, periodMinutes: 60, endMs: entry.observedAtMs };
    readings.push(reading);
  }
  return readings;
}
