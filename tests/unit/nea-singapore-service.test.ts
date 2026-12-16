/**
 * Unit tests for `NeaSingaporeService` (`src/services/neaSingapore.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened. Bodies are the live
 * captures in `tests/fixtures/nea-singapore/`.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return {
    mockGet,
    mockCreate: vi.fn((config: unknown) => ({
      config,
      get: (...args: unknown[]) => mockGet(...args)
    }))
  };
});

vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { NeaSingaporeService, NEA_REQUEST_TIMEOUT_MS } from '../../src/services/neaSingapore.js';
import { NEA_MAX_RESPONSE_BYTES, NEA_UNUSABLE_MESSAGE } from '../../src/utils/singaporeReadings.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

function capture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/nea-singapore/${name}.json`, import.meta.url), 'utf8'));
}

const WBGT = capture('wbgt');
const RAINFALL = capture('rainfall');
const TEMPERATURE = capture('temperature');
const HUMIDITY = capture('humidity');
const NOT_FOUND = capture('not-found');
const PSI = capture('psi');
const PM25 = capture('pm25');

const BODIES: Record<string, unknown> = {
  weather: WBGT,
  rainfall: RAINFALL,
  'air-temperature': TEMPERATURE,
  'relative-humidity': HUMIDITY,
  psi: PSI,
  pm25: PM25
};

/** Answer each request with the capture its URL names. */
function serveCaptures(): void {
  mockGet.mockImplementation((url: string) => {
    const key = url.slice(url.lastIndexOf('/') + 1);
    return Promise.resolve({ data: BODIES[key], status: 200 });
  });
}

function ok(data: unknown) {
  return Promise.resolve({ data, status: 200 });
}

