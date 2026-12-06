/**
 * Unit tests for the satellite scan time BasemapService keeps with each tile
 * (src/services/basemap.ts): `getSatelliteWindow(...).scanTime` summarizes the
 * `layer-time-actual` header of the response each satellite tile came on, and a
 * cached tile returns the time stored with it (G7). The axios client is stubbed
 * (the seam basemap-satellite.test.ts uses).
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { PNG } from 'pngjs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: () => ({ get: (...args: unknown[]) => mockGet(...args) }),
    isAxiosError: (error: unknown) =>
      Boolean((error as { isAxiosError?: boolean } | null)?.isAxiosError),
  },
}));

import { BasemapService } from '../../src/services/basemap.js';
import { SATELLITE_LAYERS } from '../../src/services/gibs.js';
import { CacheConfig } from '../../src/config/cache.js';

const GIBS_BASE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const FEATURES = 'Reference_Features';
const GEOCOLOR_SET = 'GoogleMapsCompatible_Level7';
const LAYER = SATELLITE_LAYERS['GOES-East'];

const Z = 4;
const TILE_Z = 5;
// 3x3 window at tile zoom 5: x tiles 6..8, y tiles 12..14.
const WIN = { gx0: 1700, gy0: 3200, size: 512 };

function satUrl(x: number, y: number): string {
  return `${GIBS_BASE}/${LAYER.name}/default/${GEOCOLOR_SET}/${TILE_Z}/${y}/${x}.png`;
}

function solid(rgba: [number, number, number, number]): Buffer {
  const png = new PNG({ width: 256, height: 256 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return PNG.sync.write(png);
}

/** A 256 px PNG of pseudo-random opaque pixels: far above the 32 KiB tile cache bound. */
function noisy(): Buffer {
  let seed = 12345;
  const png = new PNG({ width: 256, height: 256 });
  for (let i = 0; i < png.data.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    png.data[i] = i % 4 === 3 ? 255 : seed & 0xff;
  }
  return PNG.sync.write(png);
}

const SAT_TILE = solid([0, 200, 0, 255]);
const CLEAR_TILE = solid([0, 0, 0, 0]);
const DRAWN_TILE = solid([255, 255, 255, 255]);

const NOW = Date.UTC(2026, 11, 6, 9, 0, 0);
const A = '2026-12-06T08:10:00Z';
const B = '2026-12-06T08:20:00Z';
const C = '2026-12-06T08:30:00Z';

/** A satellite tile's headers: a string value, `undefined` for no header, `null` for no headers object. */
type HeaderSpec = string | undefined | null;

/**
 * Route every request by URL. A satellite tile answers with `sat(url)` as its
 * `layer-time-actual` header; an outline tile carries `outlineTime` (if any).
 */
function route(sat: (u: string) => HeaderSpec, outlineTime?: string, outlineTile: Buffer = DRAWN_TILE): void {
  mockGet.mockImplementation((u: string) => {
    if (u.includes(`/${LAYER.name}/`)) {
      const value = sat(u);
      if (value === null) return Promise.resolve({ data: SAT_TILE, status: 200 });
      return Promise.resolve({
        data: SAT_TILE,
        status: 200,
        headers: value === undefined ? {} : { 'layer-time-actual': value },
      });
    }
    if (u.includes(`/${FEATURES}/`)) {
      return Promise.resolve({
        data: outlineTile,
        status: 200,
        headers: outlineTime === undefined ? {} : { 'layer-time-actual': outlineTime },
      });
    }
    return Promise.reject(new Error(`unexpected URL ${u}`));
  });
}

const mutableCache = (): { enabled: boolean } => CacheConfig as unknown as { enabled: boolean };
const savedEnabled = CacheConfig.enabled;

const fetchWindow = (service: BasemapService): ReturnType<BasemapService['getSatelliteWindow']> =>
  service.getSatelliteWindow(LAYER, Z, WIN.gx0, WIN.gy0, WIN.size);

