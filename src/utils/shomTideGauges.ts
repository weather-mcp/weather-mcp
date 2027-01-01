/**
 * French tide gauges (Shom, REFMAR): pure, zero-I/O middle layer.
 *
 * Three-layer split: `ShomService` fetches the national gauge list and the last hours of one gauge; this module
 * builds the request parameters, parses the bodies, chooses the gauge and writes the part. The service imports the
 * constants from here, never the reverse.
 *
 * What a change must keep:
 * - **A level is shown only when the answer that holds it names the chart zero** (`Référence verticale :
 *   zero_hydrographique`). Seven of 37 gauges read on 2027-01-01 had an unknown instrument zero; their number would look
 *   like a height of a tide table and is not one.
 * - **`state` is no proof.** On 2027-01-01 gauges marked `KO` and `ASYNC` sent values of the last minutes. It only puts
 *   the working ones first. So the text says "gauge", never "nearest gauge".
 * - **A value that stays the same for half an hour is not a reading.** At Cancale the water fell below the sensor, which
 *   then sent 5.825 m for 95 minutes.
 * - **A height more than 1.5 m from the median of the 15 minutes before it is not shown.** Nobody checks these values. A
 *   real jump of that size (a tsunami) then shows no level, which is the safe side.
 * - The newest row decides. No older value stands in for an unusable, doubtful or future one, and an
 *   answer with a future one is refused when it arrives, so that it cannot grow into the present in the cache. The row for the change
 *   passes the same checks; when it is doubtful the level stays and the change is left out.
 * - Shom's tide predictions have another licence and are never read.
 * - Ages are judged against the caller's clock. Nothing here reads one.
 */

import { defaultUnitPreferences } from '../config/units.js';
import type { ShomTideGaugeRow } from '../types/shom.js';
import { bearingDegrees, calculateDistance } from './distance.js';
import { HUBEAU_EUROPE_BOXES } from './hubeauGauges.js';
import { OVERSEAS_PLACES } from './meteoAlarmArea.js';
import { formatStationDistance } from './tides.js';
import { formatInTimezoneWithZone, formatObservationAge } from './timezone.js';
import { singleLineText } from './upstreamText.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** A gauge farther than this from the point is not used, in kilometres (as the CO-OPS water level). */
export const SHOM_RADIUS_KM = 25;
/** A reading older than this is not shown (as the CO-OPS water level). */
export const SHOM_MAX_AGE_MS = 3 * HOUR_MS;
/** What one request asks for: the age limit and the hour before it, for the change. */
export const SHOM_WINDOW_MS = SHOM_MAX_AGE_MS + HOUR_MS;
/** A reading stamped later than now plus this is refused (clock skew). */
export const SHOM_FUTURE_SKEW_MS = 5 * MINUTE_MS;
/** One value for this long, at `SHOM_STUCK_MIN_ROWS` instants or more, is a sensor that stands still. */
export const SHOM_STUCK_MS = 30 * MINUTE_MS;
export const SHOM_STUCK_MIN_ROWS = 6;
/**
 * A height farther than this from the median of the `SHOM_JUMP_WINDOW_MS` before it is doubtful, in metres. A tide of 14 m
 * range moves 0.9 m at most in that time.
 */
export const SHOM_MAX_JUMP_M = 1.5;
export const SHOM_JUMP_WINDOW_MS = 15 * MINUTE_MS;
/** How far the row for the change may lie from one hour before the newest. */
const CHANGE_TOLERANCE_MS = 5 * MINUTE_MS;
/** Heights outside this are faults, in metres. The highest French tides reach about 14 m above the chart zero. */
export const SHOM_LEVEL_RANGE_M = { min: -3, max: 17 } as const;
/** Gauges asked for one point, one after the other, until one has a level to show. */
export const SHOM_MAX_TRIES = 4;
/** List rows read (176 on 2027-01-01). One past this refuses the list (G8). */
export const SHOM_MAX_GAUGES = 2_000;
/** A list with fewer usable gauges is held for minutes, not for a day. */
export const SHOM_SHORT_LIST = 100;
/** Reading rows accepted (241 in 4 hours of minute values). One past this refuses the answer (G8). */
export const SHOM_MAX_ROWS = 2_000;
/** Over 8 times the 27,918 bytes of the list. */
export const SHOM_LIST_MAX_RESPONSE_BYTES = 256 * 1024;
/** Over 8 times the 7,071 bytes of the largest answer for 4 hours. */
export const SHOM_READINGS_MAX_RESPONSE_BYTES = 128 * 1024;

