/**
 * The outline drop warn is logged by the handler, once per composite, and only for a map that
 * is actually served (src/handlers/weatherImageryHandler.ts, renderComposite and
 * renderSatelliteComposite). It carries `service`, `layer` and `status` or `code` from the
 * drop cause the service returns. A satellite outline failure that is not an upstream failure
 * reaches the composite-unavailable output on a covered point, and the no-coverage note on an
 * off-disk point.
 *
 * Harness: the module mocks of tests/unit/imagery-satellite-composite.test.ts (basemap.js
 * spread from the real module with `basemapService` replaced by stubs; `encodePng` wrapped for
 * the over-cap rows). Rows marked "real service" route the stub to a fresh real
 * `BasemapService`, whose axios client is the `create()` mock, so the cause comes from the
 * service itself. Only `Date` is faked, so a mocked RainViewer tile can settle after GIBS.
 * Every row uses its own frame id or point, so the module-level composite cache never collides.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { PNG } from 'pngjs';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ImageryFrame } from '../../src/types/imagery.js';
import type { BasemapService } from '../../src/services/basemap.js';

const { mockAxiosGet, mockGibsGet } = vi.hoisted(() => ({ mockAxiosGet: vi.fn(), mockGibsGet: vi.fn() }));
vi.mock('axios', () => ({
  default: {
    get: (...args: unknown[]) => mockAxiosGet(...args),
    create: () => ({ get: (...args: unknown[]) => mockGibsGet(...args) }),
    isAxiosError: (error: unknown) => Boolean((error as { isAxiosError?: boolean } | null)?.isAxiosError),
  },
}));

const { mockGetPrecipitationRadar } = vi.hoisted(() => ({ mockGetPrecipitationRadar: vi.fn() }));
vi.mock('../../src/services/rainviewer.js', () => ({
  rainViewerService: {
    getPrecipitationRadar: (...args: unknown[]) => mockGetPrecipitationRadar(...args),
  },
}));

const { mockGetScanTime } = vi.hoisted(() => ({ mockGetScanTime: vi.fn() }));
const { mockGetSatelliteWindow, mockGetBaseWindow, holder } = vi.hoisted(() => ({
  mockGetSatelliteWindow: vi.fn(),
  mockGetBaseWindow: vi.fn(),
  holder: {} as { Ctor?: new () => BasemapService },
}));
vi.mock('../../src/services/basemap.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/basemap.js')>();
  holder.Ctor = actual.BasemapService;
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
import { logger } from '../../src/utils/logger.js';

const locationStore = {} as unknown as LocationStore;
const geocodingService = {} as unknown as GeocodingService;
const NOW = new Date('2024-06-01T12:00:00Z');
const MIAMI = { latitude: 25.7617, longitude: -80.1918 };
/** Mid-Atlantic, east of the GOES-East disk edge at tile scale: the stubbed GeoColor window is transparent there anyway. */
const OFF_DISK = { latitude: 20, longitude: -30 };
const FEATURES = 'Reference_Features';

const DROP_RADAR = 'GIBS outline layer unavailable; base map rendered without it';
const DROP_SATELLITE = 'Satellite coastline overlay unavailable; composite rendered without it';
const UNAVAILABLE = 'Composite imagery unavailable, returning URL-based output';
const UNAVAILABLE_NOTE =
  '\n*Composite map unavailable for this request — the tile URLs and interactive-map link above still apply.*\n';
const NO_COVERAGE_NOTE =
  '\n*No geostationary satellite coverage at this location; the composite needs a point in the Americas, the eastern Pacific, East Asia, Australia or the western Pacific.*\n';

type RGBA = [number, number, number, number];

function solid(size: number, rgba: RGBA): PNG {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return png;
}

const CLOUD: RGBA = [10, 150, 60, 255];
const CLEAR: RGBA = [0, 0, 0, 0];
const BLUE: RGBA = [40, 120, 180, 255];
const tile = (rgba: RGBA): Buffer => PNG.sync.write(solid(256, rgba));

function statusError(status: number): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status },
  });
}

function makeFrame(id: string): ImageryFrame {
  return {
    url: `https://tilecache.rainviewer.com/v2/radar/${id}/512/6/17/27/2/1_1.png`,
    timestamp: new Date(NOW.getTime() - 5 * 60_000),
    description: 'Test frame',
  };
}

async function radar(id: string) {
  mockGetPrecipitationRadar.mockResolvedValue([makeFrame(id)]);
  return handleGetWeatherImagery({ ...MIAMI, type: 'precipitation', composite: true }, locationStore, geocodingService);
}

async function satellite(p: { latitude: number; longitude: number }) {
  return handleGetWeatherImagery({ ...p, type: 'satellite', composite: true }, locationStore, geocodingService);
}

