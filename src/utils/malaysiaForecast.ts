/**
 * MET Malaysia district forecast: pure, zero-I/O layer.
 *
 * Area half: decode the committed district boundaries and pick the district of a point. This module
 * imports only the types of `src/data/malaysiaDistricts.ts`. The caller loads the data and hands
 * the decoded list in, so a server that never sees a Malaysian point never parses the file.
 *
 * Forecast half: parse the national MET Malaysia list, pick the days to show, translate the Malay
 * wording and render the section. The parsed list holds no clock and no choice (G7); the dates
 * shown are picked per call.
 *
 * Traps:
 * - The feed gives rows newest first, with no issue time. Dates are local calendar strings and are
 *   never passed through `new Date` (G162).
 * - Text from the feed reaches a table cell. It goes through `singleLineText`, is cut, and has its
 *   backslash and pipe escaped (G203).
 * - `MALAYSIA_BOX` is a request filter, never a claim that a point is in Malaysia (G53).
 * - Holes count. Putrajaya is a hole in Sepang; without the hole test, Sepang would take it.
 * - A district with no `id` (Kecil Lojing) has a polygon and no forecast. A point there has no
 *   district. It must not fall through to the shoreline rule, or a neighbour's forecast would show.
 * - Rings are `[lat, lon]`, as `pointInRing` takes them.
 */

import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import type { MalaysiaDistrict } from '../data/malaysiaDistricts.js';
import { pointInRing, type Ring } from './pointInPolygon.js';
import { formatTemperatureFromC } from './unitFormat.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * A point in no district takes the nearest one within this distance, in kilometres (inclusive).
 * It covers beaches, jetties and islets that the simplified coastline leaves out, and the narrow
 * gaps between districts whose borders do not match in the source.
 */
export const MALAYSIA_SHORELINE_KM = 2;

/** Every boundary vertex plus the shoreline distance, rounded outward. */
export const MALAYSIA_BOX = { minLat: 0.83, maxLat: 7.39, minLon: 99.61, maxLon: 119.3 } as const;

/** Most days the section shows. The feed has seven. */
export const MALAYSIA_MAX_DAYS = 7;

/** A list of this many rows or more is refused before any row is read (G8). The request asks for exactly this. */
export const MALAYSIA_ROW_LIMIT = 3000;

/** More than 8 times the measured answer (378 KB). */
export const MALAYSIA_MAX_RESPONSE_BYTES = 3 * 1024 * 1024;

/** One wait for the whole section: the request, the country lookup and the render. */
export const MALAYSIA_SECTION_WAIT_MS = 7_000;

/** A day's temperatures outside this range, in degrees Celsius, are dropped (inclusive). */
export const MALAYSIA_TEMP_RANGE_C = { min: 10, max: 45 } as const;

/** The whole country is UTC+8 all year, so one zone gives "today" at every point. */
export const MALAYSIA_TIME_ZONE = 'Asia/Kuala_Lumpur';

/** The fixed text of a refused answer. */
export const MALAYSIA_UNUSABLE_MESSAGE = 'MET Malaysia returned an unusable response';

/** Longest piece of unknown Malay wording shown in a cell, in code points. */
const MAX_UNKNOWN_TEXT_CODE_POINTS = 80;

/** The data file holds whole thousandths of a degree. */
const COORD_SCALE = 1000;

/** Kilometres in one degree of latitude, on a sphere of radius 6,371 km. */
const KM_PER_DEGREE = 111.195;

// ---------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------

/** One polygon with the bounding box of its outer ring. */
export interface DecodedMalaysiaPolygon {
  readonly outer: Ring;
  readonly holes: readonly Ring[];
  readonly minLat: number;
  readonly maxLat: number;
  readonly minLon: number;
  readonly maxLon: number;
}

export interface DecodedMalaysiaDistrict {
  readonly id?: string;
  readonly name: string;
  readonly polygons: readonly DecodedMalaysiaPolygon[];
}

