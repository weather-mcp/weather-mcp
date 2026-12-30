/**
 * Daily station values of the Slovenian Environment Agency (Agencija Republike Slovenije za okolje, ARSO), from the
 * archive on its own website: the two queries, the two parsers, the choice of stations and the section's notes. Pure,
 * zero I/O. `ArsoDailyService` fetches; `stationHistoryTable.ts` owns the limits, the coverage and the text.
 *
 * Posture (G4, G5, G8, G197, G262, G272, G274, G281, G349, G420):
 * - **The body is JavaScript, not JSON:** `AcademaPUJS.set({ … })` in a CDATA block, with names that have no quotes. It is
 *   never run. The names get quotes and `JSON.parse` reads it. A body with a name twice in one object is refused.
 * - **At most two stations are in an answer.** The archive leaves the others out and says nothing.
 * - **A question for one day has another form,** with no day in it. So the day before the range is always asked for too.
 * - **A missing value is a missing name,** never 0. `"0"` is none. The archive has no mark for a trace or for quality.
 * - A day is the number of minutes since 1 January 1800, and always a whole day. The columns `p0` to `p2` are found by the
 *   number of the quantity (`pid`), never by their place.
 * - **The hours are ARSO's own statement** ("Meteorološka opazovanja I"): the thermometers for the highest and lowest value
 *   are read at 21:00, the gauge at 07:00 (one hour later in summer time), so an amount has the date on which it was read.
 * - The list has test stations (`TEST988` to `TEST999`), and three buoys with the height 0. None is used.
 * - A station that moves gets another number, so no station moves within a range.
 */

