/**
 * MET Malaysia district forecast: pure, zero-I/O layer.
 *
 * Area half: decode the committed district boundaries and pick the district of a point. This module
 * imports only the types of `src/data/malaysiaDistricts.ts`. The caller loads the data and hands
 * the decoded list in, so a server that never sees a Malaysian point never parses the file.
 *
 * Traps:
 * - `MALAYSIA_BOX` is a request filter, never a claim that a point is in Malaysia (G53).
 * - Holes count. Putrajaya is a hole in Sepang; without the hole test, Sepang would take it.
 * - A district with no `id` (Kecil Lojing) has a polygon and no forecast. A point there has no
 *   district. It must not fall through to the shoreline rule, or a neighbour's forecast would show.
 * - Rings are `[lat, lon]`, as `pointInRing` takes them.
 */

import type { MalaysiaDistrict } from '../data/malaysiaDistricts.js';
import { pointInRing, type Ring } from './pointInPolygon.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * A point in no district takes the nearest one within this distance, in kilometres (inclusive).
 * It covers beaches, jetties and islets that the simplified coastline leaves out, and the narrow
 * gaps between districts whose borders do not match in the source.
 */
export const MALAYSIA_SHORELINE_KM = 2;

/** Every boundary vertex plus the shoreline distance, rounded outward. */
export const MALAYSIA_BOX = { minLat: 0.83, maxLat: 7.39, minLon: 99.61, maxLon: 119.3 } as const;

/** The data file holds whole thousandths of a degree. */
const COORD_SCALE = 1000;

/** Kilometres in one degree of latitude, on a sphere of radius 6,371 km. */
const KM_PER_DEGREE = 111.195;

// ---------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------

/** One polygon with the bounding box of its outer ring. */
export interface DecodedMalaysiaPolygon {
  readonly outer: Ring;
  readonly holes: readonly Ring[];
  readonly minLat: number;
  readonly maxLat: number;
  readonly minLon: number;
  readonly maxLon: number;
}

export interface DecodedMalaysiaDistrict {
  readonly id?: string;
  readonly name: string;
  readonly polygons: readonly DecodedMalaysiaPolygon[];
}

/** The district whose forecast a point takes. */
export interface MalaysiaDistrictPick {
  readonly id: string;
  readonly name: string;
}

/** The first pair is absolute and each later pair is a difference. Sums stay whole until the end. */
function decodeRing(encoded: readonly number[]): Ring {
  const ring: Array<readonly [number, number]> = [];
  let lat = 0;
  let lon = 0;
  for (let i = 0; i + 1 < encoded.length; i += 2) {
    lat += encoded[i];
    lon += encoded[i + 1];
    ring.push([lat / COORD_SCALE, lon / COORD_SCALE]);
  }
  return ring;
}

function decodePolygon(rings: ReadonlyArray<readonly number[]>): DecodedMalaysiaPolygon {
  const [outer, ...holes] = rings.map(decodeRing);
  const lats = outer.map(([lat]) => lat);
  const lons = outer.map(([, lon]) => lon);
  return {
    outer,
    holes,
    minLat: Math.min(...lats),
    maxLat: Math.max(...lats),
    minLon: Math.min(...lons),
    maxLon: Math.max(...lons)
  };
}

/** Turn the data file's records into `[lat, lon]` rings. File order is kept. */
export function decodeMalaysiaDistricts(
  records: readonly MalaysiaDistrict[]
): readonly DecodedMalaysiaDistrict[] {
  return records.map(({ id, name, polygons }) => ({ id, name, polygons: polygons.map(decodePolygon) }));
}

// ---------------------------------------------------------------------------
// Area pick
// ---------------------------------------------------------------------------

/** Whether a point is worth a lookup. True in parts of Thailand, Singapore, Brunei and Indonesia. */
export function isInMalaysiaBox(latitude: number, longitude: number): boolean {
  return (
    latitude >= MALAYSIA_BOX.minLat &&
    latitude <= MALAYSIA_BOX.maxLat &&
    longitude >= MALAYSIA_BOX.minLon &&
    longitude <= MALAYSIA_BOX.maxLon
  );
}

/**
 * A hole's own edge is outside the polygon, so the district that fills the hole takes the edge.
 * The box comes first because `pointInRing` reads every vertex before its own box test.
 */
function isInPolygon(latitude: number, longitude: number, polygon: DecodedMalaysiaPolygon): boolean {
  if (
    latitude < polygon.minLat ||
    latitude > polygon.maxLat ||
    longitude < polygon.minLon ||
    longitude > polygon.maxLon
  ) {
    return false;
  }
  return (
    pointInRing(latitude, longitude, polygon.outer) &&
    !polygon.holes.some((hole) => pointInRing(latitude, longitude, hole))
  );
}

/** Distance from a point to the nearest edge of a ring, on a plane local to the point. */
function distanceToRingKm(latitude: number, longitude: number, ring: Ring): number {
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
 * The district of a point, or undefined when it has none.
 *
 * The first district in file order that holds the point wins. If none does, the nearest one within
 * `MALAYSIA_SHORELINE_KM` wins, the first on a tie. A district with no `id` ends the search.
 */
export function pickMalaysiaDistrict(
  latitude: number,
  longitude: number,
  districts: readonly DecodedMalaysiaDistrict[]
): MalaysiaDistrictPick | undefined {
  if (!isInMalaysiaBox(latitude, longitude)) {
    return undefined;
  }

  let found = districts.find((district) =>
    district.polygons.some((polygon) => isInPolygon(latitude, longitude, polygon))
  );

  if (found === undefined) {
    let nearestKm = Infinity;
    for (const district of districts) {
      for (const polygon of district.polygons) {
        const km = distanceToRingKm(latitude, longitude, polygon.outer);
        if (km <= MALAYSIA_SHORELINE_KM && km < nearestKm) {
          nearestKm = km;
          found = district;
        }
      }
    }
  }

  return found?.id === undefined ? undefined : { id: found.id, name: found.name };
}
