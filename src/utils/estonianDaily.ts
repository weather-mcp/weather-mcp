/**
 * Daily station values of the Estonian Environment Agency (Keskkonnaagentuur), from its open data interface: the two
 * queries, the two parsers, the choice of stations and the section's notes. Pure, zero I/O. `EstonianDailyService`
 * fetches; `stationHistoryTable.ts` owns the limits, the coverage and the text.
 *
 * Posture (G4, G5, G8, G197, G262, G272, G274, G281, G420, G428):
 * - **The hours are measured, not read.** The agency calls the days UTC days and says no more. Its own hourly table gives the
 *   same high, low and amount for 18:00 UTC on the day before to 18:00 UTC on the date, and for no other hours.
 * - **Precipitation covered other hours until 30 April 2009** (06:00 to 06:00 UTC from 2005 on), at every station, and nothing in
 *   the data says so. Before 2004 there are no hours to compare with. So a range that starts earlier has no section.
 * - **One day can have two rows.** The agency adds a corrected amount and leaves the first one there. The later publication
 *   counts: in November 2026 it was the one that the hours confirm. Two values with one stamp, or with a stamp that names no
 *   certain instant, are no value. The rows are asked for with the latest publication first.
 * - There is no mark for a trace, for quality or for an estimate. At 24 to 25 stations in five months the hours
 *   gave every high and low, so no estimate was found (G428).
 * - The interface answers with 20,000 rows at most and does not say that it cut. A full answer is refused.
 */

import type { UnitPreferences } from '../config/units.js';
import { calculateDistance } from './distance.js';
import { MEASURED_ELEVATION_RANGE_M, isPlausiblePosition, valueInRange, type RequestBox } from './measuredNearby.js';
import { zonedInstantMs } from './noaaForecastPeriod.js';
import {
  STATION_HISTORY_MOVED_KM,
  calendarDay,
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
import { singleLineText } from './upstreamText.js';

/**
 * Where the section is tried. The box is a request filter, never a claim: it holds parts of Latvia and Russia (G53). It is
 * not in `measuredNearby.ts`, because a provider there also takes part in the routing of the current readings.
 */
export const ESTONIAN_AREA: { readonly boxes: readonly RequestBox[]; readonly countryCodes: ReadonlySet<string> } = {
  boxes: [{ minLat: 57.5, maxLat: 59.75, minLon: 21.7, maxLon: 28.3 }],
  countryCodes: new Set(['ee'])
};

/** Largest station list the service accepts (55 kB measured). */
export const ESTONIAN_DAILY_LIST_MAX_RESPONSE_BYTES = 512 * 1024;
/** Largest answer the service accepts for the values (119 kB measured for the longest range that the tool takes, a year). */
export const ESTONIAN_DAILY_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** The interface gives no more rows than this. */
export const ESTONIAN_DAILY_MAX_ROWS = 20_000;
/** Fewest usable stations of a list (25 on 30 December 2026). Below it, the list is refused. */
export const ESTONIAN_DAILY_MIN_STATIONS = 15;
/** Most stations tried for one product. */
export const ESTONIAN_DAILY_MAX_TRIES = 3;
/** The first day whose hours are known for all three values. */
export const ESTONIAN_DAILY_FIRST_DATE = '2009-05-01';
/** Yesterday (UTC) is due from this hour on. Its values came at 03:01 UTC on every day of December 2026, a few at 05:00. */
export const ESTONIAN_DAILY_DUE_UTC_HOUR = 12;
/** A shown day this many days ago or later brings the note on corrections. Those of November 2026 came on 7 December. */
export const ESTONIAN_DAILY_UNSETTLED_DAYS = 62;
/** Fixed messages: an answer was not usable. */
export const ESTONIAN_DAILY_LIST_UNUSABLE_MESSAGE = 'Estonian daily station list returned an unusable response';
export const ESTONIAN_DAILY_UNUSABLE_MESSAGE = 'Estonian daily station values returned an unusable response';

const HIGH = 'DTAX';
const LOW = 'DTAN';
const AMOUNT = 'DPREC';
const ELEMENTS: Readonly<Record<StationHistoryProductName, readonly string[]>> = { temperature: [HIGH, LOW], precip: [AMOUNT] };

/** One place of a station, with the days on which it stood there. */
export interface EstonianStationPlace {
  latitude: number;
  longitude: number;
  elevationM: number;
  /** `YYYY-MM-DD`, both inclusive. An open station ends in 3999. */
  from: string;
  to: string;
}

export interface EstonianDailyStation {
  /** Letters, digits and hyphens; it goes into a URL and a cache key. */
  stationId: string;
  /** Upstream text. Render it through `singleLineText`. */
  name: string;
  places: EstonianStationPlace[];
}

/** What is asked for. The parser needs it to refuse an answer to another question. */
export interface EstonianDailyRequest {
  stationId: string;
  product: StationHistoryProductName;
  /** `YYYY-MM-DD`, both inclusive. */
  startDate: string;
  endDate: string;
}

/** A station code such as `AJV-MA01`, and nothing else: it goes into a filter, a URL and a cache key (G5). */
export function isEstonianStationId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Z][A-Z0-9-]{2,19}$/.test(id);
}

