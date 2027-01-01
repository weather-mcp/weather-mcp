/**
 * NOAA Space Weather Prediction Center — pure parse, select and format. No I/O, no clock
 * read (the caller passes `nowMs`), no config import.
 *
 * Three global files, none keyed by a coordinate: the OVATION aurora grid, the planetary Kp
 * forecast and the NOAA scales. Every file is parsed by field name, never by position or
 * by object key, and a body that does not parse is refused whole with a fixed message
 * (`SwpcShapeError`), never trimmed and never read as "quiet" (G4, G8, G47).
 *
 * A `time_tag` carries no zone on the live file; it is read by components as UTC, never
 * through `new Date(string)` (G162).
 *
 * The outlook has two parts: the rest of the current UTC day (`restOfTodayKp`), then the
 * complete later days (`kpOutlookDays`). A period of today that the file does not give is
 * stated, never read as quiet (G4).
 */

import { displayValue } from './displayBanding.js';
import { singleLineText } from './upstreamText.js';
import { formatZulu } from './zuluTime.js';
import { toolText } from './toolMention.js';

export const OVATION_LON_COUNT = 360;
export const OVATION_LAT_COUNT = 181;
/** 360 x 181. An over-cap grid is refused, not trimmed (G8). */
export const OVATION_MAX_CELLS = 65_160;
/** Sentinel in the grid for a cell the file does not hold: no value, never 0 %. */
export const OVATION_NO_VALUE = 255;
/** 81 rows measured (6.3x). Over-cap is refused, not trimmed. */
export const KP_MAX_ROWS = 512;
/** NOAA G1 starts at Kp 5; the fallback table only (a published `noaa_scale` wins). */
export const KP_STORM_THRESHOLD = 5;
/** Nautical twilight: dark when the Sun is strictly below this altitude. */
export const DARKNESS_SUN_ALTITUDE_DEG = -12;
/** Upper bound on entries read from the scales file (5 measured). */
export const SCALES_MAX_ENTRIES = 64;

const KP_BLOCK_MS = 3 * 60 * 60 * 1000;
const KP_BLOCKS_PER_DAY = 8;
const SCALE_TEXT_MAX = 40;

export const SPACE_WEATHER_TITLE = '# Space Weather';
export const SPACE_WEATHER_SOURCE_LINE = '*Source: NOAA Space Weather Prediction Center (SWPC)*';

export interface OvationGrid {
  observationTimeMs: number;
  forecastTimeMs: number;
  /** Length 360 x 181, index `(lat + 90) * 360 + lon`; `OVATION_NO_VALUE` where the file has no cell. */
  cells: Uint8Array;
}

export type KpKind = 'observed' | 'estimated' | 'predicted';

export interface KpRow {
  startMs: number;
  kp: number;
  kind: KpKind;
  /** e.g. `G1`, as published; undefined when the row publishes none. */
  noaaScale: string | undefined;
}

/** The R block of a scales entry: the observed scale, or the forecast chances. */
export interface RadioScale {
  scale?: string;
  text?: string;
  minorProb?: number;
  majorProb?: number;
}

/** The S block of a scales entry: the observed scale, or the forecast chance. */
export interface SolarScale {
  scale?: string;
  text?: string;
  prob?: number;
}

export interface GScale {
  dateStamp: string;
  timeStamp: string;
  /** `"0"`..`"5"`; undefined when the entry's G block is unusable. */
  scale: string | undefined;
  text: string | undefined;
  radio: RadioScale;
  solar: SolarScale;
}

export interface SwpcScales {
  observed: GScale | undefined;
  forecastByDate: Map<string, GScale>;
}

export interface OutlookDay {
  date: string;
  /** The highest Kp of the day's rows and its row; both absent when the file has none for the day. */
  maxKp?: number;
  maxRow?: KpRow;
  /** How many of the eight periods the file gives; only on a day where it does not give all of them. */
  periodsGiven?: number;
}

/** The 3-hour periods of the current UTC day that are not over and that the "now" line does not show. */
export interface RestOfToday {
  /** The current UTC day, `YYYY-MM-DD`. */
  date: string;
  /** The start of the first period covered. */
  fromMs: number;
  /** Periods from `fromMs` to 24:00Z, at least 1. */
  periodsLeft: number;
  /** How many of them have a row at their own start time; a repeat or an off-schedule row adds none. */
  periodsGiven: number;
  /** The highest row that overlaps the window and has not ended; undefined when the file gives none. */
  maxRow: KpRow | undefined;
}

/** One input of a section: its value, or the fixed reason it could not be had. */
export type Part<T> = { ok: true; value: T } | { ok: false; reason: string };

