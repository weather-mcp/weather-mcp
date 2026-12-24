/**
 * The builder behind scripts/generate-eccc-zones.mjs (pure, I/O-free: no file, no clock).
 *
 * It turns Environment Canada's public forecast zones into simplified outlines. It throws, and
 * nothing is written, when the collection is not whole: a zone that is lost here would make
 * `get_alerts` say that no zone reaches a place that has one.
 *
 * COORDINATE ORDER. GeoJSON is `[lon, lat]`. Everything after `readOutlines` is `[lat, lon]`, the
 * order that `pointInRing` in src/utils/pointInPolygon.ts takes.
 *
 * Holes are left out on purpose. A point in a hole then counts as inside, and keeps its usual answer.
 */

/** Simplification tolerance in kilometres. */
export const TOLERANCE_KM = 1;

/** An outline stays when its northernmost point is here or further north. */
export const NORTH_OF = 49.8;

/** Output coordinates are whole hundredths of a degree (about 1.1 km). */
const COORD_SCALE = 100;

const KM_PER_DEGREE = 111.195;

/** The own check: each source corner from this latitude on lies in the table or this near to it. */
const CHECK_FROM_LATITUDE = 50;
const CHECK_KM = 2;

/** The collection held 419 zones on 2026-12-24. */
const DEFAULT_MINIMUM_ZONES = 400;

const keyOf = (point) => `${point[0]},${point[1]}`;

/** Distance in kilometres from point `p` to the segment `a`-`b`, on a plane local to `p`. */
function segmentDistanceKm(p, a, b) {
  const lonScale = Math.cos((p[0] * Math.PI) / 180);
  const ax = (a[1] - p[1]) * lonScale;
  const ay = a[0] - p[0];
  const dx = (b[1] - p[1]) * lonScale - ax;
  const dy = b[0] - p[0] - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared));
  return Math.hypot(ax + t * dx, ay + t * dy) * KM_PER_DEGREE;
}

/** Refuse a page that is not the whole collection, or that repeats a zone. */
function assertWhole(collection, minimumZones) {
  if (collection?.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
    throw new Error('The answer is not a GeoJSON FeatureCollection');
  }
  const { features, numberMatched, numberReturned, links } = collection;
  if (!Number.isInteger(numberMatched) || numberMatched < minimumZones) {
    throw new Error(`numberMatched is ${numberMatched}, expected at least ${minimumZones}`);
  }
  if (!Number.isInteger(numberReturned) || numberReturned < 0 || numberReturned > features.length) {
    throw new Error(`numberReturned is ${numberReturned}, but the page holds ${features.length} zones`);
  }
  if (features.length < numberMatched) {
    throw new Error(`The page holds ${features.length} zones of ${numberMatched}`);
  }
  if (Array.isArray(links) && links.some((link) => link?.rel === 'next')) {
    throw new Error('The answer has a next page');
  }
  const ids = new Set();
  features.forEach((feature, i) => {
    const id = feature?.id;
    if ((typeof id !== 'string' && typeof id !== 'number') || id === '') throw new Error(`Feature ${i} has no id`);
    if (ids.has(id)) throw new Error(`Zone ${id} is listed twice`);
    ids.add(id);
  });
}

/** The one `version` that every zone carries. */
function readVersion(features) {
  const versions = new Set(features.map((feature) => feature.properties?.version));
  const [version] = versions;
  if (versions.size !== 1 || typeof version !== 'string' || version === '') {
    throw new Error(`Expected one version, found: ${[...versions].join(', ')}`);
  }
  return version;
}

/** The outer rings of one zone, open, as `[lat, lon]`. */
function readOutlines(feature) {
  const geometry = feature.geometry;
  let polygons;
  if (geometry?.type === 'Polygon') polygons = [geometry.coordinates];
  else if (geometry?.type === 'MultiPolygon') polygons = geometry.coordinates;
  if (!Array.isArray(polygons) || polygons.length === 0) throw new Error(`Zone ${feature.id} has no polygon`);

  return polygons.map((rings) => {
    const outer = rings?.[0];
    if (!Array.isArray(outer) || outer.length < 4) throw new Error(`Zone ${feature.id} has no polygon`);
    const points = outer.map((pair) => {
      const [lon, lat] = Array.isArray(pair) ? pair : [];
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        throw new Error(`Zone ${feature.id} has a coordinate that is not a number`);
      }
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        throw new Error(`Zone ${feature.id} has a coordinate out of range: ${lon}, ${lat}`);
      }
      return [lat, lon];
    });
    if (keyOf(points[0]) === keyOf(points[points.length - 1])) points.pop();
    // The source ring only: a real zone that the grid makes one point must stay.
    if (new Set(points.map(keyOf)).size < 3) throw new Error(`Zone ${feature.id} has fewer than three different points`);
    return points;
  });
}

