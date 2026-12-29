/**
 * SMHI river flow (Sweden, hydrological observations, 15-minute discharge): pure, zero-I/O middle layer.
 *
 * Three-layer split: `SmhiHydroService` fetches the one national file of the last hour, this module parses it,
 * chooses the stations to show against a clock it is handed and renders the section, and the handler decides
 * when the section runs. This module owns the constants below; the service imports them from here, never the
 * reverse. It makes no network call and imports no service.
 *
 * Posture (G4, G6, G7, G8, G197, G206, G208, G341):
 * - A file with a wrong shape, another parameter or unit, or no usable value throws a fixed error: a national
 *   file is never honestly empty. A file in which every value is old or marked is good, with nothing to show.
 * - The newest value of a station decides, and is found by its own time, never by its place in the list. When
 *   it cannot be shown the station is dropped: no older value takes its place.
 * - The parsed form holds instants, numbers and quality letters, never an age or a choice.
 * - What SMHI's quality letters mean is not confirmed at the source, so they are used in the cautious direction
 *   only: `G` and `O` are shown, every other letter drops the value, and no text explains a letter.
 * - SMHI names the station and the main basin, never the river, and the text says so.
 * - Absence of a station asserts nothing. A reading is never called normal, low or safe, and is never a flood
 *   warning or an all-clear.
 */

import { METRIC_PREFERENCES, type UnitPreferences } from '../config/units.js';
import { calculateDistance, kmToMiles } from './distance.js';
import { formatDischarge } from './riverDischarge.js';
import { SMHI_LICENCE_URL, SMHI_OWNER } from './smhiObserved.js';
import { formatObservationAge } from './timezone.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Stations farther than this from the true point are left out, in kilometres. */
export const SMHI_FLOW_RADIUS_KM = 25;
/** Stations shown at the default detail levels. */
export const SMHI_FLOW_STATIONS_SHOWN = 3;
/** Stations shown at `detail: "full"`. */
export const SMHI_FLOW_STATIONS_SHOWN_FULL = 6;
/** The oldest reading shown: exactly 6 h is shown, 1 ms more is not. */
export const SMHI_FLOW_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** A shown reading older than this is marked stale: exactly 3 h is not, 1 ms more is. */
export const SMHI_FLOW_STALE_MS = 3 * 60 * 60 * 1000;
/** A time this far ahead of the clock reads as just now; one millisecond more is not a reading. */
export const SMHI_FLOW_FUTURE_SKEW_MS = 5 * 60 * 1000;
/** The span line covers the values up to this much older than the newest one, both ends included. */
export const SMHI_FLOW_SPAN_MS = 60 * 60 * 1000;
/** Plausible discharge, m³/s, inclusive. */
export const SMHI_FLOW_RANGE_CMS = { min: 0, max: 50_000 } as const;
/** Most stations one file may hold (154 on 2026-12-27). More is refused, never trimmed (G8). */
export const SMHI_FLOW_MAX_STATIONS = 5_000;
/** Most values one station may hold (4 on 2026-12-27). A station with more is skipped, never trimmed. */
export const SMHI_FLOW_MAX_VALUES = 100;
/** Largest body the service accepts (14 times the measured file). */
export const SMHI_FLOW_MAX_RESPONSE_BYTES = 1024 * 1024;
/** The one wait for the whole section, in milliseconds. */
export const SMHI_FLOW_SECTION_WAIT_MS = 6_000;
/** Fixed message: the answer was not a usable flow file. */
export const SMHI_FLOW_UNUSABLE_MESSAGE = 'SMHI returned an unusable river flow response';

/** The parameter and unit the file must name: `Vattenföring (15 min)`. */
const PARAMETER_KEY = '2';
const PARAMETER_UNIT = 'm³/s';
/** The letters whose values are shown. Every other one, and no letter, withholds the value. */
const SHOWN_LETTERS: ReadonlySet<string> = new Set(['G', 'O']);
/** Below this, and above 0, two decimals would print `0.00 m³/s`, which reads as a dry river. */
const SMALL_FLOW_CMS = 0.005;
/** Square miles in one square kilometre. */
const SQUARE_MILES_PER_KM2 = 0.386102;
const MINUTE_MS = 60_000;
/** Whole numbers with a thousands comma, whatever the computer's language (G334). */
const WHOLE_NUMBER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One value as sent: raw facts, never an age or a verdict (G6, G7). */
export interface SmhiFlowRow {
  /** Milliseconds since the epoch. */
  atMs: number;
  /** m³/s, or null when the row had no finite number. */
  value: number | null;
  letter: string | null;
}

