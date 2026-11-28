/**
 * Fixed error text for failed composite tile fetches (imagery-tile-error-text T2).
 *
 * Runs the real handler; only the network is faked. A failed tile reaches the
 * log through the composite warn's `error` field, so each row asserts that
 * field is exactly the fixed text and that no library or address text leaks.
 */

import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest';
import axios from 'axios';
import { PNG } from 'pngjs';
import { handleGetWeatherImagery } from '../../src/handlers/weatherImageryHandler.js';
import { rainViewerService } from '../../src/services/rainviewer.js';
import { basemapService } from '../../src/services/basemap.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ImageryContentBlock } from '../../src/types/imagery.js';

const UNUSED = {} as never;

const NOTE_TEXT = 'Composite map unavailable for this request';
const WARN_MESSAGE = 'Composite imagery unavailable, returning URL-based output';

function solidTile(size: number, rgba: [number, number, number, number]): Buffer {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return PNG.sync.write(png);
}

const BASE_TILE = solidTile(256, [40, 90, 180, 255]);
const FEATURES_TILE = solidTile(256, [20, 20, 20, 120]);
const RADAR_TILE_512 = solidTile(512, [0, 200, 255, 160]);

const P_RADAR = { latitude: 25.7617, longitude: -80.1918 }; // Miami
const P_BASE = { latitude: 47.6062, longitude: -122.3321 }; // Seattle
const P_CONTROL = { latitude: 39.7392, longitude: -104.9903 }; // Denver

type Client = { get: (...a: unknown[]) => Promise<unknown>; defaults: Record<string, unknown> };

function stubFeed(): void {
  const t = Math.floor(Date.now() / 1000) - 300;
  vi.spyOn((rainViewerService as unknown as { client: Client }).client, 'get')
    .mockResolvedValue({
      data: {
        version: '2.0',
        generated: t,
        host: 'https://tilecache.rainviewer.com',
        radar: { past: [{ time: t, path: '/v2/radar/1700000000' }] }
      },
      status: 200
    });
}

const basemapClient = (): Client =>
  (basemapService as unknown as { client: Client }).client;

function stubBasemap(
  override?: (url: string, layer: 'base' | 'features') => Buffer | Error | undefined
): void {
  vi.spyOn(basemapClient(), 'get').mockImplementation(async (...args: unknown[]) => {
    const url = args[0] as string;
    const layer = url.includes('OSM_Land_Water_Map')
      ? 'base'
      : url.includes('Reference_Features_15m')
        ? 'features'
        : undefined;
    if (!layer) throw new Error(`Unexpected GIBS URL in stub: ${url}`);
    const o = override?.(url, layer);
    if (o instanceof Error) throw o;
    return { data: o ?? (layer === 'base' ? BASE_TILE : FEATURES_TILE), status: 200 };
  });
}

async function run(point: { latitude: number; longitude: number }): Promise<{ content: ImageryContentBlock[] }> {
  const result = await handleGetWeatherImagery(
    { ...point, type: 'precipitation', composite: true },
    UNUSED as LocationStore,
    UNUSED as GeocodingService
  );
  return result as never;
}

const textOf = (r: { content: ImageryContentBlock[] }): string => {
  const b = r.content[0];
  return b && b.type === 'text' ? b.text : '';
};
const hasImage = (r: { content: ImageryContentBlock[] }): boolean =>
  r.content.some((b) => b.type === 'image');

const LEAKS = [
  'maxContentLength',
  'Request failed',
  'timeout of',
  'tilecache.rainviewer.com',
  '/512/',
  'zqloc7731'
];

/** Run one failing case; return the composite warn's `error` field. */
async function failingRun(
  point: { latitude: number; longitude: number }
): Promise<string | undefined> {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const result = await run(point);
  expect(textOf(result)).toContain(NOTE_TEXT);
  expect(hasImage(result)).toBe(false);
  const call = warn.mock.calls.find((c) => c[0] === WARN_MESSAGE);
  expect(call).toBeDefined();
  const serialized = JSON.stringify(warn.mock.calls);
  for (const leak of LEAKS) expect(serialized).not.toContain(leak);
  return (call?.[1] as { error?: unknown } | undefined)?.error as string | undefined;
}

/** CacheConfig is `as const`; the basemap reads `enabled` at call time, so the test flips it. */
const mutableCache = (): { enabled: boolean } => CacheConfig as unknown as { enabled: boolean };

describe('imagery tile failure error text', () => {
  let savedEnabled: boolean;
  beforeAll(() => {
    savedEnabled = CacheConfig.enabled;
    mutableCache().enabled = false;
  });
  afterAll(() => {
    mutableCache().enabled = savedEnabled;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('radar tile', () => {
    const rows: Array<[string, Record<string, unknown>, string]> = [
      [
        'oversize',
        { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 262145 exceeded' },
        'RainViewer radar tile too large'
      ],
      [
        '5xx with ERR_BAD_RESPONSE',
        { code: 'ERR_BAD_RESPONSE', message: 'Request failed with status code 503', response: { status: 503 } },
        'RainViewer radar tile returned status 503'
      ],
      [
        'maxContentLength text without the code',
        { message: 'maxContentLength size of 262145 exceeded' },
        'RainViewer radar tile fetch failed'
      ],
      [
        'ECONNABORTED',
        { code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' },
        'RainViewer radar tile fetch failed: ECONNABORTED'
      ],
      [
        'code that is not a constant',
        { code: 'zq lower 7731 text', message: 'x' },
        'RainViewer radar tile fetch failed'
      ]
    ];

    it.each(rows)('%s', async (_name, shape, expected) => {
      stubFeed();
      stubBasemap();
      vi.spyOn(axios, 'get').mockRejectedValue(Object.assign(new Error(String(shape.message)), shape));
      expect(await failingRun(P_RADAR)).toBe(expected);
    });

    it.each([301, 302, 307, 308])('redirect %i', async (status) => {
      stubFeed();
      stubBasemap();
      vi.spyOn(axios, 'get').mockRejectedValue(
        Object.assign(new Error('redirect'), {
          response: { status, headers: { location: 'https://zqloc7731.example/x' } }
        })
      );
      expect(await failingRun(P_RADAR)).toBe(`RainViewer radar tile returned status ${status}`);
    });
  });

  describe('base tile through the handler', () => {
    it('oversize base tile names only the layer', async () => {
      stubFeed();
      vi.spyOn(axios, 'get').mockResolvedValue({ data: RADAR_TILE_512, status: 200 });
      stubBasemap((url) =>
        url.includes('OSM_Land_Water_Map')
          ? Object.assign(new Error('maxContentLength size of 262145 exceeded'), {
              code: 'ERR_BAD_RESPONSE'
            })
          : undefined
      );
      expect(await failingRun(P_BASE)).toBe('GIBS basemap tile too large (OSM_Land_Water_Map)');
    });
  });

  describe('positive control', () => {
    it('renders the composite when every stub is valid', async () => {
      stubFeed();
      stubBasemap();
      vi.spyOn(axios, 'get').mockResolvedValue({ data: RADAR_TILE_512, status: 200 });
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const result = await run(P_CONTROL);
      expect(textOf(result)).toContain('**Composited map attached:**');
      expect(hasImage(result)).toBe(true);
    });
  });
});
