/**
 * Daily station values of the Royal Meteorological Institute of Belgium (RMI, layer `aws:aws_1day` of its open data
 * platform): the query, the parsers of the station list and of the values, the choice of stations and the section's
 * notes. Pure, zero I/O. `RmiDailyService` fetches; `stationHistoryTable.ts` owns the limits, the coverage and the text.
 *
 * Posture (G4, G5, G8, G197, G262, G272, G274, G349, G408, G410):
 * - **One request for the whole country.** The table holds 110,000 rows, so the query cannot be built without both of its
 *   dates. No station is named in it.
 * - An answer counts only when it is whole: both counts of the service must equal the features that came.
 * - **A day that is not over is dropped at receipt.** The table has a row for today hours before midnight, and the row of
 *   yesterday can still be a part of the day until 01:00 UTC. So a cached body never shows a part of a day later.
 * - **A gauge that reads 0 for days while it rains at the other stations is blocked, and RMI can still mark its zeros as
 *   validated.** Buzenol read 0 on each day from 18 to 28 December 2026. Such a run of zeros is no value. This is a project limit,
 *   it needs the other stations, and it is why 14 days are asked for on each side of the range.
 * - An amount above 0 that prints as zero is a trace. That depends on the reader's unit, so it is worked out at render.
 * - The list has only the present place of a station, and a range of earlier years says so.
 * - Two different rows of one station and day are no value for that day. A row's `geometry` is `null` and never read.
 */

import type { UnitPreferences } from '../config/units.js';
import type { StationInfo } from '../types/measuredStation.js';
import { RMI_WFS_PARAMS, parseRmiStations, rmiFeaturesOf, rmiStationIdOf } from './rmiObservations.js';
import {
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
  type StationHistoryNotes,
  type StationHistoryProductName,
  type StationHistoryShown
} from './stationHistoryTable.js';
import { printsAsZero } from './stationHistoryText.js';

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/** Largest station list the service accepts, unpacked (4.5 kB measured). */
export const RMI_DAILY_LIST_MAX_RESPONSE_BYTES = 128 * 1024;
/** Largest answer with values the service accepts, unpacked (3.95 MB measured for 393 days). */
export const RMI_DAILY_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
/** The most rows asked for and accepted: 14 stations and the longest range of the tool give 5,516. */
export const RMI_DAILY_MAX_ROWS = 7_000;
/** Fewest open stations with a height. Below it the list is refused. */
export const RMI_DAILY_MIN_STATIONS = 10;
/** Stations of a whole list, a little under the 14 seen. Below it the list is kept for minutes only. */
export const RMI_DAILY_WHOLE_LIST_STATIONS = 13;
/** Days asked for on each side of the range, so that a short range shows a long run of zeros. */
export const RMI_DAILY_PADDING_DAYS = 14;
/** The first day in the table. */
export const RMI_DAILY_FIRST_DATE = '2000-02-27';
/** Yesterday (UTC) is over and due from this UTC hour on. */
export const RMI_DAILY_DUE_UTC_HOUR = 1;

/** A run of zeros is judged from this many days in a row. */
export const RMI_ZERO_RUN_DAYS = 7;
/** It is no value when it rained elsewhere on at least this many of its days ... */
export const RMI_ZERO_RUN_WET_DAYS = 5;
/** ... at this many other stations or more ... */
export const RMI_ZERO_RUN_WET_STATIONS = 9;
/** ... with at least this amount. */
const WET_MM = 0.1;

/** Fixed message: the station list was not usable. */
export const RMI_DAILY_LIST_UNUSABLE_MESSAGE = 'Belgian daily station list returned an unusable response';
/** Fixed message: the values were not usable. */
export const RMI_DAILY_UNUSABLE_MESSAGE = 'Belgian daily station values returned an unusable response';

// ---------------------------------------------------------------------------
// The station list
// ---------------------------------------------------------------------------

