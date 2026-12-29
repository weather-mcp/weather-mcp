/**
 * The river and lake gauges of the Swiss Federal Office for the Environment (FOEN / BAFU) on its data platform: the two
 * GraphQL queries and the two parsers. Pure, zero I/O. `FoenRiversService` fetches; `nationalGauges.ts` owns the limits
 * of a reading, the choice and the text.
 *
 * Posture (G4, G8, G47, G197, G242, G336):
 * - **Only the table of 10-minute means is read.** The table `data_live` is an hour newer but names no unit, and it gives
 *   the discharge of small streams in litres: 752 for a canal beside 665 for the Rhine.
 * - The unit is read from each row, and only the known ones count. So does the name of the series.
 * - A GraphQL answer can be HTTP 200 with `errors`: a failure, never "empty".
 * - 10,000 rows is the most the platform gives, so an answer with as many may be cut and is refused.
 * - The values are asked for by station number, because a national read took 6 to 10 seconds (2026-12-29). An answer with a
 *   number that was not asked for is refused. No rows at all is honest: a listed station need not measure.
 * - A row with a readable station and no usable value stays as "no value" at its time, so that no older one replaces it.
 */

import {
  NATIONAL_GAUGE_MAX_AGE_MS,
  NATIONAL_GAUGE_SPAN_MS,
  isInNationalBox,
  type NationalReadings,
  type NationalRow,
  type NationalStation
} from './nationalGauges.js';
import { singleLineText } from './upstreamText.js';

/** Largest station list the service accepts (about 230 kB expected). */
export const FOEN_LIST_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Largest answer with values the service accepts (93 kB measured for 12 stations). */
export const FOEN_READINGS_MAX_RESPONSE_BYTES = 1024 * 1024;
/** Most rows of the station list (1,341 seen, those out of service included). More is refused, never trimmed (G8). */
export const FOEN_MAX_STATIONS = 5_000;
/** Fewest stations in service of a usable list (project limit; 253 seen). */
export const FOEN_MIN_STATIONS = 100;
/** A list with fewer stations is not held for hours: some can be missing (project limit; 253 seen). */
export const FOEN_WHOLE_LIST_STATIONS = 240;
/** The platform's row limit. An answer with as many rows may be cut. */
export const FOEN_ROW_LIMIT = 10_000;
/** How far back values are asked for: the oldest reading shown, with the hour before it. The newest was up to 2 hours old. */
export const FOEN_WINDOW_MS = NATIONAL_GAUGE_MAX_AGE_MS + NATIONAL_GAUGE_SPAN_MS;

/** Fixed message: the station list was not usable. */
export const FOEN_LIST_UNUSABLE_MESSAGE = 'Swiss river station list returned an unusable response';
/** Fixed message: the values were not usable. */
export const FOEN_READINGS_UNUSABLE_MESSAGE = 'Swiss river readings returned an unusable response';

const IN_SERVICE = 'Aufgebaut';
const TEN_MINUTE_MEAN = '10MinMittel';
/** The series that are read, with the units that count: metres above sea level, and both spellings of m³/s. */
const SERIES: ReadonlyMap<unknown, { readonly quantity: 'level' | 'flow'; readonly units: readonly unknown[] }> = new Map([
  ['W', { quantity: 'level' as const, units: ['m \u00fc.M.'] }],
  ['Q', { quantity: 'flow' as const, units: ['m3/s', 'm\u00b3/s'] }]
]);
const STATION_ID = /^\d{4}$/;
/**
 * The names that FOEN gives to lakes: `Zürichsee`, `Bodensee (Untersee)`, `Lac Léman`, `Lago Maggiore`. The list has no
 * field for the kind of water. On the 1,341 rows of 2026-12-28 no such station had a discharge, and FOEN's map called
 * every one of them that it shows a lake and no other one. A lake with another name (`Lej`, `Weiher`) is only not known.
 */
const LAKE_NAME = /^(?:Lac|Lago) |see(?: \([^()]*\))?$/i;
const UTC_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/** A place is readable this far outside the box, in degrees. */
const PLACE_MARGIN_DEG = 0.5;

/** A station number of the list. It goes into a query and a key, so nothing else is ever asked for (G5). */
export function isFoenStationId(id: unknown): id is string {
  return typeof id === 'string' && STATION_ID.test(id);
}

/** The query for the station list of the country. */
export const FOEN_STATIONS_QUERY =
  '{water{observations{stations(limit:10000){no name riverName latitude longitude status}}}}';

