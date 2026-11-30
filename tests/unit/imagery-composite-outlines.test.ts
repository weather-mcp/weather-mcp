/**
 * The radar composite when the base map's outline layer was dropped
 * (`getBaseWindow` resolves a PNG tagged `outlinesDropped: true`): the
 * attachment text says so, and that composite is never cached.
 *
 * Mock scaffolding follows tests/unit/imagery-composite.test.ts. Every test uses
 * a distinct frame URL so the module-level compositeCache never collides.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PNG } from 'pngjs';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ImageryFrame } from '../../src/types/imagery.js';

const { mockAxiosGet } = vi.hoisted(() => ({ mockAxiosGet: vi.fn() }));
vi.mock('axios', () => ({
  default: { get: (...args: unknown[]) => mockAxiosGet(...args) },
}));

const { mockGetPrecipitationRadar } = vi.hoisted(() => ({ mockGetPrecipitationRadar: vi.fn() }));
vi.mock('../../src/services/rainviewer.js', () => ({
  rainViewerService: {
    getPrecipitationRadar: (...args: unknown[]) => mockGetPrecipitationRadar(...args),
  },
}));

const { mockGetBaseWindow } = vi.hoisted(() => ({ mockGetBaseWindow: vi.fn() }));
vi.mock('../../src/services/basemap.js', () => ({
  basemapService: { getBaseWindow: (...args: unknown[]) => mockGetBaseWindow(...args) },
}));

import { handleGetWeatherImagery } from '../../src/handlers/weatherImageryHandler.js';

const locationStore = {} as unknown as LocationStore;
const geocodingService = {} as unknown as GeocodingService;
const NOW = new Date('2024-06-01T12:00:00Z');
const MIAMI = { latitude: 25.7617, longitude: -80.1918 };

function makeFrame(id: string): ImageryFrame {
  return {
    url: `https://tilecache.rainviewer.com/v2/radar/${id}/512/6/17/27/2/1_1.png`,
    timestamp: new Date(NOW.getTime() - 5 * 60_000),
    description: 'Test frame',
  };
}

function solidPng(size: number, rgba: [number, number, number, number]): PNG {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return png;
}

const base = (): PNG => solidPng(512, [40, 120, 180, 255]);
const droppedBase = (): PNG => Object.assign(base(), { outlinesDropped: true as const });

const DROPPED_LINE =
  'rendered over a NASA GIBS base map with a marker at the requested location. Coastlines and borders are left out: the outline layer could not be retrieved.';
const NOTE = 'Coastlines and borders are left out';

async function run(id: string, animated = false) {
  mockGetPrecipitationRadar.mockResolvedValue([makeFrame(id)]);
  return handleGetWeatherImagery(
    { ...MIAMI, type: 'precipitation', composite: true, animated },
    locationStore,
    geocodingService
  );
}

function textOf(result: Awaited<ReturnType<typeof run>>): string {
  const block = result.content[0];
  if (block.type !== 'text') throw new Error('expected a text block first');
  return block.text;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mockAxiosGet.mockReset();
  mockAxiosGet.mockResolvedValue({ data: PNG.sync.write(solidPng(512, [0, 0, 0, 0])) });
  mockGetPrecipitationRadar.mockReset();
  mockGetBaseWindow.mockReset();
});

describe('radar composite with the outline layer dropped', () => {
  it('returns [text, image] and names the missing outlines on the first line, with both attributions', async () => {
    mockGetBaseWindow.mockImplementation(() => Promise.resolve(droppedBase()));
    const result = await run('outl-1');

    expect(result.content).toHaveLength(2);
    expect(result.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    const text = textOf(result);
    expect(text).toContain(DROPPED_LINE);
    expect(text).toContain('*Radar imagery © RainViewer.*');
    expect(text).toContain("*Imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).*");
    const line = text.split('\n').find((l) => l.startsWith('**Composited map attached:**'));
    expect(line?.endsWith('could not be retrieved.')).toBe(true);
  });

  it('does not cache it: a repeat call fetches the base map again, until a full composite is cached', async () => {
    mockGetBaseWindow.mockImplementation(() => Promise.resolve(droppedBase()));
    await run('outl-2');
    await run('outl-2');
    expect(mockGetBaseWindow).toHaveBeenCalledTimes(2);

    mockGetBaseWindow.mockImplementation(() => Promise.resolve(base()));
    await run('outl-2');
    expect(mockGetBaseWindow).toHaveBeenCalledTimes(3);

    const cached = await run('outl-2');
    expect(mockGetBaseWindow).toHaveBeenCalledTimes(3);
    expect(textOf(cached)).not.toContain(NOTE);
  });

  it('puts the outline sentence before the animation line', async () => {
    mockGetBaseWindow.mockImplementation(() => Promise.resolve(droppedBase()));
    const text = textOf(await run('outl-3', true));
    const outline = text.indexOf(NOTE);
    const animation = text.indexOf('The animation frames above stay URL-based');
    expect(outline).toBeGreaterThan(-1);
    expect(animation).toBeGreaterThan(outline);
  });

  it('adds no outline sentence for a plain PNG', async () => {
    mockGetBaseWindow.mockImplementation(() => Promise.resolve(base()));
    const text = textOf(await run('outl-4'));
    expect(text).not.toContain(NOTE);
    expect(text).toContain('with a marker at the requested location.');
  });
});