async function plainSatelliteText(p: { latitude: number; longitude: number }): Promise<string> {
  const response = await getWeatherImagery({ latitude: p.latitude, longitude: p.longitude, type: 'satellite' });
  return formatWeatherImageryResponse(response, 'standard');
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  const first = result.content[0] as { type: 'text'; text: string };
  expect(first.type).toBe('text');
  return first.text;
}

/** A distinct GOES-East point per row (0.5° steps), so every satellite cache key differs. */
function pointAt(i: number): { latitude: number; longitude: number } {
  return { latitude: MIAMI.latitude, longitude: MIAMI.longitude + 0.5 * i };
}

/** Route the stubs to a fresh real service; GIBS tiles answer by layer, `features` decides the outline tiles. */
function realService(features: () => Promise<unknown>, geocolor: RGBA = CLOUD): void {
  const Ctor = holder.Ctor;
  if (Ctor === undefined) throw new Error('basemap mock not initialised');
  const svc = new Ctor();
  mockGetBaseWindow.mockImplementation((...a: unknown[]) =>
    svc.getBaseWindow(...(a as Parameters<BasemapService['getBaseWindow']>))
  );
  mockGetSatelliteWindow.mockImplementation((...a: unknown[]) =>
    svc.getSatelliteWindow(...(a as Parameters<BasemapService['getSatelliteWindow']>))
  );
  mockGibsGet.mockImplementation((u: string) => {
    if (u.includes(`/${FEATURES}/`)) return features();
    if (u.includes('_ABI_GeoColor/')) return Promise.resolve({ data: tile(geocolor) });
    return Promise.resolve({ data: tile(BLUE) });
  });
}

let warn: MockInstance<typeof logger.warn>;
const warnsMatching = (message: string): unknown[][] => warn.mock.calls.filter((c) => c[0] === message);
const dropWarns = (): unknown[][] => warn.mock.calls.filter((c) => /rendered without it/.test(String(c[0])));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  mockAxiosGet.mockReset();
  mockAxiosGet.mockResolvedValue({ data: PNG.sync.write(solid(512, CLEAR)) });
  mockGibsGet.mockReset();
  mockGetPrecipitationRadar.mockReset();
  mockGetBaseWindow.mockReset();
  mockGetSatelliteWindow.mockReset();
  mockGetScanTime.mockReset();
  mockGetScanTime.mockResolvedValue(null);
  mockEncodePng.mockClear();
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  // (8) No warn in any row carries a URL, a host or a tile address (G123).
  for (const call of warn.mock.calls) {
    const dump = JSON.stringify(call);
    for (const re of [/https:\/\//, /gibs\.earthdata/, /\d+\/\d+\/\d+/]) expect(dump).not.toMatch(re);
  }
  warn.mockRestore();
  vi.useRealTimers();
});

