/**
 * Geohash utilities for lightning strike location filtering
 */

import * as geohash from '../vendor/ngeohash.js';
import { EARTH_RADIUS_KM } from './distance.js';
import { logger } from './logger.js';

/**
 * Bounding box for geographic area
 *
 * Latitude is clamped to [-90, 90]. Longitude is an interval on the unwrapped line and is
 * never clamped: `minLon < -180` or `maxLon > 180` means the box crosses the antimeridian.
 * The interval is never wider than 360°.
 */
export interface BoundingBox {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

/**
 * True when `lon` lies in the box's longitude interval, read on the unwrapped line:
 * a box that crosses ±180° admits a longitude that lands inside it after a ±360° shift.
 */
export function lonInBox(lon: number, box: BoundingBox): boolean {
  return (lon >= box.minLon && lon <= box.maxLon)
    || (lon + 360 >= box.minLon && lon + 360 <= box.maxLon)
    || (lon - 360 >= box.minLon && lon - 360 <= box.maxLon);
}

/**
 * Calculate bounding box around a point given a radius in kilometers
 *
 * The longitude interval is `lon ± lonDelta` on the unwrapped line, so a box near ±180°
 * extends past it (see `BoundingBox`). The half-width is capped at 180°: toward the poles
 * `cos(lat) → 0` and `lonDelta` grows without bound, and a 360°-wide interval is already the
 * full circle.
 * @param lat Latitude
 * @param lon Longitude
 * @param radiusKm Radius in kilometers
 * @returns Bounding box
 */
export function calculateBoundingBox(lat: number, lon: number, radiusKm: number): BoundingBox {
  // Earth's circumference at equator: ~40,000 km
  const latDelta = (radiusKm * 360) / 40000;
  const lonDelta = latDelta / Math.cos((lat * Math.PI) / 180);
  const d = Math.min(180, lonDelta);

  return {
    minLat: Math.max(-90, lat - latDelta),
    minLon: lon - d,
    maxLat: Math.min(90, lat + latDelta),
    maxLon: lon + d
  };
}

/**
 * Get all geohash neighbors for a given geohash
 * @param hash Geohash string
 * @returns Array of neighbor geohashes (up to 8 neighbors)
 */
export function getGeohashNeighbors(hash: string): string[] {
  const neighbors: string[] = [];

  try {
    // Get all 8 neighbors (N, S, E, W, NE, NW, SE, SW)
    neighbors.push(geohash.neighbor(hash, [0, 1]));  // N
    neighbors.push(geohash.neighbor(hash, [0, -1])); // S
    neighbors.push(geohash.neighbor(hash, [1, 0]));  // E
    neighbors.push(geohash.neighbor(hash, [-1, 0])); // W
    neighbors.push(geohash.neighbor(hash, [1, 1]));  // NE
    neighbors.push(geohash.neighbor(hash, [-1, 1])); // NW
    neighbors.push(geohash.neighbor(hash, [1, -1])); // SE
    neighbors.push(geohash.neighbor(hash, [-1, -1])); // SW
  } catch {
    // Defensive guard only: the vendored neighbor clamps latitude, wraps longitude
    // across the antimeridian and does not throw
  }

  return neighbors;
}

const RADIANS_PER_DEGREE = Math.PI / 180;
const FINEST_PRECISION = 12;
/** The most tiles `computeGeohashTiles` returns; it bounds memory for a wide radius at a fine precision. */
const MAX_COMPUTED_TILES = 10000;

/**
 * The widest longitude half-width, in degrees, of a circle inside one latitude band, or null
 * when the circle does not reach the band. The angular radius and the result are rounded
 * outwards, so that a point on the circle's edge is never lost.
 */
function halfWidthInBand(
  lat: number,
  radiusKm: number,
  bandMinLat: number,
  bandMaxLat: number
): number | null {
  const radius = (radiusKm / EARTH_RADIUS_KM) * (1 + 1e-9) + 1e-9;
  const centre = lat * RADIANS_PER_DEGREE;
  const lowest = Math.max(bandMinLat * RADIANS_PER_DEGREE, centre - radius);
  const highest = Math.min(bandMaxLat * RADIANS_PER_DEGREE, centre + radius);
  if (lowest > highest) {
    return null;
  }

  // A circle is widest poleward of its centre, at asin(sin(centre) / cos(radius)). When it
  // holds a pole there is no such latitude, and it widens all the way to that pole.
  const sinWidest = Math.sin(centre) / Math.cos(radius);
  let widest: number;
  if (Math.abs(sinWidest) >= 1) {
    widest = sinWidest > 0 ? highest : lowest;
  } else {
    widest = Math.min(highest, Math.max(lowest, Math.asin(sinWidest)));
  }

  const cosProduct = Math.cos(widest) * Math.cos(centre);
  if (cosProduct < 1e-12) {
    return 180; // At a pole every longitude is in reach
  }
  const cosHalfWidth = (Math.cos(radius) - Math.sin(widest) * Math.sin(centre)) / cosProduct;
  if (cosHalfWidth <= -1) {
    return 180;
  }
  if (cosHalfWidth >= 1) {
    return 0;
  }
  return Math.acos(cosHalfWidth) / RADIANS_PER_DEGREE + 1e-9;
}

/**
 * List every geohash tile that overlaps a circle, or stop at `limit` tiles and say so.
 * `complete: false` means the set does not cover the circle.
 */
function listCircleTiles(
  lat: number,
  lon: number,
  radiusKm: number,
  precision: number,
  limit: number
): { tiles: Set<string>; complete: boolean } {
  // A geohash interleaves its bits, longitude first, so an odd total gives longitude one more
  const columns = 2 ** Math.ceil((5 * precision) / 2);
  const rows = 2 ** Math.floor((5 * precision) / 2);
  const tileWidth = 360 / columns;
  const tileHeight = 180 / rows;

  // A latitude outside the globe would give no tile, and so a query that listens to nothing
  const centreLat = Math.min(90, Math.max(-90, lat));
  const latReach = radiusKm / EARTH_RADIUS_KM / RADIANS_PER_DEGREE + 1e-6;
  const firstRow = Math.max(0, Math.floor((centreLat - latReach + 90) / tileHeight));
  const lastRow = Math.min(rows - 1, Math.floor((centreLat + latReach + 90) / tileHeight));

  const tiles = new Set<string>();
  for (let row = firstRow; row <= lastRow; row++) {
    const rowMinLat = -90 + row * tileHeight;
    const halfWidth = halfWidthInBand(centreLat, radiusKm, rowMinLat, rowMinLat + tileHeight);
    if (halfWidth === null) {
      continue;
    }
    const firstColumn = Math.floor((lon - halfWidth + 180) / tileWidth);
    const lastColumn = Math.floor((lon + halfWidth + 180) / tileWidth);
    const columnCount = Math.min(columns, lastColumn - firstColumn + 1);

    for (let i = 0; i < columnCount; i++) {
      if (tiles.size >= limit) {
        return { tiles, complete: false };
      }
      // Modulo the column count, so a circle that crosses ±180° continues on the far side
      const column = (((firstColumn + i) % columns) + columns) % columns;
      tiles.add(geohash.encode(
        rowMinLat + tileHeight / 2,
        -180 + (column + 0.5) * tileWidth,
        precision
      ));
    }
  }

  return { tiles, complete: true };
}

/**
 * Compute every geohash tile that overlaps a circular search area, on both sides of the
 * antimeridian when the circle crosses it. The set is cut at 10,000 tiles, with a warning; a
 * cut set does not cover the circle.
 * @param lat Center latitude
 * @param lon Center longitude
 * @param radiusKm Search radius in kilometers
 * @param precision Geohash precision (1-12)
 * @returns Set of geohash strings that overlap the search area
 */
export function computeGeohashTiles(
  lat: number,
  lon: number,
  radiusKm: number,
  precision: number
): Set<string> {
  const { tiles, complete } = listCircleTiles(lat, lon, radiusKm, precision, MAX_COMPUTED_TILES);
  if (!complete) {
    logger.warn('Geohash tile set cut at the safety limit', {
      precision,
      maxTiles: MAX_COMPUTED_TILES,
      securityEvent: true
    });
  }
  return tiles;
}

/**
 * Calculate the geohash tiles to subscribe to for a circular search area
 *
 * Returns the finest precision whose tiles cover the whole circle within `maxTiles`. Coverage
 * wins over the budget: when even precision 1 needs more (at most 8 tiles for any radius up to
 * 500 km), its whole set is returned. A set that does not cover the circle is never returned,
 * because a strike in a tile that is not subscribed never arrives.
 *
 * @param lat Center latitude
 * @param lon Center longitude
 * @param radiusKm Search radius in kilometers
 * @param maxTiles Tile budget (default 16, which keeps a 200 km circle at precision 3 in most places)
 * @returns Set of geohash strings to subscribe to
 */
export function calculateGeohashSubscriptions(
  lat: number,
  lon: number,
  radiusKm: number,
  maxTiles: number = 16
): Set<string> {
  let result = listCircleTiles(lat, lon, radiusKm, 1, Infinity).tiles;

  for (let precision = 2; precision <= FINEST_PRECISION; precision++) {
    const { tiles, complete } = listCircleTiles(lat, lon, radiusKm, precision, maxTiles);
    if (!complete) {
      break;
    }
    result = tiles;
  }

  return result;
}