/** Douglas-Peucker on an open line. Both ends are kept. */
function simplifyLine(line, toleranceKm) {
  const keep = new Uint8Array(line.length);
  keep[0] = 1;
  keep[line.length - 1] = 1;
  const stack = [[0, line.length - 1]];
  while (stack.length > 0) {
    const [from, to] = stack.pop();
    let farthest = -1;
    let distance = 0;
    for (let k = from + 1; k < to; k++) {
      const d = segmentDistanceKm(line[k], line[from], line[to]);
      if (d > distance) {
        distance = d;
        farthest = k;
      }
    }
    if (distance > toleranceKm) {
      keep[farthest] = 1;
      stack.push([from, farthest], [farthest, to]);
    }
  }
  return line.filter((_, i) => keep[i]);
}

/** Simplify in two halves of the ring, then round. The result can have one or two points; it stays. */
function simplifyOutline(ring, toleranceKm) {
  const closed = [...ring, ring[0]];
  const half = Math.floor(closed.length / 2);
  const kept = [
    ...simplifyLine(closed.slice(0, half + 1), toleranceKm).slice(0, -1),
    ...simplifyLine(closed.slice(half), toleranceKm),
  ];
  const out = [];
  for (const [lat, lon] of kept) {
    const point = [Math.round(lat * COORD_SCALE), Math.round(lon * COORD_SCALE)];
    if (out.length === 0 || keyOf(out[out.length - 1]) !== keyOf(point)) out.push(point);
  }
  while (out.length > 1 && keyOf(out[0]) === keyOf(out[out.length - 1])) out.pop();
  return out;
}

/** A flat list: the first latitude and longitude, then each point's difference from the last one. */
function encodeRing(ring) {
  const out = [];
  let lat = 0;
  let lon = 0;
  for (const [nextLat, nextLon] of ring) {
    out.push(nextLat - lat, nextLon - lon);
    lat = nextLat;
    lon = nextLon;
  }
  return out;
}

function isInside([lat, lon], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [latI, lonI] = ring[i];
    const [latJ, lonJ] = ring[j];
    if (lonI > lon !== lonJ > lon && lat < ((latJ - latI) * (lon - lonI)) / (lonJ - lonI) + latI) inside = !inside;
  }
  return inside;
}

/** The largest distance from a source corner of the checked latitudes to its own finished outline. */
function largestErrorKm(source, finished) {
  const ring = finished.map(([lat, lon]) => [lat / COORD_SCALE, lon / COORD_SCALE]);
  let largest = 0;
  for (const corner of source) {
    if (corner[0] < CHECK_FROM_LATITUDE || isInside(corner, ring)) continue;
    let nearest = Infinity;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      nearest = Math.min(nearest, segmentDistanceKm(corner, ring[j], ring[i]));
    }
    largest = Math.max(largest, nearest);
  }
  return largest;
}

/**
 * Check, simplify and encode. Returns the values of src/data/ecccForecastZones.ts, or throws.
 *
 * `options` exists for tests, which use a few small squares. The generator passes none.
 */
export function buildEcccForecastZones(collection, options = {}) {
  const toleranceKm = options.toleranceKm ?? TOLERANCE_KM;
  assertWhole(collection, options.minimumZones ?? DEFAULT_MINIMUM_ZONES);
  const version = readVersion(collection.features);

  const outlines = [];
  let points = 0;
  let errorKm = 0;
  for (const feature of collection.features) {
    for (const source of readOutlines(feature)) {
      if (!source.some(([lat]) => lat >= NORTH_OF)) continue;
      const finished = simplifyOutline(source, toleranceKm);
      const error = largestErrorKm(source, finished);
      if (error > CHECK_KM) throw new Error(`Zone ${feature.id} is ${error.toFixed(2)} km from its simplified outline`);
      errorKm = Math.max(errorKm, error);
      points += finished.length;
      outlines.push(encodeRing(finished));
    }
  }
  if (outlines.length === 0) throw new Error(`No zone reaches ${NORTH_OF} degrees north`);
  return { version, outlines, points, errorKm };
}
