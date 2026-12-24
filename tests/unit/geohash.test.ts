/**
 * Unit tests for geohash utilities
 * Tests location-based geohash calculations for lightning strike filtering
 */

import { describe, it, expect } from 'vitest';
import {
  computeGeohashTiles,
  calculateGeohashSubscriptions
} from '../../src/utils/geohash.js';

describe('Geohash Utilities', () => {
  describe('computeGeohashTiles', () => {
    it('should compute tiles for small area', () => {
      const tiles = computeGeohashTiles(40.7128, -74.006, 10, 4);

      expect(tiles.size).toBeGreaterThan(0);
      expect(tiles.size).toBeLessThan(100);

      // All tiles should be length 4
      tiles.forEach(tile => {
        expect(tile.length).toBe(4);
      });
    });

    it('should include center point geohash', () => {
      const tiles = computeGeohashTiles(40.7128, -74.006, 50, 3);
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- the differential lock on the vendored geohash probes the devDependency by name on purpose
      const centerHash = require('ngeohash').encode(40.7128, -74.006, 3);

      expect(tiles.has(centerHash)).toBe(true);
    });

    it('should increase tile count with larger radius', () => {
      const smallTiles = computeGeohashTiles(40.7128, -74.006, 10, 4);
      const largeTiles = computeGeohashTiles(40.7128, -74.006, 100, 4);

      expect(largeTiles.size).toBeGreaterThan(smallTiles.size);
    });

    it('should handle precision 1 (coarse)', () => {
      const tiles = computeGeohashTiles(40.7128, -74.006, 100, 1);

      expect(tiles.size).toBeGreaterThan(0);
      tiles.forEach(tile => {
        expect(tile.length).toBe(1);
      });
    });

    it('should handle precision 8 (fine)', () => {
      const tiles = computeGeohashTiles(40.7128, -74.006, 5, 8);

      expect(tiles.size).toBeGreaterThan(0);
      tiles.forEach(tile => {
        expect(tile.length).toBe(8);
      });
    });

    it('should handle equator location', () => {
      const tiles = computeGeohashTiles(0, 0, 100, 3);

      expect(tiles.size).toBeGreaterThan(0);
    });

    it('should handle polar location', () => {
      const tiles = computeGeohashTiles(80, 0, 100, 2);

      expect(tiles.size).toBeGreaterThan(0);
    });

    it('should handle negative coordinates', () => {
      const tiles = computeGeohashTiles(-33.8688, 151.2093, 50, 4);

      expect(tiles.size).toBeGreaterThan(0);
    });

    it('should not duplicate tiles', () => {
      const tiles = computeGeohashTiles(40.7128, -74.006, 100, 3);
      const tilesArray = Array.from(tiles);

      // Check for uniqueness
      const uniqueTiles = new Set(tilesArray);
      expect(uniqueTiles.size).toBe(tilesArray.length);
    });
  });

  describe('calculateGeohashSubscriptions', () => {
    it('should return optimal geohash set for default max tiles', () => {
      const geohashes = calculateGeohashSubscriptions(40.7128, -74.006, 100);

      expect(geohashes.size).toBeGreaterThan(0);
      expect(geohashes.size).toBeLessThanOrEqual(9); // Default maxTiles
    });

    it('should use coarser precision for larger radius', () => {
      const smallRadius = calculateGeohashSubscriptions(40.7128, -74.006, 10);
      const largeRadius = calculateGeohashSubscriptions(40.7128, -74.006, 200);

      // Get first geohash from each set
      const smallHash = Array.from(smallRadius)[0];
      const largeHash = Array.from(largeRadius)[0];

      // Larger radius should use shorter (coarser) geohash
      expect(largeHash.length).toBeLessThanOrEqual(smallHash.length);
    });

    it('should respect custom max tiles limit', () => {
      const geohashes = calculateGeohashSubscriptions(40.7128, -74.006, 100, 5);

      expect(geohashes.size).toBeLessThanOrEqual(5);
    });

    it('should handle very small radius', () => {
      const geohashes = calculateGeohashSubscriptions(40.7128, -74.006, 1, 9);

      expect(geohashes.size).toBeGreaterThan(0);
      expect(geohashes.size).toBeLessThanOrEqual(9);
    });

    it('should handle very large radius', () => {
      const geohashes = calculateGeohashSubscriptions(40.7128, -74.006, 500, 9);

      expect(geohashes.size).toBeGreaterThan(0);
      expect(geohashes.size).toBeLessThanOrEqual(9);
    });

    it('should cover the whole circle at precision 1 when no set fits the budget', () => {
      // Edge case: maxTiles = 0. Coverage wins over the budget
      const geohashes = calculateGeohashSubscriptions(40.7128, -74.006, 100, 0);

      expect(Array.from(geohashes)).toEqual(['d']);
    });

    it('should handle equator location', () => {
      const geohashes = calculateGeohashSubscriptions(0, 0, 100);

      expect(geohashes.size).toBeGreaterThan(0);
      expect(geohashes.size).toBeLessThanOrEqual(9);
    });

    it('should handle polar location', () => {
      const geohashes = calculateGeohashSubscriptions(85, 0, 100);

      expect(geohashes.size).toBeGreaterThan(0);
      expect(geohashes.size).toBeLessThanOrEqual(9);
    });

    it('should handle negative coordinates', () => {
      const geohashes = calculateGeohashSubscriptions(-33.8688, 151.2093, 100);

      expect(geohashes.size).toBeGreaterThan(0);
      expect(geohashes.size).toBeLessThanOrEqual(9);
    });

    it('should return consistent results for same input', () => {
      const result1 = calculateGeohashSubscriptions(40.7128, -74.006, 100);
      const result2 = calculateGeohashSubscriptions(40.7128, -74.006, 100);

      expect(result1.size).toBe(result2.size);
      expect(Array.from(result1).sort()).toEqual(Array.from(result2).sort());
    });
  });

  describe('Edge Cases and Error Handling', () => {
    it('should handle very small precision in geohash computation', () => {
      const tiles = computeGeohashTiles(40.7128, -74.006, 100, 1);
      expect(tiles.size).toBeGreaterThan(0);
    });

    it('should handle very high precision in geohash computation', () => {
      const tiles = computeGeohashTiles(40.7128, -74.006, 1, 12);
      expect(tiles.size).toBeGreaterThan(0);
    });
  });

  describe('Performance and Boundary Conditions', () => {
    it('should complete geohash calculation in reasonable time', () => {
      const start = Date.now();
      const geohashes = calculateGeohashSubscriptions(40.7128, -74.006, 200);
      const duration = Date.now() - start;

      expect(duration).toBeLessThan(1000); // Should complete in < 1 second
      expect(geohashes.size).toBeGreaterThan(0);
    });

    it('should handle multiple calculations efficiently', () => {
      const locations = [
        { lat: 40.7128, lon: -74.006 },
        { lat: 51.5074, lon: -0.1278 },
        { lat: 35.6762, lon: 139.6503 },
        { lat: -33.8688, lon: 151.2093 },
        { lat: 25.7617, lon: -80.1918 }
      ];

      const start = Date.now();
      locations.forEach(loc => {
        calculateGeohashSubscriptions(loc.lat, loc.lon, 100);
      });
      const duration = Date.now() - start;

      expect(duration).toBeLessThan(2000); // All 5 should complete in < 2 seconds
    });

    it('should limit tile count appropriately', () => {
      // Even with large radius, should respect max tiles
      const geohashes = calculateGeohashSubscriptions(40.7128, -74.006, 1000, 5);
      expect(geohashes.size).toBeLessThanOrEqual(5);
    });
  });
});
