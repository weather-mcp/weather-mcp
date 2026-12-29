/**
 * CHMI river gauges (Czechia, hydrological open data, 10-minute level and discharge): pure, zero-I/O middle layer.
 *
 * Three-layer split: `ChmiRiversService` fetches the national station list and the file of one station, this module
 * parses both, chooses the stations to ask for and to show against a clock it is handed, and renders the section, and
 * the handler decides when the section runs. This module owns the constants below; the service imports them from here,
 * never the reverse. It makes no network call and imports no service.
 *
 * Posture (G4, G5, G6, G7, G8, G197, G206, G262, G336, G341, G349):
 * - A body with a wrong shape throws a fixed error and is never read as empty. A series that is absent or empty is honest.
 * - **A station's file also holds forecasts of up to two days (`H_F`, `Q_F`).** Only the series named exactly `H` and `Q`
 *   are read; of every other one only the name is.
 * - **In this list `GEOGR1` is the latitude.** In CHMI's weather list it is the longitude (`chmiObservations.ts`). A
 *   station must lie in or near Czechia, so a list with exchanged columns is refused and not silently empty.
 * - Times are UTC, as their `Z` says, although CHMI's description names Central European Time.
 * - The newest row of a series decides, and is found by its own time. When it cannot be shown, no older row takes its
 *   place. CHMI marks a value as influenced with `affected`: only exactly 0 is shown.
 * - One value can be grossly wrong and carry no mark, so the range of the hour stands beside the reading.
 * - The parsed form holds instants, numbers and flags, never an age or a choice.
 * - A row of the list or a file that could not be read can be the nearest one, and the footer says so.
 * - No flood level, no trend word and no verdict. Absence of a gauge asserts nothing.
 */

import { METRIC_PREFERENCES, type UnitPreferences } from '../config/units.js';
import { calculateDistance, kmToMiles } from './distance.js';
import { formatStageLevel } from './eaGauges.js';
import { CHMI_BOX } from './measuredNearby.js';
import { formatDischarge } from './riverDischarge.js';
import { formatObservationAge } from './timezone.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Stations farther than this from the true point are left out, in kilometres. */
export const CHMI_RIVER_RADIUS_KM = 25;
/** Rivers shown at the default detail levels. */
export const CHMI_RIVERS_SHOWN = 3;
/** Rivers shown at `detail: "full"`. */
export const CHMI_RIVERS_SHOWN_FULL = 6;
/** The oldest reading shown: exactly 6 h is shown, 1 ms more is not. */
export const CHMI_RIVER_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** A shown reading older than this is marked stale: exactly 3 h is not, 1 ms more is. */
export const CHMI_RIVER_STALE_MS = 3 * 60 * 60 * 1000;
/** A time this far ahead of the clock reads as just now; one millisecond more is not a reading. */
export const CHMI_RIVER_FUTURE_SKEW_MS = 5 * 60 * 1000;
/** The range line covers the values up to this much older than the newest one, both ends included. */
export const CHMI_RIVER_SPAN_MS = 60 * 60 * 1000;
/** Plausible level on the station's own scale, centimetres, inclusive. */
export const CHMI_RIVER_LEVEL_RANGE_CM = { min: -500, max: 3_000 } as const;
/** Plausible discharge, m³/s, inclusive. */
export const CHMI_RIVER_DISCHARGE_RANGE_CMS = { min: 0, max: 50_000 } as const;
/** Most rows of the station list (547 on 2026-12-28). More is refused, never trimmed (G8). */
export const CHMI_RIVER_MAX_STATIONS = 5_000;
/** Fewest readable stations of a usable list. */
export const CHMI_RIVER_MIN_STATIONS = 100;
/** Most rows of one series (144 in a day). More is refused, never trimmed. */
export const CHMI_RIVER_MAX_ROWS = 1_000;
/** Largest station list the service accepts (89 kB measured). */
export const CHMI_RIVER_LIST_MAX_RESPONSE_BYTES = 1024 * 1024;
/** Largest station file the service accepts (17 kB measured, about 37 kB expected at the end of a day). */
export const CHMI_RIVER_FILE_MAX_RESPONSE_BYTES = 512 * 1024;
/** The one wait for the whole section, in milliseconds. */
export const CHMI_RIVER_SECTION_WAIT_MS = 6_000;
/** How long the first files are waited for: one that has not come by then counts as one with nothing to show. */
export const CHMI_RIVER_FIRST_ROUND_MS = 2_500;
/** How long before the end of the section's wait the files end, so that the ones in hand can still be shown. */
export const CHMI_RIVER_FILES_RESERVE_MS = 50;

