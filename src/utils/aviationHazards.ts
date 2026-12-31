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
 * - a G-AIRMET feed that is changing forecast cycles is `cycle-change`, one
 *   whose pulls cannot be confirmed complete is `incomplete`, and one with no
 *   current snapshot is `stale`;
 * - a G-AIRMET pull that failed is marked (`GAirmetPullFailure`), never read
 *   as an empty pull: it is `incomplete` / `failed-pull`, never `ok` and never
 *   `empty-feed`.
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
import { isImpossibleInstant, zonedInstantMs } from './noaaForecastPeriod.js';
import { bearingDegrees, calculateDistance } from './distance.js';
import { windDirectionFromDegrees } from './units.js';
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
 * A failed G-AIRMET hour's placed snapshot time is returned only while the
 * answered cycle is younger than 5 h 30 min (rule 6). The service sends a bare
 * `fore` with no cycle selector and caches each hour for 5 min, so after the
 * next issue the answered hours can all come from the old cycle while the
 * failed request was for the new one. The next cycle is issued about 5 h 45 min
 * after a cycle start (measured: about 15 min before its own start); less the
 * 5-minute per-hour cache TTL that is 5 h 40 min, rounded down to 5 h 30 min.
 * Before this age the answered cycle cannot yet have been replaced.
 */
export const GAIRMET_PLACEMENT_MAX_AGE_MS = 19_800_000;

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

/** Where an untestable advisory's nearest stated vertex lies from the point. */
export interface NearestVertex {
  /** Great-circle distance, nautical miles. */
  distanceNm: number;
  /** 16-point compass direction of the vertex from the point. */
  bearing: string;
}

export interface UntestableSigmet {
  firName?: string;
  hazard?: string;
  seriesId?: string;
  reason: UntestableReason;
  /**
   * `geometry` only: the nearest vertex that could be read, when there is one
   * (review claude-MAJOR-2). The AWC decodes a volcanic-ash SIGMET with a `PSN`
   * group to the volcano's one position, so this is a fact the reader can
   * check, not a distance cut-off: nothing is filtered by it.
   */
  nearest?: NearestVertex;
  /** Epoch ms of its start, only when that is after now. With the reason `validity` its end is not after its start. */
  startsMs?: number;
  /** Beside `startsMs` and the reason `validity`: its end is no number. */
  hasUnreadableEnd?: true;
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
  /**
   * SIGMETs whose area contains the point, that are issued and not valid yet, the first to start first.
   * Never among `matches`. Absent when there is none.
   */
  upcoming?: SigmetAdvisory[];
  /** SIGMETs valid now, whatever their geometry — the positive control. */
  currentCount: number;
  untestable: UntestableSigmet[];
}

export interface GAirmetMatch {
  advisory: GAirmetAdvisory;
  /** The snapshot's valid time, epoch ms. */
  snapshotMs: number;
}

export type GAirmetStatus =
  | 'ok'
  | 'cycle-change'
  | 'incomplete'
  | 'next-snapshot'
  | 'stale'
  | 'empty-feed'
  | 'overflow';

/**
 * Why an otherwise `ok` or `next-snapshot` result is `incomplete` (review
 * claude-MAJOR-4, claude-MINOR-5):
 * - `empty-pull` — one pull answered with no items while another did not, so
 *   a snapshot may be missing;
 * - `forecast-hour` — a dated item carries no numeric `forecastHour`, so its
 *   cycle cannot be read and a cycle change cannot be ruled out;
 * - `impossible-time` — an item's valid time is on a day or at an hour that
 *   does not exist, so its snapshot is not known and a cycle change cannot be
 *   ruled out;
 * - `failed-pull` — one or two pulls failed, so a snapshot is missing. It
 *   outranks the others as the reason shown.
 */
export type GAirmetIncompleteReason = 'failed-pull' | 'empty-pull' | 'impossible-time' | 'forecast-hour';

/**
 * A G-AIRMET pull that failed. It carries no error: the reason text is the
 * handler's, so this module stays I/O-free and string-free.
 */
export interface GAirmetPullFailure {
  readonly failed: true;
  readonly forecastHour: number;
}

/** One `fore` pull: the advisories it answered with, or its failure. */
export type GAirmetPull = readonly GAirmetAdvisory[] | GAirmetPullFailure;

