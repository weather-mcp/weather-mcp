/**
 * Daily station values of Environment and Climate Change Canada (ECCC), from MSC GeoMet's `climate-stations` and
 * `climate-daily`: the area, the two queries, the two parsers, the choice of stations and the section's notes. Pure, zero
 * I/O. `EcccDailyService` fetches; `stationHistoryTable.ts` owns the limits, the coverage and the text.
 *
 * Posture (G4, G5, G8, G53, G99, G162, G238, G262, G272, G274, G281):
 * - **The boxes lie inside Canada, off the border.** They hold no US land, so a US point sends nothing, not even a country
 *   lookup. The price is a strip along the border where a point without a country code has no section (Windsor, Sarnia,
 *   Sault Ste. Marie, Niagara Falls). A place that brings the code `ca` is tested against one wide box instead.
 *   They hold no land of Greenland or of Saint-Pierre and Miquelon either, and no station in use is lost by that.
 *   Measured on 2026-12-30 against the polygons of `geo-tz` 8.1.10, at 0.01 degrees near the border. Measure again before an edge moves.
 * - **An answer is whole or refused:** `numberMatched` must equal the rows, and there must be no `next` link. GeoMet sends
 *   that link whenever the rows equal `limit`, so the limit is one more than the days asked for.
 * - **A closed station still has a row for every day,** with nothing in it. A row is no sign of a value.
 * - **A value counts by its flag** (ECCC's Technical Documentation, table 21). `T` is a trace, with the value 0. `E` is estimated.
 *   `C` (it fell, amount uncertain) and `L` (it may have fallen) come with the value 0, and `A` and `F` are the sum of several
 *   days: none of the four is the amount of the day, so the day has no value and is counted. Any other flag is no value.
 * - **An automatic aviation station gives no precipitation.** On 11 days of 2015 to 2026, 4 of 38 readings were 0 while the four
 *   nearest gauges all had 1 mm or more (Baie-Comeau: 0 beside 16.2 mm at the same airport), against 8 of 645 at the
 *   other kinds. A wet day must never read as dry.
 * - **A day that was not over at receipt is dropped.** ECCC's day ends at 06:00 UTC on the next date.
 * - The height 0 is no height: some of the nine stations with it stand far above the sea.
 */

import type { UnitPreferences } from '../config/units.js';
import { MEASURED_ELEVATION_RANGE_M, decimalOf, isPlausiblePosition, valueInRange, type RequestBox } from './measuredNearby.js';
import {
  STATION_HISTORY_MIN_COVERAGE,
  dayOfInstant,
  dayText,
  formatStationHistory,
  hasStationHistoryCoverage,
  isNearElevation,
  isoDayNumber,
  lastDueDate,
  plausibleAmount,
  plausibleHighLow,
  stationsInReach,
  type StationHistoryDay,
  type StationHistoryProduct,
  type StationHistoryProductName,
  type StationHistoryShown
} from './stationHistoryTable.js';
import { SWOB_LICENCE_URL } from './swobReadings.js';

/** Largest station list the service accepts (3.0 MB measured). */
export const ECCC_DAILY_LIST_MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
/** Largest answer the service accepts for the values (157 kB measured for a year; the tool asks for 366 days at most). */
export const ECCC_DAILY_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Most rows of one answer: GeoMet's own limit. */
export const ECCC_DAILY_MAX_ROWS = 10_000;
/** Fewest usable stations of a list (8,205 on 2026-12-30). Below it, the list is refused. */
export const ECCC_DAILY_MIN_STATIONS = 5_000;
/** Most stations tried for one product. */
export const ECCC_DAILY_MAX_TRIES = 4;
/** Yesterday (UTC) is due from this UTC hour on. At 17 UTC, 87 of 100 stations had its high. */
export const ECCC_DAILY_DUE_UTC_HOUR = 18;
/** The last dates in the station list are up to this many days behind the values. */
export const ECCC_DAILY_LIST_LAG_DAYS = 3;
/** ECCC's day at a station that works around the clock ends at this UTC hour on the next date, from the date below on. */
const DAY_END_UTC_HOUR = 6;
const PRESENT_DAY_FROM = '1961-07-01';
/** Fixed message: the station list was not usable. */
export const ECCC_DAILY_LIST_UNUSABLE_MESSAGE = 'Canadian daily station list returned an unusable response';
/** Fixed message: the values were not usable. */
export const ECCC_DAILY_UNUSABLE_MESSAGE = 'Canadian daily station values returned an unusable response';

