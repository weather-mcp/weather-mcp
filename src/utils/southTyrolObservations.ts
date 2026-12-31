/**
 * The station values of the Autonomous Province of Bolzano – South Tyrol (its Agency for Civil Protection), web
 * service `meteo/v1`: the parsers of `sensors` (the newest value of every sensor) and `stations`, and the join. Pure,
 * zero I/O. `SouthTyrolObservationsService` fetches; `measuredNearby.ts` owns the limits, the choice and the text.
 *
 * Posture (G7, G8, G53, G197, G272, G408):
 * - **A stamp is local clock time with its zone word**: `CET` is one hour ahead of UTC, `CEST` two. The documentation
 *   shows only `CET`. The time series of the same service writes both, and on both nights of the clock change of 2026
 *   each word stood at the right hours; `sensors` itself was read in winter only. So the word must also be the one that
 *   the zone has at that instant. A service that wrote `CET` through the summer would give no reading at all, and one
 *   log line, never a reading with a wrong age. **One exception:** in the hour that the October night repeats, both words
 *   are valid, so a wrong word is not caught, and for that one hour a year an age can be wrong by an hour.
 * - Temperature and humidity only. The documentation states no period for wind, gust and precipitation (the time
 *   series steps by 10 minutes, for precipitation by 5), so none of them is read.
 * - The newest temperature of a station decides, alone. One that cannot be used (another unit, no number, out of range)
 *   keeps its place in time as "no value", and of two at one time both must be usable and equal, so an older one never
 *   stands in. A temperature with a value and a time that cannot be read can be the newest, whatever its unit, so its
 *   station is dropped. The same holds for the humidity, where only its line goes; the newest one must also have the
 *   time of the temperature.
 * - **A short list hides the nearest station.** One with fewer than about half of what was seen is refused, and a station
 *   list that lacks more than about 10 is held for minutes only (project limits).
 * - A sensor with no value has no `DATE` and no `VALUE` in the answer.
 * - A height of exactly 0 is "not known": three water stations have it, and the lowest place is at about 200 m.
 * - The coordinates of the geometry are metres of EPSG:25832, so `LAT` and `LONG` are read.
 */

import { DateTime } from 'luxon';
import type { StationInfo, StationReading } from '../types/measuredStation.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_RANGES,
  isPlausiblePosition,
  uniqueStations,
  utcMinuteStampMs,
  valueInRange
} from './measuredNearby.js';

/** Largest list of newest values the service accepts (185 kB measured). */
export const SOUTH_TYROL_READINGS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Largest station list the service accepts (95 kB measured). */
export const SOUTH_TYROL_STATIONS_MAX_RESPONSE_BYTES = 1024 * 1024;
/** The most entries accepted in either list: 995 sensors and 231 stations were seen. */
export const SOUTH_TYROL_MAX_ENTRIES = 10_000;

/** Fewer stations than this are no list of the province: 231 were seen on 2026-12-31. A project limit. */
export const SOUTH_TYROL_MIN_STATIONS = 100;
/** With fewer the list may lack some, so it is held for minutes only. A project limit. */
export const SOUTH_TYROL_WHOLE_LIST_STATIONS = 220;
/** Fewer stations with a usable temperature than this are refused: 98 were seen on 2026-12-31. A project limit. */
export const SOUTH_TYROL_MIN_TEMPERATURES = 50;

/** Fixed message: the readings were not usable. */
export const SOUTH_TYROL_READINGS_UNUSABLE_MESSAGE = 'South Tyrolean station readings returned an unusable response';
/** Fixed message: the station list was not usable. */
export const SOUTH_TYROL_LIST_UNUSABLE_MESSAGE = 'South Tyrolean station list returned an unusable response';

const ZONE = 'Europe/Rome';
const HOUR_MS = 3_600_000;
const UNITS = { LT: '°C', LF: '%' } as const;
const RANGES = { LT: MEASURED_RANGES.temperature, LF: MEASURED_RANGES.humidity } as const;
type Quantity = keyof typeof UNITS;

/** One station's newest temperature with its humidity, by its number only. */
export type SouthTyrolRow = Omit<StationReading, 'name' | 'latitude' | 'longitude' | 'elevationM'>;

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStationId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Z0-9]{2,20}$/.test(id);
}

function entriesOf(list: unknown, message: string): Node[] {
  if (!Array.isArray(list) || list.length > SOUTH_TYROL_MAX_ENTRIES) throw new Error(message);
  return list.filter(isNode);
}

const STAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):00(CET|CEST)$/;

/**
 * The instant of a stamp such as `2026-12-31T01:30:00CET`, or `undefined` for another form, a time that does not
 * exist, or a zone word that is not the one in force in South Tyrol at that instant.
 */