export interface GAirmetEvaluation {
  status: GAirmetStatus;
  /**
   * `ok`: the current snapshot. `next-snapshot`: the next one. `cycle-change`
   * and `incomplete`: the current snapshot, or the next when there is no
   * current one. `stale`:
   * the latest snapshot in the feed. Absent when no item has a usable time.
   */
  snapshotMs?: number;
  /** `cycle-change` and `incomplete` only: the next snapshot, when there is one. */
  nextSnapshotMs?: number;
  /** `incomplete` only. */
  incompleteReason?: GAirmetIncompleteReason;
  /**
   * `incomplete` only: set when the result would have been `next-snapshot`
   * (rule 3) before rule 5 made it `incomplete`, so no snapshot is valid yet
   * and `snapshotMs` is the next one. `answered` when an answered item has
   * that valid time (the next snapshot was read); `unavailable` otherwise
   * (it is a placed failed hour, so nothing was read for it). Absent
   * otherwise.
   */
  beforeFirstSnapshot?: 'answered' | 'unavailable';
  /**
   * `incomplete` only: the latest snapshot, when the result would have been
   * `stale` (rule 4) before rule 7 made it `incomplete`, so the render still
   * says that the feed is not current.
   */
  notCurrentLatestMs?: number;
  matches: GAirmetMatch[];
  /** `AREA` items in the tested snapshot(s), whatever their geometry — the positive control. */
  areaCount: number;
  untestable: UntestableGAirmet[];
  /**
   * The `forecastHour` of each failed pull, in pull order. Set only when a
   * pull failed, on any status; absent (not `[]`) otherwise.
   */
  failedHours?: number[];
  /**
   * The instant rule 6 placed for each failed hour (cycle + `forecastHour` h),
   * parallel to `failedHours`. Set only when the answered items name exactly
   * one cycle and that cycle is younger than `GAIRMET_PLACEMENT_MAX_AGE_MS`,
   * so it cannot yet have been replaced; absent otherwise, and then no time is
   * claimed.
   */
  failedSnapshotMs?: number[];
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

/** Kilometres in one nautical mile. */
const KM_PER_NAUTICAL_MILE = 1.852;

/**
 * The nearest readable vertex of an advisory's `coords` (one ring or a list of
 * rings), for an advisory that could not be tested. Unreadable vertices are
 * skipped; a shape over the ring or vertex caps is not walked. A longitude
 * past 180 is fine: the distance and bearing are trigonometric.
 */
function nearestVertex(coords: unknown, latitude: number, longitude: number): NearestVertex | undefined {
  if (!Array.isArray(coords) || coords.length === 0) return undefined;
  const list = coords as unknown[];
  const rings: unknown[] = Array.isArray(list[0]) ? list : [list];
  if (rings.length > MAX_RINGS_PER_ADVISORY) return undefined;

  let best: { km: number; lat: number; lon: number } | undefined;
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length > MAX_VERTICES_PER_RING) continue;
    for (const vertex of ring as unknown[]) {
      if (!isRecord(vertex)) continue;
      const lat = readCoordinate((vertex as AwcCoordinate).lat);
      const lon = readCoordinate((vertex as AwcCoordinate).lon);
      if (lat === undefined || lon === undefined) continue;
      if (lat < -90 || lat > 90 || !(lon > -360 && lon <= 360)) continue;
      const km = calculateDistance(latitude, longitude, lat, lon);
      if (best === undefined || km < best.km) best = { km, lat, lon };
    }
  }
  if (best === undefined) return undefined;
  return {
    distanceNm: best.km / KM_PER_NAUTICAL_MILE,
    bearing: windDirectionFromDegrees(bearingDegrees(latitude, longitude, best.lat, best.lon))
  };
}

function sigmetName(item: unknown, reason: UntestableReason, nearest?: NearestVertex): UntestableSigmet {
  const record = isRecord(item) ? item : {};
  const name: UntestableSigmet = {
    firName: optionalString(record.firName),
    hazard: optionalString(record.hazard),
    seriesId: optionalString(record.seriesId),
    reason
  };
  if (nearest !== undefined) name.nearest = nearest;
  return name;
}

