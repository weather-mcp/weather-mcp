/**
 * Unit tests for BasemapService.getSatelliteWindow and SATELLITE_LAYERS
 * (src/services/basemap.ts). The axios client is stubbed (the seam
 * basemap.test.ts uses); fixture tiles are generated with pngjs.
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
const FEATURES = 'Reference_Features_15m';
const FEATURES_SET = 'GoogleMapsCompatible_Level13';
const GEOCOLOR_SET = 'GoogleMapsCompatible_Level7';

const Z = 4;
const TILE_Z = 5;
// 3x3 window at tile zoom 5: x tiles 6..8, y tiles 12..14.
const WIN = { gx0: 1700, gy0: 3200, size: 512 };
const TILES: Array<[number, number]> = [];
for (const y of [12, 13, 14]) for (const x of [6, 7, 8]) TILES.push([x, y]);

function url(layer: string, set: string, x: number, y: number): string {
  return `${GIBS_BASE}/${layer}/default/${set}/${TILE_Z}/${y}/${x}.png`;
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

function crc32(data: Buffer): number {
  let c = ~0;
  for (const byte of data) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

/** Insert one ancillary tEXt chunk of `total` bytes (12 + data) before IEND. */
function withTextChunk(png: Buffer, total: number): Buffer {
  const body = Buffer.concat([Buffer.from('tEXt'), Buffer.from('k\0'), Buffer.alloc(total - 12 - 2, 0x61)]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(total - 12);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  const iend = png.length - 12;
  return Buffer.concat([png.subarray(0, iend), len, body, crc, png.subarray(iend)]);
}

/** A valid 256 px PNG of exactly `target` bytes: noisy rows tuned below target, then trailing padding. */
function pngOfSize(target: number): Buffer {
  let seed = 12345;
  const rnd = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed & 0xff;
  };
  for (let rows = 256; rows > 0; rows--) {
    seed = 12345;
    const png = new PNG({ width: 256, height: 256 });
    for (let i = 0; i < rows * 256 * 4; i++) png.data[i] = rnd();
    for (let i = rows * 256 * 4; i < png.data.length; i += 4) png.data[i + 3] = 255;
    const buf = PNG.sync.write(png);
    if (buf.length <= target - 13) {
      return withTextChunk(buf, target - buf.length);
    }
  }
  throw new Error('could not build fixture');
}

const OPAQUE_GREEN: [number, number, number, number] = [0, 200, 0, 255];
const HALF: [number, number, number, number] = [10, 20, 30, 128];
const CLEAR: [number, number, number, number] = [0, 0, 0, 0];

function httpError(status: number): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status },
  });
}

/** Route every request by URL; `overrides` replaces a URL's answer (Buffer or Error). */
function route(
  layerName: string,
  satTile: Buffer,
  overrides: Map<string, Buffer | Error> = new Map()
): void {
  mockGet.mockImplementation((u: string) => {
    const o = overrides.get(u);
    if (o instanceof Error) return Promise.reject(o);
    if (o) return Promise.resolve({ data: o });
    if (u.includes(`/${layerName}/`)) return Promise.resolve({ data: satTile });
    if (u.includes(`/${FEATURES}/`)) return Promise.resolve({ data: solid(CLEAR) });
    return Promise.reject(new Error(`unexpected URL ${u}`));
  });
}

const mutableCache = (): { enabled: boolean } => CacheConfig as unknown as { enabled: boolean };
const savedEnabled = CacheConfig.enabled;

function setSpy(service: BasemapService): ReturnType<typeof vi.fn> {
  const cache = (service as unknown as { cache: { set: (...a: unknown[]) => void } }).cache;
  const original = cache.set.bind(cache);
  const spy = vi.fn((...a: unknown[]) => original(...a));
  cache.set = spy as unknown as typeof cache.set;
  return spy;
}

