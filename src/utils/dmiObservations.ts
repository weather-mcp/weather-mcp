/**
 * Station readings of the Danish Meteorological Institute (metObs v2) for Denmark, Greenland and the Faroe
 * Islands: the request parameters and the two parsers. Pure, zero I/O. `DmiObservationsService` fetches;
 * `measuredNearby.ts` owns the box, the join, the limits, the choice and the text.
 *
 * Two answers: the observations of the last hour inside a box, one GeoJSON feature for each value, with
 * the station's number and place; and the station list, which alone holds the name and the height.
 *
 * Posture (G4, G8, G56, G162, G197, G208, G242, G272):
 * - An answer is refused when it is no `FeatureCollection`, when its own `numberReturned` is above its
 *   rows, and when its rows reach the limit that was asked for: rows may then be missing.
 * - **The `next` link is no signal here,** unlike GeoMet's (G238): DMI sends it on every page, complete or
 *   not, and sends no `numberMatched`.
 * - No observation in the box is the honest `[]`, and so are stations that give no temperature. Rows of
 *   which none has a readable station, place and time are refused.
 * - The list holds history: one number up to six times, with old names, places and heights, and `status`
 *   is `Active` on all of them. Only an entry with `validTo` and `operationTo` both `null` is current. A
 *   list with no current entry is refused.
 * - DMI sends no units and no quality flag. The units are those of its own documentation: °C, %, m/s,
 *   degrees and mm.
 * - The station's newest temperature decides, and the other values count only at the same time
 *   and place. An hourly amount stands on the full hour, so it keeps its own time. A negative amount is no
 *   reading (DMI is believed to write a trace as -0.1): the line is left out, and 0 is never printed for it.
 */

import { DateTime } from 'luxon';
import type { StationInfo } from '../types/measuredStation.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_RANGES,
  isPlausiblePosition,
  isSameSite,
  measuredBox,
  uniqueStations,
  valueInRange,
  windKmhFromMps,
  type StationRow
} from './measuredNearby.js';
import { singleLineText } from './upstreamText.js';

/** Most rows one box may hold (563 around Copenhagen is the most seen). An answer that reaches it throws. */
export const DMI_MAX_ROWS = 2_000;
/** Most entries the station list may hold (1,220 seen). An answer that reaches it throws. */
export const DMI_MAX_STATIONS = 10_000;
/** Largest answer the service accepts for one box (155 kB is the largest measured). */
export const DMI_MAX_RESPONSE_BYTES = 1_572_864;
/** Largest station list the service accepts (946 kB measured). */
export const DMI_STATIONS_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
/** Fixed message: the observations were not a usable list. */
export const DMI_UNUSABLE_MESSAGE = 'Danish station readings returned an unusable response';
/** Fixed message: the station list was not usable. */
export const DMI_STATIONS_UNUSABLE_MESSAGE = 'Danish station list returned an unusable response';

/** The height that DMI writes for "not known". It is also a height that could exist. */
export const DMI_HEIGHT_FILLER = 999;

/** A full ISO 8601 stamp that names its offset. A stamp with no offset is a wall clock, not an instant (G162). */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** The query for the observations of the last hour in a box around the 2 dp point. */
export function dmiRequestParams(latitude: number, longitude: number): Record<string, string | number> {
  return { bbox: measuredBox(latitude, longitude), period: 'latest-hour', limit: DMI_MAX_ROWS };
}

/** The query for the station list. It names no place. */
export function dmiStationParams(): Record<string, string | number> {
  return { status: 'Active', limit: DMI_MAX_STATIONS };
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

export type DmiFields = Record<string, unknown>;

export function isDmiFields(value: unknown): value is DmiFields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The features of a complete page, or a throw. The rows are counted before any is read or left out. */
export function dmiFeaturesOf(body: unknown, limit: number, message: string): unknown[] {
  if (!isDmiFields(body) || body.type !== 'FeatureCollection' || !Array.isArray(body.features)) {
    throw new Error(message);
  }
  const features: unknown[] = body.features;
  const returned = body.numberReturned;
  if (features.length >= limit || (typeof returned === 'number' && returned > features.length)) {
    throw new Error(message);
  }
  return features;
}

export function dmiInstantMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !ISO_WITH_OFFSET.test(value)) return undefined;
  // Date.parse rolls 2026-02-30 into March; Luxon refuses an impossible calendar date (G272).
  if (!DateTime.fromISO(value, { setZone: true }).isValid) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

export function dmiStationIdOf(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{1,9}$/.test(value) ? value : undefined;
}

export function dmiPlaceOf(geometry: unknown): { latitude: number; longitude: number } | undefined {
  if (!isDmiFields(geometry) || geometry.type !== 'Point' || !Array.isArray(geometry.coordinates)) return undefined;
  const [longitude, latitude] = geometry.coordinates as unknown[];
  if (!isPlausiblePosition(latitude, longitude)) return undefined;
  return { latitude: latitude as number, longitude: longitude as number };
}

interface Value {
  latitude: number;
  longitude: number;
  timeMs: number;
  value: number;
}

/** One station's values by parameter name. */
type Station = Map<string, Value[]>;

