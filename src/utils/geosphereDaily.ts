/**
 * Daily station values of GeoSphere Austria (data hub, `klima-v2-1d`): the request, the two parsers, the
 * choice of stations and the section's notes. Pure, zero I/O. `GeosphereDailyService` fetches; `stationHistoryTable.ts` owns the
 * limits, the coverage and the text.
 *
 * Posture (G4, G8, G197, G206, G262, G272, G274, G281, G349, G410):
 * - **An entry of the list is `COMBINED` or `INDIVIDUAL`.** A combined one joins stations at different places
 *   under today's place, so only individual ones are used. Both count when the list is tested for being whole.
 * - The place comes from the list. The answer's `coordinates` hold the latitude first and are never read.
 * - A station can be listed as valid and have no value for the range. The data decides, so up to four stations
 *   are asked for in one request, chosen after both limits.
 * - **Precipitation `-1` is "none" and `0` is "less than 0.1 mm"**, as the list says. The first reads as 0, the
 *   second as a trace. Any other negative number is no value.
 * - The answer is refused, and so never cached, when it could be read wrongly: an unreadable or repeated date, one
 *   outside the range asked for, a value list of another length, an unknown unit, and a station that was not asked
 *   for or stands twice. A station that is not in the answer has no days.
 */

import type { UnitPreferences } from '../config/units.js';
import {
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
  type StationHistoryProduct,
  type StationHistoryProductName,
  type StationHistoryShown
} from './stationHistoryTable.js';
import { MEASURED_ELEVATION_RANGE_M, isPlausiblePosition, valueInRange } from './measuredNearby.js';

/** Largest station list the service accepts (348 kB measured). */
export const GEOSPHERE_DAILY_LIST_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Largest answer the service accepts for the values (54 kB measured for four stations and a year). */
export const GEOSPHERE_DAILY_MAX_RESPONSE_BYTES = 1024 * 1024;
/** Fewest readable entries of the list, of both types. Below it, the list is refused. */
export const GEOSPHERE_DAILY_MIN_STATIONS = 500;
/** Readable entries of a whole list, a little under the 1,116 seen. Below it, the list is kept for minutes only. */
export const GEOSPHERE_DAILY_WHOLE_LIST_STATIONS = 1_050;
/** Most entries the list may hold. */
export const GEOSPHERE_DAILY_MAX_STATIONS = 10_000;
/** Most stations in one request. */
export const GEOSPHERE_DAILY_MAX_STATIONS_ASKED = 4;
/** Yesterday (UTC) is due from this UTC hour on. */
export const GEOSPHERE_DAILY_DUE_UTC_HOUR = 12;
/** Fixed message: the station list was not usable. */
export const GEOSPHERE_DAILY_LIST_UNUSABLE_MESSAGE = 'Austrian daily station list returned an unusable response';
/** Fixed message: the values were not usable. */
export const GEOSPHERE_DAILY_UNUSABLE_MESSAGE = 'Austrian daily station values returned an unusable response';

/** The values asked for, each with the unit that GeoSphere sends beside it, and the unit of a quality mark. */
const UNITS = { tlmax: '°C', tlmin: '°C', rr: 'mm' } as const;
const FLAG_UNIT = 'code';
type Parameter = keyof typeof UNITS;
const PARAMETERS = Object.keys(UNITS) as Parameter[];

/** Marks 0 (not checked) and 10 to 12 (checked by machine). From 20 on a person has checked the value. */
const LAST_MARK_WITHOUT_A_PERSON = 12;

/** One individual station of the list that has a height. */
export interface GeosphereDailyStation {
  /** Up to nine digits; it goes into a URL and a cache key. */
  stationId: string;
  /** Upstream text. Render it through `singleLineText`. */
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  /** The listed period in whole UTC days, both inclusive. */
  fromDay: number;
  toDay: number;
}

export interface GeosphereDailyList {
  /** The readable entries before any choice, combined ones included: the measure of a whole list. */
  readable: number;
  stations: GeosphereDailyStation[];
}

