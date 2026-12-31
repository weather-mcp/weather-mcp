/**
 * The station values of the Slovenian Environment Agency (Agencija Republike Slovenije za okolje, ARSO): the
 * parsers of the national file, which is read as the station list only, and of the file of one station. Pure,
 * zero I/O. `ArsoObservationsService` fetches; `measuredNearby.ts` owns the limits, the choice and the text.
 *
 * Posture (G4, G5, G7, G8, G197, G272, G345, G408):
 * - **The national file can be served while it is being rewritten**: well-formed, with a part of its stations (25
 *   of 102 on 2026-12-28). A list with fewer than `ARSO_MIN_STATIONS` is refused. A larger part was seen too: 83,
 *   without the half-hourly stations. It is a list with true places, so it is used, but a list with fewer than
 *   `ARSO_WHOLE_LIST_STATIONS` is held for minutes only, and the service adds the committed stations. No reading is ever taken from the national file.
 * - **Stations report every 10 or every 30 minutes, in the same format.** Mean wind, gust and precipitation are of
 *   the interval, so they are read only when `validStart` to `validEnd` is the 10 minutes before the reading. A
 *   half-hourly station (17 of 102, Koper among them) keeps its temperature and humidity.
 * - The time is `valid_UTC`. `valid` is local time and never read.
 * - A missing value is an empty element, and never 0. Every value has a state beside it; 0 stood beside all values
 *   that were there, and another state is no value.
 * - The wind is read in m/s. The rounded `_kmh` fields are not read.
 * - A height of 0 or below can be true at the coast (the lowest is -2 m), so it is kept.
 * - `parseXml` trims the pieces of a value that CDATA splits before it joins them, so a damaged `3 8` would read 38.
 *   No recorded file has CDATA; one that has is refused whole. Its own error texts never leave this module.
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
  isSameSite,
  uniqueStations,
  utcMinuteStampMs,
  valueInRange,
  windKmhFromMps
} from './measuredNearby.js';

/** Largest national file the service accepts, unpacked (804 kB measured). */
export const ARSO_LIST_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
/** Largest station file the service accepts, unpacked (11 kB measured). */
export const ARSO_STATION_MAX_RESPONSE_BYTES = 128 * 1024;
/** Fewest usable stations of a list that is used at all (project limit; 102 seen, and 25 in a part). */
export const ARSO_MIN_STATIONS = 80;
/** A list with fewer usable stations is not held for hours: some are missing (project limit; 102 seen, and 83 in a part). */
export const ARSO_WHOLE_LIST_STATIONS = 100;
/** Most stations a list may hold. */
export const ARSO_MAX_STATIONS = 1_000;
/** Most stations whose file is asked for. */
export const ARSO_MAX_STATIONS_TRIED = 2;

/** Fixed message: the national file was not a usable list. */
export const ARSO_LIST_UNUSABLE_MESSAGE = 'Slovenian station list returned an unusable response';
/** Fixed message: a station file was not usable. */
export const ARSO_STATION_UNUSABLE_MESSAGE = 'Slovenian station readings returned an unusable response';

const INTERVAL_MS = 10 * 60_000;

/** What the file of one station holds. A value that was missing, had another state or was out of range is absent. */
export type ArsoValues = Pick<
  StationReading,
  'observedAtMs' | 'humidityPct' | 'windKmh' | 'windDirectionDeg' | 'gustKmh' | 'precipitation'
> & { temperatureC?: number };

type Node = Record<string, unknown>;

/**
 * A station number as the file names have it. It goes into a URL, so nothing else is ever asked for (G5). Every
 * number ends with an underscore, which is the one that stands before `latest` in the file name.
 */
export function isArsoStationId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Z0-9_-]{2,39}_$/.test(id);
}

