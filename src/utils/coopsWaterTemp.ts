/**
 * NOAA CO-OPS observed water temperature: the sensor-filtered station index, the `date=latest` body
 * reader, newest-reading selection and the part copy (pure, zero I/O, no clock reads).
 *
 * Lives beside `tides.ts`, not in it: the copy needs `formatTemperature` from `buoyObs.ts`, which
 * already imports `tides.ts`, so the reverse import would be a cycle. `CoopsService` fetches and
 * imports from here, never the reverse.
 *
 * Contract notes (see `.devdocs/plan-coops-water-temperature-impl.md` GD1-GD6):
 * - The index is parsed by `parseStationIndex` unchanged, so its throws, `trimmed` flag and `dropped` count hold (G4, G8);
 *   an `error` key, an empty list or a `count` that disagrees with the list is refused first.
 * - Each row carries a sensor state and the whole set is cached unfiltered; the filter runs at selection (G6).
 *   An explicit `sensors: null` is dead; a missing block (the unexpanded index) fails open.
 * - A datagetter body with an `error` key is never data, even beside a `data` array (G187).
 * - Every upstream time is a UTC wall clock built with `Date.UTC` (G162). `nowMs` is always injected (G67).
 * - The newest reading governs: a bad newest reading is never replaced by an older clean one.
 */

import type { CoopsSensor, CoopsStation, CoopsWaterTempEntry } from '../types/coops.js';
import { formatTemperature } from './buoyObs.js';
import {
  COOPS_FUTURE_SKEW_MS,
  COOPS_INDEX_MAX_ROWS,
  COOPS_NO_DATA_PATTERN,
  TIDE_CAP_KM,
  WATER_LEVEL_MAX_AGE_HOURS,
  formatStationDistance,
  nearestWithin,
  parseCoopsGmt,
  parseCoopsNumber,
  parseStationIndex,
  stationIndexRefusal,
  stationLabel,
  STATION_INDEX_SHAPE_ERROR,
  type CoopsStationRow,
  type StationIndexRefusal,
  type NearestStation,
} from './tides.js';
import { formatInTimezoneWithZone, formatObservationAge } from './timezone.js';
import { singleLineText } from './upstreamText.js';
import { defaultUnitPreferences, type TemperatureUnit } from '../config/units.js';

// ---------------------------------------------------------------------------
// Constants (pinned to literals in tests/unit/coops-water-temp.test.ts, G160)
// ---------------------------------------------------------------------------

/** Readings kept from one `date=latest` answer (720 measured at Kings Point). One past this is refused. */
export const WATER_TEMP_MAX_ROWS = 2000;
/** The buoy part's WTMP range, inclusive. */
export const WATER_TEMP_MIN_C = -5;
export const WATER_TEMP_MAX_C = 50;

export const WATER_TEMP_PART_HEADING = '### Water temperature';
export const WATER_TEMP_FAILURE_LINE = 'The water temperature could not be retrieved.';

const SENSOR_NAME = 'Water Temperature';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** `active`: a status-1 water-temperature sensor. `none`: listed dead or absent. `unknown`: no sensor information (kept). */
export type WaterTempSensorState = 'active' | 'none' | 'unknown';

export type WaterTempStationRow = CoopsStationRow & { waterTempSensor: WaterTempSensorState };

export interface WaterTempStationIndex {
  stations: WaterTempStationRow[];
  trimmed: boolean;
  /** As `StationIndex.dropped`: rows that failed the row checks; absent when none. */
  dropped?: number;
}

export interface WaterTempReading {
  timeMs: number;
  celsius: number;
  /** The raw comma-separated flag string, when the upstream sent a string. */
  flags?: string;
}

export type WaterTempBodyOutcome =
  | {
      kind: 'data';
      readings: WaterTempReading[];
      /** The newest instant whose row had a time but no usable value; absent when none. */
      unusableAtMs?: number;
    }
  | { kind: 'no-data' }
  | { kind: 'error' }
  | { kind: 'unusable'; reason: 'envelope' | 'entries' | 'trimmed' | 'station' };

