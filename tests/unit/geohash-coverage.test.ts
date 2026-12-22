/**
 * The lightning subscription tiles cover the whole search circle: a strike in a tile that is not
 * subscribed never arrives, so one point outside the tiles can hide a strike behind a SAFE answer.
 *
 * The contract is the purpose, not the method. Every point that `calculateDistance` puts within
 * the radius must encode to a chosen tile. Budgets and limits are literals here (G160).
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { calculateGeohashSubscriptions, computeGeohashTiles } from '../../src/utils/geohash.js';
import { calculateDistance } from '../../src/utils/distance.js';
import { logger } from '../../src/utils/logger.js';
import { encode } from '../../src/vendor/ngeohash.js';

const RAD = Math.PI / 180;
const LATITUDES = [-90, -89.999, -87, -80, -60, -45, 0, 45, 47.6, 60, 75, 83, 85.6, 88, 89.9, 90];
const LONGITUDES = [-180, -179.999, -90, -45, 0, 45, 122.3, 179.5, 180];
const RADII = [1, 7, 50, 100, 250, 499, 500];
const CIRCLES = LATITUDES.flatMap(lat => LONGITUDES.flatMap(lon => RADII.map(r => ({ lat, lon, r }))));

function seededRandom(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

/** The point `distanceKm` from (lat, lon) along `bearing` (radians), with longitude in [-180, 180). */
function destination(lat: number, lon: number, distanceKm: number, bearing: number): [number, number] {
  const d = distanceKm / 6371;
  const phi = lat * RAD;
  const sinPhi = Math.sin(phi) * Math.cos(d) + Math.cos(phi) * Math.sin(d) * Math.cos(bearing);
  const lambda = lon * RAD + Math.atan2(
    Math.sin(bearing) * Math.sin(d) * Math.cos(phi),
    Math.cos(d) - Math.sin(phi) * sinPhi
  );
  const toLat = Math.asin(Math.max(-1, Math.min(1, sinPhi))) / RAD;
  return [toLat, ((lambda / RAD + 540) % 360 + 360) % 360 - 180];
}

/** Points of one circle that no tile holds, out of the points really within the radius. */
function uncovered(
  tiles: Set<string>, lat: number, lon: number, r: number, count: number, random: () => number
): { checked: number; missed: string[] } {
  const precision = [...tiles][0].length;
  let checked = 0;
  const missed: string[] = [];
  for (let i = 0; i < count; i++) {
    // Three in five on the edge, the rest inside
    const distance = i % 5 < 3 ? r * (1 - 1e-9) : r * random();
    const [pLat, pLon] = destination(lat, lon, distance, random() * 2 * Math.PI);
    if (calculateDistance(lat, lon, pLat, pLon) > r) {
      continue;
    }
    checked++;
    if (!tiles.has(encode(pLat, pLon, precision))) {
      missed.push(`(${lat}, ${lon}, ${r} km) misses ${pLat}, ${pLon}`);
    }
  }
  return { checked, missed };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Geohash coverage: every point of the circle is in a chosen tile', () => {
  it('holds for seeded points on the edge and inside, both poles and both sides of ±180', () => {
    const random = seededRandom(7);
    let checked = 0;
    const missed: string[] = [];
    for (const { lat, lon, r } of CIRCLES) {
      const result = uncovered(calculateGeohashSubscriptions(lat, lon, r), lat, lon, r, 100, random);
      checked += result.checked;
      missed.push(...result.missed);
    }
    expect(missed.slice(0, 5)).toEqual([]);
    expect(checked).toBeGreaterThan(95_000);
  });

  // A tile owns its north and east edges, so a point on the equator or on longitude 0 belongs to
  // the tile south or west of it. Here the circle only just touches that edge from the far side.
  it('holds for a point exactly on a tile edge at the end of the radius', () => {
    let checked = 0;
    const missed: string[] = [];
    for (let r = 1; r <= 500; r++) {
      const reach = r / 6371 / RAD;
      for (const [lat, lon] of [[reach, 10], [0, reach]]) {
        const edge: [number, number] = lat === 0 ? [0, 0] : [0, 10];
        if (calculateDistance(lat, lon, ...edge) > r) {
          continue;
        }
        checked++;
        const tiles = calculateGeohashSubscriptions(lat, lon, r);
        if (!tiles.has(encode(...edge, [...tiles][0].length))) {
          missed.push(`(${lat}, ${lon}, ${r} km)`);
        }
      }
    }
    expect(missed.slice(0, 5)).toEqual([]);
    expect(checked).toBeGreaterThan(300);
  });

  // The budget never picks a precision this fine at a pole, so ask for it by name
  it('holds at precision 3 near a pole, where whole rows of tiles lie inside the circle', () => {
    for (const lat of [-90, -89.9, 89.9, 90]) {
      const { checked, missed } = uncovered(computeGeohashTiles(lat, 45, 500, 3), lat, 45, 500, 1000, seededRandom(7));
      expect(missed.slice(0, 5)).toEqual([]);
      expect(checked).toBeGreaterThan(900);
    }
  });

  it('gives +180 and -180 equal sets, which hold the seam in both spellings', () => {
    for (const lat of LATITUDES) {
      for (const r of RADII) {
        const east = calculateGeohashSubscriptions(lat, 180, r);
        const precision = [...east][0].length;
        expect([...east].sort()).toEqual([...calculateGeohashSubscriptions(lat, -180, r)].sort());
        expect(east.has(encode(lat, 180, precision))).toBe(true);
        expect(east.has(encode(lat, -180, precision))).toBe(true);
      }
    }
  });

  it('reads a latitude past a pole as the pole, so the set is never empty', () => {
    for (const r of RADII) {
      const north = calculateGeohashSubscriptions(91, -74, r);
      expect(north.size).toBeGreaterThan(0);
      expect([...north].sort()).toEqual([...calculateGeohashSubscriptions(90, -74, r)].sort());
      const south = calculateGeohashSubscriptions(-91, -74, r);
      expect(south.size).toBeGreaterThan(0);
      expect([...south].sort()).toEqual([...calculateGeohashSubscriptions(-90, -74, r)].sort());
    }
  });
});

