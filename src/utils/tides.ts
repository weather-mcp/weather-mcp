/**
 * NOAA CO-OPS tide and water-level parsing, station selection and section lines (pure, zero I/O).
 *
 * Three-layer split: `CoopsService` fetches, this module classifies and renders, the handler
 * composes. The service imports the constants below from here, never the reverse.
 *
 * Contract notes (see `.devdocs/plan-marine-tides-buoys-impl.md` GD3-GD9):
 * - A station index with no usable envelope THROWS; an empty array is a valid empty index (G4, G111).
 * - A CO-OPS 200 with an `error` object is never data, even when it also carries a `data` array.
 * - A trimmed index is returned as `{ stations, trimmed }` and the caller must treat the part as
 *   failed: a station in the retained prefix may not be the nearest (G8).
 * - Every upstream timestamp is a UTC wall clock built with `Date.UTC`, never `new Date(string)` (G162).
 * - `now` is always injected; nothing here reads the clock (G67).
 */

import type {
  CoopsPredictionEntry,
  CoopsStation,
  CoopsWaterLevelEntry,
} from '../types/coops.js';
import { bearingDegrees, calculateDistance, compassPoint, kmToMiles } from './distance.js';
import { singleLineText } from './upstreamText.js';
import { formatInTimezoneWithZone, formatObservationAge } from './timezone.js';
import { defaultUnitPreferences } from '../config/units.js';

// ---------------------------------------------------------------------------
// Constants (pinned to literals in tests/unit/tides.test.ts, G160)
// ---------------------------------------------------------------------------

/** Nearest tide-prediction or water-level station is shown only inside this radius. */
export const TIDE_CAP_KM = 25;
/** ≥ 8x the largest measured answer (the 2.0 MB tide-prediction index). */
export const COOPS_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/** Index rows kept (3,502 measured). One past this trims. */
export const COOPS_INDEX_MAX_ROWS = 20000;
/** Prediction entries kept. A 48 h hilo answer is a handful; more than this is anomalous. Bounds `predictions` only. */
export const PREDICTIONS_MAX = 200;
/**
 * Water-level rows kept. `date=latest` normally answers one row, but on 2026-12-13 it answered 200 rows (the UTC
 * day so far) and 719 rows (three days). One row past this refuses the answer (G8).
 */
export const WATER_LEVEL_MAX_ROWS = 2000;
/** A water-level reading older than this renders the no-recent-reading line. */
export const WATER_LEVEL_MAX_AGE_HOURS = 3;
/** Forward window of the tide list. */
export const TIDE_WINDOW_HOURS = 48;
/** The last line of the modelled tide list when an hour has no value. */
export const TIDE_GAP_LINE = 'Some hours have no value, so a high or low water may be missing here.';

/** The same for the official list, where a row could not be read: it has highs and lows, not hours. */
const TIDE_ROW_SKIPPED_LINE = 'Some entries could not be read, so a high or low water may be missing here.';
/** A reading stamped later than now plus this is refused (clock skew). */
export const COOPS_FUTURE_SKEW_MS = 5 * 60 * 1000;

/**
 * The datum refusal (GD4), verified live 2026-11-29 for real refusing stations. Both arrive as
 * HTTP 400 with a JSON `{"error":{"message":…}}` body: Buffalo 9063020 at `datum=MLLW` gives
 * `There is no MLLW for the station: 9063020`; Carrollton 8761955 (MSL/NAVD only) gives
 * ` The supported Datum values are: MSL, NAVD` (leading space as published).
 */
export const COOPS_DATUM_ERROR_PATTERN = /there is no (?:mllw|lwd)\b|supported datum values/i;
export const COOPS_NO_DATA_PATTERN = /no (?:predictions )?data was found/i;

// ---------------------------------------------------------------------------
// Copy (GD3)
// ---------------------------------------------------------------------------

export const OBSERVED_SECTION_HEADING = '## 🌊 Observed Water Levels, Tides and Buoys';
export const OBSERVED_SECTION_INTRO =
  '*Observed and preliminary data from NOAA CO-OPS and NDBC — not for navigation.*';