/** The query for the values of these stations in the time up to `nowMs`. Every number has passed `isFoenStationId`. */
export function foenReadingsQuery(ids: readonly string[], nowMs: number): string {
  const from = `${new Date(nowMs - FOEN_WINDOW_MS).toISOString().slice(0, 19)}Z`;
  return (
    `{water{observations{data_10min_mean(where:{timestamp:{_gte:"${from}"},parameterName:{_in:["W","Q"]},` +
    `station:{no:{_in:${JSON.stringify(ids)}}}},limit:${FOEN_ROW_LIMIT}){parameterName tsName unitSymbol timestamp value station{no}}}}}`
  );
}

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The rows of one table of a GraphQL answer, or the fixed error. */
function rowsOf(body: unknown, table: string, message: string): unknown[] {
  const errors = isNode(body) ? body.errors : undefined;
  const isClean = errors === undefined || errors === null || (Array.isArray(errors) && errors.length === 0);
  const data = isNode(body) && isClean ? body.data : undefined;
  const water = isNode(data) ? data.water : undefined;
  const observations = isNode(water) ? water.observations : undefined;
  const rows = isNode(observations) ? observations[table] : undefined;
  if (!Array.isArray(rows)) throw new Error(message);
  return rows;
}

/**
 * The stations in service: number, name, water, place, and `isLake` where the name of the water says so. Throws the fixed
 * error on a wrong body, on more than `FOEN_MAX_STATIONS` rows and on fewer than `FOEN_MIN_STATIONS` readable stations in
 * service. A row that cannot be read is skipped. When two rows of one number differ, that station is dropped.
 */
export function parseFoenStations(body: unknown): NationalStation[] {
  const rows = rowsOf(body, 'stations', FOEN_LIST_UNUSABLE_MESSAGE);
  if (rows.length > FOEN_MAX_STATIONS) throw new Error(FOEN_LIST_UNUSABLE_MESSAGE);

  const byId = new Map<string, NationalStation>();
  const inConflict = new Set<string>();
  for (const row of rows) {
    if (!isNode(row) || row.status !== IN_SERVICE || !isFoenStationId(row.no)) continue;
    const id = row.no;
    const name = singleLineText(row.name);
    const latitude = finiteNumber(row.latitude);
    const longitude = finiteNumber(row.longitude);
    if (name === undefined || latitude === null || longitude === null) continue;
    if (!isInNationalBox('ch', latitude, longitude, PLACE_MARGIN_DEG)) continue;
    const water = singleLineText(row.riverName) ?? null;
    const isLake = water !== null && LAKE_NAME.test(water);
    const station: NationalStation = { id, name, water, ...(isLake && { isLake }), latitude, longitude };
    const held = byId.get(id);
    if (held === undefined) byId.set(id, station);
    else if (JSON.stringify(held) !== JSON.stringify(station)) inConflict.add(id);
  }
  const stations = [...byId.values()].filter(({ id }) => !inConflict.has(id));
  if (stations.length < FOEN_MIN_STATIONS) throw new Error(FOEN_LIST_UNUSABLE_MESSAGE);
  return stations;
}

/** The instant of `YYYY-MM-DDTHH:MM:SSZ`, or null. A stamp that does not print back the same is no instant (G272). */
function instantMs(stamp: unknown): number | null {
  if (typeof stamp !== 'string' || !UTC_SECOND.test(stamp)) return null;
  const ms = Date.parse(stamp);
  return Number.isFinite(ms) && new Date(ms).toISOString() === stamp.replace('Z', '.000Z') ? ms : null;
}

/**
 * The levels and discharges by station number, as raw rows. Throws the fixed error on a wrong body, on
 * `FOEN_ROW_LIMIT` rows or more, on a station number that is not one of `ids`, and on a table with rows of which none has
 * a station, a series and a time that can be read: that is a changed format, not quiet stations. No rows at all, and rows
 * with no usable value, are honest answers.
 */
export function parseFoenReadings(body: unknown, ids: readonly string[]): NationalReadings {
  const rows = rowsOf(body, 'data_10min_mean', FOEN_READINGS_UNUSABLE_MESSAGE);
  if (rows.length >= FOEN_ROW_LIMIT) throw new Error(FOEN_READINGS_UNUSABLE_MESSAGE);

  type Open = { rows: NationalRow[]; timeUnreadable: boolean };
  const readings = new Map<string, { level?: Open; flow?: Open }>();
  for (const row of rows) {
    if (!isNode(row)) continue;
    const id = isNode(row.station) ? row.station.no : undefined;
    if (!isFoenStationId(id)) continue;
    if (!ids.includes(id)) throw new Error(FOEN_READINGS_UNUSABLE_MESSAGE);
    const known = SERIES.get(row.parameterName);
    if (known === undefined) continue;
    const { quantity, units } = known;
    const station = readings.get(id) ?? {};
    readings.set(id, station);
    const series = (station[quantity] ??= { rows: [], timeUnreadable: false });
    const atMs = instantMs(row.timestamp);
    if (atMs === null) {
      series.timeUnreadable = true;
      continue;
    }
    const usable = row.tsName === TEN_MINUTE_MEAN && units.includes(row.unitSymbol);
    series.rows.push({ atMs, value: usable ? finiteNumber(row.value) : null });
  }
  const isReadable = [...readings.values()].some(({ level, flow }) => [level, flow].some((series) => series !== undefined && series.rows.length > 0));
  if (rows.length > 0 && !isReadable) throw new Error(FOEN_READINGS_UNUSABLE_MESSAGE);
  return readings;
}