const box = (minLat: number, maxLat: number, minLon: number, maxLon: number): RequestBox => ({ minLat, maxLat, minLon, maxLon });

/** Where the section is asked for: see the module comment. */
export const ECCC_DAILY_AREA = {
  countryCodes: new Set(['ca']),
  // All of Canada, and much of the US: only for a place that brings the code itself.
  boxWithCode: box(41.6, 83.2, -141.1, -52.5),
  boxes: [
    // The territories and the far north, off Greenland. The Alaska Panhandle ends at 60.4 N.
    box(60.5, 75, -140.5, -60.5),
    box(75, 81, -140.5, -74.2),
    box(81, 82, -140.5, -65.7),
    box(82, 83.2, -140.5, -61.6),
    // The north of British Columbia east of the Panhandle, to Labrador.
    box(55, 60.5, -129.7, -52.6),
    box(54.6, 55, -129.9, -52.6),
    box(49.6, 54.6, -131, -52.6),
    box(51.5, 54.3, -133.5, -131),
    // The strip north of the 49th parallel, and Vancouver Island.
    box(49.1, 49.6, -128, -95.3),
    box(48.6, 49.1, -125.9, -123.4),
    box(48.42, 48.6, -124.3, -123.35),
    // North of Lake Superior, and Ontario and Quebec.
    box(48.4, 49.6, -89.2, -52.6),
    box(48.3, 48.7, -90.5, -89.2),
    box(47, 48.4, -84, -70),
    box(46.7, 47, -83.5, -70.4),
    box(45.6, 46.7, -82.4, -71.2),
    box(45.1, 45.6, -82.2, -71.6),
    box(44.5, 45.1, -82, -76.1),
    box(43.7, 44.5, -81.9, -76.8),
    box(44.2, 44.5, -76.8, -76.45),
    box(43.45, 43.7, -81.9, -79.25),
    box(43.1, 43.45, -82, -79.22),
    box(42.7, 43.1, -82, -79.4),
    box(42.25, 42.7, -82.4, -81.3),
    // The Atlantic provinces, around Saint-Pierre and Miquelon (46.7 to 47.2 N, 56.05 to 56.5 W).
    box(47.5, 48.4, -70, -52.6),
    box(47.2, 47.5, -66.9, -52.6),
    box(46.7, 47.2, -66.9, -56.5),
    box(46.7, 47.2, -56.05, -52.6),
    box(45, 46.7, -66.9, -52.6),
    box(43.2, 45, -66.5, -59)
  ]
} as const;

/** One station of the list. Days are whole UTC days. */
export interface EcccDailyStation {
  /** Seven digits and capital letters; it goes into a URL and a cache key. */
  stationId: string;
  /** Upstream text. Render it through `singleLineText`. */
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  firstDay: number;
  lastDay: number;
  /** The span of its hourly record, for an automatic or an aviation station that has one. Its day has stated hours. */
  hourly?: { firstDay: number; lastDay: number };
  /** False for an automatic aviation station. */
  givesPrecip: boolean;
}

export interface EcccDailyStationList {
  stations: EcccDailyStation[];
  /** False when an entry could not be read, so a station can be missing. */
  isWhole: boolean;
}

/** One day of a station. */
export interface EcccDay extends StationHistoryDay {
  /** ECCC says that it fell or may have fallen, or gives one sum for several days: there is no amount of this day. */
  hasUnclearAmount?: true;
}

export interface EcccDailyRequest {
  stationId: string;
  startDate: string;
  endDate: string;
}

/** ECCC's climate identifier: it goes into a URL and a cache key (G5). */
export function isEcccClimateId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9A-Z]{7}$/.test(id);
}