/** The four NOAA parts read their lists and found nothing. Stands alone above an Australian wave buoy part. */
export const OBSERVED_NOAA_NONE_NEARBY =
  'No NOAA tide or water-level station lies within 25 km of this point, and no reporting NDBC buoy within 50 km.';
export const OBSERVED_COVERAGE_LINE =
  `${OBSERVED_NOAA_NONE_NEARBY} Observed water levels and buoys are US-centred (NOAA CO-OPS, NDBC).`;

export type ObservedPart = 'tide' | 'waterLevel' | 'buoy';

export const PART_HEADINGS: Readonly<Record<ObservedPart, string>> = {
  tide: '### Tide predictions',
  waterLevel: '### Water level now',
  buoy: '### Buoy observation',
};

export const PART_FAILURE_LINES: Readonly<Record<ObservedPart, string>> = {
  tide: 'Tide predictions could not be retrieved.',
  waterLevel: 'The current water level could not be retrieved.',
  buoy: 'Buoy observations could not be retrieved.',
};

// ---------------------------------------------------------------------------
// Normalised shapes
// ---------------------------------------------------------------------------

/** An index row that passed the shape checks. `name` is '' when the upstream omitted it. */
export interface CoopsStationRow {
  id: string;
  name: string;
  lat: number;
  lng: number;
  greatlakes: boolean;
  type?: string;
}

export interface StationIndex {
  stations: CoopsStationRow[];
  /** True when the index had more than `COOPS_INDEX_MAX_ROWS` rows; the part must then be a failure line (G8). */
  trimmed: boolean;
  /**
   * Rows (inside the cap) that failed the row checks; absent when none. An index with dropped rows is
   * incomplete, like a trimmed one, and backs no coverage claim (G8).
   */
  dropped?: number;
}

export interface NearestStation {
  station: CoopsStationRow;
  distanceKm: number;
  /** Degrees clockwise from north, from the point to the station. */
  bearing: number;
}

export interface TidePrediction {
  timeMs: number;
  feet: number;
  kind: 'H' | 'L';
}

export interface WaterLevelReading {
  timeMs: number;
  feet: number;
  /** `'p'` preliminary, `'v'` verified, anything else as published. */
  quality?: string;
}

export type CoopsDatum = 'MLLW' | 'LWD';

export type CoopsBodyOutcome =
  | {
      kind: 'data';
      product: 'predictions';
      predictions: TidePrediction[];
      /** Set when a row of the answer could not be read and was left out. */
      rowsSkipped?: true;
    }
  | {
      kind: 'data';
      product: 'water_level';
      readings: WaterLevelReading[];
      /** The newest instant whose row had a time but no usable value; absent when none. */
      unusableAtMs?: number;
    }
  | { kind: 'no-data' }
  | { kind: 'datum-unavailable' }
  | { kind: 'error' }
  | { kind: 'unusable'; reason: 'envelope' | 'entries' | 'trimmed' | 'product' | 'station' };

/** What a datagetter request asked for: the product and the station id. */
export interface CoopsExpectedReply {
  product: 'predictions' | 'water_level';
  stationId: string;
}

// ---------------------------------------------------------------------------
// Low-level parsers
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A CO-OPS numeric string to a finite number; `''`, `'NaN'`, non-strings and non-finite values give `undefined`. */
export function parseCoopsNumber(s: unknown): number | undefined {
  if (typeof s !== 'string') return undefined;
  const trimmed = s.trim();
  if (trimmed === '') return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : undefined;
}

const GMT_PATTERN = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;

/** `'2026-11-29 04:38'` (UTC wall clock) to epoch ms via `Date.UTC`; `undefined` unless the string matches and is a real instant (G162). */
export function parseCoopsGmt(s: unknown): number | undefined {
  if (typeof s !== 'string') return undefined;
  const m = GMT_PATTERN.exec(s);
  if (!m) return undefined;
  const [y, mo, d, h, mi] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])];
  const ms = Date.UTC(y, mo - 1, d, h, mi);
  const back = new Date(ms);
  if (
    back.getUTCFullYear() !== y ||
    back.getUTCMonth() !== mo - 1 ||
    back.getUTCDate() !== d ||
    back.getUTCHours() !== h ||
    back.getUTCMinutes() !== mi
  ) {
    return undefined;
  }
  return ms;
}