/** A refused body. The message is fixed text and never carries any of the body. */
export class SwpcShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SwpcShapeError';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const ISO_Z = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
const ISO_OPTIONAL_Z = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z?$/;

/** Components -> UTC ms, or undefined for an impossible calendar value. */
function utcFromMatch(match: RegExpExecArray): number | undefined {
  const [y, mo, d, h, mi, s] = match.slice(1, 7).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) {
    return undefined;
  }
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(ms);
  // Rejects 02-31 style dates that Date.UTC would roll over.
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    return undefined;
  }
  return Number.isFinite(ms) ? ms : undefined;
}

// ---------------------------------------------------------------------------
// OVATION grid
// ---------------------------------------------------------------------------

export function parseOvation(body: unknown): OvationGrid {
  const refuse = (): never => {
    throw new SwpcShapeError('SWPC aurora grid is not usable');
  };
  if (!isPlainObject(body)) {
    return refuse();
  }
  const obsText = body['Observation Time'];
  const fcText = body['Forecast Time'];
  const coordinates = body['coordinates'];
  if (typeof obsText !== 'string' || typeof fcText !== 'string') {
    return refuse();
  }
  const obsMatch = ISO_Z.exec(obsText);
  const fcMatch = ISO_Z.exec(fcText);
  if (obsMatch === null || fcMatch === null) {
    return refuse();
  }
  const observationTimeMs = utcFromMatch(obsMatch);
  const forecastTimeMs = utcFromMatch(fcMatch);
  if (observationTimeMs === undefined || forecastTimeMs === undefined) {
    return refuse();
  }
  if (!Array.isArray(coordinates) || coordinates.length === 0 || coordinates.length > OVATION_MAX_CELLS) {
    return refuse();
  }

  const cells = new Uint8Array(OVATION_LON_COUNT * OVATION_LAT_COUNT).fill(OVATION_NO_VALUE);
  for (const cell of coordinates as unknown[]) {
    if (!Array.isArray(cell) || cell.length !== 3) {
      return refuse();
    }
    const [lon, lat, probability] = cell as unknown[];
    if (
      typeof lon !== 'number' || !Number.isInteger(lon) || lon < 0 || lon > OVATION_LON_COUNT - 1 ||
      typeof lat !== 'number' || !Number.isInteger(lat) || lat < -90 || lat > 90 ||
      typeof probability !== 'number' || !Number.isInteger(probability) || probability < 0 || probability > 100
    ) {
      return refuse();
    }
    const index = (lat + 90) * OVATION_LON_COUNT + lon;
    if (cells[index] !== OVATION_NO_VALUE) {
      return refuse(); // a duplicate (lon, lat)
    }
    cells[index] = probability;
  }
  return { observationTimeMs, forecastTimeMs, cells };
}

/**
 * The nearest 1-degree cell. `probability` is undefined when the grid holds no value for
 * it. `cellLon` is returned in -180..180 for display.
 */
export function ovationCellAt(
  grid: OvationGrid,
  lat: number,
  lon: number
): { probability: number | undefined; cellLat: number; cellLon: number } {
  const cellLat = Math.min(90, Math.max(-90, Math.round(lat))) + 0;
  const gridLon = ((Math.round(lon) % 360) + 360) % 360 + 0;
  const stored = grid.cells[(cellLat + 90) * OVATION_LON_COUNT + gridLon];
  const probability = stored === undefined || stored === OVATION_NO_VALUE ? undefined : stored;
  const cellLon = gridLon > 180 ? gridLon - 360 : gridLon;
  return { probability, cellLat, cellLon };
}

// ---------------------------------------------------------------------------
// Kp rows
// ---------------------------------------------------------------------------

/** Rows by field name; an invalid row is skipped and counted; no usable row is a refusal. */
export function parseKpRowsWithSkips(body: unknown): { rows: KpRow[]; skipped: number } {
  const refuse = (): never => {
    throw new SwpcShapeError('SWPC Kp index is not usable');
  };
  if (!Array.isArray(body) || body.length > KP_MAX_ROWS) {
    return refuse();
  }
  const rows: KpRow[] = [];
  let skipped = 0;
  for (const raw of body as unknown[]) {
    const row = parseKpRow(raw);
    if (row === undefined) {
      skipped += 1;
    } else {
      rows.push(row);
    }
  }
  if (rows.length === 0) {
    return refuse();
  }
  rows.sort((a, b) => a.startMs - b.startMs);
  return { rows, skipped };
}

export function parseKpRows(body: unknown): KpRow[] {
  return parseKpRowsWithSkips(body).rows;
}