describe('Geohash coverage: the budget', () => {
  it('is at most 16 tiles of one precision, and precision 1 needs at most 8', () => {
    const wrong: string[] = [];
    for (const { lat, lon, r } of CIRCLES) {
      const tiles = calculateGeohashSubscriptions(lat, lon, r);
      const precisions = new Set([...tiles].map(t => t.length));
      if (tiles.size < 1 || tiles.size > 16 || precisions.size !== 1) {
        wrong.push(`(${lat}, ${lon}, ${r} km): ${tiles.size} tiles`);
      }
      if (computeGeohashTiles(lat, lon, r, 1).size > 8) {
        wrong.push(`(${lat}, ${lon}, ${r} km): more than 8 tiles at precision 1`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('keeps a 200 km circle at New York at precision 3, with 16 tiles', () => {
    const tiles = calculateGeohashSubscriptions(40.7128, -74.006, 200);
    expect(tiles.size).toBe(16);
    expect([...tiles].every(t => t.length === 3)).toBe(true);
  });

  it('gives a set within a budget of 0 to 7, or the whole precision-1 set', () => {
    let overBudget = 0;
    const wrong: string[] = [];
    for (const { lat, lon, r } of CIRCLES) {
      const coarsest = [...computeGeohashTiles(lat, lon, r, 1)].sort().join(' ');
      for (let maxTiles = 0; maxTiles <= 7; maxTiles++) {
        const tiles = calculateGeohashSubscriptions(lat, lon, r, maxTiles);
        if (tiles.size > maxTiles) {
          overBudget++;
          if ([...tiles].sort().join(' ') !== coarsest) {
            wrong.push(`(${lat}, ${lon}, ${r} km), budget ${maxTiles}`);
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(overBudget).toBeGreaterThan(CIRCLES.length);
  });

  it('does not cut a set above 10,000 tiles when the budget allows it', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const tiles = calculateGeohashSubscriptions(45, 0, 250, 20_000);
    expect(tiles.size).toBeGreaterThan(10_000);
    expect(uncovered(tiles, 45, 0, 250, 2000, seededRandom(7)).missed).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('Geohash coverage: the 10,000-tile safety limit', () => {
  it('cuts the set and warns once, with no coordinate and no tile name', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    expect(computeGeohashTiles(47.6062, -122.3321, 500, 7).size).toBe(10_000);
    expect(warn.mock.calls).toEqual([
      ['Geohash tile set cut at the safety limit', { precision: 7, maxTiles: 10_000, securityEvent: true }]
    ]);
  });

  it('does not warn for a normal query', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    for (const r of RADII) {
      calculateGeohashSubscriptions(47.6062, -122.3321, r);
    }
    expect(warn).not.toHaveBeenCalled();
  });
});