/** Fixed message: the station list was not usable. */
export const CHMI_RIVER_LIST_UNUSABLE_MESSAGE = 'CHMI returned an unusable river station list';
/** Fixed message: a station file was not usable. */
export const CHMI_RIVER_FILE_UNUSABLE_MESSAGE = 'CHMI returned an unusable river station file';

/** The needed columns of the station list, each exactly once in its header. */
const COLUMNS = ['objID', 'STATION_NAME', 'STREAM_NAME', 'GEOGR1', 'GEOGR2'] as const;
/** The list has a few stations just outside the country, so a place is readable this far outside the box, in degrees. */
const PLACE_MARGIN_DEG = 0.5;
const STATION_ID = /^0-203-1-(?:CB)?\d{6}$/;
const UTC_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/** Below this, and above 0, two decimals would print `0.00 m³/s`, which reads as a dry river. */
const SMALL_FLOW_CMS = 0.005;
const CM_PER_M = 100;
const MINUTE_MS = 60_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ChmiRiverStation {
  id: string;
  /** One clean line. */
  name: string;
  /** One clean line, or null: one station of the list names no river. */
  river: string | null;
  latitude: number;
  longitude: number;
}

/** One row as sent: raw facts, never an age or a verdict (G6, G7). */
export interface ChmiRiverRow {
  /** Milliseconds since the epoch. */
  atMs: number;
  /** Centimetres or m³/s, or null when the row had no finite number. */
  value: number | null;
  /** CHMI's mark for an influenced value, or null when it was no number. */
  affected: number | null;
}

export interface ChmiRiverSeries {
  /** The rows of the hour up to the newest one. */
  rows: readonly ChmiRiverRow[];
  /** A row had an unreadable time, so the newest value is not known. */
  timeUnreadable: boolean;
}

/** The two measured series of one station; one that is absent or empty is left out. */
export interface ChmiRiverFile {
  level?: ChmiRiverSeries;
  discharge?: ChmiRiverSeries;
}

export type ChmiRiverQuantity = 'level' | 'discharge';

/** A value to show, judged at one clock. */
export interface ChmiRiverReading {
  /** Centimetres or m³/s. */
  value: number;
  /** Whole minutes, floored, never below 0. */
  ageMinutes: number;
  stale: boolean;
  /**
   * The lowest and highest shown value of the hour up to the newest one, that one included, none over the age limit.
   * Both are `value` when two different rows of that hour have one time.
   */
  lowest: number;
  highest: number;
}

