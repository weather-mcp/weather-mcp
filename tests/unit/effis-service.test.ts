/**
 * Unit tests for `EffisService` (`src/services/effis.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened. Bodies are the live
 * captures in `tests/fixtures/effis/`.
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

import { EffisService, EFFIS_REQUEST_TIMEOUT_MS } from '../../src/services/effis.js';
import { EFFIS_MAX_RESPONSE_BYTES, EFFIS_UNUSABLE_RESPONSE_TEXT } from '../../src/utils/effisFireDanger.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

function body(name: string): string {
  return readFileSync(new URL(`../fixtures/effis/${name}.html`, import.meta.url), 'utf8');
}

const SEVILLE = body('seville');
const SEA = body('sea');
const TEMPLATE = body('template');
const RANGE = body('range');
const BAD = body('bad');

function ok(data: unknown) {
  return Promise.resolve({ data, status: 200 });
}

function axiosErr(props: { code?: string; message?: string; status?: number }) {
  return Object.assign(new Error(props.message ?? 'boom https://maps.effis.emergency.copernicus.eu/gwis?x=1'), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
}

function cacheOf(service: EffisService): Cache<unknown> {
  return (service as unknown as { cache: Cache<unknown> }).cache;
}

const DATE = '2026-12-12';

describe('EffisService', () => {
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
    expect(EFFIS_MAX_RESPONSE_BYTES).toBe(65_536);
    expect(EFFIS_REQUEST_TIMEOUT_MS).toBe(5000);
    mockCreate.mockClear();
    new EffisService();
    const config = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config.maxContentLength).toBe(65_536);
    expect(config.maxBodyLength).toBe(65_536);
    expect(config.maxRedirects).toBe(0);
    expect(config.responseType).toBe('text');
    expect(config.timeout).toBe(Math.min(CacheConfig.apiTimeoutMs, 5000));
  });

  describe('request', () => {
    it('sends the documented URL and params (positive control)', async () => {
      mockGet.mockImplementation(() => ok(SEVILLE));
      const result = await new EffisService().getFireDanger(37.3891, -5.9845, DATE);
      expect(result.state).toBe('value');
      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toBe('https://maps.effis.emergency.copernicus.eu/gwis');
      expect(config.params).toEqual({
        service: 'WMS',
        version: '1.1.1',
        request: 'GetFeatureInfo',
        layers: 'ecmwf.query',
        query_layers: 'ecmwf.query',
        styles: '',
        srs: 'EPSG:4326',
        bbox: '-6.03,37.34,-5.93,37.44',
        width: 101,
        height: 101,
        x: 50,
        y: 50,
        feature_count: 1,
        info_format: 'text/html',
        format: 'image/png',
        time: DATE
      });
    });

    it('honours a baseUrl override', async () => {
      mockGet.mockImplementation(() => ok(SEVILLE));
      await new EffisService({ baseUrl: 'http://127.0.0.1:9' }).getFireDanger(37.39, -5.98, DATE);
      expect((mockGet.mock.calls[0] as [string])[0]).toBe('http://127.0.0.1:9/gwis');
    });
  });

  describe('error mapping', () => {
    const cases: Array<[string, { code?: string; status?: number; message?: string }, string]> = [
      ['429', { status: 429 }, 'EFFIS rate limit exceeded'],
      ['503', { status: 503 }, 'EFFIS server error (status 503)'],
      ['404', { status: 404 }, 'EFFIS returned status 404'],
      ['301', { status: 301 }, 'EFFIS returned status 301'],
      ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 65536 exceeded' }, 'EFFIS response too large'],
      ['timeout', { code: 'ECONNABORTED' }, 'EFFIS request timed out'],
      ['ETIMEDOUT', { code: 'ETIMEDOUT' }, 'EFFIS request timed out'],
      ['ECONNREFUSED', { code: 'ECONNREFUSED' }, 'Unable to connect to the EFFIS service'],
      ['EHOSTUNREACH', { code: 'EHOSTUNREACH' }, 'Unable to connect to the EFFIS service'],
      ['unknown', { code: 'EWHATEVER' }, 'Unknown error occurred while contacting the EFFIS service']
    ];

    for (const [name, props, text] of cases) {
      it(`maps ${name} to a fixed text, one request, one warn, marked logged`, async () => {
        mockGet.mockImplementation(() => Promise.reject(axiosErr(props)));
        const error = await new EffisService().getFireDanger(37.39, -5.98, DATE).catch((e: Error) => e);
        expect((error as Error).message).toBe(text);
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(wasLogged(error)).toBe(true);
      });
    }

    for (const [name, text] of [['template', TEMPLATE], ['range', RANGE], ['ServiceException', BAD]] as const) {
      it(`an unusable 200 (${name}) throws the fixed text, logs UNUSABLE_BODY once and is not cached`, async () => {
        mockGet.mockImplementation(() => ok(text));
        const service = new EffisService();
        const error = await service.getFireDanger(37.39, -5.98, DATE).catch((e: Error) => e);
        expect((error as Error).message).toBe(EFFIS_UNUSABLE_RESPONSE_TEXT);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({ service: 'EFFIS', code: 'UNUSABLE_BODY', status: 200 });
        expect(wasLogged(error)).toBe(true);
        await service.getFireDanger(37.39, -5.98, DATE).catch(() => undefined);
        expect(mockGet).toHaveBeenCalledTimes(2);
      });
    }

    it('never carries a URL, host, coordinate or date in a message or a logger argument', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })));
      const error = await new EffisService().getFireDanger(37.3891, -5.9845, DATE).catch((e: Error) => e);
      mockGet.mockImplementation(() => ok(TEMPLATE));
      const error2 = await new EffisService().getFireDanger(37.3891, -5.9845, DATE).catch((e: Error) => e);
      const text = JSON.stringify([
        (error as Error).message,
        (error2 as Error).message,
        warnSpy.mock.calls,
        errorSpy.mock.calls
      ]);
      for (const needle of ['http', 'effis.emergency', '37.3', '5.98', '2026-12-12']) {
        expect(text).not.toContain(needle);
      }
    });
  });

  describe('cache', () => {
    it('caches a value and a masked answer', async () => {
      mockGet.mockImplementation(() => ok(SEVILLE));
      const service = new EffisService();
      await service.getFireDanger(37.39, -5.98, DATE);
      await service.getFireDanger(37.39, -5.98, DATE);
      expect(mockGet).toHaveBeenCalledTimes(1);

      mockGet.mockReset();
      mockGet.mockImplementation(() => ok(SEA));
      const masked = await service.getFireDanger(60.1, 5.1, DATE);
      expect(masked).toEqual({ state: 'masked' });
      await service.getFireDanger(60.1, 5.1, DATE);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('re-requests an absent answer and writes nothing', async () => {
      mockGet.mockImplementation(() => ok(''));
      const service = new EffisService();
      expect(await service.getFireDanger(37.39, -5.98, DATE)).toEqual({ state: 'absent' });
      expect(await service.getFireDanger(37.39, -5.98, DATE)).toEqual({ state: 'absent' });
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(cacheOf(service).getStats().size).toBe(0);
    });

    it('a different date and a different 2 dp point each miss', async () => {
      mockGet.mockImplementation(() => ok(SEVILLE));
      const service = new EffisService();
      await service.getFireDanger(37.39, -5.98, DATE);
      await service.getFireDanger(37.39, -5.98, '2026-12-13');
      await service.getFireDanger(37.4, -5.98, DATE);
      await service.getFireDanger(37.39, -5.97, DATE);
      expect(mockGet).toHaveBeenCalledTimes(4);
    });

    it('two points inside one 2 dp cell share one entry', async () => {
      mockGet.mockImplementation(() => ok(SEVILLE));
      const service = new EffisService();
      await service.getFireDanger(37.3891, -5.9845, DATE);
      await service.getFireDanger(37.3902, -5.9831, DATE);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('CACHE_ENABLED=false gives two requests (the write guard, G169)', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockImplementation(() => ok(SEVILLE));
      const service = new EffisService();
      await service.getFireDanger(37.39, -5.98, DATE);
      await service.getFireDanger(37.39, -5.98, DATE);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(cacheOf(service).getStats().size).toBe(0);
    });

    it('two concurrent cold calls make one request', async () => {
      let release: (v: unknown) => void = () => undefined;
      mockGet.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
      const service = new EffisService();
      const a = service.getFireDanger(37.39, -5.98, DATE);
      const b = service.getFireDanger(37.39, -5.98, DATE);
      release({ data: SEVILLE, status: 200 });
      expect((await a).state).toBe('value');
      expect((await b).state).toBe('value');
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });
});