// ---------------------------------------------------------------------------
// Index
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sensorStateOf(raw: unknown): WaterTempSensorState {
  if (!isPlainObject(raw)) return 'unknown';
  const block = raw.sensors;
  if (!isPlainObject(block)) return 'unknown';
  if (!('sensors' in block)) return 'unknown';
  const list: unknown = block.sensors;
  if (list === null) return 'none';
  if (!Array.isArray(list)) return 'unknown';
  for (const entry of list as unknown[]) {
    if (!isPlainObject(entry)) continue;
    const sensor: CoopsSensor = entry;
    if (sensor.name === SENSOR_NAME && sensor.status === 1) return 'active';
  }
  return 'none';
}

/** The fixed text every refused water-temperature index throws (the shared station-index text). */
export const WATER_TEMP_INDEX_SHAPE_ERROR = STATION_INDEX_SHAPE_ERROR;

/** Why an index body that `parseStationIndex` would accept is still refused as a coverage source. */
export type WaterTempIndexRefusal = StationIndexRefusal;

/** The shared station-index envelope rule (G4, G8), kept under its water-temperature name. */
export const waterTempIndexRefusal = stationIndexRefusal;

/**
 * Parse the `type=watertemp&expand=sensors` index. Throws and `trimmed` as `parseStationIndex` does,
 * and throws the same fixed text for a body `waterTempIndexRefusal` refuses; adds a per-row sensor
 * state. First row per id wins when the raw rows repeat an id.
 */
export function parseWaterTempStationIndex(body: unknown): WaterTempStationIndex {
  if (waterTempIndexRefusal(body) !== null) throw new Error(WATER_TEMP_INDEX_SHAPE_ERROR);
  const base = parseStationIndex(body);
  const rawRows = (body as { stations: unknown[] }).stations.slice(0, COOPS_INDEX_MAX_ROWS);
  const rawById = new Map<string, unknown>();
  for (const item of rawRows) {
    if (!isPlainObject(item)) continue;
    const id = (item as CoopsStation).id;
    if (typeof id !== 'string' || id === '' || rawById.has(id)) continue;
    rawById.set(id, (item as CoopsStation).sensors);
  }
  return {
    stations: base.stations.map((row) => ({
      ...row,
      waterTempSensor: sensorStateOf({ sensors: rawById.get(row.id) }),
    })),
    trimmed: base.trimmed,
    ...(base.dropped !== undefined ? { dropped: base.dropped } : {}),
  };
}

/** The nearest station within 25 km (inclusive) whose sensor state is not `none`. */
export function nearestWaterTempStation(
  stations: readonly WaterTempStationRow[],
  lat: number,
  lon: number
): NearestStation | null {
  return nearestWithin(
    stations.filter((s) => s.waterTempSensor !== 'none'),
    lat,
    lon,
    TIDE_CAP_KM
  );
}

// ---------------------------------------------------------------------------
// Datagetter body
// ---------------------------------------------------------------------------

/**
 * Classify a `product=water_temperature&date=latest` body for the requested station. A mismatched
 * `metadata.id` is `unusable: station`; a missing or non-string one is accepted (G208).
 */
