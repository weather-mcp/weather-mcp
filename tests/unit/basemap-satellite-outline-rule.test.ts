/**
 * The satellite outline layer follows the radar drop rule (BasemapService.getSatelliteWindow).
 *
 * An upstream outline failure (5xx, timeout, connection, broken body) drops the overlay:
 * `features: null` with the cause (`{ layer, status } | { layer, code }`). Any other outline
 * failure (other 4xx, 3xx, oversize, undecodable) does not reject the call: the GeoColor window
 * is still returned, with the fixed-text Error as `outlineError`, so the handler can test
 * coverage first. A GeoColor failure still rejects. The service never logs a drop; the handler
 * does, once the map is served.
 *
 * The axios client is stubbed at the module seam, as in basemap-satellite.test.ts (helpers
 * copied, not imported). Literal statuses, codes and texts throughout (G160).
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi, type MockInstance } from 'vitest';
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
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';

const GIBS_BASE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const FEATURES = 'Reference_Features_15m';
const FEATURES_SET = 'GoogleMapsCompatible_Level13';
const GEOCOLOR_SET = 'GoogleMapsCompatible_Level7';
const LAYER = SATELLITE_LAYERS['GOES-East'];

const Z = 4;
const TILE_Z = 5;
// 3x3 window at tile zoom 5: x tiles 6..8, y tiles 12..14.
const WIN = { gx0: 1700, gy0: 3200, size: 512 };

function url(layer: string, set: string, x: number, y: number): string {
  return `${GIBS_BASE}/${layer}/default/${set}/${TILE_Z}/${y}/${x}.png`;
}

const featuresUrl = (x: number, y: number): string => url(FEATURES, FEATURES_SET, x, y);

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

/** Header-valid, undecodable: the IDAT is a valid zlib stream of rows with filter type 9 (copied from basemap-tile-decode.test.ts). */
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

const OPAQUE_GREEN: [number, number, number, number] = [0, 200, 0, 255];
const CLEAR: [number, number, number, number] = [0, 0, 0, 0];

function httpError(status: number): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status },
  });
}

/** One URL's answer: a tile, a rejection reason, or a pending promise the test settles. */
type Answer = { data: Buffer } | { reject: unknown } | { pending: Promise<never> };

function route(overrides: Map<string, Answer> = new Map()): void {
  mockGet.mockImplementation((u: string) => {
    const o = overrides.get(u);
    if (o !== undefined) {
      if ('reject' in o) return Promise.reject(o.reject);
      if ('pending' in o) return o.pending;
      return Promise.resolve({ data: o.data });
    }
    if (u.includes(`/${LAYER.name}/`)) return Promise.resolve({ data: solid(OPAQUE_GREEN) });
    if (u.includes(`/${FEATURES}/`)) return Promise.resolve({ data: solid(CLEAR) });
    return Promise.reject(new Error(`unexpected URL ${u}`));
  });
}

const run = () => new BasemapService().getSatelliteWindow(LAYER, Z, WIN.gx0, WIN.gy0, WIN.size);

