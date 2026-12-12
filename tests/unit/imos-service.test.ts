/**
 * Unit tests for `ImosService` (`src/services/imos.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened. Bodies are the live
 * captures in `tests/fixtures/imos/`. The clock passed to the service is a literal instant
 * (2026-12-12T20:14:00Z, the capture time); the cache's own TTL runs on the real clock.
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

import { ImosService, IMOS_REQUEST_TIMEOUT_MS } from '../../src/services/imos.js';
import {
  IMOS_MAX_RESPONSE_BYTES,
  IMOS_UNUSABLE_MESSAGE,
  selectNearestImosBuoy
} from '../../src/utils/imosBuoys.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

const NOW = Date.UTC(2026, 11, 12, 20, 14, 0);

const RECENT = JSON.parse(readFileSync(new URL('../fixtures/imos/recent-waves.json', import.meta.url), 'utf8')) as {
  features: unknown[];
};
const XML = readFileSync(new URL('../fixtures/imos/exception.xml', import.meta.url), 'utf8');

function ok(data: unknown) {
  return Promise.resolve({ data, status: 200 });
}

function axiosErr(props: { code?: string; message?: string; status?: number }) {
  return Object.assign(new Error(props.message ?? 'boom https://geoserver-123.aodn.org.au/x?CQL_FILTER=1'), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
}

function cacheOf(service: ImosService): Cache<unknown> {
  return (service as unknown as { cache: Cache<unknown> }).cache;
}

describe('ImosService', () => {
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
    expect(IMOS_MAX_RESPONSE_BYTES).toBe(1_048_576);
    expect(IMOS_REQUEST_TIMEOUT_MS).toBe(20_000);
    mockCreate.mockClear();
    new ImosService();
    const config = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config.maxContentLength).toBe(1_048_576);
    expect(config.maxBodyLength).toBe(1_048_576);
    expect(config.maxRedirects).toBe(0);
    expect((config.headers as Record<string, string>).Accept).toBe('application/json');
    expect(config.timeout).toBe(Math.min(CacheConfig.apiTimeoutMs, 20_000));
  });

  describe('request', () => {
    it('sends the documented URL and params, geom included (positive control)', async () => {
      mockGet.mockImplementation(() => ok(RECENT));
      const rows = await new ImosService().getRecentWaves(NOW);
      expect(rows.length).toBeGreaterThan(0);
      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toBe('https://geoserver-123.aodn.org.au/geoserver/aodn/ows');
      expect(config.params).toEqual({
        service: 'WFS',
        version: '1.1.0',
        request: 'GetFeature',
        typeName: 'aodn:aodn_wave_nrt_v2_timeseries_map',
        outputFormat: 'application/json',
        propertyName:
          'institution,site_name,TIME,significant_wave_height,peak_wave_period,peak_wave_direction,geom',
        CQL_FILTER: 'TIME AFTER 2026-12-12T13:14:00Z'
      });
    });

    it('honours a baseUrl override', async () => {
      mockGet.mockImplementation(() => ok(RECENT));
      await new ImosService({ baseUrl: 'http://127.0.0.1:9' }).getRecentWaves(NOW);
      expect((mockGet.mock.calls[0] as [string])[0]).toBe('http://127.0.0.1:9/geoserver/aodn/ows');
    });
  });

  describe('error mapping', () => {
    const cases: Array<[string, { code?: string; status?: number; message?: string }, string]> = [
      ['429', { status: 429 }, 'IMOS wave buoy rate limit exceeded'],
      ['503', { status: 503 }, 'IMOS wave buoy server error (status 503)'],
      ['404', { status: 404 }, 'IMOS wave buoy service returned status 404'],
      ['301', { status: 301 }, 'IMOS wave buoy service returned status 301'],
      ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1048576 exceeded' }, 'IMOS wave buoy response too large'],
      ['timeout', { code: 'ECONNABORTED' }, 'IMOS wave buoy request timed out'],
      ['ETIMEDOUT', { code: 'ETIMEDOUT' }, 'IMOS wave buoy request timed out'],
      ['ECONNREFUSED', { code: 'ECONNREFUSED' }, 'Unable to connect to the IMOS wave buoy service'],
      ['EHOSTUNREACH', { code: 'EHOSTUNREACH' }, 'Unable to connect to the IMOS wave buoy service'],
      ['unknown', { code: 'EWHATEVER' }, 'Unknown error occurred while contacting the IMOS wave buoy service']
    ];

    for (const [name, props, text] of cases) {
      it(`maps ${name} to a fixed text, one request, one warn, marked logged`, async () => {
        mockGet.mockImplementation(() => Promise.reject(axiosErr(props)));
        const error = await new ImosService().getRecentWaves(NOW).catch((e: Error) => e);
        expect((error as Error).message).toBe(text);
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({ service: 'IMOS' });
        expect(wasLogged(error)).toBe(true);
      });
    }

    const featureOf = (i: number) => (RECENT.features as unknown[])[i % RECENT.features.length];
    const unusable: Array<[string, unknown]> = [
      ['XML exception report', XML],
      ['empty string', ''],
      ['null', null],
      ['empty list', { type: 'FeatureCollection', features: [], numberMatched: 0 }],
      ['short list', { type: 'FeatureCollection', features: RECENT.features.slice(0, 5), numberMatched: RECENT.features.length }]
    ];
    for (const [name, data] of unusable) {
      it(`an unusable 200 (${name}) throws the fixed text, logs UNUSABLE_BODY once and is not cached`, async () => {
        mockGet.mockImplementation(() => ok(data));
        const service = new ImosService();
        const error = await service.getRecentWaves(NOW).catch((e: Error) => e);
        expect((error as Error).message).toBe(IMOS_UNUSABLE_MESSAGE);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({ service: 'IMOS', code: 'UNUSABLE_BODY', status: 200 });
        expect(warnSpy.mock.calls[0]?.[1]).not.toHaveProperty('securityEvent');
        expect(wasLogged(error)).toBe(true);
        expect(cacheOf(service).getStats().size).toBe(0);
        await service.getRecentWaves(NOW).catch(() => undefined);
        expect(mockGet).toHaveBeenCalledTimes(2);
      });
    }

    it('a body over the row cap adds securityEvent to the one warn and is not cached', async () => {
      const many = Array.from({ length: 2001 }, (_, i) => featureOf(i));
      mockGet.mockImplementation(() => ok({ type: 'FeatureCollection', features: many, numberMatched: 2001 }));
      const service = new ImosService();
      const error = await service.getRecentWaves(NOW).catch((e: Error) => e);
      expect((error as Error).message).toBe(IMOS_UNUSABLE_MESSAGE);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({ code: 'UNUSABLE_BODY', securityEvent: true });
      expect(cacheOf(service).getStats().size).toBe(0);
    });

    it('never carries a URL, host, coordinate, site or operator in a message or a logger argument', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })));
      const error = await new ImosService().getRecentWaves(NOW).catch((e: Error) => e);
      mockGet.mockImplementation(() => ok(XML));
      const error2 = await new ImosService().getRecentWaves(NOW).catch((e: Error) => e);
      mockGet.mockImplementation(() => ok({ features: RECENT.features.slice(0, 3), numberMatched: 172 }));
      const error3 = await new ImosService().getRecentWaves(NOW).catch((e: Error) => e);
      const text = JSON.stringify([
        (error as Error).message,
        (error2 as Error).message,
        (error3 as Error).message,
        warnSpy.mock.calls,
        errorSpy.mock.calls
      ]);
      for (const needle of ['http', 'aodn', 'geoserver', 'CQL', '151.', '-33.', 'Sydney', 'Lakes Entrance', 'Manly', 'Gippsland']) {
        expect(text).not.toContain(needle);
      }
    });
  });

  describe('cache', () => {
    it('caches the parsed rows under one key, with the row instants kept', async () => {
      mockGet.mockImplementation(() => ok(RECENT));
      const service = new ImosService();
      const first = await service.getRecentWaves(NOW);
      const second = await service.getRecentWaves(NOW + 1000);
      expect(second).toBe(first);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(cacheOf(service).getStats().size).toBe(1);
      const sydney = first.find((r) => r.site === 'Sydney' && r.timeMs === Date.UTC(2026, 11, 12, 18, 0, 0));
      expect(sydney).toBeDefined();
    });

    it('the caller judges age on its own clock: 20:55Z is fresh and 21:05Z is stale round the 18:00Z Sydney row (A5, G7, G72)', async () => {
      mockGet.mockImplementation(() => ok(RECENT));
      const service = new ImosService();
      const at2055 = Date.UTC(2026, 11, 12, 20, 55, 0);
      const at2105 = Date.UTC(2026, 11, 12, 21, 5, 0);
      const rows1 = await service.getRecentWaves(at2055);
      const rows2 = await service.getRecentWaves(at2105);
      expect(mockGet).toHaveBeenCalledTimes(1);
      // The Sydney buoy as the fixture publishes it.
      const lat = -33.87;
      const lon = 151.21;
      const first = selectNearestImosBuoy(rows1, lat, lon, at2055);
      const second = selectNearestImosBuoy(rows2, lat, lon, at2105);
      expect(first?.row.site).toBe('Sydney');
      expect(first?.row.timeMs).toBe(Date.UTC(2026, 11, 12, 18, 0, 0));
      expect(first?.stale).toBe(false);
      expect(second?.row.site).toBe('Sydney');
      expect(second?.stale).toBe(true);
    });

    it('CACHE_ENABLED=false gives two requests and writes nothing (G169)', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockImplementation(() => ok(RECENT));
      const service = new ImosService();
      await service.getRecentWaves(NOW);
      await service.getRecentWaves(NOW);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(cacheOf(service).getStats().size).toBe(0);
    });

    it('CACHE_ENABLED=false ignores an entry already held (the read guard, G169)', async () => {
      mockGet.mockImplementation(() => ok(RECENT));
      const service = new ImosService();
      await service.getRecentWaves(NOW);
      (CacheConfig as { enabled: boolean }).enabled = false;
      await service.getRecentWaves(NOW);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('a failure is never cached: the next call goes upstream and can succeed', async () => {
      mockGet.mockImplementationOnce(() => Promise.reject(axiosErr({ status: 503 })));
      mockGet.mockImplementation(() => ok(RECENT));
      const service = new ImosService();
      await service.getRecentWaves(NOW).catch(() => undefined);
      expect((await service.getRecentWaves(NOW)).length).toBeGreaterThan(0);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('two concurrent cold calls make one request', async () => {
      let release: (v: unknown) => void = () => undefined;
      mockGet.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
      const service = new ImosService();
      const a = service.getRecentWaves(NOW);
      const b = service.getRecentWaves(NOW);
      release({ data: RECENT, status: 200 });
      expect((await a).length).toBeGreaterThan(0);
      expect((await b).length).toBeGreaterThan(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });
});
