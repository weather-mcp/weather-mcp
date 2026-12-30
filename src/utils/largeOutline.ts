/**
 * The area drawing of a warning whose file is over the usual size limit, in a small form.
 *
 * SACHET (India) draws whole districts with up to 11,000 points each and writes every ring twice, so the
 * drawing of a warning for 21 districts is a file of 5.8 MB. As pairs of numbers it would need about 70
 * bytes for each point. Here a point is two numbers side by side, 16 bytes, exactly as published, and a
 * repeated ring is kept once.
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
/** Most points kept for one drawing, 16 bytes each. The largest seen has 145,711 (2026-12-30). */
export const LARGE_OUTLINE_MAX_POINTS = 750_000;

/** One ring in the small form. */
export interface PackedRing {
  /** Latitude and longitude in turn, as published: a rounded edge would no longer hold a point on it. */
  points: Float64Array;
  south: number;
  north: number;
}

/** A large drawing. Never changed after it is made, so copies of a record can share it. */
export interface LargeOutline {
  rings: readonly PackedRing[];
  /** Whether every part of the file could be read. Only then may an answer say that the drawing leaves a point out. */
  isComplete: boolean;
  /** As `isReread` of the warning (`NationalCapWarning`). Such a drawing can have no ring. */
  isReread?: true;
}

export function packRing(ring: ReadonlyArray<readonly [number, number]>): PackedRing {
  const points = new Float64Array(ring.length * 2);
  let south = Infinity;
  let north = -Infinity;
  ring.forEach(([latitude, longitude], index) => {
    points[index * 2] = latitude;
    points[index * 2 + 1] = longitude;
    south = Math.min(south, latitude);
    north = Math.max(north, latitude);
  });
  return { points, south, north };
}

/** Whether the drawing covers the point, by the same test as every other drawing. */
export function largeOutlineCovers(outline: LargeOutline, latitude: number, longitude: number): boolean {
  return outline.rings.some(({ points, south, north }) => {
    if (latitude < south || latitude > north) {
      return false;
    }
    const ring = Array.from({ length: points.length / 2 }, (_, index): [number, number] => [
      points[index * 2],
      points[index * 2 + 1]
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
    isComplete: first?.isComplete === true && second?.isComplete === true,
    ...((first?.isReread || second?.isReread) && { isReread: true })
  };
}