function parseKpRow(raw: unknown): KpRow | undefined {
  if (!isPlainObject(raw)) {
    return undefined;
  }
  const tag = raw['time_tag'];
  const kp = raw['kp'];
  const kind = raw['observed'];
  const scale = raw['noaa_scale'];
  if (typeof tag !== 'string') {
    return undefined;
  }
  const match = ISO_OPTIONAL_Z.exec(tag);
  if (match === null) {
    return undefined;
  }
  const startMs = utcFromMatch(match);
  if (startMs === undefined) {
    return undefined;
  }
  if (typeof kp !== 'number' || !Number.isFinite(kp) || kp < 0 || kp > 9) {
    return undefined;
  }
  if (kind !== 'observed' && kind !== 'estimated' && kind !== 'predicted') {
    return undefined;
  }
  if (scale != null && (typeof scale !== 'string' || !/^G[1-5]$/.test(scale))) {
    return undefined;
  }
  return { startMs, kp, kind, noaaScale: typeof scale === 'string' ? scale : undefined };
}

/**
 * The latest observed or estimated row whose three-hour UTC block contains `nowMs`
 * (`startMs <= nowMs < startMs + 3 h`). A predicted row never supplies the current
 * reading, and an ended block is not current: a cached or frozen file past its last
 * block gives `undefined` (codex-R1, G72).
 */
