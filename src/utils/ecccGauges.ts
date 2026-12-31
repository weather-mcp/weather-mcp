/**
 * ECCC hydrometric stations and readings: pure, zero-I/O middle layer.
 *
 * Three-layer split: `EcccHydrometricService` fetches (the national station
 * list, whole, and the latest reading per station), this module parses,
 * selects and ages, and
 * the handler renders. This module owns the constants below; the service
 * imports them from here, never the reverse. It makes no network call and
 * imports no service.
 *
 * Posture (G4, G6, G8, G56):
 * - A body that is not the expected envelope throws a fixed error. It is never
 *   an empty list.
 * - A non-empty page with zero usable rows throws too, and so does a reading
 *   page with no usable `DATETIME`. Both throw before the service caches
 *   anything, so a broken page is never cached as a quiet answer.
 * - The parsed national station list is cached whole; the radius filter, the
 *   nearest selection and the count run at read time over every station
 *   (`selectNearestStations`).
 * - A complete list with some unreadable rows keeps the good ones and says how
 *   many it could not read (`unreadableRows`), so "no station" is never stated
 *   as certain when a nearby row was lost.
 * - A reading time needs `Z` or an offset and must be a real date and time. A
 *   time without an offset would be read in the server's own zone (G162).
 * - An incomplete station list is reported through `truncated` and carries no
 *   stations (G8): a partial list can name neither the nearest stations nor
 *   their count. The page itself can say so in three ways (G238): a
 *   `numberMatched` or a `numberReturned` above its rows, or a `next` link. The service logs it, because a pure module cannot.
 * - Rows are read by field name, never by position. `LEVEL` and `DISCHARGE`
 *   are real numbers only; JSON null, a string, NaN and a missing key all
 *   become null, and 0 is kept because 0 is a real stage or flow reading.
 */

import { DateTime } from 'luxon';
import type {
  EcccRealtimeCollection,
  EcccStationCollection
} from '../types/ecccHydrometric.js';
import { calculateDistance } from './distance.js';
import { finiteOrNull } from './finiteSample.js';
import { STRIKE_FUTURE_SKEW_MS } from './strikeBuffer.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default search radius in kilometres. */
export const ECCC_DEFAULT_RADIUS_KM = 25;
/** Largest search radius in kilometres; a larger request is clamped to it. */
export const ECCC_MAX_RADIUS_KM = 500;
/**
 * Most station features read from the national station list; the service asks
 * for this many in one request. Measured live 2026-12-03: 2,627 active
 * real-time stations nationally, all returned by one request at this limit.
 * A list the upstream says is longer, or one with more rows than this, is
 * incomplete and yields no stations (G8).
 */
export const ECCC_STATION_LIST_LIMIT = 10_000;
/**
 * The only station properties the service asks for: the ones
 * `parseEcccStations` reads. Coordinates come from the geometry, which the
 * request keeps (the collection has no coordinate property).
 */
export const ECCC_STATION_PROPERTIES = ['STATION_NUMBER', 'STATION_NAME', 'PROV_TERR_STATE_LOC', 'REAL_TIME'] as const;
/** Most latest-reading requests in flight at once. */
export const ECCC_READING_FAN_OUT = 4;
/** A reading older than this many minutes is stale (exactly 180 is not; 180 min 1 ms is). */
export const ECCC_STALE_MINUTES = 180;
/** A reading stamped further ahead of the clock than this is refused (the strike buffer's skew). */
export const ECCC_FUTURE_SKEW_MS = STRIKE_FUTURE_SKEW_MS;

/** Fixed message: the station envelope was unusable. */
export const ECCC_STATIONS_UNUSABLE_MESSAGE = 'ECCC hydrometric station list was in an unexpected format';
/** Fixed message: the reading envelope was unusable. */
export const ECCC_READING_UNUSABLE_MESSAGE = 'ECCC hydrometric reading was in an unexpected format';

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