/** An open station of the list with a height, at its present place. The list has no earlier one. */
export type RmiDailyStation = StationInfo & { elevationM: number };

/** The stations that are open at `receivedAtMs` and have a height. Throws when the list is not whole or has fewer than `RMI_DAILY_MIN_STATIONS` of them. */
export function parseRmiDailyStations(body: unknown, receivedAtMs: number): RmiDailyStation[] {
  const stations = parseRmiStations(body, receivedAtMs).flatMap((station) =>
    station.elevationM === undefined ? [] : [{ ...station, elevationM: station.elevationM }]
  );
  if (stations.length < RMI_DAILY_MIN_STATIONS) throw new Error(RMI_DAILY_LIST_UNUSABLE_MESSAGE);
  return stations;
}

// ---------------------------------------------------------------------------
// The values
// ---------------------------------------------------------------------------

/** The days asked for, both inclusive, as `YYYY-MM-DD`: the range with days added on each side. */
export interface RmiDailyRequest {
  firstDate: string;
  lastDate: string;
}

/** The request for a range, or undefined when a date is not a real one. Its texts go into a query and a key (G5). */
export function rmiDailyRequest(startDate: string, endDate: string): RmiDailyRequest | undefined {
  const start = isoDayNumber(startDate);
  const end = isoDayNumber(endDate);
  if (start === undefined || end === undefined || start > end) return undefined;
  return { firstDate: dayText(start - RMI_DAILY_PADDING_DAYS), lastDate: dayText(end + RMI_DAILY_PADDING_DAYS) };
}

/** The query for the values of the whole country. There is no other way to build one. */
export function rmiDailyParams({ firstDate, lastDate }: RmiDailyRequest): Record<string, string | number> {
  const dayAfter = dayText((isoDayNumber(lastDate) ?? NaN) + 1);
  return {
    ...RMI_WFS_PARAMS,
    typeNames: 'aws:aws_1day',
    count: RMI_DAILY_MAX_ROWS,
    propertyName: 'code,timestamp,temp_max,temp_min,precip_quantity,qc_flags',
    cql_filter: `timestamp >= '${firstDate}T00:00:00Z' AND timestamp < '${dayAfter}T00:00:00Z'`
  };
}

/** One day of a station, with what RMI says about its check. */
export interface RmiDay extends StationHistoryDay {
  /** RMI has not validated the high or the low. */
  unvalidatedTemperature: boolean;
  /** RMI has not validated the amount. */
  unvalidatedPrecip: boolean;
}

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The `validated` object of the flags, which are a JSON text inside the JSON. Flags that cannot be read validate nothing. */
function validatedOf(flags: unknown): Fields {
  if (typeof flags !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(flags);
    return isFields(parsed) && isFields(parsed.validated) ? parsed.validated : {};
  } catch {
    return {};
  }
}

/** The day of a stamp, which is the start of the day in UTC, else undefined. */
function stampDay(value: unknown): number | undefined {
  const match = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})T00:00:00Z$/.exec(value) : null;
  return match ? isoDayNumber(match[1]) : undefined;
}

/** A missing field is another table and a text is another format, not a missing value. */
const isNumberOrNull = (value: unknown): value is number | null => value === null || Number.isFinite(value);

const NO_VALUES = {
  high: null,
  low: null,
  precipMm: null,
  trace: false,
  unvalidatedTemperature: false,
  unvalidatedPrecip: false
} as const;

function dayOf(date: string, high: number | null, low: number | null, mm: number | null, flags: unknown): RmiDay {
  const pair = plausibleHighLow(high, low);
  const precipMm = plausibleAmount(mm);
  const validated = validatedOf(flags);
  return {
    date,
    ...pair,
    precipMm,
    // Whether an amount prints as zero depends on the reader's unit, so it is worked out at render (G6).
    trace: false,
    unvalidatedTemperature:
      (pair.high !== null && validated.TEMP_MAX !== true) || (pair.low !== null && validated.TEMP_MIN !== true),
    unvalidatedPrecip: precipMm !== null && validated.PRECIP_QUANTITY !== true
  };
}