export function currentKp(rows: KpRow[], nowMs: number): KpRow | undefined {
  let best: KpRow | undefined;
  for (const row of rows) {
    if (row.kind === 'predicted') {
      continue;
    }
    if (row.startMs <= nowMs && nowMs < row.startMs + KP_BLOCK_MS) {
      if (best === undefined || row.startMs > best.startMs) {
        best = row;
      }
    }
  }
  return best;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function utcDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const OUTLOOK_DAY_COUNT = 3;

/** True when `ms` starts one of the eight UTC 3-hour blocks (00:00, 03:00 ... 21:00). */
function isKpBlockStart(ms: number): boolean {
  const d = new Date(ms);
  return d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0 &&
    d.getUTCHours() % 3 === 0;
}

/**
 * The UTC dates today+1 .. today+3 (the "3-Day" heading), as far as the file goes. A day with all
 * eight periods has the maximum Kp, with the earliest row that holds it. A day with fewer has the
 * highest known value, which is a lower bound, and `periodsGiven`; a day with none that stands before
 * a day with rows has only its date. So a gap in the file never hides a storm and never reads as quiet.
 *
 * NOAA's file always ends with the 00:00Z period of one more day (all recorded files). That is the end
 * of the forecast and no gap, so such a day is listed only when the period is a storm.
 *
 * Any kind of row counts, a repeated or off-schedule row raises the maximum and fills no period, as in
 * `restOfTodayKp`, which has today.
 */
export function kpOutlookDays(rows: KpRow[], nowMs: number): OutlookDay[] {
  const todayStart = Date.parse(`${utcDateKey(nowMs)}T00:00:00Z`);
  const days: OutlookDay[] = [];
  let blank: OutlookDay[] = [];
  for (let n = 1; n <= OUTLOOK_DAY_COUNT; n += 1) {
    const dayStart = todayStart + n * DAY_MS;
    const date = utcDateKey(dayStart);
    const own = rows.filter((row) => row.startMs >= dayStart && row.startMs < dayStart + DAY_MS);
    if (own.length === 0) {
      blank.push({ date, periodsGiven: 0 });
      continue;
    }
    days.push(...blank);
    blank = [];
    // The earliest row wins a tie.
    const maxRow = own.reduce((best, row) =>
      row.kp > best.kp || (row.kp === best.kp && row.startMs < best.startMs) ? row : best
    );
    const periodsGiven = new Set(own.map((row) => row.startMs).filter(isKpBlockStart)).size;
    const isEndOfFile =
      own.every((row) => row.startMs === dayStart) && !rows.some((row) => row.startMs >= dayStart + DAY_MS);
    if (isEndOfFile && gWordsForRow(maxRow) === undefined) {
      continue;
    }
    days.push({ date, maxKp: maxRow.kp, maxRow, ...(periodsGiven < KP_BLOCKS_PER_DAY ? { periodsGiven } : {}) });
  }
  return days;
}

/**
 * The rest of the current UTC day: the periods that are not over, less the one that the "now"
 * line shows. `currentKp` is called here, so the two cannot disagree: with no current row, the
 * period in progress belongs here. Undefined when no period is left.
 *
 * Any kind of row counts, because NOAA marks today's coming periods `estimated` at times. A
 * repeated or off-schedule row can raise the maximum and never fills a period; a row that has
 * ended counts for nothing. On a tie the
 * earliest row wins, except that below Kp 5 a row with a published scale wins over one without. That
 * test reads the raw Kp and never the words, which come from the rounded number: else a tie at 4.996
 * would keep G1 for an earlier row and lose a published G2.
 */
export function restOfTodayKp(rows: KpRow[], nowMs: number): RestOfToday | undefined {
  const date = utcDateKey(nowMs);
  const dayStart = Date.parse(`${date}T00:00:00Z`);
  const dayEnd = dayStart + DAY_MS;
  const inProgress = dayStart + Math.floor((nowMs - dayStart) / KP_BLOCK_MS) * KP_BLOCK_MS;
  const nowRow = currentKp(rows, nowMs);
  const fromMs = nowRow?.startMs === inProgress ? inProgress + KP_BLOCK_MS : inProgress;
  if (fromMs >= dayEnd) {
    return undefined;
  }
  // An off-schedule row can overlap the period in progress and be over already.
  const endsAfter = Math.max(nowMs, fromMs);
  const given = new Set<number>();
  let maxRow: KpRow | undefined;
  for (const row of rows) {
    if (row === nowRow || row.startMs >= dayEnd || row.startMs + KP_BLOCK_MS <= endsAfter) {
      continue;
    }
    if (isKpBlockStart(row.startMs)) {
      given.add(row.startMs);
    }
    if (
      maxRow === undefined ||
      row.kp > maxRow.kp ||
      (row.kp === maxRow.kp &&
        row.kp < KP_STORM_THRESHOLD &&
        maxRow.noaaScale === undefined &&
        row.noaaScale !== undefined)
    ) {
      maxRow = row;
    }
  }
  return { date, fromMs, periodsLeft: (dayEnd - fromMs) / KP_BLOCK_MS, periodsGiven: given.size, maxRow };
}

export const G_WORDS: Record<string, string> = {
  '1': 'G1 (Minor)',
  '2': 'G2 (Moderate)',
  '3': 'G3 (Strong)',
  '4': 'G4 (Severe)',
  '5': 'G5 (Extreme)'
};

/** NOAA's scale words for a Kp with no published `noaa_scale`; undefined below Kp 5. */
export function gScaleWordsForKp(kp: number): string | undefined {
  if (!(kp >= KP_STORM_THRESHOLD)) {
    return undefined;
  }
  if (kp >= 9) return G_WORDS['5'];
  if (kp >= 8) return G_WORDS['4'];
  if (kp >= 7) return G_WORDS['3'];
  if (kp >= 6) return G_WORDS['2'];
  return G_WORDS['1'];
}

/** The NOAA word for a published scale such as `G1`; undefined for anything else. */
export function gScaleWordsForPublished(scale: string): string | undefined {
  const match = /^G([1-5])$/.exec(scale);
  return match === null ? undefined : G_WORDS[match[1]];
}

// ---------------------------------------------------------------------------
// Scales
// ---------------------------------------------------------------------------

const DATE_STAMP = /^\d{4}-\d{2}-\d{2}$/;
const TIME_STAMP = /^\d{2}:\d{2}:\d{2}$/;

/**
 * A scales entry's `DateStamp` + `TimeStamp` as a real UTC instant, or undefined for a
 * shape or calendar value that is not one (`2026-99-99 99:99:99`, `2026-02-31`): the same
 * rollover check as every other SWPC stamp (SW-2).
 */
function scaleStampMs(dateStamp: string, timeStamp: string): number | undefined {
  const match = ISO_Z.exec(`${dateStamp}T${timeStamp}Z`);
  return match === null ? undefined : utcFromMatch(match);
}

function nonNullString(value: unknown): value is string {
  return typeof value === 'string';
}

/** `Scale` `^[0-5]$` and `Text` letters and spaces (1-40) are accepted as a pair, else neither. */
function readScalePair(block: Record<string, unknown>): { scale?: string; text?: string } {
  const sc = block['Scale'];
  const tx = block['Text'];
  if (typeof sc === 'string' && /^[0-5]$/.test(sc) && typeof tx === 'string' && /^[A-Za-z ]{1,40}$/.test(tx)) {
    return { scale: sc, text: tx };
  }
  return {};
}

/** A probability the file carries as a string of 1-3 digits, at most 100; else the key is absent. */
function pickProb<K extends string>(key: K, value: unknown): { [P in K]?: number } {
  if (typeof value === 'string' && /^\d{1,3}$/.test(value)) {
    const n = Number(value);
    if (n <= 100) {
      return { [key]: n } as { [P in K]?: number };
    }
  }
  return {};
}

/**
 * Each value of the object is classified by field shape; keys are never read. Forecast
 * entries carry a non-null `S.Prob` or `R.MinorProb`; observed entries carry non-null
 * `S.Scale` and `R.Scale` and no probability.
 */
export function parseScales(body: unknown): SwpcScales {
  const refuse = (): never => {
    throw new SwpcShapeError('SWPC space weather scales is not usable');
  };
  if (!isPlainObject(body)) {
    return refuse();
  }
  const values = Object.values(body);
  if (values.length > SCALES_MAX_ENTRIES) {
    return refuse();
  }

  let observed: GScale | undefined;
  const forecastByDate = new Map<string, GScale>();
  let usable = 0;

  for (const entry of values) {
    if (!isPlainObject(entry)) continue;
    const dateStamp = entry['DateStamp'];
    const timeStamp = entry['TimeStamp'];
    const rRaw = entry['R'];
    const sRaw = entry['S'];
    if (
      !nonNullString(dateStamp) || !DATE_STAMP.test(dateStamp) ||
      !nonNullString(timeStamp) || !TIME_STAMP.test(timeStamp) ||
      scaleStampMs(dateStamp, timeStamp) === undefined
    ) {
      continue;
    }
    // A missing, null or non-object R or S block reads as empty: G must survive it.
    const r: Record<string, unknown> = isPlainObject(rRaw) ? rRaw : {};
    const s: Record<string, unknown> = isPlainObject(sRaw) ? sRaw : {};
    // Forecast or observed is decided on validated values, never on a field's mere presence.
    const radioProbs = { ...pickProb('minorProb', r['MinorProb']), ...pickProb('majorProb', r['MajorProb']) };
    const solarProbs = pickProb('prob', s['Prob']);
    const radioPair = readScalePair(r);
    const solarPair = readScalePair(s);
    const isForecast =
      solarProbs.prob !== undefined || radioProbs.minorProb !== undefined || radioProbs.majorProb !== undefined;
    // Observed keeps the presence test: a malformed observed Scale still names its row observed (G stays).
    const isObserved = !isForecast && (nonNullString(s['Scale']) || nonNullString(r['Scale']));
    if (!isForecast && !isObserved) continue;

    const g = entry['G'];
    let scale: string | undefined;
    let text: string | undefined;
    if (isPlainObject(g)) {
      const gs = g['Scale'];
      const gt = g['Text'];
      if (typeof gs === 'string' && /^[0-5]$/.test(gs) && typeof gt === 'string' && gt.length <= SCALE_TEXT_MAX) {
        scale = gs;
        // An empty text, not a missing one, when nothing in it can be read: a damaged word must not
        // hide a storm level.
        text = singleLineText(gt) ?? '';
      }
    }
    const radio: RadioScale = { ...radioPair, ...radioProbs };
    const solar: SolarScale = { ...solarPair, ...solarProbs };
    const parsed: GScale = { dateStamp, timeStamp, scale, text, radio, solar };
    usable += 1;
    const stamp = `${dateStamp}T${timeStamp}`;
    if (isForecast) {
      const prior = forecastByDate.get(dateStamp);
      if (prior === undefined || `${prior.dateStamp}T${prior.timeStamp}` < stamp) {
        forecastByDate.set(dateStamp, parsed);
      }
    } else if (observed === undefined || `${observed.dateStamp}T${observed.timeStamp}` < stamp) {
      observed = parsed;
    }
  }
  if (usable === 0) {
    return refuse();
  }
  return { observed, forecastByDate };
}

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `Tue Dec 1` from a `YYYY-MM-DD` key, through fixed English tables (G75). */
export function formatDayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAY_NAMES[dow]} ${MONTH_NAMES[m - 1]} ${d}`;
}

function failureLine(reason: string): string {
  return `Could not be retrieved (${reason}) — not an all-clear.`;
}

/** A whole section that could not be built: its own heading, one not-an-all-clear line. */
export function formatSectionFailure(heading: string, reason: string): string {
  return `## ${heading}\n\n${failureLine(reason)}`;
}