describe('BasemapService.getSatelliteWindow', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mutableCache().enabled = true;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(() => {
    mutableCache().enabled = savedEnabled;
  });

  it('declares both GeoColor layers on Level7, volatile and required', () => {
    for (const [sat, name] of [['GOES-East', 'GOES-East_ABI_GeoColor'], ['GOES-West', 'GOES-West_ABI_GeoColor']] as const) {
      expect(SATELLITE_LAYERS[sat].name).toBe(name);
      expect(SATELLITE_LAYERS[sat].matrixSet).toBe(GEOCOLOR_SET);
      expect(SATELLITE_LAYERS[sat].volatile).toBe(true);
      expect(SATELLITE_LAYERS[sat].optional).toBeUndefined();
    }
  });

  for (const sat of ['GOES-East', 'GOES-West'] as const) {
    it(`requests ${sat} GeoColor at Level7 and features at Level13, y before x`, async () => {
      const layer = SATELLITE_LAYERS[sat];
      route(layer.name, solid(OPAQUE_GREEN));
      await new BasemapService().getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size);

      const urls = mockGet.mock.calls.map(c => c[0] as string);
      expect(urls).toHaveLength(18);
      for (const [x, y] of TILES) {
        expect(urls).toContain(url(layer.name, GEOCOLOR_SET, x, y));
        expect(urls).toContain(url(FEATURES, FEATURES_SET, x, y));
      }
      for (const call of mockGet.mock.calls) {
        expect(call[1]).toEqual(expect.objectContaining({ responseType: 'arraybuffer' }));
      }
    });
  }

  it('keeps source alpha on the satellite image and returns size-square images', async () => {
    const layer = SATELLITE_LAYERS['GOES-East'];
    route(layer.name, solid(HALF));
    const out = await new BasemapService().getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size);

    expect(out.features).not.toBeNull();
    const features = out.features as PNG;
    for (const img of [out.satellite, features]) {
      expect(img.width).toBe(512);
      expect(img.height).toBe(512);
    }
    const i = (100 * 512 + 100) * 4;
    expect([...out.satellite.data.slice(i, i + 4)]).toEqual(HALF);
    expect(features.data[i + 3]).toBe(0);
  });

  it('caches GeoColor at 600000 ms and features at 86400000 ms, honouring the clock', async () => {
    const layer = SATELLITE_LAYERS['GOES-East'];
    route(layer.name, solid(OPAQUE_GREEN));
    let now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const service = new BasemapService();
    const set = setSpy(service);

    await service.getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size);
    const ttlFor = (name: string): unknown[] =>
      set.mock.calls.filter(c => (c[0] as string).startsWith(`${name}/`)).map(c => c[2]);
    expect(ttlFor(layer.name)).toHaveLength(9);
    expect(new Set(ttlFor(layer.name))).toEqual(new Set([600000]));
    expect(new Set(ttlFor(FEATURES))).toEqual(new Set([86400000]));

    const countFor = (name: string): number =>
      mockGet.mock.calls.filter(c => (c[0] as string).includes(`/${name}/`)).length;

    mockGet.mockClear();
    now += 599_999;
    await service.getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size);
    expect(mockGet).not.toHaveBeenCalled();

    mockGet.mockClear();
    now += 2; // 600,001 ms after the write
    await service.getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size);
    expect(countFor(layer.name)).toBe(9);
    expect(countFor(FEATURES)).toBe(0);
  });

  it('uses but does not cache a GeoColor tile of 32,769 bytes', async () => {
    const layer = SATELLITE_LAYERS['GOES-East'];
    const big = pngOfSize(32769);
    expect(big.length).toBe(32769);
    const bigUrl = url(layer.name, GEOCOLOR_SET, 7, 13);
    route(layer.name, solid(OPAQUE_GREEN), new Map([[bigUrl, big]]));
    const service = new BasemapService();

    await service.getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size);
    mockGet.mockClear();
    await service.getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size);
    const urls = mockGet.mock.calls.map(c => c[0] as string);
    expect(urls).toEqual([bigUrl]);
  });

  it('does no cache read or write when caching is disabled', async () => {
    mutableCache().enabled = false;
    const layer = SATELLITE_LAYERS['GOES-East'];
    route(layer.name, solid(OPAQUE_GREEN));
    const service = new BasemapService();
    const set = setSpy(service);
    const cache = (service as unknown as { cache: { get: (k: string) => unknown } }).cache;
    const get = vi.spyOn(cache, 'get');

    await service.getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size);
    await service.getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size);
    expect(set).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(mockGet).toHaveBeenCalledTimes(36);
  });

  it('rejects on a GeoColor 404 (not optional) but tolerates a features 404', async () => {
    const layer = SATELLITE_LAYERS['GOES-West'];
    route(layer.name, solid(OPAQUE_GREEN), new Map([[url(layer.name, GEOCOLOR_SET, 7, 13), httpError(404)]]));
    await expect(
      new BasemapService().getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size)
    ).rejects.toThrow('GIBS basemap tile returned status 404 (GOES-West_ABI_GeoColor)');

    mockGet.mockReset();
    route(layer.name, solid(OPAQUE_GREEN), new Map([[url(FEATURES, FEATURES_SET, 7, 13), httpError(404)]]));
    const out = await new BasemapService().getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size);
    expect(out.satellite.width).toBe(512);
  });

  it('a features 500 leaves the overlay out (features: null) instead of rejecting; GeoColor still answers', async () => {
    const layer = SATELLITE_LAYERS['GOES-East'];
    route(layer.name, solid(OPAQUE_GREEN), new Map([[url(FEATURES, FEATURES_SET, 7, 13), httpError(500)]]));
    const out = await new BasemapService().getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size);
    expect(out.features).toBeNull();
    expect(out.satellite.width).toBe(512);
  });

  it('rejects a GeoColor 500 with fixed text and no URL', async () => {
    const layer = SATELLITE_LAYERS['GOES-East'];
    route(layer.name, solid(OPAQUE_GREEN), new Map([[url(layer.name, GEOCOLOR_SET, 6, 12), httpError(500)]]));
    const err = await new BasemapService()
      .getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size)
      .catch((e: Error) => e);
    expect((err as Error).message).toBe('GIBS basemap tile returned status 500 (GOES-East_ABI_GeoColor)');
    expect((err as Error).message).not.toContain('gibs.earthdata');
  });

  it('rejects z = 7 with the zoom message and makes no request', async () => {
    const layer = SATELLITE_LAYERS['GOES-East'];
    route(layer.name, solid(OPAQUE_GREEN));
    await expect(
      new BasemapService().getSatelliteWindow(layer, 7, 0, 0, 512)
    ).rejects.toThrow('Satellite tile zoom out of range (GOES-East_ABI_GeoColor)');
    expect(mockGet).not.toHaveBeenCalled();
  });
});