/** Nearest first; an item with no readable vertex keeps feed order after them. */
function byNearest(a: UntestableSigmet, b: UntestableSigmet): number {
  if (a.nearest === undefined) return b.nearest === undefined ? 0 : 1;
  if (b.nearest === undefined) return -1;
  return a.nearest.distanceNm - b.nearest.distanceNm;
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
 * Which SIGMETs contain the point and are valid now, and which are issued and start later.
 *
 * Valid when `validTimeFrom * 1000 <= now < validTimeTo * 1000`, both finite
 * numbers (epoch seconds); otherwise the advisory is untestable for validity,
 * never silently valid or expired. A readable start after now is kept whatever the end is. Validity is decided before geometry. One that
 * starts after now is tested too: over the point it is `upcoming`, and with an
 * area that cannot be read it is untestable with its start. One that starts
 * after now and ends at or before its own start has no readable validity. One
 * that has ended is ignored.
 *
 * `untestable` is ordered nearest first: an item untestable for its geometry
 * carries the distance and bearing of its nearest readable vertex; the rest
 * follow in feed order. Those that began after `calledAt` go after all of these:
 * the list of names has a limit, and one that began while the requests ran must
 * not take the place of one that was in effect before.
 */
export function evaluateSigmets(
  items: readonly SigmetAdvisory[],
  latitude: number,
  longitude: number,
  now: Date,
  calledAt: Date = now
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
  const justBegun: UntestableSigmet[] = [];
  const upcoming: Array<{ item: SigmetAdvisory; from: number }> = [];
  let currentCount = 0;

  for (const item of items) {
    if (!isRecord(item)) {
      untestable.push(sigmetName(item, 'validity'));
      continue;
    }
    const from = item.validTimeFrom;
    const to = item.validTimeTo;
    if (typeof from !== 'number' || !Number.isFinite(from) || typeof to !== 'number' || !Number.isFinite(to)) {
      const startsLater = typeof from === 'number' && Number.isFinite(from) && from * 1000 > nowMs;
      untestable.push({
        ...sigmetName(item, 'validity'),
        ...(startsLater ? { startsMs: from * 1000, hasUnreadableEnd: true as const } : {})
      });
      continue;
    }
    const isUpcoming = from * 1000 > nowMs;
    if (isUpcoming && to <= from) {
      untestable.push({ ...sigmetName(item, 'validity'), startsMs: from * 1000 });
      continue;
    }
    if (!isUpcoming && nowMs >= to * 1000) continue;
    if (!isUpcoming) currentCount++;

    const rings = readRings(item.coords);
    if (!rings.ok) {
      const nearest = rings.reason === 'geometry' ? nearestVertex(item.coords, latitude, longitude) : undefined;
      (!isUpcoming && from * 1000 > calledAt.getTime() ? justBegun : untestable).push({
        ...sigmetName(item, rings.reason, nearest),
        ...(isUpcoming ? { startsMs: from * 1000 } : {})
      });
      continue;
    }
    if (containsPoint(rings.rings, latitude, longitude)) {
      if (isUpcoming) upcoming.push({ item, from });
      else matches.push(item);
    }
  }

  untestable.sort(byNearest);
  untestable.push(...justBegun.sort(byNearest));
  upcoming.sort((a, b) => a.from - b.from);
  return {
    status: 'ok',
    matches,
    ...(upcoming.length > 0 ? { upcoming: upcoming.map(({ item }) => item) } : {}),
    currentCount,
    untestable
  };
}

/**
 * A failed pull. `Array.isArray` alone does not narrow a readonly array out
 * of the union, so the test is named once here.
 */
function isPullFailure(pull: GAirmetPull): pull is GAirmetPullFailure {
  return !Array.isArray(pull);
}

/** A `validTime` string as epoch ms, only when it names an instant on a real day (G162, G355). */
export function readValidTime(value: unknown): number | undefined {
  return zonedInstantMs(value);
}

/**
 * Which G-AIRMET areas contain the point, over the `fore` 0, 3 and 6 pulls,
 * by plan GD2. The pulls arrive **unflattened** (review claude-MAJOR-4): the
 * pull boundaries are evidence.
 *
 * 0. The cycle of an item is `validTime - forecastHour` hours. Items of more
 *    than one cycle, or any one pull holding more than one distinct
 *    `validTime`, mean the feed is changing cycles and no snapshot is
 *    complete: `cycle-change`, matches from the current **and** the next
 *    snapshot, each with its time.
 * 1. `T_cur` is the latest `validTime` at or before now; `T_next` the
 *    earliest after now.
 * 2. `T_cur` at most 3 h 15 min old → `ok`, matches at `T_cur`.
 * 3. No `T_cur` and `T_next` at most 3 h ahead → `next-snapshot`.
 * 4. Anything else → `stale`; nothing is listed.
 * 5. A result that would be `ok` or `next-snapshot` is `incomplete` instead
 *    when an empty pull sits beside a non-empty one, or when a dated item has
 *    no numeric `forecastHour` (its cycle, and so rule 0, cannot be read). It
 *    is tested like `cycle-change` and never reads as "none". A result that
 *    began as `next-snapshot` carries `beforeFirstSnapshot`, so the render
 *    can still say that no snapshot is valid yet: `answered` when an answered
 *    item is valid at the next snapshot, `unavailable` when none is.
 * 6. A failed pull (`GAirmetPullFailure`) is never empty. Rules 0-5 run over
 *    the pulls that answered. A failure makes an `ok` or `next-snapshot`
 *    result `incomplete` / `failed-pull` (that reason outranks `empty-pull`
 *    and `forecast-hour`), and an all-empty answer beside a failure is
 *    `incomplete` / `failed-pull`, not `empty-feed`. Every status carries
 *    `failedHours` when a pull failed. When the answered items name exactly
 *    one cycle, a failed hour's snapshot is placed at cycle + `forecastHour`
 *    hours and takes part in choosing `T_cur` and `T_next` (never the latest
 *    snapshot), so a failed pull that held the current snapshot gives
 *    `incomplete`, not `stale`. The placed instants are returned as
 *    `failedSnapshotMs`, so the render can name them, but only while the
 *    answered cycle is younger than 5 h 30 min
 *    (`GAIRMET_PLACEMENT_MAX_AGE_MS`): after that the answered hours may be
 *    cached copies of a cycle the feed has already replaced, and the failed
 *    request may have been for the new one. The placement still decides the
 *    status. When no instant was placed, or the cycle is that old, the field
 *    is absent and nothing is claimed.
 * 7. An item whose valid time has the right form but names a day or hour that
 *    does not exist takes no part in the arithmetic, but its pull must not look
 *    like one confirmed cycle: the current and the next snapshot are both
 *    tested, as in rule 0, and the result is `incomplete`, never `ok`,
 *    `next-snapshot` or `stale`. A `LINE` item counts here too. With no
 *    readable snapshot at all it stays `stale`.
 *
 * `LINE` items (freezing-level contours) are skipped and never untestable. An
 * item whose `validTime` is unreadable (carries no zone, or names a day that the
 * calendar does not have) cannot be placed in a snapshot, so it is untestable for validity. An item in a tested
 * snapshot with a geometry type that is neither `AREA` nor `LINE`, or with an
 * unreadable ring, is untestable. An item in any other snapshot is ignored.
 * There is no filtering by `issueTime`.
 */
export function evaluateGAirmets(
  pulls: ReadonlyArray<GAirmetPull>,
  latitude: number,
  longitude: number,
  now: Date
): GAirmetEvaluation {
  const answered: Array<readonly GAirmetAdvisory[]> = [];
  const failedHours: number[] = [];
  for (const pull of pulls) {
    if (isPullFailure(pull)) failedHours.push(pull.forecastHour);
    else answered.push(pull);
  }
  const failed = failedHours.length > 0;
  /** Rule 6: `failedHours` on every status, only when a pull failed. */
  const withFailures = (result: GAirmetEvaluation): GAirmetEvaluation => {
    if (failed) result.failedHours = failedHours;
    return result;
  };

  const items = answered.flat();
  if (items.length === 0) {
    if (failed) {
      return withFailures({
        status: 'incomplete',
        incompleteReason: 'failed-pull',
        matches: [],
        areaCount: 0,
        untestable: []
      });
    }
    return { status: 'empty-feed', matches: [], areaCount: 0, untestable: [] };
  }
  if (items.length > MAX_HAZARD_ITEMS) {
    return withFailures({ status: 'overflow', matches: [], areaCount: 0, untestable: [] });
  }

  const nowMs = now.getTime();
  const untestable: UntestableGAirmet[] = [];
  const timed: Array<{ item: GAirmetAdvisory; validMs: number }> = [];
  const cycles = new Set<number>();
  let pullHoldsTwoTimes = false;
  let missingForecastHour = false;
  let impossibleTime = false;
  const emptyPull = answered.some((pull) => pull.length === 0);
  let latestMs: number | undefined;
  let currentMs: number | undefined;
  let nextMs: number | undefined;

  for (const pull of answered) {
    const pullTimes = new Set<number>();
    for (const item of pull) {
      if (!isRecord(item)) {
        untestable.push(gairmetName(item, 'validity'));
        continue;
      }
      const validMs = readValidTime(item.validTime);
      if (validMs === undefined) {
        if (isImpossibleInstant(item.validTime)) impossibleTime = true;
        if (item.geometryType !== 'LINE') untestable.push(gairmetName(item, 'validity'));
        continue;
      }
      timed.push({ item, validMs });
      pullTimes.add(validMs);
      if (typeof item.forecastHour === 'number' && Number.isFinite(item.forecastHour)) {
        cycles.add(validMs - item.forecastHour * 3_600_000);
      } else {
        missingForecastHour = true;
      }
      if (latestMs === undefined || validMs > latestMs) latestMs = validMs;
      if (validMs <= nowMs) {
        if (currentMs === undefined || validMs > currentMs) currentMs = validMs;
      } else if (nextMs === undefined || validMs < nextMs) {
        nextMs = validMs;
      }
    }
    if (pullTimes.size > 1) pullHoldsTwoTimes = true;
  }

  // Rule 6: a failed hour's snapshot is placed from the one cycle the answered
  // items name, so a failure that held the current snapshot never reads as stale.
  const placed: number[] = [];
  let placedCycleMs: number | undefined;
  if (failed && cycles.size === 1) {
    const [cycleMs] = cycles;
    placedCycleMs = cycleMs;
    for (const hour of failedHours) {
      const failedMs = cycleMs + hour * 3_600_000;
      placed.push(failedMs);
      if (failedMs <= nowMs) {
        if (currentMs === undefined || failedMs > currentMs) currentMs = failedMs;
      } else if (nextMs === undefined || failedMs < nextMs) {
        nextMs = failedMs;
      }
    }
  }

  let status: GAirmetStatus;
  const tested = new Set<number>();
  let snapshotMs: number | undefined;
  let nextSnapshotMs: number | undefined;
  let incompleteReason: GAirmetIncompleteReason | undefined;

  /** Rule 0 and rule 5: test the current and the next snapshot. */
  const testBoth = (): void => {
    tested.clear();
    if (currentMs !== undefined) tested.add(currentMs);
    if (nextMs !== undefined) tested.add(nextMs);
    snapshotMs = currentMs ?? nextMs;
    nextSnapshotMs = currentMs !== undefined ? nextMs : undefined;
  };

  if (cycles.size > 1 || pullHoldsTwoTimes) {
    status = 'cycle-change';
    testBoth();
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

  let beganAsNextSnapshot = false;
  let notCurrentLatestMs: number | undefined;
  const isReadable = status === 'ok' || status === 'next-snapshot';
  if (
    (isReadable && (failed || emptyPull || missingForecastHour || impossibleTime)) ||
    (status === 'stale' && impossibleTime && latestMs !== undefined)
  ) {
    beganAsNextSnapshot = status === 'next-snapshot';
    if (status === 'stale') notCurrentLatestMs = latestMs;
    status = 'incomplete';
    incompleteReason = failed ? 'failed-pull' : emptyPull ? 'empty-pull' : impossibleTime ? 'impossible-time' : 'forecast-hour';
    testBoth();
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
  if (incompleteReason !== undefined) result.incompleteReason = incompleteReason;
  if (notCurrentLatestMs !== undefined) result.notCurrentLatestMs = notCurrentLatestMs;
  // The placed instants decided the status above; they are named only while
  // the answered cycle cannot yet have been superseded.
  const placementTrusted =
    placedCycleMs !== undefined && nowMs - placedCycleMs < GAIRMET_PLACEMENT_MAX_AGE_MS;
  if (beganAsNextSnapshot) {
    // With no current snapshot, `snapshotMs` is the next one (`testBoth`). An
    // `unavailable` one is a placed instant, so it is claimed only while the
    // placement is trusted.
    if (timed.some(({ validMs }) => validMs === snapshotMs)) {
      result.beforeFirstSnapshot = 'answered';
    } else if (placementTrusted) {
      result.beforeFirstSnapshot = 'unavailable';
    }
  }
  if (placed.length > 0 && placementTrusted) {
    result.failedSnapshotMs = placed;
  }
  return withFailures(result);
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
 * Whether the raw text puts the tops above `top` (`TOP ABV FL490`). The feed's `top` is then 49000, the
 * same as for `TOP FL490`, so only the text tells that the hazard goes higher. A text can name several levels,
 * and a line break can stand anywhere in it; one level that is the feed's `top` is enough.
 */
function isTopAbove(top: number, raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  return [...raw.matchAll(/\bTOPS?\s+ABV\s+FL\s*(\d{3})\b/g)].some(([, level]) => Number(level) * 100 === top);
}

/**
 * A SIGMET's altitude band from `base`/`top` (feet). Both set →
 * `<base>–<top>`; base only → `at or above <base>`; top only →
 * `up to <top>`; neither → `undefined` (no altitude line). Where the raw
 * text has the tops above that level, the band says so and gives no upper limit.
 */
export function formatSigmetAltitude(
  advisory: Pick<SigmetAdvisory, 'base' | 'top' | 'rawSigmet'>
): string | undefined {
  const base = sigmetFeet(advisory.base);
  const top = sigmetFeet(advisory.top);
  if (top !== undefined && isTopAbove(advisory.top as number, advisory.rawSigmet)) {
    return base === undefined ? `tops above ${top}` : `${base} to above ${top}`;
  }
  return altitudeCells(base, top);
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

/**
 * `FZL` as text, with its own bounds from `fzlbase`/`fzltop` written with
 * words, not a dash, so it nests inside a band without two dashes reading as
 * one range (review claude-MINOR-4).
 */
function freezingLevel(advisory: Pick<GAirmetAdvisory, 'fzlbase' | 'fzltop'>): string {
  const low = gairmetToken(advisory.fzlbase);
  const high = gairmetToken(advisory.fzltop);
  let bounds: string;
  if (low !== undefined && high !== undefined) bounds = `${low} to ${high}`;
  else if (low !== undefined) bounds = `at or above ${low}`;
  else if (high !== undefined) bounds = `up to ${high}`;
  else bounds = 'bounds unavailable';
  return `the freezing level (${bounds})`;
}

function isFreezingLevelToken(value: unknown): boolean {
  return typeof value === 'string' && value.trim() === 'FZL';
}

function gairmetLevel(
  value: unknown,
  advisory: Pick<GAirmetAdvisory, 'fzlbase' | 'fzltop'>
): string | undefined {
  if (isFreezingLevelToken(value)) return freezingLevel(advisory);
  return gairmetToken(value);
}

/** The G-AIRMET hazards whose area is drawn at one freezing level, given in `level`. */
const FREEZING_LEVEL_HAZARDS: ReadonlySet<string> = new Set(['FZLVL', 'M_FZLVL']);

/**
 * A G-AIRMET's altitude band from `base`/`top` (strings): `SFC` → surface,
 * `FZL` → the freezing level with its own bounds, digits → hundreds of feet,
 * anything else verbatim; then the same four cells as a SIGMET. A band with
 * a freezing-level end reads `from <base> up to <top>`, never `<base>–<top>`.
 *
 * A `FZLVL` or `M_FZLVL` area with neither `base` nor `top` carries its height
 * in `level` (measured: `SFC` with `base` and `top` null), and renders as
 * `freezing level at <level>`.
 */
export function formatGAirmetAltitude(
  advisory: Pick<GAirmetAdvisory, 'base' | 'top' | 'fzlbase' | 'fzltop' | 'hazard' | 'level'>
): string | undefined {
  const base = gairmetLevel(advisory.base, advisory);
  const top = gairmetLevel(advisory.top, advisory);
  if (base !== undefined && top !== undefined && (isFreezingLevelToken(advisory.base) || isFreezingLevelToken(advisory.top))) {
    return `from ${base === 'surface' ? 'the surface' : base} up to ${top}`;
  }
  const band = altitudeCells(base, top);
  if (band !== undefined) return band;

  if (typeof advisory.hazard === 'string' && FREEZING_LEVEL_HAZARDS.has(advisory.hazard.trim())) {
    const level = gairmetToken(advisory.level);
    if (level !== undefined) return `freezing level at ${level === 'surface' ? 'the surface' : level}`;
  }
  return undefined;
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