import type { UnitPreferences } from '../config/units.js';
import { MEASURED_ELEVATION_RANGE_M, decimalOf, isPlausiblePosition, valueInRange } from './measuredNearby.js';
import {
  calendarDay,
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

/** Largest station list the service accepts (35 kB measured, for 1955). */
export const ARSO_DAILY_LIST_MAX_RESPONSE_BYTES = 512 * 1024;
/** Largest answer the service accepts for the values (32 kB measured for two stations and a year). */
export const ARSO_DAILY_MAX_RESPONSE_BYTES = 512 * 1024;
/** Fewest usable stations of a list (292 on 30 December 2026). Below it, the list is refused. */
export const ARSO_DAILY_MIN_STATIONS = 100;
/** Most stations in one request: the archive answers for no more. */
export const ARSO_DAILY_STATIONS_ASKED = 2;
/** Most stations tried for one product. Four, because the values of many stations come once a month. */
export const ARSO_DAILY_MAX_TRIES = 4;
/**
 * Yesterday (UTC) is never due. At 05:44 UTC the high and low of the day before were not there yet, and it is not known
 * when they come. A value of yesterday that is there is shown.
 */
export const ARSO_DAILY_DUE_UTC_HOUR = 24;
/** Fixed messages: an answer was not usable. */
export const ARSO_DAILY_LIST_UNUSABLE_MESSAGE = 'Slovenian daily station list returned an unusable response';
export const ARSO_DAILY_UNUSABLE_MESSAGE = 'Slovenian daily station values returned an unusable response';

/** The archive's numbers of the three quantities, with the unit that each must have. */
const QUANTITIES = {
  low: { pid: '36', unit: '°C' },
  high: { pid: '38', unit: '°C' },
  /** The amount of 24 hours at 07:00. */
  precip: { pid: '85', unit: 'mm' }
} as const;
type Quantity = keyof typeof QUANTITIES;

const MINUTES_PER_DAY = 1_440;
/** 1 January 1800 in days since 1970. */
const ARCHIVE_EPOCH_DAY = calendarDay(1800, 1, 1)!;
/** The archive's kind of a station that measures precipitation only. */
const PRECIPITATION_ONLY = 1;
/** Its kind of an automatic station. */
const AUTOMATIC = 4;
/** All kinds that are asked for. An entry of another kind is damaged: whether it is automatic decides the choice. */
const STATION_KINDS: readonly unknown[] = [PRECIPITATION_ONLY, 2, 3, AUTOMATIC];

export interface ArsoDailyStation {
  /** One to six digits; it goes into a URL and a cache key. */
  stationId: string;
  /** Upstream text. Render it through `singleLineText`. */
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  /** False for a station of the kind that measures precipitation only. */
  hasTemperature: boolean;
  isAutomatic: boolean;
}

/** What is asked for. The parser needs it to refuse an answer to another question. */
export interface ArsoDailyRequest {
  stationIds: readonly string[];
  /** `YYYY-MM-DD`, both inclusive. */
  startDate: string;
  endDate: string;
}

/** A station number as text, and nothing else: it goes into a URL and a cache key (G5). */
export function isArsoArchiveId(id: unknown): id is string {
  return typeof id === 'string' && /^\d{1,6}$/.test(id);
}

/** Whether two texts are real dates in order. */
export function isArsoDailyRange(startDate: string, endDate: string): boolean {
  const start = isoDayNumber(startDate);
  const end = isoDayNumber(endDate);
  return start !== undefined && end !== undefined && start <= end;
}

// ---------------------------------------------------------------------------
// The requests
// ---------------------------------------------------------------------------

/** The query for all stations that worked in the range. It names no place. */
export function arsoDailyStationParams(startDate: string, endDate: string): Record<string, string> {
  return { lang: 'si', d1: startDate, d2: endDate, type: STATION_KINDS.join(',') };
}

/** The query for the values, from the day before the range on. */
export function arsoDailyParams({ stationIds, startDate, endDate }: ArsoDailyRequest): Record<string, string> {
  return {
    lang: 'si',
    vars: Object.values(QUANTITIES).map(({ pid }) => pid).join(','),
    group: 'dailyData0',
    type: 'daily',
    id: stationIds.join(','),
    d1: dayText((isoDayNumber(startDate) ?? 0) - 1),
    d2: endDate
  };
}

// ---------------------------------------------------------------------------
// The two parsers
// ---------------------------------------------------------------------------

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** How many names all objects of a value have. */
function countNames(value: unknown): number {
  if (typeof value !== 'object' || value === null) return 0;
  const inner: unknown[] = Object.values(value);
  return inner.reduce<number>((sum, item) => sum + countNames(item), Array.isArray(value) ? 0 : inner.length);
}

/** The object in the body, or undefined. */
function archiveObject(body: unknown): Fields | undefined {
  if (typeof body !== 'string') return undefined;
  const match = /^\s*(?:<\?xml[^>]*\?>)?\s*<pujs><!\[CDATA\[AcademaPUJS\.set\(\s*(\{[\s\S]*\})\s*\)\]\]><\/pujs>\s*$/.exec(body);
  if (match === null) return undefined;
  let names = 0;
  // A text in quotes is matched first and kept as it is, so a name inside a text stays text.
  // The archive writes no name in quotes. One would escape the count, so it refuses the answer.
  let hasQuotedName = false;
  const json = match[1].replace(/"(?:[^"\\]|\\.)*"(\s*:)?|([A-Za-z_]\w*)(?=\s*:)/g, (whole: string, colon: string | undefined, name: string | undefined) => {
    if (colon !== undefined) hasQuotedName = true;
    if (name === undefined) return whole;
    names++;
    return `"${name}"`;
  });
  if (hasQuotedName) return undefined;
  try {
    const parsed: unknown = JSON.parse(json);
    // `JSON.parse` keeps the last of two equal names. Then one is lost, and nothing says which one was right.
    return isFields(parsed) && countNames(parsed) === names ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The number in a name such as `_1895`. A leading zero is refused: `_01895` would be a second name of one station or day. */
const numberOf = (name: string): string | undefined => /^_(0|[1-9]\d*)$/.exec(name)?.[1];

/** The stations of a range, and whether every entry of the list could be read. */
export interface ArsoDailyStationList {
  stations: ArsoDailyStation[];
  isWhole: boolean;
}

/** One entry of the list: `left-out` for a test station or a buoy, `damaged` for one that cannot be read. */
function stationOf(name: string, entry: unknown): ArsoDailyStation | 'left-out' | 'damaged' {
  const stationId = numberOf(name);
  if (!isArsoArchiveId(stationId) || !isFields(entry)) return 'damaged';
  const { lat, lon, alt, type } = entry;
  const title = singleLineText(entry.name);
  // A height of 0 is a buoy.
  if ((title !== undefined && /^TEST\d*$/i.test(title)) || alt === 0) return 'left-out';
  const elevationM = valueInRange(alt, MEASURED_ELEVATION_RANGE_M);
  if (title === undefined || elevationM === undefined || !isPlausiblePosition(lat, lon) || !STATION_KINDS.includes(type)) return 'damaged';
  return {
    stationId,
    name: title,
    latitude: lat as number,
    longitude: lon as number,
    elevationM,
    hasTemperature: type !== PRECIPITATION_ONLY,
    isAutomatic: type === AUTOMATIC
  };
}

/** The parser of the station list. A list with few usable stations is refused, and so never cached. */
export function parseArsoDailyStations(body: unknown): ArsoDailyStationList {
  const points = archiveObject(body)?.points;
  const entries = isFields(points) ? Object.entries(points).map(([name, entry]) => stationOf(name, entry)) : [];
  const stations = entries.filter((entry) => typeof entry !== 'string');
  if (stations.length < ARSO_DAILY_MIN_STATIONS) throw new Error(ARSO_DAILY_LIST_UNUSABLE_MESSAGE);
  return { stations, isWhole: !entries.includes('damaged') };
}

/** The column of each quantity, or undefined when one is missing or has another unit. */
function columnsOf(params: unknown): Record<Quantity, string> | undefined {
  if (!isFields(params)) return undefined;
  const columns: Partial<Record<Quantity, string>> = {};
  for (const quantity of Object.keys(QUANTITIES) as Quantity[]) {
    const { pid, unit } = QUANTITIES[quantity];
    const found = Object.entries(params).filter(([, param]) => isFields(param) && param.pid === pid);
    const [column, param] = found[0] ?? [];
    if (found.length !== 1 || column === undefined || !isFields(param) || param.unit !== unit) return undefined;
    columns[quantity] = column;
  }
  return columns as Record<Quantity, string>;
}

/**
 * The parser of the values: the days of each station by number, ascending. A station that is not in the answer has no
 * entry. Refused: an answer that does not say that its values are daily, a column that is missing, a station or a day that was not asked for, and the form for one day.
 */
export function arsoDaysParser(request: ArsoDailyRequest): (body: unknown) => Map<string, StationHistoryDay[]> {
  const unusable = (): Error => new Error(ARSO_DAILY_UNUSABLE_MESSAGE);
  const startDay = isoDayNumber(request.startDate);
  const endDay = isoDayNumber(request.endDate);
  return (body) => {
    const root = archiveObject(body);
    const columns = columnsOf(root?.params);
    const points = root?.points;
    if (startDay === undefined || endDay === undefined || root?.datatype !== 'daily' || columns === undefined || !isFields(points)) throw unusable();
    const stations = new Map<string, StationHistoryDay[]>();
    for (const [name, rows] of Object.entries(points)) {
      const stationId = numberOf(name);
      if (stationId === undefined || !request.stationIds.includes(stationId) || !isFields(rows)) throw unusable();
      const days: StationHistoryDay[] = [];
      for (const [stamp, row] of Object.entries(rows)) {
        const day = Number(numberOf(stamp) ?? NaN) / MINUTES_PER_DAY + ARCHIVE_EPOCH_DAY;
        if (!Number.isInteger(day) || day < startDay - 1 || day > endDay || !isFields(row)) throw unusable();
        if (day < startDay) continue;
        days.push({
          date: dayText(day),
          ...plausibleHighLow(decimalOf(row[columns.high]), decimalOf(row[columns.low])),
          precipMm: plausibleAmount(decimalOf(row[columns.precip])),
          trace: false
        });
      }
      stations.set(stationId, days.sort((a, b) => (a.date < b.date ? -1 : 1)));
    }
    return stations;
  };
}

// ---------------------------------------------------------------------------
// The choice of stations
// ---------------------------------------------------------------------------

export interface ArsoDailyCandidate {
  station: ArsoDailyStation;
  distanceKm: number;
}

/**
 * The stations in reach of the point, nearest first. No cut here: the height comes first. At 22 places an observer's
 * station and an automatic one stand together, with two numbers. The observer's comes first: its values are the ones that
 * were compared with a second source, and in Ljubljana its gauge caught 5 % more in 2024.
 */
export function listArsoCandidates(stations: readonly ArsoDailyStation[], latitude: number, longitude: number): ArsoDailyCandidate[] {
  return stationsInReach(stations, latitude, longitude).sort(
    (a, b) => a.distanceKm - b.distanceKm || Number(a.station.isAutomatic) - Number(b.station.isAutomatic)
  );
}

/** The first four candidates for the product near the point's elevation. */
export function limitArsoCandidates(
  candidates: readonly ArsoDailyCandidate[],
  product: StationHistoryProductName,
  elevationM: number
): ArsoDailyCandidate[] {
  return candidates
    .filter(({ station }) => (product === 'precip' || station.hasTemperature) && isNearElevation(station.elevationM, elevationM))
    .slice(0, ARSO_DAILY_MAX_TRIES);
}

/** What the section is about. */
export interface ArsoHistoryRange {
  tableDates: readonly string[];
  requestedDays: number;
  nowMs: number;
}

/** The product of a station, or undefined when it has values on too few due days. */
export function arsoProduct(
  product: StationHistoryProductName,
  { station, distanceKm }: ArsoDailyCandidate,
  days: readonly StationHistoryDay[],
  { tableDates, nowMs }: ArsoHistoryRange
): StationHistoryProduct | undefined {
  if (!hasStationHistoryCoverage(days, product, tableDates, lastDueDate(nowMs, ARSO_DAILY_DUE_UTC_HOUR))) return undefined;
  const { stationId, name, elevationM } = station;
  return { stationId, name, distanceKm, elevationM, days };
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

/** ARSO's terms ask for the words "Vir: Agencija Republike Slovenije za okolje". They name no CC licence. */
const CREDIT =
  'Vir: Agencija Republike Slovenije za okolje (Slovenian Environment Agency, https://meteo.arso.gov.si/). This server chose the stations and days and converted the units.';

function hoursNote({ temperatureLabel, precipDates }: StationHistoryShown): string {
  const verb = temperatureLabel === 'High and low' ? 'cover' : 'covers';
  return [
    ...(temperatureLabel ? [`${temperatureLabel} ${verb} about 20:00 UTC on the day before to 20:00 UTC on the date.`] : []),
    ...(precipDates.length > 0 ? ['Precipitation covers 06:00 UTC on the day before to 06:00 UTC on the date.'] : []),
    'These are not local calendar days.'
  ].join(' ');
}

/** The section, or `''`. */
export function formatArsoHistory(
  temperature: StationHistoryProduct | undefined,
  precip: StationHistoryProduct | undefined,
  { tableDates, requestedDays }: ArsoHistoryRange,
  prefs: UnitPreferences
): string {
  return formatStationHistory(
    {
      heading: 'Measured by ARSO stations (Slovenia)',
      ...(temperature ? { temperature } : {}),
      ...(precip ? { precip } : {}),
      tableDates,
      requestedDays,
      notes: (shown) => ({ hours: [hoursNote(shown)], later: [] }),
      // The archive marks no trace, so the word never stands in this section.
      traceNote: 'trace: less than 0.1 mm.',
      credit: CREDIT
    },
    prefs
  );
}
