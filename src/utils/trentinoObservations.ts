/**
 * The station values of the Autonomous Province of Trento (Meteotrentino): the parsers of `getListOfMeteoStations` and of
 * `getLastDataOfMeteoStation`, the series of one station since the midnight before today. Pure, zero I/O.
 * `TrentinoObservationsService` fetches; `measuredNearby.ts` owns the limits, the choice and the text.
 *
 * Posture (G7, G8, G197, G272, G408):
 * - **A stamp carries its offset**, `2026-12-31T20:45:00+01`, and is read by it. Seen in winter only. A service that wrote
 *   `+01` beside summer time would give times an hour ahead of the clock, which are no reading, never a wrong age.
 * - Temperature and humidity only. The values are "aggregated by 15 minutes" and nothing says how for the wind (`wind10m`
 *   can be a height or a period), and a sum of 15 minutes is no period that the section can name.
 * - The newest temperature decides, alone, and an unusable one is no reading (`newestSample`). The humidity needs its time.
 * - **An unknown number, a snow field and a silent station get the same answer**: a document with empty lists. That is
 *   "no reading", so the next station is tried. The document does not name its station, so nothing here can test it.
 * - The list holds closed stations too, with an `enddate`. Only an entry with an empty one counts.
 */

import type { StationInfo, StationReading } from '../types/measuredStation.js';
import { parseXml } from './capParse.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_MAX_AGE_MS,
  MEASURED_RANGES,
  decimalOf,
  isCurrent,
  isPlausiblePosition,
  newestSample,
  uniqueStations,
  utcMinuteStampMs,
  valueInRange,
  type StationSample,
  type ValueRange
} from './measuredNearby.js';

/** Largest station list the service accepts, unpacked (78 kB measured). */
export const TRENTINO_LIST_MAX_RESPONSE_BYTES = 1024 * 1024;
/** Largest answer for one station the service accepts, unpacked (149 kB measured, at most about 160 at midnight). */
export const TRENTINO_STATION_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** The most entries accepted in the list or in one series: 207 and 180 were seen. */
export const TRENTINO_MAX_ENTRIES = 2_000;
/** Fewer open stations than this are no list of the province: 112 were seen on 2026-12-31. A project limit. */
export const TRENTINO_MIN_STATIONS = 60;
/** With fewer the list may lack some, so it is held for minutes only. A project limit. */
export const TRENTINO_WHOLE_LIST_STATIONS = 105;
/** Most stations whose values are asked for. */
export const TRENTINO_MAX_STATIONS_TRIED = 2;

/** Fixed message: the station list was not usable. */
export const TRENTINO_LIST_UNUSABLE_MESSAGE = 'Trentino station list returned an unusable response';
/** Fixed message: the values of a station were not usable. */
export const TRENTINO_STATION_UNUSABLE_MESSAGE = 'Trentino station readings returned an unusable response';

const HOUR_MS = 3_600_000;

/** The newest values of one station. Without a temperature it has no reading. */
export type TrentinoValues = { observedAtMs: number; temperatureC: number; humidityPct?: number } | { temperatureC?: undefined };

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A station number. It goes into a URL, so nothing else is ever asked for (G5). */
export function isTrentinoStationId(id: unknown): id is string {
  return typeof id === 'string' && /^T\d{4}$/.test(id);
}

/** The root element of a document, or a fixed error. An empty one is `''` in the tree, so it is refused too. */
function rootOf(body: unknown, name: string, maxBytes: number, message: string): Node {
  // `parseXml` joins the pieces of a value that CDATA splits, so a damaged `3 8` would read 38. No answer has any.
  if (typeof body !== 'string' || body.includes('<![CDATA[')) throw new Error(message);
  let document: unknown;
  try {
    document = parseXml(body, maxBytes);
  } catch {
    // Its texts speak of an alert feed.
    throw new Error(message);
  }
  const root = isNode(document) ? document[name] : undefined;
  if (!isNode(root)) throw new Error(message);
  return root;
}