// ---------------------------------------------------------------------------
// Station index
// ---------------------------------------------------------------------------

/** The fixed text every refused or unparseable station index throws. */
export const STATION_INDEX_SHAPE_ERROR = 'CO-OPS station index was not in the expected shape';

/** Why an index body that `parseStationIndex` would accept is still refused as a coverage source. */
export type StationIndexRefusal = 'error' | 'empty' | 'count';

/**
 * The envelope rule a station list must pass before it can back a coverage claim (G4, G8). Applied by
 * the service before parse and before cache; `parseStationIndex` does not apply it. A body carrying an
 * `error` key, an empty `stations` list, or a numeric `count` that differs from the list's length is
 * refused; `null` when none applies (an unusable envelope is `parseStationIndex`'s to refuse).
 */
export function stationIndexRefusal(body: unknown): StationIndexRefusal | null {
  if (!isPlainObject(body)) return null;
  if ('error' in body) return 'error';
  if (!Array.isArray(body.stations)) return null;
  if (body.stations.length === 0) return 'empty';
  if (typeof body.count === 'number' && body.count !== body.stations.length) return 'count';
  return null;
}

/** Index rows and datagetter station ids are short alphanumerics; anything else is never sent, so the parser drops it. */
export const STATION_ID_PATTERN = /^[A-Za-z0-9]{1,16}$/;

/**
 * Parse a station-index body by field name. Throws (fixed text) unless the body is a plain object whose
 * `stations` is an array; an empty array is a valid empty index. A row without a string `id` or without
 * finite, in-range `lat`/`lng` is skipped and counted in `dropped` (never silent), but a non-empty array with **no** usable row throws: a
 * filtered-to-empty index is not a verified-empty one, and reading it as empty would print the
 * coverage line (diff-review codex-B1).
 */
export function parseStationIndex(body: unknown): StationIndex {
  if (!isPlainObject(body) || !Array.isArray(body.stations)) {
    throw new Error(STATION_INDEX_SHAPE_ERROR);
  }
  const raw: unknown[] = body.stations;
  const trimmed = raw.length > COOPS_INDEX_MAX_ROWS;
  const rows = trimmed ? raw.slice(0, COOPS_INDEX_MAX_ROWS) : raw;

  const stations: CoopsStationRow[] = [];
  let dropped = 0;
  for (const item of rows) {
    if (!isPlainObject(item)) {
      dropped++;
      continue;
    }
    const row = item as CoopsStation;
    const { id, lat, lng } = row;
    if (typeof id !== 'string' || !STATION_ID_PATTERN.test(id)) {
      dropped++;
      continue;
    }
    if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) {
      dropped++;
      continue;
    }
    if (typeof lng !== 'number' || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      dropped++;
      continue;
    }
    stations.push({
      id,
      name: typeof row.name === 'string' ? row.name : '',
      lat,
      lng,
      greatlakes: row.greatlakes === true,
      ...(typeof row.type === 'string' ? { type: row.type } : {}),
    });
  }
  if (raw.length > 0 && stations.length === 0) {
    throw new Error(STATION_INDEX_SHAPE_ERROR);
  }
  return { stations, trimmed, ...(dropped > 0 ? { dropped } : {}) };
}

/**
 * A trimmed index, or one that skipped a row, cannot back "no station nearby" and cannot name the
 * nearest station (G8).
 */
export function isIncompleteIndex(index: { trimmed: boolean; dropped?: number }): boolean {
  return index.trimmed || (index.dropped ?? 0) > 0;
}

