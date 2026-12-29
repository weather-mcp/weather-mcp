/**
 * The hourly station values of the Latvian Environment, Geology and Meteorology Centre (Latvijas Vides, ģeoloģijas
 * un meteoroloģijas centrs, LVĢMC) in the API of the national open data portal: the two queries, the parsers and
 * the join. Pure, zero I/O. `LvgmcObservationsService` fetches; `measuredNearby.ts` owns the limits, the choice and
 * the text.
 *
 * Posture (G4, G7, G8, G197, G272, G408):
 * - **Latitude is `GEOGR2` and longitude `GEOGR1`.** `LATITUDE` and `LONGITUDE` hold degrees, minutes and seconds as
 *   one number (564756), so they are never read.
 * - A stamp has no zone and is UTC. It ends the hour that an hourly value covers.
 * - **The wind is the mean of an hour**, the only one whose period the portal states, and the reading says so.
 *   `WNS10` has no stated period, and no gust is read for the same reason.
 * - The newest temperature row of a station decides, alone; the other values must have its time. A value that is
 *   missing upstream has no row.
 * - The dates of a station are tested once, when the list arrives.
 * - A height of exactly 0 is taken as "not known".
 * - While the portal reloads a table its API answers 404: a failure like any other.
 */

import type { StationInfo, StationReading } from '../types/measuredStation.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_RANGES,
  isPlausiblePosition,
  uniqueStations,
  utcMinuteStampMs,
  valueInRange,
  windKmhFromMps
} from './measuredNearby.js';

/** Largest answer the service accepts, for each of the two tables (47 kB and 11 kB measured). */
export const LVGMC_MAX_RESPONSE_BYTES = 512 * 1024;
/** The most rows asked for and accepted. 500 readings are the last three and a half hours; 34 stations were seen. */
export const LVGMC_MAX_RECORDS = 500;

/** Fixed message: the readings were not usable. */
export const LVGMC_READINGS_UNUSABLE_MESSAGE = 'Latvian station readings returned an unusable response';
/** Fixed message: the station list was not usable. */
export const LVGMC_LIST_UNUSABLE_MESSAGE = 'Latvian station list returned an unusable response';

const READINGS_TABLE = '17460efb-ae99-4d1d-8144-1068f184b05f';
const STATIONS_TABLE = 'c32c7afd-0d05-44fd-8b24-1de85b4bf11d';

/** Air temperature, relative humidity, hourly mean wind and its direction, precipitation of the hour. */
const QUANTITIES = ['TDRY', 'RLH', 'HWNDS', 'HWDAV', 'HPRAB'] as const;
type Quantity = (typeof QUANTITIES)[number];

/** The query for the newest readings of the whole country. */
export const LVGMC_READINGS_PARAMS: Readonly<Record<string, string | number>> = {
  resource_id: READINGS_TABLE,
  limit: LVGMC_MAX_RECORDS,
  sort: 'DATETIME desc',
  fields: 'STATION_ID,ABBREVIATION,DATETIME,VALUE',
  filters: JSON.stringify({ ABBREVIATION: QUANTITIES })
};

/** The query for the station list. */
export const LVGMC_STATIONS_PARAMS: Readonly<Record<string, string | number>> = {
  resource_id: STATIONS_TABLE,
  limit: LVGMC_MAX_RECORDS
};

/** One station's newest row with a temperature, by its number only. */
export type LvgmcRow = Omit<StationReading, 'name' | 'latitude' | 'longitude' | 'elevationM'>;

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isStationId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Z0-9]{2,20}$/.test(id);
}

/** The records of an answer for one table, or a fixed error. */
export function recordsOf(body: unknown, table: string, message: string, maxRecords = LVGMC_MAX_RECORDS): Node[] {
  const result = isNode(body) && body.success === true ? body.result : undefined;
  if (!isNode(result) || result.resource_id !== table) throw new Error(message);
  const { records } = result;
  if (!Array.isArray(records) || records.length > maxRecords) throw new Error(message);
  return records.filter(isNode);
}

const STAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):00$/;

/** A stamp with no zone, which is UTC. */
export function stampMs(text: unknown): number | undefined {
  const match = typeof text === 'string' ? STAMP.exec(text) : null;
  return match === null ? undefined : utcMinuteStampMs(match.slice(1).join(''));
}

/**
 * The stations that are open at `receivedAtMs`: number, name, place and height, never a reading. Throws a fixed
 * error when the body is not the table or holds none.
 */