/** Fixed message: the answer was not a usable gauge list or reading file. */
export const SHOM_UNUSABLE_MESSAGE = 'Shom tide gauge service returned an unusable response';

export const SHOM_PART_HEADING = '### Sea level now (French tide gauge)';
/** The one line under the heading when a reading request failed. */
export const SHOM_FAILURE_LINE = 'French tide gauge readings could not be retrieved.';
/** The observed section's intro when this part renders. */
export const SHOM_SECTION_INTRO =
  '*Observed and preliminary data from NOAA CO-OPS, NOAA NDBC and French tide gauges (Shom, REFMAR) — not for navigation.*';

const LEVEL_NOTE =
  "*Raw value that nobody has checked. It is a height above this gauge's chart zero (zéro hydrographique), not a water depth, and cannot be compared with heights from another zero, such as other tide heights in this answer. It is no tide prediction and no flood warning.*";

/** The two networks with a licence record, each with the credit that its own record asks for. Do not reword. */
const CREDITS = {
  RONIM: 'REFMAR. http://dx.doi.org/10.17183/REFMAR#RONIM',
  REFMAR: 'REFMAR. http://dx.doi.org/10.17183/REFMAR#PARTENAIRES'
} as const;

export type ShomNetwork = keyof typeof CREDITS;

/** One gauge of the national list: metadata only, never a reading (G7). */
export interface ShomGauge {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  network: ShomNetwork;
  /** Shom's own word is `OK`. Only an order of trying, no proof. */
  working: boolean;
}

export interface ShomReadings {
  /** The gauge's own name in the answer, as the list writes it. */
  station: string;
  operators?: string;
  /** True only when the answer names the chart zero. */
  chartZero: boolean;
  /** Oldest first. A row with a time and no usable height has no `metres`. */
  rows: Array<{ timeMs: number; metres?: number }>;
}

export interface NearShomGauge {
  gauge: ShomGauge;
  distanceKm: number;
  bearing: number;
}

export interface ShomLevel {
  timeMs: number;
  metres: number;
  /** Newest height minus the one an hour before; absent without such a row, or when that row is doubtful. */
  changeMetres?: number;
}

// ---------------------------------------------------------------------------
// Domain and requests
// ---------------------------------------------------------------------------

/**
 * The French boxes: request filters only, never a rendered claim (G53). Every territory with its own gauge; the
 * southern lands are out, because their one live gauge has no known zero.
 */
export function isInShomDomain(latitude: number, longitude: number): boolean {
  return (
    HUBEAU_EUROPE_BOXES.some(
      (box) =>
        latitude >= box.minLatitude &&
        latitude <= box.maxLatitude &&
        longitude >= box.minLongitude &&
        longitude <= box.maxLongitude
    ) ||
    OVERSEAS_PLACES.some(
      (place) =>
        place.parent === 'fr' &&
        latitude >= place.minLat &&
        latitude <= place.maxLat &&
        longitude >= place.minLon &&
        longitude <= place.maxLon
    )
  );
}

/** France, its territories with a code of their own, and Monaco, whose gauge is in Shom's network. */
const SHOM_COUNTRIES: ReadonlySet<string> = new Set([
  'fr', 'gp', 'mq', 'gf', 're', 'yt', 'pm', 'mf', 'bl', 'nc', 'pf', 'wf', 'mc'
]);

/** A positive test, in any casing (G99, G257). */
export function isShomCountry(code: unknown): boolean {
  return typeof code === 'string' && SHOM_COUNTRIES.has(code.toLowerCase());
}

const toSecondsIso = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;

/** The last hours of raw real-time values (`sources=1`), in whole minutes of UTC. */
export function shomReadingParams(nowMs: number): Record<string, string | number> {
  const endMs = Math.ceil(nowMs / MINUTE_MS) * MINUTE_MS;
  return { sources: 1, dtStart: toSecondsIso(endMs - SHOM_WINDOW_MS), dtEnd: toSecondsIso(endMs) };
}

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

function unusable(): never {
  throw new Error(SHOM_UNUSABLE_MESSAGE);
}

/** Gauge numbers go into a request path, so nothing but digits is kept. */
const GAUGE_ID = /^\d{1,8}$/;