describe('radar: the drop warn only for a served map', () => {
  it('1. real service, outlines 503, RainViewer then fails: one unavailable warn and no drop warn', async () => {
    realService(() => Promise.reject(statusError(503)));
    // RainViewer settles after the GIBS window has resolved, so a service-side warn would already be logged.
    mockAxiosGet.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw statusError(503);
    });
    const result = await radar('drop-1');
    expect(mockGetBaseWindow).toHaveBeenCalledTimes(1);
    expect(result.content).toHaveLength(1);
    expect(textOf(result).endsWith(UNAVAILABLE_NOTE)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(UNAVAILABLE);
    expect(dropWarns()).toEqual([]);
  });

  it('1b. stubbed drop with a cause, RainViewer fails: one unavailable warn and no drop warn', async () => {
    mockGetBaseWindow.mockResolvedValue(
      Object.assign(solid(512, BLUE), { outlinesDropped: true as const, outlineDropCause: { layer: FEATURES, status: 503 } })
    );
    mockAxiosGet.mockRejectedValue(statusError(503));
    const result = await radar('drop-1b');
    expect(result.content).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(UNAVAILABLE);
    expect(dropWarns()).toEqual([]);
  });

  it('2. real service, outlines 503, RainViewer OK: exactly one drop warn with service, layer and status', async () => {
    realService(() => Promise.reject(statusError(503)));
    const result = await radar('drop-2');
    expect(result.content).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(DROP_RADAR);
    expect(warn.mock.calls[0][1]).toEqual({ service: 'GIBS', layer: FEATURES, status: 503 });
  });

  it('2b. stubbed drop with { layer, status: 503 }: the same one warn', async () => {
    mockGetBaseWindow.mockResolvedValue(
      Object.assign(solid(512, BLUE), { outlinesDropped: true as const, outlineDropCause: { layer: FEATURES, status: 503 } })
    );
    await radar('drop-2b');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(DROP_RADAR);
    expect(warn.mock.calls[0][1]).toEqual({ service: 'GIBS', layer: FEATURES, status: 503 });
  });

  it('3. a dropped base window with { layer, code: ETIMEDOUT }: the fields carry the code and no status key', async () => {
    mockGetBaseWindow.mockResolvedValue(
      Object.assign(solid(512, BLUE), { outlinesDropped: true as const, outlineDropCause: { layer: FEATURES, code: 'ETIMEDOUT' } })
    );
    await radar('drop-3');
    expect(warnsMatching(DROP_RADAR)).toHaveLength(1);
    const fields = warnsMatching(DROP_RADAR)[0][1] as Record<string, unknown>;
    expect(fields).toEqual({ service: 'GIBS', layer: FEATURES, code: 'ETIMEDOUT' });
    expect('status' in fields).toBe(false);
  });

  it('4. a dropped base window with an over-cap encode: no drop warn, one unavailable warn', async () => {
    mockGetBaseWindow.mockResolvedValue(
      Object.assign(solid(512, BLUE), { outlinesDropped: true as const, outlineDropCause: { layer: FEATURES, status: 503 } })
    );
    mockEncodePng.mockReturnValueOnce(Buffer.alloc(1_000_001));
    const result = await radar('drop-4');
    expect(mockEncodePng).toHaveBeenCalledTimes(1);
    expect(result.content).toHaveLength(1);
    expect(dropWarns()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(UNAVAILABLE);
  });

  it('4b. real service, outlines 503, over-cap encode: no drop warn, one unavailable warn', async () => {
    realService(() => Promise.reject(statusError(503)));
    mockEncodePng.mockReturnValueOnce(Buffer.alloc(1_000_001));
    const result = await radar('drop-4b');
    expect(result.content).toHaveLength(1);
    expect(dropWarns()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(UNAVAILABLE);
  });
});

describe('satellite:the drop warn only for a served map, and loud outline failures', () => {
  it('5. features null with { layer, status: 500 }: one drop warn with service, layer and status', async () => {
    mockGetSatelliteWindow.mockResolvedValue({
      satellite: solid(512, CLOUD),
      features: null,
      outlineDropCause: { layer: FEATURES, status: 500 },
    });
    const result = await satellite(pointAt(30));
    expect(result.content).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(DROP_SATELLITE);
    expect(warn.mock.calls[0][1]).toEqual({ service: 'GIBS', layer: FEATURES, status: 500 });
  });

  it('5b. real service, outlines 500: the same one warn, cause from the service', async () => {
    realService(() => Promise.reject(statusError(500)));
    const result = await satellite(pointAt(31));
    expect(result.content).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(DROP_SATELLITE);
    expect(warn.mock.calls[0][1]).toEqual({ service: 'GIBS', layer: FEATURES, status: 500 });
  });

  it('6. features null with a cause and an over-cap encode: no drop warn, one unavailable warn', async () => {
    mockGetSatelliteWindow.mockResolvedValue({
      satellite: solid(512, CLOUD),
      features: null,
      outlineDropCause: { layer: FEATURES, status: 500 },
    });
    mockEncodePng.mockReturnValueOnce(Buffer.alloc(1_000_001));
    const result = await satellite(pointAt(32));
    expect(result.content).toHaveLength(1);
    expect(dropWarns()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(UNAVAILABLE);
  });

  it('7. a covered window carrying outlineError (400): URL output plus the unavailable note, no image, no drop warn', async () => {
    const p = pointAt(33);
    mockGetSatelliteWindow.mockResolvedValue({
      satellite: solid(512, CLOUD),
      features: null,
      outlineError: new Error(`GIBS basemap tile returned status 400 (${FEATURES})`),
    });
    const result = await satellite(p);
    expect(result.content).toHaveLength(1);
    expect(textOf(result)).toBe((await plainSatelliteText(p)) + UNAVAILABLE_NOTE);
    expect(dropWarns()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual([UNAVAILABLE, { error: `GIBS basemap tile returned status 400 (${FEATURES})` }]);
  });

  it('R1a. real service, off-disk point, features 400: the no-coverage note, no warn', async () => {
    realService(() => Promise.reject(statusError(400)), CLEAR);
    const result = await satellite(OFF_DISK);
    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(result.content).toHaveLength(1);
    expect(textOf(result)).toBe((await plainSatelliteText(OFF_DISK)) + NO_COVERAGE_NOTE);
    expect(warn).not.toHaveBeenCalled();
  });

  it('R1b. real service, covered point, features 400: the unavailable note, one unavailable warn', async () => {
    const p = pointAt(34);
    realService(() => Promise.reject(statusError(400)));
    const result = await satellite(p);
    expect(result.content).toHaveLength(1);
    expect(textOf(result)).toBe((await plainSatelliteText(p)) + UNAVAILABLE_NOTE);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual([UNAVAILABLE, { error: `GIBS basemap tile returned status 400 (${FEATURES})` }]);
  });
});
