/**
 * ECCC hydrometric stations and readings: pure, zero-I/O middle layer.
 *
 * Three-layer split: `EcccHydrometricService` fetches (station pages by box,
 * the latest reading per station), this module parses, selects and ages, and
 * the handler renders. This module owns the constants below; the service
 * imports them from here, never the reverse. It makes no network call and
 * imports no service.
 *
 * Posture (G4, G6, G8, G56):
 * - A body that is not the expected envelope throws a fixed error. It is never
 *   an empty list.
 * - A non-empty page with zero usable rows throws too, and so does a reading
 *   whose `DATETIME` does not parse. Both throw before the service caches
 *   anything, so a broken page is never cached as a quiet answer.
 * - The parsed station list is cached whole; the radius filter and the count
 *   run at read time (`selectNearestStations`).
 * - A trimmed station page is reported through `truncated`; the service logs
 *   it, because a pure module cannot.
 * - Rows are read by field name, never by position. `LEVEL` and `DISCHARGE`
 *   are real numbers only; JSON null, a string, NaN and a missing key all
 *   become null, and 0 is kept because 0 is a real stage or flow reading.
 */

import type {
  EcccRealtimeCollection,
  EcccStationCollection
} from '../types/ecccHydrometric.js';
import type { BoundingBox } from './geohash.js';
import { calculateDistance } from './distance.js';
import { finiteOrNull } from './finiteSample.js';
import { KM_PER_ARC_DEGREE, sphericalCapBoxes } from './tafForecast.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default search radius in kilometres. */
export const ECCC_DEFAULT_RADIUS_KM = 25;
/** Most station features read from one station page; the service asks for this many. */
export const ECCC_STATION_PAGE_LIMIT = 100;
/** Most latest-reading requests in flight at once. */
export const ECCC_READING_FAN_OUT = 4;
/** A reading older than this many minutes is stale (180 is not, 181 is). */
export const ECCC_STALE_MINUTES = 180;

/** Fixed message: the station envelope was unusable. */
export const ECCC_STATIONS_UNUSABLE_MESSAGE = 'ECCC hydrometric station list was in an unexpected format';
/** Fixed message: the reading envelope was unusable. */
export const ECCC_READING_UNUSABLE_MESSAGE = 'ECCC hydrometric reading was in an unexpected format';

// ---------------------------------------------------------------------------
// Query boxes
// ---------------------------------------------------------------------------

/**
 * The query boxes for a radius, as `west,south,east,north` strings at 4 dp.
 * One box, or two slices that meet at +-180 when the circle crosses the
 * antimeridian. Built from the spherical cap, so the box holds the whole
 * circle at any latitude.
 */
export function ecccBoundingBoxes(latitude: number, longitude: number, radiusKm: number): string[] {
  const boxes: BoundingBox[] = sphericalCapBoxes(latitude, longitude, radiusKm / KM_PER_ARC_DEGREE);
  return boxes.map((box) => {
    const west = Math.max(-180, box.minLon);
    const south = Math.max(-90, box.minLat);
    const east = Math.min(180, box.maxLon);
    const north = Math.min(90, box.maxLat);
    return `${west.toFixed(4)},${south.toFixed(4)},${east.toFixed(4)},${north.toFixed(4)}`;
  });
}

// ---------------------------------------------------------------------------
// Stations
// ---------------------------------------------------------------------------

export interface EcccStation {
  stationNumber: string;
  name?: string;
  province?: string;
  latitude: number;
  longitude: number;
}

export interface EcccStationPage {
  stations: EcccStation[];
  /** True when the upstream matched more stations than this page holds, or the page was cut to the limit. */
  truncated: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Parse one station page by field name. Keeps a feature only with finite
 * in-range coordinates, a non-empty `STATION_NUMBER` and `REAL_TIME` 1 (a JSON number on the live feed, 2026-12-03; the string '1' is accepted too, G56).
 * Throws a fixed error on a body without a `features` array, and on a
 * non-empty page with zero well-formed rows (a malformed page). A well-formed
 * row with `REAL_TIME` other than 1 or '1' is valid and filtered out, so a page of
 * only those returns an empty list without throwing.
 */
export function parseEcccStations(body: unknown): EcccStationPage {
  if (!isRecord(body) || !Array.isArray(body.features)) {
    throw new Error(ECCC_STATIONS_UNUSABLE_MESSAGE);
  }
  const collection = body as EcccStationCollection;
  const features = collection.features ?? [];

  const overLimit = features.length > ECCC_STATION_PAGE_LIMIT;
  const window = overLimit ? features.slice(0, ECCC_STATION_PAGE_LIMIT) : features;
  const matched = collection.numberMatched;
  const matchedMore = typeof matched === 'number' && Number.isFinite(matched) && matched > features.length;

  const stations: EcccStation[] = [];
  let wellFormed = 0;
  for (const feature of window) {
    if (!isRecord(feature)) continue;
    const properties = feature.properties;
    const geometry = feature.geometry;
    if (!isRecord(properties) || !isRecord(geometry)) continue;
    const stationNumber = nonEmptyText(properties.STATION_NUMBER);
    if (stationNumber === undefined) continue;
    const coordinates = geometry.coordinates;
    if (!Array.isArray(coordinates) || coordinates.length < 2) continue;
    const longitude = coordinates[0];
    const latitude = coordinates[1];
    if (typeof longitude !== 'number' || typeof latitude !== 'number') continue;
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) continue;
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) continue;
    wellFormed += 1;
    // A well-formed row that is not real-time is valid and filtered out; it is not malformed.
    if (properties.REAL_TIME !== 1 && properties.REAL_TIME !== '1') continue;
    stations.push({
      stationNumber,
      name: nonEmptyText(properties.STATION_NAME),
      province: nonEmptyText(properties.PROV_TERR_STATE_LOC),
      latitude,
      longitude
    });
  }

  if (features.length > 0 && wellFormed === 0) {
    throw new Error(ECCC_STATIONS_UNUSABLE_MESSAGE);
  }

  return { stations, truncated: overLimit || matchedMore };
}