export function southTyrolStampMs(text: unknown): number | undefined {
  const match = typeof text === 'string' ? STAMP.exec(text) : null;
  if (match === null) return undefined;
  const clockMs = utcMinuteStampMs(match.slice(1, 6).join(''));
  if (clockMs === undefined) return undefined;
  const offsetHours = match[6] === 'CEST' ? 2 : 1;
  const ms = clockMs - offsetHours * HOUR_MS;
  return DateTime.fromMillis(ms, { zone: ZONE }).offset === offsetHours * 60 ? ms : undefined;
}

/** German and Italian, as the province writes its places; one of them when they are the same. */
function nameOf(german: unknown, italian: unknown): string | undefined {
  const names = [german, italian].filter((name): name is string => typeof name === 'string' && name.trim() !== '');
  return names.length === 0 ? undefined : [...new Set(names.map((name) => name.trim()))].join(' / ');
}

/** The stations: number, name, place and height, never a reading. Throws a fixed error when they are too few. */
export function parseSouthTyrolStations(body: unknown): StationInfo[] {
  const stations: StationInfo[] = [];
  const features = isNode(body) ? body.features : undefined;
  for (const { properties } of entriesOf(features, SOUTH_TYROL_LIST_UNUSABLE_MESSAGE)) {
    if (!isNode(properties)) continue;
    const { SCODE: stationId, LAT: latitude, LONG: longitude, ALT: height } = properties;
    const name = nameOf(properties.NAME_D, properties.NAME_I);
    if (!isStationId(stationId) || name === undefined || !isPlausiblePosition(latitude, longitude)) continue;
    const elevationM = height === 0 ? undefined : valueInRange(height, MEASURED_ELEVATION_RANGE_M);
    stations.push({
      stationId,
      name,
      latitude: Number(latitude),
      longitude: Number(longitude),
      ...(elevationM === undefined ? {} : { elevationM })
    });
  }
  const unique = uniqueStations(stations);
  if (unique.length < SOUTH_TYROL_MIN_STATIONS) throw new Error(SOUTH_TYROL_LIST_UNUSABLE_MESSAGE);
  return unique;
}

interface Sample {
  /** `undefined` for a time that cannot be read: it can be the newest. */
  atMs: number | undefined;
  /** `undefined` for a value that cannot be used. */
  value: number | undefined;
}

/**
 * The newest value of one quantity at a station, or `undefined` when it cannot be told or used. Two rows of one time
 * must agree: one station lists its temperature twice.
 */
function newestOf(samples: readonly Sample[]): { atMs: number; value: number } | undefined {
  let atMs = -Infinity;
  for (const sample of samples) {
    if (sample.atMs === undefined) return undefined;
    atMs = Math.max(atMs, sample.atMs);
  }
  const [value, ...others] = new Set(samples.filter((sample) => sample.atMs === atMs).map((sample) => sample.value));
  return value === undefined || others.length > 0 ? undefined : { atMs, value };
}

/**
 * One row for each station with a usable newest temperature. Throws a fixed error when the body is not a list, or
 * has fewer than `SOUTH_TYROL_MIN_TEMPERATURES` of them.
 */
export function parseSouthTyrolReadings(body: unknown): SouthTyrolRow[] {
  const byStation = new Map<string, Record<Quantity, Sample[]>>();
  for (const entry of entriesOf(body, SOUTH_TYROL_READINGS_UNUSABLE_MESSAGE)) {
    const { SCODE: stationId, TYPE: quantity, UNIT: unit, DATE: date, VALUE: value } = entry;
    if (!isStationId(stationId) || (quantity !== 'LT' && quantity !== 'LF')) continue;
    // A sensor that sent nothing. Any other row counts, usable or not.
    if ((date ?? value ?? null) === null) continue;
    const samples = byStation.get(stationId) ?? { LT: [], LF: [] };
    byStation.set(stationId, samples);
    samples[quantity].push({
      atMs: southTyrolStampMs(date),
      value: unit === UNITS[quantity] ? valueInRange(value, RANGES[quantity]) : undefined
    });
  }

  const rows: SouthTyrolRow[] = [];
  for (const [stationId, { LT, LF }] of byStation) {
    const temperature = newestOf(LT);
    if (temperature === undefined) continue;
    const humidity = newestOf(LF);
    rows.push({
      stationId,
      observedAtMs: temperature.atMs,
      temperatureC: temperature.value,
      ...(humidity?.atMs === temperature.atMs ? { humidityPct: humidity.value } : {})
    });
  }
  if (rows.length < SOUTH_TYROL_MIN_TEMPERATURES) throw new Error(SOUTH_TYROL_READINGS_UNUSABLE_MESSAGE);
  return rows;
}

/** The rows with the name, place and height of their station. Made for each call and never stored (G6, G7). */
export function joinSouthTyrolReadings(
  rows: readonly SouthTyrolRow[],
  stations: readonly StationInfo[]
): StationReading[] {
  const byId = new Map(stations.map((station) => [station.stationId, station]));
  return rows.flatMap((row) => {
    const station = byId.get(row.stationId);
    return station === undefined ? [] : [{ ...station, ...row }];
  });
}
