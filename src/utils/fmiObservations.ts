/**
 * Station readings of the Finnish Meteorological Institute (open data WFS): the request parameters and
 * the choice of values. Pure, zero I/O. `FmiObservationsService` fetches; `fmiCoverage.ts` reads the answer
 * and holds the rules for refusing one; `measuredNearby.ts` owns the box, the limits, the choice and the text.
 *
 * Posture (G3, G4, G8, G56, G197, G208, G242):
 * - A box with no station is the honest `[]`. Stations that give no temperature (rain gauges, all `NaN`)
 *   are an honest `[]` too.
 * - A row with no single listed station, no present time or no readable place is passed over, whatever the
 *   counts of the reader say: the newest of the other rows decides.
 * - The newest row *with a temperature* decides, because some stations give one only on the hour. If that
 *   temperature is out of range the station gives no reading, and an older row never stands in. `NaN` is
 *   no value. The hourly amount stands on the full hour only, so it keeps its own time.
 */

import type { StationReading } from '../types/measuredStation.js';
import { parseFmiCoverage, type FmiCoverageRow, type FmiCoverageSpec } from './fmiCoverage.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_RANGES,
  measuredBox,
  valueInRange,
  windKmhFromMps
} from './measuredNearby.js';

/** Most value rows one answer may hold (96 is the most seen). A longer list throws (G8). */
export const FMI_MAX_ROWS = 2_000;
/** Largest answer body the service accepts (over 8 times the largest measured, 21 kB). */
export const FMI_MAX_RESPONSE_BYTES = 256 * 1024;
/** The window the request asks for, before the clock: seven 10-minute rows, or one hourly one. */
export const FMI_WINDOW_MS = 70 * 60 * 1000;
/** Fixed message: the answer was not a usable coverage. */
export const FMI_UNUSABLE_MESSAGE = 'Finnish station readings returned an unusable response';

const STORED_QUERY = 'fmi::observations::weather::multipointcoverage';

/** Every field that is asked for. The answer must hold these and no other, in any order. */
const FIELDS = ['t2m', 'rh', 'ws_10min', 'wg_10min', 'wd_10min', 'r_1h', 'elevation'] as const;
type Field = (typeof FIELDS)[number];

const COVERAGE: FmiCoverageSpec<Field> = {
  fields: FIELDS,
  maxRows: FMI_MAX_ROWS,
  maxBytes: FMI_MAX_RESPONSE_BYTES,
  message: FMI_UNUSABLE_MESSAGE,
  // A present time in seconds. Rows with another one are passed over.
  isTimeText: (text) => /^\d{9,11}$/.test(text)
};

/**
 * The query parameters for one point at one clock. The box is built around the 2 dp point, longitude
 * first. The window starts 70 minutes before the clock, to the whole second.
 */
export function fmiRequestParams(latitude: number, longitude: number, nowMs: number): Record<string, string | number> {
  const startMs = Math.floor(nowMs / 1000) * 1000 - FMI_WINDOW_MS;
  return {
    service: 'WFS',
    version: '2.0.0',
    request: 'getFeature',
    storedquery_id: STORED_QUERY,
    bbox: measuredBox(latitude, longitude),
    starttime: new Date(startMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    timestep: 10,
    parameters: FIELDS.join(',')
  };
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

type Row = FmiCoverageRow<Field>;

/** The newest row that passes, the first on a tie. */
function newest(rows: readonly Row[], passes: (row: Row) => boolean): Row | undefined {
  let best: Row | undefined;
  for (const row of rows) {
    if (passes(row) && (best === undefined || row.timeMs > best.timeMs)) best = row;
  }
  return best;
}

function readingOf(rows: readonly Row[]): StationReading | undefined {
  const row = newest(rows, ({ values }) => values.t2m !== undefined);
  const temperatureC = valueInRange(row?.values.t2m, MEASURED_RANGES.temperature);
  if (row === undefined || temperatureC === undefined) return undefined;
  const { stationId, name, values } = row;
  const reading: StationReading = {
    stationId,
    name,
    latitude: row.latitude,
    longitude: row.longitude,
    observedAtMs: row.timeMs,
    temperatureC
  };
  const elevationM = valueInRange(values.elevation, MEASURED_ELEVATION_RANGE_M);
  if (elevationM !== undefined) reading.elevationM = elevationM;
  const humidityPct = valueInRange(values.rh, MEASURED_RANGES.humidity);
  if (humidityPct !== undefined) reading.humidityPct = humidityPct;
  const windKmh = windKmhFromMps(values.ws_10min);
  if (windKmh !== undefined) reading.windKmh = windKmh;
  const windDirectionDeg = valueInRange(values.wd_10min, MEASURED_RANGES.direction);
  if (windDirectionDeg !== undefined) reading.windDirectionDeg = windDirectionDeg;
  const gustKmh = windKmhFromMps(values.wg_10min);
  if (gustKmh !== undefined) reading.gustKmh = gustKmh;

  const hour = newest(rows, (r) => valueInRange(r.values.r_1h, MEASURED_RANGES.precipitation) !== undefined);
  if (hour?.values.r_1h !== undefined) {
    reading.precipitation = { mm: hour.values.r_1h, periodMinutes: 60, endMs: hour.timeMs };
  }
  return reading;
}

/**
 * One reading for each station with a usable temperature, from the XML text. Throws one fixed error on
 * every refusal named in `fmiCoverage.ts`. No age is judged here: the caller has the clock.
 */
export function parseFmiReadings(body: unknown): StationReading[] {
  const { rows: all } = parseFmiCoverage(body, COVERAGE);
  const byStation = new Map<string, Row[]>();
  for (const row of all) {
    const held = byStation.get(row.stationId);
    if (held === undefined) byStation.set(row.stationId, [row]);
    else held.push(row);
  }
  const readings: StationReading[] = [];
  for (const rows of byStation.values()) {
    const reading = readingOf(rows);
    if (reading !== undefined) readings.push(reading);
  }
  return readings;
}
