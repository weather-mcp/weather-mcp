import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// G184: the AWC answers HTTP 400 to a `bbox` edge with more than six decimals. These rows drive the
// REAL service methods through the same axios seam metar-service.test.ts mocks (G70).
const { mockGet } = vi.hoisted(() => ({
  mockGet: vi.fn()
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          mockGet(...args).catch((error: unknown) => {
            if (errorInterceptor) {
              return errorInterceptor(error);
            }
            throw error;
          }),
        defaults: { headers: { common: {} as Record<string, string> } },
        interceptors: {
          response: {
            use: (_onFulfilled: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
            }
          }
        }
      };
    })
  }
}));

import { AviationWeatherService, clampBoundingBox } from '../../src/services/aviationWeather.js';
import { CacheConfig } from '../../src/config/cache.js';
import type { BoundingBox } from '../../src/types/aviationWeather.js';

const CENTRES: Array<[number, number]> = [
  [39.7392364, -104.9903219], // Denver, 7 dp
  [78.25, 15.5],
  [0, 0],
  [33.749, -84.388], // Atlanta: 33.749 - 2 = 31.749000000000002
  [45, 179.9],
  [45, -179.9],
  [89.9, 0],
  [-89.9, 0]
];
const TIERS = [0.5, 2, 5];

function boxAround(lat: number, lon: number, tier: number): BoundingBox {
  return { minLat: lat - tier, minLon: lon - tier, maxLat: lat + tier, maxLon: lon + tier };
}

function sentBbox(callIndex = 0): string {
  return mockGet.mock.calls[callIndex][1].params.bbox as string;
}

describe('getMetarsInBoundingBox request box (G184)', () => {
  const originalEnabled = CacheConfig.enabled;

  beforeEach(() => {
    mockGet.mockReset();
    mockGet.mockImplementation(() => Promise.resolve({ data: '', status: 204 }));
    (CacheConfig as { enabled: boolean }).enabled = true;
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
  });

  const SWEEP = CENTRES.flatMap(([lat, lon]) => TIERS.map(tier => ({ lat, lon, tier })));

  it.each(SWEEP)('sends at most 6 decimals per edge for ($lat, $lon) tier $tier', async ({ lat, lon, tier }) => {
    const service = new AviationWeatherService();
    await service.getMetarsInBoundingBox(boxAround(lat, lon, tier));

    const edges = sentBbox().split(',');
    expect(edges).toHaveLength(4);
    for (const edge of edges) {
      expect(edge).not.toMatch(/e/i);
      const decimals = edge.split('.')[1] ?? '';
      expect(decimals.length).toBeLessThanOrEqual(6);
    }
  });

  it.each(SWEEP)('sent box contains the clamped box for ($lat, $lon) tier $tier', async ({ lat, lon, tier }) => {
    const input = boxAround(lat, lon, tier);
    const service = new AviationWeatherService();
    await service.getMetarsInBoundingBox(input);

    const [sMinLat, sMinLon, sMaxLat, sMaxLon] = sentBbox().split(',').map(Number);
    const clamped = clampBoundingBox(input);
    expect(sMinLat).toBeLessThanOrEqual(clamped.minLat);
    expect(sMinLon).toBeLessThanOrEqual(clamped.minLon);
    expect(sMaxLat).toBeGreaterThanOrEqual(clamped.maxLat);
    expect(sMaxLon).toBeGreaterThanOrEqual(clamped.maxLon);
  });

  it('sends the computed Denver tier-0.5 box rounded outward to two decimals', async () => {
    const service = new AviationWeatherService();
    await service.getMetarsInBoundingBox(boxAround(39.7392364, -104.9903219, 0.5));

    expect(sentBbox()).toBe('39.23,-105.5,40.24,-104.49');
  });

  it('leaves an integer box unchanged', async () => {
    const service = new AviationWeatherService();
    await service.getMetarsInBoundingBox({ minLat: 40, minLon: -100, maxLat: 45, maxLon: -95 });

    expect(sentBbox()).toBe('40,-100,45,-95');
  });

  it('keeps the 2-dp cache key: boxes equal at 2 dp make one HTTP call', async () => {
    const service = new AviationWeatherService();
    await service.getMetarsInBoundingBox({ minLat: 40.001, minLon: -100.001, maxLat: 45.001, maxLon: -95.001 });
    await service.getMetarsInBoundingBox({ minLat: 40.004, minLon: -100.004, maxLat: 45.004, maxLon: -95.004 });

    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('sends a TAF box that already has 4 decimals byte-for-byte', async () => {
    const service = new AviationWeatherService();
    await service.getTafsInBoundingBox({ minLat: 39.2392, minLon: -105.4904, maxLat: 40.2393, maxLon: -104.4903 });

    expect(sentBbox()).toBe('39.2392,-105.4904,40.2393,-104.4903');
  });

  it('sends a PIREP box that already has 4 decimals byte-for-byte', async () => {
    const service = new AviationWeatherService();
    await service.getPirepsInBoundingBox(
      { minLat: 39.2392, minLon: -105.4904, maxLat: 40.2393, maxLon: -104.4903 },
      3
    );

    expect(sentBbox()).toBe('39.2392,-105.4904,40.2393,-104.4903');
  });

  // A stored answer is read by another place only when it holds the whole box of that place too.
  it.each(['getMetarsInBoundingBox', 'getTafsInBoundingBox', 'getPirepsInBoundingBox'] as const)('%s: a stored answer holds the box of every reader', async name => {
    const service = new AviationWeatherService();
    const ask = (box: BoundingBox) => name === 'getPirepsInBoundingBox' ? service[name](box, 3) : service[name](box);
    for (const shift of [0.0011, 0.0041, 0.0061]) {
      const box = { minLat: -2 + shift, minLon: -2, maxLat: 2 + shift, maxLon: 2 };
      await ask(box);
      const sent = sentBbox(mockGet.mock.calls.length - 1).split(',').map(Number);
      expect(sent[0]).toBeLessThanOrEqual(box.minLat);
      expect(sent[2]).toBeGreaterThanOrEqual(box.maxLat);
    }
  });

  it('an answer that is no list is an error, and one with a damaged row has a null for it and is not kept', async () => {
    const service = new AviationWeatherService();
    const box = { minLat: 40, minLon: -100, maxLat: 45, maxLon: -95 };
    for (const data of [{ error: 'bad' }, 'oops']) {
      mockGet.mockImplementationOnce(() => Promise.resolve({ data, status: 200 }));
      await expect(service.getMetarsInBoundingBox(box)).rejects.toThrow('unexpected response');
    }
    mockGet.mockImplementation(() => Promise.resolve({ data: [{ icaoId: 'KAAA', lat: null, lon: 1, obsTime: 1 }], status: 200 }));
    mockGet.mockClear();
    expect(await service.getMetarsInBoundingBox(box)).toEqual([null]);
    await service.getMetarsInBoundingBox(box);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});