/** Whether two texts are real dates in order. */
export function isEstonianDailyRange(startDate: string, endDate: string): boolean {
  const start = isoDayNumber(startDate);
  const end = isoDayNumber(endDate);
  return start !== undefined && end !== undefined && start <= end;
}

// ---------------------------------------------------------------------------
// The requests
// ---------------------------------------------------------------------------

/** The query for all stations and their places. It has one row for each period of each value. */
export const ESTONIAN_DAILY_STATION_PARAMS: Readonly<Record<string, string | number>> = {
  select: 'jaam_kood,jaam_nimi,jaam_periood_algus,jaam_periood_lopp,laiuskraad,pikkuskraad,korgus_merepinnast_m',
  element_kood: `in.(${[HIGH, LOW, AMOUNT].join(',')})`,
  // Oldest place first: a list that is cut lacks the newest places. A station without its place on the last day of a range
  // is left out, so a move that is missing here never gives a wrong place.
  order: 'jaam_periood_algus',
  limit: ESTONIAN_DAILY_MAX_ROWS
};

/** The query for the values, for whole months. The table has no date in one column. */
export function estonianDailyParams({ stationId, product, startDate, endDate }: EstonianDailyRequest): Record<string, string | number> {
  const [firstYear, firstMonth] = startDate.split('-').map(Number);
  const [lastYear, lastMonth] = endDate.split('-').map(Number);
  const months: Record<string, string> = firstYear === lastYear
    ? { and: `(aasta.eq.${firstYear},kuu.gte.${firstMonth},kuu.lte.${lastMonth})` }
    : {
        or: `(and(aasta.eq.${firstYear},kuu.gte.${firstMonth}),and(aasta.gt.${firstYear},aasta.lt.${lastYear}),and(aasta.eq.${lastYear},kuu.lte.${lastMonth}))`
      };
  return {
    select: 'jaam_kood,aasta,kuu,paev,element_kood,vaartus,avaandmed_ts',
    jaam_kood: `eq.${stationId}`,
    element_kood: `in.(${ELEMENTS[product].join(',')})`,
    ...months,
    // Latest publication first: an answer that is cut can lack a day, but never the correction of a value that it has.
    order: 'avaandmed_ts.desc.nullslast',
    limit: ESTONIAN_DAILY_MAX_ROWS
  };
}

// ---------------------------------------------------------------------------
// The two parsers
// ---------------------------------------------------------------------------

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The rows of a whole answer, or a fixed error. An answer with as many rows as the interface gives can be cut. */
function rowsOf(body: unknown, message: string): Fields[] {
  if (!Array.isArray(body) || body.length >= ESTONIAN_DAILY_MAX_ROWS || !body.every(isFields)) throw new Error(message);
  return body;
}

/** The date of a stamp such as `2013-11-01T00:00:00`, or undefined. */
function dateOfStamp(stamp: unknown): string | undefined {
  const date = typeof stamp === 'string' ? /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}/.exec(stamp)?.[1] : undefined;
  return date !== undefined && isoDayNumber(date) !== undefined ? date : undefined;
}

/** The stations, and whether every row of the list could be read. */
export interface EstonianDailyStationList {
  stations: EstonianDailyStation[];
  isWhole: boolean;
}

/**
 * The parser of the station list. A station with a row that cannot be read is left out whole, because the row can be the one
 * that says where it stood. A row with no station code refuses the list, and so do few usable stations.
 */
