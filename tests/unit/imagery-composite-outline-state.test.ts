/**
 * The composite's third outline state: the outline layer was fetched but draws nothing inside the
 * window (`outlinesNotInView: true` on the service's window, set in src/services/basemap.ts). The
 * attachment line says so on both composite paths, and the composite cache stores the state with
 * the PNG, so a hit re-serves the same sentence rather than defaulting to "drawn"
 * (.devdocs/plan-composite-outline-layer-impl.md T4).
 *
 * The dropped state (uncached, "left out" sentence) is locked by imagery-composite-outlines.test.ts
 * and imagery-satellite-composite.test.ts; it is not repeated here.
 *
 * The basemap service is stubbed at its module seam, as imagery-satellite-composite.test.ts does.
 * `compositeCache` is module-level: every row uses its own frame id or point, so its key differs.
 * Assertions read the `**Composited map attached:**` line, not the whole text (G62).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PNG } from 'pngjs';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ImageryFrame } from '../../src/types/imagery.js';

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

import { handleGetWeatherImagery } from '../../src/handlers/weatherImageryHandler.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';

const locationStore = {} as unknown as LocationStore;
const geocodingService = {} as unknown as GeocodingService;
const NOW = new Date('2024-06-01T12:00:00Z');
const SIZE = 512;
const MIAMI = { latitude: 25.7617, longitude: -80.1918 };
const TOKYO = { latitude: 35.6762, longitude: 139.6503 };

type RGBA = [number, number, number, number];
const TRANSPARENT: RGBA = [0, 0, 0, 0];
const CLOUD: RGBA = [10, 150, 60, 255];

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

const NONE_IN_VIEW = 'No coastline or border outlines show in this view.';

// ---------------------------------------------------------------------------
// Radar
// ---------------------------------------------------------------------------

function makeFrame(id: string): ImageryFrame {
  return {
    url: `https://tilecache.rainviewer.com/v2/radar/${id}/512/6/17/27/2/1_1.png`,
    timestamp: new Date(NOW.getTime() - 5 * 60_000),
    description: 'Test frame',
  };
}

const base = (): PNG => solid([40, 120, 180, 255]);
const notInViewBase = (): PNG => Object.assign(base(), { outlinesNotInView: true as const });

const RADAR_DRAWN_TAIL =
  'rendered over a NASA GIBS base map with a marker at the requested location.';

async function radar(id: string) {
  mockGetPrecipitationRadar.mockResolvedValue([makeFrame(id)]);
  return handleGetWeatherImagery(
    { ...MIAMI, type: 'precipitation', composite: true },
    locationStore,
    geocodingService
  );
}

// ---------------------------------------------------------------------------
// Satellite
// ---------------------------------------------------------------------------

/** A distinct point per row (0.5° steps), so every satellite cache key differs. */
function near(p: { latitude: number; longitude: number }, i: number): { latitude: number; longitude: number } {
  return { latitude: p.latitude, longitude: p.longitude + 0.5 * i };
}

/** A covered window whose features image is present and tagged as drawing nothing in view. */
function answerNotInView(): void {
  mockGetSatelliteWindow.mockImplementation(() =>
    Promise.resolve({ satellite: solid(CLOUD), features: solid(TRANSPARENT), outlinesNotInView: true })
  );
}

