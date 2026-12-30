/**
 * Daily station values of the Danish Meteorological Institute (DMI, open data, `climateData`) for Denmark and
 * Greenland, and the hourly measurements (`metObs`) that each of them must agree with: the queries, the three parsers,
 * the test of a day, the choice of stations and the section's notes. Pure, zero I/O. `DmiDailyService` fetches;
 * `stationHistoryTable.ts` owns the limits, the coverage and the text.
 *
 * Posture (G4, G5, G8, G162, G197, G262, G272, G274, G281, G420):
 * - **DMI's daily values are not all measured.** Its pages say that missing and wrong values are replaced by
 *   interpolation between other stations (in Greenland by an estimate made by hand), and no field says which. Station
 *   06052 had no hourly measurement in all of 2025 and 365 daily highs. So a daily value is used only when the
 *   station's own hourly values are there for every hour of its day and give the same number: the highest of the hourly
 *   highs, the lowest of the hourly lows, or the sum of the hourly amounts. Every other day is no value.
 * - **The hours of a day are DMI's own statement, and each row is tested against it** (`from` and `to`): the local day in
 *   Denmark (23 or 25 hours when the clocks change), and 06:00 to 06:00 UTC in Greenland. A row with other hours is no value.
 * - **The Faroe Islands are left out.** DMI states 06:00 to 06:00 UTC there too, but the amounts of 2025 in Tórshavn
 *   are the sums from 00:00 to 24:00 UTC (285 of 285 whole days; 105 of 288 at the stated hours).
 * - **The day that still runs is in the answer** with the hours so far, and a value can be computed before its day
 *   ends. A value computed before the end of its day is not used.
 * - **`-0.1` is a trace**, as DMI's page says. Any other negative amount is no value.
 * - A station has one entry for each period of its life, with the place and height of that time. The last one in the range
 *   counts, and a height of 999 is DMI's "not known".
 * - `geometry` can be null in old rows. No place is read from a row of values.
 */

