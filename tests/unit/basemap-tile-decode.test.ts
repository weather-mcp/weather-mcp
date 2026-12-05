/**
 * An undecodable GIBS tile is refused before it is cached (BasemapService.fetchTile).
 *
 * The fixture is header-valid (assertTileHeader accepts it) but its IDAT stream is garbage, so
 * only a decode refuses it. Before the decode-at-fetch, such a tile was cached for the layer's
 * TTL and every composite that read it failed until the entry aged out.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { PNG } from 'pngjs';
import { deflateSync } from 'node:zlib';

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
import { assertTileHeader } from '../../src/utils/composite.js';
import { CacheConfig } from '../../src/config/cache.js';

const GIBS_BASE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const BASE_NAME = 'OSM_Land_Water_Map';
const BASE_SET = 'GoogleMapsCompatible_Level9';
const FEATURES_NAME = 'Reference_Features_15m';
const FEATURES_SET = 'GoogleMapsCompatible_Level13';
const GEOCOLOR_SET = 'GoogleMapsCompatible_Level7';

function crc32(data: Buffer): number {
  let c = ~0;
  for (const byte of data) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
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

/**
 * A 256 px PNG whose IDAT is a well-formed zlib stream of scanlines with an unknown filter type
 * (9). Chunk framing and CRCs stay valid, so the header check passes and pngjs always refuses it.
 * (Random bytes in place of the stream are not a reliable fixture: pngjs's sync inflate
 * accepted them on most reads.)
 */
function corruptIdat(good: Buffer): Buffer {
  const parts: Buffer[] = [good.subarray(0, 8)];
  let off = 8;
  while (off < good.length) {
    const len = good.readUInt32BE(off);
    const type = good.subarray(off + 4, off + 8).toString('latin1');
    if (type === 'IDAT') {
      const raw = Buffer.alloc(256 * (1 + 256 * 4));
      for (let row = 0; row < 256; row++) raw[row * (1 + 256 * 4)] = 9;
      const body = deflateSync(raw);
      const head = Buffer.alloc(8);
      head.writeUInt32BE(body.length, 0);
      head.write('IDAT', 4, 'latin1');
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])));
      parts.push(head, body, crc);
    } else {
      parts.push(good.subarray(off, off + 12 + len));
    }
    off += 12 + len;
  }
  return Buffer.concat(parts);
}

const BLUE: [number, number, number, number] = [0, 0, 255, 255];
const CLEAR: [number, number, number, number] = [0, 0, 0, 0];
const GOOD = solid(BLUE);
const BAD = corruptIdat(solid(BLUE));

// Radar zoom 6 -> tile zoom 7; a tile-aligned 512 px window is a 2x2 grid.
const Z = 6;
const CHILD_Z = 7;
const WIN = { gx0: 8704, gy0: 13824, size: 512 };
const CHILDREN: Array<[number, number]> = [[34, 54], [35, 54], [34, 55], [35, 55]];
const BAD_ADDRESS: [number, number] = [35, 54];

function url(layer: string, set: string, z: number, x: number, y: number): string {
  return `${GIBS_BASE}/${layer}/default/${set}/${z}/${y}/${x}.png`;
}

function countOf(u: string): number {
  return mockGet.mock.calls.filter((c) => c[0] === u).length;
}

/** Route by URL: `bad` answers BAD, everything else answers a healthy tile (or 404 when `missing`). */
function route(bad: Set<string>, missing: Set<string> = new Set()): void {
  mockGet.mockImplementation((u: string) => {
    if (missing.has(u)) {
      return Promise.reject(
        Object.assign(new Error('Request failed with status code 404'), {
          isAxiosError: true,
          response: { status: 404 },
        })
      );
    }
    if (bad.has(u)) return Promise.resolve({ data: BAD });
    if (u.includes(`/${FEATURES_NAME}/`)) return Promise.resolve({ data: solid(CLEAR) });
    return Promise.resolve({ data: GOOD });
  });
}