export function parseEstonianDailyStations(body: unknown): EstonianDailyStationList {
  const stations = new Map<string, EstonianDailyStation>();
  const damaged = new Set<string>();
  for (const row of rowsOf(body, ESTONIAN_DAILY_LIST_UNUSABLE_MESSAGE)) {
    const stationId = row.jaam_kood;
    if (!isEstonianStationId(stationId)) throw new Error(ESTONIAN_DAILY_LIST_UNUSABLE_MESSAGE);
    const name = singleLineText(row.jaam_nimi);
    const from = dateOfStamp(row.jaam_periood_algus);
    const to = dateOfStamp(row.jaam_periood_lopp);
    const elevationM = valueInRange(row.korgus_merepinnast_m, MEASURED_ELEVATION_RANGE_M);
    if (name === undefined || from === undefined || to === undefined || from > to || elevationM === undefined || !isPlausiblePosition(row.laiuskraad, row.pikkuskraad)) {
      damaged.add(stationId);
      continue;
    }
    const place = { latitude: row.laiuskraad as number, longitude: row.pikkuskraad as number, elevationM, from, to };
    const station = stations.get(stationId) ?? { stationId, name, places: [] };
    stations.set(stationId, station);
    if (!station.places.some((other) => JSON.stringify(other) === JSON.stringify(place))) station.places.push(place);
  }
  const usable = [...stations.values()].filter(({ stationId }) => !damaged.has(stationId));
  if (usable.length < ESTONIAN_DAILY_MIN_STATIONS) throw new Error(ESTONIAN_DAILY_LIST_UNUSABLE_MESSAGE);
  return { stations: usable, isWhole: damaged.size === 0 };
}

interface Published {
  value: number | null;
  atMs: number | undefined;
}

/**
 * The value that counts of all rows for one day and element: the one published last. When the values differ and a stamp names
 * no certain instant, or two of them share the latest one, there is no value.
 */
function publishedLast(rows: readonly Published[]): number | null {
  const agreed = (some: readonly Published[]): number | null => (new Set(some.map(({ value }) => value)).size === 1 ? some[0]!.value : null);
  const instants = rows.map(({ atMs }) => atMs).filter((atMs) => atMs !== undefined);
  if (instants.length < rows.length) return agreed(rows);
  const latest = instants.reduce((a, b) => Math.max(a, b), -Infinity);
  return agreed(rows.filter(({ atMs }) => atMs === latest));
}

/**
 * The parser of the values: the days of the range with a row, ascending. An empty list is an answer: the station has no
 * values then. Refused: a row of another station, element or month than asked for, a date that does not exist, and a
 * value that is neither a number nor `null`.
 */
export function estonianDaysParser(request: EstonianDailyRequest): (body: unknown) => StationHistoryDay[] {
  const unusable = (): Error => new Error(ESTONIAN_DAILY_UNUSABLE_MESSAGE);
  const { stationId, product, startDate, endDate } = request;
  return (body) => {
    const found = new Map<string, Map<string, Published[]>>();
    for (const row of rowsOf(body, ESTONIAN_DAILY_UNUSABLE_MESSAGE)) {
      const { jaam_kood: id, aasta: year, kuu: month, paev: date, element_kood: element, vaartus: value, avaandmed_ts: stamp } = row;
      if (id !== stationId || typeof element !== 'string' || !ELEMENTS[product].includes(element)) throw unusable();
      if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) throw unusable();
      const day = typeof year === 'number' && typeof month === 'number' && typeof date === 'number' ? calendarDay(year, month, date) : undefined;
      if (day === undefined) throw unusable();
      const text = dayText(day);
      if (text.slice(0, 7) < startDate.slice(0, 7) || text.slice(0, 7) > endDate.slice(0, 7)) throw unusable();
      if (text < startDate || text > endDate) continue;
      const values = found.get(text) ?? new Map<string, Published[]>();
      const published = values.get(element) ?? [];
      published.push({ value, atMs: zonedInstantMs(stamp) });
      values.set(element, published);
      found.set(text, values);
    }
    const valueOf = (values: ReadonlyMap<string, Published[]>, element: string): number | null | undefined => {
      const published = values.get(element);
      return published && publishedLast(published);
    };
    return [...found]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([date, values]) => ({
        date,
        ...plausibleHighLow(valueOf(values, HIGH), valueOf(values, LOW)),
        precipMm: plausibleAmount(valueOf(values, AMOUNT)),
        trace: false
      }));
  };
}

