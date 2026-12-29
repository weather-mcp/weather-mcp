/**
 * The hourly water levels of the hydrological stations of the Latvian Environment, Geology and Meteorology Centre
 * (LVĢMC) in the API of the national open data portal: the two queries and the two parsers. Pure, zero I/O.
 * `LvgmcRiversService` fetches; `nationalGauges.ts` owns the limits of a reading, the choice and the text. The weather
 * tables of the same portal are read by `lvgmcObservations.ts`, whose envelope and time readers are used here.
 *
 * Posture (G4, G8, G180, G197, G246, G272, G410, G417):
 * - **Only `LIMEN` is read**, the hourly mean level in centimetres above the station's own zero. The same table holds
 *   `SEHL`, the level of the sea on another scale (about 510), and the temperature of the water.
 * - **Latitude is `GEOGR2` and longitude `GEOGR1`.** `LATITUDE` and `LONGITUDE` hold degrees, minutes and seconds as
 *   one number and are never read. A station must lie in or near Latvia, so a list with exchanged columns is refused.
 * - A stamp has no zone and is UTC. It ends the hour that a value covers.
 * - A wrong table, too many rows or too few stations is a failure, never an empty answer. The portal can be refilling a
 *   table: a list whose count is not its number of rows is refused, and a short one is held for minutes only.
 * - `_links.next` is there with every row in hand too, so it says nothing.
 * - A row with a readable station and no usable value stays as "no value" at its time, so that no older one replaces it.
 */

import { LVGMC_MAX_RECORDS, isStationId, recordsOf, stampMs } from './lvgmcObservations.js';
import { isInNationalBox, type NationalReadings, type NationalRow, type NationalStation } from './nationalGauges.js';
import { singleLineText } from './upstreamText.js';

/** Largest answer the service accepts, for each of the two tables (74 kB expected and 22 kB measured). */
export const LVGMC_RIVER_MAX_RESPONSE_BYTES = 1024 * 1024;
/** The readings asked for and accepted: about nine hours of 74 stations. The newest come first, so a cut takes the oldest. */
export const LVGMC_RIVER_MAX_READINGS = 700;
/** Fewest stations of a usable list, and fewest with a value (project limit; 84 and 74 seen). */
export const LVGMC_RIVER_MIN_STATIONS = 20;
/** A list with fewer stations is not held for hours: some can be missing (project limit; 84 seen). */
export const LVGMC_RIVER_WHOLE_LIST_STATIONS = 80;

/** Fixed message: the station list was not usable. */
export const LVGMC_RIVER_LIST_UNUSABLE_MESSAGE = 'Latvian river station list returned an unusable response';
/** Fixed message: the readings were not usable. */
export const LVGMC_RIVER_READINGS_UNUSABLE_MESSAGE = 'Latvian river readings returned an unusable response';

const READINGS_TABLE = 'de5f06e9-6f44-497d-8ec2-72a2483608e8';
const STATIONS_TABLE = '93fd5e2c-20c4-496e-a920-ff29bda20383';
/** Water level, hourly mean, centimetres. */
const LEVEL = 'LIMEN';
/** A place is readable this far outside the box, in degrees. */
const PLACE_MARGIN_DEG = 0.5;

/** The query for the newest levels of the whole country. */
export const LVGMC_RIVER_READINGS_PARAMS: Readonly<Record<string, string | number>> = {
  resource_id: READINGS_TABLE,
  limit: LVGMC_RIVER_MAX_READINGS,
  sort: 'DATETIME desc',
  fields: 'STATION_ID,ABBREVIATION,DATETIME,VALUE',
  filters: JSON.stringify({ ABBREVIATION: LEVEL })
};

/** The query for the station list. */
export const LVGMC_RIVER_STATIONS_PARAMS: Readonly<Record<string, string | number>> = {
  resource_id: STATIONS_TABLE,
  limit: LVGMC_MAX_RECORDS
};

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Whether the portal's own count contradicts the number of rows that came. An estimate says nothing. */
function isPartOfList(body: unknown): boolean {
  const { result } = body as { result: { records: unknown[]; total?: unknown; total_was_estimated?: unknown } };
  return result.total_was_estimated === false && result.total !== result.records.length;
}

/**
 * The stations that are open at `receivedAtMs`: number, name and place, never a reading. Throws the fixed error when
 * the body is not the table, is a part of it, or has fewer than `LVGMC_RIVER_MIN_STATIONS` readable stations. A row that
 * cannot be read is skipped. When two rows of one number differ, that station is dropped.
 */
export function parseLvgmcRiverStations(body: unknown, receivedAtMs: number): NationalStation[] {
  const records = recordsOf(body, STATIONS_TABLE, LVGMC_RIVER_LIST_UNUSABLE_MESSAGE);
  if (isPartOfList(body)) throw new Error(LVGMC_RIVER_LIST_UNUSABLE_MESSAGE);

  const byId = new Map<string, NationalStation>();
  const inConflict = new Set<string>();
  for (const record of records) {
    const { STATION_ID: id } = record;
    const name = singleLineText(record.NAME);
    const latitude = finiteNumber(record.GEOGR2);
    const longitude = finiteNumber(record.GEOGR1);
    if (!isStationId(id) || name === undefined || latitude === null || longitude === null) continue;
    if (!isInNationalBox('lv', latitude, longitude, PLACE_MARGIN_DEG)) continue;
    const beginMs = stampMs(record.BEGIN_DATE);
    const endMs = stampMs(record.END_DATE);
    if (beginMs === undefined || endMs === undefined || beginMs > receivedAtMs || endMs <= receivedAtMs) continue;
    const station: NationalStation = { id, name, water: null, latitude, longitude };
    const held = byId.get(id);
    if (held === undefined) byId.set(id, station);
    else if (JSON.stringify(held) !== JSON.stringify(station)) inConflict.add(id);
  }
  const stations = [...byId.values()].filter(({ id }) => !inConflict.has(id));
  if (stations.length < LVGMC_RIVER_MIN_STATIONS) throw new Error(LVGMC_RIVER_LIST_UNUSABLE_MESSAGE);
  return stations;
}

/**
 * The levels by station number, as raw rows. Throws the fixed error when the body is not the table, holds more than
 * `LVGMC_RIVER_MAX_READINGS` rows, or gives fewer than `LVGMC_RIVER_MIN_STATIONS` stations a value.
 */
export function parseLvgmcRiverReadings(body: unknown): NationalReadings {
  const series = new Map<string, { rows: NationalRow[]; timeUnreadable: boolean }>();
  for (const record of recordsOf(body, READINGS_TABLE, LVGMC_RIVER_READINGS_UNUSABLE_MESSAGE, LVGMC_RIVER_MAX_READINGS)) {
    // Tested although the query asks for nothing else.
    if (record.ABBREVIATION !== LEVEL || !isStationId(record.STATION_ID)) continue;
    const held = series.get(record.STATION_ID) ?? { rows: [], timeUnreadable: false };
    series.set(record.STATION_ID, held);
    const atMs = stampMs(record.DATETIME);
    if (atMs === undefined) held.timeUnreadable = true;
    else held.rows.push({ atMs, value: finiteNumber(record.VALUE) });
  }
  const withValue = [...series.values()].filter(({ rows }) => rows.some(({ value }) => value !== null));
  if (withValue.length < LVGMC_RIVER_MIN_STATIONS) throw new Error(LVGMC_RIVER_READINGS_UNUSABLE_MESSAGE);
  return new Map([...series].map(([id, level]) => [id, { level }]));
}
