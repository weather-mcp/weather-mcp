/**
 * The 10-minute station values of the German weather service (Deutscher Wetterdienst, DWD) on its open data
 * server: the parsers of the station list and of one station's small file, the choice of stations and the join.
 * Pure, zero I/O. `DwdObservationsService` fetches; `measuredNearby.ts` owns the limits, the choice and the text.
 *
 * Posture (G4, G5, G7, G8, G197, G269, G272):
 * - The list is Windows-1252 with fixed columns. A name can hold spaces, so a line is read by one pattern.
 *   Only stations listed until the day of receipt or the day before are kept. **The test is made once, at
 *   receipt**: against the clock of a later call, a list from the cache would lose its stations after midnight.
 * - A height of 0 is a height here. DWD's list has true ones at the coast (Emden), and none for "not known".
 * - The files are named by the station, so the stations are chosen **before** any reading is known, by distance
 *   and by the elevation of the main answer.
 * - A file is a zip with one text entry. Its columns are found by name, and the names and values are padded. It
 *   names its station without the leading zeros, and the file of another station is refused.
 * - `-999` is a missing value. It falls out by the range of each quantity.
 * - **The newest row decides, alone.** When its temperature is missing, out of range or too old, no older row
 *   stands in for it, and the next station is tried.
 * - DWD writes the files of one station at different times. On 2026-12-27 the wind went to 17:20Z while the
 *   temperature ended at 16:50Z. So wind and precipitation join the temperature only at **the same time**.
 * - The precipitation file has an indicator of its own, `RWS_IND_10`: 1 is precipitation at every quality level
 *   (DWD's dataset description, v24.03), also beside an amount of 0.00. 0 is none. 2 and 3 have a meaning only at
 *   quality level 1, which these files did not have on 2026-12-27, so they say nothing here, like `-999` and a
 *   missing column. An indicator never makes a file unusable.
 * - By the same description, the stamp of a Pluvio gauge runs about 5 minutes late: its 10 minutes with the stamp
 *   11:50 end at 11:45. The files do not name the gauge, so the section prints the stamp as it is.
 */

import type { StationInfo, StationReading } from '../types/measuredStation.js';
import { calculateDistance } from './distance.js';
import { readFirstZipEntry } from './kmz.js';
import {
  MEASURED_ELEVATION_DIFFERENCE_M,
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_FUTURE_SKEW_MS,
  MEASURED_RADIUS_KM,
  MEASURED_RANGES,
  MEASURED_SLOW_MAX_AGE_MS,
  decimalOf,
  isPlausiblePosition,
  uniqueStations,
  utcMinuteStampMs,
  valueInRange,
  windKmhFromMps
} from './measuredNearby.js';

/** Largest station list the service accepts (467 kB measured). */
export const DWD_LIST_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Largest station file the service accepts (0.6 to 1.4 kB measured). */
export const DWD_FILE_MAX_RESPONSE_BYTES = 64 * 1024;
/** Most lines the list may hold (468 seen). */
export const DWD_MAX_LIST_LINES = 5_000;
/** Most rows a station file may hold; one day has 144. */
export const DWD_MAX_ROWS = 1_000;
/** Most stations whose files are asked for. */
export const DWD_MAX_STATIONS_TRIED = 2;

const DAY_MS = 24 * 60 * 60 * 1000;

/** What a file holds, the subject of its fixed texts, where it is and its needed columns. */
export const DWD_QUANTITIES = {
  temperature: {
    label: 'German station temperatures',
    path: (id: string): string => `/air_temperature/now/10minutenwerte_TU_${id}_now.zip`,
    columns: ['TT_10', 'RF_10']
  },
  wind: {
    label: 'German station winds',
    path: (id: string): string => `/wind/now/10minutenwerte_wind_${id}_now.zip`,
    columns: ['FF_10', 'DD_10']
  },
  precipitation: {
    label: 'German station precipitation',
    path: (id: string): string => `/precipitation/now/10minutenwerte_nieder_${id}_now.zip`,
    columns: ['RWS_10']
  }
} as const;

export type DwdQuantity = keyof typeof DWD_QUANTITIES;

/** The optional column of the precipitation file that says whether precipitation fell, and its word for yes. */
const INDICATOR_COLUMN = 'RWS_IND_10';
const INDICATOR_PRECIPITATION = 1;

/** Fixed message: the list was not usable. */
export const DWD_LIST_UNUSABLE_MESSAGE = 'German station list returned an unusable response';

