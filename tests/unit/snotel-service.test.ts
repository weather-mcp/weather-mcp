import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { SnotelService } from '../../src/services/snotel.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { CacheConfig } from '../../src/config/cache.js';
import { SNOTEL_MAX_RESPONSE_BYTES, SnotelShapeError } from '../../src/utils/snowpack.js';

const fixture = (n: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8'));
const STATIONS = fixture('snotel-stations-20261129.json');
const DATA = fixture('snotel-data-415-CO-20261129.json');

const NOW = Date.UTC(2026, 10, 29, 12);
const TRIPLET = '415:CO:SNTL';
const POINT_LAT = 39.4817123;
const POINT_LON = -106.0384456;

function axiosErr(code: string | undefined, opts: { status?: number; message?: string } = {}) {
  return Object.assign(
    new Error(opts.message ?? 'https://wcc.sc.egov.usda.gov/opaque 415:CO:SNTL axios text'),
    {
      code,
      response: opts.status === undefined ? undefined : { status: opts.status, data: 'body-text' }
    }
  );
}

interface Harness {
  service: SnotelService;
  calls: InternalAxiosRequestConfig[];
  setNext(fn: () => Promise<{ data: unknown }>): void;
}

function harness(next: () => Promise<{ data: unknown }>): Harness {
  const calls: InternalAxiosRequestConfig[] = [];
  let current = next;
  const adapter: AxiosAdapter = async (config) => {
    calls.push(config);
    const r = await current();
    return { data: r.data, status: 200, statusText: 'OK', headers: {}, config };
  };
  const service = new SnotelService();
  // The stub replaces the deadline wrapper; the wrapper has its own tests.
  (service as unknown as { client: { defaults: { adapter: AxiosAdapter } } }).client.defaults.adapter = adapter;
  return { service, calls, setNext: (fn) => { current = fn; } };
}

const ok = (data: unknown) => () => Promise.resolve({ data });
const fail = (e: unknown) => () => Promise.reject(e);

function warnArgs(): string {
  return JSON.stringify((logger.warn as unknown as { mock: { calls: unknown[] } }).mock.calls);
}
function warnCount(): number {
  return (logger.warn as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
}
function sizes(s: SnotelService): { stations: number; data: number; inS: number; inD: number } {
  const p = s as unknown as {
    stationsCache: { getStats(): { size: number } };
    dataCache: { getStats(): { size: number } };
    inFlightStations: Map<string, unknown>;
    inFlightData: Map<string, unknown>;
  };
  return {
    stations: p.stationsCache.getStats().size,
    data: p.dataCache.getStats().size,
    inS: p.inFlightStations.size,
    inD: p.inFlightData.size
  };
}

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('SnotelService requests', () => {
  it('sends the exact station request', async () => {
    const h = harness(ok(STATIONS));
    const list = await h.service.getStations();
    expect(list.stations).toHaveLength(919);
    expect(list.trimmed).toBe(false);
    expect(h.calls).toHaveLength(1);
    const c = h.calls[0]!;
    expect(c.baseURL).toBe('https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1');
    expect(c.url).toBe('/stations');
    expect(c.params).toEqual({ stationTriplets: '*:*:SNTL', activeOnly: true });
    expect(c.maxRedirects).toBe(0);
    expect(c.maxContentLength).toBe(SNOTEL_MAX_RESPONSE_BYTES);
    expect(c.headers.get('Accept')).toBe('application/json');
    const ua = String(c.headers.get('User-Agent'));
    expect(ua).toMatch(/^weather-mcp\/\S+ \(\+https:\/\/github\.com\/weather-mcp\/weather-mcp\)$/);
    expect(ua).not.toContain('@');
  });

  it('sends the exact data request and no coordinate', async () => {
    const h = harness(ok(DATA));
    const data = await h.service.getSiteData(TRIPLET, NOW);
    expect(data?.swe?.value).toBe(1.2);
    const c = h.calls[0]!;
    expect(c.url).toBe('/data');
    expect(c.params).toEqual({
      stationTriplets: TRIPLET,
      elements: 'WTEQ,SNWD',
      duration: 'DAILY',
      beginDate: '2026-11-22',
      endDate: '2026-11-29',
      centralTendencyType: 'MEDIAN'
    });
    const sent = JSON.stringify([c.url, c.baseURL, c.params, c.headers.toJSON()]);
    for (const s of [String(POINT_LAT), String(POINT_LON), '39.48', '106.03']) {
      expect(sent).not.toContain(s);
    }
  });

  it('rejects an invalid triplet before any request', async () => {
    const h = harness(ok(DATA));
    for (const bad of ['415:CO', '415:co:SNTL', '', 'x:CO:SNTL', '415:CO:SNTL&x=1']) {
      await expect(h.service.getSiteData(bad, NOW)).rejects.toThrow('SNOTEL station id is invalid');
    }
    expect(h.calls).toHaveLength(0);
  });
});

describe('SnotelService caching', () => {
  it('serves a second call from cache, both methods', async () => {
    const h = harness(ok(STATIONS));
    await h.service.getStations();
    await h.service.getStations();
    expect(h.calls).toHaveLength(1);
    h.setNext(ok(DATA));
    await h.service.getSiteData(TRIPLET, NOW);
    await h.service.getSiteData(TRIPLET, NOW);
    expect(h.calls).toHaveLength(2);
  });

  it('makes two requests with CACHE_ENABLED=false', async () => {
    vi.spyOn(CacheConfig, 'enabled', 'get').mockReturnValue(false);
    const h = harness(ok(STATIONS));
    await h.service.getStations();
    await h.service.getStations();
    expect(h.calls).toHaveLength(2);
    h.setNext(ok(DATA));
    await h.service.getSiteData(TRIPLET, NOW);
    await h.service.getSiteData(TRIPLET, NOW);
    expect(h.calls).toHaveLength(4);
    expect(sizes(h.service)).toMatchObject({ stations: 0, data: 0 });
  });

  it('does not read a warm cache while CACHE_ENABLED=false', async () => {
    const h = harness(ok(STATIONS));
    await h.service.getStations();
    h.setNext(ok(DATA));
    await h.service.getSiteData(TRIPLET, NOW);
    vi.spyOn(CacheConfig, 'enabled', 'get').mockReturnValue(false);
    h.setNext(ok(STATIONS));
    await h.service.getStations();
    h.setNext(ok(DATA));
    await h.service.getSiteData(TRIPLET, NOW);
    expect(h.calls).toHaveLength(4);
  });

  it('shares one request between concurrent cold calls, each method', async () => {
    const h = harness(ok(STATIONS));
    const [a, b] = await Promise.all([h.service.getStations(), h.service.getStations()]);
    expect(a).toBe(b);
    expect(h.calls).toHaveLength(1);
    h.setNext(ok(DATA));
    const [c, d] = await Promise.all([
      h.service.getSiteData(TRIPLET, NOW),
      h.service.getSiteData(TRIPLET, NOW)
    ]);
    expect(c).toEqual(d);
    expect(h.calls).toHaveLength(2);
    expect(sizes(h.service)).toMatchObject({ inS: 0, inD: 0 });
  });

  it('removes the in-flight entry after a rejection and does not cache it', async () => {
    const h = harness(fail(axiosErr('ECONNABORTED')));
    await expect(h.service.getStations()).rejects.toThrow();
    await expect(h.service.getSiteData(TRIPLET, NOW)).rejects.toThrow();
    expect(sizes(h.service)).toEqual({ stations: 0, data: 0, inS: 0, inD: 0 });
  });

  it('keys data without ":" from the triplet', async () => {
    const h = harness(ok(DATA));
    await h.service.getSiteData(TRIPLET, NOW);
    const keys = Array.from(
      (h.service as unknown as { dataCache: { cache: Map<string, unknown> } }).dataCache.cache.keys()
    );
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain('415_CO_SNTL');
    expect(keys[0]).not.toContain('415:CO');
  });

  it('caches the no-data answer: a second call makes no request', async () => {
    const h = harness(ok([]));
    await expect(h.service.getSiteData(TRIPLET, NOW)).resolves.toBeUndefined();
    await expect(h.service.getSiteData(TRIPLET, NOW)).resolves.toBeUndefined();
    expect(h.calls).toHaveLength(1);
    expect(sizes(h.service).data).toBe(1);
  });

  it('uses its own TTL entries at each set', async () => {
    const h = harness(ok(STATIONS));
    const p = h.service as unknown as {
      stationsCache: { set: (...a: unknown[]) => void };
      dataCache: { set: (...a: unknown[]) => void };
    };
    const sSpy = vi.spyOn(p.stationsCache, 'set');
    const dSpy = vi.spyOn(p.dataCache, 'set');
    await h.service.getStations();
    h.setNext(ok(DATA));
    await h.service.getSiteData(TRIPLET, NOW);
    expect(sSpy.mock.calls[0]![2]).toBe(CacheConfig.ttl.snotelStations);
    expect(dSpy.mock.calls[0]![2]).toBe(CacheConfig.ttl.snotelData);
    expect(CacheConfig.ttl.snotelStations).toBe(24 * 60 * 60 * 1000);
    expect(CacheConfig.ttl.snotelData).toBe(3 * 60 * 60 * 1000);
  });
});

describe('SnotelService failures', () => {
  const cases: Array<[string, unknown, string]> = [
    ['oversize', axiosErr('ERR_BAD_RESPONSE', { status: 200, message: 'maxContentLength size of 4194304 exceeded' }), 'SNOTEL response too large'],
    ['3xx', axiosErr(undefined, { status: 302 }), 'SNOTEL redirected'],
    ['404', axiosErr('ERR_BAD_REQUEST', { status: 404 }), 'SNOTEL returned status 404'],
    ['500', axiosErr('ERR_BAD_RESPONSE', { status: 500 }), 'SNOTEL returned status 500'],
    ['ECONNABORTED', axiosErr('ECONNABORTED'), 'SNOTEL request timed out'],
    ['ETIMEDOUT', axiosErr('ETIMEDOUT'), 'SNOTEL request timed out'],
    ['ECONNREFUSED', axiosErr('ECONNREFUSED'), 'Unable to connect to SNOTEL'],
    ['unknown', axiosErr('EWHATEVER'), 'SNOTEL request failed unexpectedly']
  ];

  for (const method of ['stations', 'data'] as const) {
    for (const [name, err, text] of cases) {
      it(`${method}: ${name} maps to a fixed text, one request, one warn`, async () => {
        const h = harness(fail(err));
        const run = (): Promise<unknown> =>
          method === 'stations' ? h.service.getStations() : h.service.getSiteData(TRIPLET, NOW);
        const caught = await run().then(() => undefined, (e: unknown) => e);
        expect(caught).toBeInstanceOf(Error);
        const e = caught as Error;
        expect(e.message).toBe(text);
        expect(wasLogged(e)).toBe(true);
        expect(h.calls).toHaveLength(1);
        expect(warnCount()).toBe(1);
        for (const bad of ['wcc.sc.egov', '415', 'CO:SNTL', 'body-text', 'axios', 'opaque']) {
          expect(e.message).not.toContain(bad);
          expect(warnArgs()).not.toContain(bad);
        }
      });
    }
  }
});

describe('SnotelService refused bodies', () => {
  it('rejects a non-array and an all-invalid list with the parser error, uncached', async () => {
    const h = harness(ok({ not: 'an array' }));
    await expect(h.service.getStations()).rejects.toBeInstanceOf(SnotelShapeError);
    h.setNext(ok([{ stationTriplet: 'bad' }, null]));
    await expect(h.service.getStations()).rejects.toBeInstanceOf(SnotelShapeError);
    expect(sizes(h.service).stations).toBe(0);
    expect(h.calls).toHaveLength(2);
  });

  it('rejects a non-array data body, uncached', async () => {
    const h = harness(ok(''));
    await expect(h.service.getSiteData(TRIPLET, NOW)).rejects.toBeInstanceOf(SnotelShapeError);
    expect(sizes(h.service).data).toBe(0);
  });

  it('warns once with securityEvent for a trimmed list', async () => {
    const rows = Array.from({ length: 2001 }, (_, i) => ({
      stationTriplet: `${i + 1}:CO:SNTL`,
      name: `S${i}`,
      stateCode: 'CO',
      elevation: 9000,
      latitude: 39.5,
      longitude: -106
    }));
    const h = harness(ok(rows));
    const list = await h.service.getStations();
    expect(list.trimmed).toBe(true);
    expect(warnCount()).toBe(1);
    expect(warnArgs()).toContain('"securityEvent":true');
    expect(warnArgs()).toContain('"maxStations":2000');
  });
});
