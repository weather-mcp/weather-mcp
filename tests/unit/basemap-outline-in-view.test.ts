/**
 * A composite window whose outline layer draws nothing in view is tagged `outlinesNotInView`
 * (BasemapService.getBaseWindow and getSatelliteWindow), so the attachment line claims outlines
 * only when the map shows them (G53).
 *
 * The test reads the CROPPED window, not the assembled tiles: a stroke in a covering tile but
 * outside the 512² window draws nothing on the map. Both crop-proof windows below have
 * offsetX > 0 and offsetY > 0. The drop path is unchanged and never carries the tag (G194).
 * Every features answer is passed explicitly per test; no helper default stands in for "blank"
 * (G95). Radar pixel output is locked by basemap.test.ts and basemap-outline-best-effort.test.ts.
 *
 * Real axios, no module mock; the service's client `get` is spied (as in
 * basemap-outline-best-effort.test.ts). Each row gets a fresh BasemapService.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { PNG } from 'pngjs';
import { BasemapService } from '../../src/services/basemap.js';
import { SATELLITE_LAYERS } from '../../src/services/gibs.js';

type Client = { get: (...a: unknown[]) => Promise<unknown> };
type Rgba = [number, number, number, number];

const FEATURES = 'Reference_Features';
const OPAQUE: Rgba = [40, 90, 180, 255];
const TRANSPARENT: Rgba = [0, 0, 0, 0];
const DRAWN: Rgba = [20, 20, 20, 120];

function solidTile(rgba: Rgba): Buffer {
  const png = new PNG({ width: 256, height: 256 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return PNG.sync.write(png);
}

/** A fully transparent tile with one visible pixel (alpha 1) at tile pixel (x, y). */
function onePixelTile(x: number, y: number): Buffer {
  const png = new PNG({ width: 256, height: 256 });
  png.data.fill(0);
  const i = (y * 256 + x) * 4;
  png.data[i] = 255;
  png.data[i + 3] = 1;
  return PNG.sync.write(png);
}

const OPAQUE_TILE = solidTile(OPAQUE);
const TRANSPARENT_TILE = solidTile(TRANSPARENT);
const DRAWN_TILE = solidTile(DRAWN);

const statusErr = (status: number) => ({ message: `Request failed with status code ${status}`, response: { status } });
const NOT_FOUND = { ...statusErr(404), isAxiosError: true };
const fail = (reason: unknown): { fail: unknown } => ({ fail: reason });

/** Answer for a features tile URL: a PNG buffer, or `{ fail }` to reject. */
type FeaturesAnswer = (url: string) => Buffer | { fail: unknown };

/** Non-features tiles (base map, satellite) are opaque; every features tile answers through `features`. */
function makeService(features: FeaturesAnswer): BasemapService {
  const svc = new BasemapService();
  vi.spyOn((svc as unknown as { client: Client }).client, 'get').mockImplementation(async (...args: unknown[]) => {
    const url = args[0] as string;
    if (!url.includes(FEATURES)) return { data: OPAQUE_TILE, status: 200 };
    const answer = features(url);
    if (!Buffer.isBuffer(answer)) throw answer.fail;
    return { data: answer, status: 200 };
  });
  return svc;
}

const featuresAt = (suffix: string, url: string): boolean => url.endsWith(suffix);

// Radar, z=6 -> tile zoom 7. Aligned window: 2x2 tiles, offset (0, 0).
const radarAligned = (svc: BasemapService) => svc.getBaseWindow(6, 8704, 13824, 512);
// Radar crop-proof window: gx0 = 34*256 + 100, gy0 = 54*256 + 100 -> 3x3 tiles, offset (100, 100).
// Top-left tile URL ends /54/34.png.
const radarOffset = (svc: BasemapService) => svc.getBaseWindow(6, 8804, 13924, 512);
const RADAR_TL = '/54/34.png';

// Satellite, GOES-East, z=4 -> tile zoom 5. gx0 1700 = 6*256 + 164, gy0 3200 = 12*256 + 128 ->
// 3x3 tiles, offset (164, 128). Top-left tile URL ends /12/6.png.
const satellite = (svc: BasemapService) =>
  svc.getSatelliteWindow(SATELLITE_LAYERS['GOES-East'], 4, 1700, 3200, 512);