const mutableCache = (): { enabled: boolean } => CacheConfig as unknown as { enabled: boolean };
const savedEnabled = CacheConfig.enabled;
const urlish = [/https:\/\//, /gibs\.earthdata/, /\d+\/\d+\/\d+/];

let warn: MockInstance<typeof logger.warn>;

beforeEach(() => {
  mockGet.mockReset();
  mutableCache().enabled = true;
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  // (i) the service never logs a drop or an outline failure, in any row.
  expect(warn).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});
afterAll(() => {
  mutableCache().enabled = savedEnabled;
});

describe('an upstream outline failure drops the overlay with its cause', () => {
  it('(a) a features 500: features null, cause { layer, status: 500 }, GeoColor present', async () => {
    route(new Map([[featuresUrl(7, 13), { reject: httpError(500) }]]));
    const out = await run();
    expect(out.features).toBeNull();
    expect(out.outlineDropCause).toEqual({ layer: FEATURES, status: 500 });
    expect('outlineError' in out).toBe(false);
    expect(out.satellite.width).toBe(512);
    expect(out.satellite.height).toBe(512);
  });

  it('(b) a timeout with no response: cause { layer, code: ECONNABORTED } and no status key', async () => {
    const timeout = Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED', isAxiosError: true });
    route(new Map([[featuresUrl(6, 12), { reject: timeout }]]));
    const out = await run();
    expect(out.features).toBeNull();
    expect(out.outlineDropCause).toEqual({ layer: FEATURES, code: 'ECONNABORTED' });
    expect(out.outlineDropCause !== undefined && 'status' in out.outlineDropCause).toBe(false);
    expect('outlineError' in out).toBe(false);
  });
});

describe('any other outline failure is returned as outlineError, beside the GeoColor window', () => {
  it.each([
    ['(c) a 400', { reject: httpError(400) }, `GIBS basemap tile returned status 400 (${FEATURES})`],
    ['(d) a 301', { reject: httpError(301) }, `GIBS basemap tile returned status 301 (${FEATURES})`],
    [
      '(e) an oversize answer',
      { reject: { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 262145 exceeded' } },
      `GIBS basemap tile too large (${FEATURES})`,
    ],
    ['(f) an undecodable tile', { data: corruptIdat(solid(CLEAR)) }, `GIBS basemap tile undecodable (${FEATURES})`],
  ] as Array<[string, Answer, string]>)('%s: features null, outlineError carries the fixed text, no drop cause', async (_name, answer, text) => {
    route(new Map([[featuresUrl(7, 13), answer]]));
    const out = await run();
    expect(out.features).toBeNull();
    expect(out.outlineError).toBeInstanceOf(Error);
    expect(out.outlineError?.message).toBe(text);
    for (const re of urlish) expect(out.outlineError?.message).not.toMatch(re);
    expect('outlineDropCause' in out).toBe(false);
    expect(out.satellite.width).toBe(512);
  });

  it.each([
    ['400 settles first, then 503', true],
    ['503 settles first, then 400', false],
  ])('(g) a 400 beside a 503 gives the 400 text (%s)', async (_name, fourHundredFirst) => {
    let rejectA!: (e: unknown) => void;
    let rejectB!: (e: unknown) => void;
    const a = new Promise<never>((_, rej) => { rejectA = rej; });
    const b = new Promise<never>((_, rej) => { rejectB = rej; });
    // (6,12) is first in address order and carries the 503; (8,14) is last and carries the 400.
    route(new Map<string, Answer>([
      [featuresUrl(6, 12), { pending: a }],
      [featuresUrl(8, 14), { pending: b }],
    ]));
    const pending = run();
    await vi.waitFor(() => {
      expect(mockGet.mock.calls.filter((c) => String(c[0]).includes(FEATURES)).length).toBe(9);
    });
    if (fourHundredFirst) {
      rejectB(httpError(400));
      await Promise.resolve();
      rejectA(httpError(503));
    } else {
      rejectA(httpError(503));
      await Promise.resolve();
      rejectB(httpError(400));
    }
    const out = await pending;
    expect(out.features).toBeNull();
    expect(out.outlineError?.message).toBe(`GIBS basemap tile returned status 400 (${FEATURES})`);
    expect('outlineDropCause' in out).toBe(false);
  });

  it('a GeoColor 500 beside an outline 400 still rejects the whole call with the GeoColor text', async () => {
    route(new Map<string, Answer>([
      [url(LAYER.name, GEOCOLOR_SET, 7, 13), { reject: httpError(500) }],
      [featuresUrl(7, 13), { reject: httpError(400) }],
    ]));
    await expect(run()).rejects.toThrow(/^GIBS basemap tile returned status 500 \(GOES-East_ABI_GeoColor\)$/);
  });
});

describe('a healthy outline layer', () => {
  it('(h) all tiles 200: features present, neither outlineDropCause nor outlineError key', async () => {
    route();
    const out = await run();
    expect(out.features).not.toBeNull();
    expect(out.features?.width).toBe(512);
    expect('outlineDropCause' in out).toBe(false);
    expect('outlineError' in out).toBe(false);
  });
});
