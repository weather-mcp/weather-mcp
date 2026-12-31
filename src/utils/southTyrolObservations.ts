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
 * - The newest temperature of a station decides, alone; the humidity must have its time. A temperature with a value and
 *   a time that cannot be read can be the newest, so its station is dropped.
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

/** Fixed message: the readings were not usable. */
export const SOUTH_TYROL_READINGS_UNUSABLE_MESSAGE = 'South Tyrolean station readings returned an unusable response';
/** Fixed message: the station list was not usable. */
export const SOUTH_TYROL_LIST_UNUSABLE_MESSAGE = 'South Tyrolean station list returned an unusable response';

const ZONE = 'Europe/Rome';
const HOUR_MS = 3_600_000;
const UNITS = { LT: '°C', LF: '%' } as const;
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

/** The stations: number, name, place and height, never a reading. Throws a fixed error when there is none. */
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
  if (unique.length === 0) throw new Error(SOUTH_TYROL_LIST_UNUSABLE_MESSAGE);
  return unique;
}

interface Sample {
  quantity: Quantity;
  atMs: number;
  value: unknown;
}

/** The value of one quantity at one time. Two different ones are none: one station lists its temperature twice. */
function valueAt(samples: readonly Sample[], quantity: Quantity, atMs: number): unknown {
  const found = samples.filter((sample) => sample.quantity === quantity && sample.atMs === atMs);
  return found.length > 0 && found.every((sample) => sample.value === found[0].value) ? found[0].value : undefined;
}

/**
 * One row for each station with a usable newest temperature. Throws a fixed error when the body is not a list, or no
 * entry is a temperature with a stamp that can be read.
 */
export function parseSouthTyrolReadings(body: unknown): SouthTyrolRow[] {
  const byStation = new Map<string, Sample[]>();
  const undated = new Set<string>();
  for (const entry of entriesOf(body, SOUTH_TYROL_READINGS_UNUSABLE_MESSAGE)) {
    const { SCODE: stationId, TYPE: quantity, UNIT: unit, VALUE: value } = entry;
    if (!isStationId(stationId) || (quantity !== 'LT' && quantity !== 'LF') || unit !== UNITS[quantity]) continue;
    const atMs = southTyrolStampMs(entry.DATE);
    if (atMs === undefined) {
      if (quantity === 'LT' && (entry.DATE ?? value ?? null) !== null) undated.add(stationId);
      continue;
    }
    byStation.set(stationId, [...(byStation.get(stationId) ?? []), { quantity, atMs, value }]);
  }

  let temperatures = 0;
  const rows: SouthTyrolRow[] = [];
  for (const [stationId, samples] of byStation) {
    const times = samples.filter((sample) => sample.quantity === 'LT').map((sample) => sample.atMs);
    if (times.length === 0) continue;
    temperatures += 1;
    if (undated.has(stationId)) continue;
    const observedAtMs = Math.max(...times);
    const temperatureC = valueInRange(valueAt(samples, 'LT', observedAtMs), MEASURED_RANGES.temperature);
    if (temperatureC === undefined) continue;
    const humidityPct = valueInRange(valueAt(samples, 'LF', observedAtMs), MEASURED_RANGES.humidity);
    rows.push({ stationId, observedAtMs, temperatureC, ...(humidityPct === undefined ? {} : { humidityPct }) });
  }
  if (temperatures === 0) throw new Error(SOUTH_TYROL_READINGS_UNUSABLE_MESSAGE);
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