/** The newest value that passes, the first on a tie. */
function newest(values: readonly Value[] | undefined, passes: (value: number) => boolean): Value | undefined {
  let best: Value | undefined;
  for (const entry of values ?? []) {
    if (passes(entry.value) && (best === undefined || entry.timeMs > best.timeMs)) best = entry;
  }
  return best;
}

function rowOf(stationId: string, station: Station): StationRow | undefined {
  const temperature = newest(station.get('temp_dry'), () => true);
  const temperatureC = valueInRange(temperature?.value, MEASURED_RANGES.temperature);
  if (temperature === undefined || temperatureC === undefined) return undefined;
  // One number can stand at two places, so a value from another place than the temperature is not used.
  const here = (parameter: string): Value[] | undefined =>
    station.get(parameter)?.filter((entry) => isSameSite(entry, temperature));
  const sameTime = (parameter: string): number | undefined =>
    here(parameter)?.find((entry) => entry.timeMs === temperature.timeMs)?.value;

  const row: StationRow = {
    stationId,
    latitude: temperature.latitude,
    longitude: temperature.longitude,
    observedAtMs: temperature.timeMs,
    temperatureC
  };
  const humidityPct = valueInRange(sameTime('humidity'), MEASURED_RANGES.humidity);
  if (humidityPct !== undefined) row.humidityPct = humidityPct;
  const windKmh = windKmhFromMps(sameTime('wind_speed'));
  if (windKmh !== undefined) row.windKmh = windKmh;
  const windDirectionDeg = valueInRange(sameTime('wind_dir'), MEASURED_RANGES.direction);
  if (windDirectionDeg !== undefined) row.windDirectionDeg = windDirectionDeg;
  const gustKmh = windKmhFromMps(sameTime('wind_max'));
  if (gustKmh !== undefined) row.gustKmh = gustKmh;

  const hour = newest(
    here('precip_past1h'),
    (mm) => valueInRange(mm, MEASURED_RANGES.precipitation) !== undefined
  );
  if (hour !== undefined) row.precipitation = { mm: hour.value, periodMinutes: 60, endMs: hour.timeMs };
  return row;
}

/**
 * One row for each station with a usable temperature. Throws a fixed error on every refusal named in the
 * module comment. No age is judged here: the caller has the clock.
 */
export function parseDmiRows(body: unknown): StationRow[] {
  const features = dmiFeaturesOf(body, DMI_MAX_ROWS, DMI_UNUSABLE_MESSAGE);
  const stations = new Map<string, Station>();
  let readable = 0;
  for (const feature of features) {
    if (!isDmiFields(feature) || !isDmiFields(feature.properties)) continue;
    const { stationId: id, parameterId, value, observed } = feature.properties;
    const stationId = dmiStationIdOf(id);
    const place = dmiPlaceOf(feature.geometry);
    const timeMs = dmiInstantMs(observed);
    if (stationId === undefined || place === undefined || timeMs === undefined) continue;
    if (typeof parameterId !== 'string') continue;
    readable += 1;
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    let station = stations.get(stationId);
    if (station === undefined) stations.set(stationId, (station = new Map()));
    const held = station.get(parameterId);
    const entry = { ...place, timeMs, value };
    if (held === undefined) station.set(parameterId, [entry]);
    else held.push(entry);
  }
  if (features.length > 0 && readable === 0) throw new Error(DMI_UNUSABLE_MESSAGE);

  const rows: StationRow[] = [];
  for (const [stationId, station] of stations) {
    const row = rowOf(stationId, station);
    if (row !== undefined) rows.push(row);
  }
  return rows;
}

/** A current entry of the list: neither its own validity nor the station's operation has an end. */
function currentStation(feature: unknown): StationInfo | undefined {
  if (!isDmiFields(feature) || !isDmiFields(feature.properties)) return undefined;
  const { stationId: id, name: rawName, stationHeight, validFrom, validTo, operationTo } = feature.properties;
  if (validTo !== null || operationTo !== null) return undefined;
  const stationId = dmiStationIdOf(id);
  const name = singleLineText(rawName);
  const place = dmiPlaceOf(feature.geometry);
  const validFromMs = dmiInstantMs(validFrom);
  if (stationId === undefined || name === undefined || place === undefined || validFromMs === undefined) {
    return undefined;
  }
  const elevationM = valueInRange(stationHeight, MEASURED_ELEVATION_RANGE_M);
  return {
    stationId,
    name,
    ...place,
    ...(elevationM === undefined || elevationM === DMI_HEIGHT_FILLER ? {} : { elevationM }),
    validFromMs
  };
}

/** The current stations of the list. Throws a fixed error on every refusal named in the module comment. */
export function parseDmiStations(body: unknown): StationInfo[] {
  const stations: StationInfo[] = [];
  for (const feature of dmiFeaturesOf(body, DMI_MAX_STATIONS, DMI_STATIONS_UNUSABLE_MESSAGE)) {
    const station = currentStation(feature);
    if (station !== undefined) stations.push(station);
  }
  // The test comes after the contradictions are out: a list with nothing left is not cached as an empty one.
  const unique = uniqueStations(stations);
  if (unique.length === 0) throw new Error(DMI_STATIONS_UNUSABLE_MESSAGE);
  return unique;
}