/** A word of the list, or `undefined` for one that is missing or blank. */
function wordOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function isSameGauge(a: ShomGauge, b: ShomGauge): boolean {
  return a.name === b.name && a.latitude === b.latitude && a.longitude === b.longitude && a.network === b.network;
}

/** The usable gauges, and how many rows were damaged: each of them could be a gauge that is now missing. */
export interface ShomGaugeList {
  gauges: ShomGauge[];
  damagedRows: number;
}

/**
 * Left out on purpose, and no damage: a gauge that Shom hides or calls old, and one in neither network (null or another
 * name), because no licence record covers it. Every other row that cannot be used is damaged, and so are a number that
 * comes twice and a row with no state. Their gauge is still used, but not one whose rows differ in place, name or
 * network. A blank word is a missing one. Throws on a body that is no list, is over the cap or
 * has no usable gauge.
 */
export function parseShomGauges(body: unknown): ShomGaugeList {
  if (!Array.isArray(body) || body.length > SHOM_MAX_GAUGES) return unusable();
  const gauges = new Map<string, ShomGauge>();
  const contradicted = new Set<string>();
  let damagedRows = 0;
  for (const raw of body as unknown[]) {
    const row: ShomTideGaugeRow = typeof raw === 'object' && raw !== null ? raw : {};
    const { shom_id: id, name, latitude, longitude } = row;
    const state = wordOf(row.state);
    const reseau = wordOf(row.reseau);
    if (state === 'HIDDEN' || state === 'OLD') continue;
    if (row.reseau === null || (reseau !== undefined && reseau !== 'RONIM' && reseau !== 'REFMAR')) continue;
    if (
      (reseau !== 'RONIM' && reseau !== 'REFMAR') ||
      typeof id !== 'string' || !GAUGE_ID.test(id) ||
      typeof name !== 'string' || name.trim() === '' ||
      typeof latitude !== 'number' || !(Math.abs(latitude) <= 90) ||
      typeof longitude !== 'number' || !(Math.abs(longitude) <= 180)
    ) {
      damagedRows++;
      continue;
    }
    const gauge: ShomGauge = { id, name: name.trim(), latitude, longitude, network: reseau, working: state === 'OK' };
    const twin = gauges.get(id);
    if (state === undefined || twin !== undefined) damagedRows++;
    if (twin !== undefined && !isSameGauge(twin, gauge)) contradicted.add(id);
    gauges.set(id, { ...gauge, working: gauge.working && twin?.working !== false });
  }
  contradicted.forEach((id) => gauges.delete(id));
  return gauges.size === 0 ? unusable() : { gauges: [...gauges.values()], damagedRows };
}

/** Lower case, no accents, one `_` for each gap: `Zéro hydrographique` and `zero_hydrographique` are one word. */
function plainWord(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase().replace(/[\s_]+/g, '_');
}

const DATA_ROW = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2});([^;]*);1$/;

/** A real UTC instant, or `undefined` (never `new Date(text)`, G162). */
function instantOf(match: RegExpExecArray): number | undefined {
  const [day, month, year, hour, minute, second] = match.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  return toSecondsIso(ms) === `${match[3]}-${match[2]}-${match[1]}T${match[4]}:${match[5]}:${match[6]}Z` ? ms : undefined;
}

function heightOf(text: string): number | undefined {
  const value = /^-?\d+(?:\.\d+)?$/.test(text.trim()) ? Number(text) : Number.NaN;
  return value >= SHOM_LEVEL_RANGE_M.min && value <= SHOM_LEVEL_RANGE_M.max ? value : undefined;
}

/**
 * Parse one text answer: `# key : value` lines, then `DD/MM/YYYY HH:MM:SS;height;1`. A header with no rows is a good
 * answer: the gauge has sent nothing. Throws on another time zone or unit, on a line of another shape, on a header line
 * that comes twice or after a row, and over the cap. It also throws when the newest row is later than `receivedAtMs` plus
 * the skew. That is judged here, when the answer arrives: a kept answer would pass the same test some minutes later, and
 * the false value would then be shown as the level of now.
 */