export function classifyWaterTempBody(body: unknown, stationId: string): WaterTempBodyOutcome {
  if (!isPlainObject(body)) return { kind: 'unusable', reason: 'envelope' };

  if ('error' in body) {
    const err = body.error;
    const message = isPlainObject(err) && typeof err.message === 'string' ? err.message : '';
    return COOPS_NO_DATA_PATTERN.test(message) ? { kind: 'no-data' } : { kind: 'error' };
  }

  const meta = body.metadata;
  if (isPlainObject(meta) && typeof meta.id === 'string' && meta.id !== stationId) {
    return { kind: 'unusable', reason: 'station' };
  }

  if (!Array.isArray(body.data)) return { kind: 'unusable', reason: 'envelope' };
  const list: unknown[] = body.data;
  if (list.length > WATER_TEMP_MAX_ROWS) return { kind: 'unusable', reason: 'trimmed' };

  const readings: WaterTempReading[] = [];
  let unusableAtMs: number | undefined;
  for (const item of list) {
    if (!isPlainObject(item)) continue;
    const e: CoopsWaterTempEntry = item;
    const timeMs = parseCoopsGmt(e.t);
    const celsius = parseCoopsNumber(e.v);
    if (timeMs !== undefined && celsius === undefined) {
      unusableAtMs = Math.max(unusableAtMs ?? -Infinity, timeMs);
      continue;
    }
    if (timeMs === undefined || celsius === undefined) continue;
    readings.push({ timeMs, celsius, ...(typeof e.f === 'string' ? { flags: e.f } : {}) });
  }
  if (list.length > 0 && readings.length === 0) return { kind: 'unusable', reason: 'entries' };
  readings.sort((a, b) => a.timeMs - b.timeMs);
  return { kind: 'data', readings, ...(unusableAtMs !== undefined ? { unusableAtMs } : {}) };
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

function flagsAllZero(flags: string | undefined): boolean {
  if (typeof flags !== 'string') return false;
  return flags.split(',').every((f) => f.trim() === '0');
}

/**
 * The newest reading when it is fresh (≤ 3 h), not from the future (≤ 5 min ahead), in range
 * (-5..50 °C, inclusive) and unflagged; otherwise `null`. Never reaches back past a bad newest reading.
 * Several rows at the newest instant count only when every one is unflagged and they agree on the value.
 * An unusable row (a time, no value) at or after the newest readable instant refuses it.
 */
export function selectWaterTempReading(
  readings: readonly WaterTempReading[],
  nowMs: number,
  unusableAtMs?: number
): WaterTempReading | null {
  let newest: WaterTempReading | undefined;
  for (const r of readings) {
    if (newest === undefined || r.timeMs > newest.timeMs) newest = r;
  }
  if (newest === undefined) return null;
  if (unusableAtMs !== undefined && unusableAtMs >= newest.timeMs) return null;
  // Rows that share the newest instant must agree: a differing value or any flagged row refuses it,
  // so the answer never depends on wire order.
  const latest = newest;
  for (const r of readings) {
    if (r.timeMs !== latest.timeMs) continue;
    if (r.celsius !== latest.celsius || !flagsAllZero(r.flags)) return null;
  }
  if (nowMs - newest.timeMs > WATER_LEVEL_MAX_AGE_HOURS * 3600 * 1000) return null;
  if (newest.timeMs > nowMs + COOPS_FUTURE_SKEW_MS) return null;
  if (newest.celsius < WATER_TEMP_MIN_C || newest.celsius > WATER_TEMP_MAX_C) return null;
  if (!flagsAllZero(newest.flags)) return null;
  return newest;
}

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

function safeLabel(station: Pick<CoopsStationRow, 'id' | 'name'>): string {
  return stationLabel({ id: station.id, name: singleLineText(station.name) ?? '' });
}

/** The part for a shown reading: heading, station, temperature in both units, observation time and age. */
export function formatWaterTempLines(
  near: NearestStation,
  reading: WaterTempReading,
  nowMs: number,
  timezone: string,
  temperatureUnit?: TemperatureUnit
): string {
  const ageMinutes = Math.max(0, Math.floor((nowMs - reading.timeMs) / 60000));
  return [
    WATER_TEMP_PART_HEADING,
    `**Station:** ${safeLabel(near.station)}, ${formatStationDistance(near.distanceKm, near.bearing)}`,
    `**Water temperature:** ${formatTemperature(reading.celsius, temperatureUnit)}`,
    `**Observed:** ${formatInTimezoneWithZone(new Date(reading.timeMs).toISOString(), timezone, 'medium', defaultUnitPreferences.timeFormat)} (${formatObservationAge(ageMinutes)})`,
  ].join('\n');
}

export function formatWaterTempNoRecentBlock(station: Pick<CoopsStationRow, 'id' | 'name'>): string {
  return [WATER_TEMP_PART_HEADING, `Station ${safeLabel(station)} published no recent reading.`].join('\n');
}

export function formatWaterTempFailureBlock(): string {
  return [WATER_TEMP_PART_HEADING, WATER_TEMP_FAILURE_LINE].join('\n');
}
