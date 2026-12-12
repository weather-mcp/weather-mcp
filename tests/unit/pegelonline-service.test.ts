/**
 * Unit tests for `PegelonlineService` (`src/services/pegelonline.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened. Bodies are the live
 * captures in `tests/fixtures/pegelonline/`.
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

import { PegelonlineService, PEGEL_REQUEST_TIMEOUT_MS } from '../../src/services/pegelonline.js';
import { PEGEL_MAX_RESPONSE_BYTES, PEGEL_UNUSABLE_MESSAGE } from '../../src/utils/pegelGauges.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

function capture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/pegelonline/${name}.json`, import.meta.url), 'utf8'));
}

const DUISBURG = capture('duisburg');

function ok(data: unknown) {
  return Promise.resolve({ data, status: 200 });
}

function axiosErr(props: { code?: string; message?: string; status?: number }) {
  return Object.assign(new Error(props.message ?? 'boom https://www.pegelonline.wsv.de/x?latitude=51.43'), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
}

function cacheOf(service: PegelonlineService): Cache<unknown> {
  return (service as unknown as { cache: Cache<unknown> }).cache;
}

describe('PegelonlineService', () => {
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
    expect(PEGEL_MAX_RESPONSE_BYTES).toBe(1_048_576);
    expect(PEGEL_REQUEST_TIMEOUT_MS).toBe(5000);
    mockCreate.mockClear();
    new PegelonlineService();
    const config = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config.maxContentLength).toBe(1_048_576);
    expect(config.maxBodyLength).toBe(1_048_576);
    expect(config.maxRedirects).toBe(0);
    expect((config.headers as Record<string, string>).Accept).toBe('application/json');
    expect(config.timeout).toBe(Math.min(CacheConfig.apiTimeoutMs, 5000));
  });

  describe('request', () => {
    it('sends the documented URL and params (positive control)', async () => {
      mockGet.mockImplementation(() => ok(DUISBURG));
      const stations = await new PegelonlineService().getStationsNear(51.4321, 6.7712);
      expect(stations.length).toBeGreaterThan(0);
      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toBe('https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json');
      expect(config.params).toEqual({
        latitude: 51.43,
        longitude: 6.77,
        radius: 26,
        includeTimeseries: true,
        includeCurrentMeasurement: true,
        prettyprint: false
      });
    });

    it('honours a baseUrl override', async () => {
      mockGet.mockImplementation(() => ok(DUISBURG));
      await new PegelonlineService({ baseUrl: 'http://127.0.0.1:9' }).getStationsNear(51.43, 6.77);
      expect((mockGet.mock.calls[0] as [string])[0]).toBe(
        'http://127.0.0.1:9/webservices/rest-api/v2/stations.json'
      );
    });
  });

  describe('error mapping', () => {
    const cases: Array<[string, { code?: string; status?: number; message?: string }, string]> = [
      ['429', { status: 429 }, 'PEGELONLINE rate limit exceeded'],
      ['503', { status: 503 }, 'PEGELONLINE server error (status 503)'],
      ['404', { status: 404 }, 'PEGELONLINE returned status 404'],
      ['301', { status: 301 }, 'PEGELONLINE returned status 301'],
      ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1048576 exceeded' }, 'PEGELONLINE response too large'],
      ['timeout', { code: 'ECONNABORTED' }, 'PEGELONLINE request timed out'],
      ['ETIMEDOUT', { code: 'ETIMEDOUT' }, 'PEGELONLINE request timed out'],
      ['ECONNREFUSED', { code: 'ECONNREFUSED' }, 'Unable to connect to the PEGELONLINE service'],
      ['EHOSTUNREACH', { code: 'EHOSTUNREACH' }, 'Unable to connect to the PEGELONLINE service'],
      ['unknown', { code: 'EWHATEVER' }, 'Unknown error occurred while contacting the PEGELONLINE service']
    ];

    for (const [name, props, text] of cases) {
      it(`maps ${name} to a fixed text, one request, one warn, marked logged`, async () => {
        mockGet.mockImplementation(() => Promise.reject(axiosErr(props)));
        const error = await new PegelonlineService().getStationsNear(51.43, 6.77).catch((e: Error) => e);
        expect((error as Error).message).toBe(text);
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(wasLogged(error)).toBe(true);
      });
    }

    const unusable: Array<[string, unknown]> = [
      ['empty string', ''],
      ['400 body object', { status: 400, message: 'bad' }],
      ['array of junk', [1, 'x', null]]
    ];
    for (const [name, data] of unusable) {
      it(`an unusable 200 (${name}) throws the fixed text, logs UNUSABLE_BODY once and is not cached`, async () => {
        mockGet.mockImplementation(() => ok(data));
        const service = new PegelonlineService();
        const error = await service.getStationsNear(51.43, 6.77).catch((e: Error) => e);
        expect((error as Error).message).toBe(PEGEL_UNUSABLE_MESSAGE);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({ service: 'PEGELONLINE', code: 'UNUSABLE_BODY', status: 200 });
        expect(wasLogged(error)).toBe(true);
        expect(cacheOf(service).getStats().size).toBe(0);
        await service.getStationsNear(51.43, 6.77).catch(() => undefined);
        expect(mockGet).toHaveBeenCalledTimes(2);
      });
    }

    it('never carries a URL, host, coordinate or station name in a message or a logger argument', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })));
      const error = await new PegelonlineService().getStationsNear(51.4321, 6.7712).catch((e: Error) => e);
      mockGet.mockImplementation(() => ok({ status: 400 }));
      const error2 = await new PegelonlineService().getStationsNear(51.4321, 6.7712).catch((e: Error) => e);
      const text = JSON.stringify([
        (error as Error).message,
        (error2 as Error).message,
        warnSpy.mock.calls,
        errorSpy.mock.calls
      ]);
      for (const needle of ['http', 'pegelonline.wsv', '51.4', '6.77', 'DUISBURG', 'RHEIN']) {
        expect(text).not.toContain(needle);
      }
    });
  });

  describe('cache', () => {
    it('caches a parsed list', async () => {
      mockGet.mockImplementation(() => ok(DUISBURG));
      const service = new PegelonlineService();
      const first = await service.getStationsNear(51.43, 6.77);
      const second = await service.getStationsNear(51.43, 6.77);
      expect(second).toEqual(first);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('caches an empty list too', async () => {
      mockGet.mockImplementation(() => ok([]));
      const service = new PegelonlineService();
      expect(await service.getStationsNear(51.43, 6.77)).toEqual([]);
      expect(await service.getStationsNear(51.43, 6.77)).toEqual([]);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(cacheOf(service).getStats().size).toBe(1);
    });

    it('two points inside one 2 dp cell share a request and two cells do not', async () => {
      mockGet.mockImplementation(() => ok(DUISBURG));
      const service = new PegelonlineService();
      await service.getStationsNear(51.4321, 6.7712);
      await service.getStationsNear(51.4349, 6.7749);
      expect(mockGet).toHaveBeenCalledTimes(1);
      await service.getStationsNear(51.44, 6.77);
      await service.getStationsNear(51.43, 6.78);
      expect(mockGet).toHaveBeenCalledTimes(3);
    });

    it('CACHE_ENABLED=false gives two requests and writes nothing (G169)', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockImplementation(() => ok(DUISBURG));
      const service = new PegelonlineService();
      await service.getStationsNear(51.43, 6.77);
      await service.getStationsNear(51.43, 6.77);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(cacheOf(service).getStats().size).toBe(0);
    });

    it('CACHE_ENABLED=false ignores an entry already held (the read guard, G169)', async () => {
      mockGet.mockImplementation(() => ok(DUISBURG));
      const service = new PegelonlineService();
      await service.getStationsNear(51.43, 6.77);
      (CacheConfig as { enabled: boolean }).enabled = false;
      await service.getStationsNear(51.43, 6.77);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('two concurrent cold calls make one request', async () => {
      let release: (v: unknown) => void = () => undefined;
      mockGet.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
      const service = new PegelonlineService();
      const a = service.getStationsNear(51.43, 6.77);
      const b = service.getStationsNear(51.43, 6.77);
      release({ data: DUISBURG, status: 200 });
      expect((await a).length).toBeGreaterThan(0);
      expect((await b).length).toBeGreaterThan(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });
});