/** The district whose forecast a point takes. */
export interface MalaysiaDistrictPick {
  readonly id: string;
  readonly name: string;
}

/** The first pair is absolute and each later pair is a difference. Sums stay whole until the end. */
function decodeRing(encoded: readonly number[]): Ring {
  const ring: Array<readonly [number, number]> = [];
  let lat = 0;
  let lon = 0;
  for (let i = 0; i + 1 < encoded.length; i += 2) {
    lat += encoded[i];
    lon += encoded[i + 1];
    ring.push([lat / COORD_SCALE, lon / COORD_SCALE]);
  }
  return ring;
}

function decodePolygon(rings: ReadonlyArray<readonly number[]>): DecodedMalaysiaPolygon {
  const [outer, ...holes] = rings.map(decodeRing);
  const lats = outer.map(([lat]) => lat);
  const lons = outer.map(([, lon]) => lon);
  return {
    outer,
    holes,
    minLat: Math.min(...lats),
    maxLat: Math.max(...lats),
    minLon: Math.min(...lons),
    maxLon: Math.max(...lons)
  };
}

/** Turn the data file's records into `[lat, lon]` rings. File order is kept. */
export function decodeMalaysiaDistricts(
  records: readonly MalaysiaDistrict[]
): readonly DecodedMalaysiaDistrict[] {
  return records.map(({ id, name, polygons }) => ({ id, name, polygons: polygons.map(decodePolygon) }));
}

// ---------------------------------------------------------------------------
// Area pick
// ---------------------------------------------------------------------------

/** Whether a point is worth a lookup. True in parts of Thailand, Singapore, Brunei and Indonesia. */
export function isInMalaysiaBox(latitude: number, longitude: number): boolean {
  return (
    latitude >= MALAYSIA_BOX.minLat &&
    latitude <= MALAYSIA_BOX.maxLat &&
    longitude >= MALAYSIA_BOX.minLon &&
    longitude <= MALAYSIA_BOX.maxLon
  );
}

/**
 * A hole's own edge is outside the polygon, so the district that fills the hole takes the edge.
 * The box comes first because `pointInRing` reads every vertex before its own box test.
 */
function isInPolygon(latitude: number, longitude: number, polygon: DecodedMalaysiaPolygon): boolean {
  if (
    latitude < polygon.minLat ||
    latitude > polygon.maxLat ||
    longitude < polygon.minLon ||
    longitude > polygon.maxLon
  ) {
    return false;
  }
  return (
    pointInRing(latitude, longitude, polygon.outer) &&
    !polygon.holes.some((hole) => pointInRing(latitude, longitude, hole))
  );
}

/** Distance from a point to the nearest edge of a ring, on a plane local to the point. */
function distanceToRingKm(latitude: number, longitude: number, ring: Ring): number {
  const lonScale = Math.cos((latitude * Math.PI) / 180);
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const ax = (ring[j][1] - longitude) * lonScale;
    const ay = ring[j][0] - latitude;
    const dx = (ring[i][1] - longitude) * lonScale - ax;
    const dy = ring[i][0] - latitude - ay;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best * KM_PER_DEGREE;
}

/**
 * The district of a point, or undefined when it has none.
 *
 * The first district in file order that holds the point wins. If none does, the nearest one within
 * `MALAYSIA_SHORELINE_KM` wins, the first on a tie. A district with no `id` ends the search.
 */
export function pickMalaysiaDistrict(
  latitude: number,
  longitude: number,
  districts: readonly DecodedMalaysiaDistrict[]
): MalaysiaDistrictPick | undefined {
  if (!isInMalaysiaBox(latitude, longitude)) {
    return undefined;
  }

  let found = districts.find((district) =>
    district.polygons.some((polygon) => isInPolygon(latitude, longitude, polygon))
  );

  if (found === undefined) {
    let nearestKm = Infinity;
    for (const district of districts) {
      for (const polygon of district.polygons) {
        const km = distanceToRingKm(latitude, longitude, polygon.outer);
        if (km <= MALAYSIA_SHORELINE_KM && km < nearestKm) {
          nearestKm = km;
          found = district;
        }
      }
    }
  }

  return found?.id === undefined ? undefined : { id: found.id, name: found.name };
}