/** Fixed message: a file was not usable. */
export function dwdFileUnusableMessage(quantity: DwdQuantity): string {
  return `${DWD_QUANTITIES[quantity].label} returned an unusable response`;
}

/** One row of a file: the needed columns in their order, as sent. No range is tested yet. */
export interface DwdRow {
  observedAtMs: number;
  values: Array<number | undefined>;
  /** Precipitation file only: the indicator says that precipitation fell in these 10 minutes. */
  detected?: true;
}

/** A station number as the file names have it. It goes into a URL, so nothing else is ever asked for (G5). */
export function isDwdStationId(id: unknown): id is string {
  return typeof id === 'string' && /^\d{5}$/.test(id);
}

function bytesOf(body: unknown): Uint8Array | undefined {
  if (body instanceof Uint8Array) return body;
  return body instanceof ArrayBuffer ? new Uint8Array(body) : undefined;
}

/** Number, first day, last day, height, latitude, longitude, name of 40 characters. */
const LIST_LINE = /^(\d{5}) (\d{8}) (\d{8}) +(-?\d+) +(-?\d+\.\d+) +(-?\d+\.\d+) (.{40}) /;

/**
 * The stations that still report. Throws a fixed error when the body is not bytes, has too many lines, or has no
 * line of a current station.
 *
 * @param receivedAtMs The clock when the list arrived.
 */
export function parseDwdStations(body: unknown, receivedAtMs: number): StationInfo[] {
  const bytes = bytesOf(body);
  if (bytes === undefined) throw new Error(DWD_LIST_UNUSABLE_MESSAGE);
  const lines = new TextDecoder('windows-1252').decode(bytes).split('\n');
  if (lines.length > DWD_MAX_LIST_LINES) throw new Error(DWD_LIST_UNUSABLE_MESSAGE);
  const dayBefore = new Date(receivedAtMs - DAY_MS).toISOString().slice(0, 10).replaceAll('-', '');

  const stations: StationInfo[] = [];
  for (const line of lines) {
    const match = LIST_LINE.exec(line);
    if (match === null) continue;
    const [, stationId, , lastDay, height, lat, lon, paddedName] = match;
    // Eight digits each, so the order of the texts is the order of the days.
    if (utcMinuteStampMs(`${lastDay}0000`) === undefined || lastDay < dayBefore) continue;
    const name = paddedName.trim();
    const latitude = Number(lat);
    const longitude = Number(lon);
    if (name === '' || !isPlausiblePosition(latitude, longitude)) continue;
    // `+ 0` turns the `-0` of Emden into 0.
    const elevationM = valueInRange(Number(height) + 0, MEASURED_ELEVATION_RANGE_M);
    stations.push({ stationId, name, latitude, longitude, ...(elevationM === undefined ? {} : { elevationM }) });
  }
  const unique = uniqueStations(stations);
  if (unique.length === 0) throw new Error(DWD_LIST_UNUSABLE_MESSAGE);
  return unique;
}

/**
 * The parser of one quantity's file for one station. It throws one fixed error for an archive that cannot be
 * read, a needed column that is missing or there twice, a row of another station, too many rows, times that do
 * not rise, and a file with no readable row. One row that cannot be read is left out.
 */
export function dwdFileParser(quantity: DwdQuantity, stationId: string): (body: unknown) => DwdRow[] {
  const unusable = (): Error => new Error(dwdFileUnusableMessage(quantity));
  return (body) => {
    const bytes = bytesOf(body);
    if (bytes === undefined || bytes.length > DWD_FILE_MAX_RESPONSE_BYTES) throw unusable();
    let text: string;
    try {
      text = readFirstZipEntry(bytes, '.txt');
    } catch {
      // Its texts speak of a KMZ.
      throw unusable();
    }
    const [headerLine = '', ...lines] = text.split('\n').filter((line) => line.trim() !== '');
    if (lines.length > DWD_MAX_ROWS) throw unusable();
    const header = headerLine.split(';').map((name) => name.trim());
    const columns = ['STATIONS_ID', 'MESS_DATUM', ...DWD_QUANTITIES[quantity].columns].map((name) => {
      const index = header.indexOf(name);
      if (index === -1 || header.lastIndexOf(name) !== index) throw unusable();
      return index;
    });
    // Optional: one that is missing or there twice says nothing.
    const found = quantity === 'precipitation' ? header.indexOf(INDICATOR_COLUMN) : -1;
    const indicator = header.lastIndexOf(INDICATOR_COLUMN) === found ? found : -1;

    const rows: DwdRow[] = [];
    for (const line of lines) {
      const all = line.split(';').map((cell) => cell.trim());
      if (all.length !== header.length) continue;
      const [id, stamp, ...cells] = columns.map((index) => all[index]);
      if (/^\d{1,5}$/.test(id) && id.padStart(5, '0') !== stationId) throw unusable();
      const observedAtMs = utcMinuteStampMs(stamp);
      if (observedAtMs === undefined || !/^\d{1,5}$/.test(id)) continue;
      if (rows.length > 0 && observedAtMs <= rows[rows.length - 1].observedAtMs) throw unusable();
      const detected = indicator !== -1 && decimalOf(all[indicator]) === INDICATOR_PRECIPITATION;
      rows.push({ observedAtMs, values: cells.map(decimalOf), ...(detected ? { detected } : {}) });
    }
    if (rows.length === 0) throw unusable();
    return rows;
  };
}

