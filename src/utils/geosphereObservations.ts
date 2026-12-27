/**
 * Station readings of GeoSphere Austria (data hub, `tawes-v1-10min`): the request parameters and the two
 * parsers. Pure, zero I/O. `GeosphereObservationsService` fetches; `measuredNearby.ts` owns the join, the
 * limits, the choice and the text.
 *
 * Two answers: the station list, which alone holds the name and the height, and the newest values of all
 * active stations in one national answer.
 *
 * Posture (G4, G8, G56, G162, G197, G242, G272):
 * - **The answer is padded.** `timestamps` holds the newest time of every station, and each value array
 *   is `null` except at the station's own time. One recorded answer held five times, one of them 11 days
 *   old. So the index of the station's newest temperature decides, by its parsed time and not by its
 *   position; that time is the age, and every other value comes from the same index. The last element
 *   says nothing about a late station, and a value without its own time would show an old one as now.
 * - The stamps have no seconds (`2026-12-27T02:00+00:00`). The offset is required. An answer with a stamp
 *   that cannot be read is refused, because an older value could stand in for the one at that stamp.
 * - Refused too: no `FeatureCollection`, more than `GEOSPHERE_MAX_TIMES` stamps, more than
 *   `GEOSPHERE_MAX_STATIONS` stations, a value array that is not as long as the stamps, and an answer in
 *   which no station has a readable number, place and temperature slot. An empty answer is one of those:
 *   the request names every active station. Stations that all give no temperature are an honest `[]`.
 * - GeoSphere sends the unit beside each value. A unit that is not the known one drops that value (G242).
 * - A station number that stands in more than one feature is left out: nothing says which one holds.
 * - A list with no active station is refused, and so is one in which every number contradicts itself.
 */

import { DateTime } from 'luxon';
import type { StationInfo } from '../types/measuredStation.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_RANGES,
  isPlausiblePosition,
  uniqueStations,
  valueInRange,
  windKmhFromMps,
  type StationRow
} from './measuredNearby.js';
import { singleLineText } from './upstreamText.js';

/** Most stations either answer may hold (288 listed, 284 answered). */
export const GEOSPHERE_MAX_STATIONS = 500;
/** Most distinct times one answer may hold (5 seen). */
export const GEOSPHERE_MAX_TIMES = 48;
/** Largest answer the service accepts for the readings of all stations (179 kB measured). */
export const GEOSPHERE_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Largest station list the service accepts (87 kB measured). */
export const GEOSPHERE_STATIONS_MAX_RESPONSE_BYTES = 1024 * 1024;
/** Fixed message: the readings were not usable. */
export const GEOSPHERE_UNUSABLE_MESSAGE = 'Austrian station readings returned an unusable response';
/** Fixed message: the station list was not usable. */
export const GEOSPHERE_STATIONS_UNUSABLE_MESSAGE = 'Austrian station list returned an unusable response';

/** The values asked for, each with the unit that GeoSphere sends beside it. */
const UNITS = {
  TL: '°C',
  RF: '%',
  FF: 'm/s',
  DD: '°',
  FFX: 'm/s',
  RR: 'mm'
} as const;
type Parameter = keyof typeof UNITS;
const PARAMETERS = Object.keys(UNITS) as Parameter[];

/** `2026-12-27T02:00+00:00`: seconds are optional, the offset is not (G162). */
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/;

/** The query for the newest values of the named stations. It holds no coordinate. */
export function geosphereRequestParams(stationIds: readonly string[]): Record<string, string> {
  return { parameters: PARAMETERS.join(','), station_ids: [...stationIds].sort().join(',') };
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Up to nine digits: 19 of the 285 active stations have seven. */
function stationIdOf(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{1,9}$/.test(value) ? value : undefined;
}

function instantMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !STAMP.test(value)) return undefined;
  // Date.parse rolls 2026-02-30 into March; Luxon refuses an impossible calendar date (G272).
  if (!DateTime.fromISO(value, { setZone: true }).isValid) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** The active stations of the list. Throws a fixed error on every refusal named in the module comment. */
export function parseGeosphereStations(body: unknown): StationInfo[] {
  const unusable = (): Error => new Error(GEOSPHERE_STATIONS_UNUSABLE_MESSAGE);
  if (!isFields(body) || !Array.isArray(body.stations)) throw unusable();
  const entries: unknown[] = body.stations;
  if (entries.length > GEOSPHERE_MAX_STATIONS) throw unusable();
  const stations: StationInfo[] = [];
  for (const entry of entries) {
    if (!isFields(entry) || entry.is_active !== true) continue;
    const stationId = stationIdOf(entry.id);
    const name = singleLineText(entry.name);
    if (stationId === undefined || name === undefined || !isPlausiblePosition(entry.lat, entry.lon)) continue;
    const elevationM = valueInRange(entry.altitude, MEASURED_ELEVATION_RANGE_M);
    stations.push({
      stationId,
      name,
      latitude: entry.lat as number,
      longitude: entry.lon as number,
      ...(elevationM === undefined ? {} : { elevationM })
    });
  }
  // The test comes after the contradictions are out: a list with nothing left would be cached, and the request
  // for the readings would name no station.
  const unique = uniqueStations(stations);
  if (unique.length === 0) throw unusable();
  return unique;
}