// ---------------------------------------------------------------------------
// Forecast parse
// ---------------------------------------------------------------------------

/** One district-day as published. Text is Malay and unchanged. A field the row lacks is absent. */
export interface MalaysiaForecastRow {
  readonly districtId: string;
  /** Local calendar date, `YYYY-MM-DD`. */
  readonly date: string;
  readonly morning?: string;
  readonly afternoon?: string;
  readonly night?: string;
  readonly minC?: number;
  readonly maxC?: number;
}

/** The request filter: every `Ds` district id, one page. The URL is built by the service. */
export function malaysiaForecastParams(): { contains: string; limit: number } {
  return { contains: 'Ds@location__location_id', limit: MALAYSIA_ROW_LIMIT };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date: 2026-02-30 is not one. */
function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) {
    return false;
  }
  const parsed = DateTime.fromISO(value, { zone: 'utc' });
  return parsed.isValid && parsed.toFormat('yyyy-MM-dd') === value;
}

/** Period text counts when it is a string with something printable in it. */
function periodText(value: unknown): string | undefined {
  return typeof value === 'string' && singleLineText(value) !== undefined ? value : undefined;
}

/** A temperature is a finite number. A string is not one. */
function temperature(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function inRange(celsius: number): boolean {
  return celsius >= MALAYSIA_TEMP_RANGE_C.min && celsius <= MALAYSIA_TEMP_RANGE_C.max;
}

/**
 * A day's low and high. A side out of range, or a low above the high, drops both: the pair cannot
 * be trusted. It is decided here and not at render, so that a day with nothing else to show is a
 * blank day and never reaches the country lookup.
 */
function temperaturePair(low: unknown, high: unknown): { minC?: number; maxC?: number } {
  const minC = temperature(low);
  const maxC = temperature(high);
  if ((minC !== undefined && !inRange(minC)) || (maxC !== undefined && !inRange(maxC))) {
    return {};
  }
  return minC !== undefined && maxC !== undefined && minC > maxC ? {} : { minC, maxC };
}

function parseRow(raw: unknown): MalaysiaForecastRow | undefined {
  if (!isRecord(raw) || !isRecord(raw.location)) {
    return undefined;
  }
  const districtId = raw.location.location_id;
  const date = raw.date;
  if (typeof districtId !== 'string' || !/^Ds\d+$/.test(districtId)) {
    return undefined;
  }
  if (typeof date !== 'string' || !isCalendarDate(date)) {
    return undefined;
  }
  const row: { -readonly [K in keyof MalaysiaForecastRow]: MalaysiaForecastRow[K] } = { districtId, date };
  const morning = periodText(raw.morning_forecast);
  const afternoon = periodText(raw.afternoon_forecast);
  const night = periodText(raw.night_forecast);
  const { minC, maxC } = temperaturePair(raw.min_temp, raw.max_temp);
  if (morning !== undefined) row.morning = morning;
  if (afternoon !== undefined) row.afternoon = afternoon;
  if (night !== undefined) row.night = night;
  if (minC !== undefined) row.minC = minC;
  if (maxC !== undefined) row.maxC = maxC;
  return row;
}

/** A row with a good id and date and nothing to show. It is kept so that it still counts as a duplicate. */
function isBlank(row: MalaysiaForecastRow): boolean {
  return (
    row.morning === undefined &&
    row.afternoon === undefined &&
    row.night === undefined &&
    row.minC === undefined &&
    row.maxC === undefined
  );
}

/**
 * The national list, parsed by field name. Throws `MALAYSIA_UNUSABLE_MESSAGE` for a body that is
 * not a list (`''` included), an empty list, a list of 3,000 rows or more (checked before any row
 * is read) and a list with no readable row. Other rows are dropped one by one. Nothing is chosen
 * here: no date, no district, no clock.
 */
export function parseMalaysiaForecast(body: unknown): MalaysiaForecastRow[] {
  if (!Array.isArray(body) || body.length === 0 || body.length >= MALAYSIA_ROW_LIMIT) {
    throw new Error(MALAYSIA_UNUSABLE_MESSAGE);
  }
  const rows: MalaysiaForecastRow[] = [];
  let readable = 0;
  for (let i = 0; i < body.length; i++) {
    const row = parseRow(body[i]);
    if (row === undefined) {
      continue;
    }
    rows.push(row);
    if (!isBlank(row)) {
      readable++;
    }
  }
  if (readable === 0) {
    throw new Error(MALAYSIA_UNUSABLE_MESSAGE);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Day selection
// ---------------------------------------------------------------------------

/**
 * The days to show for one district, oldest first: the local dates from today through
 * `min(days, 7)` dates. "Today" is read from `nowMs` in the Malaysian zone. A date with two rows is
 * unreadable and left out, even when the rows are equal. A blank day is left out.
 */
export function selectMalaysiaDays(
  rows: readonly MalaysiaForecastRow[],
  districtId: string,
  days: number,
  nowMs: number
): MalaysiaForecastRow[] {
  if (!Number.isFinite(days) || days < 1 || !Number.isFinite(nowMs)) {
    return [];
  }
  const count = Math.min(Math.floor(days), MALAYSIA_MAX_DAYS);
  const first = DateTime.fromMillis(nowMs, { zone: MALAYSIA_TIME_ZONE }).toFormat('yyyy-MM-dd');
  const last = DateTime.fromISO(first, { zone: 'utc' })
    .plus({ days: count - 1 })
    .toFormat('yyyy-MM-dd');

  const byDate = new Map<string, MalaysiaForecastRow[]>();
  for (const row of rows) {
    // Dates are `YYYY-MM-DD`, so a string comparison is a date comparison.
    if (row.districtId !== districtId || row.date < first || row.date > last) {
      continue;
    }
    const same = byDate.get(row.date);
    if (same === undefined) {
      byDate.set(row.date, [row]);
    } else {
      same.push(row);
    }
  }
  const shown: MalaysiaForecastRow[] = [];
  for (const [, same] of byDate) {
    if (same.length === 1 && !isBlank(same[0])) {
      shown.push(same[0]);
    }
  }
  return shown.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// ---------------------------------------------------------------------------
// Translation
// ---------------------------------------------------------------------------

const WEATHER: Readonly<Record<string, string>> = {
  'tiada hujan': 'No rain',
  berjerebu: 'Hazy',
  berangin: 'Windy',
  mendung: 'Cloudy'
};

/** Rain and thunderstorms alone take an extent and an area. */
const PRECIPITATION: Readonly<Record<string, string>> = {
  hujan: 'rain',
  'ribut petir': 'thunderstorms'
};

const EXTENT_PREFIX: Readonly<Record<string, string>> = {
  'di satu dua tempat': 'Isolated',
  'di beberapa tempat': 'Scattered',
  menyeluruh: 'Widespread'
};

const AREA: Readonly<Record<string, string>> = {
  'di kawasan pantai': 'over coastal areas',
  'di kawasan pedalaman': 'over inland areas'
};

const TRANSLATION_PATTERN = new RegExp(
  `^(${Object.keys(PRECIPITATION).join('|')})` +
    `(?: (${[...Object.keys(EXTENT_PREFIX), 'di kebanyakan tempat'].join('|')}))?` +
    `(?: (${Object.keys(AREA).join('|')}))?$`
);

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A cell holds one line: a backslash or a pipe would change the table (G203). */
function escapeCell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

/** Unknown wording is shown as published: one line, cut at 80 code points, then cell-safe. */
function asPublished(text: string): string | undefined {
  const line = singleLineText(text);
  if (line === undefined) {
    return undefined;
  }
  const points = Array.from(line);
  const cut =
    points.length > MAX_UNKNOWN_TEXT_CODE_POINTS
      ? `${points.slice(0, MAX_UNKNOWN_TEXT_CODE_POINTS).join('')}\u2026`
      : line;
  return escapeCell(cut);
}

/**
 * Malay forecast wording into English, built from parts. The whole value must be used up: a value
 * with a part that is not known (`Hujan di beberapa tempat dan ribut petir`) is shown as published.
 * Returns undefined when the text has nothing to show. No severity word is ever added.
 */
export function translateMalayForecast(text: string): string | undefined {
  if (typeof text !== 'string') {
    return undefined;
  }
  const normal = text.toLowerCase().replace(/\s+/g, ' ').trim().replace(/\.$/, '').trim();

  if (Object.prototype.hasOwnProperty.call(WEATHER, normal)) {
    return WEATHER[normal];
  }
  const parts = TRANSLATION_PATTERN.exec(normal);
  if (parts !== null) {
    const what = PRECIPITATION[parts[1]];
    const extent = parts[2];
    const area = parts[3] === undefined ? '' : ` ${AREA[parts[3]]}`;
    if (extent === undefined) {
      return `${capitalise(what)}${area}`;
    }
    if (extent === 'di kebanyakan tempat') {
      return `${capitalise(what)} in most places${area}`;
    }
    return `${EXTENT_PREFIX[extent]} ${what}${area}`;
  }
  return asPublished(text);
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

const NO_VALUE = '\u2014';

function periodCell(value: string | undefined): string {
  return value === undefined ? NO_VALUE : (translateMalayForecast(value) ?? NO_VALUE);
}

/** `low / high`. One missing side shows `—` for that side only. The parser has checked the pair. */
function temperatureCell(row: MalaysiaForecastRow, prefs: UnitPreferences): string {
  const { minC, maxC } = row;
  if (minC === undefined && maxC === undefined) {
    return NO_VALUE;
  }
  const low = minC === undefined ? NO_VALUE : formatTemperatureFromC(minC, prefs);
  const high = maxC === undefined ? NO_VALUE : formatTemperatureFromC(maxC, prefs);
  return `${low} / ${high}`;
}

function dateCell(date: string): string {
  return DateTime.fromISO(date, { zone: 'utc', locale: 'en-US' }).toFormat('ccc, LLL d');
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) {
    return names.join('');
  }
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The section, with no blank line at either end. Both names come from the geometry file, never
 * from the feed. Notes are separated by blank lines, or Markdown joins them (G233). `days` must
 * not be empty; the caller shows no section for no days.
 */
export function formatMalaysiaSection(
  districtName: string,
  separateNames: readonly string[],
  days: readonly MalaysiaForecastRow[],
  prefs: UnitPreferences
): string {
  const lines: string[] = [
    '## MET Malaysia district forecast',
    '',
    `**District:** ${singleLineText(districtName) ?? NO_VALUE}`,
    '',
    '| Date | Morning | Afternoon | Night | Low / High |',
    '|---|---|---|---|---|'
  ];
  for (const day of days) {
    lines.push(
      `| ${dateCell(day.date)} | ${periodCell(day.morning)} | ${periodCell(day.afternoon)} | ` +
        `${periodCell(day.night)} | ${temperatureCell(day, prefs)} |`
    );
  }
  lines.push('');
  if (separateNames.length > 0) {
    const where = separateNames.length === 1 ? 'there' : 'in one of them';
    lines.push(
      `*MET Malaysia also forecasts ${joinNames(separateNames)} separately. ` +
        `If your point is ${where}, this is not its forecast.*`,
      ''
    );
  }
  lines.push(
    '*Official forecast for the whole district, separate from the model forecast above; the two can differ. ' +
      'The source gives no issue time. Translated from Malay by this server; wording it does not know is shown in Malay. ' +
      'It is not a warning service.*',
    '',
    '*Source: MET Malaysia via data.gov.my (CC BY 4.0). District boundaries: Department of Statistics Malaysia (DOSM), ' +
      'simplified; approximate near a district line.*'
  );
  return lines.join('\n');
}