/**
 * The stations whose files are worth asking for: within `MEASURED_RADIUS_KM` of the true point and
 * `MEASURED_ELEVATION_DIFFERENCE_M` of its elevation, the nearest first, then by number, and
 * `DWD_MAX_STATIONS_TRIED` at most. Both limits come before the cut.
 *
 * @param elevation The elevation of the main answer, untrusted. Without a finite number there is no choice.
 */
export function chooseDwdStations(
  stations: readonly StationInfo[],
  latitude: number,
  longitude: number,
  elevation: unknown
): StationInfo[] {
  if (typeof elevation !== 'number' || !Number.isFinite(elevation)) return [];
  return stations
    .map((station) => ({
      station,
      distanceKm: calculateDistance(latitude, longitude, station.latitude, station.longitude)
    }))
    .filter(
      ({ station, distanceKm }) =>
        distanceKm <= MEASURED_RADIUS_KM &&
        station.elevationM !== undefined &&
        Math.abs(station.elevationM - elevation) <= MEASURED_ELEVATION_DIFFERENCE_M &&
        isDwdStationId(station.stationId)
    )
    .sort((a, b) => a.distanceKm - b.distanceKm || Number(a.station.stationId) - Number(b.station.stationId))
    .slice(0, DWD_MAX_STATIONS_TRIED)
    .map(({ station }) => station);
}

/**
 * One station's reading, or `undefined` when its newest temperature cannot be used at `nowMs`. Wind and
 * precipitation come from the row of the same time; without one, their line is left out.
 */
export function joinDwdReading(
  station: StationInfo,
  temperature: readonly DwdRow[],
  wind: readonly DwdRow[],
  precipitation: readonly DwdRow[],
  nowMs: number
): StationReading | undefined {
  const newest = temperature.at(-1);
  if (newest === undefined) return undefined;
  const { observedAtMs } = newest;
  const elapsedMs = nowMs - observedAtMs;
  if (!(elapsedMs <= MEASURED_SLOW_MAX_AGE_MS && -elapsedMs <= MEASURED_FUTURE_SKEW_MS)) return undefined;
  const temperatureC = valueInRange(newest.values[0], MEASURED_RANGES.temperature);
  if (temperatureC === undefined) return undefined;

  const { stationId, name, latitude, longitude, elevationM } = station;
  const reading: StationReading = { stationId, name, latitude, longitude, observedAtMs, temperatureC };
  if (elevationM !== undefined) reading.elevationM = elevationM;
  const humidityPct = valueInRange(newest.values[1], MEASURED_RANGES.humidity);
  if (humidityPct !== undefined) reading.humidityPct = humidityPct;

  const sameTime = (rows: readonly DwdRow[]): DwdRow | undefined => rows.find((row) => row.observedAtMs === observedAtMs);
  const [speed, direction] = sameTime(wind)?.values ?? [];
  const windKmh = windKmhFromMps(speed);
  if (windKmh !== undefined) {
    reading.windKmh = windKmh;
    const windDirectionDeg = valueInRange(direction, MEASURED_RANGES.direction);
    if (windDirectionDeg !== undefined) reading.windDirectionDeg = windDirectionDeg;
  }
  const amount = sameTime(precipitation);
  const mm = valueInRange(amount?.values[0], MEASURED_RANGES.precipitation);
  if (mm !== undefined) {
    reading.precipitation = { mm, periodMinutes: 10, endMs: observedAtMs, ...(amount?.detected ? { detected: true } : {}) };
  }
  return reading;
}