export interface EcccStationWithDistance extends EcccStation {
  distanceKm: number;
}

export interface EcccNearestStations {
  stations: EcccStationWithDistance[];
  /** Stations inside the radius before `max` trims the list (G8). */
  inRadiusCount: number;
}

/**
 * Stations within `radiusKm`, nearest first (ties by station number), cut to
 * `max`. `inRadiusCount` comes from the full filtered set, so a trimmed list
 * never changes the count. The input is the cached, unfiltered list (G6).
 */
export function selectNearestStations(
  stations: readonly EcccStation[],
  latitude: number,
  longitude: number,
  radiusKm: number,
  max: number
): EcccNearestStations {
  const inRadius: EcccStationWithDistance[] = [];
  for (const station of stations) {
    const distanceKm = calculateDistance(latitude, longitude, station.latitude, station.longitude);
    if (Number.isFinite(distanceKm) && distanceKm <= radiusKm) {
      inRadius.push({ ...station, distanceKm });
    }
  }
  inRadius.sort((a, b) => a.distanceKm - b.distanceKm || a.stationNumber.localeCompare(b.stationNumber));
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 0;
  return { stations: inRadius.slice(0, limit), inRadiusCount: inRadius.length };
}

// ---------------------------------------------------------------------------
// Readings
// ---------------------------------------------------------------------------

export interface EcccReading {
  /** UTC ISO 8601 as published. */
  observedAt: string;
  /** Metres, or null when not published. */
  level: number | null;
  /** Cubic metres per second, or null when not published. */
  discharge: number | null;
  levelQualifier?: string;
  dischargeQualifier?: string;
}

function realNumberOrNull(value: unknown): number | null {
  if (typeof value !== 'number') return null;
  return finiteOrNull(value);
}

/** A qualifier of "None", empty, null or a non-string is no qualifier. */
function qualifierOrUndefined(value: unknown): string | undefined {
  const text = nonEmptyText(value);
  if (text === undefined || text.toLowerCase() === 'none') return undefined;
  return text;
}

/**
 * Parse one latest-reading page. Returns `null` only for a valid envelope with
 * zero features. Picks the newest row with a parseable `DATETIME`. Throws a
 * fixed error on an unusable envelope and on a non-empty page with no row
 * whose `DATETIME` parses.
 */
export function parseEcccLatestReading(body: unknown): EcccReading | null {
  if (!isRecord(body) || !Array.isArray(body.features)) {
    throw new Error(ECCC_READING_UNUSABLE_MESSAGE);
  }
  const features = (body as EcccRealtimeCollection).features ?? [];
  if (features.length === 0) return null;

  let best: { ms: number; properties: Record<string, unknown> } | undefined;
  for (const feature of features) {
    if (!isRecord(feature) || !isRecord(feature.properties)) continue;
    const stamp = feature.properties.DATETIME;
    if (typeof stamp !== 'string') continue;
    const ms = Date.parse(stamp);
    if (!Number.isFinite(ms)) continue;
    if (best === undefined || ms > best.ms) best = { ms, properties: feature.properties };
  }
  if (best === undefined) {
    throw new Error(ECCC_READING_UNUSABLE_MESSAGE);
  }

  const p = best.properties;
  return {
    observedAt: p.DATETIME as string,
    level: realNumberOrNull(p.LEVEL),
    discharge: realNumberOrNull(p.DISCHARGE),
    levelQualifier: qualifierOrUndefined(p.LEVEL_SYMBOL_EN),
    dischargeQualifier: qualifierOrUndefined(p.DISCHARGE_SYMBOL_EN)
  };
}

// ---------------------------------------------------------------------------
// Age
// ---------------------------------------------------------------------------

/**
 * Whole minutes from `observedAt` to `now`, never negative (a stamp ahead of
 * the clock reads as 0). Throws on an unparseable stamp: no caller may print
 * "NaN minutes ago".
 */
export function readingAgeMinutes(observedAt: string, now: Date): number {
  const observedMs = Date.parse(observedAt);
  const nowMs = now.getTime();
  if (!Number.isFinite(observedMs) || !Number.isFinite(nowMs)) {
    throw new Error(ECCC_READING_UNUSABLE_MESSAGE);
  }
  return Math.max(0, Math.floor((nowMs - observedMs) / 60000));
}

/** Stale when strictly older than `ECCC_STALE_MINUTES`. */
export function isStaleReading(ageMinutes: number): boolean {
  return ageMinutes > ECCC_STALE_MINUTES;
}