/** The nearest station within `capKm` (inclusive), ties broken by id; `null` when none. */
export function nearestWithin(
  stations: readonly CoopsStationRow[],
  lat: number,
  lon: number,
  capKm: number
): NearestStation | null {
  let best: { station: CoopsStationRow; distanceKm: number } | null = null;
  for (const station of stations) {
    const distanceKm = calculateDistance(lat, lon, station.lat, station.lng);
    if (!Number.isFinite(distanceKm) || distanceKm > capKm) continue;
    if (
      best === null ||
      distanceKm < best.distanceKm ||
      (distanceKm === best.distanceKm && station.id < best.station.id)
    ) {
      best = { station, distanceKm };
    }
  }
  if (best === null) return null;
  return {
    station: best.station,
    distanceKm: best.distanceKm,
    bearing: bearingDegrees(lat, lon, best.station.lat, best.station.lng),
  };
}

/** `MLLW` normally; `LWD` (low water datum) for a Great Lakes station (GD4). */
export function datumForStation(station: Pick<CoopsStationRow, 'greatlakes'>): CoopsDatum {
  return station.greatlakes ? 'LWD' : 'MLLW';
}

// ---------------------------------------------------------------------------
// Datagetter body classification
// ---------------------------------------------------------------------------

/**
 * Classify a datagetter body (parsed JSON, or the plain-text string of a 400). Data requires a plain object
 * with no `error` key and a `predictions` or `data` array. An `error` object is never data, whatever else
 * the body carries. A non-empty array with no usable entry, or a `predictions` array past `PREDICTIONS_MAX`
 * or a `data` array past `WATER_LEVEL_MAX_ROWS`, is `unusable`.
 *
 * With `expected`, two more checks run after the string and `error` branches and before either array is read
 * (G208, G187): a body with the other product's array, or with both arrays, is `unusable` (`product`); a
 * body whose `metadata.id` is a string that differs from the station asked for is `unusable` (`station`).
 * Any other form of `metadata` passes. Without `expected`, the result is as it was.
 */
