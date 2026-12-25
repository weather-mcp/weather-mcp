/**
 * The distance to a long outline edge is the smallest haversine distance along the
 * straight longitude/latitude line. Expected distances are literals (G160). The random
 * cases come from a seeded generator, so each run is the same.
 */

import { describe, it, expect } from 'vitest';
import { distanceToPerimeterKm } from '../../src/utils/firePerimeter.js';
import { calculateDistance } from '../../src/utils/distance.js';

type Point = [lon: number, lat: number];
type Edge = [Point, Point];
interface Case { km: number; lat: number; lon: number; edge: Edge }

const rect = (west: number, east: number, south: number, north: number): Point[] =>
  [[west, south], [west, north], [east, north], [east, south], [west, south]];

const km = (lat: number, lon: number, rings: Point[][]): number => {
  const d = distanceToPerimeterKm(lat, lon, rings);
  if (d === null) throw new Error('no distance');
  return d;
};

const along = ([a, b]: Edge, t: number): Point => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
const toPoint = (c: Case, p: Point): number => calculateDistance(c.lat, c.lon, p[1], p[0]);

/** The distance the old method gave: haversine to the foot on a flat projection. */
function flatFootKm(c: Case): number {
  const [a, b] = c.edge;
  const cos = Math.cos((c.lat * Math.PI) / 180);
  const ax = (a[0] - c.lon) * cos;
  const ay = a[1] - c.lat;
  const dx = (b[0] - c.lon) * cos - ax;
  const dy = b[1] - c.lat - ay;
  const t = -(ax * dx + ay * dy) / (dx * dx + dy * dy);
  return toPoint(c, t <= 0 ? a : t >= 1 ? b : along(c.edge, t));
}

/** The smallest distance on the edge, from a scan that is refined around its best point. */
function scanKm(c: Case): number {
  let low = 0;
  let high = 1;
  let best = Infinity;
  let at = 0;
  for (let pass = 0; pass < 5; pass++) {
    const width = (high - low) / 50;
    for (let i = 0; i <= 50; i++) {
      const t = low + i * width;
      const d = toPoint(c, along(c.edge, t));
      if (d < best) {
        best = d;
        at = t;
      }
    }
    low = Math.max(0, at - width);
    high = Math.min(1, at + width);
  }
  return best;
}

/** Edges of five lengths, latitudes 18 to 71, all bearings, up to 500 km from the point. */
function randomCases(perLength: number): Case[] {
  let seed = 1;
  const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const cases: Case[] = [];
  for (const length of [1, 5, 10, 33, 100]) {
    for (let k = 0; k < perLength; k++) {
      const lat = 18 + random() * 53;
      const lon = -110;
      const away = (random() * 500) / 111.2;
      const bearing = random() * 2 * Math.PI;
      const midLat = lat + away * Math.cos(bearing);
      const midLon = lon + (away * Math.sin(bearing)) / Math.cos((lat * Math.PI) / 180);
      const heading = random() * 2 * Math.PI;
      const half = length / 222.4;
      const dLat = half * Math.cos(heading);
      const dLon = (half * Math.sin(heading)) / Math.cos((midLat * Math.PI) / 180);
      cases.push({ km: length, lat, lon, edge: [[midLon - dLon, midLat - dLat], [midLon + dLon, midLat + dLat]] });
    }
  }
  return cases;
}

const CASES = randomCases(600);

describe('the two rectangles whose nearest point is on a long edge', () => {
  it.each<[string, number, Point[]]>([
    ['on the near side of 180 degrees', -150, rect(-160.708, -160.688, 65.25, 65.55)],
    ['across 180 degrees', -169.33, rect(179.962, 179.982, 65.25, 65.55)]
  ])('%s', (_label, lon, ring) => {
    expect(km(65, lon, [ring])).toBeCloseTo(499.8661, 4);
    expect(km(65, lon, [[...ring].reverse()])).toBeCloseTo(499.8661, 4);
  });
});