/** The number of days of a range that one answer can hold, else undefined. */
function daysOfRange(startDate: string, endDate: string): number | undefined {
  const start = isoDayNumber(startDate);
  const end = isoDayNumber(endDate);
  if (start === undefined || end === undefined || end < start) return undefined;
  const days = end - start + 1;
  return days < ECCC_DAILY_MAX_ROWS ? days : undefined;
}

/** Whether a range can be asked for: two real dates in order, and at most 9,999 days. */
export function isEcccDailyRange(startDate: string, endDate: string): boolean {
  return daysOfRange(startDate, endDate) !== undefined;
}

// ---------------------------------------------------------------------------
// The requests
// ---------------------------------------------------------------------------

/** The query of the national list. It holds nothing of the caller's. */
export function ecccStationParams(): Record<string, string | number> {
  return {
    f: 'json',
    limit: ECCC_DAILY_MAX_ROWS,
    properties: 'STATION_NAME,CLIMATE_IDENTIFIER,STATION_TYPE,ELEVATION,DLY_FIRST_DATE,DLY_LAST_DATE,HLY_FIRST_DATE,HLY_LAST_DATE'
  };
}

/** The query of one station's days. It holds no coordinate. The caller has tested the request. */
export function ecccDailyParams({ stationId, startDate, endDate }: EcccDailyRequest): Record<string, string | number | boolean> {
  return {
    f: 'json',
    CLIMATE_IDENTIFIER: stationId,
    datetime: `${startDate}/${endDate}`,
    // One row more than there are days, so that a whole answer has no `next` link.
    limit: (daysOfRange(startDate, endDate) ?? 0) + 1,
    skipGeometry: true,
    properties:
      'CLIMATE_IDENTIFIER,LOCAL_DATE,MAX_TEMPERATURE,MAX_TEMPERATURE_FLAG,MIN_TEMPERATURE,MIN_TEMPERATURE_FLAG,TOTAL_PRECIPITATION,TOTAL_PRECIPITATION_FLAG'
  };
}

// ---------------------------------------------------------------------------
// The two parsers
// ---------------------------------------------------------------------------

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The features of a whole answer. Anything cut, unnumbered or not a collection throws `message`. */
function wholeCollection(body: unknown, message: string): Fields[] {
  const refuse = (): never => {
    throw new Error(message);
  };
  if (!isObject(body) || body.type !== 'FeatureCollection' || !Array.isArray(body.features)) return refuse();
  const { features, numberMatched, numberReturned, links } = body;
  if (features.length > ECCC_DAILY_MAX_ROWS || numberMatched !== features.length || numberReturned !== features.length) return refuse();
  if (Array.isArray(links) && links.some((link) => isObject(link) && link.rel === 'next')) return refuse();
  return features.map((feature): Fields => (isObject(feature) ? feature : refuse()));
}

/** `2026-12-28 00:00:00` or `2026-12-28 13:00:00` as whole UTC days: the date alone. */
function dayOf(stamp: unknown): number | undefined {
  const match = typeof stamp === 'string' ? /^(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}:\d{2}$/.exec(stamp) : null;
  return match ? isoDayNumber(match[1]!) : undefined;
}

/** A pair of dates in order; null when both are empty; undefined when they cannot be read. */
function spanOf(first: unknown, last: unknown): { firstDay: number; lastDay: number } | null | undefined {
  if (first === null && last === null) return null;
  const firstDay = dayOf(first);
  const lastDay = dayOf(last);
  return firstDay === undefined || lastDay === undefined || lastDay < firstDay ? undefined : { firstDay, lastDay };
}

const STATION_KINDS = new Set<unknown>(['N/A', 'Climate-Staffed', 'Climate-Auto', 'Aviation-Staffed', 'Aviation-Auto']);
const AROUND_THE_CLOCK = new Set<unknown>(['Climate-Auto', 'Aviation-Staffed', 'Aviation-Auto']);

/**
 * The parser of the national list. A station with no daily values or no height is left out, and the list is still whole.
 * An entry that cannot be read or has an unknown kind makes the list not whole. So does a number that stands twice, whatever
 * else its entries hold: no entry with that number is used, because the values could be those of the other place.
 */