export function parseShomReadings(body: unknown, receivedAtMs: number): ShomReadings {
  if (typeof body !== 'string') return unusable();
  const header = new Map<string, string>();
  const rows: ShomReadings['rows'] = [];
  for (const line of body.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    if (line.startsWith('#')) {
      const colon = line.indexOf(':');
      const key = plainWord(line.slice(1, Math.max(colon, 1)));
      // One header, before the first row. A second one would give the rows of one gauge the name and zero of another.
      if (rows.length > 0 || header.has(key)) return unusable();
      if (colon > 0) header.set(key, line.slice(colon + 1).trim());
      continue;
    }
    const match = DATA_ROW.exec(line.trim());
    const timeMs = match === null ? undefined : instantOf(match);
    if (match === null || timeMs === undefined || rows.length >= SHOM_MAX_ROWS) return unusable();
    const metres = heightOf(match[7] ?? '');
    rows.push({ timeMs, ...(metres !== undefined ? { metres } : {}) });
  }
  const station = header.get('station');
  if (station === undefined || station === '' || header.get('fuseau_horaire') !== 'UTC' || header.get('unite') !== 'm') {
    return unusable();
  }
  const operators = singleLineText(header.get('organisme_fournisseur_de_donnees'));
  rows.sort((a, b) => a.timeMs - b.timeMs);
  if ((rows[rows.length - 1]?.timeMs ?? receivedAtMs) > receivedAtMs + SHOM_FUTURE_SKEW_MS) return unusable();
  return {
    station,
    ...(operators !== undefined ? { operators } : {}),
    chartZero: plainWord(header.get('reference_verticale') ?? '') === 'zero_hydrographique',
    rows
  };
}

// ---------------------------------------------------------------------------
// Choice
// ---------------------------------------------------------------------------

/** The gauges to ask for a point, in order: the ones Shom calls working, then the others, each nearest first. */
export function shomGaugesNear(gauges: readonly ShomGauge[], latitude: number, longitude: number): NearShomGauge[] {
  return gauges
    .map((gauge) => ({
      gauge,
      distanceKm: calculateDistance(latitude, longitude, gauge.latitude, gauge.longitude),
      bearing: bearingDegrees(latitude, longitude, gauge.latitude, gauge.longitude)
    }))
    .filter(({ distanceKm }) => distanceKm <= SHOM_RADIUS_KM)
    .sort(
      (a, b) =>
        Number(b.gauge.working) - Number(a.gauge.working) ||
        a.distanceKm - b.distanceKm ||
        Number(a.gauge.id) - Number(b.gauge.id)
    )
    .slice(0, SHOM_MAX_TRIES);
}

/** The age limit of a level, both ends included: when it is chosen, and again when the answer is written. */
export function isShomLevelCurrent(level: { timeMs: number }, nowMs: number): boolean {
  return level.timeMs <= nowMs + SHOM_FUTURE_SKEW_MS && nowMs - level.timeMs <= SHOM_MAX_AGE_MS;
}

/** The height to show from one gauge's answer, or `null`. Each refusal is explained in the module header. */
export function shomLevelNow(gauge: ShomGauge, readings: ShomReadings, nowMs: number): ShomLevel | null {
  // An answer about another gauge is no answer to this question (G208).
  if (!readings.chartZero || readings.station !== gauge.name) return null;
  const { rows } = readings;
  const newest = rows[rows.length - 1];
  if (newest === undefined) return null;
  if (!isShomLevelCurrent(newest, nowMs)) return null;
  const { timeMs } = newest;
  const { sound, opening } = soundHeights(rows);
  const metres = steadyHeight(sound, timeMs);
  if (metres === undefined) return null;

  // The row nearest to one hour before decides. When it is doubtful there is no change line, and no neighbour stands in.
  const hourBefore = timeMs - HOUR_MS;
  const gapOf = (row: { timeMs: number }): number => Math.abs(row.timeMs - hourBefore);
  const smallestGap = Math.min(...rows.map(gapOf));
  const references = rows.filter((row) => gapOf(row) === smallestGap).map((row) => (opening.has(row.timeMs) ? undefined : steadyHeight(sound, row.timeMs)));
  const before = smallestGap <= CHANGE_TOLERANCE_MS && !references.includes(undefined) ? references[0] : undefined;
  return { timeMs, metres, ...(before !== undefined ? { changeMetres: metres - before } : {}) };
}

/**
 * The height at an instant, or `undefined` when it lies too far from the median of the minutes before it. With no height
 * in those minutes it cannot be judged and counts as doubtful: a sensor that comes back can send a false value first, and
 * the gauges send a row every 1 or 5 minutes, so the next one shows the level.
 */
