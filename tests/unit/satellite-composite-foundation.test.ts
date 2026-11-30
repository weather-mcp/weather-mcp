import { describe, it, expect } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import { goesSatelliteFor, SATELLITE_TILE_ZOOM } from '../../src/services/gibs.js';
import {
  PNG,
  hasImageryAround,
  opaqueCanvas,
  SATELLITE_COVERAGE_RADIUS_PX,
  SATELLITE_COVERAGE_MIN_FRACTION
} from '../../src/utils/composite.js';

function fill(size: number, rgba: [number, number, number, number]): PNG {
  const png: PNG = new PNG({ width: size, height: size });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return png;
}

/** A transparent white image with the first `n` pixels of the box [x0..x1]x[y0..y1] given alpha 255. */
function withCovered(size: number, x0: number, x1: number, y0: number, y1: number, n: number): PNG {
  const png = fill(size, [255, 255, 255, 0]);
  let left = n;
  for (let y = y0; y <= y1 && left > 0; y++) {
    for (let x = x0; x <= x1 && left > 0; x++) {
      png.data[(y * size + x) * 4 + 3] = 255;
      left--;
    }
  }
  return png;
}

describe('CacheConfig.ttl.satelliteTiles', () => {
  it('is 10 minutes and distinct from the other tile entries', () => {
    expect(CacheConfig.ttl.satelliteTiles).toBe(600_000);
    expect(CacheConfig.ttl.satelliteTiles).not.toBe(CacheConfig.ttl.basemapTiles);
    expect(CacheConfig.ttl.satelliteTiles).toBe(CacheConfig.ttl.compositeImage);
  });
});

describe('goesSatelliteFor', () => {
  it('splits at -115 with the boundary on West', () => {
    expect(goesSatelliteFor(-115)).toBe('GOES-West');
    expect(goesSatelliteFor(-114.999)).toBe('GOES-East');
    expect(goesSatelliteFor(-180)).toBe('GOES-West');
    expect(goesSatelliteFor(179.9)).toBe('GOES-East');
    expect(goesSatelliteFor(0)).toBe('GOES-East');
  });
  it('exports the tile zoom', () => {
    expect(SATELLITE_TILE_ZOOM).toBe(5);
  });
});

describe('hasImageryAround', () => {
  it('pins the constants', () => {
    expect(SATELLITE_COVERAGE_RADIUS_PX).toBe(8);
    expect(SATELLITE_COVERAGE_MIN_FRACTION).toBe(0.5);
  });
  it('is true for fully opaque imagery', () => {
    expect(hasImageryAround(fill(512, [10, 20, 30, 255]), 256, 256)).toBe(true);
  });
  it('is false for fully transparent imagery even with white RGB (alpha, not colour)', () => {
    expect(hasImageryAround(fill(512, [255, 255, 255, 0]), 256, 256)).toBe(false);
  });
  it('is true for opaque black (night ocean inside the disk)', () => {
    expect(hasImageryAround(fill(512, [0, 0, 0, 255]), 256, 256)).toBe(true);
  });
  it('decides on exactly half of the 289-pixel box: 145 covered, 144 not', () => {
    expect(hasImageryAround(withCovered(512, 248, 264, 248, 264, 145), 256, 256)).toBe(true);
    expect(hasImageryAround(withCovered(512, 248, 264, 248, 264, 144), 256, 256)).toBe(false);
  });
  it('decides on the clipped box at an edge: 10x17 = 170 px, 85 covered, 84 not', () => {
    expect(hasImageryAround(withCovered(512, 0, 9, 248, 264, 85), 1, 256)).toBe(true);
    expect(hasImageryAround(withCovered(512, 0, 9, 248, 264, 84), 1, 256)).toBe(false);
  });
  it('clips at the corners and decides on the clipped count', () => {
    expect(hasImageryAround(fill(512, [0, 0, 0, 255]), 0, 0)).toBe(true);
    expect(hasImageryAround(fill(512, [0, 0, 0, 255]), 511, 511)).toBe(true);
    expect(hasImageryAround(fill(512, [0, 0, 0, 0]), 0, 0)).toBe(false);
    expect(hasImageryAround(fill(512, [0, 0, 0, 0]), 511, 511)).toBe(false);
    // 9x9 = 81 px clipped box at (0,0): 41 covered -> true, 40 -> false
    expect(hasImageryAround(withCovered(512, 0, 8, 0, 8, 41), 0, 0)).toBe(true);
    expect(hasImageryAround(withCovered(512, 0, 8, 0, 8, 40), 0, 0)).toBe(false);
  });
});

describe('opaqueCanvas', () => {
  it('is 512x512 of opaque black', () => {
    const c = opaqueCanvas(512);
    expect(c.width).toBe(512);
    expect(c.height).toBe(512);
    let bad = 0;
    for (let i = 0; i < c.data.length; i += 4) {
      if (c.data[i] !== 0 || c.data[i + 1] !== 0 || c.data[i + 2] !== 0 || c.data[i + 3] !== 255) bad++;
    }
    expect(bad).toBe(0);
  });
});
