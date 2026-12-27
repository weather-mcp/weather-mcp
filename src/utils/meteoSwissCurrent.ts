/**
 * The current values of the automatic stations of MeteoSwiss (`VQHA80.csv`, one national file, new every
 * 10 minutes): the parser and the join with the two lists that `MeteoSwissService` reads for
 * `get_historical_weather`. Pure, zero I/O. `MeteoSwissCurrentService` fetches; `measuredNearby.ts` owns the
 * limits, the choice and the text.
 *
 * Posture (G4, G8, G162, G197, G242, G272, G281):
 * - The file names a station by its code only. Name, place and height come from the station list, and a code
 *   that the list lacks is dropped.
 * - The inventory says who owns a station and whether its series is still open. A station counts only with an
 *   open temperature series of MeteoSwiss's own; the parser of the inventory keeps no other owner.
 * - Columns are found by name. A needed column that is missing or there twice refuses the file, and so do more
 *   than `METEOSWISS_CURRENT_MAX_ROWS` rows and a file with no readable code and time.
 * - A missing value is `-`. It is no value, and never 0.
 * - The wind is in km/h already. It is never converted.
 * - `Date` is UTC and ends its interval: 16:00 stands for 15:50:01 to 16:00:00. So the amount ends there too.
 * - A code that stands there twice with different content is left out: nothing says which row holds.
 */

import type { StationReading } from '../types/measuredStation.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_RANGES,
  decimalOf,
  utcMinuteStampMs,
  valueInRange
} from './measuredNearby.js';
import { decodeMeteoSwissBytes, type MeteoSwissInventory, type MeteoSwissStation } from './meteoSwissObserved.js';

/** Largest file the service accepts (16 kB measured). */
export const METEOSWISS_CURRENT_MAX_RESPONSE_BYTES = 256 * 1024;
/** Most rows the file may hold (159 seen). */
export const METEOSWISS_CURRENT_MAX_ROWS = 1_000;
/** Fixed message: the file was not usable. */
export const METEOSWISS_CURRENT_UNUSABLE_MESSAGE = 'Swiss station readings returned an unusable response';

/** The needed columns: code, time, then °C, %, degrees, km/h, km/h and mm in 10 minutes. */
const COLUMNS = [
  'Station/Location', 'Date', 'tre200s0', 'ure200s0', 'dkl010z0', 'fu3010z0', 'fu3010z1', 'rre150z0'
] as const;

/** One row with a temperature: everything but what the lists hold. */
export type MeteoSwissCurrentRow = Omit<StationReading, 'name' | 'latitude' | 'longitude' | 'elevationM'>;

function rowOf(cells: readonly string[]): MeteoSwissCurrentRow | undefined {
  const [stationId, stamp, temperature, humidity, direction, wind, gust, amount] = cells;
  const observedAtMs = utcMinuteStampMs(stamp);
  const temperatureC = valueInRange(decimalOf(temperature), MEASURED_RANGES.temperature);
  if (observedAtMs === undefined || temperatureC === undefined) return undefined;

  const row: MeteoSwissCurrentRow = { stationId, observedAtMs, temperatureC };
  const humidityPct = valueInRange(decimalOf(humidity), MEASURED_RANGES.humidity);
  if (humidityPct !== undefined) row.humidityPct = humidityPct;
  const windKmh = valueInRange(decimalOf(wind), MEASURED_RANGES.wind);
  if (windKmh !== undefined) row.windKmh = windKmh;
  const windDirectionDeg = valueInRange(decimalOf(direction), MEASURED_RANGES.direction);
  if (windDirectionDeg !== undefined) row.windDirectionDeg = windDirectionDeg;
  const gustKmh = valueInRange(decimalOf(gust), MEASURED_RANGES.wind);
  if (gustKmh !== undefined) row.gustKmh = gustKmh;
  const mm = valueInRange(decimalOf(amount), MEASURED_RANGES.precipitation);
  if (mm !== undefined) row.precipitation = { mm, periodMinutes: 10, endMs: observedAtMs };
  return row;
}

/**
 * One row for each station with a usable temperature. Throws a fixed error on every refusal named in the
 * module comment. Stations that all give no temperature are an honest `[]`.
 */
export function parseMeteoSwissCurrent(body: unknown): MeteoSwissCurrentRow[] {
  const unusable = (): Error => new Error(METEOSWISS_CURRENT_UNUSABLE_MESSAGE);
  const [headerLine = '', ...rest] = decodeMeteoSwissBytes(body).split('\n').map((line) => line.replace(/\r$/, ''));
  const header = headerLine.split(';');
  const columns = COLUMNS.map((name) => header.indexOf(name));
  if (columns.some((index, i) => index === -1 || header.lastIndexOf(COLUMNS[i]) !== index)) throw unusable();
  const lines = rest.filter((line) => line.trim() !== '');
  if (lines.length > METEOSWISS_CURRENT_MAX_ROWS) throw unusable();

  const byCode = new Map<string, string>();
  const contradictory = new Set<string>();
  const rows: MeteoSwissCurrentRow[] = [];
  let readable = 0;
  for (const line of lines) {
    const all = line.split(';');
    if (all.length !== header.length) continue;
    const cells = columns.map((index) => all[index]);
    const [code, stamp] = cells;
    if (!/^[A-Z0-9]{3}$/.test(code)) continue;
    const held = byCode.get(code);
    if (held !== undefined) {
      if (held !== line) contradictory.add(code);
      continue;
    }
    byCode.set(code, line);
    if (utcMinuteStampMs(stamp) !== undefined) readable += 1;
    const row = rowOf(cells);
    if (row !== undefined) rows.push(row);
  }
  if (readable === 0) throw unusable();
  return rows.filter((row) => !contradictory.has(row.stationId));
}

/**
 * The rows with the name, place and height of their station, for the stations of MeteoSwiss whose temperature
 * series is open. Made for each call and never stored (G7).
 */
export function joinMeteoSwissCurrent(
  rows: readonly MeteoSwissCurrentRow[],
  stations: readonly MeteoSwissStation[],
  inventory: MeteoSwissInventory
): StationReading[] {
  const byCode = new Map(stations.map((station) => [station.code, station]));
  const readings: StationReading[] = [];
  for (const row of rows) {
    const station = byCode.get(row.stationId);
    const series = inventory.get(row.stationId)?.high;
    if (station === undefined || series === undefined || series.toDay !== null) continue;
    const elevationM = valueInRange(station.elevationM, MEASURED_ELEVATION_RANGE_M);
    readings.push({
      ...row,
      name: station.name,
      latitude: station.latitude,
      longitude: station.longitude,
      ...(elevationM === undefined ? {} : { elevationM })
    });
  }
  return readings;
}