// ---------------------------------------------------------------------------
// The choice of stations
// ---------------------------------------------------------------------------

/** A station at the one place where it stood in the range. */
export interface EstonianDailyCandidate {
  station: { stationId: string; name: string; latitude: number; longitude: number; elevationM: number };
  distanceKm: number;
}

/** The place of a station on the last day of the range, or undefined when it had none or moved within the range. */
function placeOf({ places }: EstonianDailyStation, startDate: string, lastDate: string): EstonianStationPlace | undefined {
  const inRange = places.filter(({ from, to }) => from <= lastDate && to >= startDate);
  const last = inRange.find(({ to }) => to >= lastDate);
  if (last === undefined) return undefined;
  const hasMoved = inRange.some(
    ({ latitude, longitude }) => calculateDistance(latitude, longitude, last.latitude, last.longitude) >= STATION_HISTORY_MOVED_KM
  );
  return hasMoved ? undefined : last;
}

/** The stations in reach of the point, nearest first. No cut here: the height comes first. */
export function listEstonianCandidates(
  stations: readonly EstonianDailyStation[],
  latitude: number,
  longitude: number,
  startDate: string,
  lastDate: string
): EstonianDailyCandidate[] {
  const placed = stations.flatMap((station) => {
    const place = placeOf(station, startDate, lastDate);
    if (place === undefined) return [];
    const { latitude: lat, longitude: lon, elevationM } = place;
    return [{ stationId: station.stationId, name: station.name, latitude: lat, longitude: lon, elevationM }];
  });
  return stationsInReach(placed, latitude, longitude);
}

/** The first three candidates near the point's elevation. */
export function limitEstonianCandidates(candidates: readonly EstonianDailyCandidate[], elevationM: number): EstonianDailyCandidate[] {
  return candidates.filter(({ station }) => isNearElevation(station.elevationM, elevationM)).slice(0, ESTONIAN_DAILY_MAX_TRIES);
}

/** What the section is about. */
export interface EstonianHistoryRange {
  tableDates: readonly string[];
  requestedDays: number;
  nowMs: number;
}

/** The product of a station, or undefined when it has values on too few due days. */
export function estonianProduct(
  product: StationHistoryProductName,
  { station: { stationId, name, elevationM }, distanceKm }: EstonianDailyCandidate,
  days: readonly StationHistoryDay[],
  { tableDates, nowMs }: EstonianHistoryRange
): StationHistoryProduct | undefined {
  if (!hasStationHistoryCoverage(days, product, tableDates, lastDueDate(nowMs, ESTONIAN_DAILY_DUE_UTC_HOUR))) return undefined;
  return { stationId, name, distanceKm, elevationM, days };
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

const CREDIT =
  'Source: Estonian Environment Agency (Keskkonnaagentuur, https://keskkonnaandmed.envir.ee/), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.';
const HOURS = 'Each value covers 18:00 UTC on the day before to 18:00 UTC on the date. These are not local calendar days.';
const UNSETTLED = 'The agency can still correct values of the last weeks, above all precipitation.';

/** The section, or `''`. */
export function formatEstonianHistory(
  temperature: StationHistoryProduct | undefined,
  precip: StationHistoryProduct | undefined,
  { tableDates, requestedDays, nowMs }: EstonianHistoryRange,
  prefs: UnitPreferences
): string {
  const unsettledFrom = dayText(dayOfInstant(nowMs) - ESTONIAN_DAILY_UNSETTLED_DAYS);
  const later = ({ temperatureDates, precipDates }: StationHistoryShown): string[] =>
    [temperatureDates.at(-1), precipDates.at(-1)].some((date) => date !== undefined && date >= unsettledFrom) ? [UNSETTLED] : [];
  return formatStationHistory(
    {
      heading: 'Measured by Estonian Environment Agency stations (Estonia)',
      ...(temperature ? { temperature } : {}),
      ...(precip ? { precip } : {}),
      tableDates,
      requestedDays,
      notes: (shown) => ({ hours: [HOURS], later: later(shown) }),
      // The agency marks no trace, so the word never stands in this section.
      traceNote: 'trace: less than 0.1 mm.',
      credit: CREDIT
    },
    prefs
  );
}
