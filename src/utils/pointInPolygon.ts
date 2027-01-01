/**
 * Point-in-polygon geometry for CAP (Common Alerting Protocol) alert areas.
 *
 * Pure, zero-I/O module — no imports beyond types (design pattern 6 in
 * CLAUDE.md: service fetches -> pure util computes -> handler renders).
 *
 * Coordinate order: ring points are `[lat, lon]` pairs, matching CAP's
 * `<polygon>` coordinate order. Do not swap to lon/lat.
 *
 * **Antimeridian.** A ring may cross +/-180 degrees longitude in the
 * sign-flip form (one ring holding both 179 and -179), as a New Zealand or
 * Pacific alert polygon can. `pointInAnyRingAcrossAntimeridian` handles it,
 * and `distanceToRingAcrossAntimeridianKm` the distance beside one;
 * `pointInRing` and `pointInAnyRing` do not, and their other callers (JMA,
 * SPC, NHC, fire perimeters) keep them unchanged.
 *
 * **Revisit trigger:** a ring that encloses a pole. No function here handles
 * one.
 */

/**
 * One polygon ring: an ordered list of `[lat, lon]` pairs.
 *
 * Declared `readonly` throughout so a caller may pass a frozen or generated
 * constant (e.g. `src/data/jmaAreas.ts`) without copying it. Nothing in this
 * module writes to a ring, so this is a type-level widening only — a mutable
 * `Array<[number, number]>` still satisfies it, and every existing caller is
 * unchanged.
 */
export type Ring = ReadonlyArray<readonly [number, number]>;

/**
 * Determine whether a point lies exactly on the closed segment [a, b],
 * inclusive of both endpoints (vertices).
 *
 * Boundary membership is decided explicitly here (collinearity via cross
 * product, then a segment bounding-box check) rather than left to whatever
 * the ray-casting loop happens to do with exact floating-point equality
 * (design decision D4: no tolerance band beyond float equality — boundary
 * points must be deterministic).
 */
function isOnSegment(
  lat: number,
  lon: number,
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): boolean {
  const cross = (lon2 - lon1) * (lat - lat1) - (lat2 - lat1) * (lon - lon1);
  if (cross !== 0) {
    return false;
  }

  const minLat = Math.min(lat1, lat2);
  const maxLat = Math.max(lat1, lat2);
  const minLon = Math.min(lon1, lon2);
  const maxLon = Math.max(lon1, lon2);

  return lat >= minLat && lat <= maxLat && lon >= minLon && lon <= maxLon;
}

/**
 * Count of distinct `[lat, lon]` points in a ring, used to detect degenerate
 * rings (fewer than 3 distinct vertices can never enclose an area).
 */
function distinctPointCount(ring: Ring): number {
  const seen = new Set<string>();
  for (const point of ring) {
    seen.add(`${point[0]},${point[1]}`);
  }
  return seen.size;
}

/**
 * Test whether `(lat, lon)` lies inside (or exactly on the boundary of) a
 * single polygon ring.
 *
 * Algorithm: a cheap bounding-box rejection first, then an explicit
 * on-edge/on-vertex check (boundary points always count as inside), then
 * even-odd ray casting for the strict-interior case. The ray-casting
 * crossing test compares longitude against the test longitude, so an edge
 * with two consecutive points sharing a longitude (a vertical edge) is
 * always excluded from the intersect branch and never divides by zero —
 * this is the classic double-count/divide-by-zero trap for a naive
 * ray-casting implementation.
 *
 * A degenerate ring (fewer than 3 distinct points) returns `false`, as does
 * a `NaN` coordinate (every comparison against `NaN` is false), so malformed
 * geometry never throws. There is deliberately **no blanket `try/catch`**:
 * this is a matching predicate on safety data, and silently answering "not
 * inside" on an unexpected fault would drop a warning that does cover the
 * point — the fabricated-all-clear direction the project's contract posture
 * forbids. Malformed input is handled by the explicit guards above; a genuine
 * defect should surface loudly.
 */
export function pointInRing(lat: number, lon: number, ring: Ring): boolean {
  if (!ring || ring.length === 0) {
    return false;
  }
  if (distinctPointCount(ring) < 3) {
    return false;
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const [pointLat, pointLon] of ring) {
    if (pointLat < minLat) minLat = pointLat;
    if (pointLat > maxLat) maxLat = pointLat;
    if (pointLon < minLon) minLon = pointLon;
    if (pointLon > maxLon) maxLon = pointLon;
  }
  if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) {
    return false;
  }

  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const [lat1, lon1] = ring[i];
    const [lat2, lon2] = ring[(i + 1) % n];
    if (isOnSegment(lat, lon, lat1, lon1, lat2, lon2)) {
      return true;
    }
  }

  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [latI, lonI] = ring[i];
    const [latJ, lonJ] = ring[j];
    const intersect =
      lonI > lon !== lonJ > lon &&
      lat < ((latJ - latI) * (lon - lonI)) / (lonJ - lonI) + latI;
    if (intersect) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Test whether `(lat, lon)` lies inside (or on the boundary of) any of the
 * given rings — used for a CAP `<area>` with multiple `<polygon>` elements.
 *
 * `rings` empty returns `false`. Never throws.
 */
