/**
 * Daily station values of the Japan Meteorological Agency (JMA), from the month pages of its past weather search: the
 * query, the parser, the choice of stations and the section's notes. Pure, zero I/O. `JmaDailyService` fetches;
 * `stationHistoryTable.ts` owns the limits, the coverage and the text; `src/data/jmaStations.ts` is the station list.
 *
 * Posture (G4, G5, G8, G53, G99, G262, G272, G274, G281). The rules cited are in Japanese under
 * `https://www.data.jma.go.jp/stats/data/mdrr/man/`; all were read on 2026-12-30.
 * - **The day is 00:00 to 24:00 Japan time** for all three values (`nikkai.html`). Precipitation of 1990 and before can
 *   cover other hours (`sampling.html`), so main stations start in 1991.
 * - **AMeDAS stations start in 2010.** Until 2002 their high and low were the extremes of hourly readings, then of
 *   10-minute ones; the last station changed on 16 October 2009. Their precipitation had steps of 1 mm until March 2008.
 * - **The marks** (`remark.html`): `--` nothing fell. `)` a small part of the readings is missing, and JMA uses the value
 *   as a normal one. `]` too many are missing. `#` is doubtful. `×`, `///` and a blank are no value. Any other text is no value.
 * - **`0.0` has two meanings.** At a main station it fell, but under 0.5 mm: a trace. An AMeDAS station has the same `0.0`
 *   for a dry day, and never `--`, so there it is a zero with a note.
 * - **A page is read by its headers, and is whole or refused:** it has one table with one column for each value, and one
 *   row for each day of the month. The two kinds of station have other columns.
 * - **A page says what it is about in two places,** and both must name the area, station and month asked for: its breadcrumb,
 *   and the link of each day to its hourly values, which names the day too. A link elsewhere proves nothing. A row without
 *   a link is a day to come. It is blank, and it has no values here whatever stands in it.
 * - **The running day is never used** (`daysOverAt`). Its row was blank at 03:00 in Japan, and JMA does not promise that.
 * - **A page does not say that a station moved.** The station list does. A range over a move of 0.5 km or more, or one that
 *   starts before the first listed place, does not use the station.
 * - JMA states no limit for requests. Ours: a range within three calendar months, up to yesterday, and six pages for each answer.
 */

import type { UnitPreferences } from '../config/units.js';
import { JMA_STATIONS, type JmaPlaceRow, type JmaStationRow } from '../data/jmaStations.js';
import { calculateDistance } from './distance.js';
import type { RequestBox } from './measuredNearby.js';
import {
  STATION_HISTORY_MOVED_KM,
  calendarDay,
  dayOfInstant,
  dayText,
  formatStationHistory,
  hasStationHistoryCoverage,
  isNearElevation,
  lastDueDate,
  plausibleHighLow,
  stationsInReach,
  type StationHistoryDay,
  type StationHistoryProduct,
  type StationHistoryProductName,
  type StationHistoryShown
} from './stationHistoryTable.js';

/** Where the section is tried: all of Japan with its far islands. A filter, never a claim (G53). The station list is the second one. */
export const JAPAN_AREA: { readonly boxes: readonly RequestBox[]; readonly countryCodes: ReadonlySet<string> } = {
  boxes: [{ minLat: 20, maxLat: 46, minLon: 122.5, maxLon: 154.5 }],
  countryCodes: new Set(['jp'])
};

/** Japan is this many hours ahead of UTC, all year. */
export const JAPAN_UTC_OFFSET_HOURS = 9;
/** Largest page the service accepts (38 kB measured). */
export const JMA_DAILY_MAX_RESPONSE_BYTES = 512 * 1024;
/** Most calendar months that a range may touch, up to yesterday in Japan. */
export const JMA_DAILY_MAX_MONTHS = 3;
/** Most pages for one section, failed ones included. */
export const JMA_DAILY_MAX_PAGES = 6;
/** Most stations tried for one product. */
export const JMA_DAILY_MAX_TRIES = 2;
/** The first day of a range at a main station, and at an AMeDAS station. */
export const JMA_MAIN_FIRST_DATE = '1991-01-01';
export const JMA_AMEDAS_FIRST_DATE = '2010-01-01';
/** Yesterday (Japan) is due from this hour in Japan on. JMA names about 01:00, and at 03:00 it was there. */
export const JMA_DAILY_DUE_HOUR = 3;
/** Fixed message: a page was not usable. */
export const JMA_DAILY_UNUSABLE_MESSAGE = 'Japanese daily station values returned an unusable response';

