/**
 * The 10-minute station values of the Royal Meteorological Institute of Belgium (RMI, KMI, IRM) in the feature
 * service of its open data platform: the two queries, the parsers and the join. Pure, zero I/O.
 * `RmiObservationsService` fetches; `measuredNearby.ts` owns the limits, the choice and the text.
 *
 * Posture (G4, G5, G7, G8, G197, G272, G408, G410):
 * - **The table of values has 15.9 million rows, so every request for it has a time filter.** Without one an answer
 *   took 19 seconds. The start time is a required argument of the one function that builds the query.
 * - An answer counts only when it is whole: both counts of the service must equal the features that came.
 * - A stamp is UTC and ends the 10 minutes that all the values of its row cover.
 * - The newest row of a station with a temperature decides, and every other value comes from that row.
 * - Wind and gust are m/s. A direction or gust without a mean speed is not used (Uccle has no mean).
 * - **`qc_flags` is not used.** It said "not validated" for every value of every station, so a test on it would leave
 *   nothing. The section says that the values are not validated yet.
 * - Coordinates are longitude, latitude. The rows of values have none; they are joined by the station number.
 * - The dates of a station are tested once, when the list arrives.
 * - A height of exactly 0 is taken as "not known".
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

/** Largest station list the service accepts, unpacked (4.5 kB measured). */
export const RMI_LIST_MAX_RESPONSE_BYTES = 128 * 1024;
/** Largest answer with values the service accepts, unpacked (71 kB measured). */
export const RMI_READINGS_MAX_RESPONSE_BYTES = 1024 * 1024;
/** The most rows asked for and accepted. 14 stations with 7 rows each were seen. */
export const RMI_MAX_ROWS = 200;

/** Fixed message: the station list was not usable. */
export const RMI_LIST_UNUSABLE_MESSAGE = 'Belgian station list returned an unusable response';
/** Fixed message: the values were not usable. */
export const RMI_READINGS_UNUSABLE_MESSAGE = 'Belgian station readings returned an unusable response';

/** The age limit of the section and one row more. */
const WINDOW_MS = 70 * 60_000;

/** What every query of this feature service has. */
export const RMI_WFS_PARAMS = {
  service: 'WFS',
  version: '2.0.0',
  request: 'GetFeature',
  outputFormat: 'application/json'
} as const;

/** The query for the station list. */
export const RMI_STATIONS_PARAMS: Readonly<Record<string, string | number>> = {
  ...RMI_WFS_PARAMS,
  typeNames: 'aws:aws_station'
};

/** The query for the values of the last 70 minutes of the whole country. There is no other way to build one. */
export function rmiReadingsParams(nowMs: number): Record<string, string | number> {
  const since = `${new Date(nowMs - WINDOW_MS).toISOString().slice(0, 16)}:00Z`;
  return {
    ...RMI_WFS_PARAMS,
    typeNames: 'aws:aws_10min',
    count: RMI_MAX_ROWS,
    propertyName:
      'code,timestamp,precip_quantity,temp_dry_shelter_avg,wind_speed_10m,wind_direction,wind_gusts_speed,humidity_rel_shelter_avg,qc_flags',
    cql_filter: `timestamp >= ${since}`
  };
}

/** One station's newest row with a temperature, by its number only. */
export type RmiRow = Omit<StationReading, 'name' | 'latitude' | 'longitude' | 'elevationM' | 'elevationSource'>;

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The features of a whole answer, or an error with `message`. The daily values are read with it too. */
export function rmiFeaturesOf(body: unknown, message: string, maxRows = RMI_MAX_ROWS): Node[] {
  if (!isNode(body) || !Array.isArray(body.features)) throw new Error(message);
  const { features, numberMatched, numberReturned, links } = body;
  // Both counts against what came, so a cut list and a list with a row missing are refused.
  if (features.length > maxRows || numberReturned !== features.length || numberMatched !== features.length) {
    throw new Error(message);
  }
  if (Array.isArray(links) && links.some((link) => isNode(link) && link.rel === 'next')) throw new Error(message);
  return features.filter(isNode);
}

/** A station number as text. Numbers of five and of eight digits were seen. */
export function rmiStationIdOf(code: unknown): string | undefined {
  return typeof code === 'number' && Number.isSafeInteger(code) && code > 0 ? String(code) : undefined;
}

const STAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):00Z$/;

function stampMs(text: unknown): number | undefined {
  const match = typeof text === 'string' ? STAMP.exec(text) : null;
  return match === null ? undefined : utcMinuteStampMs(match.slice(1).join(''));
}

/** Whether a station is open at an instant. `null` is no end; a date that cannot be read is no date. */
function isOpen(properties: Node, atMs: number): boolean {
  const beginMs = stampMs(properties.date_begin);
  if (beginMs === undefined || beginMs > atMs) return false;
  if (properties.date_end === null) return true;
  const endMs = stampMs(properties.date_end);
  return endMs !== undefined && endMs > atMs;
}