describe('BasemapService satellite scan time', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mutableCache().enabled = true;
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(() => {
    mutableCache().enabled = savedEnabled;
  });

  it('gives a single time when every satellite tile reports the same scan', async () => {
    route(() => A);
    const out = await fetchWindow(new BasemapService());
    expect(out.scanTime).toEqual({ kind: 'single', at: new Date(A) });
  });

  it('gives the earliest and latest when one tile of nine came from another scan', async () => {
    const odd = satUrl(7, 13);
    route((u) => (u === odd ? C : A));
    const out = await fetchWindow(new BasemapService());
    expect(out.scanTime).toEqual({ kind: 'range', earliest: new Date(A), latest: new Date(C) });
  });

  it('keeps the scan time on the drawn-outlines return and on the outlines-not-in-view return', async () => {
    route(() => A);
    const drawn = await fetchWindow(new BasemapService());
    expect(drawn.features).not.toBeNull();
    expect(drawn.outlinesNotInView).toBeUndefined();
    expect(drawn.scanTime).toEqual({ kind: 'single', at: new Date(A) });

    route(() => B, undefined, CLEAR_TILE);
    const clear = await fetchWindow(new BasemapService());
    expect(clear.outlinesNotInView).toBe(true);
    expect(clear.scanTime).toEqual({ kind: 'single', at: new Date(B) });
  });

  it('gives a range across three distinct times in a non-uniform window', async () => {
    const early = satUrl(6, 12);
    const late = satUrl(8, 14);
    route((u) => (u === early ? A : u === late ? C : B));
    const out = await fetchWindow(new BasemapService());
    expect(out.scanTime).toEqual({ kind: 'range', earliest: new Date(A), latest: new Date(C) });
  });

  for (const [label, spec] of [
    ['no header', undefined],
    ['no headers object', null],
    ['an empty-string header', ''],
    ['an unreadable header', 'Sun, 06 Dec 2026 08:10:00 GMT'],
    ['a future header', '2026-12-06T09:30:00Z'],
  ] as const) {
    it(`gives none when one tile carries ${label}`, async () => {
      const odd = satUrl(8, 12);
      route((u) => (u === odd ? spec : A));
      const out = await fetchWindow(new BasemapService());
      expect(out.scanTime).toEqual({ kind: 'none' });
    });
  }

  it('reads nothing from outline tiles', async () => {
    route(() => A, C);
    const out = await fetchWindow(new BasemapService());
    expect(out.scanTime).toEqual({ kind: 'single', at: new Date(A) });
  });

  it('keeps the scan time on the outline-drop and outline-error branches', async () => {
    mockGet.mockImplementation((u: string) => {
      if (u.includes(`/${LAYER.name}/`)) {
        return Promise.resolve({ data: SAT_TILE, headers: { 'layer-time-actual': A } });
      }
      return Promise.reject(
        Object.assign(new Error('Request failed with status code 503'), { isAxiosError: true, response: { status: 503 } })
      );
    });
    const dropped = await fetchWindow(new BasemapService());
    expect(dropped.features).toBeNull();
    expect(dropped.outlineDropCause).toBeDefined();
    expect(dropped.scanTime).toEqual({ kind: 'single', at: new Date(A) });

    mockGet.mockImplementation((u: string) => {
      if (u.includes(`/${LAYER.name}/`)) {
        return Promise.resolve({ data: SAT_TILE, headers: { 'layer-time-actual': B } });
      }
      return Promise.reject(
        Object.assign(new Error('Request failed with status code 400'), { isAxiosError: true, response: { status: 400 } })
      );
    });
    const errored = await fetchWindow(new BasemapService());
    expect(errored.outlineError).toBeInstanceOf(Error);
    expect(errored.scanTime).toEqual({ kind: 'single', at: new Date(B) });
  });

  it('returns the stored time for a cached tile, not the time the upstream now answers', async () => {
    expect(SAT_TILE.length).toBeLessThanOrEqual(32 * 1024);
    const service = new BasemapService();
    route(() => A);
    const first = await fetchWindow(service);
    expect(first.scanTime).toEqual({ kind: 'single', at: new Date(A) });

    mockGet.mockClear();
    route(() => B);
    const second = await fetchWindow(service);
    expect(mockGet).not.toHaveBeenCalled();
    expect(second.scanTime).toEqual({ kind: 'single', at: new Date(A) });
  });

  it('re-fetches and carries the new time when caching is disabled', async () => {
    mutableCache().enabled = false;
    const service = new BasemapService();
    route(() => A);
    await fetchWindow(service);

    route(() => B);
    const second = await fetchWindow(service);
    expect(mockGet.mock.calls.filter((c) => (c[0] as string).includes(`/${LAYER.name}/`))).toHaveLength(18);
    expect(second.scanTime).toEqual({ kind: 'single', at: new Date(B) });
  });

  it('mixes a cached time with a fresh one tile by tile', async () => {
    // One tile above the 32 KiB cache bound is re-fetched each time; the other eight stay cached.
    const big = noisy();
    expect(big.length).toBeGreaterThan(32 * 1024);
    const bigUrl = satUrl(7, 13);
    const service = new BasemapService();
    const answer = (time: string) => (u: string) => {
      if (u.includes(`/${LAYER.name}/`)) {
        return Promise.resolve({ data: u === bigUrl ? big : SAT_TILE, headers: { 'layer-time-actual': time } });
      }
      return Promise.resolve({ data: CLEAR_TILE, headers: {} });
    };
    mockGet.mockImplementation(answer(A));
    await fetchWindow(service);

    mockGet.mockClear();
    mockGet.mockImplementation(answer(B));
    const out = await fetchWindow(service);
    expect(mockGet.mock.calls.map((c) => c[0] as string)).toEqual([bigUrl]);
    expect(out.scanTime).toEqual({ kind: 'range', earliest: new Date(A), latest: new Date(B) });
  });
});