function gWordsForRow(row: KpRow): string | undefined {
  if (row.noaaScale !== undefined) {
    return gScaleWordsForPublished(row.noaaScale);
  }
  // The words match the number shown: 7.999 prints as 8.00, which is G4.
  return gScaleWordsForKp(displayValue(row.kp, 2));
}

function formatPublishedG(g: GScale | undefined): string {
  if (g === undefined || g.scale === undefined || g.text === undefined) {
    return 'not published';
  }
  return g.scale === '0' ? 'below G1 (none)' : `G${g.scale} (${g.text})`;
}

function formatPublishedRadio(g: GScale | undefined): string {
  const r = g?.radio;
  if (r?.scale === undefined || r.text === undefined) {
    return 'not published';
  }
  return r.scale === '0' ? 'below R1 (none)' : `R${r.scale} (${r.text})`;
}

function formatPublishedSolar(g: GScale | undefined): string {
  const sl = g?.solar;
  if (sl?.scale === undefined || sl.text === undefined) {
    return 'not published';
  }
  return sl.scale === '0' ? 'below S1 (none)' : `S${sl.scale} (${sl.text})`;
}

/** The forecast chances of one day, or undefined when none of the three is published. */
function formatChances(g: GScale | undefined): string | undefined {
  if (g === undefined) return undefined;
  const { minorProb, majorProb } = g.radio;
  const { prob } = g.solar;
  if (minorProb === undefined && majorProb === undefined && prob === undefined) return undefined;
  const pct = (v: number | undefined): string => (v === undefined ? 'not published' : `${v}%`);
  return ` · radio blackout chance: R1-R2 ${pct(minorProb)}, R3 or greater ${pct(majorProb)} · solar radiation storm chance: S1 or greater ${pct(prob)}`;
}