export function classifyCoopsBody(body: unknown, expected?: CoopsExpectedReply): CoopsBodyOutcome {
  if (typeof body === 'string') {
    return COOPS_DATUM_ERROR_PATTERN.test(body)
      ? { kind: 'datum-unavailable' }
      : { kind: 'unusable', reason: 'envelope' };
  }
  if (!isPlainObject(body)) return { kind: 'unusable', reason: 'envelope' };

  if ('error' in body) {
    const err = body.error;
    const message = isPlainObject(err) && typeof err.message === 'string' ? err.message : '';
    if (COOPS_DATUM_ERROR_PATTERN.test(message)) return { kind: 'datum-unavailable' };
    if (COOPS_NO_DATA_PATTERN.test(message)) return { kind: 'no-data' };
    return { kind: 'error' };
  }

  if (expected !== undefined) {
    const otherArray = expected.product === 'predictions' ? body.data : body.predictions;
    if (Array.isArray(otherArray)) return { kind: 'unusable', reason: 'product' };
    const meta = body.metadata;
    if (isPlainObject(meta) && typeof meta.id === 'string' && meta.id !== expected.stationId) {
      return { kind: 'unusable', reason: 'station' };
    }
  }

  if (Array.isArray(body.predictions)) {
    const list: unknown[] = body.predictions;
    if (list.length > PREDICTIONS_MAX) return { kind: 'unusable', reason: 'trimmed' };
    const predictions: TidePrediction[] = [];
    for (const item of list) {
      if (!isPlainObject(item)) continue;
      const e = item as CoopsPredictionEntry;
      const timeMs = parseCoopsGmt(e.t);
      const feet = parseCoopsNumber(e.v);
      if (timeMs === undefined || feet === undefined) continue;
      if (e.type !== 'H' && e.type !== 'L') continue;
      predictions.push({ timeMs, feet, kind: e.type });
    }
    if (list.length > 0 && predictions.length === 0) return { kind: 'unusable', reason: 'entries' };
    predictions.sort((a, b) => a.timeMs - b.timeMs);
    return { kind: 'data', product: 'predictions', predictions, ...(predictions.length < list.length ? { rowsSkipped: true as const } : {}) };
  }

  if (Array.isArray(body.data)) {
    const list: unknown[] = body.data;
    if (list.length > WATER_LEVEL_MAX_ROWS) return { kind: 'unusable', reason: 'trimmed' };
    const readings: WaterLevelReading[] = [];
    let unusableAtMs: number | undefined;
    for (const item of list) {
      if (!isPlainObject(item)) continue;
      const e = item as CoopsWaterLevelEntry;
      const timeMs = parseCoopsGmt(e.t);
      const feet = parseCoopsNumber(e.v);
      if (timeMs !== undefined && feet === undefined) {
        // A row with an instant but no value: remember the newest such instant, so the render
        // never shows an older reading as the latest behind it.
        unusableAtMs = Math.max(unusableAtMs ?? -Infinity, timeMs);
        continue;
      }
      if (timeMs === undefined || feet === undefined) continue;
      readings.push({
        timeMs,
        feet,
        ...(typeof e.q === 'string' ? { quality: e.q } : {}),
      });
    }
    if (list.length > 0 && readings.length === 0) return { kind: 'unusable', reason: 'entries' };
    readings.sort((a, b) => a.timeMs - b.timeMs);
    return {
      kind: 'data',
      product: 'water_level',
      readings,
      ...(unusableAtMs !== undefined ? { unusableAtMs } : {}),
    };
  }

  return { kind: 'unusable', reason: 'envelope' };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const FEET_TO_METRES = 0.3048;

function noNegativeZero(s: string): string {
  return /^-0(?:\.0+)?$/.test(s) ? s.slice(1) : s;
}

/** `4.5 ft (1.38 m)`: one request in feet, metres computed locally (GD6). */
export function formatHeight(feet: number): string {
  const ft = noNegativeZero(feet.toFixed(1));
  const m = noNegativeZero((feet * FEET_TO_METRES).toFixed(2));
  return `${ft} ft (${m} m)`;
}

/**
 * `Boston (8443970)`, or the bare id when the index row has no name or a name that cleans to empty.
 * The name is upstream text: it renders on one line through `singleLineText` (G203).
 */
export function stationLabel(station: Pick<CoopsStationRow, 'id' | 'name'>): string {
  const name = singleLineText(station.name);
  return name !== undefined ? `${name} (${station.id})` : station.id;
}

/** `1.2 km (0.7 mi) NE of this point`. */
export function formatStationDistance(distanceKm: number, bearing: number): string {
  return `${distanceKm.toFixed(1)} km (${kmToMiles(distanceKm).toFixed(1)} mi) ${compassPoint(bearing)} of this point`;
}

/** One part: its heading, then its lines. */
export function formatPartBlock(part: ObservedPart, lines: readonly string[]): string {
  return [PART_HEADINGS[part], ...lines].join('\n');
}

/** A part whose fetch failed, was throttled, oversize, trimmed or unusable (GD3). */
export function formatPartFailureBlock(part: ObservedPart): string {
  return formatPartBlock(part, [PART_FAILURE_LINES[part]]);
}

/** `Station <name> (<id>) published no recent reading.` under the part heading (GD3). */
export function formatNoRecentReadingBlock(
  part: ObservedPart,
  station: Pick<CoopsStationRow, 'id' | 'name'>
): string {
  return formatPartBlock(part, [`Station ${stationLabel(station)} published no recent reading.`]);
}

function formatInstant(ms: number, timezone: string): string {
  return formatInTimezoneWithZone(new Date(ms).toISOString(), timezone, 'medium', defaultUnitPreferences.timeFormat);
}

/**
 * The predictions the tide part lists: `now <= t < now + 48 h`, oldest first. The one window
 * predicate, shared by `formatTideLines` and the modelled section's suppression rule, so the two
 * never disagree about whether the official list renders.
 */
export function tidePredictionsInWindow(
  predictions: readonly TidePrediction[],
  nowMs: number
): TidePrediction[] {
  const endMs = nowMs + TIDE_WINDOW_HOURS * 3600 * 1000;
  return predictions
    .filter((p) => p.timeMs >= nowMs && p.timeMs < endMs)
    .sort((a, b) => a.timeMs - b.timeMs);
}

/**
 * The tide-prediction part: high and low tides with `now <= t < now + 48 h`, in the point's zone.
 * No prediction in the window gives the no-recent-reading line. `rowsSkipped`: the answer had a row that could not be read.
 */
export function formatTideLines(
  near: NearestStation,
  predictions: readonly TidePrediction[],
  nowMs: number,
  timezone: string,
  rowsSkipped = false
): string {
  const inWindow = tidePredictionsInWindow(predictions, nowMs);
  if (inWindow.length === 0) return formatNoRecentReadingBlock('tide', near.station);

  const lines = [
    `**Station:** ${stationLabel(near.station)}, ${formatStationDistance(near.distanceKm, near.bearing)}`,
    `**Datum:** MLLW (mean lower low water). High and low tides over the next ${TIDE_WINDOW_HOURS} hours:`,
    ...inWindow.map(
      (p) => `- ${p.kind === 'H' ? 'High' : 'Low'}: ${formatInstant(p.timeMs, timezone)}, ${formatHeight(p.feet)}`
    ),
    ...(rowsSkipped ? [TIDE_ROW_SKIPPED_LINE] : []),
  ];
  return formatPartBlock('tide', lines);
}

/**
 * The water-level part: the newest reading, its time and age, the datum, and a preliminary note.
 * No reading, one older than 3 h, or one stamped more than 5 minutes ahead of `nowMs` gives the
 * no-recent-reading line. So does an unusable row (a time, no value) at or after the newest readable
 * instant: the older reading is never shown behind it. And so do two different heights at the newest
 * instant, because the order of the rows must not decide which one is shown.
 */
export function formatWaterLevelLines(
  near: NearestStation,
  readings: readonly WaterLevelReading[],
  datum: CoopsDatum,
  nowMs: number,
  timezone: string,
  unusableAtMs?: number
): string {
  let latest: WaterLevelReading | undefined;
  for (const r of readings) {
    if (latest === undefined || r.timeMs > latest.timeMs) latest = r;
  }
  if (
    latest === undefined ||
    readings.some((r) => r.timeMs === latest?.timeMs && r.feet !== latest.feet) ||
    (unusableAtMs !== undefined && unusableAtMs >= latest.timeMs) ||
    latest.timeMs > nowMs + COOPS_FUTURE_SKEW_MS ||
    nowMs - latest.timeMs > WATER_LEVEL_MAX_AGE_HOURS * 3600 * 1000
  ) {
    return formatNoRecentReadingBlock('waterLevel', near.station);
  }

  const ageMinutes = Math.max(0, Math.floor((nowMs - latest.timeMs) / 60000));
  const datumName = datum === 'LWD' ? 'LWD (low water datum)' : 'MLLW';
  const preliminary = latest.quality === 'p' ? ' (preliminary, not quality-controlled)' : '';
  const lines = [
    `**Station:** ${stationLabel(near.station)}, ${formatStationDistance(near.distanceKm, near.bearing)}`,
    `**Water level:** ${formatHeight(latest.feet)} above ${datumName}${preliminary}`,
    `**Observed:** ${formatInstant(latest.timeMs, timezone)} (${formatObservationAge(ageMinutes)})`,
  ];
  return formatPartBlock('waterLevel', lines);
}

/**
 * Assemble the section from rendered part blocks. Empty `blocks` renders nothing unless
 * `coverage` is true (every part had a read index and found no station): then the coverage line.
 * `intro` is replaced only when a part from another publisher rendered.
 */
export function formatObservedSection(
  blocks: readonly string[],
  coverage = false,
  intro = OBSERVED_SECTION_INTRO
): string {
  if (blocks.length === 0 && !coverage) return '';
  const body = blocks.length > 0 ? blocks.join('\n\n') : OBSERVED_COVERAGE_LINE;
  return [OBSERVED_SECTION_HEADING, intro, '', body].join('\n');
}
