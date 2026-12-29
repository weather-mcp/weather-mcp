/**
 * Daily station values of the Finnish Meteorological Institute (open data WFS, daily observations): the two requests,
 * the two parsers, the choice of stations and the section's notes. Pure, zero I/O. `FmiDailyService` fetches;
 * `fmiCoverage.ts` reads an answer; `stationHistoryTable.ts` owns the limits, the coverage and the text.
 *
 * Posture (G4, G8, G197, G206, G262, G272, G274, G281, G349, G410, G418):
 * - **The station list is one day of the whole country,** the last due day of the range: places and heights of that
 *   day, closed stations included. No value of it leaves the parser. It is refused when it holds too few stations.
 * - **A closed station is not asked for.** FMI refuses the whole request for one number that it does not know, so the
 *   candidates are cut to the stations of the newest national day (`keepPresentFmiStations`).
 * - **`-1` is "no precipitation" and `0` is "less than 0.1 mm"**, as FMI's page says. The first reads as 0, the second
 *   as a trace. Any other negative number is no value.
 * - **A `-1` counts only on a day with a temperature, and a station with no temperature is not asked for amounts.**
 *   Stations that measure only rain have `-1` on wet days too: on 3 to 7 % of the days on which their four nearest
 *   neighbours all had 1 mm or more (days of 1961, 1975, 1995 and 2010; once at 2 km from a station with 1.7 mm).
 *   Stations with a temperature had one such day in 472 (the same years and 2025). A wet day must never read as dry.
 * - Seconds before 1970 are negative. A day is 00:00:00Z of the date.
 * - The place of a day comes from its own row, so a station that moved is measured from its last place.
 * - The values are refused, and so never cached, when they could be read wrongly: a row that cannot be read, a time that is
 *   no day of the range, or a station that was not asked for. A station that is not in the answer has no days.
 */