export function parseEcccDailyStations(body: unknown): EcccDailyStationList {
  const features = wholeCollection(body, ECCC_DAILY_LIST_UNUSABLE_MESSAGE);
  const rowOf = ({ properties }: Fields): Fields => (isObject(properties) ? properties : {});
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const feature of features) {
    const stationId = rowOf(feature).CLIMATE_IDENTIFIER;
    if (!isEcccClimateId(stationId)) continue;
    (seen.has(stationId) ? repeated : seen).add(stationId);
  }
  const stations: EcccDailyStation[] = [];
  let isWhole = repeated.size === 0;
  for (const feature of features) {
    const row = rowOf(feature);
    const { geometry } = feature;
    const stationId = row.CLIMATE_IDENTIFIER;
    const [longitude, latitude] = isObject(geometry) && Array.isArray(geometry.coordinates) ? (geometry.coordinates as unknown[]) : [];
    const daily = spanOf(row.DLY_FIRST_DATE, row.DLY_LAST_DATE);
    const hourly = spanOf(row.HLY_FIRST_DATE, row.HLY_LAST_DATE);
    if (
      !isEcccClimateId(stationId) || typeof row.STATION_NAME !== 'string' || !isPlausiblePosition(latitude, longitude) ||
      !STATION_KINDS.has(row.STATION_TYPE) || daily === undefined || hourly === undefined
    ) {
      isWhole = false;
      continue;
    }
    const elevationM = valueInRange(decimalOf(row.ELEVATION), MEASURED_ELEVATION_RANGE_M);
    if (repeated.has(stationId) || daily === null || elevationM === undefined || elevationM === 0) continue;
    stations.push({
      stationId,
      name: row.STATION_NAME,
      latitude: latitude as number,
      longitude: longitude as number,
      elevationM,
      ...daily,
      ...(hourly && AROUND_THE_CLOCK.has(row.STATION_TYPE) ? { hourly } : {}),
      givesPrecip: row.STATION_TYPE !== 'Aviation-Auto'
    });
  }
  if (stations.length < ECCC_DAILY_MIN_STATIONS) throw new Error(ECCC_DAILY_LIST_UNUSABLE_MESSAGE);
  return { stations, isWhole };
}

/** A temperature with no flag, or an estimated one. */
function temperatureOf(value: unknown, flag: unknown): { value: number | null; estimated: boolean } {
  const isGiven = typeof value === 'number' && (flag === null || flag === 'E');
  return { value: isGiven ? value : null, estimated: isGiven && flag === 'E' };
}

/** What the amount and its flag say: see the module comment. */
function amountOf(value: unknown, flag: unknown): Pick<EcccDay, 'precipMm' | 'trace' | 'estimatedPrecip' | 'hasUnclearAmount'> {
  if (flag === 'T') return { precipMm: value === 0 ? 0 : null, trace: value === 0 };
  if (flag === 'A' || flag === 'C' || flag === 'F' || flag === 'L') return { precipMm: null, trace: false, hasUnclearAmount: true };
  const precipMm = flag === null || flag === 'E' ? plausibleAmount(typeof value === 'number' ? value : null) : null;
  return { precipMm, trace: false, ...(flag === 'E' && precipMm !== null && { estimatedPrecip: true }) };
}

/**
 * The parser of one station's days, ascending. Refused: an answer that is not whole, and a row of another station, of a
 * day that was not asked for or cannot be read, or of a day that stands twice.
 *
 * @param receivedMs The clock at receipt. A day that was not over then is dropped.
 */