const GEOMAGNETIC_HEADING = 'Geomagnetic Activity Now';
const OUTLOOK_HEADING = '3-Day Kp Outlook (UTC days)';

/**
 * The observed scales entry when it is today's (UTC) and not later than `nowMs`; otherwise
 * undefined, so a cached or frozen file's yesterday, a future stamp or an impossible stamp
 * is never shown under "Now" (SW-2, G72).
 */
function currentObservedScale(g: GScale | undefined, nowMs: number): GScale | undefined {
  if (g === undefined) {
    return undefined;
  }
  const stampMs = scaleStampMs(g.dateStamp, g.timeStamp);
  if (stampMs === undefined || stampMs > nowMs || utcDateKey(stampMs) !== utcDateKey(nowMs)) {
    return undefined;
  }
  return g;
}

export function formatGeomagneticSection(
  kp: Part<KpRow | undefined>,
  scales: Part<SwpcScales>,
  nowMs: number
): string {
  if (!kp.ok && !scales.ok) {
    const reason = kp.reason === scales.reason ? kp.reason : `${kp.reason}; ${scales.reason}`;
    return formatSectionFailure(GEOMAGNETIC_HEADING, reason);
  }
  const lines: string[] = [];
  // The storm level that the Kp line names, `0` below G1; undefined when there is none to compare.
  let kpLevel: string | undefined;
  if (!kp.ok) {
    lines.push(`**Planetary Kp:** ${failureLine(kp.reason)}`);
  } else if (kp.value === undefined) {
    lines.push("**Planetary Kp:** no current period in NOAA's file — not an all-clear.");
  } else {
    const row = kp.value;
    const words = gWordsForRow(row);
    kpLevel = words === undefined ? '0' : /^G([1-5])/.exec(words)?.[1];
    const suffix = words === undefined ? '' : ` — ${words}`;
    const start = formatZulu(row.startMs) ?? 'an unknown time';
    lines.push(`**Planetary Kp:** ${row.kp.toFixed(2)} (${row.kind}, 3-hour period from ${start})${suffix}`);
  }
  if (!scales.ok) {
    lines.push(`**NOAA geomagnetic storm scale:** ${failureLine(scales.reason)}`);
  } else {
    const g = currentObservedScale(scales.value.observed, nowMs);
    const asOf = g === undefined ? '' : ` (as of ${g.dateStamp} ${g.timeStamp.slice(0, 5)}Z)`;
    const text = formatPublishedG(g);
    // Two NOAA files, so two levels can stand one above the other. No reason is given, because the files name none.
    const differs = text !== 'not published' && kpLevel !== undefined && kpLevel !== g?.scale
      ? '. The Kp above is for its 3-hour period and this scale is for the time beside it, so the two can differ'
      : '';
    lines.push(`**NOAA geomagnetic storm scale:** ${text}${text === 'not published' ? '' : asOf}${differs}`);
    const radioText = formatPublishedRadio(g);
    lines.push(`**NOAA radio blackout scale:** ${radioText}${radioText === 'not published' ? '' : asOf}`);
    const solarText = formatPublishedSolar(g);
    lines.push(`**NOAA solar radiation storm scale:** ${solarText}${solarText === 'not published' ? '' : asOf}`);
  }
  return `## ${GEOMAGNETIC_HEADING}\n\n${lines.join('\n')}`;
}

