/**
 * SIGMET and G-AIRMET containment at a point — pure functions, no I/O.
 *
 * The service fetches the world feeds whole; this module decides which
 * advisories apply to one point; the handler renders. Nothing here logs: the
 * module returns statuses and named lists, and the handler emits any
 * `securityEvent` warn (the `firmsHotspots.ts` pattern).
 *
 * **Absence must never read as an all-clear.** Every way this module can fail
 * to test an advisory is returned, never swallowed:
 * - a feed over `MAX_HAZARD_ITEMS` is `overflow` with **no** matches — a
 *   partial set is never used for exclusion (G8);
 * - an advisory that may be valid now but whose geometry, validity times or
 *   size cannot be read is named in `untestable`, never tested as a distorted
 *   shape and never dropped;
 * - a feed with no items is `empty-feed`, not "none" (G47);
 * - a G-AIRMET feed that is changing forecast cycles is `cycle-change`, and
 *   one with no current snapshot is `stale`.
 *
 * **Validity is decided before geometry** (review codex-R1): an advisory that
 * is provably not valid now is ignored whatever its geometry, so it is never
 * untestable.
 *
 * Vertices are `[lat, lon]`, `pointInPolygon.ts`'s order; the AWC objects are
 * `{ lat, lon }` and are not swapped.
 *
 * **Antimeridian** (plan GD3). A vertex longitude is accepted in (-360, 360],
 * because the AWC writes the far side of a date-line area past 180 (UHMM
 * MAGADAN, rings at 171…180 and 180…190.5). A ring whose longitudes span more
 * than 180° is the sign-flip form (one ring holding both 179 and -179); 360 is
 * added to each of its negative longitudes. The point is then tested at `lon`,
 * `lon + 360` and `lon - 360`. A ring wholly inside ±180 can only match at
 * `lon`, so this changes nothing for it.
 *
 * **Known limitation:** a ring that encloses a pole (a polar-cap SIGMET) is
 * not handled; `pointInRing` has no handling for it and none is added here.
 */

import { pointInRing, type Ring } from './pointInPolygon.js';
import type { AwcCoordinate, GAirmetAdvisory, SigmetAdvisory } from '../types/aviationWeather.js';

/** Most items evaluated per feed (measured 151 SIGMETs, about 110 G-AIRMETs over three pulls). */
export const MAX_HAZARD_ITEMS = 2000;

/** Most rings in one advisory (measured 2). */
export const MAX_RINGS_PER_ADVISORY = 64;

/** Most vertices in one ring (measured 134). */
export const MAX_VERTICES_PER_RING = 2000;

/** A selected G-AIRMET snapshot may be at most 3 h 15 min old (plan GD2 rule 2). */
export const GAIRMET_MAX_SNAPSHOT_AGE_MS = 11_700_000;

/** A not-yet-valid G-AIRMET snapshot may be used when at most 3 h ahead (plan GD2 rule 3). */
export const GAIRMET_MAX_SNAPSHOT_LEAD_MS = 10_800_000;

/**
 * A superset of the G-AIRMET domain (plan GD5, review R9). "Outside this box"
 * is certain to be outside the area G-AIRMETs are drawn over; "inside" claims
 * nothing.
 *
 * Measured 2026-11-28 21:40Z over `fore` 0, 3, 6, 9 and 12: vertex latitude
 * 19.19 to 57.37, longitude -137.11 to -59.83 (review R9 saw a north edge of
 * 57.13 at 21:15Z). The box adds about 2.5° or more on every side and keeps
 * Honolulu (-157.9) and Anchorage (61.2°N) outside.
 */
export const GAIRMET_DOMAIN_BOX = Object.freeze({
  minLat: 15,
  maxLat: 60,
  minLon: -142,
  maxLon: -55
});

/** True only when the point is certainly outside the G-AIRMET domain. */
export function isOutsideGAirmetDomain(latitude: number, longitude: number): boolean {
  const box = GAIRMET_DOMAIN_BOX;
  return !(
    latitude >= box.minLat &&
    latitude <= box.maxLat &&
    longitude >= box.minLon &&
    longitude <= box.maxLon
  );
}