function steadyHeight(sound: ReadonlyMap<number, number>, timeMs: number): number | undefined {
  const metres = sound.get(timeMs);
  const earlier = [...sound]
    .filter(([at]) => at < timeMs && timeMs - at <= SHOM_JUMP_WINDOW_MS)
    .map(([, height]) => height)
    .sort((a, b) => a - b);
  const low = earlier[Math.floor((earlier.length - 1) / 2)];
  const high = earlier[Math.floor(earlier.length / 2)];
  if (metres === undefined || low === undefined || high === undefined) return undefined;
  return Math.abs(metres - (low + high) / 2) <= SHOM_MAX_JUMP_M ? metres : undefined;
}

/**
 * The height of each instant that can be trusted, over the whole series; the level and the change both read it. The rows
 * are first made one instant each, so their order says nothing. An instant with a row that has no height, or with two
 * heights, is a hole: it has no height, and it neither ends the run of a sensor that stood still nor counts for it.
 * Every instant of such a run is out.
 *
 * `opening`: the instants of the run with which the answer begins. It can have begun before the answer, so nobody knows
 * whether the sensor stood still, and the change does not use it.
 */
function soundHeights(rows: ShomReadings['rows']): { sound: Map<number, number>; opening: ReadonlySet<number> } {
  const instants = new Map<number, number | undefined>();
  for (const { timeMs, metres } of rows) {
    instants.set(timeMs, !instants.has(timeMs) || instants.get(timeMs) === metres ? metres : undefined);
  }
  const heights = [...instants].filter((instant): instant is [number, number] => instant[1] !== undefined);
  const sound = new Map(heights);
  let opening: ReadonlySet<number> = new Set();
  for (let start = 0, end = 0; start < heights.length; start = end) {
    while (end < heights.length && heights[end]?.[1] === heights[start]?.[1]) end++;
    const times = heights.slice(start, end).map(([timeMs]) => timeMs);
    const lasted = (times[times.length - 1] ?? 0) - (times[0] ?? 0);
    if (times.length >= SHOM_STUCK_MIN_ROWS && lasted >= SHOM_STUCK_MS) times.forEach((timeMs) => sound.delete(timeMs));
    else if (start === 0) opening = new Set(times);
  }
  return { sound, opening };
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const METRES_TO_FEET = 3.28084;

function fixed(value: number, digits: number): string {
  const text = value.toFixed(digits);
  return /^-0(?:\.0+)?$/.test(text) ? text.slice(1) : text;
}

function signed(value: number, digits: number): string {
  const text = fixed(value, digits);
  return text.startsWith('-') || Number(text) === 0 ? text : `+${text}`;
}

/** The whole part for a gauge with a level. */
export function formatShomBlock(
  near: NearShomGauge,
  level: ShomLevel,
  operators: string | undefined,
  nowMs: number,
  timezone: string
): string {
  const { gauge } = near;
  const age = formatObservationAge(Math.max(0, Math.floor((nowMs - level.timeMs) / MINUTE_MS)));
  const time = formatInTimezoneWithZone(new Date(level.timeMs).toISOString(), timezone, 'medium', defaultUnitPreferences.timeFormat);
  const name = singleLineText(gauge.name.replace(/_/g, ' ')) ?? gauge.id;
  const change = level.changeMetres;
  return [
    SHOM_PART_HEADING,
    `- **Gauge:** ${name}, ${formatStationDistance(near.distanceKm, near.bearing)}`,
    ...(operators !== undefined ? [`- **Operator:** ${operators}`] : []),
    `- **Sea level:** ${fixed(level.metres, 2)} m (${fixed(level.metres * METRES_TO_FEET, 1)} ft) above chart zero`,
    ...(change !== undefined
      ? [`- **Change in the hour before:** ${signed(change, 2)} m (${signed(change * METRES_TO_FEET, 1)} ft)`]
      : []),
    `- **Observed:** ${time} (${age})`,
    '',
    LEVEL_NOTE,
    '',
    `*Source: ${CREDITS[gauge.network]} (Shom; Licence Ouverte 2.0)*`
  ].join('\n');
}

/** The part when a reading request failed or its answer was unusable. */
export function formatShomFailureBlock(): string {
  return [SHOM_PART_HEADING, SHOM_FAILURE_LINE].join('\n');
}