/** The longest runs of days that follow each other with an amount of exactly 0. */
function zeroRuns(days: ReadonlyMap<number, RmiDay>): number[][] {
  const runs: number[][] = [];
  for (const [day] of [...days].filter(([, { precipMm }]) => precipMm === 0).sort(([a], [b]) => a - b)) {
    const run = runs.at(-1);
    if (run !== undefined && run.at(-1) === day - 1) run.push(day);
    else runs.push([day]);
  }
  return runs;
}

/** Takes the amounts out of each run of zeros that the other stations contradict. All runs are judged by the values as received. */
function dropFalseZeros(byStation: ReadonlyMap<string, Map<number, RmiDay>>): void {
  /** For each day, the stations where it rained. The station with the zero is never among them. */
  const wetStations = new Map<number, number>();
  for (const days of byStation.values()) {
    for (const [day, { precipMm }] of days) {
      if (precipMm !== null && precipMm >= WET_MM) wetStations.set(day, (wetStations.get(day) ?? 0) + 1);
    }
  }
  const isWet = (day: number): boolean => (wetStations.get(day) ?? 0) >= RMI_ZERO_RUN_WET_STATIONS;
  for (const days of byStation.values()) {
    for (const run of zeroRuns(days)) {
      if (run.length < RMI_ZERO_RUN_DAYS || run.filter(isWet).length < RMI_ZERO_RUN_WET_DAYS) continue;
      for (const day of run) {
        const held = days.get(day);
        if (held !== undefined) days.set(day, { ...held, precipMm: null, unvalidatedPrecip: false });
      }
    }
  }
}

/**
 * The finished days of each station by number, ascending, the added ones included. Throws a fixed error when the body is
 * not a whole answer or no row is readable.
 */