/**
 * Why an advisory could not be tested:
 * - `validity` — its validity times are missing or unreadable;
 * - `geometry` — a vertex is unreadable, a ring has fewer than three distinct
 *   vertices, the shape is not a ring or list of rings, or the G-AIRMET
 *   geometry type is unknown;
 * - `bounds` — a ring or vertex count is over its cap (the handler warns).
 */
export type UntestableReason = 'validity' | 'geometry' | 'bounds';

export interface UntestableSigmet {
  firName?: string;
  hazard?: string;
  seriesId?: string;
  reason: UntestableReason;
}

export interface UntestableGAirmet {
  product?: string;
  hazard?: string;
  reason: UntestableReason;
}

export interface SigmetEvaluation {
  status: 'ok' | 'empty-feed' | 'overflow';
  /** Current SIGMETs whose area contains the point, in feed order. */
  matches: SigmetAdvisory[];
  /** SIGMETs valid now, whatever their geometry — the positive control. */
  currentCount: number;
  untestable: UntestableSigmet[];
}

export interface GAirmetMatch {
  advisory: GAirmetAdvisory;
  /** The snapshot's valid time, epoch ms. */
  snapshotMs: number;
}

export type GAirmetStatus = 'ok' | 'cycle-change' | 'next-snapshot' | 'stale' | 'empty-feed' | 'overflow';

export interface GAirmetEvaluation {
  status: GAirmetStatus;
  /**
   * `ok`: the current snapshot. `next-snapshot`: the next one. `cycle-change`:
   * the current snapshot, or the next when there is no current one. `stale`:
   * the latest snapshot in the feed. Absent when no item has a usable time.
   */
  snapshotMs?: number;
  /** `cycle-change` only: the next snapshot, when there is one. */
  nextSnapshotMs?: number;
  matches: GAirmetMatch[];
  /** `AREA` items in the tested snapshot(s), whatever their geometry — the positive control. */
  areaCount: number;
  untestable: UntestableGAirmet[];
}

/** A plain object (not an array, not null). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * One coordinate as a number. `Number(null)`, `Number('')` and `Number(' ')`
 * are all `0`, which would put a vertex on the equator, so absent and blank
 * values are refused before conversion. Only numbers and strings are read.
 */