describe('BasemapService.getSatelliteWindow (Himawari-9)', () => {
  const HIMAWARI = 'Himawari_AHI_Band13_Clean_Infrared';
  const HIMAWARI_SET = 'GoogleMapsCompatible_Level6';

  beforeEach(() => {
    mockGet.mockReset();
    mutableCache().enabled = true;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(() => {
    mutableCache().enabled = savedEnabled;
  });

  it('declares the Himawari-9 Band 13 layer on Level6 (max zoom 6), volatile and required', () => {
    const layer = SATELLITE_LAYERS['Himawari-9'];
    expect(layer).toEqual({ name: HIMAWARI, matrixSet: HIMAWARI_SET, maxZoom: 6, volatile: true });
  });

  it('requests the Himawari layer at Level6 and features at Level13, y before x, cached at satelliteTiles', async () => {
    const layer = SATELLITE_LAYERS['Himawari-9'];
    route(layer.name, solid(OPAQUE_GREEN));
    const service = new BasemapService();
    const set = setSpy(service);
    await service.getSatelliteWindow(layer, Z, WIN.gx0, WIN.gy0, WIN.size);

    const urls = mockGet.mock.calls.map(c => c[0] as string);
    expect(urls).toHaveLength(18);
    for (const [x, y] of TILES) {
      expect(urls).toContain(url(HIMAWARI, HIMAWARI_SET, x, y));
      expect(urls).toContain(url(FEATURES, FEATURES_SET, x, y));
    }
    expect(urls.some(u => u.includes('Level7'))).toBe(false);

    const ttlFor = (name: string): unknown[] =>
      set.mock.calls.filter(c => (c[0] as string).startsWith(`${name}/`)).map(c => c[2]);
    expect(ttlFor(HIMAWARI)).toHaveLength(9);
    expect(new Set(ttlFor(HIMAWARI))).toEqual(new Set([CacheConfig.ttl.satelliteTiles]));
    expect(new Set(ttlFor(FEATURES))).toEqual(new Set([CacheConfig.ttl.basemapTiles]));
  });

  it('accepts tile zoom 6 (z = 5) and rejects tile zoom 7 (z = 6) with the layer named, no request', async () => {
    const layer = SATELLITE_LAYERS['Himawari-9'];
    route(layer.name, solid(OPAQUE_GREEN));
    const out = await new BasemapService().getSatelliteWindow(layer, 5, 0, 0, 512);
    expect(out.satellite.width).toBe(512);
    expect(mockGet.mock.calls.map(c => c[0] as string).every(u => !u.includes(`/${HIMAWARI}/`) || u.includes(`/${HIMAWARI_SET}/6/`))).toBe(true);

    mockGet.mockReset();
    route(layer.name, solid(OPAQUE_GREEN));
    await expect(
      new BasemapService().getSatelliteWindow(layer, 6, 0, 0, 512)
    ).rejects.toThrow('Satellite tile zoom out of range (Himawari_AHI_Band13_Clean_Infrared)');
    expect(mockGet).not.toHaveBeenCalled();
  });
});
