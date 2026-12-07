/**
 * The satellite composite claims its outlines only when they show in the finished picture: the
 * outline blend must visibly change some pixel past the marker's clear zone
 * (`hasVisibleChangeBeyondMarker`, src/utils/composite.ts). An untagged window whose outline layer
 * draws nothing, only under the marker, or only too faint to see over the scene reads
 * none-in-view; a tagged window (`outlinesNotInView: true`) reads none-in-view without the
 * predicate. Radar and satellite share one none-in-view sentence
 * (.devdocs/plan-imagery-outline-claims-impl.md T2, A3/A4).
 *
 * The basemap service is stubbed at its module seam, as imagery-composite-outline-state.test.ts
 * does. `compositeCache` is module-level: every row uses its own point or frame id, so its key
 * differs. Assertions read the `**Composited map attached:**` line, not the whole text (G62, G96).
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
import { latLonToGlobalPixel, centeredWindowOrigin } from '../../src/utils/composite.js';
import { logger } from '../../src/utils/logger.js';

const locationStore = {} as unknown as LocationStore;
const geocodingService = {} as unknown as GeocodingService;
const NOW = new Date('2024-06-01T12:00:00Z');
const SIZE = 512;
/** Composite zoom: SATELLITE_TILE_ZOOM (5) − 1, as a literal (G160). */
const Z = 4;
const MIAMI = { latitude: 25.7617, longitude: -80.1918 };
const TOKYO = { latitude: 35.6762, longitude: 139.6503 };

type RGBA = [number, number, number, number];
const TRANSPARENT: RGBA = [0, 0, 0, 0];
const CLOUD: RGBA = [10, 150, 60, 255];
const BLACK: RGBA = [0, 0, 0, 255];
const COASTLINE: RGBA = [250, 0, 250, 255];
/** The outline layer's dark teal over a night scene: Easter Island, 2026-12-07. */
const DARK_TEAL: RGBA = [0, 18, 18, 255];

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

const NONE_IN_VIEW = 'No coastline or border outlines show in this view.';
const GOES_NONE_LINE =
  '**Composited map attached:** latest available GOES-East GeoColor scan at zoom 5, with a marker at the requested location. No coastline or border outlines show in this view.';
const GOES_DRAWN_LINE =
  '**Composited map attached:** latest available GOES-East GeoColor scan at zoom 5, with coastlines and borders and a marker at the requested location.';
const HIMAWARI_NONE_LINE =
  '**Composited map attached:** latest available Himawari-9 clean infrared (Band 13) scan at zoom 5, with a marker at the requested location. No coastline or border outlines show in this view.';

/** A distinct point per row (0.5° steps), so every satellite cache key differs. */
function near(p: { latitude: number; longitude: number }, i: number): { latitude: number; longitude: number } {
  return { latitude: p.latitude, longitude: p.longitude + 0.5 * i };
}

/** The marker's pixel in the composite window, as the handler places it (unclamped at these points). */
function markerAt(p: { latitude: number; longitude: number }): { mx: number; my: number } {
  const { gx, gy } = latLonToGlobalPixel(p.latitude, p.longitude, Z);
  const { gx0, gy0 } = centeredWindowOrigin(gx, gy, SIZE, Z);
  const mx = Math.round(gx - gx0);
  const my = Math.round(gy - gy0);
  expect(mx).toBeGreaterThan(20);
  expect(mx).toBeLessThan(SIZE - 20);
  expect(my).toBeGreaterThan(20);
  expect(my).toBeLessThan(SIZE - 20);
  return { mx, my };
}

function answerWith(satellite: () => PNG, features: () => PNG, tagged = false): void {
  mockGetSatelliteWindow.mockImplementation(() =>
    Promise.resolve(
      tagged
        ? { satellite: satellite(), features: features(), outlinesNotInView: true }
        : { satellite: satellite(), features: features() }
    )
  );
}

async function satellite(p: { latitude: number; longitude: number }) {
  return handleGetWeatherImagery(
    { latitude: p.latitude, longitude: p.longitude, type: 'satellite', composite: true },
    locationStore,
    geocodingService
  );
}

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

