/**
 * Himawari-9 copy, attribution and coverage note for get_weather_imagery
 * (.devdocs/plan-himawari-satellite-impl.md T3, Decision 6).
 *
 * Same stubbing seam as imagery-satellite-composite.test.ts: `basemapService`
 * is replaced at the module seam, `composite.ts` is real. `compositeCache` is
 * module-level (codex-R3), so every row that can write it uses its own point
 * (`pointAt(i)`), and its cache key is distinct. Expected strings are literals (G160).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PNG } from 'pngjs';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const { mockAxiosGet } = vi.hoisted(() => ({ mockAxiosGet: vi.fn() }));
vi.mock('axios', () => ({
  default: {
    get: (...args: unknown[]) => mockAxiosGet(...args),
    create: () => ({ get: () => Promise.reject(new Error('unmocked basemap client')) }),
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

import {
  handleGetWeatherImagery,
  getWeatherImagery,
  formatWeatherImageryResponse,
} from '../../src/handlers/weatherImageryHandler.js';
import { SATELLITE_LAYERS } from '../../src/services/gibs.js';
import { latLonToGlobalPixel, centeredWindowOrigin } from '../../src/utils/composite.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';

const locationStore = {} as unknown as LocationStore;
const geocodingService = {} as unknown as GeocodingService;

const SIZE = 512;
const Z = 4;
const TOKYO = { latitude: 35.6762, longitude: 139.6503 };
const SYDNEY = { latitude: -33.8688, longitude: 151.2093 };
const MANILA = { latitude: 14.5995, longitude: 120.9842 };
const LONDON = { latitude: 51.5074, longitude: -0.1278 };

/** A distinct Himawari point per row (0.5 degree steps), so every cache key differs. */
function pointAt(i: number): { latitude: number; longitude: number } {
  return { latitude: TOKYO.latitude, longitude: TOKYO.longitude + 0.5 * i };
}

type RGBA = [number, number, number, number];
const TRANSPARENT: RGBA = [0, 0, 0, 0];
const CLOUD: RGBA = [10, 150, 60, 255];
const COASTLINE: RGBA = [250, 0, 250, 255];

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

function answerWith(
  satellite: () => PNG,
  features: () => PNG | null = () => {
    const png = solid(TRANSPARENT);
    png.data.set(COASTLINE, (100 * SIZE + 100) * 4);
    return png;
  }
): void {
  mockGetSatelliteWindow.mockImplementation(() =>
    Promise.resolve({ satellite: satellite(), features: features() })
  );
}

async function composite(p: { latitude: number; longitude: number }) {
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

async function plainText(p: { latitude: number; longitude: number }): Promise<string> {
  const response = await getWeatherImagery({ latitude: p.latitude, longitude: p.longitude, type: 'satellite' });
  return formatWeatherImageryResponse(response, 'standard');
}

const HIMAWARI_BLOCK = [
  '',
  '**Composited map attached:** latest available Himawari-9 clean infrared (Band 13) scan at zoom 5, with coastlines and borders and a marker at the requested location.',
  '',
  '*Satellite imagery: Himawari-9 (Japan Meteorological Agency) via NASA GIBS, AHI clean infrared (Band 13). It shows cloud-top temperature: grey where warmer than about −20 °C (colder is brighter), with a colour scale for the coldest, tallest cloud tops; it is not true colour. The tile service did not report the scan time.*',
  "*Imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).*",
].join('\n');

const NO_COVERAGE =
  '\n*No geostationary satellite coverage at this location; the composite needs a point in the Americas, the eastern Pacific, East Asia, Australia or the western Pacific.*\n';

let warnSpy: ReturnType<typeof vi.spyOn>;
let cacheSetSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2024-06-01T12:00:00Z'));
  mockAxiosGet.mockReset();
  mockGetBaseWindow.mockReset();
  mockGetSatelliteWindow.mockReset();
  mockGetScanTime.mockReset();
  mockGetScanTime.mockResolvedValue(null);
  answerWith(() => solid(CLOUD));
  warnSpy = vi.spyOn(logger, 'warn');
  cacheSetSpy = vi.spyOn(Cache.prototype, 'set');
});

afterEach(() => {
  warnSpy.mockRestore();
  cacheSetSpy.mockRestore();
  vi.useRealTimers();
});