import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import { expectedDates } from './acisObserved.js';
import { calculateDistance } from './distance.js';
import {
  DMI_HEIGHT_FILLER,
  dmiFeaturesOf,
  dmiInstantMs,
  dmiPlaceOf,
  dmiStationIdOf,
  isDmiFields
} from './dmiObservations.js';
import { MEASURED_ELEVATION_RANGE_M, valueInRange } from './measuredNearby.js';
import {
  STATION_HISTORY_MOVED_KM,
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
import { singleLineText } from './upstreamText.js';

/** Largest station list the service accepts (549 kB measured, for a day of 1995). */
export const DMI_DAILY_LIST_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
/** Largest answer of daily values the service accepts (165 kB measured for a year). */
export const DMI_DAILY_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Largest answer of hourly values the service accepts, unpacked (2.4 MB measured for a year, 330 kB on the wire). */
export const DMI_HOURLY_MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
/** The limits in the queries. An answer that reaches its limit is refused: a part of it can be missing. */
const LIST_LIMIT = 10_000;
/** A year has 366 days. */
const DAYS_LIMIT = 1_000;
/** A year has 8,784 hours. */
const HOURS_LIMIT = 10_000;
/** Fewest usable entries of the station list (173 on 30 December 2026). Below it, the list is refused. */
export const DMI_DAILY_MIN_STATIONS = 50;
/** Most stations tried for one product. */
export const DMI_DAILY_MAX_TRIES = 3;
/** Yesterday (UTC) is due from this UTC hour on. Greenland's day ends at 06:00 UTC and is computed at about 08:00. */
export const DMI_DAILY_DUE_UTC_HOUR = 12;

/** Fixed messages: an answer was not usable. */
export const DMI_DAILY_LIST_UNUSABLE_MESSAGE = 'Danish daily station list returned an unusable response';
export const DMI_DAILY_UNUSABLE_MESSAGE = 'Danish daily station values returned an unusable response';
export const DMI_HOURLY_UNUSABLE_MESSAGE = 'Danish hourly station values returned an unusable response';

/** The two countries, as DMI writes them. */
export type DmiCountry = 'DNK' | 'GRL';
export type DmiElement = 'high' | 'low' | 'precip';

/** DMI's names of each element: the daily value, and the hourly one that it is made of. */
const PARAMETERS: Readonly<Record<DmiElement, { daily: string; hourly: string }>> = {
  high: { daily: 'max_temp_w_date', hourly: 'temp_max_past1h' },
  low: { daily: 'min_temp', hourly: 'temp_min_past1h' },
  precip: { daily: 'acc_precip', hourly: 'precip_past1h' }
};
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** What DMI writes for precipitation of less than 0.1 mm. */
const TRACE = -0.1;
/** Two numbers with one decimal are the same when they differ by less than this. */
const SAME = 0.051;
/** How far a number of hundredths can be from a whole one. The rest is the noise of a decimal in binary. */
const HUNDREDTH_NOISE = 1e-6;

/** One station, as it stood in the last part of the range. */
export interface DmiDailyStation {
  /** One to nine digits; it goes into a URL and a cache key. */
  stationId: string;
  /** Upstream text. Render it through `singleLineText`. */
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  country: DmiCountry;
  hasTemperature: boolean;
  hasAmount: boolean;
  /** It stood at another place at some time in the range. */
  moved?: true;
}

/** What is asked for: one element of one station. The parsers need it to refuse an answer to another question. */
export interface DmiDailyRequest {
  stationId: string;
  country: DmiCountry;
  element: DmiElement;
  /** `YYYY-MM-DD`, both inclusive. */
  startDate: string;
  endDate: string;
}

/** An amount or a temperature of one day, by its date. A trace has the value 0. */
export interface DmiDayValue {
  value: number;
  trace: boolean;
}
export type DmiDayValues = ReadonlyMap<string, DmiDayValue>;

/** Whether a request can be sent: its parts go into a URL and a cache key (G5). */
export function isDmiDailyRequest({ stationId, startDate, endDate }: DmiDailyRequest): boolean {
  return dmiStationIdOf(stationId) !== undefined && isDmiDailyRange(startDate, endDate);
}

/** Whether two texts are real dates in order. */
export function isDmiDailyRange(startDate: string, endDate: string): boolean {
  const start = isoDayNumber(startDate);
  const end = isoDayNumber(endDate);
  return start !== undefined && end !== undefined && start <= end;
}

// ---------------------------------------------------------------------------
// The hours of a day
// ---------------------------------------------------------------------------

/** The start of DMI's day, in milliseconds since the epoch: 00:00 in Denmark, 06:00 UTC in Greenland. */
function dayStartMs(date: string, country: DmiCountry): number {
  if (country === 'GRL') return Date.parse(`${date}T06:00:00Z`);
  return DateTime.fromISO(date, { zone: 'Europe/Copenhagen' }).startOf('day').toMillis();
}

interface DayWindow {
  date: string;
  startMs: number;
  endMs: number;
}

/** The days of a range with their hours, ascending. */
export function dmiDayWindows({ startDate, endDate, country }: Pick<DmiDailyRequest, 'startDate' | 'endDate' | 'country'>): DayWindow[] {
  const nextOf = (date: string): string => new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  return expectedDates(startDate, endDate).map((date) => ({
    date,
    startMs: dayStartMs(date, country),
    endMs: dayStartMs(nextOf(date), country)
  }));
}

/** An instant as DMI writes it in `observed`: whole seconds and a `Z`. */
const stampOf = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;

// ---------------------------------------------------------------------------
// The requests
// ---------------------------------------------------------------------------

type Params = Record<string, string | number>;

/** The query for the stations that worked at some time in the range. It names no place. */
export function dmiDailyStationParams(startDate: string, endDate: string): Params {
  return { status: 'Active', datetime: `${startDate}T00:00:00Z/${endDate}T23:59:59Z`, limit: LIST_LIMIT };
}

/** The first and the last instant of a request's days. */
function spanOf(request: DmiDailyRequest): { first: DayWindow; last: DayWindow } {
  const windows = dmiDayWindows(request);
  return { first: windows[0]!, last: windows.at(-1)! };
}

/** The query for the daily values. DMI compares the span with the start of each day, which it writes 1 ms late. */
export function dmiDailyParams(request: DmiDailyRequest): Params {
  const { first, last } = spanOf(request);
  return {
    stationId: request.stationId,
    parameterId: PARAMETERS[request.element].daily,
    timeResolution: 'day',
    datetime: `${stampOf(first.startMs)}/${stampOf(last.startMs + HOUR_MS)}`,
    limit: DAYS_LIMIT
  };
}

/** The query for the hourly values. An hour has the stamp of its end, so the first one ends an hour after the start. */
export function dmiHourlyParams(request: DmiDailyRequest): Params {
  const { first, last } = spanOf(request);
  return {
    stationId: request.stationId,
    parameterId: PARAMETERS[request.element].hourly,
    datetime: `${stampOf(first.startMs + HOUR_MS)}/${stampOf(last.endMs)}`,
    limit: HOURS_LIMIT
  };
}

// ---------------------------------------------------------------------------
// The three parsers
// ---------------------------------------------------------------------------

interface StationEntry {
  station: DmiDailyStation;
  fromMs: number;
  /** Infinity for a period that still runs. */
  toMs: number;
}
/** An entry of the range that cannot be read, with its station number when that can be. */
interface DamagedEntry {
  damagedId: string | undefined;
}

/** The stations of a range, and whether every entry of the list could be read. */
export interface DmiDailyStationList {
  stations: DmiDailyStation[];
  isWhole: boolean;
}

const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');

/** One entry of the list. Undefined for one that is left out on purpose: the Faroe Islands, manual gauges, or not in the range. */
function entryOf(feature: unknown, rangeStartMs: number, rangeEndMs: number): StationEntry | DamagedEntry | undefined {
  if (!isDmiFields(feature) || !isDmiFields(feature.properties)) return { damagedId: undefined };
  const { stationId: id, name, country, type, stationHeight, parameterId, validFrom, validTo } = feature.properties;
  if (country === 'FRO') return undefined;
  // Their day is another one (12:00 to 12:00 UTC in Greenland), and no hourly value can confirm them.
  if (typeof type === 'string' && type.startsWith('Manual')) return undefined;
  const stationId = dmiStationIdOf(id);
  const fromMs = dmiInstantMs(validFrom);
  const toMs = validTo === null ? Infinity : dmiInstantMs(validTo);
  // Before the test of the range: which part of a turned period is right is not known, so it can be the present place.
  if (fromMs !== undefined && toMs !== undefined && toMs <= fromMs) return { damagedId: stationId };
  if ((fromMs !== undefined && fromMs >= rangeEndMs) || (toMs !== undefined && toMs <= rangeStartMs)) return undefined;
  const title = singleLineText(name);
  const place = dmiPlaceOf(feature.geometry);
  // DMI writes null or 999 for a height that it does not know. That is no damage.
  const hasNoHeight = stationHeight === null || stationHeight === DMI_HEIGHT_FILLER;
  const elevationM = hasNoHeight ? NaN : valueInRange(stationHeight, MEASURED_ELEVATION_RANGE_M);
  if (
    stationId === undefined || fromMs === undefined || toMs === undefined || title === undefined || place === undefined ||
    elevationM === undefined || typeof type !== 'string' || !isTextList(parameterId) || (country !== 'DNK' && country !== 'GRL')
  ) {
    return { damagedId: stationId };
  }
  const has = (element: DmiElement): boolean => parameterId.includes(PARAMETERS[element].daily);
  return {
    fromMs,
    toMs,
    station: {
      stationId,
      name: title,
      // An entry with no height still counts as the last one of its station: an older place would be wrong.
      latitude: hasNoHeight ? NaN : place.latitude,
      longitude: hasNoHeight ? NaN : place.longitude,
      elevationM,
      country,
      hasTemperature: has('high'),
      hasAmount: has('precip')
    }
  };
}

const isPlaced = ({ station }: StationEntry): boolean => Number.isFinite(station.latitude);
const kmBetween = (a: DmiDailyStation, b: DmiDailyStation): number =>
  calculateDistance(a.latitude, a.longitude, b.latitude, b.longitude);

/**
 * The parser of the station list: one station for each number, as it stood in the last part of the range. Refused: a
 * body that is no whole list, and one with few usable stations. Left out: a number with two different last places, and
 * one with an entry that cannot be read, because that entry can be its last place. When such an entry has no readable
 * number, each station whose last known period ends in the range is left out: the entry can be the next period of any of
 * them. Such a list is not whole.
 */
export function dmiDailyStationsParser(startDate: string, endDate: string): (body: unknown) => DmiDailyStationList {
  const rangeStartMs = Date.parse(`${startDate}T00:00:00Z`);
  const rangeEndMs = Date.parse(`${endDate}T00:00:00Z`) + DAY_MS;
  return (body) => {
    const byId = new Map<string, StationEntry[]>();
    const damagedIds = new Set<string | undefined>();
    for (const feature of wholeFeaturesOf(body, LIST_LIMIT, DMI_DAILY_LIST_UNUSABLE_MESSAGE)) {
      const entry = entryOf(feature, rangeStartMs, rangeEndMs);
      if (entry === undefined) continue;
      if ('damagedId' in entry) {
        damagedIds.add(entry.damagedId);
        continue;
      }
      const held = byId.get(entry.station.stationId);
      if (held === undefined) byId.set(entry.station.stationId, [entry]);
      else held.push(entry);
    }
    const stations: DmiDailyStation[] = [];
    for (const [stationId, entries] of byId) {
      if (damagedIds.has(stationId)) continue;
      const lastFromMs = Math.max(...entries.map(({ fromMs }) => fromMs));
      const [last, ...others] = entries.filter(({ fromMs }) => fromMs === lastFromMs);
      if (damagedIds.has(undefined) && last.toMs < rangeEndMs) continue;
      if (!isPlaced(last) || others.some(({ station }) => JSON.stringify(station) !== JSON.stringify(last.station))) continue;
      const moved = entries.some((entry) => isPlaced(entry) && kmBetween(entry.station, last.station) >= STATION_HISTORY_MOVED_KM);
      if (last.station.hasTemperature || last.station.hasAmount) stations.push({ ...last.station, ...(moved && { moved: true }) });
    }
    if (stations.length < DMI_DAILY_MIN_STATIONS) throw new Error(DMI_DAILY_LIST_UNUSABLE_MESSAGE);
    return { stations, isWhole: damagedIds.size === 0 };
  };
}

/**
 * The features of an answer that has all of them. `numberMatched` says when there are more; DMI does not send it today. Its
 * `next` link says nothing: it stands on every answer, also on the last one.
 */
function wholeFeaturesOf(body: unknown, limit: number, message: string): unknown[] {
  const features = dmiFeaturesOf(body, limit, message);
  const matched = isDmiFields(body) ? body.numberMatched : undefined;
  if (typeof matched === 'number' && matched > features.length) throw new Error(message);
  return features;
}

/** The properties of each row. A row that cannot be read, or of another station or element, refuses the answer. */
function rowsOf(body: unknown, limit: number, message: string, stationId: string, parameterId: string): Array<Record<string, unknown>> {
  return wholeFeaturesOf(body, limit, message).map((feature) => {
    const row = isDmiFields(feature) ? feature.properties : undefined;
    if (!isDmiFields(row) || row.stationId !== stationId || row.parameterId !== parameterId) throw new Error(message);
    return row;
  });
}

/** A value of one element, or null for one that cannot be. */
function dayValue(element: DmiElement, value: unknown): DmiDayValue | null {
  if (typeof value !== 'number') return null;
  if (element !== 'precip') {
    const { high } = plausibleHighLow(value, null);
    return high === null ? null : { value: high, trace: false };
  }
  if (value === TRACE) return { value: 0, trace: true };
  const amount = plausibleAmount(value);
  return amount === null ? null : { value: amount, trace: false };
}

/**
 * The parser of the daily values, by date. Left out: a row whose hours are not those of the day, one that was
 * computed before its day had ended, one that DMI marks as not valid, and a day with two different rows.
 */
export function dmiDailyParser(request: DmiDailyRequest): (body: unknown) => DmiDayValues {
  const { stationId, element } = request;
  const windows = new Map(dmiDayWindows(request).map((window) => [window.startMs, window]));
  return (body) => {
    const found = new Map<string, DmiDayValue | null>();
    let matched = 0;
    const rows = rowsOf(body, DAYS_LIMIT, DMI_DAILY_UNUSABLE_MESSAGE, stationId, PARAMETERS[element].daily);
    for (const { from, to, calculatedAt, validity, value } of rows) {
      const fromMs = dmiInstantMs(from);
      // `from` is 1 ms after the start of the day.
      const window = fromMs === undefined ? undefined : windows.get(Math.floor(fromMs / 1_000) * 1_000);
      if (window === undefined || dmiInstantMs(to) !== window.endMs) continue;
      matched++;
      const calculatedMs = dmiInstantMs(calculatedAt);
      const isFinal = calculatedMs !== undefined && calculatedMs >= window.endMs && validity === true;
      const read = isFinal ? dayValue(element, value) : null;
      const held = found.get(window.date);
      const isSame = held === undefined || (held?.value === read?.value && held?.trace === read?.trace);
      found.set(window.date, isSame ? read : null);
    }
    // Rows, and not one with the hours of a day: DMI has changed something that this parser rests on.
    if (rows.length > 0 && matched === 0) throw new Error(DMI_DAILY_UNUSABLE_MESSAGE);
    return new Map([...found].flatMap(([date, read]) => (read === null ? [] : [[date, read] as const])));
  };
}

/** A fraction of a second that is not 0. An instant in milliseconds loses the digits after the third. */
const PART_OF_SECOND = /\.\d*[1-9]/;

/** The value of one hour. An amount with a third decimal is none: the sum is made of whole hundredths. */
function hourValue(element: DmiElement, value: unknown): DmiDayValue | null {
  const read = dayValue(element, value);
  if (read === null || element !== 'precip') return read;
  const hundredths = read.value * 100;
  return Math.abs(hundredths - Math.round(hundredths)) > HUNDREDTH_NOISE ? null : read;
}

/**
 * The sum of amounts with one decimal, half up. Some gauges give hundredths (05735), so the sum is made of whole
 * hundredths: a sum of fractions depends on their order, and at a half that decides the rounding.
 */
function sumInTenths(amounts: readonly number[]): number {
  return Math.round(amounts.reduce((sum, mm) => sum + Math.round(mm * 100), 0) / 10) / 10;
}

/**
 * The parser of the hourly values: what they make of each day, by date, for the days on which every hour has one
 * value. The hours are compared as instants, so two values of one hour are seen however its time is written. A row at
 * another minute or a part of a second later is passed over, and a time that cannot be read refuses the answer.
 */
export function dmiHourlyParser(request: DmiDailyRequest): (body: unknown) => DmiDayValues {
  const { stationId, element } = request;
  const windows = dmiDayWindows(request);
  const dayOfHour = new Map<number, number>();
  windows.forEach(({ startMs, endMs }, day) => {
    for (let ms = startMs + HOUR_MS; ms <= endMs; ms += HOUR_MS) dayOfHour.set(ms, day);
  });
  return (body) => {
    const hours = new Map<number, DmiDayValue | null>();
    const rows = rowsOf(body, HOURS_LIMIT, DMI_HOURLY_UNUSABLE_MESSAGE, stationId, PARAMETERS[element].hourly);
    for (const { observed, value } of rows) {
      const endMs = dmiInstantMs(observed);
      if (endMs === undefined) throw new Error(DMI_HOURLY_UNUSABLE_MESSAGE);
      if (!dayOfHour.has(endMs) || PART_OF_SECOND.test(String(observed))) continue;
      const read = hourValue(element, value);
      const held = hours.get(endMs);
      const isSame = held === undefined || (held?.value === read?.value && held?.trace === read?.trace);
      hours.set(endMs, isSame ? read : null);
    }
    if (rows.length > 0 && hours.size === 0) throw new Error(DMI_HOURLY_UNUSABLE_MESSAGE);

    const byDay = windows.map((): DmiDayValue[] => []);
    for (const [endMs, read] of hours) if (read !== null) byDay[dayOfHour.get(endMs)!].push(read);
    const days = new Map<string, DmiDayValue>();
    windows.forEach(({ date, startMs, endMs }, day) => {
      const own = byDay[day];
      if (own.length !== (endMs - startMs) / HOUR_MS) return;
      const values = own.map(({ value }) => value);
      const value =
        element === 'high' ? Math.max(...values)
        : element === 'low' ? Math.min(...values)
        : sumInTenths(values);
      days.set(date, { value, trace: value === 0 && own.some(({ trace }) => trace) });
    });
    return days;
  };
}

// ---------------------------------------------------------------------------
// The test of a day, and the choice of stations
// ---------------------------------------------------------------------------

/**
 * The daily values that the station's own hours confirm. A trace in the hours is kept when DMI's value is 0, and a
 * daily trace needs one in the hours.
 */
export function confirmedDmiDays(daily: DmiDayValues, hourly: DmiDayValues): Map<string, DmiDayValue> {
  const confirmed = new Map<string, DmiDayValue>();
  for (const [date, day] of daily) {
    const hours = hourly.get(date);
    if (hours === undefined || Math.abs(day.value - hours.value) >= SAME || (day.trace && !hours.trace)) continue;
    confirmed.set(date, { value: day.value, trace: day.value === 0 && hours.trace });
  }
  return confirmed;
}

export interface DmiDailyCandidate {
  station: DmiDailyStation;
  distanceKm: number;
}

/** The stations in reach of the point, nearest first. No cut here: the height comes first. */
export function listDmiCandidates(stations: readonly DmiDailyStation[], latitude: number, longitude: number): DmiDailyCandidate[] {
  return stationsInReach(stations, latitude, longitude);
}

/** The first three candidates with the product near the point's elevation. */
export function limitDmiCandidates(
  candidates: readonly DmiDailyCandidate[],
  product: StationHistoryProductName,
  elevationM: number
): DmiDailyCandidate[] {
  return candidates
    .filter(({ station }) => (product === 'precip' ? station.hasAmount : station.hasTemperature))
    .filter(({ station }) => isNearElevation(station.elevationM, elevationM))
    .slice(0, DMI_DAILY_MAX_TRIES);
}

/** What the section is about. */
export interface DmiHistoryRange {
  tableDates: readonly string[];
  requestedDays: number;
  nowMs: number;
}

/** Whether the highs or the amounts of a station are there on enough of the due days. */
export function hasDmiCoverage(product: StationHistoryProductName, values: DmiDayValues, { tableDates, nowMs }: DmiHistoryRange): boolean {
  const days = tableDates.map((date): StationHistoryDay => {
    const value = values.get(date)?.value ?? null;
    return { date, high: value, low: null, precipMm: value, trace: false };
  });
  return hasStationHistoryCoverage(days, product, tableDates, lastDueDate(nowMs, DMI_DAILY_DUE_UTC_HOUR));
}

/** Whether a product has enough days left as it would be shown. A high below its low is no value there. */
export function hasDmiProductCoverage(
  product: StationHistoryProductName,
  { days }: StationHistoryProduct,
  { tableDates, nowMs }: DmiHistoryRange
): boolean {
  return hasStationHistoryCoverage(days, product, tableDates, lastDueDate(nowMs, DMI_DAILY_DUE_UTC_HOUR));
}

const NONE: DmiDayValues = new Map();

/** One product from the confirmed values of a station. */
export function dmiProduct(
  { station, distanceKm }: DmiDailyCandidate,
  values: { high?: DmiDayValues; low?: DmiDayValues; precip?: DmiDayValues },
  { tableDates }: DmiHistoryRange
): StationHistoryProduct {
  const { high = NONE, low = NONE, precip = NONE } = values;
  const { stationId, name, elevationM, moved = false } = station;
  return {
    stationId, name, distanceKm, elevationM, moved,
    days: tableDates.map((date) => ({
      date,
      ...plausibleHighLow(high.get(date)?.value, low.get(date)?.value),
      precipMm: precip.get(date)?.value ?? null,
      trace: precip.get(date)?.trace ?? false
    }))
  };
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

const CREDIT =
  'Source: Danish Meteorological Institute (DMI), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days, left out the values that it could not confirm and converted the units.';
const CONFIRMED =
  "DMI can replace a missing or wrong value with an estimate and does not mark it. So this section has only the days on which the station's own measurements for every hour give the same value. Another day has no value here.";

function hoursNote(country: DmiCountry, { temperatureLabel, precipDates }: StationHistoryShown): string {
  const named = [
    ...(temperatureLabel === undefined ? [] : temperatureLabel === 'High and low' ? ['high', 'low'] : [temperatureLabel.toLowerCase()]),
    ...(precipDates.length > 0 ? ['precipitation'] : [])
  ];
  const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named.join('');
  const subject = `${list.charAt(0).toUpperCase()}${list.slice(1)} ${named.length > 1 ? 'cover' : 'covers'}`;
  return country === 'DNK'
    ? `${subject} the calendar day in Danish time.`
    : `${subject} 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days.`;
}

/** The section, or `''`. */
export function formatDmiHistory(
  country: DmiCountry,
  temperature: StationHistoryProduct | undefined,
  precip: StationHistoryProduct | undefined,
  { tableDates, requestedDays }: DmiHistoryRange,
  prefs: UnitPreferences
): string {
  return formatStationHistory(
    {
      heading: `Measured by DMI stations (${country === 'DNK' ? 'Denmark' : 'Greenland'})`,
      ...(temperature ? { temperature } : {}),
      ...(precip ? { precip } : {}),
      tableDates,
      requestedDays,
      notes: (shown) => ({ hours: [hoursNote(country, shown)], later: [CONFIRMED] }),
      traceNote: 'trace: less than 0.1 mm.',
      credit: CREDIT
    },
    prefs
  );
}