function readCoordinate(value: unknown): number | undefined {
  if (value == null) return undefined;
  if (typeof value === 'string') {
    if (value.trim() === '') return undefined;
  } else if (typeof value !== 'number') {
    return undefined;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

type RingRead = { ok: true; ring: Ring } | { ok: false; reason: UntestableReason };

/** Read one ring of `{ lat, lon }` objects, normalised for the antimeridian. */
function readRing(raw: unknown): RingRead {
  if (!Array.isArray(raw)) return { ok: false, reason: 'geometry' };
  if (raw.length > MAX_VERTICES_PER_RING) return { ok: false, reason: 'bounds' };

  const points: Array<[number, number]> = [];
  for (const vertex of raw as unknown[]) {
    if (!isRecord(vertex)) return { ok: false, reason: 'geometry' };
    const lat = readCoordinate((vertex as AwcCoordinate).lat);
    const lon = readCoordinate((vertex as AwcCoordinate).lon);
    if (lat === undefined || lon === undefined) return { ok: false, reason: 'geometry' };
    if (lat < -90 || lat > 90) return { ok: false, reason: 'geometry' };
    if (!(lon > -360 && lon <= 360)) return { ok: false, reason: 'geometry' };
    points.push([lat, lon]);
  }

  const distinct = new Set(points.map(([lat, lon]) => `${lat},${lon}`));
  if (distinct.size < 3) return { ok: false, reason: 'geometry' };

  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const [, lon] of points) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  if (maxLon - minLon > 180) {
    for (const point of points) {
      if (point[1] < 0) point[1] += 360;
    }
  }
  return { ok: true, ring: points };
}

type RingsRead = { ok: true; rings: Ring[] } | { ok: false; reason: UntestableReason };

/**
 * Read an advisory's rings. One ring or a list of rings, decided by the
 * value's shape (`Array.isArray(coords[0])`), not by a label. A list that
 * mixes rings and vertices is unreadable.
 */
function readRings(coords: unknown): RingsRead {
  if (!Array.isArray(coords) || coords.length === 0) return { ok: false, reason: 'geometry' };
  const list = coords as unknown[];
  const rawRings: unknown[] = Array.isArray(list[0]) ? list : [list];
  if (rawRings === list && !list.every((entry) => Array.isArray(entry))) {
    return { ok: false, reason: 'geometry' };
  }
  if (rawRings.length > MAX_RINGS_PER_ADVISORY) return { ok: false, reason: 'bounds' };

  const rings: Ring[] = [];
  for (const raw of rawRings) {
    const read = readRing(raw);
    if (!read.ok) return read;
    rings.push(read.ring);
  }
  return { ok: true, rings };
}

/** Containment at `lon`, `lon + 360` and `lon - 360` in any ring (GD3 step 3). */
function containsPoint(rings: readonly Ring[], latitude: number, longitude: number): boolean {
  for (const ring of rings) {
    if (
      pointInRing(latitude, longitude, ring) ||
      pointInRing(latitude, longitude + 360, ring) ||
      pointInRing(latitude, longitude - 360, ring)
    ) {
      return true;
    }
  }
  return false;
}

function sigmetName(item: unknown, reason: UntestableReason): UntestableSigmet {
  const record = isRecord(item) ? item : {};
  return {
    firName: optionalString(record.firName),
    hazard: optionalString(record.hazard),
    seriesId: optionalString(record.seriesId),
    reason
  };
}

function gairmetName(item: unknown, reason: UntestableReason): UntestableGAirmet {
  const record = isRecord(item) ? item : {};
  return {
    product: optionalString(record.product),
    hazard: optionalString(record.hazard),
    reason
  };
}

/**
 * Which SIGMETs contain the point and are valid now.
 *
 * Valid when `validTimeFrom * 1000 <= now < validTimeTo * 1000`, both finite
 * numbers (epoch seconds); otherwise the advisory is untestable for validity,
 * never silently valid or expired. Validity is decided before geometry.
 */
export function evaluateSigmets(
  items: readonly SigmetAdvisory[],
  latitude: number,
  longitude: number,
  now: Date
): SigmetEvaluation {
  if (items.length === 0) {
    return { status: 'empty-feed', matches: [], currentCount: 0, untestable: [] };
  }
  if (items.length > MAX_HAZARD_ITEMS) {
    return { status: 'overflow', matches: [], currentCount: 0, untestable: [] };
  }

  const nowMs = now.getTime();
  const matches: SigmetAdvisory[] = [];
  const untestable: UntestableSigmet[] = [];
  let currentCount = 0;

  for (const item of items) {
    if (!isRecord(item)) {
      untestable.push(sigmetName(item, 'validity'));
      continue;
    }
    const from = item.validTimeFrom;
    const to = item.validTimeTo;
    if (typeof from !== 'number' || !Number.isFinite(from) || typeof to !== 'number' || !Number.isFinite(to)) {
      untestable.push(sigmetName(item, 'validity'));
      continue;
    }
    if (!(from * 1000 <= nowMs && nowMs < to * 1000)) continue;
    currentCount++;

    const rings = readRings(item.coords);
    if (!rings.ok) {
      untestable.push(sigmetName(item, rings.reason));
      continue;
    }
    if (containsPoint(rings.rings, latitude, longitude)) {
      matches.push(item);
    }
  }

  return { status: 'ok', matches, currentCount, untestable };
}

const ZONED_ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

/** A `validTime` string as epoch ms, only when it names an instant (G162). */
function readValidTime(value: unknown): number | undefined {
  if (typeof value !== 'string' || !ZONED_ISO_INSTANT.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * Which G-AIRMET areas contain the point, over the union of the `fore` 0, 3
 * and 6 pulls, by plan GD2:
 *
 * 0. The cycle of an item is `validTime - forecastHour` hours. Items of more
 *    than one cycle mean the feed is changing cycles and no snapshot is
 *    complete: `cycle-change`, matches from the current **and** the next
 *    snapshot, each with its time.
 * 1. `T_cur` is the latest `validTime` at or before now; `T_next` the
 *    earliest after now.
 * 2. `T_cur` at most 3 h 15 min old → `ok`, matches at `T_cur`.
 * 3. No `T_cur` and `T_next` at most 3 h ahead → `next-snapshot`.
 * 4. Anything else → `stale`; nothing is listed.
 *
 * `LINE` items (freezing-level contours) are skipped and never untestable. An
 * item whose `validTime` is unreadable (or carries no zone) cannot be placed
 * in a snapshot, so it is untestable for validity. An item in a tested
 * snapshot with a geometry type that is neither `AREA` nor `LINE`, or with an
 * unreadable ring, is untestable. An item in any other snapshot is ignored.
 * There is no filtering by `issueTime`.
 */
export function evaluateGAirmets(
  items: readonly GAirmetAdvisory[],
  latitude: number,
  longitude: number,
  now: Date
): GAirmetEvaluation {
  if (items.length === 0) {
    return { status: 'empty-feed', matches: [], areaCount: 0, untestable: [] };
  }
  if (items.length > MAX_HAZARD_ITEMS) {
    return { status: 'overflow', matches: [], areaCount: 0, untestable: [] };
  }

  const nowMs = now.getTime();
  const untestable: UntestableGAirmet[] = [];
  const timed: Array<{ item: GAirmetAdvisory; validMs: number }> = [];
  const cycles = new Set<number>();
  let latestMs: number | undefined;
  let currentMs: number | undefined;
  let nextMs: number | undefined;

  for (const item of items) {
    if (!isRecord(item)) {
      untestable.push(gairmetName(item, 'validity'));
      continue;
    }
    const validMs = readValidTime(item.validTime);
    if (validMs === undefined) {
      if (item.geometryType !== 'LINE') untestable.push(gairmetName(item, 'validity'));
      continue;
    }
    timed.push({ item, validMs });
    if (typeof item.forecastHour === 'number' && Number.isFinite(item.forecastHour)) {
      cycles.add(validMs - item.forecastHour * 3_600_000);
    }
    if (latestMs === undefined || validMs > latestMs) latestMs = validMs;
    if (validMs <= nowMs) {
      if (currentMs === undefined || validMs > currentMs) currentMs = validMs;
    } else if (nextMs === undefined || validMs < nextMs) {
      nextMs = validMs;
    }
  }

  let status: GAirmetStatus;
  const tested = new Set<number>();
  let snapshotMs: number | undefined;
  let nextSnapshotMs: number | undefined;

  if (cycles.size > 1) {
    status = 'cycle-change';
    if (currentMs !== undefined) tested.add(currentMs);
    if (nextMs !== undefined) tested.add(nextMs);
    snapshotMs = currentMs ?? nextMs;
    nextSnapshotMs = currentMs !== undefined ? nextMs : undefined;
  } else if (currentMs !== undefined && nowMs - currentMs <= GAIRMET_MAX_SNAPSHOT_AGE_MS) {
    status = 'ok';
    tested.add(currentMs);
    snapshotMs = currentMs;
  } else if (currentMs === undefined && nextMs !== undefined && nextMs - nowMs <= GAIRMET_MAX_SNAPSHOT_LEAD_MS) {
    status = 'next-snapshot';
    tested.add(nextMs);
    snapshotMs = nextMs;
  } else {
    status = 'stale';
    snapshotMs = latestMs;
  }

  const matches: GAirmetMatch[] = [];
  let areaCount = 0;
  for (const { item, validMs } of timed) {
    if (!tested.has(validMs)) continue;
    if (item.geometryType === 'LINE') continue;
    if (item.geometryType !== 'AREA') {
      untestable.push(gairmetName(item, 'geometry'));
      continue;
    }
    areaCount++;
    const coords = item.coords;
    if (Array.isArray(coords) && coords.length > 0 && Array.isArray(coords[0])) {
      untestable.push(gairmetName(item, 'geometry'));
      continue;
    }
    const rings = readRings(coords);
    if (!rings.ok) {
      untestable.push(gairmetName(item, rings.reason));
      continue;
    }
    if (containsPoint(rings.rings, latitude, longitude)) {
      matches.push({ advisory: item, snapshotMs: validMs });
    }
  }

  const result: GAirmetEvaluation = { status, matches, areaCount, untestable };
  if (snapshotMs !== undefined) result.snapshotMs = snapshotMs;
  if (nextSnapshotMs !== undefined) result.nextSnapshotMs = nextSnapshotMs;
  return result;
}

// ---------------------------------------------------------------------------
// Altitude text
// ---------------------------------------------------------------------------

/** Flight levels start at 18,000 ft in the US. */
const FLIGHT_LEVEL_FROM_FEET = 18_000;

function groupThousands(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Feet as text: `0` → `surface`; at or above 18,000 adds the flight level. */
export function formatFeet(feet: number): string {
  if (feet === 0) return 'surface';
  const text = `${groupThousands(feet)} ft`;
  if (feet >= FLIGHT_LEVEL_FROM_FEET) {
    return `${text} (FL${String(Math.round(feet / 100)).padStart(3, '0')})`;
  }
  return text;
}

/** The four cells of a base/top pair (G59, review codex-R5). */
function altitudeCells(base: string | undefined, top: string | undefined): string | undefined {
  if (base !== undefined && top !== undefined) return `${base}–${top}`;
  if (base !== undefined) return `at or above ${base}`;
  if (top !== undefined) return `up to ${top}`;
  return undefined;
}

function sigmetFeet(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? formatFeet(value) : undefined;
}

/**
 * A SIGMET's altitude band from `base`/`top` (feet). Both set →
 * `<base>–<top>`; base only → `at or above <base>`; top only →
 * `up to <top>`; neither → `undefined` (no altitude line).
 */
export function formatSigmetAltitude(advisory: Pick<SigmetAdvisory, 'base' | 'top'>): string | undefined {
  return altitudeCells(sigmetFeet(advisory.base), sigmetFeet(advisory.top));
}

/** One G-AIRMET level text: `SFC` → surface; digits are hundreds of feet; else verbatim. */
function gairmetToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const levelText = value.trim();
  if (levelText === '') return undefined;
  if (levelText === 'SFC') return 'surface';
  if (/^\d{1,3}$/.test(levelText)) return formatFeet(Number(levelText) * 100);
  return levelText;
}

/** `FZL` as text, with the four cells over `fzlbase`/`fzltop`. */
function freezingLevel(advisory: Pick<GAirmetAdvisory, 'fzlbase' | 'fzltop'>): string {
  const bounds = altitudeCells(gairmetToken(advisory.fzlbase), gairmetToken(advisory.fzltop));
  return bounds === undefined ? 'freezing level (bounds unavailable)' : `freezing level (${bounds})`;
}

function gairmetLevel(
  value: unknown,
  advisory: Pick<GAirmetAdvisory, 'fzlbase' | 'fzltop'>
): string | undefined {
  if (typeof value === 'string' && value.trim() === 'FZL') return freezingLevel(advisory);
  return gairmetToken(value);
}

/**
 * A G-AIRMET's altitude band from `base`/`top` (strings): `SFC` → surface,
 * `FZL` → freezing level with its own bounds, digits → hundreds of feet,
 * anything else verbatim; then the same four cells as a SIGMET.
 */
export function formatGAirmetAltitude(
  advisory: Pick<GAirmetAdvisory, 'base' | 'top' | 'fzlbase' | 'fzltop'>
): string | undefined {
  return altitudeCells(gairmetLevel(advisory.base, advisory), gairmetLevel(advisory.top, advisory));
}

// ---------------------------------------------------------------------------
// Hazard glosses
// ---------------------------------------------------------------------------

/**
 * Short English glosses for SIGMET and G-AIRMET hazard codes. A `Map`, not an
 * object literal: the key is an upstream string (G117). The code always
 * renders verbatim; an unknown code has no gloss.
 */
const HAZARD_GLOSSES: ReadonlyMap<string, string> = new Map([
  ['TS', 'thunderstorms'],
  ['TURB', 'turbulence'],
  ['ICE', 'icing'],
  ['VA', 'volcanic ash'],
  ['MTW', 'mountain waves'],
  ['CONV', 'convection'],
  ['TC', 'tropical cyclone'],
  ['DS', 'dust storm'],
  ['SS', 'sandstorm'],
  ['IFR', 'ceiling below 1,000 ft or visibility below 3 SM'],
  ['MT_OBSC', 'mountains obscured'],
  ['TURB-HI', 'turbulence at or above FL180'],
  ['TURB-LO', 'turbulence below FL180'],
  ['LLWS', 'low-level wind shear'],
  ['SFC_WND', 'sustained surface wind above 30 kt'],
  ['FZLVL', 'freezing level'],
  ['M_FZLVL', 'multiple freezing levels']
]);

/** The gloss for a hazard code, or `undefined` for an unknown code. */
export function hazardGloss(code: string | null | undefined): string | undefined {
  return typeof code === 'string' ? HAZARD_GLOSSES.get(code) : undefined;
}
