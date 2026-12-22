/**
 * Unit tests for `EcccSwobService` (`src/services/ecccSwob.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened. Bodies are the live
 * captures in `tests/fixtures/eccc-swob/`.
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

import { EcccSwobService, SWOB_REQUEST_TIMEOUT_MS } from '../../src/services/ecccSwob.js';
import {
  SWOB_MAX_RESPONSE_BYTES,
  SWOB_UNUSABLE_MESSAGE,
  selectSwobReading,
  swobPoint,
  swobRequestParams
} from '../../src/utils/swobReadings.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

function capture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/eccc-swob/${name}.json`, import.meta.url), 'utf8'));
}

const BANFF = capture('banff');
// The clock the captures were taken against (G67).
const NOW = Date.parse('2026-12-13T22:46:00.000Z');

function ok(data: unknown) {
  return Promise.resolve({ data, status: 200 });
}

function axiosErr(props: { code?: string; message?: string; status?: number }) {
  return Object.assign(new Error(props.message ?? 'boom https://api.weather.gc.ca/x?bbox=51.18'), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
}

function cacheOf(service: EcccSwobService): Cache<unknown> {
  return (service as unknown as { cache: Cache<unknown> }).cache;
}

describe('EcccSwobService', () => {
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
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('pins the byte cap and the request cap to literals, and both axios limits to the cap (G160)', () => {
    expect(SWOB_MAX_RESPONSE_BYTES).toBe(262_144);
    expect(SWOB_REQUEST_TIMEOUT_MS).toBe(5000);
    mockCreate.mockClear();
    new EcccSwobService();
    const config = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config.maxContentLength).toBe(262_144);
    expect(config.maxBodyLength).toBe(262_144);
    expect(config.maxRedirects).toBe(0);
    expect((config.headers as Record<string, string>).Accept).toBe('application/json');
    expect(config.timeout).toBe(Math.min(CacheConfig.apiTimeoutMs, 5000));
  });

  describe('request', () => {
    it('sends the documented URL and params, with the window start from the clock at send time (positive control)', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NOW);
      mockGet.mockImplementation(() => ok(BANFF));
      const rows = await new EcccSwobService().getReadingsNear(51.1812, -115.5712);
      expect(rows.length).toBeGreaterThan(0);
      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toBe('https://api.weather.gc.ca/collections/swob-realtime/items');
      expect(config.params).toEqual(swobRequestParams(swobPoint(51.18, -115.57), NOW));
      expect(config.params.datetime).toBe('2026-12-13T21:06:00Z/..');
      expect(config.params.bbox).toBe(swobRequestParams(swobPoint(51.1812, -115.5712), NOW).bbox);
    });

    it('honours a baseUrl override', async () => {
      mockGet.mockImplementation(() => ok(BANFF));
      await new EcccSwobService({ baseUrl: 'http://127.0.0.1:9' }).getReadingsNear(51.18, -115.57);
      expect((mockGet.mock.calls[0] as [string])[0]).toBe(
        'http://127.0.0.1:9/collections/swob-realtime/items'
      );
    });
  });

  describe('error mapping', () => {
    const cases: Array<[string, { code?: string; status?: number; message?: string }, string]> = [
      ['429', { status: 429 }, 'ECCC station readings rate limit exceeded'],
      ['503', { status: 503 }, 'ECCC station readings server error (status 503)'],
      ['404', { status: 404 }, 'ECCC station readings returned status 404'],
      ['301', { status: 301 }, 'ECCC station readings returned status 301'],
      ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 262144 exceeded' }, 'ECCC station readings response too large'],
      ['timeout', { code: 'ECONNABORTED' }, 'ECCC station readings request timed out'],
      ['ETIMEDOUT', { code: 'ETIMEDOUT' }, 'ECCC station readings request timed out'],
      ['ECONNREFUSED', { code: 'ECONNREFUSED' }, 'Unable to connect to the ECCC station readings API'],
      ['EHOSTUNREACH', { code: 'EHOSTUNREACH' }, 'Unable to connect to the ECCC station readings API'],
      ['unknown', { code: 'EWHATEVER' }, 'Unknown error occurred while contacting the ECCC station readings API']
    ];

    for (const [name, props, text] of cases) {
      it(`maps ${name} to a fixed text, one request, one warn, marked logged`, async () => {
        mockGet.mockImplementation(() => Promise.reject(axiosErr(props)));
        const error = await new EcccSwobService().getReadingsNear(51.18, -115.57).catch((e: Error) => e);
        expect((error as Error).message).toBe(text);
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(wasLogged(error)).toBe(true);
      });
    }

    const page = BANFF as { features: unknown[] };
    const unusable: Array<[string, unknown]> = [
      ['wrong type', { type: 'Error', features: [] }],
      ['numberMatched missing', { type: 'FeatureCollection', features: [] }],
      ['empty string', ''],
      ['400 body object', { status: 400, message: 'bad' }],
      ['array of junk', [1, 'x', null]],
      ['a cut page', { ...page, numberReturned: 2 }],
      ['a repeated row', { ...page, features: [page.features[0], page.features[0]], numberMatched: 2 }]
    ];
    for (const [name, data] of unusable) {
      it(`an unusable 200 (${name}) throws the fixed text, logs UNUSABLE_BODY once and is not cached`, async () => {
        mockGet.mockImplementation(() => ok(data));
        const service = new EcccSwobService();
        const error = await service.getReadingsNear(51.18, -115.57).catch((e: Error) => e);
        expect((error as Error).message).toBe(SWOB_UNUSABLE_MESSAGE);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({ service: 'EcccSwob', code: 'UNUSABLE_BODY', status: 200 });
        expect(wasLogged(error)).toBe(true);
        expect(cacheOf(service).getStats().size).toBe(0);
        await service.getReadingsNear(51.18, -115.57).catch(() => undefined);
        expect(mockGet).toHaveBeenCalledTimes(2);
      });
    }

    it('never carries a URL, host, coordinate or station name in a message or a logger argument', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })));
      const error = await new EcccSwobService().getReadingsNear(51.1812, -115.5712).catch((e: Error) => e);
      mockGet.mockImplementation(() => ok({ status: 400 }));
      const error2 = await new EcccSwobService().getReadingsNear(51.1812, -115.5712).catch((e: Error) => e);
      const text = JSON.stringify([
        (error as Error).message,
        (error2 as Error).message,
        warnSpy.mock.calls,
        errorSpy.mock.calls
      ]);
      for (const needle of ['http', 'api.weather.gc.ca', '51.18', '115.57', 'BANFF', '3050519']) {
        expect(text).not.toContain(needle);
      }
    });
  });

  describe('cache', () => {
    it('caches a parsed list', async () => {
      mockGet.mockImplementation(() => ok(BANFF));
      const service = new EcccSwobService();
      const first = await service.getReadingsNear(51.18, -115.57);
      const second = await service.getReadingsNear(51.18, -115.57);
      expect(second).toEqual(first);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('a cached row keeps its stamp, so a later call is judged by the caller\'s clock (G7)', async () => {
      mockGet.mockImplementation(() => ok(BANFF));
      const service = new EcccSwobService();
      const first = await service.getReadingsNear(51.18, -115.57);
      const second = await service.getReadingsNear(51.18, -115.57);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
      expect(selectSwobReading(second, 51.18, -115.57, NOW)?.ageMinutes).toBe(46);
      expect(selectSwobReading(second, 51.18, -115.57, NOW + 60 * 60 * 1000)).toBeNull();
    });

    it('caches an empty list too', async () => {
      mockGet.mockImplementation(() => ok(capture('detroit')));
      const service = new EcccSwobService();
      expect(await service.getReadingsNear(51.18, -115.57)).toEqual([]);
      expect(await service.getReadingsNear(51.18, -115.57)).toEqual([]);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(cacheOf(service).getStats().size).toBe(1);
    });

    it('two points inside one 2 dp cell share a request and two cells do not', async () => {
      mockGet.mockImplementation(() => ok(BANFF));
      const service = new EcccSwobService();
      await service.getReadingsNear(51.1812, -115.5712);
      await service.getReadingsNear(51.1849, -115.5749);
      expect(mockGet).toHaveBeenCalledTimes(1);
      await service.getReadingsNear(51.19, -115.57);
      await service.getReadingsNear(51.18, -115.56);
      expect(mockGet).toHaveBeenCalledTimes(3);
    });

    it('CACHE_ENABLED=false gives two requests and writes nothing (G169)', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockImplementation(() => ok(BANFF));
      const service = new EcccSwobService();
      await service.getReadingsNear(51.18, -115.57);
      await service.getReadingsNear(51.18, -115.57);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(cacheOf(service).getStats().size).toBe(0);
    });

    it('CACHE_ENABLED=false ignores an entry already held (the read guard, G169)', async () => {
      mockGet.mockImplementation(() => ok(BANFF));
      const service = new EcccSwobService();
      await service.getReadingsNear(51.18, -115.57);
      (CacheConfig as { enabled: boolean }).enabled = false;
      await service.getReadingsNear(51.18, -115.57);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('two concurrent cold calls make one request', async () => {
      let release: (v: unknown) => void = () => undefined;
      mockGet.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
      const service = new EcccSwobService();
      const a = service.getReadingsNear(51.18, -115.57);
      const b = service.getReadingsNear(51.18, -115.57);
      release({ data: BANFF, status: 200 });
      expect((await a).length).toBeGreaterThan(0);
      expect((await b).length).toBeGreaterThan(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });
});