describe('get_weather_imagery Himawari-9 satellite', () => {
  it('Tokyo composite: [text, 512x512 image], Himawari row, whole attachment block, cache key names the layer', async () => {
    const p = pointAt(0);
    const result = await composite(p);

    expect(result.content).toHaveLength(2);
    const block = result.content[1] as { type: 'image'; data: string; mimeType: string };
    expect(block).toMatchObject({ type: 'image', mimeType: 'image/png' });
    const image = PNG.sync.read(Buffer.from(block.data, 'base64'));
    expect([image.width, image.height]).toEqual([512, 512]);

    const { gx, gy } = latLonToGlobalPixel(p.latitude, p.longitude, Z);
    const { gx0, gy0 } = centeredWindowOrigin(gx, gy, SIZE, Z);
    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(mockGetSatelliteWindow).toHaveBeenCalledWith(SATELLITE_LAYERS['Himawari-9'], 4, gx0, gy0, 512);
    expect((mockGetSatelliteWindow.mock.calls[0][0] as { name: string }).name).toBe('Himawari_AHI_Band13_Clean_Infrared');

    const text = textOf(result);
    const at = text.indexOf('\n**Composited map attached:**');
    expect(at).toBeGreaterThan(0);
    expect(text.slice(at)).toBe(HIMAWARI_BLOCK);
    expect(text.slice(0, at)).toBe(await plainText(p));

    const writes = (cacheSetSpy.mock.calls as Array<[string, unknown, number]>)
      .filter(([k]) => typeof k === 'string' && k.startsWith('satellite|'));
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe(`satellite|Himawari_AHI_Band13_Clean_Infrared|4|${gx0},${gy0}`);
    expect(writes[0][2]).toBe(600000);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('Tokyo with the outline layer dropped: left-out line, GIBS attribution, no cache write', async () => {
    answerWith(() => solid(CLOUD), () => null);

    const result = await composite(pointAt(1));

    expect(result.content).toHaveLength(2);
    const text = textOf(result);
    expect(text).toContain(
      '**Composited map attached:** latest available Himawari-9 clean infrared (Band 13) scan at zoom 5, with a marker at the requested location. Coastlines and borders are left out: the outline layer could not be retrieved.'
    );
    expect(text).toContain('*Satellite imagery: Himawari-9 (Japan Meteorological Agency) via NASA GIBS, AHI clean infrared (Band 13).');
    const writes = (cacheSetSpy.mock.calls as Array<[string, unknown, number]>)
      .filter(([k]) => typeof k === 'string' && k.startsWith('satellite|'));
    expect(writes).toHaveLength(0);
  });

  it('London (transparent window) gets the reworded note and no image', async () => {
    answerWith(() => solid(TRANSPARENT));

    const result = await composite(LONDON);

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(result.content).toHaveLength(1);
    expect(textOf(result)).toBe((await plainText(LONDON)) + NO_COVERAGE);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('the plain Tokyo frame text names Himawari coverage, source and disclaimer', async () => {
    const response = await getWeatherImagery({ ...TOKYO, type: 'satellite' });
    expect(response.coverage).toBe('East Asia, Australia and the western Pacific');
    expect(response.source).toBe('NASA GIBS (JMA Himawari-9 AHI clean infrared, Band 13)');
    expect(response.disclaimer).toBe(
      'Satellite imagery from NASA GIBS using JMA Himawari-9 AHI clean infrared (Band 13). It shows cloud-top temperature: grey where warmer than about −20 °C (colder is brighter), with a colour scale for the coldest, tallest cloud tops; it is not true colour. Coverage is East Asia, Australia and the western Pacific; locations outside the Himawari disk may appear blank. Shows the latest snapshot only (animation not available for satellite). Imagery is not live: the scan time printed with each image shows its age when the tile service reports it.'
    );
    const text = formatWeatherImageryResponse(response, 'standard');
    expect(response.frames[0].description).toBe('Himawari-9 clean infrared (Band 13) satellite (latest)');
    expect(text).toContain('East Asia, Australia and the western Pacific');
    expect(text).not.toContain('GeoColor');
    expect(text).not.toContain('Western Hemisphere');
    expect(text).not.toContain('GOES');
  });

  it('a GOES point keeps its GOES coverage, source and disclaimer', async () => {
    const response = await getWeatherImagery({ latitude: 40.7128, longitude: -74.006, type: 'satellite' });
    expect(response.coverage).toBe('Western Hemisphere (Americas / eastern Pacific)');
    expect(response.source).toBe('NASA GIBS (NOAA GOES GeoColor)');
    expect(response.disclaimer).toContain('NOAA GOES-East/West ABI GeoColor. Coverage is the Western Hemisphere');
  });

  it.each([
    ['Sydney', SYDNEY, 2],
    ['Manila', MANILA, 3],
  ])('%s composites on the Himawari layer with the Himawari block', async (_n, base, i) => {
    const p = { latitude: base.latitude, longitude: base.longitude + 0.01 * i };
    const result = await composite(p);

    expect(result.content).toHaveLength(2);
    expect((mockGetSatelliteWindow.mock.calls[0][0] as { name: string }).name).toBe('Himawari_AHI_Band13_Clean_Infrared');
    const text = textOf(result);
    expect(text.slice(text.indexOf('\n**Composited map attached:**'))).toBe(HIMAWARI_BLOCK);
  });
});
