/**
 * The area drawing of a warning whose file is over the usual size limit, in a small form.
 *
 * SACHET (India) draws whole districts with up to 11,000 points each and writes every ring twice, so the
 * drawing of a warning for 21 districts is a file of 5.8 MB. As pairs of numbers it would need about 70
 * bytes for each point. Here a point is two 32-bit whole numbers (millionths of a degree, the precision
 * that the publisher writes), and a repeated ring is kept once.
 *
 * **Such a drawing only shows that a warning covers a point. It never shows that one does not.** The record
 * that carries it keeps `polygonUnavailable`, so a warning drawn elsewhere stays listed at country level, as
 * it was when the file was not read.
 *
 * `parseLargeOutline` (`capParse.ts`) reads the file. Pure: no I/O, no clock, no log.
 */
import { pointInAnyRingAcrossAntimeridian } from './pointInPolygon.js';

/** Most points of one ring. The largest ring seen has 11,291 (2026-12-30). */
export const LARGE_OUTLINE_MAX_POINTS_PER_RING = 100_000;
/** Most points kept for one drawing, 8 bytes each. The largest seen has 145,711 (2026-12-30). */
export const LARGE_OUTLINE_MAX_POINTS = 750_000;

/** Millionths of a degree. A longitude of 180 gives 180,000,000, well inside 32 bits. */
const SCALE = 1_000_000;

/** One ring in the small form. */
export interface PackedRing {
  /** Latitude and longitude in turn, in millionths of a degree. */
  points: Int32Array;
  south: number;
  north: number;
}

/** A large drawing. Never changed after it is made, so copies of a record can share it. */
export interface LargeOutline {
  rings: readonly PackedRing[];
  /** Whether every part of the file could be read. Only then may an answer say that the drawing leaves a point out. */
  isComplete: boolean;
}

export function packRing(ring: ReadonlyArray<readonly [number, number]>): PackedRing {
  const points = new Int32Array(ring.length * 2);
  let south = Infinity;
  let north = -Infinity;
  ring.forEach(([latitude, longitude], index) => {
    const lat = Math.round(latitude * SCALE);
    points[index * 2] = lat;
    points[index * 2 + 1] = Math.round(longitude * SCALE);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  });
  return { points, south, north };
}

/** Whether the drawing covers the point, by the same test as every other drawing. */
export function largeOutlineCovers(outline: LargeOutline, latitude: number, longitude: number): boolean {
  const lat = latitude * SCALE;
  return outline.rings.some(({ points, south, north }) => {
    // One millionth of a degree of room, so that rounding never skips a ring.
    if (lat < south - 1 || lat > north + 1) {
      return false;
    }
    const ring = Array.from({ length: points.length / 2 }, (_, index): [number, number] => [
      points[index * 2] / SCALE,
      points[index * 2 + 1] / SCALE
    ]);
    return pointInAnyRingAcrossAntimeridian(latitude, longitude, [ring]);
  });
}

/**
 * The drawing of two joined copies of one message. It is complete only when both copies have one and both
 * are complete. The same drawing twice is itself.
 */
export function joinLargeOutlines(first: LargeOutline | undefined, second: LargeOutline | undefined): LargeOutline | undefined {
  if (first === second) {
    return first;
  }
  return {
    rings: [...(first?.rings ?? []), ...(second?.rings ?? [])],
    isComplete: first?.isComplete === true && second?.isComplete === true
  };
}