export function ecccDaysParser(request: EcccDailyRequest, receivedMs: () => number): (body: unknown) => EcccDay[] {
  const first = isoDayNumber(request.startDate);
  const last = isoDayNumber(request.endDate);
  return (body) => {
    const days = new Map<number, EcccDay>();
    const lastEnded = (receivedMs() / 3_600_000 - DAY_END_UTC_HOUR) / 24 - 1;
    for (const { properties } of wholeCollection(body, ECCC_DAILY_UNUSABLE_MESSAGE)) {
      const row = isObject(properties) ? properties : {};
      const day = dayOf(row.LOCAL_DATE);
      if (
        row.CLIMATE_IDENTIFIER !== request.stationId || day === undefined || first === undefined || last === undefined ||
        day < first || day > last || days.has(day)
      ) {
        throw new Error(ECCC_DAILY_UNUSABLE_MESSAGE);
      }
      const high = temperatureOf(row.MAX_TEMPERATURE, row.MAX_TEMPERATURE_FLAG);
      const low = temperatureOf(row.MIN_TEMPERATURE, row.MIN_TEMPERATURE_FLAG);
      days.set(day, {
        date: dayText(day),
        ...plausibleHighLow(high.value, low.value),
        ...(high.estimated && { estimatedHigh: true }),
        ...(low.estimated && { estimatedLow: true }),
        ...amountOf(row.TOTAL_PRECIPITATION, row.TOTAL_PRECIPITATION_FLAG)
      });
    }
    return [...days].filter(([day]) => day <= lastEnded).sort(([a], [b]) => a - b).map(([, day]) => day);
  };
}

// ---------------------------------------------------------------------------
// The choice of stations
// ---------------------------------------------------------------------------

export interface EcccDailyCandidate {
  station: EcccDailyStation;
  distanceKm: number;
}

/** What the section is about. */
export interface EcccHistoryRange {
  tableDates: readonly string[];
  requestedDays: number;
  nowMs: number;
}

const lastDueOf = ({ nowMs }: EcccHistoryRange): string => lastDueDate(nowMs, ECCC_DAILY_DUE_UTC_HOUR);

/**
 * The stations in reach whose listed period can hold enough of the due days, nearest first. A closed station answers
 * with empty rows, so it would only use up a try. No cut here: the height comes first.
 */
export function listEcccCandidates(
  stations: readonly EcccDailyStation[],
  latitude: number,
  longitude: number,
  range: EcccHistoryRange
): EcccDailyCandidate[] {
  const lastDue = lastDueOf(range);
  const due = range.tableDates.filter((date) => date <= lastDue);
  const wanted = (due.length > 0 ? due : range.tableDates).map((date) => isoDayNumber(date)!);
  const least = Math.max(1, Math.ceil(STATION_HISTORY_MIN_COVERAGE * wanted.length));
  return stationsInReach(stations, latitude, longitude).filter(
    ({ station: { firstDay, lastDay } }) =>
      wanted.filter((day) => day >= firstDay && day <= lastDay + ECCC_DAILY_LIST_LAG_DAYS).length >= least
  );
}

/** The first four candidates near the point's elevation that can give the product. */
export function limitEcccCandidates(
  candidates: readonly EcccDailyCandidate[],
  product: StationHistoryProductName,
  elevationM: number
): EcccDailyCandidate[] {
  return candidates
    .filter(({ station }) => isNearElevation(station.elevationM, elevationM) && (product === 'temperature' || station.givesPrecip))
    .slice(0, ECCC_DAILY_MAX_TRIES);
}

/** A station's product, with what its notes need. */
export interface EcccProduct extends StationHistoryProduct {
  days: readonly EcccDay[];
  hourly?: { firstDay: number; lastDay: number };
}

