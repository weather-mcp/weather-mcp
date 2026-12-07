/**
 * Unit tests for the satellite branch of `composite: true` on get_weather_imagery
 * (`renderSatelliteComposite` and the satellite arm of `handleGetWeatherImagery`
 * in src/handlers/weatherImageryHandler.ts; .devdocs/plan-satellite-composite-impl.md T3).
 *
 * The basemap service is mocked at its module seam: the mock spreads the real
 * module (`importOriginal`), so `FEATURES_LAYER` is the production object, and
 * replaces only the `basemapService` singleton with `getSatelliteWindow` / `getBaseWindow` stubs. Every row that expects a
 * composite asserts the stub was reached (G70). `composite.ts` is real except
 * `encodePng`, wrapped for the over-cap row, as in imagery-composite.test.ts.
 *
 * `compositeCache` is module-level and lives for this file's module registry.
 * Every row that can write it uses its own point, so its window origin, and so
 * its cache key, is distinct (`pointAt(i)`); the rows that test the cache say
 * so. Expected values are literals (G160): zoom 4, TTL 600000, the GD6 copy.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PNG } from 'pngjs';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const { mockAxiosGet } = vi.hoisted(() => ({ mockAxiosGet: vi.fn() }));
vi.mock('axios', () => ({
  default: {
    get: (...args: unknown[]) => mockAxiosGet(...args),
    // importOriginal() of basemap.js constructs the real (unused) singleton's client.
    create: () => ({ get: () => Promise.reject(new Error('unmocked basemap client')) }),
  },
}));

const { mockGetPrecipitationRadar } = vi.hoisted(() => ({ mockGetPrecipitationRadar: vi.fn() }));
vi.mock('../../src/services/rainviewer.js', () => ({
  rainViewerService: {
    getPrecipitationRadar: (...args: unknown[]) => mockGetPrecipitationRadar(...args),
  },
}));

const { mockGetScanTime } = vi.hoisted(() => ({ mockGetScanTime: vi.fn() }));
const { mockGetSatelliteWindow, mockGetBaseWindow } = vi.hoisted(() => ({
  mockGetSatelliteWindow: vi.fn(),
  mockGetBaseWindow: vi.fn(),
}));
vi.mock('../../src/services/basemap.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/basemap.js')>();
  return {
    ...actual,
    basemapService: {
      getSatelliteWindow: (...args: unknown[]) => mockGetSatelliteWindow(...args),
      getBaseWindow: (...args: unknown[]) => mockGetBaseWindow(...args),
      getScanTime: (...args: unknown[]) => mockGetScanTime(...args),
    },
  };
});

const { mockEncodePng } = vi.hoisted(() => ({ mockEncodePng: vi.fn() }));
vi.mock('../../src/utils/composite.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/composite.js')>();
  mockEncodePng.mockImplementation(actual.encodePng);
  return {
    ...actual,
    encodePng: (png: PNG) => mockEncodePng(png),
  };
});

import {
  handleGetWeatherImagery,
  getWeatherImagery,
  formatWeatherImageryResponse,
} from '../../src/handlers/weatherImageryHandler.js';
import { SATELLITE_LAYERS } from '../../src/services/gibs.js';
import { latLonToGlobalPixel, centeredWindowOrigin } from '../../src/utils/composite.js';
import { CacheConfig } from '../../src/config/cache.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const locationStore = {} as unknown as LocationStore;
const geocodingService = {} as unknown as GeocodingService;

const NOW = new Date('2024-06-01T12:00:00Z');
const SIZE = 512;
/** Composite zoom: SATELLITE_TILE_ZOOM (5) − 1, as a literal (G160). */
const Z = 4;
const MIAMI = { latitude: 25.7617, longitude: -80.1918 };
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };

/** A distinct GOES-East point per row (0.5° steps ≈ 11 px at zoom 4), so every cache key differs. */
function pointAt(i: number): { latitude: number; longitude: number } {
  return { latitude: MIAMI.latitude, longitude: MIAMI.longitude + 0.5 * i };
}