export function parseLvgmcStations(body: unknown, receivedAtMs: number): StationInfo[] {
  const stations: StationInfo[] = [];
  for (const record of recordsOf(body, STATIONS_TABLE, LVGMC_LIST_UNUSABLE_MESSAGE)) {
    const { STATION_ID: stationId, NAME: name, GEOGR2: lat, GEOGR1: lon, ELEVATION: height } = record;
    if (!isStationId(stationId) || typeof name !== 'string' || name === '' || !isPlausiblePosition(lat, lon)) continue;
    const beginMs = stampMs(record.BEGIN_DATE);
    const endMs = stampMs(record.END_DATE);
    if (beginMs === undefined || endMs === undefined || beginMs > receivedAtMs || endMs <= receivedAtMs) continue;
    const elevationM = height === 0 ? undefined : valueInRange(height, MEASURED_ELEVATION_RANGE_M);
    stations.push({
      stationId,
      name,
      latitude: Number(lat),
      longitude: Number(lon),
      ...(elevationM === undefined ? {} : { elevationM })
    });
  }
  const unique = uniqueStations(stations);
  if (unique.length === 0) throw new Error(LVGMC_LIST_UNUSABLE_MESSAGE);
  return unique;
}

interface Sample {
  quantity: unknown;
  atMs: number;
  value: unknown;
}

/** The value of one quantity at one time. Two different ones are none. */
function valueAt(samples: readonly Sample[], quantity: Quantity, atMs: number): unknown {
  const found = samples.filter((sample) => sample.quantity === quantity && sample.atMs === atMs);
  return found.length > 0 && found.every((sample) => sample.value === found[0].value) ? found[0].value : undefined;
}

function rowOf(stationId: string, samples: readonly Sample[]): LvgmcRow | undefined {
  const times = samples.filter((sample) => sample.quantity === 'TDRY').map((sample) => sample.atMs);
  if (times.length === 0) return undefined;
  const observedAtMs = Math.max(...times);
  const temperatureC = valueInRange(valueAt(samples, 'TDRY', observedAtMs), MEASURED_RANGES.temperature);
  if (temperatureC === undefined) return undefined;

  const row: LvgmcRow = { stationId, observedAtMs, temperatureC };
  const humidityPct = valueInRange(valueAt(samples, 'RLH', observedAtMs), MEASURED_RANGES.humidity);
  if (humidityPct !== undefined) row.humidityPct = humidityPct;
  const windKmh = windKmhFromMps(valueAt(samples, 'HWNDS', observedAtMs));
  if (windKmh !== undefined) {
    row.windKmh = windKmh;
    row.windPeriodMinutes = 60;
    const windDirectionDeg = valueInRange(valueAt(samples, 'HWDAV', observedAtMs), MEASURED_RANGES.direction);
    if (windDirectionDeg !== undefined) row.windDirectionDeg = windDirectionDeg;
  }
  const mm = valueInRange(valueAt(samples, 'HPRAB', observedAtMs), MEASURED_RANGES.precipitation);
  if (mm !== undefined) row.precipitation = { mm, periodMinutes: 60, endMs: observedAtMs };
  return row;
}

/**
 * One row for each station with a usable newest temperature. Throws a fixed error when the body is not the
 * table, or no record has a station number, a time, a quantity and a value (`null` is one).
 */
export function parseLvgmcReadings(body: unknown): LvgmcRow[] {
  const byStation = new Map<string, Sample[]>();
  for (const record of recordsOf(body, READINGS_TABLE, LVGMC_READINGS_UNUSABLE_MESSAGE)) {
    const { STATION_ID: stationId, ABBREVIATION: quantity, VALUE: value } = record;
    const atMs = stampMs(record.DATETIME);
    // A `null` value stays: it decides the newest time. A missing one is another table.
    if (!isStationId(stationId) || atMs === undefined || typeof quantity !== 'string' || value === undefined) continue;
    const samples = byStation.get(stationId);
    if (samples === undefined) byStation.set(stationId, [{ quantity, atMs, value }]);
    else samples.push({ quantity, atMs, value });
  }
  if (byStation.size === 0) throw new Error(LVGMC_READINGS_UNUSABLE_MESSAGE);
  return [...byStation].flatMap(([stationId, samples]) => rowOf(stationId, samples) ?? []);
}

/** The rows with the name, place and height of their station. Made for each call and never stored (G6, G7). */
export function joinLvgmcReadings(rows: readonly LvgmcRow[], stations: readonly StationInfo[]): StationReading[] {
  const byId = new Map(stations.map((station) => [station.stationId, station]));
  return rows.flatMap((row) => {
    const station = byId.get(row.stationId);
    return station === undefined ? [] : [{ ...station, ...row }];
  });
}
