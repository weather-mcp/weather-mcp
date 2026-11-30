/**
 * NOAAService.getLatestTextProduct — the newest AFD/HWO text product of one office (GD1, GD6).
 * The axios double is the hoisted `create` -> `{ get }` scaffold; `CacheConfig` is read at import,
 * so each block stubs the env and re-imports the service (G21).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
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

// Private members reached by name through the class, so a rename fails the typecheck.
type NoaaPrivate = {
  cache: NOAAService['cache'];
  productInFlight: NOAAService['productInFlight'];
};

// One structural shape for the four fixtures: the product list carries '@graph', the product carries productText.
type NwsFixture = { '@graph': Array<{ id: string; [key: string]: unknown }>; productText: string };

function fixture(name: string): NwsFixture {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
}

const LIST = fixture('nws-products-AFD-BOU.json');
const PRODUCT = fixture('nws-product-AFD-BOU.json');
const HWO = fixture('nws-products-HWO-LWX.json');
const EMPTY = fixture('nws-products-HWO-BOU-empty.json');
const NEWEST_ID = 'f8797b6d-79e8-4180-b0be-2b0af4f76228';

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
  // A retryable failure: with the ladder on, a second request would follow (G132).
  const transient = () => new ServiceUnavailableError('NOAA', Object.assign(new Error('boom'), { code: 'ECONNRESET' }) as never);
  return { service, NOT_PUBLISHED: mod.NWS_PRODUCT_NOT_PUBLISHED, cacheSize, transient };
}

/** Answer the list URL with `list` and any /products/<id> with `product`. */
function route(list: unknown, product: unknown = PRODUCT): void {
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

describe('getLatestTextProduct', () => {
  it('fetches the list, then the newest product, and returns it', async () => {
    const { service } = await load();
    route(LIST);
    const result = await service.getLatestTextProduct('AFD', 'BOU');
    expect(urls()).toEqual([`/products/types/AFD/locations/BOU`, `/products/${NEWEST_ID}`]);
    expect(result).toEqual({
      id: NEWEST_ID,
      issuanceTime: '2026-11-29T00:10:00+00:00',
      productText: PRODUCT.productText
    });
  });

  it('picks the greatest issuanceTime on a shuffled list', async () => {
    const { service } = await load();
    const shuffled = { '@graph': [LIST['@graph'][3], LIST['@graph'][0], LIST['@graph'][5], LIST['@graph'][1]] };
    route(shuffled);
    await service.getLatestTextProduct('AFD', 'BOU');
    expect(urls()[1]).toBe(`/products/${NEWEST_ID}`);
  });

  it('skips members with an unparseable time or a bad id', async () => {
    const { service } = await load();
    const g = LIST['@graph'];
    route({
      '@graph': [
        { ...g[0], issuanceTime: 'not a time' },
        { ...g[1], id: '../../etc/passwd' },
        null,
        g[2]
      ]
    });
    await service.getLatestTextProduct('AFD', 'BOU');
    expect(urls()[1]).toBe(`/products/${g[2].id}`);
  });

  it('throws when no member is usable', async () => {
    const { service } = await load();
    route({ '@graph': [{ id: 'bad', issuanceTime: 'x' }] });
    await expect(service.getLatestTextProduct('AFD', 'BOU')).rejects.toThrow();
    expect(urls()).toHaveLength(1);
  });

  it('answers the not-published sentinel for an empty list, beside a non-empty control (G47)', async () => {
    const { service, NOT_PUBLISHED } = await load();
    route(HWO);
    const control = await service.getLatestTextProduct('HWO', 'LWX');
    expect(control).not.toBe(NOT_PUBLISHED);
    expect((control as { id: string }).id).toBe(HWO['@graph'][0].id);

    mockGet.mockReset();
    route(EMPTY);
    const result = await service.getLatestTextProduct('HWO', 'BOU');
    expect(result).toBe(NOT_PUBLISHED);
    expect(urls()).toEqual(['/products/types/HWO/locations/BOU']);
  });

  it('caches the sentinel and a product (one request set per key)', async () => {
    const { service, NOT_PUBLISHED, cacheSize } = await load();
    route(EMPTY);
    await service.getLatestTextProduct('HWO', 'BOU');
    expect(await service.getLatestTextProduct('HWO', 'BOU')).toBe(NOT_PUBLISHED);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(cacheSize()).toBe(1);
  });

  const malformed: Array<[string, unknown]> = [
    ['empty object', {}],
    ['non-array @graph', { '@graph': 'x' }],
    ['null @graph', { '@graph': null }],
    ['HTML string', '<html>maintenance</html>'],
    ['null', null],
    ['empty string', '']
  ];
  it.each(malformed)('throws on a malformed list envelope (%s), caches nothing, re-requests', async (_n, body) => {
    const { service, cacheSize } = await load();
    route(body);
    await expect(service.getLatestTextProduct('AFD', 'BOU')).rejects.toThrow('not in the expected shape');
    expect(cacheSize()).toBe(0);
    await expect(service.getLatestTextProduct('AFD', 'BOU')).rejects.toThrow('not in the expected shape');
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  const badProducts: Array<[string, unknown]> = [
    ['empty string', ''],
    ['null', null],
    ['no productText', { id: NEWEST_ID }],
    ['empty productText', { productText: '' }],
    ['non-string productText', { productText: 5 }]
  ];
  it.each(badProducts)('throws on an unusable product body (%s) and caches nothing', async (_n, body) => {
    const { service, cacheSize } = await load();
    route(LIST, body);
    await expect(service.getLatestTextProduct('AFD', 'BOU')).rejects.toThrow();
    expect(cacheSize()).toBe(0);
    await expect(service.getLatestTextProduct('AFD', 'BOU')).rejects.toThrow();
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it('makes exactly one request per URL when the list request fails (no retry)', async () => {
    const { service, cacheSize, transient } = await load();
    mockGet.mockImplementation(async () => {
      throw transient();
    });
    await expect(service.getLatestTextProduct('AFD', 'BOU')).rejects.toThrow();
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(cacheSize()).toBe(0);
  });

  it('makes exactly one product request when it fails', async () => {
    const { service, transient } = await load();
    mockGet.mockImplementation(async (...args: unknown[]) => {
      if (String(args[0]).startsWith('/products/types/')) return { data: LIST };
      throw transient();
    });
    await expect(service.getLatestTextProduct('AFD', 'BOU')).rejects.toThrow();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each(['bou', 'BO', 'BOUU', 'B:U', '', 'BO1'])('rejects office %j before any request', async office => {
    const { service } = await load();
    route(LIST);
    await expect(service.getLatestTextProduct('AFD', office)).rejects.toThrow();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('rejects a malformed product id before the product request', async () => {
    const { service } = await load();
    route({ '@graph': [{ id: 'abc/../x', issuanceTime: '2026-11-28T00:00:00+00:00' }] });
    await expect(service.getLatestTextProduct('AFD', 'BOU')).rejects.toThrow();
    expect(urls()).toEqual(['/products/types/AFD/locations/BOU']);
  });

  it('keys the cache by type and office', async () => {
    const { service, cacheSize } = await load();
    route(LIST);
    await service.getLatestTextProduct('AFD', 'BOU');
    await service.getLatestTextProduct('HWO', 'BOU');
    await service.getLatestTextProduct('AFD', 'LWX');
    expect(cacheSize()).toBe(3);
    expect(mockGet).toHaveBeenCalledTimes(6);
  });

  it('CACHE_ENABLED=false skips the read and the write', async () => {
    const { service, cacheSize } = await load('false');
    route(LIST);
    await service.getLatestTextProduct('AFD', 'BOU');
    expect(cacheSize()).toBe(0);
    await service.getLatestTextProduct('AFD', 'BOU');
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it('dedupes two concurrent same-key calls, also with the cache disabled', async () => {
    for (const mode of ['true', 'false'] as const) {
      mockGet.mockReset();
      const { service } = await load(mode);
      route(LIST);
      const [a, b] = await Promise.all([
        service.getLatestTextProduct('AFD', 'BOU'),
        service.getLatestTextProduct('AFD', 'BOU')
      ]);
      expect(a).toEqual(b);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect((service as unknown as NoaaPrivate).productInFlight.size).toBe(0);
    }
  });

  it('leaves no in-flight entry after a failure', async () => {
    const { service } = await load();
    mockGet.mockImplementation(async () => {
      throw new Error('x');
    });
    await expect(service.getLatestTextProduct('AFD', 'BOU')).rejects.toThrow();
    expect((service as unknown as NoaaPrivate).productInFlight.size).toBe(0);
  });
});