export interface SmhiFlowStation {
  id: number;
  /** One clean line, in the source's own letters. */
  name: string;
  /** The main basin, not the river. */
  basin: string | null;
  /** The area that drains to the station, km². */
  basinKm2: number | null;
  latitude: number;
  longitude: number;
  rows: readonly SmhiFlowRow[];
  /** A row had an unreadable time, so the newest value is not known. */
  timeUnreadable: boolean;
}

/** A station to show, judged at one clock. */
export interface SmhiFlowReading {
  id: number;
  name: string;
  basin: string | null;
  basinKm2: number | null;
  distanceKm: number;
  /** The newest value, m³/s. */
  value: number;
  /** Whole minutes, floored, never below 0. */
  ageMinutes: number;
  stale: boolean;
  /**
   * The lowest and highest shown value of the hour up to the newest one, that one included. Both are `value` when two
   * different rows of that hour have one time.
   */
  lowest: number;
  highest: number;
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isPlausible(value: number | null): value is number {
  return value !== null && value >= SMHI_FLOW_RANGE_CMS.min && value <= SMHI_FLOW_RANGE_CMS.max;
}

function parseStation(raw: unknown): SmhiFlowStation | null {
  if (!isRecord(raw) || raw.owner !== SMHI_OWNER) return null;
  const { id } = raw;
  const name = singleLineText(raw.name);
  const latitude = finiteNumber(raw.latitude);
  const longitude = finiteNumber(raw.longitude);
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || name === undefined) return null;
  if (latitude === null || longitude === null || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  if (!Array.isArray(raw.value) || raw.value.length > SMHI_FLOW_MAX_VALUES) return null;

  const rows: SmhiFlowRow[] = [];
  let timeUnreadable = false;
  for (const entry of raw.value as unknown[]) {
    const atMs = isRecord(entry) ? entry.date : undefined;
    if (!isRecord(entry) || typeof atMs !== 'number' || !Number.isSafeInteger(atMs)) {
      timeUnreadable = true;
      continue;
    }
    rows.push({ atMs, value: finiteNumber(entry.value), letter: typeof entry.quality === 'string' ? entry.quality : null });
  }
  const size = finiteNumber(raw.catchmentSize);
  return {
    id,
    name,
    basin: singleLineText(raw.catchmentName) ?? null,
    basinKm2: size !== null && size > 0 ? size : null,
    latitude,
    longitude,
    rows,
    timeUnreadable
  };
}

/**
 * Parse the national file by field name; only stations that SMHI owns are kept. Throws the fixed error on a
 * body with no `station` array, on more than `SMHI_FLOW_MAX_STATIONS` entries, on another parameter or unit,
 * and when no kept station has a plausible value with a readable time, whatever its letter or age (G4). A
 * station that cannot be read is skipped. Equal copies of one station number are one station; when copies differ,
 * the number is dropped for the whole file, because the order in the file must not decide which reading is shown.
 */
export function parseSmhiFlow(body: unknown): SmhiFlowStation[] {
  if (
    !isRecord(body) ||
    !Array.isArray(body.station) ||
    body.station.length > SMHI_FLOW_MAX_STATIONS ||
    !isRecord(body.parameter) ||
    body.parameter.key !== PARAMETER_KEY ||
    body.parameter.unit !== PARAMETER_UNIT
  ) {
    throw new Error(SMHI_FLOW_UNUSABLE_MESSAGE);
  }
  const stations = new Map<number, SmhiFlowStation>();
  const inConflict = new Set<number>();
  for (const entry of body.station as unknown[]) {
    const station = parseStation(entry);
    if (station === null || inConflict.has(station.id)) continue;
    const present = stations.get(station.id);
    if (present === undefined) {
      stations.set(station.id, station);
    } else if (JSON.stringify(present) !== JSON.stringify(station)) {
      inConflict.add(station.id);
      stations.delete(station.id);
    }
  }
  const parsed = [...stations.values()];
  if (!parsed.some(({ rows }) => rows.some(({ value }) => isPlausible(value)))) {
    throw new Error(SMHI_FLOW_UNUSABLE_MESSAGE);
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

/** The row's number when its letter and its number can be shown, else null. */
function shownValue({ value, letter }: SmhiFlowRow): number | null {
  return letter !== null && SHOWN_LETTERS.has(letter) && isPlausible(value) ? value : null;
}

/**
 * What a station shows at `nowMs`, or null to drop it. An older value never stands in for the newest one. Two different
 * rows at the newest time drop the station; at an older time of the hour they take only the range away (G419).
 */
function readStation(
  station: SmhiFlowStation,
  nowMs: number
): Pick<SmhiFlowReading, 'value' | 'ageMinutes' | 'stale' | 'lowest' | 'highest'> | null {
  const { rows, timeUnreadable } = station;
  if (timeUnreadable || rows.length === 0 || !Number.isFinite(nowMs)) return null;

  const newestAt = Math.max(...rows.map(({ atMs }) => atMs));
  const [newest, ...same] = rows.filter(({ atMs }) => atMs === newestAt);
  if (newest === undefined || same.some((row) => row.value !== newest.value || row.letter !== newest.letter)) return null;

  const elapsedMs = nowMs - newestAt;
  if (-elapsedMs > SMHI_FLOW_FUTURE_SKEW_MS || elapsedMs > SMHI_FLOW_MAX_AGE_MS) return null;
  const value = shownValue(newest);
  if (value === null) return null;

  const hour = rows.filter(({ atMs }) => newestAt - atMs <= SMHI_FLOW_SPAN_MS);
  const isDoubtful = hour.some((row) =>
    hour.some((other) => other.atMs === row.atMs && (other.value !== row.value || other.letter !== row.letter))
  );
  const span = isDoubtful ? [value] : hour.map(shownValue).filter((shown) => shown !== null);
  return {
    value,
    ageMinutes: Math.max(0, Math.floor(elapsedMs / MINUTE_MS)),
    stale: elapsedMs > SMHI_FLOW_STALE_MS,
    lowest: Math.min(...span),
    highest: Math.max(...span)
  };
}

/**
 * The stations to show: at most `SMHI_FLOW_RADIUS_KM` from the true point, those with nothing to show dropped
 * first, so that a silent station never takes the place of a farther good one (G262), then the nearest `max`,
 * by distance and then station number.
 */
export function selectSmhiFlowStations(
  stations: readonly SmhiFlowStation[],
  latitude: number,
  longitude: number,
  max: number,
  nowMs: number
): SmhiFlowReading[] {
  const shown: SmhiFlowReading[] = [];
  for (const station of stations) {
    const distanceKm = calculateDistance(latitude, longitude, station.latitude, station.longitude);
    if (!Number.isFinite(distanceKm) || distanceKm > SMHI_FLOW_RADIUS_KM) continue;
    const reading = readStation(station, nowMs);
    if (reading === null) continue;
    const { id, name, basin, basinKm2 } = station;
    shown.push({ id, name, basin, basinKm2, distanceKm, ...reading });
  }
  return shown.sort((a, b) => a.distanceKm - b.distanceKm || a.id - b.id).slice(0, Math.max(0, max));
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

const HEADING = '## Measured River Flow (Sweden)';
const SOURCE_LINE = `*Source: SMHI, CC BY 4.0 (${SMHI_LICENCE_URL}). This server chose the stations and converted the units.*`;

function footer(detail: string): string {
  const shown =
    detail === 'full'
      ? `at most ${SMHI_FLOW_STATIONS_SHOWN_FULL}`
      : `at most ${SMHI_FLOW_STATIONS_SHOWN}; \`detail: "full"\` shows up to ${SMHI_FLOW_STATIONS_SHOWN_FULL}`;
  return (
    `*The nearest SMHI stations with a recent reading within ${SMHI_FLOW_RADIUS_KM} km (${shown}). ` +
    'These are measured readings, separate from the modeled answer above, which may be for a different river. ' +
    'SMHI names the station and the main basin, not the river: a station that drains a small area is on a small stream. ' +
    'Dams and power stations can change the flow within minutes. ' +
    'A value can be wrong, for example when there is ice. ' +
    'No flood level is given here, so a reading is not a flood warning or an all-clear.*'
  );
}

/**
 * SMHI writes names in capitals. Words split at spaces and hyphens: the first letter upper, the rest lower.
 * No `\b`, which breaks a word at Å, Ä and Ö, and no locale form, which follows the computer (G334).
 */
function titleCase(text: string): string {
  return text
    .split(/([ -])/)
    .map((word) => word.toLowerCase().replace(/\p{L}/u, (letter) => letter.toUpperCase()))
    .join('');
}

/** `formatDischarge`, with words for a flow too small for two decimals. A true 0 stays `0.00 m³/s`. */
function flowText(cms: number, prefs: UnitPreferences): string {
  if (cms > 0 && cms < SMALL_FLOW_CMS) {
    return prefs.distance === 'mi' ? 'less than 0.01 m³/s (less than 0.2 ft³/s)' : 'less than 0.01 m³/s';
  }
  return formatDischarge(cms, prefs);
}

/** Whether two flows print the same number: `1.00` and `1.0` do, `less than 0.01` and `0.01` do not. */
function printAlike(a: number, b: number): boolean {
  const [first, second] = [a, b].map((cms) => flowText(cms, METRIC_PREFERENCES).replaceAll(',', '')) as [string, string];
  return first === second || parseFloat(first) === parseFloat(second);
}

/** One decimal below 100, whole numbers from there, chosen by what is printed. */
function areaNumber(area: number): string {
  const oneDecimal = area.toFixed(1);
  return Number(oneDecimal) < 100 ? oneDecimal : WHOLE_NUMBER.format(area);
}

function basinLine({ basin, basinKm2 }: SmhiFlowReading, prefs: UnitPreferences): string | null {
  const parts: string[] = [];
  if (basin !== null) parts.push(titleCase(basin));
  // An area that would print as 0.0 says nothing.
  if (basinKm2 !== null && areaNumber(basinKm2) !== '0.0') {
    const miles = areaNumber(basinKm2 * SQUARE_MILES_PER_KM2);
    const second = prefs.distance === 'mi' && miles !== '0.0' ? ` (${miles} mi²)` : '';
    parts.push(`${areaNumber(basinKm2)} km²${second} drain to this station`);
  }
  return parts.length === 0 ? null : `- **Basin:** ${parts.join('; ')}`;
}

function stationBlock(reading: SmhiFlowReading, prefs: UnitPreferences): string {
  const { distanceKm, ageMinutes } = reading;
  const stale = reading.stale ? ` — stale, older than ${SMHI_FLOW_STALE_MS / 3_600_000} hours` : '';
  // The name went through singleLineText in the parser and follows a prefix of our own (G203).
  const lines = [
    `### Station ${titleCase(reading.name)}`,
    `- **Distance:** ${distanceKm.toFixed(1)} km (${kmToMiles(distanceKm).toFixed(1)} mi)`
  ];
  const basin = basinLine(reading, prefs);
  if (basin !== null) lines.push(basin);
  lines.push(`- **Discharge:** ${flowText(reading.value, prefs)} (observed ${formatObservationAge(ageMinutes)}${stale})`);
  // "Between", not "from … to": the span has no direction, and a falling flow must not read as a rise.
  // The printed m³/s number decides, so the line never says "between 1.8 m³/s (…) and 1.8 m³/s (…)".
  const { lowest, highest } = reading;
  if (!printAlike(lowest, highest)) {
    lines.push(`- **In the hour up to that reading:** between ${flowText(lowest, prefs)} and ${flowText(highest, prefs)}`);
  }
  return lines.join('\n');
}

/**
 * The section text, or `''` when there is no station to show. Blocks are separated by blank lines so each
 * renders as its own list (G233). `detail` only picks the footer's wording: the caller passes the matching
 * `max` to `selectSmhiFlowStations`.
 */
export function formatSmhiFlowSection(
  readings: readonly SmhiFlowReading[],
  prefs: UnitPreferences,
  detail: string
): string {
  if (readings.length === 0) return '';
  return [HEADING, ...readings.map((reading) => stationBlock(reading, prefs)), footer(detail), SOURCE_LINE].join('\n\n');
}