/** The values of one parameter, aligned with the stamps. An array of another length throws. */
function seriesOf(parameters: Fields, name: Parameter, times: number): unknown[] | undefined {
  const slot = parameters[name];
  if (!isFields(slot) || !Array.isArray(slot.data)) return undefined;
  const data: unknown[] = slot.data;
  if (data.length !== times) throw new Error(GEOSPHERE_UNUSABLE_MESSAGE);
  return slot.unit === UNITS[name] ? data : data.map(() => null);
}

/** The index of the newest number, by the time of its stamp. */
function newestIndex(series: readonly unknown[], times: readonly number[]): number | undefined {
  let best: number | undefined;
  series.forEach((value, index) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    if (best === undefined || times[index] > times[best]) best = index;
  });
  return best;
}

type SeriesSet = Partial<Record<Parameter, unknown[]>>;

function rowOf(
  stationId: string,
  latitude: number,
  longitude: number,
  series: SeriesSet,
  times: readonly number[]
): StationRow | undefined {
  const index = newestIndex(series.TL ?? [], times);
  if (index === undefined) return undefined;
  const at = (name: Parameter): unknown => series[name]?.[index];
  const temperatureC = valueInRange(at('TL'), MEASURED_RANGES.temperature);
  if (temperatureC === undefined) return undefined;
  const observedAtMs = times[index];

  const row: StationRow = { stationId, latitude, longitude, observedAtMs, temperatureC };
  const humidityPct = valueInRange(at('RF'), MEASURED_RANGES.humidity);
  if (humidityPct !== undefined) row.humidityPct = humidityPct;
  const windKmh = windKmhFromMps(at('FF'));
  if (windKmh !== undefined) row.windKmh = windKmh;
  const windDirectionDeg = valueInRange(at('DD'), MEASURED_RANGES.direction);
  if (windDirectionDeg !== undefined) row.windDirectionDeg = windDirectionDeg;
  const gustKmh = windKmhFromMps(at('FFX'));
  if (gustKmh !== undefined) row.gustKmh = gustKmh;
  const mm = valueInRange(at('RR'), MEASURED_RANGES.precipitation);
  if (mm !== undefined) row.precipitation = { mm, periodMinutes: 10, endMs: observedAtMs };
  return row;
}

/**
 * One row for each station with a usable temperature, each with its own time. Throws a fixed error on every
 * refusal named in the module comment. No age is judged here: the caller has the clock.
 */
export function parseGeosphereRows(body: unknown): StationRow[] {
  const unusable = (): Error => new Error(GEOSPHERE_UNUSABLE_MESSAGE);
  if (!isFields(body) || body.type !== 'FeatureCollection') throw unusable();
  if (!Array.isArray(body.features) || !Array.isArray(body.timestamps)) throw unusable();
  const features: unknown[] = body.features;
  const stamps: unknown[] = body.timestamps;
  if (features.length > GEOSPHERE_MAX_STATIONS || stamps.length > GEOSPHERE_MAX_TIMES) throw unusable();
  const times: number[] = [];
  for (const stamp of stamps) {
    const ms = instantMs(stamp);
    if (ms === undefined) throw unusable();
    times.push(ms);
  }

  const rows: StationRow[] = [];
  const seen = new Set<string>();
  const repeated = new Set<string>();
  let readable = 0;
  for (const feature of features) {
    if (!isFields(feature) || !isFields(feature.properties)) continue;
    const { station, parameters } = feature.properties;
    const stationId = stationIdOf(station);
    if (stationId === undefined) continue;
    if (seen.has(stationId)) repeated.add(stationId);
    seen.add(stationId);
    if (!isFields(feature.geometry)) continue;
    const { type, coordinates } = feature.geometry;
    if (type !== 'Point' || !Array.isArray(coordinates) || !isFields(parameters)) continue;
    const [longitude, latitude] = coordinates as unknown[];
    if (!isPlausiblePosition(latitude, longitude)) continue;
    const series: SeriesSet = {};
    for (const name of PARAMETERS) series[name] = seriesOf(parameters, name, times.length);
    if (series.TL === undefined || times.length === 0) continue;
    readable += 1;
    const row = rowOf(stationId, latitude as number, longitude as number, series, times);
    if (row !== undefined) rows.push(row);
  }
  if (readable === 0) throw unusable();
  return rows.filter((row) => !repeated.has(row.stationId));
}
