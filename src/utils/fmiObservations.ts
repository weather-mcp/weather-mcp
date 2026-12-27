/**
 * Station readings of the Finnish Meteorological Institute (open data WFS): the request parameters and
 * the parser. Pure, zero I/O. `FmiObservationsService` fetches; `measuredNearby.ts` owns the box, the
 * limits, the choice and the text.
 *
 * One answer holds one coverage: a list of station points, a list of positions (`lat lon unixtime`), a
 * list of value rows and the names of the fields in their order.
 *
 * Posture (G3, G4, G8, G56, G197, G208, G242):
 * - The two lists carry no key between them, so they are joined by their order. An answer with a
 *   different number of positions and value rows is refused, and so are more than `FMI_MAX_ROWS` rows,
 *   `numberMatched` or `numberReturned` above the members sent, more than one member, and a field that
 *   is missing, repeated or not one that was asked for.
 * - A box with no station is an HTTP 200 answer with no member and `numberMatched="0"`: the honest `[]`.
 *   Stations that give no temperature (rain gauges, all `NaN`) are an honest `[]` too. A row list in
 *   which no row has a readable station, place and time is refused.
 * - FMI sends no units and no quality flag. The units are those of its own parameter list: °C, %, m/s,
 *   degrees, mm and m.
 * - A row belongs to the station with the same latitude and longitude text. A place that two stations
 *   share drops both.
 * - The newest row *with a temperature* decides, because some stations give one only on the hour. If that
 *   temperature is out of range the station gives no reading, and an older row never stands in. `NaN` is
 *   no value. The hourly amount stands on the full hour only, so it keeps its own time.
 * - `parseXml` is the guarded parser of the alert feeds (size, DOCTYPE, well-formed, one root). Its own
 *   error texts never leave this module.
 */

import type { StationReading } from '../types/measuredStation.js';
import { parseXml } from './capParse.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_RANGES,
  isPlausiblePosition,
  measuredBox,
  valueInRange,
  windKmhFromMps
} from './measuredNearby.js';
import { singleLineText } from './upstreamText.js';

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

type Node = Record<string, unknown>;

function unusable(): Error {
  return new Error(FMI_UNUSABLE_MESSAGE);
}

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The node at a path of element names, or `undefined`. A repeated element on the way is no single node. */
function nodeAt(root: unknown, ...path: string[]): unknown {
  let node: unknown = root;
  for (const name of path) {
    if (!isNode(node)) return undefined;
    node = node[name];
  }
  return node;
}

/** The parser gives one child as an object and several as an array. */
function asList(value: unknown): unknown[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function countOf(value: unknown): number | undefined {
  return typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : undefined;
}

/** A plain decimal number, else `undefined`: `NaN` is how FMI writes "no value". */
function decimal(text: string): number | undefined {
  return /^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/.test(text) ? Number(text) : undefined;
}

/** The whitespace-separated words of a text list. */
function wordsOf(value: unknown): string[] {
  if (typeof value !== 'string') throw unusable();
  return value.split(/\s+/).filter((word) => word !== '');
}

interface Site {
  stationId: string;
  name: string;
}

/** The stations by the text of their place. A place that two stations share is left out. */
function sitesByPlace(points: unknown): Map<string, Site> {
  const sites = new Map<string, Site>();
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const member of asList(points)) {
    for (const point of asList(nodeAt(member, 'Point'))) {
      const pos = nodeAt(point, 'pos');
      if (typeof pos !== 'string') continue;
      const place = pos.trim().split(/\s+/).join(' ');
      if (seen.has(place)) shared.add(place);
      seen.add(place);
      const id = nodeAt(point, '@_id');
      const stationId = typeof id === 'string' ? /^point-(\d+)$/.exec(id)?.[1] : undefined;
      const name = singleLineText(nodeAt(point, 'name'));
      if (stationId !== undefined && name !== undefined) sites.set(place, { stationId, name });
    }
  }
  for (const place of shared) sites.delete(place);
  return sites;
}

/** The fields in the order of the value rows. Exactly the ones asked for, each once. */
function fieldOrder(fields: unknown): Field[] {
  const names = asList(fields).map((field) => nodeAt(field, '@_name'));
  const order = names.filter((name): name is Field => FIELDS.some((known) => known === name));
  if (names.length !== FIELDS.length || new Set(order).size !== FIELDS.length) throw unusable();
  return order;
}

interface Row {
  site: Site;
  latitude: number;
  longitude: number;
  timeMs: number;
  values: Partial<Record<Field, number>>;
}

function readRows(coverage: unknown, sites: ReadonlyMap<string, Site>): Row[] {
  const order = fieldOrder(nodeAt(coverage, 'rangeType', 'DataRecord', 'field'));
  const positions = wordsOf(nodeAt(coverage, 'domainSet', 'SimpleMultiPoint', 'positions'));
  const values = wordsOf(nodeAt(coverage, 'rangeSet', 'DataBlock', 'doubleOrNilReasonTupleList'));
  const count = positions.length / 3;
  // The two lists are joined by order alone, so any difference in length makes every row doubtful.
  if (count === 0 || !Number.isInteger(count) || values.length !== count * order.length) throw unusable();
  if (count > FMI_MAX_ROWS) throw unusable();

  const rows: Row[] = [];
  for (let i = 0; i < count; i++) {
    const [latText, lonText, timeText] = positions.slice(i * 3, i * 3 + 3);
    const site = sites.get(`${latText} ${lonText}`);
    const latitude = decimal(latText);
    const longitude = decimal(lonText);
    if (site === undefined || latitude === undefined || longitude === undefined) continue;
    if (!isPlausiblePosition(latitude, longitude) || !/^\d{9,11}$/.test(timeText)) continue;
    const row: Row = { site, latitude, longitude, timeMs: Number(timeText) * 1000, values: {} };
    order.forEach((field, column) => {
      const value = decimal(values[i * order.length + column]);
      if (value !== undefined) row.values[field] = value;
    });
    rows.push(row);
  }
  if (rows.length === 0) throw unusable();
  return rows;
}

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
  const { site, values } = row;
  const reading: StationReading = {
    stationId: site.stationId,
    name: site.name,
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
 * every refusal named in the module comment. No age is judged here: the caller has the clock.
 */
export function parseFmiReadings(body: unknown): StationReading[] {
  if (typeof body !== 'string') throw unusable();
  let collection: unknown;
  try {
    collection = nodeAt(parseXml(body, FMI_MAX_RESPONSE_BYTES), 'FeatureCollection');
  } catch {
    throw unusable();
  }
  if (!isNode(collection)) throw unusable();
  const members = asList(collection.member);
  const matched = countOf(collection['@_numberMatched']);
  const returned = countOf(collection['@_numberReturned']);
  if (matched === undefined || matched > members.length || members.length > 1) throw unusable();
  if (returned !== undefined && returned > members.length) throw unusable();
  if (members.length === 0) return [];

  const observation = nodeAt(members[0], 'GridSeriesObservation');
  const sites = sitesByPlace(
    nodeAt(observation, 'featureOfInterest', 'SF_SpatialSamplingFeature', 'shape', 'MultiPoint', 'pointMember')
  );
  const byStation = new Map<string, Row[]>();
  for (const row of readRows(nodeAt(observation, 'result', 'MultiPointCoverage'), sites)) {
    const held = byStation.get(row.site.stationId);
    if (held === undefined) byStation.set(row.site.stationId, [row]);
    else held.push(row);
  }
  const readings: StationReading[] = [];
  for (const rows of byStation.values()) {
    const reading = readingOf(rows);
    if (reading !== undefined) readings.push(reading);
  }
  return readings;
}
