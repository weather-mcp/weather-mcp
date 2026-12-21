/**
 * NOAAService.getLatestTextProduct for the SRF (surf zone forecast) type. Same scaffold as
 * noaa-text-product.test.ts: the hoisted axios double, a fresh service per body (G166).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NOAAService } from '../../src/services/noaa.js';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

type NoaaPrivate = {
  cache: NOAAService['cache'];
  productInFlight: NOAAService['productInFlight'];
};

const OLD_ID = '11111111-1111-4111-8111-111111111111';
const NEW_ID = '22222222-2222-4222-8222-222222222222';
const LIST = {
  '@graph': [
    { id: OLD_ID, issuanceTime: '2026-12-20T09:00:00+00:00' },
    { id: NEW_ID, issuanceTime: '2026-12-21T09:00:00+00:00' }
  ]
};
const TEXT = 'SRFMFL\n.TODAY...\nRip Current Risk...High.\n$$\n';

function urls(): string[] {
  return mockGet.mock.calls.map(c => c[0] as string);
}

async function load(cache: 'true' | 'false' = 'true') {
  vi.stubEnv('CACHE_ENABLED', cache);
  vi.resetModules();
  const { logger } = await import('../../src/utils/logger.js');
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const mod = await import('../../src/services/noaa.js');
  const service = new mod.NOAAService();
  const cacheSize = () => (service as unknown as NoaaPrivate).cache.getStats().size as number;
  const { ServiceUnavailableError } = await import('../../src/errors/ApiError.js');
  const transient = () => new ServiceUnavailableError('NOAA', Object.assign(new Error('boom'), { code: 'ECONNRESET' }) as never);
  return { service, NOT_PUBLISHED: mod.NWS_PRODUCT_NOT_PUBLISHED, cacheSize, transient };
}

function route(list: unknown, product: unknown = { productText: TEXT }): void {
  mockGet.mockImplementation(async (...args: unknown[]) => {
    const url = String(args[0]);
    return { data: url.startsWith('/products/types/') ? list : product };
  });
}

beforeEach(() => {
  mockGet.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('getLatestTextProduct SRF', () => {
  it('asks the SRF list for the office, then the newest product, and returns it', async () => {
    const { service } = await load();
    route(LIST);
    const result = await service.getLatestTextProduct('SRF', 'MFL');
    expect(urls()).toEqual(['/products/types/SRF/locations/MFL', `/products/${NEW_ID}`]);
    expect(result).toEqual({ id: NEW_ID, issuanceTime: '2026-12-21T09:00:00+00:00', productText: TEXT });
  });

  it('answers the sentinel for an empty list after one request, beside a non-empty control (G47)', async () => {
    const control = await load();
    route(LIST);
    expect(await control.service.getLatestTextProduct('SRF', 'MFL')).not.toBe(control.NOT_PUBLISHED);

    mockGet.mockReset();
    const { service, NOT_PUBLISHED } = await load();
    route({ '@graph': [] });
    expect(await service.getLatestTextProduct('SRF', 'BOU')).toBe(NOT_PUBLISHED);
    expect(urls()).toEqual(['/products/types/SRF/locations/BOU']);
  });

  it('keeps SRF and AFD of one office as two cache entries, and a second SRF call makes no request', async () => {
    const { service, cacheSize } = await load();
    route(LIST);
    await service.getLatestTextProduct('SRF', 'MFL');
    expect(cacheSize()).toBe(1);
    await service.getLatestTextProduct('AFD', 'MFL');
    expect(cacheSize()).toBe(2);
    expect(mockGet).toHaveBeenCalledTimes(4);
    await service.getLatestTextProduct('SRF', 'MFL');
    expect(mockGet).toHaveBeenCalledTimes(4);
    await service.getLatestTextProduct('SRF', 'TBW');
    expect(cacheSize()).toBe(3);
  });

  it('shares one pull for two concurrent SRF calls with the cache off (G169)', async () => {
    const { service, cacheSize } = await load('false');
    route(LIST);
    const [a, b] = await Promise.all([
      service.getLatestTextProduct('SRF', 'MFL'),
      service.getLatestTextProduct('SRF', 'MFL')
    ]);
    expect(a).toEqual(b);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(cacheSize()).toBe(0);
    expect((service as unknown as NoaaPrivate).productInFlight.size).toBe(0);
  });

  const badProducts: Array<[string, unknown]> = [
    ['empty string', ''],
    ['empty object', {}],
    ['empty productText', { productText: '' }]
  ];
  it.each(badProducts)('throws on an unusable product body (%s) and caches nothing (G4, G111)', async (_n, body) => {
    const { service, cacheSize } = await load();
    route(LIST, body);
    await expect(service.getLatestTextProduct('SRF', 'MFL')).rejects.toThrow('not in the expected shape');
    expect(cacheSize()).toBe(0);
  });

  it('throws on an unknown type before any request, naming the three', async () => {
    const { service } = await load();
    route(LIST);
    await expect(service.getLatestTextProduct('RVS' as never, 'MFL')).rejects.toThrow('AFD, HWO or SRF');
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('asks a 503 list once (no retry)', async () => {
    const { service, cacheSize, transient } = await load();
    mockGet.mockImplementation(async () => {
      throw transient();
    });
    await expect(service.getLatestTextProduct('SRF', 'MFL')).rejects.toThrow();
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(cacheSize()).toBe(0);
  });
});