function axiosErr(props: { code?: string; message?: string; status?: number }) {
  return Object.assign(new Error(props.message ?? 'boom https://api-open.data.gov.sg/x?api=wbgt'), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
}

function cacheOf(service: NeaSingaporeService): Cache<unknown> {
  return (service as unknown as { cache: Cache<unknown> }).cache;
}

function regionCacheOf(service: NeaSingaporeService): Cache<unknown> {
  return (service as unknown as { regionCache: Cache<unknown> }).regionCache;
}

describe('NeaSingaporeService', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const savedEnabled = CacheConfig.enabled;

  beforeEach(() => {
    mockGet.mockReset();
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    (CacheConfig as { enabled: boolean }).enabled = true;
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
    vi.restoreAllMocks();
  });

  it('pins the byte cap and the request cap to literals, and both axios limits to the cap (G160)', () => {
    expect(NEA_MAX_RESPONSE_BYTES).toBe(262_144);
    expect(NEA_REQUEST_TIMEOUT_MS).toBe(5_000);
    mockCreate.mockClear();
    new NeaSingaporeService();
    const config = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config.maxContentLength).toBe(262_144);
    expect(config.maxBodyLength).toBe(262_144);
    expect(config.maxRedirects).toBe(0);
    expect((config.headers as Record<string, string>).Accept).toBe('application/json');
    expect(config.timeout).toBe(Math.min(CacheConfig.apiTimeoutMs, 5_000));
  });

  describe('request', () => {
    it('sends each product to its own URL and params, with no coordinate or date (positive control)', async () => {
      serveCaptures();
      const service = new NeaSingaporeService();
      const feeds = [
        await service.getWbgt(),
        await service.getRainfall(),
        await service.getTemperature(),
        await service.getHumidity()
      ];
      for (const feed of feeds) {
        expect(feed.stations.length).toBeGreaterThan(0);
      }
      const calls = mockGet.mock.calls as Array<[string, { params?: Record<string, unknown> }?]>;
      expect(calls.map((c) => c[0])).toEqual([
        'https://api-open.data.gov.sg/v2/real-time/api/weather',
        'https://api-open.data.gov.sg/v2/real-time/api/rainfall',
        'https://api-open.data.gov.sg/v2/real-time/api/air-temperature',
        'https://api-open.data.gov.sg/v2/real-time/api/relative-humidity'
      ]);
      expect(calls[0]?.[1]?.params).toEqual({ api: 'wbgt' });
      expect(calls[1]?.[1]?.params).toBeUndefined();
      expect(calls[2]?.[1]?.params).toBeUndefined();
      expect(calls[3]?.[1]?.params).toBeUndefined();
    });

    it('honours a baseUrl override', async () => {
      serveCaptures();
      await new NeaSingaporeService({ baseUrl: 'http://127.0.0.1:9' }).getRainfall();
      expect((mockGet.mock.calls[0] as [string])[0]).toBe('http://127.0.0.1:9/v2/real-time/api/rainfall');
    });
  });

  describe('error mapping', () => {
    const cases: Array<[string, { code?: string; status?: number; message?: string }, string]> = [
      ['429', { status: 429 }, 'NEA Singapore rate limit exceeded'],
      ['503', { status: 503 }, 'NEA Singapore server error (status 503)'],
      ['404', { status: 404 }, 'NEA Singapore returned status 404'],
      ['301', { status: 301 }, 'NEA Singapore returned status 301'],
      ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 262144 exceeded' }, 'NEA Singapore response too large'],
      ['timeout', { code: 'ECONNABORTED' }, 'NEA Singapore request timed out'],
      ['ETIMEDOUT', { code: 'ETIMEDOUT' }, 'NEA Singapore request timed out'],
      ['ECONNREFUSED', { code: 'ECONNREFUSED' }, 'Unable to connect to the NEA Singapore service'],
      ['EHOSTUNREACH', { code: 'EHOSTUNREACH' }, 'Unable to connect to the NEA Singapore service'],
      ['unknown', { code: 'EWHATEVER' }, 'Unknown error occurred while contacting the NEA Singapore service']
    ];

    for (const [name, props, text] of cases) {
      it(`maps ${name} to a fixed text, one request (no retry), one warn, marked logged`, async () => {
        mockGet.mockImplementation(() => Promise.reject(axiosErr(props)));
        const error = await new NeaSingaporeService().getWbgt().catch((e: Error) => e);
        expect((error as Error).message).toBe(text);
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({ service: 'NEA', product: 'wbgt' });
        expect(wasLogged(error)).toBe(true);
      });
    }

    it('a 404 carrying the not-found body gives the status text, not the unusable text', async () => {
      mockGet.mockImplementation(() =>
        Promise.reject(Object.assign(new Error('x'), { response: { status: 404, data: NOT_FOUND } }))
      );
      const error = await new NeaSingaporeService().getRainfall().catch((e: Error) => e);
      expect((error as Error).message).toBe('NEA Singapore returned status 404');
    });

    const unusable: Array<[string, unknown]> = [
      ['empty string', ''],
      ['not-found body on a 200', NOT_FOUND],
      ['array of junk', [1, 'x', null]]
    ];
    for (const [name, data] of unusable) {
      it(`an unusable 200 (${name}) throws the fixed text, logs UNUSABLE_BODY once and is not cached`, async () => {
        mockGet.mockImplementation(() => ok(data));
        const service = new NeaSingaporeService();
        const error = await service.getRainfall().catch((e: Error) => e);
        expect((error as Error).message).toBe(NEA_UNUSABLE_MESSAGE);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({
          service: 'NEA',
          product: 'rainfall',
          code: 'UNUSABLE_BODY',
          status: 200
        });
        expect(wasLogged(error)).toBe(true);
        expect(cacheOf(service).getStats().size).toBe(0);
        await service.getRainfall().catch(() => undefined);
        expect(mockGet).toHaveBeenCalledTimes(2);
      });
    }

    it('a rainfall body served for the temperature product is unusable (type check in the parser)', async () => {
      mockGet.mockImplementation(() => ok(RAINFALL));
      const error = await new NeaSingaporeService().getTemperature().catch((e: Error) => e);
      expect((error as Error).message).toBe(NEA_UNUSABLE_MESSAGE);
    });

    it('never carries a URL, host or station name in a message or a logger argument', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })));
      const error = await new NeaSingaporeService().getWbgt().catch((e: Error) => e);
      mockGet.mockImplementation(() => ok(NOT_FOUND));
      const error2 = await new NeaSingaporeService().getHumidity().catch((e: Error) => e);
      serveCaptures();
      const wbgt = (await new NeaSingaporeService().getWbgt()).stations;
      const names = wbgt.map((s) => s.name).filter((n) => n.length > 0);
      expect(names.length).toBeGreaterThan(0);
      const text = JSON.stringify([
        (error as Error).message,
        (error2 as Error).message,
        warnSpy.mock.calls,
        errorSpy.mock.calls
      ]);
      for (const needle of ['http', 'data.gov', 'api-open', ...names]) {
        expect(text).not.toContain(needle);
      }
    });
  });

  describe('cache', () => {
    it('a cached file keeps its own instant, so a repeat call is judged by the caller clock (G7)', async () => {
      serveCaptures();
      const service = new NeaSingaporeService();
      const first = await service.getWbgt();
      const second = await service.getWbgt();
      expect(second).toEqual(first);
      expect(second.observedAtMs).toBe(first.observedAtMs);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('four products use four keys', async () => {
      serveCaptures();
      const service = new NeaSingaporeService();
      await service.getWbgt();
      await service.getRainfall();
      await service.getTemperature();
      await service.getHumidity();
      expect(mockGet).toHaveBeenCalledTimes(4);
      expect(cacheOf(service).getStats().size).toBe(4);
      await service.getWbgt();
      await service.getRainfall();
      await service.getTemperature();
      await service.getHumidity();
      expect(mockGet).toHaveBeenCalledTimes(4);
    });

    it('CACHE_ENABLED=false gives two requests and writes nothing (G169)', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      serveCaptures();
      const service = new NeaSingaporeService();
      await service.getRainfall();
      await service.getRainfall();
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(cacheOf(service).getStats().size).toBe(0);
    });

    it('CACHE_ENABLED=false ignores an entry already held (the read guard, G169)', async () => {
      serveCaptures();
      const service = new NeaSingaporeService();
      await service.getRainfall();
      (CacheConfig as { enabled: boolean }).enabled = false;
      await service.getRainfall();
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('two concurrent cold calls make one request', async () => {
      let release: (v: unknown) => void = () => undefined;
      mockGet.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
      const service = new NeaSingaporeService();
      const a = service.getTemperature();
      const b = service.getTemperature();
      release({ data: TEMPERATURE, status: 200 });
      expect((await a).stations.length).toBeGreaterThan(0);
      expect((await b).stations.length).toBeGreaterThan(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });
  describe('regional PSI and PM2.5 files', () => {
    const METHODS = [
      ['getPsi', 'psi', 'https://api-open.data.gov.sg/v2/real-time/api/psi', PSI],
      ['getPm25', 'pm25', 'https://api-open.data.gov.sg/v2/real-time/api/pm25', PM25]
    ] as const;

    for (const [method, product, url, body] of METHODS) {
      describe(method, () => {
        it('sends one request to its own URL with no params, coordinate or date, and parses five regions', async () => {
          mockGet.mockImplementation(() => ok(body));
          const feed = await new NeaSingaporeService()[method]();
          expect(Object.keys(feed.regions).sort()).toEqual(['central', 'east', 'north', 'south', 'west']);
          expect(mockGet).toHaveBeenCalledTimes(1);
          const call = mockGet.mock.calls[0] as [string, { params?: unknown }?];
          expect(call[0]).toBe(url);
          expect(call[1]?.params).toBeUndefined();
        });

        const cases: Array<[string, { status: number }, string]> = [
          ['429', { status: 429 }, 'NEA Singapore rate limit exceeded'],
          ['503', { status: 503 }, 'NEA Singapore server error (status 503)'],
          ['404', { status: 404 }, 'NEA Singapore returned status 404']
        ];
        for (const [name, props, text] of cases) {
          it(`maps ${name} to the fixed text: one request, one warn, marked logged`, async () => {
            mockGet.mockImplementation(() =>
              Promise.reject(
                Object.assign(axiosErr(props), name === '404' ? { response: { status: 404, data: NOT_FOUND } } : {})
              )
            );
            const error = await new NeaSingaporeService()[method]().catch((e: Error) => e);
            expect((error as Error).message).toBe(text);
            expect(mockGet).toHaveBeenCalledTimes(1);
            expect(warnSpy).toHaveBeenCalledTimes(1);
            expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({ service: 'NEA', product });
            expect(wasLogged(error)).toBe(true);
          });
        }

        it('an unusable 200 logs UNUSABLE_BODY once and is not cached', async () => {
          mockGet.mockImplementation(() => ok(NOT_FOUND));
          const service = new NeaSingaporeService();
          const error = await service[method]().catch((e: Error) => e);
          expect((error as Error).message).toBe(NEA_UNUSABLE_MESSAGE);
          expect(warnSpy).toHaveBeenCalledTimes(1);
          expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({
            service: 'NEA',
            product,
            code: 'UNUSABLE_BODY',
            status: 200
          });
          expect(wasLogged(error)).toBe(true);
          expect(regionCacheOf(service).getStats().size).toBe(0);
          await service[method]().catch(() => undefined);
          expect(mockGet).toHaveBeenCalledTimes(2);
        });

        it('two concurrent cold calls make one request', async () => {
          let release: (v: unknown) => void = () => undefined;
          mockGet.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
          const service = new NeaSingaporeService();
          const a = service[method]();
          const b = service[method]();
          release({ data: body, status: 200 });
          await a;
          await b;
          expect(mockGet).toHaveBeenCalledTimes(1);
        });

        it('CACHE_ENABLED=false gives two requests and writes nothing (G169)', async () => {
          (CacheConfig as { enabled: boolean }).enabled = false;
          mockGet.mockImplementation(() => ok(body));
          const service = new NeaSingaporeService();
          await service[method]();
          await service[method]();
          expect(mockGet).toHaveBeenCalledTimes(2);
          expect(regionCacheOf(service).getStats().size).toBe(0);
        });
      });
    }

    it('six files use six keys, and a repeat of each makes no request', async () => {
      serveCaptures();
      const service = new NeaSingaporeService();
      const all = () => [
        service.getWbgt(),
        service.getRainfall(),
        service.getTemperature(),
        service.getHumidity(),
        service.getPsi(),
        service.getPm25()
      ];
      await Promise.all(all());
      expect(mockGet).toHaveBeenCalledTimes(6);
      expect(cacheOf(service).getStats().size).toBe(4);
      expect(regionCacheOf(service).getStats().size).toBe(2);
      await Promise.all(all());
      expect(mockGet).toHaveBeenCalledTimes(6);
    });

    it('carries no URL or host in a message or a logger argument', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })));
      const error = await new NeaSingaporeService().getPsi().catch((e: Error) => e);
      mockGet.mockImplementation(() => ok(NOT_FOUND));
      const error2 = await new NeaSingaporeService().getPm25().catch((e: Error) => e);
      const text = JSON.stringify([(error as Error).message, (error2 as Error).message, warnSpy.mock.calls, errorSpy.mock.calls]);
      for (const needle of ['http', 'data.gov', 'api-open']) {
        expect(text).not.toContain(needle);
      }
    });
  });
});