import type { UnitPreferences } from '../config/units.js';
import { calculateDistance } from './distance.js';
import { parseFmiCoverage, type FmiCoverage, type FmiCoverageRow, type FmiCoverageSpec } from './fmiCoverage.js';
import { MEASURED_ELEVATION_RANGE_M, valueInRange } from './measuredNearby.js';
import {
  STATION_HISTORY_MOVED_KM,
  STATION_HISTORY_RADIUS_KM,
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
import { longDate } from './stationHistoryText.js';

/** Largest national day the service accepts (432 kB measured, for 1961). */
export const FMI_DAILY_LIST_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Largest answer the service accepts for the values (128 kB measured for four stations and a year). */
export const FMI_DAILY_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Most rows of either answer. Eight stations and a year are 2,928; a national day had 651 at most. */
export const FMI_DAILY_MAX_ROWS = 4_000;
/** Fewest stations of a national day (241 in 2026, 420 in 1961). Below it, the day is refused. */
export const FMI_DAILY_MIN_STATIONS = 100;
/** The same for days before 1959: 170 stations on 1 January 1940, 159 on 31 December 1944. */
export const FMI_DAILY_MIN_OLD_STATIONS = 79;
const OLD_STATIONS_BEFORE = '1959-01-01';
/** A recent national day with fewer stations with a high than this is kept for minutes only (187 seen). */
export const FMI_DAILY_WHOLE_TEMPERATURES = 150;
/** The same for amounts (171 seen), which arrive later than the temperatures. */
export const FMI_DAILY_WHOLE_AMOUNTS = 135;
/** The two numbers above hold for days this recent. Older ones have other, lower numbers. */
const RECENT_LIST_DAYS = 3;
/** Most stations tried for one product. */
export const FMI_DAILY_MAX_TRIES = 4;
/** Most stations in one request: other ones for each product. */
export const FMI_DAILY_MAX_STATIONS_ASKED = 2 * FMI_DAILY_MAX_TRIES;
/** Yesterday (UTC) is due from this UTC hour on. */
export const FMI_DAILY_DUE_UTC_HOUR = 12;
/**
 * From this date on the marks for "none" and "trace" were compared with a second file, NOAA's daily values of Helsinki
 * Kaisaniemi: none of the 161 days with `-1` in the year from this date has an amount there.
 */
export const FMI_MARKS_CHECKED_FROM = '1958-07-01';
/** Fixed message: the national day was not usable. */
export const FMI_DAILY_LIST_UNUSABLE_MESSAGE = 'Finnish daily station list returned an unusable response';
/** Fixed message: the values were not usable. */
export const FMI_DAILY_UNUSABLE_MESSAGE = 'Finnish daily station values returned an unusable response';

const STORED_QUERY = 'fmi::observations::weather::daily::multipointcoverage';
/** The whole country, a constant: west, south, east, north. Never built from a point. */
const COUNTRY_BOX = '19,59,32,71';
const FIELDS = ['tmax', 'tmin', 'rrday', 'elevation'] as const;
type Field = (typeof FIELDS)[number];
type Row = FmiCoverageRow<Field>;

const specOf = (maxBytes: number, message: string): FmiCoverageSpec<Field> => ({
  fields: FIELDS,
  maxRows: FMI_DAILY_MAX_ROWS,
  maxBytes,
  message,
  // Loose on purpose: a row with another text is counted, and the answer is then refused. The day is tested below.
  isTimeText: (text) => /^-?\d{1,11}$/.test(text)
});
const LIST_COVERAGE = specOf(FMI_DAILY_LIST_MAX_RESPONSE_BYTES, FMI_DAILY_LIST_UNUSABLE_MESSAGE);
const VALUES_COVERAGE = specOf(FMI_DAILY_MAX_RESPONSE_BYTES, FMI_DAILY_UNUSABLE_MESSAGE);

/** One station as it stood on the national day. */
export interface FmiDailyStation {
  /** Four to eight digits; it goes into a URL and a cache key. */
  stationId: string;
  /** Upstream text. Render it through `singleLineText`. */
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  hasTemperature: boolean;
  hasAmount: boolean;
}

/** One day of the whole country. */
export interface FmiNationalDay {
  /** Whole UTC days. */
  day: number;
  stations: FmiDailyStation[];
  /** How many stations of the answer have a high, and how many an amount or a `-1`, whoever measured it. */
  withTemperature: number;
  withAmount: number;
  /** An entry could not be read, so a station can be missing. */
  isDamaged?: true;
}

/** One day of a station, with the place of that day. */
export interface FmiDay extends StationHistoryDay {
  name: string;
  latitude: number;
  longitude: number;
  /** Absent when the row has none. */
  elevationM?: number;
}

/** What was asked for. The parser needs it to refuse an answer to another question. */
export interface FmiDailyRequest {
  stationIds: readonly string[];
  startDate: string;
  endDate: string;
}

/** A station number as text, and nothing else: it goes into a URL and a cache key (G5). */
export function isFmiStationId(id: unknown): id is string {
  return typeof id === 'string' && /^\d{4,8}$/.test(id);
}

// ---------------------------------------------------------------------------
// The requests
// ---------------------------------------------------------------------------

function queryOf(startDate: string, endDate: string): Record<string, string> {
  return {
    service: 'WFS',
    version: '2.0.0',
    request: 'getFeature',
    storedquery_id: STORED_QUERY,
    parameters: FIELDS.join(','),
    starttime: `${startDate}T00:00:00Z`,
    endtime: `${endDate}T00:00:00Z`
  };
}

/** The query for one day of the whole country. The box is the same for every caller. */
export function fmiNationalParams(date: string): Record<string, string> {
  return { ...queryOf(date, date), bbox: COUNTRY_BOX };
}

/** The query of the values without the station numbers. It holds no coordinate. */
export function fmiDailyParams({ startDate, endDate }: FmiDailyRequest): Record<string, string> {
  return queryOf(startDate, endDate);
}

/**
 * The station numbers as the start of a query. FMI wants the name repeated, and axios would write an array as
 * `fmisid[]`, so they are part of the path. The caller has tested each number.
 */
export function fmiStationsQuery(stationIds: readonly string[]): string {
  return stationIds.map((id) => `fmisid=${id}`).join('&');
}

// ---------------------------------------------------------------------------
// The two parsers
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

/** The UTC day of a row at 00:00:00Z, else undefined. */
function dayOfRow({ timeMs }: Row): number | undefined {
  return timeMs % DAY_MS === 0 ? timeMs / DAY_MS : undefined;
}

/**
 * What `rrday` says: `-1` is none and `0` is less than 0.1 mm. A `-1` with no temperature beside it that is
 * shown is no value: see the module comment.
 */
function amountOf({ rrday, tmax, tmin }: Row['values']): { precipMm: number | null; trace: boolean } {
  if (rrday === -1) {
    const { high, low } = plausibleHighLow(tmax, tmin);
    return { precipMm: high === null && low === null ? null : 0, trace: false };
  }
  const precipMm = plausibleAmount(rrday);
  return { precipMm, trace: precipMm === 0 };
}

const heightOf = (row: Row): number | undefined => valueInRange(row.values.elevation, MEASURED_ELEVATION_RANGE_M);

/** The rows by station number, in the order of the answer. */
function byStation(rows: readonly Row[]): Map<string, Row[]> {
  const found = new Map<string, Row[]>();
  for (const row of rows) {
    const held = found.get(row.stationId);
    if (held === undefined) found.set(row.stationId, [row]);
    else held.push(row);
  }
  return found;
}

/** Whether two rows of one station and day say the same. */
function isSameRow(a: Row, b: Row): boolean {
  return (
    a.latitude === b.latitude &&
    a.longitude === b.longitude &&
    FIELDS.every((field) => a.values[field] === b.values[field])
  );
}

/**
 * The parser of the national day. Refused: every refusal of the reader core, no station at all, a time that is not the
 * day asked for, and fewer stations than the least for that date. A station with no height, or with two different rows,
 * is left out, and still counts as one of the stations. An entry with no usable number or place does not, and the list is
 * then marked as damaged.
 */
export function fmiNationalParser(date: string): (body: unknown) => FmiNationalDay {
  const asked = isoDayNumber(date);
  const unusable = (): Error => new Error(FMI_DAILY_LIST_UNUSABLE_MESSAGE);
  return (body) => {
    if (asked === undefined) throw unusable();
    const { rows, badTimeRows, unlistedRows, badPlaceRows } = parseFmiCoverage(body, LIST_COVERAGE);
    if (badTimeRows > 0 || rows.some((row) => dayOfRow(row) !== asked)) throw unusable();
    const found = byStation(rows);
    const least = date < OLD_STATIONS_BEFORE ? FMI_DAILY_MIN_OLD_STATIONS : FMI_DAILY_MIN_STATIONS;
    if (found.size < least) throw unusable();

    const national: FmiNationalDay = { day: asked, stations: [], withTemperature: 0, withAmount: 0, ...(unlistedRows + badPlaceRows > 0 && { isDamaged: true }) };
    for (const [stationId, [first, ...others]] of found) {
      const hasTemperature = plausibleHighLow(first.values.tmax, first.values.tmin).high !== null;
      const hasAmount = amountOf(first.values).precipMm !== null;
      if (hasTemperature) national.withTemperature++;
      if (hasAmount || first.values.rrday === -1) national.withAmount++;
      const elevationM = heightOf(first);
      if (elevationM === undefined || !isFmiStationId(stationId) || others.some((row) => !isSameRow(first, row))) continue;
      const { name, latitude, longitude } = first;
      national.stations.push({ stationId, name, latitude, longitude, elevationM, hasTemperature, hasAmount });
    }
    return national;
  };
}

/**
 * Whether a national day can be kept for long. A day of the last three can still lack values, amounts most of all,
 * and a station without one would not be a candidate. A damaged list of any day can lack a station.
 */
export function isWholeFmiNationalDay({ day, withTemperature, withAmount, isDamaged }: FmiNationalDay, nowMs: number): boolean {
  if (isDamaged) return false;
  if (day < dayOfInstant(nowMs) - RECENT_LIST_DAYS) return true;
  return withTemperature >= FMI_DAILY_WHOLE_TEMPERATURES && withAmount >= FMI_DAILY_WHOLE_AMOUNTS;
}

/**
 * The parser of the values. It gives the days of each station by number, ascending. A row that cannot be read refuses
 * the answer, because its day would read `no value`. Two different rows for one day are no value for that day.
 */
export function fmiDaysParser(request: FmiDailyRequest): (body: unknown) => Map<string, FmiDay[]> {
  const unusable = (): Error => new Error(FMI_DAILY_UNUSABLE_MESSAGE);
  const startDay = isoDayNumber(request.startDate);
  const endDay = isoDayNumber(request.endDate);
  const asked = new Set(request.stationIds);
  return (body) => {
    if (startDay === undefined || endDay === undefined) throw unusable();
    const { rows, badTimeRows, unlistedRows, badPlaceRows }: FmiCoverage<Field> = parseFmiCoverage(body, VALUES_COVERAGE);
    if (badTimeRows + unlistedRows + badPlaceRows > 0) throw unusable();

    const found = new Map<string, FmiDay[]>();
    for (const [stationId, own] of byStation(rows)) {
      if (!asked.has(stationId)) throw unusable();
      const days = new Map<number, { row: Row; differs: boolean }>();
      for (const row of own) {
        const day = dayOfRow(row);
        if (day === undefined || day < startDay || day > endDay) throw unusable();
        const held = days.get(day);
        if (held === undefined) days.set(day, { row, differs: false });
        else held.differs ||= !isSameRow(held.row, row);
      }
      found.set(
        stationId,
        [...days]
          .sort(([a], [b]) => a - b)
          .map(([day, { row, differs }]) => {
            const { name, latitude, longitude } = row;
            const values = differs ? {} : row.values;
            const elevationM = heightOf(row);
            return {
              date: dayText(day),
              ...plausibleHighLow(values.tmax, values.tmin),
              ...amountOf(values),
              name,
              latitude,
              longitude,
              ...(elevationM === undefined ? {} : { elevationM })
            };
          })
      );
    }
    return found;
  };
}

// ---------------------------------------------------------------------------
// The choice of stations
// ---------------------------------------------------------------------------

export interface FmiDailyCandidate {
  station: FmiDailyStation;
  distanceKm: number;
}

/** The numbers of the stations to try for each product, nearest first. */
export type FmiDailyTries = Record<StationHistoryProductName, string[]>;

/** The stations with a high in reach of the point, nearest first. No cut here: the height comes first. */
export function listFmiCandidates(
  stations: readonly FmiDailyStation[],
  latitude: number,
  longitude: number
): FmiDailyCandidate[] {
  return stationsInReach(
    stations.filter((station) => station.hasTemperature),
    latitude,
    longitude
  );
}

/** For each product the first four candidates near the point's elevation that had a value of it on the national day. */
export function limitFmiCandidates(candidates: readonly FmiDailyCandidate[], elevationM: number): FmiDailyTries {
  const near = candidates.filter(({ station }) => isNearElevation(station.elevationM, elevationM));
  const first = (list: readonly FmiDailyCandidate[]): string[] =>
    list.slice(0, FMI_DAILY_MAX_TRIES).map(({ station }) => station.stationId);
  return { temperature: first(near), precip: first(near.filter(({ station }) => station.hasAmount)) };
}

/** The national day that a range is answered with: its last day, or the last due one when that is earlier. */
export function fmiNationalDate(lastDate: string, nowMs: number): string {
  const lastDue = fmiPresentDate(nowMs);
  return lastDue < lastDate ? lastDue : lastDate;
}

/** The newest due national day: its stations are the ones that work now. */
export function fmiPresentDate(nowMs: number): string {
  return lastDueDate(nowMs, FMI_DAILY_DUE_UTC_HOUR);
}

/**
 * The candidates that still work. FMI refuses a whole request when it does not know one number in it ("Unknown 'fmisid'
 * value!", status 400), and it does not know the numbers of many closed stations, although its old national days hold
 * them. So a number is asked for only when the newest national day has it too.
 */
export function keepPresentFmiStations(
  candidates: readonly FmiDailyCandidate[],
  present: readonly FmiDailyStation[]
): FmiDailyCandidate[] {
  const numbers = new Set(present.map(({ stationId }) => stationId));
  return candidates.filter(({ station }) => numbers.has(station.stationId));
}

/** What the section is about. */
export interface FmiHistoryRange {
  latitude: number;
  longitude: number;
  tableDates: readonly string[];
  requestedDays: number;
  nowMs: number;
}

/**
 * The first of the tried stations with values on enough due days, or undefined. Its place is that of the last day with
 * a value of the product, and is tested again: the station can have moved out of reach, or have no height that day.
 */
function productOf(
  product: StationHistoryProductName,
  stationIds: readonly string[],
  daysById: ReadonlyMap<string, readonly FmiDay[]>,
  { latitude, longitude, tableDates, nowMs }: FmiHistoryRange,
  elevationM: number
): StationHistoryProduct | undefined {
  const lastDue = lastDueDate(nowMs, FMI_DAILY_DUE_UTC_HOUR);
  for (const stationId of stationIds) {
    const days = daysById.get(stationId) ?? [];
    if (!hasStationHistoryCoverage(days, product, tableDates, lastDue)) continue;
    const valued = days.filter((day) => (product === 'precip' ? day.precipMm !== null : day.high !== null || day.low !== null));
    const last = valued.at(-1);
    if (last?.elevationM === undefined) continue;
    const distanceKm = calculateDistance(latitude, longitude, last.latitude, last.longitude);
    if (!(distanceKm <= STATION_HISTORY_RADIUS_KM) || !isNearElevation(last.elevationM, elevationM)) continue;
    const places = [...new Map(valued.map((day) => [`${day.latitude} ${day.longitude}`, day])).values()];
    return {
      stationId,
      name: last.name,
      distanceKm,
      elevationM: last.elevationM,
      moved: places.some((a) =>
        places.some((b) => calculateDistance(a.latitude, a.longitude, b.latitude, b.longitude) >= STATION_HISTORY_MOVED_KM)
      ),
      days
    };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

const HEADING = 'Measured by FMI stations (Finland)';
const CREDIT =
  'Source: Finnish Meteorological Institute, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.';
const OLD_MARKS = `FMI explains its marks for a day with no precipitation and for a trace on its present data. This server could not check them for dates before ${longDate(FMI_MARKS_CHECKED_FROM)}.`;

/** The hours as FMI states them: 8 p.m. to 8 p.m. and 8 a.m. to 8 a.m. in winter time, one hour later in summer time. */
function hoursNote({ temperatureLabel, precipDates }: StationHistoryShown): string {
  const verb = temperatureLabel === 'High and low' ? 'cover' : 'covers';
  return [
    ...(temperatureLabel ? [`${temperatureLabel} ${verb} 18:00 UTC on the day before to 18:00 UTC on the date.`] : []),
    ...(precipDates.length > 0 ? ['Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day.'] : []),
    'These are not local calendar days.'
  ].join(' ');
}

/** The section, or `''`. */
export function formatFmiHistory(
  tries: FmiDailyTries,
  daysById: ReadonlyMap<string, readonly FmiDay[]>,
  range: FmiHistoryRange,
  elevationM: number,
  prefs: UnitPreferences
): string {
  const { tableDates, requestedDays } = range;
  const temperature = productOf('temperature', tries.temperature, daysById, range, elevationM);
  const precip = productOf('precip', tries.precip, daysById, range, elevationM);
  const dates = new Set(tableDates);
  // A trace has the amount 0 too.
  const hasOldMark = (precip?.days ?? []).some(
    (day) => day.precipMm === 0 && day.date < FMI_MARKS_CHECKED_FROM && dates.has(day.date)
  );
  return formatStationHistory(
    {
      heading: HEADING,
      ...(temperature ? { temperature } : {}),
      ...(precip ? { precip } : {}),
      tableDates,
      requestedDays,
      notes: (shown) => ({ hours: [hoursNote(shown)], later: hasOldMark ? [OLD_MARKS] : [] }),
      traceNote: 'trace: less than 0.1 mm.',
      credit: CREDIT
    },
    prefs
  );
}