describe('random edges', () => {
  it('is the smallest distance on the straight line: not above any sampled point, not below the scan', () => {
    let above = -Infinity;
    let below = -Infinity;
    for (const c of CASES) {
      const d = km(c.lat, c.lon, [c.edge]);
      const scan = scanKm(c);
      above = Math.max(above, d - scan);
      below = Math.max(below, scan - d);
    }
    expect.soft(above).toBeLessThanOrEqual(1e-6);
    expect.soft(below).toBeLessThanOrEqual(1e-5);
  });

  it('is never longer than the flat method, and is much shorter in some cases', () => {
    let longer = 0;
    let largestGain = 0;
    for (const c of CASES) {
      const d = km(c.lat, c.lon, [c.edge]);
      const flat = flatFootKm(c);
      if (!(d <= flat)) longer++;
      largestGain = Math.max(largestGain, flat - d);
    }
    expect(longer).toBe(0);
    expect(largestGain).toBeGreaterThan(0.5);
  });

  it('two rings together give the smaller of their two distances, in both orders', () => {
    let worst = 0;
    for (const c of CASES) {
      // A one-vertex ring a little nearer than the flat foot: the case where a skip can lose the edge.
      const other: Point[] = [[c.lon, c.lat - (flatFootKm(c) - 0.001 * c.km) / 111.19492664]];
      const expected = Math.min(km(c.lat, c.lon, [c.edge]), km(c.lat, c.lon, [other]));
      worst = Math.max(
        worst,
        Math.abs(km(c.lat, c.lon, [other, c.edge]) - expected),
        Math.abs(km(c.lat, c.lon, [c.edge, other]) - expected)
      );
    }
    expect(worst).toBeLessThanOrEqual(1e-6);
  });
});

describe('an edge after a nearer ring', () => {
  it('is still found when only the search shows that it is nearest', () => {
    // The flat foot of the edge is 502.2248 km away, further than the one-vertex ring.
    const vertex: Point[] = [[-150, 65 - 501.3234 / 111.19492664]];
    const edge: Point[] = [[-160.7, 65.0], [-160.7, 65.9]];
    expect(km(65, -150, [vertex])).toBeCloseTo(501.3234, 4);
    expect(km(65, -150, [vertex, edge])).toBeCloseTo(500.4219, 4);
    expect(km(65, -150, [edge, vertex])).toBeCloseTo(500.4219, 4);
  });
});

describe('exact ends', () => {
  // From (65, -150) the north end of each edge is the nearest point, and the flat foot misses it.
  it.each<[string, Point]>([
    ['clamps to the south end', [-160.7, 65.1]],
    ['lies inside the edge', [-160.7, 64.9]]
  ])('the nearest end vertex is measured exactly when the flat foot %s', (_label, south) => {
    const north: Point = [-160.7, 65.3];
    const direct = calculateDistance(65, -150, 65.3, -160.7);
    expect(flatFootKm({ km: 0, lat: 65, lon: -150, edge: [south, north] }) - direct).toBeGreaterThan(0.1);
    expect(km(65, -150, [[south, north]])).toBe(direct);
    expect(km(65, -150, [[north, south]])).toBe(direct);
  });

  it('a point inside gives exactly 0', () => {
    expect(km(65.4, -160.7, [rect(-160.708, -160.688, 65.25, 65.55)])).toBe(0);
  });

  it('a zero-length edge and a one-vertex ring are the direct distance', () => {
    const v: Point = [-160.7, 65.3];
    const direct = calculateDistance(65, -150, 65.3, -160.7);
    expect(km(65, -150, [[v]])).toBe(direct);
    expect(km(65, -150, [[v, v]])).toBe(direct);
  });

  it('a corner exactly opposite on the Earth is half the circumference, not NaN', () => {
    expect(calculateDistance(40.82, -120, -40.82, -300)).toBeCloseTo(20015.087, 3);
    expect(km(40.82, -120, [[[60, -40.82]]])).toBeCloseTo(20015.087, 3);
    expect(km(40.82, -120, [rect(60, 60.1, -40.82, -40.72)])).toBeLessThan(20015.087);
  });
});