export function parseRmiDailyValues(body: unknown, receivedAtMs: number): Map<string, RmiDay[]> {
  // Yesterday is over, but its row can still lack the last values until the due hour.
  const lastDay = dayOfInstant(receivedAtMs - RMI_DAILY_DUE_UTC_HOUR * 3_600_000) - 1;
  const byStation = new Map<string, Map<number, RmiDay>>();
  /** The used fields of the rows that were read, to tell a copy from a contradiction. */
  const seen = new Map<string, string>();
  let readable = 0;
  for (const { properties } of rmiFeaturesOf(body, RMI_DAILY_UNUSABLE_MESSAGE, RMI_DAILY_MAX_ROWS)) {
    if (!isFields(properties)) continue;
    const stationId = rmiStationIdOf(properties.code);
    const day = stampDay(properties.timestamp);
    const { temp_max: high, temp_min: low, precip_quantity: mm, qc_flags: flags } = properties;
    if (stationId === undefined || day === undefined) continue;
    if (!isNumberOrNull(high) || !isNumberOrNull(low) || !isNumberOrNull(mm)) continue;
    readable += 1;
    if (day > lastDay) continue;
    const days = byStation.get(stationId) ?? new Map<number, RmiDay>();
    byStation.set(stationId, days);
    const key = `${stationId} ${day}`;
    const content = JSON.stringify([high, low, mm, flags]);
    const held = seen.get(key);
    seen.set(key, held ?? content);
    if (held === undefined) days.set(day, dayOf(dayText(day), high, low, mm, flags));
    else if (held !== content) days.set(day, { date: dayText(day), ...NO_VALUES });
  }
  if (readable === 0) throw new Error(RMI_DAILY_UNUSABLE_MESSAGE);
  dropFalseZeros(byStation);
  return new Map(
    [...byStation].map(([stationId, days]) => [stationId, [...days].sort(([a], [b]) => a - b).map(([, value]) => value)])
  );
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

export interface RmiDailyCandidate {
  station: RmiDailyStation;
  distanceKm: number;
}

/** The stations in reach, nearest first. */
export function listRmiCandidates(stations: readonly RmiDailyStation[], latitude: number, longitude: number): RmiDailyCandidate[] {
  return stationsInReach(stations, latitude, longitude);
}

/** The candidates near the point's elevation. No cut to a few: one request brings the values of all. */
export function limitRmiCandidates(candidates: readonly RmiDailyCandidate[], elevationM: number): RmiDailyCandidate[] {
  return candidates.filter(({ station }) => isNearElevation(station.elevationM, elevationM));
}

const HEADING = 'Measured by RMI stations (Belgium)';
const CREDIT =
  'Source: Royal Meteorological Institute of Belgium (RMI), the official source of the raw data (https://opendata.meteo.be/). This server chose the stations and days and converted the units.';
const TEMPERATURE_TEXT = {
  'High and low': 'High and low are the highest and lowest 10-minute averages',
  High: 'High is the highest 10-minute average',
  Low: 'Low is the lowest 10-minute average'
} as const;

function hoursText({ temperatureLabel, precipDates }: StationHistoryShown): string {
  const hasPrecip = precipDates.length > 0;
  const first =
    temperatureLabel === undefined
      ? 'Precipitation covers 00:00 to 24:00 UTC of the date.'
      : `${TEMPERATURE_TEXT[temperatureLabel]} from 00:00 to 24:00 UTC of the date${hasPrecip ? ', and precipitation covers the same hours' : ''}.`;
  return `${first} These are not local calendar days.`;
}

/** What the section is about: the range as asked for and as it can be answered. */
export interface RmiHistoryRange {
  startDate: string;
  tableDates: readonly string[];
  requestedDays: number;
  nowMs: number;
}

/**
 * The section, or `''`. For each product the nearest of the stations with values on enough due days: the high decides
 * for temperature, and its station gives the low too.
 */
export function formatRmiHistory(
  candidates: readonly RmiDailyCandidate[],
  daysById: ReadonlyMap<string, readonly RmiDay[]>,
  { startDate, tableDates, requestedDays, nowMs }: RmiHistoryRange,
  prefs: UnitPreferences
): string {
  const lastDue = lastDueDate(nowMs, RMI_DAILY_DUE_UTC_HOUR);
  const nearestWith = (product: StationHistoryProductName) => {
    for (const { station, distanceKm } of candidates) {
      const received = daysById.get(station.stationId) ?? [];
      if (!hasStationHistoryCoverage(received, product, tableDates, lastDue)) continue;
      const days = received.map((day) => ({ ...day, trace: day.precipMm !== null && printsAsZero(day.precipMm, prefs) }));
      return { stationId: station.stationId, name: station.name, distanceKm, elevationM: station.elevationM, days };
    }
    return undefined;
  };
  const temperature = nearestWith('temperature');
  const precip = nearestWith('precip');
  const dates = new Set(tableDates);
  const hasUnvalidated =
    (temperature?.days ?? []).some((day) => day.unvalidatedTemperature && dates.has(day.date)) ||
    (precip?.days ?? []).some((day) => day.unvalidatedPrecip && dates.has(day.date));
  const startsInEarlierYear = startDate.slice(0, 4) < dayText(dayOfInstant(nowMs)).slice(0, 4);
  const notes = (shown: StationHistoryShown): StationHistoryNotes => ({
    hours: [hoursText(shown)],
    later: [
      ...(hasUnvalidated ? ['Some of these values are not validated yet and can still change.'] : []),
      ...(startsInEarlierYear
        ? ['RMI lists only where a station stands today. In earlier years it may have stood elsewhere.']
        : [])
    ]
  });
  return formatStationHistory(
    {
      heading: HEADING,
      ...(temperature ? { temperature } : {}),
      ...(precip ? { precip } : {}),
      tableDates,
      requestedDays,
      notes,
      traceNote: 'trace: a measured amount that rounds to zero here.',
      credit: CREDIT
    },
    prefs
  );
}