/** One day of a station, with what GeoSphere says about the check of each product. */
export interface GeosphereDay extends StationHistoryDay {
  /** No person has checked the high or the low yet. */
  uncheckedTemperature: boolean;
  /** No person has checked the amount yet. */
  uncheckedPrecip: boolean;
}

/** What was asked for. The parser needs it to refuse an answer to another question. */
export interface GeosphereDailyRequest {
  stationIds: readonly string[];
  startDate: string;
  endDate: string;
}

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A JSON number of up to nine digits, as text. */
function stationIdOf(value: unknown): string | undefined {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 999_999_999 ? String(value) : undefined;
}

/** A station number as text, and nothing else: it goes into a URL and a cache key (G5). */
export function isGeosphereStationId(id: unknown): id is string {
  return typeof id === 'string' && /^\d{1,9}$/.test(id);
}

/** The UTC day of an end of a listed period. Some periods end at 23:59:59. */
function periodDay(value: unknown): number | undefined {
  const match = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\+00:00$/.exec(value) : null;
  return match ? isoDayNumber(match[1]) : undefined;
}

/** The day of a stamp of the values: 00:00 UTC, with or without seconds, else undefined. */
function stampDay(value: unknown): number | undefined {
  const match = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})T00:00(?::00)?\+00:00$/.exec(value) : null;
  return match ? isoDayNumber(match[1]) : undefined;
}

// ---------------------------------------------------------------------------
// The station list
// ---------------------------------------------------------------------------

/**
 * The individual stations with a height, and the number of readable entries of both types. Throws a fixed error when
 * the body has no list, too many entries or fewer than `GEOSPHERE_DAILY_MIN_STATIONS` readable ones. An entry that
 * cannot be read is left out, and so is every entry of a number that stands there twice.
 */
export function parseGeosphereDailyStations(body: unknown): GeosphereDailyList {
  const unusable = (): Error => new Error(GEOSPHERE_DAILY_LIST_UNUSABLE_MESSAGE);
  if (!isFields(body) || !Array.isArray(body.stations)) throw unusable();
  const entries: unknown[] = body.stations;
  if (entries.length > GEOSPHERE_DAILY_MAX_STATIONS) throw unusable();
  const stations: GeosphereDailyStation[] = [];
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const entry of entries) {
    if (!isFields(entry) || (entry.type !== 'INDIVIDUAL' && entry.type !== 'COMBINED')) continue;
    const stationId = stationIdOf(entry.id);
    const fromDay = periodDay(entry.valid_from);
    const toDay = periodDay(entry.valid_to);
    if (stationId === undefined || fromDay === undefined || toDay === undefined) continue;
    if (!isPlausiblePosition(entry.lat, entry.lon)) continue;
    if (seen.has(stationId)) repeated.add(stationId);
    seen.add(stationId);
    const elevationM = valueInRange(entry.altitude, MEASURED_ELEVATION_RANGE_M);
    if (entry.type !== 'INDIVIDUAL' || elevationM === undefined) continue;
    stations.push({
      stationId,
      name: typeof entry.name === 'string' ? entry.name : '',
      latitude: entry.lat as number,
      longitude: entry.lon as number,
      elevationM,
      fromDay,
      toDay
    });
  }
  const readable = seen.size - repeated.size;
  if (readable < GEOSPHERE_DAILY_MIN_STATIONS) throw unusable();
  return { readable, stations: stations.filter((station) => !repeated.has(station.stationId)) };
}

export interface GeosphereDailyCandidate {
  station: GeosphereDailyStation;
  distanceKm: number;
}

/** The stations in reach whose listed period overlaps the range, nearest first. No cut here: the height comes first. */
export function listGeosphereCandidates(
  stations: readonly GeosphereDailyStation[],
  latitude: number,
  longitude: number,
  startDate: string,
  endDate: string
): GeosphereDailyCandidate[] {
  const startDay = isoDayNumber(startDate);
  const endDay = isoDayNumber(endDate);
  if (startDay === undefined || endDay === undefined) return [];
  return stationsInReach(
    stations.filter((station) => station.fromDay <= endDay && station.toDay >= startDay),
    latitude,
    longitude
  );
}