export interface ChmiRiverGauge {
  id: string;
  name: string;
  river: string | null;
  distanceKm: number;
  level?: ChmiRiverReading;
  discharge?: ChmiRiverReading;
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

function isInBox(latitude: number, longitude: number, marginDeg: number): boolean {
  return (
    latitude >= CHMI_BOX.minLat - marginDeg &&
    latitude <= CHMI_BOX.maxLat + marginDeg &&
    longitude >= CHMI_BOX.minLon - marginDeg &&
    longitude <= CHMI_BOX.maxLon + marginDeg
  );
}

/** True when the point is inside the box around Czechia. A request filter only, never a rendered claim (G53). */
export function isInChmiRiverBox(latitude: number, longitude: number): boolean {
  return isInBox(latitude, longitude, 0);
}

/** A station number of this list. It goes into a URL and a key, so nothing else is ever asked for (G5). */
export function isChmiRiverStationId(id: unknown): id is string {
  return typeof id === 'string' && STATION_ID.test(id);
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The index of each needed column, in the order of `COLUMNS`, or null when one is missing or there twice. */
function columnIndexes(names: readonly string[]): number[] | null {
  const indexes = COLUMNS.map((column) => names.indexOf(column));
  const usable = COLUMNS.every((column, i) => indexes[i] !== -1 && names.lastIndexOf(column) === indexes[i]);
  return usable ? indexes : null;
}

function parseStation(id: string, cells: readonly unknown[]): ChmiRiverStation | null {
  const name = singleLineText(cells[1]);
  const latitude = finiteNumber(cells[3]);
  const longitude = finiteNumber(cells[4]);
  if (name === undefined || latitude === null || longitude === null) return null;
  if (!isInBox(latitude, longitude, PLACE_MARGIN_DEG)) return null;
  return { id, name, river: singleLineText(cells[2]) ?? null, latitude, longitude };
}

/**
 * Parse the national station list by column name. Throws the fixed error on a body without the table, on a header in
 * which a needed name is not there exactly once, on more than `CHMI_RIVER_MAX_STATIONS` rows and on fewer than
 * `CHMI_RIVER_MIN_STATIONS` readable stations. A row that cannot be read is skipped, and when its
 * number can be read, that station is dropped, a good copy too. Equal copies of one number are one
 * station; when any copy differs, the number is dropped, because the order in the list must not decide.
 */
export function parseChmiRiverStations(body: unknown): ChmiRiverStation[] {
  const outer = isRecord(body) ? body.data : undefined;
  const table = isRecord(outer) ? outer.data : undefined;
  if (
    !isRecord(table) ||
    typeof table.header !== 'string' ||
    !Array.isArray(table.values) ||
    table.values.length > CHMI_RIVER_MAX_STATIONS
  ) {
    throw new Error(CHMI_RIVER_LIST_UNUSABLE_MESSAGE);
  }
  const names = table.header.split(',');
  const indexes = columnIndexes(names);
  if (indexes === null) throw new Error(CHMI_RIVER_LIST_UNUSABLE_MESSAGE);

  /** By number; null for one that cannot be read. */
  const byId = new Map<string, ChmiRiverStation | null>();
  const inConflict = new Set<string>();
  for (const row of table.values as unknown[]) {
    if (!Array.isArray(row)) continue;
    const cells = indexes.map((index) => (row as unknown[])[index]);
    const id = cells[0];
    if (!isChmiRiverStationId(id)) continue;
    // In a row of another length no cell is sure, but its number still speaks against a good copy.
    const station = row.length === names.length ? parseStation(id, cells) : null;
    const held = byId.get(id);
    if (held === undefined) byId.set(id, station);
    else if (JSON.stringify(held) !== JSON.stringify(station)) inConflict.add(id);
  }
  const stations = [...byId.values()].filter((station) => station !== null).filter(({ id }) => !inConflict.has(id));
  if (stations.length < CHMI_RIVER_MIN_STATIONS) throw new Error(CHMI_RIVER_LIST_UNUSABLE_MESSAGE);
  return stations;
}

/** The instant of `YYYY-MM-DDTHH:MM:SSZ`, or null. A stamp that does not print back the same is no instant (G272). */
function instantMs(stamp: unknown): number | null {
  if (typeof stamp !== 'string' || !UTC_SECOND.test(stamp)) return null;
  const ms = Date.parse(stamp);
  return Number.isFinite(ms) && new Date(ms).toISOString() === stamp.replace('Z', '.000Z') ? ms : null;
}

function parseSeries(series: Record<string, unknown>, unit: string): ChmiRiverSeries | undefined {
  const { tsData } = series;
  if (series.unit !== unit || !Array.isArray(tsData) || tsData.length > CHMI_RIVER_MAX_ROWS) {
    throw new Error(CHMI_RIVER_FILE_UNUSABLE_MESSAGE);
  }
  if (tsData.length === 0) return undefined;
  const rows: ChmiRiverRow[] = [];
  let timeUnreadable = false;
  for (const raw of tsData as unknown[]) {
    const atMs = isRecord(raw) ? instantMs(raw.dt) : null;
    if (!isRecord(raw) || atMs === null) {
      timeUnreadable = true;
      continue;
    }
    rows.push({ atMs, value: finiteNumber(raw.value), affected: finiteNumber(raw.affected) });
  }
  const newestAt = Math.max(...rows.map(({ atMs }) => atMs));
  return { rows: rows.filter(({ atMs }) => newestAt - atMs <= CHMI_RIVER_SPAN_MS), timeUnreadable };
}

/**
 * Parse the file of station `id`: the measured level (`H`) and discharge (`Q`), each cut to the hour up to its newest
 * row. Of any other series only the name is read, so a forecast can never come in. Throws the fixed error unless the
 * file has exactly one object and that is the station asked for, and when `H` or `Q` is there twice, has another unit,
 * no list of rows or more than `CHMI_RIVER_MAX_ROWS`.
 */
export function parseChmiRiverFile(body: unknown, id: string): ChmiRiverFile {
  const objects = isRecord(body) ? body.objList : undefined;
  const object: unknown = Array.isArray(objects) && objects.length === 1 ? objects[0] : undefined;
  if (!isRecord(object) || object.objID !== id || !Array.isArray(object.tsList)) {
    throw new Error(CHMI_RIVER_FILE_UNUSABLE_MESSAGE);
  }
  const named = (name: string): Record<string, unknown> | undefined => {
    const found = (object.tsList as unknown[]).filter(isRecord).filter((series) => series.tsConID === name);
    if (found.length > 1) throw new Error(CHMI_RIVER_FILE_UNUSABLE_MESSAGE);
    return found[0];
  };
  const file: ChmiRiverFile = {};
  const h = named('H');
  const level = h && parseSeries(h, 'CM');
  if (level !== undefined) file.level = level;
  const q = named('Q');
  const discharge = q && parseSeries(q, 'M3_S');
  if (discharge !== undefined) file.discharge = discharge;
  return file;
}

// ---------------------------------------------------------------------------
// Readings
// ---------------------------------------------------------------------------

/** The row's number when CHMI does not mark it as influenced and it is plausible, else null. */
function shownValue({ value, affected }: ChmiRiverRow, quantity: ChmiRiverQuantity): number | null {
  const { min, max } = quantity === 'level' ? CHMI_RIVER_LEVEL_RANGE_CM : CHMI_RIVER_DISCHARGE_RANGE_CMS;
  return affected === 0 && value !== null && value >= min && value <= max ? value : null;
}

/**
 * What one series shows at `nowMs`, or undefined for nothing: the newest row by its own time decides alone. Nothing
 * when a time was unreadable, when two different rows have the newest time, when that time is more than
 * `CHMI_RIVER_FUTURE_SKEW_MS` ahead or `CHMI_RIVER_MAX_AGE_MS` old, or when the value cannot be shown. Two different
 * rows at an older time of the hour take only the range away: which of them is right is not known, and a wrong one would
 * be its lowest or highest value (G419).
 */
export function readChmiSeries(
  series: ChmiRiverSeries | undefined,
  quantity: ChmiRiverQuantity,
  nowMs: number
): ChmiRiverReading | undefined {
  if (series === undefined || series.timeUnreadable || !Number.isFinite(nowMs)) return undefined;
  const { rows } = series;
  const newestAt = Math.max(...rows.map(({ atMs }) => atMs));
  const [newest, ...same] = rows.filter(({ atMs }) => atMs === newestAt);
  if (newest === undefined || same.some((row) => row.value !== newest.value || row.affected !== newest.affected)) {
    return undefined;
  }
  const elapsedMs = nowMs - newestAt;
  if (-elapsedMs > CHMI_RIVER_FUTURE_SKEW_MS || elapsedMs > CHMI_RIVER_MAX_AGE_MS) return undefined;
  const value = shownValue(newest, quantity);
  if (value === null) return undefined;

  // The age limit holds for each value of the range, at this clock.
  const hour = rows.filter(({ atMs }) => newestAt - atMs <= CHMI_RIVER_SPAN_MS && nowMs - atMs <= CHMI_RIVER_MAX_AGE_MS);
  const isDoubtful = hour.some((row) =>
    hour.some((other) => other.atMs === row.atMs && (other.value !== row.value || other.affected !== row.affected))
  );
  const span = isDoubtful ? [value] : hour.map((row) => shownValue(row, quantity)).filter((shown) => shown !== null);
  return {
    value,
    ageMinutes: Math.max(0, Math.floor(elapsedMs / MINUTE_MS)),
    stale: elapsedMs > CHMI_RIVER_STALE_MS,
    lowest: Math.min(...span),
    highest: Math.max(...span)
  };
}

/** Whether a station's file has a value to show at `nowMs`. */
export function hasChmiReading(file: ChmiRiverFile, nowMs: number): boolean {
  return (
    readChmiSeries(file.level, 'level', nowMs) !== undefined ||
    readChmiSeries(file.discharge, 'discharge', nowMs) !== undefined
  );
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

type PlacedStation = ChmiRiverStation & { distanceKm: number };

function compareStations(a: PlacedStation, b: PlacedStation): number {
  return a.distanceKm - b.distanceKm || (a.id < b.id ? -1 : 1);
}

/**
 * The stations to ask for: at most `CHMI_RIVER_RADIUS_KM` from the true point, without `emptyIds` (read already, with
 * nothing to show, so that they never take a river's place from a farther good one, G262), the nearest on each river by
 * name in lower case (a station with no river name stands for itself), then the nearest `max`. Ties by station number.
 */
export function nextStations(
  stations: readonly ChmiRiverStation[],
  latitude: number,
  longitude: number,
  max: number,
  emptyIds: ReadonlySet<string>
): PlacedStation[] {
  const nearestPerRiver = new Map<string, PlacedStation>();
  for (const station of stations) {
    const distanceKm = calculateDistance(latitude, longitude, station.latitude, station.longitude);
    if (emptyIds.has(station.id) || !(distanceKm <= CHMI_RIVER_RADIUS_KM)) continue;
    const placed = { ...station, distanceKm };
    const key = station.river === null ? `station:${station.id}` : `river:${station.river.toLowerCase()}`;
    const held = nearestPerRiver.get(key);
    if (held === undefined || compareStations(placed, held) < 0) nearestPerRiver.set(key, placed);
  }
  return [...nearestPerRiver.values()].sort(compareStations).slice(0, Math.max(0, max));
}

/**
 * The gauges to show, chosen again among everything that was read: only stations with a value at `nowMs`, then the rule
 * of `nextStations`, so that no river has two.
 */
export function selectChmiGauges(
  stations: readonly ChmiRiverStation[],
  files: ReadonlyMap<string, ChmiRiverFile>,
  latitude: number,
  longitude: number,
  max: number,
  nowMs: number
): ChmiRiverGauge[] {
  const showable = stations.filter(({ id }) => {
    const file = files.get(id);
    return file !== undefined && hasChmiReading(file, nowMs);
  });
  return nextStations(showable, latitude, longitude, max, new Set()).map(({ id, name, river, distanceKm }) => {
    const gauge: ChmiRiverGauge = { id, name, river, distanceKm };
    const level = readChmiSeries(files.get(id)?.level, 'level', nowMs);
    if (level !== undefined) gauge.level = level;
    const discharge = readChmiSeries(files.get(id)?.discharge, 'discharge', nowMs);
    if (discharge !== undefined) gauge.discharge = discharge;
    return gauge;
  });
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

const HEADING = '## Measured River Gauges (Czechia)';
const SOURCE_LINE =
  '*Source: Czech Hydrometeorological Institute (ČHMÚ), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and converted the units.*';

function footer(detail: string): string {
  const shown =
    detail === 'full'
      ? `at most ${CHMI_RIVERS_SHOWN_FULL}`
      : `at most ${CHMI_RIVERS_SHOWN}; \`detail: "full"\` shows up to ${CHMI_RIVERS_SHOWN_FULL}`;
  return (
    // A skipped row or a failed file can be the nearest station (G349).
    `*Of the stations that could be read, the nearest with a recent reading on each of the nearest rivers within ${CHMI_RIVER_RADIUS_KM} km (${shown}). ` +
    'A nearer station can be missing. ' +
    'These are measured readings, separate from the modeled answer above, which may be for a different river. ' +
    "Each level is counted from that station's own zero. It is not the water depth, it can be below zero, and levels at two stations cannot be compared. " +
    'Dams and weirs can change a reading within minutes. ' +
    'The values are raw and not validated, and a single one can be badly wrong. ' +
    'No flood level is given here, so a reading is not a flood warning or an all-clear. ' +
    "The institute's flood service is at https://hydro.chmi.cz/hpps/.*"
  );
}

/** A level against the station's own zero, on the sign of the displayed value. */
function levelText(cm: number, prefs: UnitPreferences): string {
  const shown = formatStageLevel(cm / CM_PER_M, prefs);
  return shown.value < 0 ? `${formatStageLevel(-cm / CM_PER_M, prefs).formatted} below zero` : shown.formatted;
}

/** `formatDischarge`, with words for a flow too small for two decimals. A true 0 stays `0.00 m³/s`. */
function flowText(cms: number, prefs: UnitPreferences): string {
  if (cms > 0 && cms < SMALL_FLOW_CMS) {
    return prefs.distance === 'mi' ? 'less than 0.01 m³/s (less than 0.2 ft³/s)' : 'less than 0.01 m³/s';
  }
  return formatDischarge(cms, prefs);
}

/** Whether two texts print the same number: `1.00` and `1.0` do, `less than 0.01` and `0.01` do not. */
function printAlike(first: string, second: string): boolean {
  if (first === second) return true;
  const [a, b] = [first, second].map((text) => parseFloat(text.replaceAll(',', '')));
  return a === b && !first.endsWith('below zero') && !second.endsWith('below zero');
}

function readingLines(
  name: string,
  { value, ageMinutes, stale, lowest, highest }: ChmiRiverReading,
  text: (value: number, prefs: UnitPreferences) => string,
  suffix: string,
  prefs: UnitPreferences
): string[] {
  const staleText = stale ? ` — stale, older than ${CHMI_RIVER_STALE_MS / 3_600_000} hours` : '';
  const lines = [`- **${name}:** ${text(value, prefs)}${suffix} (observed ${formatObservationAge(ageMinutes)}${staleText})`];
  const [low, high] = [text(lowest, prefs), text(highest, prefs)];
  // The metric number decides in both unit systems. "Between", not "from … to": a range has no direction (G405).
  if (low !== high && !printAlike(text(lowest, METRIC_PREFERENCES), text(highest, METRIC_PREFERENCES))) {
    const quantity = name === 'Discharge' ? name : 'Level';
    lines.push(`- **${quantity} in the values of the hour up to that reading:** between ${low} and ${high}`);
  }
  return lines;
}

function gaugeBlock(gauge: ChmiRiverGauge, prefs: UnitPreferences): string {
  const { name, river, distanceKm, level, discharge } = gauge;
  return [
    // Both names went through singleLineText in the parser; the first can start the heading's text (G203).
    river === null ? `### Station ${name}` : `### ${river}, station ${name}`,
    `- **Distance:** ${distanceKm.toFixed(1)} km (${kmToMiles(distanceKm).toFixed(1)} mi)`,
    ...(level ? readingLines('Water level', level, levelText, " on the station's own scale", prefs) : []),
    ...(discharge ? readingLines('Discharge', discharge, flowText, '', prefs) : [])
  ].join('\n');
}

/**
 * The section text, or `''` when there is no gauge to show. Blocks are separated by blank lines so each renders as its
 * own list (G233). `detail` only picks the footer's wording: the caller passes the matching `max` to `selectChmiGauges`.
 */
export function formatChmiRiverSection(
  gauges: readonly ChmiRiverGauge[],
  prefs: UnitPreferences,
  detail: string
): string {
  if (gauges.length === 0) return '';
  return [HEADING, ...gauges.map((gauge) => gaugeBlock(gauge, prefs)), footer(detail), SOURCE_LINE].join('\n\n');
}