const SAT_TL = '/12/6.png';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('radar base window', () => {
  it('every features tile a 200 fully transparent PNG: tagged, not dropped', async () => {
    const result = await radarAligned(makeService(() => TRANSPARENT_TILE));
    expect(result.outlinesNotInView).toBe(true);
    expect('outlinesDropped' in result).toBe(false);
    expect('outlineDropCause' in result).toBe(false);
  });

  it('every features tile drawn: no tag', async () => {
    const result = await radarAligned(makeService(() => DRAWN_TILE));
    expect('outlinesNotInView' in result).toBe(false);
  });

  it('every features tile 404 (blank placeholders): tagged, not dropped', async () => {
    const result = await radarAligned(makeService(() => fail(NOT_FOUND)));
    expect(result.outlinesNotInView).toBe(true);
    expect('outlinesDropped' in result).toBe(false);
  });

  it('a features 503 drops the overlay as today, with no tag key', async () => {
    const result = await radarAligned(
      makeService((url) => (featuresAt('/54/34.png', url) ? fail(statusErr(503)) : TRANSPARENT_TILE))
    );
    expect(result.outlinesDropped).toBe(true);
    expect('outlinesNotInView' in result).toBe(false);
  });

  describe('crop proof (offset 100, 100)', () => {
    it.each([
      ['tile (0, 0)', 0, 0],
      ['tile (99, 100), one column left of the crop', 99, 100],
      ['tile (100, 99), one row above the crop', 100, 99]
    ])('one visible pixel at %s, outside the crop: tagged', async (_name, x, y) => {
      const pixel = onePixelTile(x, y);
      const result = await radarOffset(makeService((url) => (featuresAt(RADAR_TL, url) ? pixel : TRANSPARENT_TILE)));
      expect(result.outlinesNotInView).toBe(true);
    });

    it('one visible pixel at tile (100, 100), the crop\'s top-left corner: no tag', async () => {
      const pixel = onePixelTile(100, 100);
      const result = await radarOffset(makeService((url) => (featuresAt(RADAR_TL, url) ? pixel : TRANSPARENT_TILE)));
      expect('outlinesNotInView' in result).toBe(false);
    });
  });
});

describe('satellite window', () => {
  it('every features tile a 200 fully transparent PNG: tagged, features kept as an image', async () => {
    const out = await satellite(makeService(() => TRANSPARENT_TILE));
    expect(out.outlinesNotInView).toBe(true);
    expect(out.features).toBeInstanceOf(PNG);
    expect('outlineDropCause' in out).toBe(false);
    expect('outlineError' in out).toBe(false);
  });

  it('every features tile drawn: no tag', async () => {
    const out = await satellite(makeService(() => DRAWN_TILE));
    expect(out.features).toBeInstanceOf(PNG);
    expect('outlinesNotInView' in out).toBe(false);
  });

  it('every features tile 404 (blank placeholders): tagged', async () => {
    const out = await satellite(makeService(() => fail(NOT_FOUND)));
    expect(out.outlinesNotInView).toBe(true);
    expect(out.features).toBeInstanceOf(PNG);
  });

  it('a features 503 drops the overlay as today, with no tag key', async () => {
    const out = await satellite(
      makeService((url) => (featuresAt(SAT_TL, url) ? fail(statusErr(503)) : TRANSPARENT_TILE))
    );
    expect(out.features).toBeNull();
    expect(out.outlineDropCause).toEqual({ layer: FEATURES, status: 503 });
    expect('outlinesNotInView' in out).toBe(false);
  });

  describe('crop proof (offset 164, 128)', () => {
    it.each([
      ['tile (0, 0)', 0, 0],
      ['tile (163, 128), one column left of the crop', 163, 128],
      ['tile (164, 127), one row above the crop', 164, 127]
    ])('one visible pixel at %s, outside the crop: tagged', async (_name, x, y) => {
      const pixel = onePixelTile(x, y);
      const out = await satellite(makeService((url) => (featuresAt(SAT_TL, url) ? pixel : TRANSPARENT_TILE)));
      expect(out.outlinesNotInView).toBe(true);
    });

    it('one visible pixel at tile (164, 128), the crop\'s top-left corner: no tag', async () => {
      const pixel = onePixelTile(164, 128);
      const out = await satellite(makeService((url) => (featuresAt(SAT_TL, url) ? pixel : TRANSPARENT_TILE)));
      expect('outlinesNotInView' in out).toBe(false);
    });
  });
});
