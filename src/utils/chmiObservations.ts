/**
 * The 10-minute station values of the Czech Hydrometeorological Institute (Český hydrometeorologický ústav, CHMI)
 * on its open data server: the day in the file names, the parsers of the two lists and of one station's file. Pure,
 * zero I/O. `ChmiObservationsService` fetches; `measuredNearby.ts` owns the limits, the choice and the text.
 *
 * Posture (G4, G5, G7, G8, G197, G272, G408):
 * - **The file of a new UTC day is there only from about 01:02Z.** Files are written once an hour, 1 to 3 minutes
 *   past, and end 10 minutes before the hour. So the day in a name is that of `CHMI_FILE_DAY_LAG_MS` ago: until
 *   01:10Z the file of the day before, whose last row (23:50) is then at most 80 minutes old.
 * - **More than half of the listed stations have no temperature** (462 of 758 on 2026-12-28), and only the second
 *   list tells. A station without one is never chosen.
 * - In the station list `GEOGR1` is the longitude and `GEOGR2` the latitude.
 * - A height of exactly 0 is taken as "not known": the lowest true one in the country is far above it.
 * - **Quality codes:** 0 good, 1 suspect, 2 poor, 3 estimated, 4 missing, 5 not known yet. Almost every current
 *   value is a 5, so 0 and 5 count and the section says that the check is not complete. Each value has its own.
 * - **The newest temperature row decides, alone.** When its value cannot be used, no older row stands in for it,
 *   and the other quantities come from the row of the same time.
 * - Times are UTC, and a stamp ends its interval. Wind is in m/s.
 */

import type { StationInfo, StationReading } from '../types/measuredStation.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_RANGES,
  MEASURED_SLOW_MAX_AGE_MS,
  isCurrent,
  isPlausiblePosition,
  uniqueStations,
  utcMinuteStampMs,
  valueInRange,
  windKmhFromMps
} from './measuredNearby.js';

/** Largest station list the service accepts (75 kB measured). */
export const CHMI_LIST_MAX_RESPONSE_BYTES = 1024 * 1024;
/** Largest list of quantities the service accepts (448 kB measured). */
export const CHMI_QUANTITIES_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Largest station file the service accepts (215 kB measured, at the end of a day). */
export const CHMI_STATION_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Most rows of the station list (758 seen), of the list of quantities (6,612) and of a station file (3,024). */
export const CHMI_MAX_LIST_ROWS = 5_000;
export const CHMI_MAX_QUANTITY_ROWS = 50_000;
export const CHMI_MAX_ROWS = 10_000;
/** Most stations whose file is asked for. */
export const CHMI_MAX_STATIONS_TRIED = 2;
/** How far behind the clock the day in a file name is. */
export const CHMI_FILE_DAY_LAG_MS = 70 * 60_000;

/** Fixed message: the station list was not usable. */
export const CHMI_LIST_UNUSABLE_MESSAGE = 'Czech station list returned an unusable response';
/** Fixed message: the list of quantities was not usable. */
export const CHMI_QUANTITIES_UNUSABLE_MESSAGE = 'Czech station quantities returned an unusable response';
/** Fixed message: a station file was not usable. */
export const CHMI_STATION_UNUSABLE_MESSAGE = 'Czech station readings returned an unusable response';

/** The quality codes that count: good, and not known yet. */
const USABLE_QUALITY: ReadonlySet<unknown> = new Set([0, 5]);

/** The values at the time of the newest temperature row. Empty when the file has no temperature row. */
export type ChmiValues = Partial<
  Pick<
    StationReading,
    'observedAtMs' | 'temperatureC' | 'humidityPct' | 'windKmh' | 'windDirectionDeg' | 'gustKmh' | 'precipitation'
  >
>;

/** A station number as the file names have it. It goes into a URL, so nothing else is ever asked for (G5). */
export function isChmiStationId(id: unknown): id is string {
  return typeof id === 'string' && /^\d-\d{1,5}-\d-\d{5,11}$/.test(id);
}

/** The UTC day, `YYYYMMDD`, of the files to ask for at `nowMs`. */
export function chmiFileDay(nowMs: number): string {
  return new Date(nowMs - CHMI_FILE_DAY_LAG_MS).toISOString().slice(0, 10).replaceAll('-', '');
}

/**
 * The rows of a table with the cells of `columns` in that order. A row that is no list is left out. Throws
 * `message` when there is no table, a column is missing or there twice, or there are too many rows.
 */
export function chmiTableRows(body: unknown, columns: readonly string[], maxRows: number, message: string): unknown[][] {
  const table = (body as { data?: { data?: { header?: unknown; values?: unknown } | null } | null } | null | undefined)?.data?.data;
  const header = table?.header;
  const values = table?.values;
  if (typeof header !== 'string' || !Array.isArray(values) || values.length > maxRows) throw new Error(message);
  const names = header.split(',').map((name) => name.trim());
  const indexes = columns.map((name) => {
    const index = names.indexOf(name);
    if (index === -1 || names.lastIndexOf(name) !== index) throw new Error(message);
    return index;
  });
  return values
    .filter((row): row is unknown[] => Array.isArray(row) && row.length === names.length)
    .map((row) => indexes.map((index) => row[index]));
}