async function satellite(p: { latitude: number; longitude: number }) {
  return handleGetWeatherImagery(
    { latitude: p.latitude, longitude: p.longitude, type: 'satellite', composite: true },
    locationStore,
    geocodingService
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Result = Awaited<ReturnType<typeof handleGetWeatherImagery>>;

function attachmentLine(result: Result): string {
  const block = result.content[0];
  if (block.type !== 'text') throw new Error('expected a text block first');
  const line = block.text.split('\n').find((l) => l.startsWith('**Composited map attached:**'));
  if (line === undefined) throw new Error('no attachment line');
  return line;
}

function expectImage(result: Result): void {
  expect(result.content).toHaveLength(2);
  expect(result.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
}

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mockAxiosGet.mockReset();
  mockAxiosGet.mockResolvedValue({ data: PNG.sync.write(solid(TRANSPARENT)) });
  mockGetPrecipitationRadar.mockReset();
  mockGetBaseWindow.mockReset();
  mockGetSatelliteWindow.mockReset();
  mockGetScanTime.mockReset();
  mockGetScanTime.mockResolvedValue(null);
  warnSpy = vi.spyOn(logger, 'warn');
});

afterEach(() => {
  warnSpy.mockRestore();
  vi.useRealTimers();
});

describe('radar composite whose outline layer draws nothing in view', () => {
  it('ends the attachment line with the none-in-view sentence, attaches the image and warns nothing', async () => {
    mockGetBaseWindow.mockImplementation(() => Promise.resolve(notInViewBase()));
    const result = await radar('state-r1');

    expect(mockGetBaseWindow).toHaveBeenCalledTimes(1);
    expectImage(result);
    const line = attachmentLine(result);
    expect(line.endsWith(`${RADAR_DRAWN_TAIL} ${NONE_IN_VIEW}`)).toBe(true);
    expect(line).not.toContain('left out');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('is cached, and a hit carries the same sentence', async () => {
    mockGetBaseWindow.mockImplementation(() => Promise.resolve(notInViewBase()));
    const first = attachmentLine(await radar('state-r2'));
    const hit = await radar('state-r2');

    expect(mockGetBaseWindow).toHaveBeenCalledTimes(1);
    expectImage(hit);
    expect(attachmentLine(hit)).toBe(first);
    expect(attachmentLine(hit).endsWith(`${RADAR_DRAWN_TAIL} ${NONE_IN_VIEW}`)).toBe(true);
  });

  it('a drawn map cached then hit carries no outline sentence', async () => {
    mockGetBaseWindow.mockImplementation(() => Promise.resolve(base()));
    await radar('state-r3');
    const hit = await radar('state-r3');

    expect(mockGetBaseWindow).toHaveBeenCalledTimes(1);
    expect(attachmentLine(hit).endsWith(RADAR_DRAWN_TAIL)).toBe(true);
  });

  it('with CacheConfig.enabled false, a none-in-view map is not written: a repeat call fetches again', async () => {
    const config = CacheConfig as unknown as { enabled: boolean };
    const original = config.enabled;
    config.enabled = false;
    try {
      mockGetBaseWindow.mockImplementation(() => Promise.resolve(notInViewBase()));
      await radar('state-r4');
      await radar('state-r4');
      expect(mockGetBaseWindow).toHaveBeenCalledTimes(2);
    } finally {
      config.enabled = original;
    }
    // Written by neither call: with the cache back on, the next call still fetches.
    await radar('state-r4');
    expect(mockGetBaseWindow).toHaveBeenCalledTimes(3);
  });
});

describe('satellite composite whose outline layer draws nothing in view', () => {
  const GOES_LINE =
    '**Composited map attached:** latest available GOES-East GeoColor scan at zoom 5, with a marker at the requested location. No coastline or border outlines show in this view.';
  const HIMAWARI_LINE =
    '**Composited map attached:** latest available Himawari-9 clean infrared (Band 13) scan at zoom 5, with a marker at the requested location. No coastline or border outlines show in this view.';

  it('GOES: the none-in-view wording, image attached, no warn; cached and re-served the same', async () => {
    answerNotInView();
    const p = near(MIAMI, 1);
    const first = await satellite(p);

    expectImage(first);
    expect(attachmentLine(first)).toBe(GOES_LINE);
    expect(warnSpy).not.toHaveBeenCalled();

    const hit = await satellite(p);
    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expectImage(hit);
    expect(attachmentLine(hit)).toBe(GOES_LINE);
  });

  it('Himawari-9: the none-in-view wording; cached and re-served the same', async () => {
    answerNotInView();
    const p = near(TOKYO, 1);
    const first = await satellite(p);

    expectImage(first);
    expect(attachmentLine(first)).toBe(HIMAWARI_LINE);

    const hit = await satellite(p);
    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(attachmentLine(hit)).toBe(HIMAWARI_LINE);
  });

  it('with CacheConfig.enabled false, a none-in-view map is not written: a repeat call fetches again', async () => {
    answerNotInView();
    const p = near(MIAMI, 2);
    const config = CacheConfig as unknown as { enabled: boolean };
    const original = config.enabled;
    config.enabled = false;
    try {
      await satellite(p);
      await satellite(p);
      expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(2);
    } finally {
      config.enabled = original;
    }
    await satellite(p);
    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(3);
  });
});