export function pointInAnyRing(lat: number, lon: number, rings: readonly Ring[]): boolean {
  if (!rings || rings.length === 0) {
    return false;
  }
  for (const ring of rings) {
    if (pointInRing(lat, lon, ring)) {
      return true;
    }
  }
  return false;
}

/**
 * `pointInAnyRing`, made safe for rings that cross the antimeridian — the
 * national CAP match (`alertsHandler.ts`).
 *
 * The rule is copied from `aviationHazards.ts` (plan GD3), not imported, so
 * the CAP path does not depend on an aviation module. For each ring:
 *
 * - Longitude span <= 180 degrees: `pointInRing` at `lon`, exactly as
 *   `pointInAnyRing` does. At exactly +/-180 the same point has two
 *   spellings, so the opposite sign is also tried against the same ring: a
 *   ring closing on +180 contains the point the caller spelled -180, and the
 *   reverse. No other longitude gets a second probe.
 * - Span > 180 degrees: the sign-flip form. An unwrapped copy adds 360 to
 *   each negative longitude, and the point is tested at `lon` and
 *   `lon + 360`. The stored ring is never written: the document cache holds
 *   it, and the next refresh must see it as published.
 *
 * Rings come from `parseCapPolygon`, which refuses a longitude outside
 * +/-180, so an unwrapped ring lies inside [0, 360) and `lon - 360` (at most
 * -180) can never fall inside it. Unlike the aviation rule, no `lon - 360`
 * probe is made.
 *
 * `rings` empty returns `false`. Never throws.
 */
export function pointInAnyRingAcrossAntimeridian(
  lat: number,
  lon: number,
  rings: readonly Ring[]
): boolean {
  if (!rings || rings.length === 0) {
    return false;
  }
  for (const ring of rings) {
    if (!ring || ring.length === 0) {
      continue;
    }
    let minLon = Infinity;
    let maxLon = -Infinity;
    for (const [, pointLon] of ring) {
      if (pointLon < minLon) minLon = pointLon;
      if (pointLon > maxLon) maxLon = pointLon;
    }
    if (maxLon - minLon <= 180) {
      if (pointInRing(lat, lon, ring)) {
        return true;
      }
      if ((lon === 180 || lon === -180) && pointInRing(lat, -lon, ring)) {
        return true;
      }
      continue;
    }
    const unwrapped: Ring = ring.map(
      ([pointLat, pointLon]) => [pointLat, pointLon < 0 ? pointLon + 360 : pointLon] as const
    );
    if (pointInRing(lat, lon, unwrapped) || pointInRing(lat, lon + 360, unwrapped)) {
      return true;
    }
  }
  return false;
}

/** Kilometres in one degree of latitude, on a sphere of radius 6,371 km. */
export const KM_PER_DEGREE = 111.195;

/** Distance from a point to the nearest edge of a ring, on a plane local to the point. */
export function distanceToRingKm(latitude: number, longitude: number, ring: Ring): number {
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
 * `distanceToRingKm`, made safe near +/-180 degrees longitude — the 5 km margin of the national CAP match.
 *
 * - A ring in the sign-flip form (span over 180 degrees) is measured on the same unwrapped copy as in
 *   `pointInAnyRingAcrossAntimeridian`: its raw edges would run right around the world.
 * - The point is asked at its own longitude and 360 degrees on, towards the far side of the line, because a ring
 *   beside it can have longitudes of the other sign. The plain distance is always one of the two, so for a ring that
 *   does not cross the line the result is never above `distanceToRingKm`.
 *
 * The stored ring is never written.
 */
export function distanceToRingAcrossAntimeridianKm(latitude: number, longitude: number, ring: Ring): number {
  let west = Infinity;
  let east = -Infinity;
  for (const [, pointLon] of ring) {
    if (pointLon < west) west = pointLon;
    if (pointLon > east) east = pointLon;
  }
  const crosses = east - west > 180;
  const edges: Ring = crosses
    ? ring.map(([pointLat, pointLon]) => [pointLat, pointLon < 0 ? pointLon + 360 : pointLon] as const)
    : ring;
  // An unwrapped ring lies in [0, 360), so only a longitude further east can be beside it.
  const shifted = crosses || longitude < 0 ? longitude + 360 : longitude - 360;
  return Math.min(distanceToRingKm(latitude, longitude, edges), distanceToRingKm(latitude, shifted, edges));
}