/** The children of one name: one is an object, several are an array, none is absent. */
function entriesOf(value: unknown, message: string): Node[] {
  const entries: unknown[] = Array.isArray(value) ? value : [value];
  if (entries.length > TRENTINO_MAX_ENTRIES) throw new Error(message);
  return entries.filter(isNode);
}

/** The open stations: number, name, place and height, never a reading. Throws a fixed error when they are too few. */
export function parseTrentinoStations(body: unknown): StationInfo[] {
  const message = TRENTINO_LIST_UNUSABLE_MESSAGE;
  const root = rootOf(body, 'ArrayOfPointOfMeasureInfo', TRENTINO_LIST_MAX_RESPONSE_BYTES, message);
  const stations: StationInfo[] = [];
  for (const { code: stationId, name, latitude: lat, longitude: lon, elevation, enddate } of entriesOf(root.pointOfMeasureInfo, message)) {
    const latitude = decimalOf(lat);
    const longitude = decimalOf(lon);
    if (!isTrentinoStationId(stationId) || typeof name !== 'string' || name === '' || enddate !== '') continue;
    if (latitude === undefined || longitude === undefined || !isPlausiblePosition(latitude, longitude)) continue;
    const elevationM = valueInRange(decimalOf(elevation), MEASURED_ELEVATION_RANGE_M);
    stations.push({ stationId, name, latitude, longitude, ...(elevationM === undefined ? {} : { elevationM }) });
  }
  const unique = uniqueStations(stations);
  if (unique.length < TRENTINO_MIN_STATIONS) throw new Error(message);
  return unique;
}

const STAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):00\+0([12])$/;

/** The instant of a stamp such as `2026-12-31T20:45:00+01`, or `undefined` for another form or a time that does not exist. */
export function trentinoStampMs(text: unknown): number | undefined {
  const match = typeof text === 'string' ? STAMP.exec(text) : null;
  if (match === null) return undefined;
  const clockMs = utcMinuteStampMs(match.slice(1, 6).join(''));
  return clockMs === undefined ? undefined : clockMs - Number(match[6]) * HOUR_MS;
}

/** The newest value of the series `<listName><entryName>…`, in the one unit that is read. */
function newestOf(
  root: Node,
  listName: string,
  entryName: string,
  unit: string,
  range: ValueRange
): { atMs: number; value: number } | undefined {
  const list = root[listName];
  if (!isNode(list)) return undefined;
  const samples = entriesOf(list[entryName], TRENTINO_STATION_UNUSABLE_MESSAGE).map(
    (entry): StationSample => ({
      atMs: trentinoStampMs(entry.date),
      value: entry['@_UM'] === unit ? valueInRange(decimalOf(entry.value), range) : undefined
    })
  );
  return newestSample(samples);
}

/** The newest values of one station. Throws a fixed error when the body is not the document. */
export function parseTrentinoValues(body: unknown): TrentinoValues {
  const message = TRENTINO_STATION_UNUSABLE_MESSAGE;
  const root = rootOf(body, 'lastData', TRENTINO_STATION_MAX_RESPONSE_BYTES, message);
  if (!('temperature_list' in root)) throw new Error(message);
  const temperature = newestOf(root, 'temperature_list', 'air_temperature', '°C', MEASURED_RANGES.temperature);
  if (temperature === undefined) return {};
  const humidity = newestOf(root, 'relative_humidity_list', 'relative_humidity', '%', MEASURED_RANGES.humidity);
  return {
    observedAtMs: temperature.atMs,
    temperatureC: temperature.value,
    ...(humidity?.atMs === temperature.atMs ? { humidityPct: humidity.value } : {})
  };
}

/** One station's reading, or `undefined` when it has no temperature or its time cannot be shown at `nowMs`. */
export function trentinoReading(station: StationInfo, values: TrentinoValues, nowMs: number): StationReading | undefined {
  if (values.temperatureC === undefined || !isCurrent(values.observedAtMs, nowMs, MEASURED_MAX_AGE_MS)) return undefined;
  return { ...station, ...values };
}