/**
 * The stations that are open at `receivedAtMs`: number, name, place and height, never a reading. Throws a fixed
 * error when the body is not the whole list or holds no usable station with a height: without one none is ever chosen.
 */
export function parseRmiStations(body: unknown, receivedAtMs: number): StationInfo[] {
  const stations: StationInfo[] = [];
  for (const { properties, geometry } of rmiFeaturesOf(body, RMI_LIST_UNUSABLE_MESSAGE)) {
    if (!isNode(properties) || !isNode(geometry) || !Array.isArray(geometry.coordinates)) continue;
    const stationId = rmiStationIdOf(properties.code);
    const { name, altitude } = properties;
    const [longitude, latitude] = geometry.coordinates as unknown[];
    if (stationId === undefined || typeof name !== 'string' || name === '') continue;
    if (!isPlausiblePosition(latitude, longitude) || !isOpen(properties, receivedAtMs)) continue;
    const elevationM = altitude === 0 ? undefined : valueInRange(altitude, MEASURED_ELEVATION_RANGE_M);
    stations.push({
      stationId,
      name,
      latitude: Number(latitude),
      longitude: Number(longitude),
      ...(elevationM === undefined ? {} : { elevationM })
    });
  }
  const unique = uniqueStations(stations);
  if (!unique.some(({ elevationM }) => elevationM !== undefined)) throw new Error(RMI_LIST_UNUSABLE_MESSAGE);
  return unique;
}

/** The reading of one row, or `undefined` when it has no usable temperature. */
function readingOf(stationId: string, observedAtMs: number, properties: Node): RmiRow | undefined {
  const temperatureC = valueInRange(properties.temp_dry_shelter_avg, MEASURED_RANGES.temperature);
  if (temperatureC === undefined) return undefined;

  const row: RmiRow = { stationId, observedAtMs, temperatureC };
  const humidityPct = valueInRange(properties.humidity_rel_shelter_avg, MEASURED_RANGES.humidity);
  if (humidityPct !== undefined) row.humidityPct = humidityPct;
  const windKmh = windKmhFromMps(properties.wind_speed_10m);
  if (windKmh !== undefined) {
    row.windKmh = windKmh;
    const windDirectionDeg = valueInRange(properties.wind_direction, MEASURED_RANGES.direction);
    if (windDirectionDeg !== undefined) row.windDirectionDeg = windDirectionDeg;
    const gustKmh = windKmhFromMps(properties.wind_gusts_speed);
    if (gustKmh !== undefined) row.gustKmh = gustKmh;
  }
  const mm = valueInRange(properties.precip_quantity, MEASURED_RANGES.precipitation);
  if (mm !== undefined) row.precipitation = { mm, periodMinutes: 10, endMs: observedAtMs };
  return row;
}

/**
 * One row for each station that has a usable temperature. Two rows of one station and time that differ are none.
 * Throws a fixed error when the body is not the whole answer, or no row has a number, a time and a temperature that
 * is a number or `null` (the station gave none).
 */
export function parseRmiReadings(body: unknown): RmiRow[] {
  /** By station, then by time; `null` marks a time whose rows differ. */
  const byStation = new Map<string, Map<number, RmiRow | null>>();
  let readable = 0;
  for (const { properties } of rmiFeaturesOf(body, RMI_READINGS_UNUSABLE_MESSAGE)) {
    if (!isNode(properties)) continue;
    const stationId = rmiStationIdOf(properties.code);
    const atMs = stampMs(properties.timestamp);
    const temperature = properties.temp_dry_shelter_avg;
    // A missing field is another table and a text is another format, not a missing value.
    if (stationId === undefined || atMs === undefined || !(temperature === null || Number.isFinite(temperature))) continue;
    readable += 1;
    const row = readingOf(stationId, atMs, properties);
    if (row === undefined) continue;
    const times = byStation.get(stationId) ?? new Map<number, RmiRow | null>();
    byStation.set(stationId, times);
    const held = times.get(atMs);
    times.set(atMs, held === undefined || JSON.stringify(held) === JSON.stringify(row) ? row : null);
  }
  if (readable === 0) throw new Error(RMI_READINGS_UNUSABLE_MESSAGE);
  return [...byStation.values()].flatMap((times) => {
    let newest: RmiRow | undefined;
    for (const row of times.values()) {
      if (row !== null && (newest === undefined || row.observedAtMs > newest.observedAtMs)) newest = row;
    }
    return newest ?? [];
  });
}

/** The rows with the name, place and height of their station. Made for each call and never stored (G6, G7). */
export function joinRmiReadings(rows: readonly RmiRow[], stations: readonly StationInfo[]): StationReading[] {
  const byId = new Map(stations.map((station) => [station.stationId, station]));
  return rows.flatMap((row) => {
    const station = byId.get(row.stationId);
    return station === undefined ? [] : [{ ...station, ...row }];
  });
}