/** The candidates near the point's elevation, then the first four. */
export function limitGeosphereCandidates(
  candidates: readonly GeosphereDailyCandidate[],
  elevationM: number
): GeosphereDailyCandidate[] {
  return candidates
    .filter(({ station }) => isNearElevation(station.elevationM, elevationM))
    .slice(0, GEOSPHERE_DAILY_MAX_STATIONS_ASKED);
}

// ---------------------------------------------------------------------------
// The values
// ---------------------------------------------------------------------------

/** The query for some stations and a range. It holds no coordinate. */
export function geosphereDailyParams({ stationIds, startDate, endDate }: GeosphereDailyRequest): Record<string, string> {
  return {
    parameters: [...PARAMETERS, ...PARAMETERS.map((name) => `${name}_flag`)].join(','),
    station_ids: [...stationIds].sort().join(','),
    start: startDate,
    end: endDate
  };
}

/** What `rr` says: `-1` is none and `0` is less than 0.1 mm. */
function amountOf(value: unknown): { precipMm: number | null; trace: boolean } {
  if (value === -1) return { precipMm: 0, trace: false };
  const precipMm = plausibleAmount(typeof value === 'number' ? value : null);
  return { precipMm, trace: precipMm === 0 };
}

function isUnchecked(mark: unknown): boolean {
  return typeof mark === 'number' && mark >= 0 && mark <= LAST_MARK_WITHOUT_A_PERSON;
}

/**
 * The parser of one answer. It gives the days of each station by number, ascending, and throws one fixed error for
 * every refusal named in the module comment. A list of marks that is not there means no mark.
 */