type RGBA = [number, number, number, number];

function solid(rgba: RGBA): PNG {
  const png = new PNG({ width: SIZE, height: SIZE });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return png;
}

function setPixel(png: PNG, x: number, y: number, rgba: RGBA): void {
  const i = (y * png.width + x) * 4;
  png.data[i] = rgba[0];
  png.data[i + 1] = rgba[1];
  png.data[i + 2] = rgba[2];
  png.data[i + 3] = rgba[3];
}

function pixel(png: PNG, x: number, y: number): RGBA {
  const i = (y * png.width + x) * 4;
  return [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]];
}

const TRANSPARENT: RGBA = [0, 0, 0, 0];
const CLOUD: RGBA = [10, 150, 60, 255];
const COASTLINE: RGBA = [250, 0, 250, 255];

/** A window whose 17×17 coverage box around (256, 256) has exactly `n` opaque pixels, row-major; transparent elsewhere. */
function limbWindow(n: number): PNG {
  const png = solid(TRANSPARENT);
  let painted = 0;
  for (let y = 248; y <= 264 && painted < n; y++) {
    for (let x = 248; x <= 264 && painted < n; x++) {
      setPixel(png, x, y, CLOUD);
      painted++;
    }
  }
  return png;
}

function answerWith(
  satellite: () => PNG,
  features: () => PNG | null = () => {
    const png = solid(TRANSPARENT);
    setPixel(png, 100, 100, COASTLINE);
    return png;
  }
): void {
  mockGetSatelliteWindow.mockImplementation(() =>
    Promise.resolve({ satellite: satellite(), features: features() })
  );
}

function windowOrigin(p: { latitude: number; longitude: number }): { gx0: number; gy0: number } {
  const { gx, gy } = latLonToGlobalPixel(p.latitude, p.longitude, Z);
  return centeredWindowOrigin(gx, gy, SIZE, Z);
}

async function satelliteComposite(p: { latitude: number; longitude: number }) {
  return handleGetWeatherImagery(
    { latitude: p.latitude, longitude: p.longitude, type: 'satellite', composite: true },
    locationStore,
    geocodingService
  );
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  const first = result.content[0] as { type: 'text'; text: string };
  expect(first.type).toBe('text');
  return first.text;
}

function imageOf(result: { content: Array<{ type: string }> }): PNG {
  const block = result.content[1] as { type: 'image'; data: string; mimeType: string };
  expect(block).toMatchObject({ type: 'image', mimeType: 'image/png' });
  return PNG.sync.read(Buffer.from(block.data, 'base64'));
}

/** The GD6 attachment block, whole, from the newline before `**Composited map attached:**` to the end (G96). */
function attachmentBlock(sat: 'GOES-East' | 'GOES-West'): string {
  return [
    '',
    `**Composited map attached:** latest available ${sat} GeoColor scan at zoom 5, with coastlines and borders and a marker at the requested location.`,
    '',
    `*Satellite imagery: NOAA ${sat} ABI GeoColor. The tile service did not report the scan time.*`,
    "*Imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).*",
  ].join('\n');
}

const NO_COVERAGE_NOTE =
  '\n*No geostationary satellite coverage at this location; the composite needs a point in the Americas, the eastern Pacific, East Asia, Australia or the western Pacific.*\n';
const UNAVAILABLE_NOTE =
  '\n*Composite map unavailable for this request — the tile URLs and interactive-map link above still apply.*\n';
const WARN_MESSAGE = 'Composite imagery unavailable, returning URL-based output';

/** The text the non-composite path renders for the same point. */
async function plainSatelliteText(p: { latitude: number; longitude: number }): Promise<string> {
  const response = await getWeatherImagery({ latitude: p.latitude, longitude: p.longitude, type: 'satellite' });
  return formatWeatherImageryResponse(response, 'standard');
}