/** The station's product when its values reach the coverage, else undefined. */
export function ecccProduct(
  product: StationHistoryProductName,
  { station, distanceKm }: EcccDailyCandidate,
  days: readonly EcccDay[],
  range: EcccHistoryRange
): EcccProduct | undefined {
  if (!hasStationHistoryCoverage(days, product, range.tableDates, lastDueOf(range))) return undefined;
  const { stationId, name, elevationM, hourly } = station;
  return { stationId, name, distanceKm, elevationM, days, ...(hourly && { hourly }) };
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

const HEADING = 'Measured at climate stations (Environment Canada)';
const CREDIT =
  'Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server End-use ' +
  `Licence of Environment and Climate Change Canada. Licence: ${SWOB_LICENCE_URL}. This server chose the stations and days and converted the units.`;
const OLD_HOURS =
  "At stations that worked around the clock, ECCC's day ended at 06:00 UTC on the next day from 1 July 1961 on. Before that, high and " +
  'precipitation ended at 12:00 UTC on the next day and the low at 00:00 UTC, and before June 1957 half an hour later.';

/**
 * Whether ECCC states the hours of all these days: the station has an hourly record over them, in the present form of the day.
 * The lag of the list counts only for a record that still runs. One that has ended does not cover its last date, because that
 * day ends at 06:00 UTC on the next one.
 */
function hasStatedHours(hourly: EcccProduct['hourly'], dates: readonly string[], nowMs: number): boolean {
  const [first, last] = [dates[0], dates.at(-1)];
  if (hourly === undefined || first === undefined || last === undefined || first < PRESENT_DAY_FROM) return false;
  const isRunning = hourly.lastDay >= dayOfInstant(nowMs) - ECCC_DAILY_LIST_LAG_DAYS;
  const lastDay = hourly.lastDay + (isRunning ? ECCC_DAILY_LIST_LAG_DAYS : -1);
  return isoDayNumber(first)! >= hourly.firstDay && isoDayNumber(last)! <= lastDay;
}

function hoursNotes(
  { temperatureLabel, temperatureDates, precipDates }: StationHistoryShown,
  temperature: EcccProduct | undefined,
  precip: EcccProduct | undefined,
  nowMs: number
): string[] {
  const parts = [
    ...(temperatureLabel ? [{ label: temperatureLabel, isPlural: temperatureLabel === 'High and low', dates: temperatureDates, hourly: temperature?.hourly }] : []),
    ...(precipDates.length > 0 ? [{ label: 'Precipitation', isPlural: false, dates: precipDates, hourly: precip?.hourly }] : [])
  ];
  const stated = parts.filter(({ hourly, dates }) => hasStatedHours(hourly, dates, nowMs));
  const others = parts.filter((part) => !stated.includes(part));
  const join = (list: typeof parts): string =>
    list.map(({ label }, index) => (index === 0 ? label : label.toLowerCase())).join(' and ').replace('High and low and', 'High, low and');
  const notes: string[] = [];
  if (stated.length > 0) {
    const verb = stated.length > 1 || stated[0]!.isPlural ? 'cover' : 'covers';
    notes.push(
      `${join(stated)} ${verb} 06:00 UTC on the date to 06:00 UTC on the next day, as ECCC states for stations that work around the clock. These are not local calendar days.`
    );
  }
  if (others.length > 0) {
    notes.push(
      `${join(others)}: the data does not say at which hours the values were read. ECCC states that, at a station with no hourly reports, high and precipitation in general end with the morning reading of the next day and the low with the afternoon reading of the date. A station read once a day has calendar days.`
    );
  }
  if (parts.some(({ dates }) => dates[0]! < PRESENT_DAY_FROM)) notes.push(OLD_HOURS);
  return notes;
}

/** The line for the days on which ECCC says that it fell, or may have, but gives no amount of the day. */
function unclearNote(precip: EcccProduct | undefined, tableDates: readonly string[]): string[] {
  const dates = new Set(tableDates);
  const count = (precip?.days ?? []).filter((day) => day.hasUnclearAmount && dates.has(day.date)).length;
  if (count === 0) return [];
  return [
    `Precipitation on ${count === 1 ? '1 day' : `${count} days`} reads "no value" although it fell or may have fallen: ECCC marks the amount as uncertain, or gives one sum for several days. The total leaves it out.`
  ];
}

/** The section, or `''`. */
export function formatEcccHistory(
  temperature: EcccProduct | undefined,
  precip: EcccProduct | undefined,
  { tableDates, requestedDays, nowMs }: EcccHistoryRange,
  prefs: UnitPreferences
): string {
  return formatStationHistory(
    {
      heading: HEADING,
      ...(temperature ? { temperature } : {}),
      ...(precip ? { precip } : {}),
      tableDates,
      requestedDays,
      notes: (shown) => ({
        hours: hoursNotes(shown, temperature, precip, nowMs),
        later: shown.precipDates.length > 0 ? unclearNote(precip, tableDates) : []
      }),
      traceNote: 'trace: less than 0.2 mm.',
      estimatedNote: '† estimated by ECCC, not measured. A total has the mark when at least one of its days was estimated.',
      credit: CREDIT
    },
    prefs
  );
}