/** Largest amount taken as real. The highest day so far is 922.5 mm (Hakone, 12 October 2019), above the shared limit. */
const MAX_AMOUNT_MM = 1_500;

export interface JmaDailyStation {
  /** JMA's number for the station: five digits for a main station, four for an AMeDAS one. */
  stationId: string;
  /** JMA's number for the area, two digits. A page needs it. */
  area: string;
  /** The romanised name, then the Japanese one. */
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  givesTemperature: boolean;
  givesPrecip: boolean;
}

export interface JmaDailyRequest {
  stationId: string;
  area: string;
  /** `YYYY-MM`. */
  month: string;
}

/** One day. */
export interface JmaDay extends StationHistoryDay {
  /** JMA has an amount and does not trust it (`]` or `#`). It may have rained. */
  hasUnclearAmount?: true;
}

/** Whether JMA counts a station among its main ones, by its number. */
function isMainStation(stationId: string): boolean {
  return stationId.length === 5;
}

/** Whether a request holds two numbers and a real month: they go into a URL and a cache key (G5). */
export function isJmaDailyRequest({ stationId, area, month }: JmaDailyRequest): boolean {
  return /^(\d{4}|\d{5})$/.test(stationId) && /^\d{2}$/.test(area) && /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(month);
}

/** The path and the query of one month page. */
export function jmaDailyPage({ stationId, area, month }: JmaDailyRequest): { path: string; params: Record<string, string> } {
  return {
    path: isMainStation(stationId) ? '/daily_s1.php' : '/daily_a1.php',
    params: { prec_no: area, block_no: stationId, year: month.slice(0, 4), month: String(Number(month.slice(5))), day: '', view: '' }
  };
}

/** The calendar months of a range, `YYYY-MM`, ascending. */
export function jmaMonths(startDate: string, lastDate: string): string[] {
  const months: string[] = [];
  let [year, month] = startDate.split('-').map(Number) as [number, number];
  for (let text = startDate.slice(0, 7); text <= lastDate.slice(0, 7); text = `${year}-${String(month).padStart(2, '0')}`) {
    months.push(text);
    [year, month] = month === 12 ? [year + 1, 1] : [year, month + 1];
  }
  return months;
}

// ---------------------------------------------------------------------------
// The parser
// ---------------------------------------------------------------------------

/** The joined header texts of each column that is read, in the form of the two page types. */
const COLUMNS = {
  high: ['気温(℃)最高', '気温最高(℃)'],
  low: ['気温(℃)最低', '気温最低(℃)'],
  precip: ['降水量(mm)合計', '降水量合計(mm)']
} as const;
const DAY_COLUMN = '日';
/** More columns than this are another table. The two page types have 21 and 18. */
const MAX_COLUMNS = 40;

interface Cell {
  isHeader: boolean;
  /** What stands between the tags of the cell, with its own markup. */
  html: string;
  columns: number;
  rows: number;
}

const unusable = (): Error => new Error(JMA_DAILY_UNUSABLE_MESSAGE);

/** A text with no tags and no white space. */
const bareText = (html: string): string => html.replace(/<[^<>]*>/g, '').replace(/&nbsp;|\s/g, '');