/** The stations of the list: number, name, place and height, never a reading. A fixed error for none. */
export function parseChmiStations(body: unknown): StationInfo[] {
  const columns = ['WSI', 'FULL_NAME', 'GEOGR2', 'GEOGR1', 'ELEVATION'];
  const stations: StationInfo[] = [];
  for (const [stationId, name, lat, lon, height] of chmiTableRows(body, columns, CHMI_MAX_LIST_ROWS, CHMI_LIST_UNUSABLE_MESSAGE)) {
    if (!isChmiStationId(stationId) || typeof name !== 'string' || name === '' || !isPlausiblePosition(lat, lon)) continue;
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
  if (unique.length === 0) throw new Error(CHMI_LIST_UNUSABLE_MESSAGE);
  return unique;
}

/** The numbers of the stations that measure the air temperature every 10 minutes. A fixed error for none. */
export function parseChmiQuantities(body: unknown): string[] {
  const columns = ['OBS_TYPE', 'WSI', 'EG_EL_ABBREVIATION'];
  const numbers = new Set<string>();
  for (const [type, stationId, element] of chmiTableRows(body, columns, CHMI_MAX_QUANTITY_ROWS, CHMI_QUANTITIES_UNUSABLE_MESSAGE)) {
    if (type === '10M' && element === 'T' && isChmiStationId(stationId)) numbers.add(stationId);
  }
  if (numbers.size === 0) throw new Error(CHMI_QUANTITIES_UNUSABLE_MESSAGE);
  return [...numbers];
}

const STAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):00Z$/;

function stampMs(text: unknown): number | undefined {
  const match = typeof text === 'string' ? STAMP.exec(text) : null;
  return match === null ? undefined : utcMinuteStampMs(match.slice(1).join(''));
}

/**
 * The parser of the file of one station. Rows of another station and rows with no readable time are left out;
 * it throws one fixed error when none of the station asked for is left.
 */
export function chmiStationParser(stationId: string): (body: unknown) => ChmiValues {
  return (body) => {
    const columns = ['STATION', 'ELEMENT', 'DT', 'VAL', 'QUALITY'];
    const rows = chmiTableRows(body, columns, CHMI_MAX_ROWS, CHMI_STATION_UNUSABLE_MESSAGE)
      .filter(([station]) => station === stationId)
      .map(([, element, stamp, value, quality]) => ({ element, atMs: stampMs(stamp), value, quality }))
      .filter((row) => row.atMs !== undefined);
    if (rows.length === 0) throw new Error(CHMI_STATION_UNUSABLE_MESSAGE);

    let observedAtMs: number | undefined;
    for (const { element, atMs } of rows) {
      if (element === 'T' && atMs !== undefined && (observedAtMs === undefined || atMs > observedAtMs)) observedAtMs = atMs;
    }
    if (observedAtMs === undefined) return {};

    /** The one value of a quantity at that time. Two different ones, or one with another quality, are none. */
    const value = (element: string): unknown => {
      const found = rows.filter((row) => row.element === element && row.atMs === observedAtMs);
      const [first] = found;
      const isOne = found.every((row) => row.value === first.value && USABLE_QUALITY.has(row.quality));
      return first !== undefined && isOne ? first.value : undefined;
    };

    const values: ChmiValues = { observedAtMs };
    const temperatureC = valueInRange(value('T'), MEASURED_RANGES.temperature);
    if (temperatureC !== undefined) values.temperatureC = temperatureC;
    const humidityPct = valueInRange(value('H'), MEASURED_RANGES.humidity);
    if (humidityPct !== undefined) values.humidityPct = humidityPct;
    const windKmh = windKmhFromMps(value('Fprum'));
    if (windKmh !== undefined) {
      values.windKmh = windKmh;
      const windDirectionDeg = valueInRange(value('Dprum'), MEASURED_RANGES.direction);
      if (windDirectionDeg !== undefined) values.windDirectionDeg = windDirectionDeg;
      const gustKmh = windKmhFromMps(value('Fmax'));
      if (gustKmh !== undefined) values.gustKmh = gustKmh;
    }
    const mm = valueInRange(value('SRA10M'), MEASURED_RANGES.precipitation);
    if (mm !== undefined) values.precipitation = { mm, periodMinutes: 10, endMs: observedAtMs };
    return values;
  };
}

/** One station's reading, or `undefined` when its newest temperature cannot be used or shown at `nowMs`. */
export function chmiReading(station: StationInfo, values: ChmiValues, nowMs: number): StationReading | undefined {
  const { observedAtMs, temperatureC } = values;
  if (observedAtMs === undefined || temperatureC === undefined) return undefined;
  if (!isCurrent(observedAtMs, nowMs, MEASURED_SLOW_MAX_AGE_MS)) return undefined;
  return { ...station, ...values, observedAtMs, temperatureC };
}