const mutableCache = (): { enabled: boolean } => CacheConfig as unknown as { enabled: boolean };
const savedEnabled = CacheConfig.enabled;

describe('an undecodable GIBS tile is refused before it is cached', () => {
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

  it('the fixture passes the header check and fails the decode (not vacuous)', () => {
    expect(() => assertTileHeader(BAD, 256)).not.toThrow();
    expect(() => PNG.sync.read(BAD)).toThrow();
    expect(() => PNG.sync.read(GOOD)).not.toThrow();
  });

  it('base layer: rejects with the fixed text and re-requests the bad tile; siblings stay cached', async () => {
    const badUrl = url(BASE_NAME, BASE_SET, CHILD_Z, BAD_ADDRESS[0], BAD_ADDRESS[1]);
    route(new Set([badUrl]));
    const service = new BasemapService();

    await expect(service.getBaseWindow(Z, WIN.gx0, WIN.gy0, WIN.size)).rejects.toThrow(
      /^GIBS basemap tile undecodable \(OSM_Land_Water_Map\)$/
    );
    await expect(service.getBaseWindow(Z, WIN.gx0, WIN.gy0, WIN.size)).rejects.toThrow(
      'GIBS basemap tile undecodable (OSM_Land_Water_Map)'
    );

    expect(countOf(badUrl)).toBe(2);
    for (const [x, y] of CHILDREN.filter(([cx, cy]) => !(cx === BAD_ADDRESS[0] && cy === BAD_ADDRESS[1]))) {
      expect(countOf(url(BASE_NAME, BASE_SET, CHILD_Z, x, y))).toBe(1);
    }
  });

  it('features layer: rejects loudly and is not dropped', async () => {
    const badUrl = url(FEATURES_NAME, FEATURES_SET, CHILD_Z, BAD_ADDRESS[0], BAD_ADDRESS[1]);
    route(new Set([badUrl]));
    const service = new BasemapService();

    let caught: unknown;
    try {
      const out = await service.getBaseWindow(Z, WIN.gx0, WIN.gy0, WIN.size);
      caught = out;
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe('GIBS basemap tile undecodable (Reference_Features_15m)');
    expect(caught).not.toHaveProperty('outlinesDropped');
    expect(countOf(badUrl)).toBe(1);
  });

  it('GeoColor tile through getSatelliteWindow: rejects with the GeoColor layer name', async () => {
    const layer = SATELLITE_LAYERS['GOES-East'];
    // Z=4 -> tile zoom 5; 3x3 window x 6..8, y 12..14.
    const badUrl = url(layer.name, GEOCOLOR_SET, 5, 7, 13);
    route(new Set([badUrl]));

    await expect(
      new BasemapService().getSatelliteWindow(layer, 4, 1700, 3200, 512)
    ).rejects.toThrow('GIBS basemap tile undecodable (GOES-East_ABI_GeoColor)');
  });

  it('the 404 placeholder for the optional layer is still cached (one request across two calls)', async () => {
    const missingUrl = url(FEATURES_NAME, FEATURES_SET, CHILD_Z, BAD_ADDRESS[0], BAD_ADDRESS[1]);
    route(new Set(), new Set([missingUrl]));
    const service = new BasemapService();

    await service.getBaseWindow(Z, WIN.gx0, WIN.gy0, WIN.size);
    await service.getBaseWindow(Z, WIN.gx0, WIN.gy0, WIN.size);

    expect(countOf(missingUrl)).toBe(1);
  });

  it('the thrown message carries no URL, host or tile address', async () => {
    const badUrl = url(BASE_NAME, BASE_SET, CHILD_Z, BAD_ADDRESS[0], BAD_ADDRESS[1]);
    route(new Set([badUrl]));
    let message = '';
    try {
      await new BasemapService().getBaseWindow(Z, WIN.gx0, WIN.gy0, WIN.size);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('https://');
    expect(message).not.toContain('gibs.earthdata');
    expect(message).not.toMatch(/\d+\/\d+\/\d+/);
  });
});