const NO_PREDICTED_KP = "no predicted Kp in NOAA's file — not an all-clear";

/** The Kp half of the line of a later day. A day with missing periods has a lower bound, never a maximum. */
function outlookDayKpText({ maxRow, periodsGiven }: OutlookDay): string {
  if (maxRow === undefined) {
    return NO_PREDICTED_KP;
  }
  const words = gWordsForRow(maxRow);
  const kp = `Kp ${maxRow.kp.toFixed(2)}${words === undefined ? '' : ` — ${words}`}`;
  if (periodsGiven === undefined) {
    return `max ${kp}`;
  }
  const others = KP_BLOCKS_PER_DAY - periodsGiven === 1 ? 'the other is' : 'the others are';
  return `at least ${kp} (incomplete day: NOAA's file gives ${periodsGiven} of its ${KP_BLOCKS_PER_DAY} periods; ${others} not known)`;
}

/** The Kp half of the rest-of-today line. A period that the file does not give is stated (G4). */
function restOfTodayKpText(rest: RestOfToday): string {
  if (rest.maxRow === undefined) {
    return NO_PREDICTED_KP;
  }
  const words = gWordsForRow(rest.maxRow);
  const text = `max Kp ${rest.maxRow.kp.toFixed(2)}${words === undefined ? '' : ` — ${words}`}`;
  const missing = rest.periodsLeft - rest.periodsGiven;
  if (missing <= 0) {
    return text;
  }
  const periods = rest.periodsLeft === 1 ? 'period' : 'periods';
  const others = missing === 1 ? 'the other' : 'the others';
  return `${text}, from ${rest.periodsGiven} of the ${rest.periodsLeft} ${periods} left; NOAA's file does not give ${others}`;
}

/**
 * The first line of the outlook. NOAA gives one forecast scale and one set of chances for the
 * whole day, so the line says so. The scale's text is cleaned to one line here (G203).
 */
function restOfTodayLine(rest: RestOfToday, scales: Part<SwpcScales>): string {
  const entry = scales.ok ? scales.value.forecastByDate.get(rest.date) : undefined;
  const scaleText = scales.ok
    ? formatPublishedG(entry === undefined ? undefined : { ...entry, text: singleLineText(entry.text) })
    : failureLine(scales.reason);
  const from = `${pad2(new Date(rest.fromMs).getUTCHours())}:00Z`;
  return `- **Rest of today (${formatDayLabel(rest.date)}, from ${from}):** ${restOfTodayKpText(rest)} · NOAA forecast scale for the whole day: ${scaleText}${formatChances(entry) ?? ''}`;
}

/** `restOfToday` is undefined when no period of today is left; then no line is written. */
export function formatOutlookSection(
  days: Part<OutlookDay[]>,
  scales: Part<SwpcScales>,
  restOfToday?: RestOfToday
): string {
  if (!days.ok) {
    return formatSectionFailure(OUTLOOK_HEADING, days.reason);
  }
  const today = restOfToday === undefined ? undefined : restOfTodayLine(restOfToday, scales);
  if (days.value.length === 0) {
    // A blank line between them: Markdown would join the sentence to the list item (G233).
    const before = today === undefined ? '' : `${today}\n\n`;
    return `## ${OUTLOOK_HEADING}\n\n${before}NOAA's file holds no complete predicted UTC day right now.`;
  }
  const lines = days.value.map((day) => {
    const entry = scales.ok ? scales.value.forecastByDate.get(day.date) : undefined;
    const scaleText = scales.ok ? formatPublishedG(entry) : failureLine(scales.reason);
    const chances = formatChances(entry) ?? '';
    return `- **${formatDayLabel(day.date)}:** ${outlookDayKpText(day)} · NOAA forecast scale: ${scaleText}${chances}`;
  });
  if (today !== undefined) {
    lines.unshift(today);
  }
  return `## ${OUTLOOK_HEADING}\n\n${lines.join('\n')}`;
}

function cellLatText(lat: number): string {
  return lat === 0 ? '0°' : lat > 0 ? `${lat}°N` : `${-lat}°S`;
}

function cellLonText(lon: number): string {
  return lon === 0 || lon === 180 ? `${lon}°` : lon > 0 ? `${lon}°E` : `${-lon}°W`;
}

const DARKNESS_MAX_DECIMALS = 3;

/**
 * The darkness sentence. The verdict comes from the raw altitude. The printed number uses
 * one decimal when the integer would read 12, and more decimals while a dark verdict would
 * still print a value not more than 12° below, so a reader applying "more than 12° below"
 * to the printed number reaches the verdict printed beside it (G69, SW-3). A value closer
 * to the cutoff than the widest precision reads "just over 12°". A not-dark altitude below
 * the horizon is at most 12°, and rounding never prints it above 12.
 */
