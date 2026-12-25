/**
 * Distance from a point to a wildfire perimeter (NIFC / ArcGIS polygon rings).
 *
 * Returns exactly 0 when the point is inside the polygon, otherwise the
 * great-circle distance in km to the nearest point on any ring edge, or `null`
 * when the geometry carries no usable vertex.
 *
 * Input order: ArcGIS sends each vertex as `[lon, lat]` (WGS84). This is the
 * opposite of `pointInPolygon.ts`, which takes `[lat, lon]` and ORs over rings
 * (a point in a hole still counts as inside any other ring). Neither fits here:
 * a hole must read as outside, so inside is even-odd parity summed over all
 * rings, and that is why `pointInPolygon.ts` is not reused.
 *
 * Pure, zero I/O, no logging. No vertex cap: a trimmed ring set used for
 * "is it inside" would fabricate distance (GOTCHAS G8).
 *
 * The 180 deg line: a ring wholly on the other side of it from the query point
 * is moved by 360 deg as a whole, so its edges are measured the short way round.
 * Each ring is moved on its own, so an outline split at 180 deg into one ring per
 * side is measured correctly.
 *
 * Precondition: no single ring has vertices on both sides of 180 deg (a sign
 * flip inside the ring). NIFC covers the US, PR, USVI and Guam; only the western
 * Aleutians cross 180 deg. Revisit trigger: a WFIGS perimeter with such a ring.
 *
 * An edge is a straight line in longitude and latitude, the same line that the
 * inside test uses. Its nearest point is the one with the smallest haversine
 * distance. The foot in a flat projection is only the start of the search: for a long
 * edge far away it lies beside the nearest point, so its distance is too long (up to
 * 1.5 km for a 33 km edge at 500 km). The result is never longer than that distance.
 */
import { calculateDistance } from './distance.js';

/** Golden-section steps per edge. 40 gives the minimum to about 3e-9 km on a 100 km edge. */
const SEARCH_STEPS = 40;
const GOLDEN = (Math.sqrt(5) - 1) / 2;

/**
 * Km per degree, for an upper bound of an edge's length. Rounded up from 111.195, and
 * used for longitude with no cosine, so the bound is never below the true length.
 */
const KM_PER_DEGREE_UPPER = 111.2;

/** Half the circumference on `calculateDistance`'s sphere: the distance to the opposite point. */
const OPPOSITE_POINT_KM = Math.PI * 6371;

type Vertex = readonly [lon: number, lat: number];

/**
 * `calculateDistance`, always a number. It is one for every finite position; this is a second
 * guard, because a NaN in a `Math.min` would hide every nearer edge of the fire.
 */
function kmBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const km = calculateDistance(lat1, lon1, lat2, lon2);
  return Number.isNaN(km) ? OPPOSITE_POINT_KM : km;
}

function toVertex(raw: unknown): Vertex | null {
  if (!Array.isArray(raw)) return null;
  const lon: unknown = raw[0];
  const lat: unknown = raw[1];
  if (typeof lon !== 'number' || typeof lat !== 'number') return null;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) return null;
  return [lon, lat];
}

function usableRing(raw: unknown): Vertex[] | null {
  if (!Array.isArray(raw)) return null;
  const out: Vertex[] = [];
  for (const v of raw) {
    const vertex = toVertex(v);
    if (vertex) out.push(vertex);
  }
  return out;
}

/**
 * The ring on the query point's side of 180 deg. The first vertex decides for the
 * whole ring: moving vertices one by one could cut a ring at the far side of the
 * earth. A ring that needs no move is returned as it is, with no arithmetic. A
 * moved longitude can be past +/-180, which `calculateDistance` accepts.
 */
function nearSideRing(ring: Vertex[], longitude: number): Vertex[] {
  const first = ring[0];
  if (!first) return ring;
  const difference = first[0] - longitude;
  if (difference > 180) return ring.map(([lon, lat]): Vertex => [lon - 360, lat]);
  if (difference < -180) return ring.map(([lon, lat]): Vertex => [lon + 360, lat]);
  return ring;
}

/**
 * Distance in km from the query point to the edge a-b.
 *
 * Starts at the foot in a flat projection centred on the query point, then searches
 * along the edge for the smallest haversine distance. The result is never longer than
 * the distance to the flat foot. When no point of the edge can be nearer than `best`,
 * the search is skipped and the flat foot's distance is returned.
 */
function edgeDistanceKm(
  latitude: number,
  longitude: number,
  cosLat: number,
  a: Vertex,
  b: Vertex,
  best: number
): number {
  const toVertexKm = (v: Vertex): number => kmBetween(latitude, longitude, v[1], v[0]);
  const at = (t: number): number =>
    kmBetween(latitude, longitude, a[1] + t * (b[1] - a[1]), a[0] + t * (b[0] - a[0]));

  const ax = (a[0] - longitude) * cosLat;
  const ay = a[1] - latitude;
  const bx = (b[0] - longitude) * cosLat;
  const by = b[1] - latitude;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return toVertexKm(a);

  const t = -(ax * dx + ay * dy) / lenSq;
  const foot = t <= 0 ? toVertexKm(a) : t >= 1 ? toVertexKm(b) : at(t);

  // Every point of the edge is within the edge's length of the foot.
  const lengthBound = KM_PER_DEGREE_UPPER * Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (foot - lengthBound >= best) return foot;

  let low = 0;
  let high = 1;
  let t1 = high - GOLDEN * (high - low);
  let t2 = low + GOLDEN * (high - low);
  let d1 = at(t1);
  let d2 = at(t2);
  for (let step = 0; step < SEARCH_STEPS; step++) {
    if (d1 < d2) {
      high = t2;
      t2 = t1;
      d2 = d1;
      t1 = high - GOLDEN * (high - low);
      d1 = at(t1);
    } else {
      low = t1;
      t1 = t2;
      d1 = d2;
      t2 = low + GOLDEN * (high - low);
      d2 = at(t2);
    }
  }
  // The search never reaches the ends exactly, and the flat foot can clamp to the wrong one.
  return Math.min(foot, d1, d2, toVertexKm(a), toVertexKm(b));
}

export function distanceToPerimeterKm(
  latitude: number,
  longitude: number,
  rings: unknown
): number | null {
  if (!Array.isArray(rings)) return null;

  const usable: Vertex[][] = [];
  for (const raw of rings) {
    const ring = usableRing(raw);
    if (ring && ring.length > 0) usable.push(nearSideRing(ring, longitude));
  }
  if (usable.length === 0) return null;

  // Inside: even-odd crossing parity over every ring with 3+ usable vertices.
  let crossings = 0;
  for (const ring of usable) {
    if (ring.length < 3) continue;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i] as Vertex;
      const [xj, yj] = ring[j] as Vertex;
      if (yi > latitude !== yj > latitude) {
        const xCross = ((xj - xi) * (latitude - yi)) / (yj - yi) + xi;
        if (longitude < xCross) crossings++;
      }
    }
  }
  if (crossings % 2 === 1) return 0;

  const cosLat = Math.cos((latitude * Math.PI) / 180);
  // Runs across all rings, so an edge that cannot beat any of them is not searched.
  let best = Infinity;
  for (const ring of usable) {
    if (ring.length === 1) {
      const v = ring[0] as Vertex;
      best = Math.min(best, kmBetween(latitude, longitude, v[1], v[0]));
      continue;
    }
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      best = Math.min(
        best,
        edgeDistanceKm(latitude, longitude, cosLat, ring[j] as Vertex, ring[i] as Vertex, best)
      );
    }
  }
  return best;
}