describe('satellite composite: the outline claim follows the finished picture', () => {
  it('GOES: an untagged transparent outline layer reads none-in-view, image attached, no warn', async () => {
    answerWith(() => solid(CLOUD), () => solid(TRANSPARENT));
    const result = await satellite(near(MIAMI, 1));

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expectImage(result);
    expect(attachmentLine(result)).toBe(GOES_NONE_LINE);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('Himawari-9: an untagged transparent outline layer reads none-in-view, image attached, no warn', async () => {
    answerWith(() => solid(CLOUD), () => solid(TRANSPARENT));
    const result = await satellite(near(TOKYO, 1));

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expectImage(result);
    expect(attachmentLine(result)).toBe(HIMAWARI_NONE_LINE);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('outlines only in a ring of radius 5 round the marker read none-in-view (hidden under the marker)', async () => {
    const p = near(MIAMI, 2);
    const { mx, my } = markerAt(p);
    answerWith(
      () => solid(CLOUD),
      () => {
        const png = solid(TRANSPARENT);
        for (let dy = -5; dy <= 5; dy++) {
          for (let dx = -5; dx <= 5; dx++) {
            const r2 = dx * dx + dy * dy;
            if (r2 >= 16 && r2 <= 25) setPixel(png, mx + dx, my + dy, COASTLINE);
          }
        }
        return png;
      }
    );
    const result = await satellite(p);

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expectImage(result);
    expect(attachmentLine(result)).toBe(GOES_NONE_LINE);
  });

  it('dark teal outlines far from the marker over a black scene read none-in-view (Easter Island)', async () => {
    const p = near(MIAMI, 3);
    answerWith(
      () => solid(BLACK),
      () => {
        const png = solid(TRANSPARENT);
        for (let x = 40; x < 60; x++) setPixel(png, x, 40, DARK_TEAL);
        return png;
      }
    );
    const result = await satellite(p);

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expectImage(result);
    expect(attachmentLine(result)).toBe(GOES_NONE_LINE);
  });

  it('one magenta outline pixel at (100, 100) over cloud reads drawn', async () => {
    answerWith(
      () => solid(CLOUD),
      () => {
        const png = solid(TRANSPARENT);
        setPixel(png, 100, 100, COASTLINE);
        return png;
      }
    );
    const result = await satellite(near(MIAMI, 4));

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expectImage(result);
    expect(attachmentLine(result)).toBe(GOES_DRAWN_LINE);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a tagged window reads none-in-view even when its features layer has a visible pixel (the tag decides first)', async () => {
    answerWith(
      () => solid(CLOUD),
      () => {
        const png = solid(TRANSPARENT);
        setPixel(png, 100, 100, COASTLINE);
        return png;
      },
      true
    );
    const result = await satellite(near(MIAMI, 5));

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expectImage(result);
    expect(attachmentLine(result)).toBe(GOES_NONE_LINE);
  });

  it('visible coastline in the satellite pixels with a transparent untagged overlay: the sentence denies outlines only', async () => {
    answerWith(
      () => {
        const png = solid(CLOUD);
        for (let y = 0; y < SIZE; y++) for (let x = 256; x < SIZE; x++) setPixel(png, x, y, [20, 40, 160, 255]);
        return png;
      },
      () => solid(TRANSPARENT)
    );
    const result = await satellite(near(MIAMI, 7));

    expectImage(result);
    expect(attachmentLine(result).endsWith(` ${NONE_IN_VIEW}`)).toBe(true);
    expect(attachmentLine(result)).toBe(GOES_NONE_LINE);
  });

  it('a dark outline stroke over a bright grey scene, far from the marker, reads drawn (darkening counts)', async () => {
    answerWith(
      () => solid([200, 200, 200, 255]),
      () => {
        const png = solid(TRANSPARENT);
        for (let x = 40; x < 60; x++) setPixel(png, x, 40, [0, 0, 0, 255]);
        return png;
      }
    );
    const result = await satellite(near(MIAMI, 8));

    expectImage(result);
    expect(attachmentLine(result)).toBe(GOES_DRAWN_LINE);
  });

  it('a none-in-view-by-pixels map is cached, and a hit carries the same line', async () => {
    answerWith(() => solid(CLOUD), () => solid(TRANSPARENT));
    const p = near(MIAMI, 6);
    const first = await satellite(p);
    const hit = await satellite(p);

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expectImage(hit);
    expect(attachmentLine(first)).toBe(GOES_NONE_LINE);
    expect(attachmentLine(hit)).toBe(GOES_NONE_LINE);
  });
});

describe('radar composite shares the none-in-view sentence', () => {
  function makeFrame(id: string): ImageryFrame {
    return {
      url: `https://tilecache.rainviewer.com/v2/radar/${id}/512/6/17/27/2/1_1.png`,
      timestamp: new Date(NOW.getTime() - 5 * 60_000),
      description: 'Test frame',
    };
  }

  it('a tagged radar base window ends the line with the shared sentence', async () => {
    mockGetPrecipitationRadar.mockResolvedValue([makeFrame('visibility-r1')]);
    mockGetBaseWindow.mockImplementation(() =>
      Promise.resolve(Object.assign(solid([40, 120, 180, 255]), { outlinesNotInView: true as const }))
    );
    const result = await handleGetWeatherImagery(
      { ...MIAMI, type: 'precipitation', composite: true },
      locationStore,
      geocodingService
    );

    expect(mockGetBaseWindow).toHaveBeenCalledTimes(1);
    expectImage(result);
    expect(
      attachmentLine(result).endsWith(
        `rendered over a NASA GIBS base map with a marker at the requested location. ${NONE_IN_VIEW}`
      )
    ).toBe(true);
  });

  it('a land/water edge in the base window near the marker, blank tagged overlay: the sentence denies outlines only', async () => {
    mockGetPrecipitationRadar.mockResolvedValue([makeFrame('visibility-r2')]);
    mockGetBaseWindow.mockImplementation(() => {
      const base = solid([200, 190, 150, 255]);
      for (let y = 0; y < SIZE; y++) for (let x = 256; x < SIZE; x++) setPixel(base, x, y, [40, 120, 180, 255]);
      return Promise.resolve(Object.assign(base, { outlinesNotInView: true as const }));
    });
    const result = await handleGetWeatherImagery(
      { ...MIAMI, longitude: MIAMI.longitude + 0.25, type: 'precipitation', composite: true },
      locationStore,
      geocodingService
    );

    expectImage(result);
    expect(attachmentLine(result).endsWith(` ${NONE_IN_VIEW}`)).toBe(true);
    expect(NONE_IN_VIEW).toBe('No coastline or border outlines show in this view.');
  });
});