export function geosphereDaysParser(request: GeosphereDailyRequest): (body: unknown) => Map<string, GeosphereDay[]> {
  const unusable = (): Error => new Error(GEOSPHERE_DAILY_UNUSABLE_MESSAGE);
  const startDay = isoDayNumber(request.startDate);
  const endDay = isoDayNumber(request.endDate);
  return (body) => {
    if (startDay === undefined || endDay === undefined) throw unusable();
    if (!isFields(body) || body.type !== 'FeatureCollection') throw unusable();
    if (!Array.isArray(body.timestamps) || !Array.isArray(body.features)) throw unusable();
    const stamps: unknown[] = body.timestamps;
    // Each stamp must be another day of the range, so a longer list is refused before it is walked.
    if (stamps.length > endDay - startDay + 1) throw unusable();
    const days = stamps.map((stamp) => {
      const day = stampDay(stamp);
      if (day === undefined || day < startDay || day > endDay) throw unusable();
      return day;
    });
    if (new Set(days).size !== days.length) throw unusable();
    const order = days.map((_, index) => index).sort((a, b) => days[a] - days[b]);

    const seriesOf = (slot: unknown, unit: string): unknown[] => {
      if (!isFields(slot) || slot.unit !== unit || !Array.isArray(slot.data) || slot.data.length !== days.length) {
        throw unusable();
      }
      return slot.data;
    };
    const asked = new Set(request.stationIds);
    const found = new Map<string, GeosphereDay[]>();
    for (const feature of body.features as unknown[]) {
      if (!isFields(feature) || !isFields(feature.properties) || !isFields(feature.properties.parameters)) throw unusable();
      const { station, parameters } = feature.properties as { station: unknown; parameters: Fields };
      const stationId = stationIdOf(station);
      if (stationId === undefined || !asked.has(stationId) || found.has(stationId)) throw unusable();
      const values = (name: Parameter): unknown[] => seriesOf(parameters[name], UNITS[name]);
      const marks = (name: Parameter): unknown[] => {
        const slot = parameters[`${name}_flag`];
        return slot === undefined ? [] : seriesOf(slot, FLAG_UNIT);
      };
      const [highs, lows, rains] = [values('tlmax'), values('tlmin'), values('rr')];
      const [highMarks, lowMarks, rainMarks] = [marks('tlmax'), marks('tlmin'), marks('rr')];
      found.set(
        stationId,
        order.map((index) => {
          const { high, low } = plausibleHighLow(highs[index] as number | null, lows[index] as number | null);
          const amount = amountOf(rains[index]);
          return {
            date: dayText(days[index]),
            high,
            low,
            ...amount,
            uncheckedTemperature:
              (high !== null && isUnchecked(highMarks[index])) || (low !== null && isUnchecked(lowMarks[index])),
            uncheckedPrecip: amount.precipMm !== null && isUnchecked(rainMarks[index])
          };
        })
      );
    }
    return found;
  };
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

const HEADING = 'Measured by GeoSphere Austria stations';
/** The year of the last change of hours that GeoSphere names. */
const LAST_CHANGE_OF_HOURS = '2003-01-01';
const CREDIT =
  'Source: GeoSphere Austria, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.';

function notesOf(
  shown: StationHistoryShown,
  startDate: string,
  hasUnchecked: boolean
): StationHistoryNotes {
  const { temperatureLabel, precipDates } = shown;
  const verb = temperatureLabel === 'High and low' ? 'cover' : 'covers';
  const sentences = [
    ...(temperatureLabel ? [`${temperatureLabel} ${verb} 18:00 UTC on the day before to 18:00 UTC on the date.`] : []),
    ...(precipDates.length > 0 ? ['Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day.'] : []),
    'These are not local calendar days.'
  ];
  return {
    hours: [
      sentences.join(' '),
      ...(startDate < LAST_CHANGE_OF_HOURS
        ? ['GeoSphere states these hours for its automatic stations. They replaced manual ones step by step since the 1980s, so earlier values may cover other hours.']
        : [])
    ],
    later: hasUnchecked
      ? ["Some of these values are not checked by hand yet and can still change. GeoSphere's check can take up to 6 months."]
      : []
  };
}

/** What the section is about: the range as asked for and as it can be answered. */
export interface GeosphereHistoryRange {
  startDate: string;
  tableDates: readonly string[];
  requestedDays: number;
  nowMs: number;
}

/**
 * The section, or `''`. For each product the nearest of the asked stations with values on enough due days: the high
 * decides for temperature, and its station gives the low too.
 */
export function formatGeosphereHistory(
  candidates: readonly GeosphereDailyCandidate[],
  daysById: ReadonlyMap<string, readonly GeosphereDay[]>,
  { startDate, tableDates, requestedDays, nowMs }: GeosphereHistoryRange,
  prefs: UnitPreferences
): string {
  const lastDue = lastDueDate(nowMs, GEOSPHERE_DAILY_DUE_UTC_HOUR);
  const nearestWith = (product: StationHistoryProductName): (Omit<StationHistoryProduct, 'days'> & { days: readonly GeosphereDay[] }) | undefined => {
    for (const { station, distanceKm } of candidates) {
      const days = daysById.get(station.stationId) ?? [];
      if (!hasStationHistoryCoverage(days, product, tableDates, lastDue)) continue;
      return { stationId: station.stationId, name: station.name, distanceKm, elevationM: station.elevationM, days };
    }
    return undefined;
  };
  const temperature = nearestWith('temperature');
  const precip = nearestWith('precip');
  const dates = new Set(tableDates);
  const hasUnchecked =
    (temperature?.days ?? []).some((day) => day.uncheckedTemperature && dates.has(day.date)) ||
    (precip?.days ?? []).some((day) => day.uncheckedPrecip && dates.has(day.date));
  return formatStationHistory(
    {
      heading: HEADING,
      ...(temperature ? { temperature } : {}),
      ...(precip ? { precip } : {}),
      tableDates,
      requestedDays,
      notes: (shown) => notesOf(shown, startDate, hasUnchecked),
      traceNote: 'trace: less than 0.1 mm.',
      credit: CREDIT
    },
    prefs
  );
}