/** Satellite-key writes to the composite cache: [key, ttl]. */
function satelliteCacheWrites(spy: ReturnType<typeof vi.spyOn>): Array<[string, number]> {
  return (spy.mock.calls as Array<[string, unknown, number]>)
    .filter(([key]) => typeof key === 'string' && key.startsWith('satellite|'))
    .map(([key, , ttl]) => [key, ttl]);
}

let warnSpy: ReturnType<typeof vi.spyOn>;
let cacheSetSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mockAxiosGet.mockReset();
  mockGetPrecipitationRadar.mockReset();
  mockGetBaseWindow.mockReset();
  mockGetSatelliteWindow.mockReset();
  mockGetScanTime.mockReset();
  mockGetScanTime.mockResolvedValue(null);
  mockEncodePng.mockClear();
  answerWith(() => solid(CLOUD));
  warnSpy = vi.spyOn(logger, 'warn');
  cacheSetSpy = vi.spyOn(Cache.prototype, 'set');
});

afterEach(() => {
  warnSpy.mockRestore();
  cacheSetSpy.mockRestore();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('get_weather_imagery satellite composite', () => {
  it('Miami: [text, image], a 512×512 PNG marked at the centre, coastlines over GeoColor, GOES-East layer at zoom 4', async () => {
    const p = pointAt(0);
    const features = (): PNG => {
      const png = solid(TRANSPARENT);
      setPixel(png, 100, 100, COASTLINE);
      return png;
    };
    answerWith(() => solid(CLOUD), features);

    const result = await satelliteComposite(p);

    expect(result.content).toHaveLength(2);
    const image = imageOf(result);
    expect(image.width).toBe(512);
    expect(image.height).toBe(512);

    // Marker core at the centre (near-black), outline just past the core arm (near-white).
    const [cr, cg, cb] = pixel(image, 256, 256);
    expect(Math.max(cr, cg, cb)).toBeLessThan(30);
    const [or_, og, ob] = pixel(image, 260, 256);
    expect(Math.min(or_, og, ob)).toBeGreaterThan(225);

    // The features layer lies over the satellite; elsewhere the satellite shows.
    expect(pixel(image, 100, 100)).toEqual(COASTLINE);
    expect(pixel(image, 50, 50)).toEqual(CLOUD);

    const { gx0, gy0 } = windowOrigin(p);
    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(mockGetSatelliteWindow).toHaveBeenCalledWith(SATELLITE_LAYERS['GOES-East'], 4, gx0, gy0, 512);
    expect((mockGetSatelliteWindow.mock.calls[0][0] as { name: string }).name).toBe('GOES-East_ABI_GeoColor');
    expect(mockGetBaseWindow).not.toHaveBeenCalled();

    const text = textOf(result);
    const at = text.indexOf('\n**Composited map attached:**');
    expect(at).toBeGreaterThan(0);
    expect(text.slice(at)).toBe(attachmentBlock('GOES-East'));
    expect(text.slice(0, at)).toBe(await plainSatelliteText(p));
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a −122 point (Seattle) uses the GOES-West layer and the West attachment block', async () => {
    const result = await satelliteComposite(SEATTLE);

    expect(result.content).toHaveLength(2);
    const { gx0, gy0 } = windowOrigin(SEATTLE);
    expect(mockGetSatelliteWindow).toHaveBeenCalledWith(SATELLITE_LAYERS['GOES-West'], 4, gx0, gy0, 512);
    expect((mockGetSatelliteWindow.mock.calls[0][0] as { name: string }).name).toBe('GOES-West_ABI_GeoColor');

    const text = textOf(result);
    const at = text.indexOf('\n**Composited map attached:**');
    expect(at).toBeGreaterThan(0);
    expect(text.slice(at)).toBe(attachmentBlock('GOES-West'));
  });

  it('a fully transparent window (off-disk) gives the no-coverage note, no image, no warn', async () => {
    const p = pointAt(1);
    answerWith(() => solid(TRANSPARENT));

    const result = await satelliteComposite(p);

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(result.content).toHaveLength(1);
    const text = textOf(result);
    expect(text).toBe((await plainSatelliteText(p)) + NO_COVERAGE_NOTE);
    expect(text).not.toContain('Composite map unavailable');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a limb window with 145 of 289 box pixels opaque composites (GD4 through the handler)', async () => {
    answerWith(() => limbWindow(145));

    const result = await satelliteComposite(pointAt(2));

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(result.content).toHaveLength(2);
    expect(result.content[1].type).toBe('image');
  });

  it('a limb window with 144 of 289 box pixels opaque gives the no-coverage note', async () => {
    const p = pointAt(3);
    answerWith(() => limbWindow(144));

    const result = await satelliteComposite(p);

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(result.content).toHaveLength(1);
    expect(textOf(result)).toBe((await plainSatelliteText(p)) + NO_COVERAGE_NOTE);
  });

  it('an opaque black window (night ocean) is coverage: image block, not the note (G62)', async () => {
    answerWith(() => solid([0, 0, 0, 255]));

    const result = await satelliteComposite(pointAt(4));

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(result.content).toHaveLength(2);
    expect(result.content[1].type).toBe('image');
    expect(textOf(result).endsWith(NO_COVERAGE_NOTE)).toBe(false);
  });

  it('off-disk pixels inside a covered window render opaque black', async () => {
    answerWith(() => limbWindow(289));

    const result = await satelliteComposite(pointAt(5));

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    const image = imageOf(result);
    expect(pixel(image, 10, 10)).toEqual([0, 0, 0, 255]);
    expect(pixel(image, 500, 500)).toEqual([0, 0, 0, 255]);
    expect(pixel(image, 248, 248)).toEqual(CLOUD);
  });

  it('a getSatelliteWindow rejection degrades to the unavailable note with one warn, no throw', async () => {
    const p = pointAt(6);
    mockGetSatelliteWindow.mockRejectedValueOnce(
      new Error('GIBS basemap tile returned status 500 (GOES-East_ABI_GeoColor)')
    );

    const result = await satelliteComposite(p);

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(result.content).toHaveLength(1);
    expect(textOf(result)).toBe((await plainSatelliteText(p)) + UNAVAILABLE_NOTE);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toBe(WARN_MESSAGE);
    expect(result).not.toHaveProperty('isError');
  });

  it('an over-cap encode (1,000,001 bytes) degrades the same way and caches nothing', async () => {
    const p = pointAt(7);
    mockEncodePng.mockReturnValueOnce(Buffer.alloc(1_000_001));

    const result = await satelliteComposite(p);

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(mockEncodePng).toHaveBeenCalledTimes(1);
    expect(result.content).toHaveLength(1);
    expect(textOf(result)).toBe((await plainSatelliteText(p)) + UNAVAILABLE_NOTE);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toBe(WARN_MESSAGE);
    expect(satelliteCacheWrites(cacheSetSpy)).toEqual([]);
  });
});

describe('satellite composite cache', () => {
  it('with the coastline overlay unavailable, the image still renders, says so, warns once and is not cached', async () => {
    const p = pointAt(14);
    answerWith(() => solid(CLOUD), () => null);

    const first = await satelliteComposite(p);
    const text = textOf(first);
    expect(first.content).toHaveLength(2);
    expect(imageOf(first).width).toBe(512);
    expect(text).toContain(
      '**Composited map attached:** latest available GOES-East GeoColor scan at zoom 5, with a marker at the requested location. Coastlines and borders are left out: the outline layer could not be retrieved.'
    );
    expect(text).not.toContain('with coastlines and borders and a marker');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toBe('Satellite coastline overlay unavailable; composite rendered without it');
    expect(satelliteCacheWrites(cacheSetSpy)).toEqual([]);

    await satelliteComposite(p);
    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(2);
  });

  it('a second identical call is served from the cache, written at 600000 ms under the satellite key', async () => {
    const p = pointAt(8);
    const ttl = CacheConfig.ttl as unknown as { compositeImage: number };
    const originalCompositeTtl = ttl.compositeImage;
    // compositeImage is also 10 min; a sentinel makes "cached at compositeImage" diverge.
    ttl.compositeImage = 1234;
    try {
      const first = await satelliteComposite(p);
      const second = await satelliteComposite(p);

      expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
      expect((second.content[1] as { data: string }).data).toBe((first.content[1] as { data: string }).data);
      expect(textOf(second)).toBe(textOf(first));

      const { gx0, gy0 } = windowOrigin(p);
      expect(satelliteCacheWrites(cacheSetSpy)).toEqual([
        [`satellite|GOES-East_ABI_GeoColor|4|${gx0},${gy0}`, 600000],
      ]);
      expect(CacheConfig.ttl.satelliteTiles).toBe(600000);
    } finally {
      ttl.compositeImage = originalCompositeTtl;
    }
  });

  it('with CacheConfig.enabled false, both calls fetch and nothing is written', async () => {
    const config = CacheConfig as unknown as { enabled: boolean };
    const original = config.enabled;
    config.enabled = false;
    try {
      const p = pointAt(9);
      await satelliteComposite(p);
      await satelliteComposite(p);
      expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(2);
      expect(satelliteCacheWrites(cacheSetSpy)).toEqual([]);
    } finally {
      config.enabled = original;
    }
  });

  it('a no-coverage outcome is not cached: a repeat call fetches again', async () => {
    const p = pointAt(10);
    answerWith(() => solid(TRANSPARENT));

    await satelliteComposite(p);
    await satelliteComposite(p);

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(2);
    expect(satelliteCacheWrites(cacheSetSpy)).toEqual([]);
  });

  it('a radar composite and a satellite composite for the same point do not share an entry', async () => {
    const p = pointAt(11);
    mockGetPrecipitationRadar.mockResolvedValue([
      {
        url: 'https://tilecache.rainviewer.com/v2/radar/sat-share-1/512/6/17/27/2/1_1.png',
        timestamp: new Date(NOW.getTime() - 5 * 60_000),
        description: 'Test frame',
      },
    ]);
    mockAxiosGet.mockResolvedValue({ data: PNG.sync.write(solid(TRANSPARENT)) });
    mockGetBaseWindow.mockImplementation(() => Promise.resolve(solid([40, 120, 180, 255])));

    const radar = await handleGetWeatherImagery(
      { latitude: p.latitude, longitude: p.longitude, type: 'radar', composite: true },
      locationStore,
      geocodingService
    );
    expect(radar.content).toHaveLength(2);
    expect(mockGetBaseWindow).toHaveBeenCalledTimes(1);

    const satellite = await satelliteComposite(p);
    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(satellite.content).toHaveLength(2);
    expect((satellite.content[1] as { data: string }).data).not.toBe((radar.content[1] as { data: string }).data);
    expect(textOf(satellite)).toContain('GOES-East GeoColor scan at zoom 5');

    const keys = (cacheSetSpy.mock.calls as Array<[string]>).map(([key]) => key);
    expect(keys.filter((k) => k.startsWith('satellite|'))).toHaveLength(1);
    expect(keys.filter((k) => k.startsWith('https://tilecache.rainviewer.com/'))).toHaveLength(1);
  });
});

describe('satellite without composite is byte-identical', () => {
  it.each([
    ['absent', {}],
    ['false', { composite: false }],
  ])('composite %s: the formatter text, one block, getSatelliteWindow never called', async (_label, extra) => {
    const p = pointAt(12);
    const result = await handleGetWeatherImagery(
      { latitude: p.latitude, longitude: p.longitude, type: 'satellite', ...extra },
      locationStore,
      geocodingService
    );

    expect(result.content).toHaveLength(1);
    expect(textOf(result)).toBe(await plainSatelliteText(p));
    expect(mockGetSatelliteWindow).not.toHaveBeenCalled();
    expect(mockGetBaseWindow).not.toHaveBeenCalled();
  });
});