/** A span of a cell in any spelling that HTML allows, 1 when there is none. A second one or an odd one refuses the page. */
function spanOf(attributes: string, name: 'colspan' | 'rowspan'): number {
  const named = attributes.match(new RegExp(name, 'gi')) ?? [];
  if (named.length === 0) return 1;
  const value = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["']?)\\s*(\\d{1,2})\\s*\\1(?=\\s|$)`, 'i').exec(attributes)?.[2];
  if (named.length > 1 || value === undefined || Number(value) === 0) throw unusable();
  return Number(value);
}

/** The pieces of a text that each end with `end`. Anything but white space behind the last one refuses the page. */
function piecesOf(html: string, end: string | RegExp): string[] {
  const pieces = html.split(end);
  if (pieces.pop()?.trim() !== '') throw unusable();
  return pieces;
}

/** The cells of each row of the one table with the values. Anything beside a row or a cell refuses the page. */
function tableRows(html: string): Cell[][] {
  const starts = [...html.matchAll(/<table\b[^<>]*\bid=["']tablefix1["'][^<>]*>/g)];
  const start = starts[0];
  if (start === undefined || starts.length > 1) throw unusable();
  const from = start.index + start[0].length;
  const end = html.indexOf('</table>', from);
  if (end < 0) throw unusable();
  return piecesOf(html.slice(from, end), '</tr>').map((row) => {
    const cells = /^\s*<tr\b[^<>]*>([\s\S]*)$/.exec(row)?.[1];
    if (cells === undefined) throw unusable();
    return piecesOf(cells, /<\/t[hd]>/).map((cell): Cell => {
      const [, tag, attributes = '', inner = ''] = /^\s*<(t[hd])\b([^<>]*)>([\s\S]*)$/.exec(cell) ?? [];
      // A second start tag inside is a cell, a row or a table that was never closed.
      if (tag === undefined || /<t(?:[hdr]|able)\b/.test(inner)) throw unusable();
      return { isHeader: tag === 'th', html: inner, columns: spanOf(attributes, 'colspan'), rows: spanOf(attributes, 'rowspan') };
    });
  });
}

/** The header texts above each column, joined from top to bottom. Every place of the header must be covered exactly once. */
function columnTexts(headerRows: readonly Cell[][]): string[] {
  const width = (headerRows[0] ?? []).reduce((sum, { columns }) => sum + columns, 0);
  if (width === 0 || width > MAX_COLUMNS) throw unusable();
  const texts = Array.from({ length: width }, () => '');
  /** The first header row that is still free in each column. */
  const free = Array.from({ length: width }, () => 0);
  headerRows.forEach((row, index) => {
    let column = 0;
    for (const { html, columns, rows } of row) {
      while (column < width && free[column]! > index) column++;
      for (let end = column + columns; column < end; column++) {
        if (column >= width || free[column] !== index) throw unusable();
        texts[column] += bareText(html);
        free[column] = index + rows;
      }
    }
  });
  if (free.some((row) => row !== headerRows.length)) throw unusable();
  return texts;
}

function columnOf(texts: readonly string[], names: readonly string[]): number {
  const found = texts.flatMap((text, index) => (names.includes(text) ? [index] : []));
  if (found.length !== 1) throw unusable();
  return found[0]!;
}

/** The text of a cell with a value. Markup could join two texts to one number, so it refuses the page. */
function valueText({ html }: Cell): string {
  if (/[<>]/.test(html)) throw unusable();
  return html.trim();
}

/** A cell with one number and the mark behind it, or undefined for one with anything else. */
function markedNumber(text: string): { value: number; mark: string } | undefined {
  const match = /^(-?\d{1,4}(?:\.\d)?)\s?([)\]#]?)$/.exec(text);
  return match ? { value: Number(match[1]), mark: match[2]! } : undefined;
}

function temperatureOf(text: string): { value: number | null; isIncomplete: boolean } {
  const read = markedNumber(text);
  if (read === undefined || (read.mark !== '' && read.mark !== ')')) return { value: null, isIncomplete: false };
  return { value: read.value, isIncomplete: read.mark === ')' };
}

/** What the amount says: see the module comment. */
function amountOf(text: string, isMain: boolean): Pick<JmaDay, 'precipMm' | 'trace' | 'estimatedPrecip' | 'hasUnclearAmount'> {
  const none = { precipMm: null, trace: false } as const;
  const isDry = /^--(?:\s?\))?$/.test(text);
  const read = isDry ? { value: 0, mark: text.slice(2).trim() } : markedNumber(text);
  if (/[\]#]/.test(text)) return { ...none, hasUnclearAmount: true };
  if (read === undefined || read.value < 0 || read.value > MAX_AMOUNT_MM) return none;
  return {
    precipMm: read.value,
    trace: isMain && !isDry && read.value === 0,
    ...(read.mark === ')' && { estimatedPrecip: true })
  };
}

/** The whole query of a link, with the view that JMA gives it. JMA writes the month with two digits, and the day without a zero. */
function queryOf({ stationId, area, month }: JmaDailyRequest, day: string, view: string): string {
  const [year, monthNumber] = month.split('-') as [string, string];
  return `prec_no=${area}&block_no=${stationId}&year=${year}&month=${monthNumber}&day=${day}&view=${view}`;
}

const withPlainAnd = (html: string): string => html.replace(/&amp;/g, '&');

/** Refuses a page whose breadcrumb is not that of the request. It is the one link to the search with the search's name. */
function checkBreadcrumb(body: string, request: JmaDailyRequest): void {
  const links = [...body.matchAll(/<li>\s*<a href="\.\.\/index\.php\?([^"<>]*)">過去の気象データ検索<\/a>/g)];
  if (links.length !== 1 || withPlainAnd(links[0]![1]!) !== queryOf(request, '', '')) throw unusable();
}

/** Whether the first cell of a row links to the hourly values of the day. Anything but that link or the bare number refuses the page. */
function hasDayLink({ html }: Cell, request: JmaDailyRequest, day: number): boolean {
  const text = html.trim();
  if (text === String(day)) return false;
  const [, kind, query, shown] = /^<div class="a_print"><a href="hourly_([as])1\.php\?([^"<>]*)">(\d{1,2})<\/a><\/div>$/.exec(text) ?? [];
  if (query === undefined || shown !== String(day) || withPlainAnd(query) !== queryOf(request, String(day), 'p1')) throw unusable();
  // The two kinds of station give `0.0` another meaning.
  if (kind !== (isMainStation(request.stationId) ? 's' : 'a')) throw unusable();
  return true;
}

/** The parser of one month page: every day of the month, ascending. A day with nothing on the page has no values. */
export function jmaMonthParser(request: JmaDailyRequest): (body: unknown) => JmaDay[] {
  const { stationId, month } = request;
  const [year, monthNumber] = month.split('-').map(Number) as [number, number];
  return (body) => {
    if (typeof body !== 'string') throw unusable();
    checkBreadcrumb(body, request);
    const rows = tableRows(body);
    const firstDataRow = rows.findIndex((cells) => cells.some(({ isHeader }) => !isHeader));
    if (firstDataRow < 1) throw unusable();
    const headers = columnTexts(rows.slice(0, firstDataRow));
    const columns = { high: columnOf(headers, COLUMNS.high), low: columnOf(headers, COLUMNS.low), precip: columnOf(headers, COLUMNS.precip) };
    if (headers[0] !== DAY_COLUMN) throw unusable();

    const days = rows.slice(firstDataRow).map((cells, index): JmaDay => {
      const day = calendarDay(year, monthNumber, index + 1);
      const isPlain = cells.length === headers.length && cells.every(({ isHeader, columns: wide, rows: high }) => !isHeader && wide === 1 && high === 1);
      if (day === undefined || !isPlain) throw unusable();
      const isLinked = hasDayLink(cells[0]!, request, index + 1);
      const texts = { high: valueText(cells[columns.high]!), low: valueText(cells[columns.low]!), precip: valueText(cells[columns.precip]!) };
      // Nothing proves whose values these are.
      if (!isLinked) return { date: dayText(day), high: null, low: null, precipMm: null, trace: false };
      const high = temperatureOf(texts.high);
      const low = temperatureOf(texts.low);
      return {
        date: dayText(day),
        ...plausibleHighLow(high.value, low.value),
        ...(high.isIncomplete && { estimatedHigh: true }),
        ...(low.isIncomplete && { estimatedLow: true }),
        ...amountOf(texts.precip, isMainStation(stationId))
      };
    });
    // The next day must be one of another month, or the page was cut.
    if (days.length === 0 || calendarDay(year, monthNumber, days.length + 1) !== undefined) throw unusable();
    return days;
  };
}

/** The date in Japan at an instant. */
export function japaneseDate(atMs: number): string {
  return dayText(dayOfInstant(atMs + JAPAN_UTC_OFFSET_HOURS * 3_600_000));
}

/** The days that were over in Japan at an instant: that of the request, not of the answer. */
export function daysOverAt(days: readonly JmaDay[], atMs: number): JmaDay[] {
  const today = japaneseDate(atMs);
  return days.filter(({ date }) => date < today);
}

// ---------------------------------------------------------------------------
// The choice of stations
// ---------------------------------------------------------------------------

/** A station at the one place where it stood in the range. */
export interface JmaDailyCandidate {
  station: JmaDailyStation;
  distanceKm: number;
}

/** What the section is about. */
export interface JmaHistoryRange {
  tableDates: readonly string[];
  requestedDays: number;
  nowMs: number;
}

/** The place of a station on the last day of the range, or undefined when it had none, moved in the range or is not listed at its start. */
function placeOf(places: readonly JmaPlaceRow[], startDate: string, lastDate: string): JmaPlaceRow | undefined {
  const inRange = places.filter(([, , , , from, to]) => from <= lastDate && (to === undefined || to >= startDate));
  const last = inRange.at(-1);
  if (last === undefined || inRange[0]![4] > startDate || (last[5] !== undefined && last[5] < lastDate)) return undefined;
  const hasMoved = inRange.some(([latitude, longitude]) => calculateDistance(latitude, longitude, last[0], last[1]) >= STATION_HISTORY_MOVED_KM);
  return hasMoved ? undefined : last;
}

/** The stations in reach of the point, nearest first, or none when the range is too long. No cut here: the height comes first. */
export function listJmaCandidates(
  latitude: number,
  longitude: number,
  startDate: string,
  lastDate: string,
  stations: readonly JmaStationRow[] = JMA_STATIONS
): JmaDailyCandidate[] {
  if (jmaMonths(startDate, lastDate).length > JMA_DAILY_MAX_MONTHS) return [];
  const placed = stations.flatMap(([stationId, area, name, roman, places]): JmaDailyStation[] => {
    if (startDate < (isMainStation(stationId) ? JMA_MAIN_FIRST_DATE : JMA_AMEDAS_FIRST_DATE)) return [];
    const place = placeOf(places, startDate, lastDate);
    if (place === undefined) return [];
    const [lat, lon, elevationM, what] = place;
    return [{
      stationId, area, name: `${roman} (${name})`, latitude: lat, longitude: lon, elevationM,
      givesTemperature: what.includes('t'), givesPrecip: what.includes('p')
    }];
  });
  return stationsInReach(placed, latitude, longitude);
}

/** The first two candidates near the point's elevation that measure the product. */
export function limitJmaCandidates(candidates: readonly JmaDailyCandidate[], product: StationHistoryProductName, elevationM: number): JmaDailyCandidate[] {
  return candidates
    .filter(({ station }) => (product === 'temperature' ? station.givesTemperature : station.givesPrecip) && isNearElevation(station.elevationM, elevationM))
    .slice(0, JMA_DAILY_MAX_TRIES);
}

/** A station's product, with what its notes need. */
export interface JmaProduct extends StationHistoryProduct {
  days: readonly JmaDay[];
}

/** The product of a station, or undefined when it has values on too few due days. */
export function jmaProduct(
  product: StationHistoryProductName,
  { station: { stationId, name, elevationM }, distanceKm }: JmaDailyCandidate,
  days: readonly JmaDay[],
  { tableDates, nowMs }: JmaHistoryRange
): JmaProduct | undefined {
  const lastDue = lastDueDate(nowMs + JAPAN_UTC_OFFSET_HOURS * 3_600_000, JMA_DAILY_DUE_HOUR);
  if (!hasStationHistoryCoverage(days, product, tableDates, lastDue)) return undefined;
  return { stationId, name, distanceKm, elevationM, days };
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

const CREDIT =
  'Source: Japan Meteorological Agency website (https://www.data.jma.go.jp/stats/etrn/index.php), Public Data License (Version 1.0). This server chose the stations and days and converted the units.';
const HOURS = 'Each value covers 00:00 to 24:00 Japan time on the date.';
const UNCLEAR_ZERO = 'A zero at this precipitation station is a day with less than 0.5 mm. JMA does not say whether it was dry.';

function precipNotes(precip: JmaProduct | undefined, tableDates: readonly string[], { precipDates }: StationHistoryShown): string[] {
  if (precip === undefined || precipDates.length === 0) return [];
  const dates = new Set(tableDates);
  const days = precip.days.filter(({ date }) => dates.has(date));
  const unclear = days.filter(({ hasUnclearAmount }) => hasUnclearAmount).length;
  return [
    ...(!isMainStation(precip.stationId) && days.some(({ precipMm }) => precipMm === 0) ? [UNCLEAR_ZERO] : []),
    ...(unclear > 0
      ? [`Precipitation on ${unclear === 1 ? '1 day' : `${unclear} days`} reads "no value" although it may have fallen: JMA marks the amount as doubtful or as based on too few readings. The total leaves it out.`]
      : [])
  ];
}

/** The section, or `''`. */
export function formatJmaHistory(
  temperature: JmaProduct | undefined,
  precip: JmaProduct | undefined,
  { tableDates, requestedDays }: JmaHistoryRange,
  prefs: UnitPreferences
): string {
  return formatStationHistory(
    {
      heading: 'Measured by JMA stations (Japan)',
      ...(temperature ? { temperature } : {}),
      ...(precip ? { precip } : {}),
      tableDates,
      requestedDays,
      notes: (shown) => ({ hours: [HOURS], later: precipNotes(precip, tableDates, shown) }),
      traceNote: 'trace: less than 0.5 mm.',
      estimatedNote: '† a small part of the readings of the day is missing. JMA uses such a value as a normal one. A total has the mark when at least one of its days has it.',
      credit: CREDIT
    },
    prefs
  );
}
