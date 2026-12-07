/**
 * Unit tests for hasVisibleChangeBeyondMarker (src/utils/composite.ts).
 * Literal 8 and 32 throughout: the design's values, never the imported
 * constants (a boundary test that imports the threshold moves with a mutation).
 */
import { describe, it, expect } from 'vitest';
import { PNG } from 'pngjs';
import {
  hasVisibleChangeBeyondMarker,
  OUTLINE_CLEAR_RADIUS_PX,
  OUTLINE_VISIBLE_DELTA,
  type PNG as CompositePNG
} from '../../src/utils/composite.js';

function canvas(size: number, rgb: [number, number, number] = [10, 20, 30], alpha = 255): CompositePNG {
  const png = new PNG({ width: size, height: size });
  const len = size * size * 4;
  if (len === 0) png.data = Buffer.alloc(0);
  for (let i = 0; i < len; i += 4) {
    png.data[i] = rgb[0];
    png.data[i + 1] = rgb[1];
    png.data[i + 2] = rgb[2];
    png.data[i + 3] = alpha;
  }
  return png as unknown as CompositePNG;
}

function bump(png: CompositePNG, x: number, y: number, channel: number, by: number): void {
  const i = (y * png.width + x) * 4 + channel;
  png.data[i] = Math.min(255, (png.data[i] ?? 0) + by);
}

const CX = 32;
const CY = 32;

describe('hasVisibleChangeBeyondMarker', () => {
  it('pins the design constants beside the literal-built rows', () => {
    expect(OUTLINE_CLEAR_RADIUS_PX).toBe(8);
    expect(OUTLINE_VISIBLE_DELTA).toBe(32);
  });

  it('darkening: exactly 32 in one channel at a far pixel -> true; 31 -> false', () => {
    const before = canvas(64, [100, 100, 100]);
    const a = canvas(64, [100, 100, 100]);
    a.data[(2 * 64 + 2) * 4 + 1] = 100 - 32;
    expect(hasVisibleChangeBeyondMarker(before, a, CX, CY)).toBe(true);
    const b = canvas(64, [100, 100, 100]);
    b.data[(2 * 64 + 2) * 4 + 1] = 100 - 31;
    expect(hasVisibleChangeBeyondMarker(before, b, CX, CY)).toBe(false);
  });

  it('identical canvases -> false', () => {
    expect(hasVisibleChangeBeyondMarker(canvas(64), canvas(64), CX, CY)).toBe(false);
  });

  it('one pixel at (cx + 9, cy) changed by 255 -> true', () => {
    const after = canvas(64, [0, 0, 0]);
    bump(after, CX + 9, CY, 0, 255);
    expect(hasVisibleChangeBeyondMarker(canvas(64, [0, 0, 0]), after, CX, CY)).toBe(true);
  });

  it('changes only inside the clear zone -> false', () => {
    const after = canvas(64, [0, 0, 0]);
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        if ((x - CX) ** 2 + (y - CY) ** 2 <= 64) bump(after, x, y, 1, 255);
      }
    }
    expect(hasVisibleChangeBeyondMarker(canvas(64, [0, 0, 0]), after, CX, CY)).toBe(false);
  });

  it('radius boundary: (cx + 8, cy) -> false; (cx + 8, cy + 1) -> true', () => {
    const a = canvas(64, [0, 0, 0]);
    bump(a, CX + 8, CY, 2, 255);
    expect(hasVisibleChangeBeyondMarker(canvas(64, [0, 0, 0]), a, CX, CY)).toBe(false);
    const b = canvas(64, [0, 0, 0]);
    bump(b, CX + 8, CY + 1, 2, 255);
    expect(hasVisibleChangeBeyondMarker(canvas(64, [0, 0, 0]), b, CX, CY)).toBe(true);
  });

  it('delta boundary: exactly 32 in one channel -> true; 31 in every channel -> false', () => {
    const a = canvas(64, [0, 0, 0]);
    bump(a, 2, 2, 1, 32);
    expect(hasVisibleChangeBeyondMarker(canvas(64, [0, 0, 0]), a, CX, CY)).toBe(true);
    const b = canvas(64, [0, 0, 0]);
    for (let c = 0; c < 3; c++) bump(b, 2, 2, c, 31);
    expect(hasVisibleChangeBeyondMarker(canvas(64, [0, 0, 0]), b, CX, CY)).toBe(false);
  });

  it('dark on dark (Easter Island): (0,18,18) at 20 far pixels -> false', () => {
    const after = canvas(64, [0, 0, 0]);
    for (let x = 0; x < 20; x++) {
      bump(after, x, 2, 1, 18);
      bump(after, x, 2, 2, 18);
    }
    expect(hasVisibleChangeBeyondMarker(canvas(64, [0, 0, 0]), after, CX, CY)).toBe(false);
  });

  it('outside the 45-pixel marker footprint but inside r 8: (cx + 6, cy) -> false', () => {
    const after = canvas(64, [0, 0, 0]);
    bump(after, CX + 6, CY, 0, 255);
    expect(hasVisibleChangeBeyondMarker(canvas(64, [0, 0, 0]), after, CX, CY)).toBe(false);
  });

  it('marker clamped to an edge (0, 0): (9, 0) -> true, (5, 5) -> false', () => {
    const a = canvas(64, [0, 0, 0]);
    bump(a, 9, 0, 0, 255);
    expect(hasVisibleChangeBeyondMarker(canvas(64, [0, 0, 0]), a, 0, 0)).toBe(true);
    const b = canvas(64, [0, 0, 0]);
    bump(b, 5, 5, 0, 255);
    expect(hasVisibleChangeBeyondMarker(canvas(64, [0, 0, 0]), b, 0, 0)).toBe(false);
  });

  it('mismatched sizes -> false; zero-area -> false without throwing', () => {
    expect(hasVisibleChangeBeyondMarker(canvas(64), canvas(32), CX, CY)).toBe(false);
    expect(hasVisibleChangeBeyondMarker(canvas(0), canvas(0), 0, 0)).toBe(false);
  });

  it('alpha-only change far away -> false', () => {
    expect(hasVisibleChangeBeyondMarker(canvas(64, [5, 5, 5], 0), canvas(64, [5, 5, 5], 255), CX, CY)).toBe(false);
  });
});