export interface EcccStationList {
  /** Every active real-time station, unfiltered by distance; empty when `truncated` (G8). */
  stations: EcccStation[];
  /**
   * True when the page says that it does not hold every station (`numberMatched` or `numberReturned`
   * above its rows, or a `next` link), or when it holds more rows than the limit.
   */
  truncated: boolean;
  /**
   * Rows that could not be read, or the stations that `numberMatched` counts and no row gives when
   * those are more. Absent when there are none, and when `truncated`.
   */
  unreadableRows?: number;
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
 * Parse the national station list by field name. Keeps a feature only with finite
 * in-range coordinates, a non-empty `STATION_NUMBER` and `REAL_TIME` 1 (a JSON number on the live feed, 2026-12-03; the string '1' is accepted too, G56).
 * A row is well-formed only when `REAL_TIME` is one of 1, 0, '1' or '0'; a
 * missing or unrecognised flag (`true`, say) is feed drift, not "not real-time" (G206, G4).
 * Throws a fixed error on a body without a `features` array, and on a
 * non-empty page with zero well-formed rows (a malformed page). A well-formed
 * row with `REAL_TIME` 0 or '0' is valid and filtered out, so a page of
 * only those returns an empty list without throwing.
 *
 * Every row that is not well-formed is counted in `unreadableRows`, wherever it
 * is: a row with no readable position has no distance. A well-formed row that is
 * not real-time is not counted. When `numberMatched` is above the number of distinct
 * stations read, a repeated row stands where another station should be; the difference
 * is counted there too, and the stations that were read stay (G238).
 *
 * An incomplete list (`numberMatched` or `numberReturned` above the rows
 * received, a `next` link, or more rows than `ECCC_STATION_LIST_LIMIT`) is
 * flagged and returns no stations, after the well-formedness check has run over
 * the rows read (G8, G238): a partial set is never kept, because its nearest
 * stations and count would be wrong. An empty page with one of these signs is
 * incomplete too, never "no station"; with a `numberMatched` above 0 it throws,
 * as before. The link is read by `rel` only and never followed. These signs
 * belong to this list alone: a one-row reading page has a `next` link in normal use.
 */
export function parseEcccStations(body: unknown): EcccStationList {
  if (!isRecord(body) || !Array.isArray(body.features)) {
    throw new Error(ECCC_STATIONS_UNUSABLE_MESSAGE);
  }
  if (isEmptyButContradicted(body, body.features.length)) {
    throw new Error(ECCC_STATIONS_UNUSABLE_MESSAGE);
  }
  const collection = body as EcccStationCollection;
  const features = collection.features ?? [];

  const overLimit = features.length > ECCC_STATION_LIST_LIMIT;
  const window = overLimit ? features.slice(0, ECCC_STATION_LIST_LIMIT) : features;
  const saysMore = (count: unknown): boolean =>
    typeof count === 'number' && Number.isFinite(count) && count > features.length;
  const hasNextLink =
    Array.isArray(collection.links) && collection.links.some((link) => isRecord(link) && link.rel === 'next');

  const stations: EcccStation[] = [];
  let wellFormed = 0;
  // Of every well-formed row, real-time or not: `stations` holds the real-time ones only.
  const numbers = new Set<string>();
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
    const flag = properties.REAL_TIME;
    // An unrecognised or missing flag is not a "not real-time" row: it is a drifted encoding.
    if (flag !== 1 && flag !== 0 && flag !== '1' && flag !== '0') continue;
    wellFormed += 1;
    numbers.add(stationNumber);
    // A well-formed row that is not real-time is valid and filtered out; it is not malformed.
    if (flag !== 1 && flag !== '1') continue;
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

  const truncated =
    overLimit || saysMore(collection.numberMatched) || saysMore(collection.numberReturned) || hasNextLink;
  if (truncated) return { stations: [], truncated };
  // A station that the list counts but does not give (another one repeated in its place) is missing too.
  const matched = collection.numberMatched;
  const missing = typeof matched === 'number' && Number.isInteger(matched) ? matched - numbers.size : 0;
  const unreadableRows = Math.max(window.length - wellFormed, missing);
  return unreadableRows > 0 ? { stations, truncated, unreadableRows } : { stations, truncated };
}

export interface EcccStationWithDistance extends EcccStation {
  distanceKm: number;
}

export interface EcccNearestStations {
  stations: EcccStationWithDistance[];
  /** Distinct station numbers inside the radius, before `max` trims the list (G8). */
  inRadiusCount: number;
}

/**
 * Stations within `radiusKm`, nearest first (ties by station number), cut to
 * `max`. One entry for each station number: a repeated number keeps its nearest
 * row, before the count and the cut (no live repeat was seen, 2026-12-23).
 * `inRadiusCount` comes from the full filtered set, so a trimmed list never
 * changes the count. The input is the cached, unfiltered list (G6).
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
  // Code-unit order, not localeCompare: the same order on every computer.
  inRadius.sort(
    (a, b) => a.distanceKm - b.distanceKm || (a.stationNumber < b.stationNumber ? -1 : a.stationNumber > b.stationNumber ? 1 : 0)
  );
  const seen = new Set<string>();
  const distinct = inRadius.filter(({ stationNumber }) => {
    if (seen.has(stationNumber)) return false;
    seen.add(stationNumber);
    return true;
  });
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 0;
  return { stations: distinct.slice(0, limit), inRadiusCount: distinct.length };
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

/** In place of a reading: the request for this station failed or its answer cannot be read. Unlike `null`, "it has none". */
export const ECCC_UNREAD = 'unread';

/** What was found for one station. */
export type EcccReadingResult = EcccReading | null | typeof ECCC_UNREAD;

/** Whether a level or a discharge was measured; 0 is a value. A row with neither is no reading beside a failed one. */
export function hasMeasurement(result: EcccReadingResult): boolean {
  return result !== null && result !== ECCC_UNREAD && (Number.isFinite(result.level) || Number.isFinite(result.discharge));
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
 * An error document shaped like a page (`type: "Error"`), or an empty page whose
 * `numberMatched` says rows exist, is not an honest empty (G4).
 */
function isEmptyButContradicted(body: Record<string, unknown>, featureCount: number): boolean {
  if (body.type === 'Error') return true;
  const matched = body.numberMatched;
  return featureCount === 0 && typeof matched === 'number' && Number.isFinite(matched) && matched > 0;
}

/**
 * An ISO-8601 date and time with `Z` or an offset (`2026-12-03T15:55:00Z`).
 * Seconds and a fraction are optional. Hour 24 is left out, because it moves
 * the reading to the next day.
 */
const ISO_STAMP = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * The instant of a stamp, or `undefined` when it names none: no offset (the
 * server's zone would decide it), or a date or time that does not exist.
 */
function isoStampMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !ISO_STAMP.test(value)) return undefined;
  // Date.parse rolls 2026-02-30 into March; Luxon refuses it (G272).
  if (!DateTime.fromISO(value, { setZone: true }).isValid) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * Parse one latest-reading page for `stationNumber`. Returns `null` only for a
 * valid envelope with zero features. A row whose `STATION_NUMBER` is not the
 * requested one is skipped (a request filter does not establish a returned
 * row's identity). Picks the newest matching row with a usable
 * `DATETIME` (`isoStampMs`). Throws a fixed error on an unusable envelope and on
 * a non-empty page with no matching row whose `DATETIME` is usable.
 */
export function parseEcccLatestReading(body: unknown, stationNumber: string): EcccReading | null {
  if (!isRecord(body) || !Array.isArray(body.features)) {
    throw new Error(ECCC_READING_UNUSABLE_MESSAGE);
  }
  if (isEmptyButContradicted(body, body.features.length)) {
    throw new Error(ECCC_READING_UNUSABLE_MESSAGE);
  }
  const features = (body as EcccRealtimeCollection).features ?? [];
  if (features.length === 0) return null;

  let best: { ms: number; properties: Record<string, unknown> } | undefined;
  for (const feature of features) {
    if (!isRecord(feature) || !isRecord(feature.properties)) continue;
    if (feature.properties.STATION_NUMBER !== stationNumber) continue;
    const ms = isoStampMs(feature.properties.DATETIME);
    if (ms === undefined) continue;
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
 * Whole minutes from `observedAt` to `now`. A stamp up to `ECCC_FUTURE_SKEW_MS`
 * ahead of the clock reads as 0; one further ahead throws, as does an
 * stamp that `isoStampMs` refuses: no caller may print "NaN minutes ago" or
 * present a future reading as current.
 */
export function readingAgeMinutes(observedAt: string, now: Date): number {
  const observedMs = isoStampMs(observedAt);
  const nowMs = now.getTime();
  if (observedMs === undefined || !Number.isFinite(nowMs) || observedMs - nowMs > ECCC_FUTURE_SKEW_MS) {
    throw new Error(ECCC_READING_UNUSABLE_MESSAGE);
  }
  return Math.max(0, Math.floor((nowMs - observedMs) / 60000));
}

/** Whether `readingAgeMinutes` can give an age: a stamp that names a moment, not too far ahead of the clock. */
export function hasUsableReadingTime(observedAt: string, now: Date): boolean {
  try {
    readingAgeMinutes(observedAt, now);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stale when elapsed milliseconds exceed `ECCC_STALE_MINUTES`; compared on
 * milliseconds, not floored minutes, so 180 min 1 s is stale. Throws like
 * `readingAgeMinutes` on a bad or far-future stamp.
 */
export function isStaleReading(observedAt: string, now: Date): boolean {
  readingAgeMinutes(observedAt, now);
  return now.getTime() - (isoStampMs(observedAt) as number) > ECCC_STALE_MINUTES * 60000;
}