function darknessLine(sunAltitudeDeg: number): string {
  const dark = sunAltitudeDeg < DARKNESS_SUN_ALTITUDE_DEG;
  const below = sunAltitudeDeg < 0;
  const magnitude = Math.abs(sunAltitudeDeg);
  const cutoff = Math.abs(DARKNESS_SUN_ALTITUDE_DEG);
  let shown = magnitude.toFixed(0);
  if (shown === '12') {
    shown = magnitude.toFixed(1);
  }
  for (let decimals = 2; dark && Number(shown) <= cutoff && decimals <= DARKNESS_MAX_DECIMALS; decimals += 1) {
    shown = magnitude.toFixed(decimals);
  }
  if (dark && Number(shown) <= cutoff) {
    shown = `just over ${cutoff}`;
  }
  const where = `${shown}° ${below ? 'below' : 'above'} the horizon`;
  return dark
    ? `Dark here now: the Sun is ${where}.`
    : `Not dark here now: the Sun is ${where} (dark means more than 12° below).`;
}

export interface AuroraSectionInput {
  placeLabel: string;
  latitude: number;
  longitude: number;
  grid: Part<OvationGrid>;
  /** Sun altitude at the point now, degrees; omitted from the text when not finite. */
  sunAltitudeDeg: number | undefined;
  /** The time at which the age of the grid is judged, after the last request. Without it the age is not judged. */
  nowMs?: number;
}

/** Past this age of its forecast time the grid is called old; a project limit. NOAA renews the file every few minutes. */
export const OVATION_OLD_AFTER_MS = 3 * 60 * 60 * 1000;

const OLD_GRID_LINE = "*NOAA's file is old: the time it is valid for is more than 3 hours ago, so this chance may not hold now.*";

/**
 * The low-latitude limit of the aurora sentence, in degrees; a project limit.
 * Confirmed: in the storm of 1859 the edge of the aurora oval was at a magnetic latitude of about 25.1° (arXiv 2008.13180).
 * Not confirmed: overhead aurora at about 20° magnetic in 1872 (seen only in a search extract), and a magnetic equator
 * at most about 13° from the geographic one (from memory). So the text says "not expected", never "never seen".
 */
export const NO_OVERHEAD_AURORA_LATITUDE_DEG = 5;

/**
 * NOAA's grid has a few percent in its rows at 0°, 1°S and 2°S and zeros on both sides of them (up to 8 on
 * 2026-12-24, up to 4 on 2026-12-30). The number stays as sent; this says what it is worth.
 */
const LOW_LATITUDE_LINE =
  `*NOAA's grid can give a few percent at the equator. Aurora is not expected overhead within ${NO_OVERHEAD_AURORA_LATITUDE_DEG}° of it, ` +
  'so this number is no sign of aurora here.*';

export function formatAuroraSection(input: AuroraSectionInput): string {
  const heading = `Aurora at ${input.placeLabel}`;
  if (!input.grid.ok) {
    return formatSectionFailure(heading, input.grid.reason);
  }
  const grid = input.grid.value;
  const cell = ovationCellAt(grid, input.latitude, input.longitude);
  const lines: string[] = [];
  if (cell.probability === undefined) {
    lines.push("NOAA's OVATION grid has no value for this cell — not an all-clear.");
  } else {
    const valid = formatZulu(grid.forecastTimeMs) ?? 'an unknown time';
    lines.push(
      `**${cell.probability}%** probability of aurora overhead per NOAA's OVATION model, valid for ${valid} (nearest 1° grid cell, ${cellLatText(cell.cellLat)}, ${cellLonText(cell.cellLon)}).`
    );
    if (input.nowMs !== undefined && input.nowMs - grid.forecastTimeMs > OVATION_OLD_AFTER_MS) lines.push(OLD_GRID_LINE);
    if (cell.probability > 0 && Math.abs(input.latitude) <= NO_OVERHEAD_AURORA_LATITUDE_DEG) lines.push(LOW_LATITUDE_LINE);
  }
  if (typeof input.sunAltitudeDeg === 'number' && Number.isFinite(input.sunAltitudeDeg)) {
    lines.push(darknessLine(input.sunAltitudeDeg));
  }
  lines.push(`*This chance does not include cloud cover${toolText('; get_current_conditions gives the cloud cover here')}.*`);
  return `## ${heading}\n\n${lines.join('\n')}`;
}