/** The `metData` entries of a document, or a fixed error. Entries with nothing in them count for `maxEntries` too. */
function entriesOf(body: unknown, maxBytes: number, maxEntries: number, message: string): Node[] {
  if (typeof body !== 'string') throw new Error(message);
  const root = body.indexOf('<data');
  // From the root on: the XML declaration stands above it.
  if (root === -1 || /<!\[CDATA\[|<\?/.test(body.slice(root))) throw new Error(message);
  let document: unknown;
  try {
    document = parseXml(body, maxBytes);
  } catch {
    // Its texts speak of an alert feed.
    throw new Error(message);
  }
  const data = (document as Node).data;
  if (typeof data !== 'object' || data === null) throw new Error(message);
  const { metData } = data as Node;
  // One child is an object and several are an array.
  const entries: unknown[] = Array.isArray(metData) ? metData : [metData];
  if (entries.length > maxEntries) throw new Error(message);
  return entries.filter(
    (entry): entry is Node => typeof entry === 'object' && entry !== null
  );
}

/** The place of an entry, when it can exist. */
function placeOf(entry: Node): { latitude: number; longitude: number } | undefined {
  const latitude = decimalOf(entry.domain_lat);
  const longitude = decimalOf(entry.domain_lon);
  if (latitude === undefined || longitude === undefined || !isPlausiblePosition(latitude, longitude)) return undefined;
  return { latitude, longitude };
}

/**
 * The stations of the national file: number, name, place and height, never a reading. Throws a fixed error when
 * the body is not the document, or holds too few usable stations or too many entries.
 */
export function parseArsoStations(body: unknown): StationInfo[] {
  const entries = entriesOf(body, ARSO_LIST_MAX_RESPONSE_BYTES, ARSO_MAX_STATIONS, ARSO_LIST_UNUSABLE_MESSAGE);
  const stations: StationInfo[] = [];
  for (const entry of entries) {
    const { domain_meteosiId: stationId, domain_longTitle: name } = entry;
    const place = placeOf(entry);
    if (!isArsoStationId(stationId) || typeof name !== 'string' || name === '' || place === undefined) continue;
    const elevationM = valueInRange(decimalOf(entry.domain_altitude), MEASURED_ELEVATION_RANGE_M);
    stations.push({ stationId, name, ...place, ...(elevationM === undefined ? {} : { elevationM }) });
  }
  const unique = uniqueStations(stations);
  if (unique.length < ARSO_MIN_STATIONS) throw new Error(ARSO_LIST_UNUSABLE_MESSAGE);
  return unique;
}

const STAMP = /^(\d{1,2})\.(\d{1,2})\.(\d{4}) (\d{1,2}):(\d{2}) UTC$/;

/** `28.12.2026 0:20 UTC` as an instant, when it is a time that exists. */
function stampMs(text: unknown): number | undefined {
  const match = typeof text === 'string' ? STAMP.exec(text) : null;
  if (match === null) return undefined;
  const [, day, month, year, hour, minute] = match;
  return utcMinuteStampMs(`${year}${month.padStart(2, '0')}${day.padStart(2, '0')}${hour.padStart(2, '0')}${minute}`);
}

/**
 * The parser of the file of one listed station. It throws one fixed error unless the document has exactly one
 * entry, for that number, within 1 km of the listed place, with a time that can be read.
 */
export function arsoStationParser(station: StationInfo): (body: unknown) => ArsoValues {
  return (body) => {
    const [entry] = entriesOf(body, ARSO_STATION_MAX_RESPONSE_BYTES, 1, ARSO_STATION_UNUSABLE_MESSAGE);
    const place = entry === undefined ? undefined : placeOf(entry);
    const observedAtMs = stampMs(entry?.valid_UTC);
    if (
      entry?.domain_meteosiId !== station.stationId ||
      place === undefined ||
      !isSameSite(place, station) ||
      observedAtMs === undefined
    ) {
      throw new Error(ARSO_STATION_UNUSABLE_MESSAGE);
    }
    const value = (name: string, state: string): number | undefined =>
      entry[state] === '0' ? decimalOf(entry[name]) : undefined;

    const values: ArsoValues = { observedAtMs };
    const temperatureC = valueInRange(value('t', 't_state'), MEASURED_RANGES.temperature);
    if (temperatureC !== undefined) values.temperatureC = temperatureC;
    const humidityPct = valueInRange(value('rh', 'rh_state'), MEASURED_RANGES.humidity);
    if (humidityPct !== undefined) values.humidityPct = humidityPct;

    // The rest is of the interval: only when it is the 10 minutes that the section names.
    const startMs = stampMs(entry.validStart);
    if (startMs === undefined || stampMs(entry.validEnd) !== observedAtMs || observedAtMs - startMs !== INTERVAL_MS) {
      return values;
    }
    const windKmh = windKmhFromMps(value('ffavg_val', 'ffavg_state'));
    if (windKmh !== undefined) {
      values.windKmh = windKmh;
      const windDirectionDeg = valueInRange(value('ddavg_val', 'ddavg_state'), MEASURED_RANGES.direction);
      if (windDirectionDeg !== undefined) values.windDirectionDeg = windDirectionDeg;
      const gustKmh = windKmhFromMps(value('ffmax_val', 'ffmax_state'));
      if (gustKmh !== undefined) values.gustKmh = gustKmh;
    }
    const mm = valueInRange(value('rr_val', 'rr_state'), MEASURED_RANGES.precipitation);
    if (mm !== undefined) values.precipitation = { mm, periodMinutes: 10, endMs: observedAtMs };
    return values;
  };
}

/** One station's reading, or `undefined` when it has no temperature or its time cannot be shown at `nowMs`. */
export function arsoReading(station: StationInfo, values: ArsoValues, nowMs: number): StationReading | undefined {
  const { temperatureC } = values;
  if (temperatureC === undefined || !isCurrent(values.observedAtMs, nowMs, MEASURED_MAX_AGE_MS)) return undefined;
  return { ...station, ...values, temperatureC };
}
