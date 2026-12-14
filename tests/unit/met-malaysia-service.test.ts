/**
 * Unit tests for `MetMalaysiaService` (`src/services/metMalaysia.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened. The body is the capture
 * in `tests/fixtures/met-malaysia/forecast.json`.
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

import { MetMalaysiaService, MET_MALAYSIA_REQUEST_TIMEOUT_MS } from '../../src/services/metMalaysia.js';
import {
  MALAYSIA_MAX_RESPONSE_BYTES,
  MALAYSIA_UNUSABLE_MESSAGE,
  malaysiaForecastParams,
  selectMalaysiaDays
} from '../../src/utils/malaysiaForecast.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

const BODY: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/met-malaysia/forecast.json', import.meta.url), 'utf8')
);

function ok(data: unknown) {
  return Promise.resolve({ data, status: 200 });
}

function axiosErr(props: { code?: string; message?: string; status?: number }) {
  return Object.assign(new Error(props.message ?? 'boom https://api.data.gov.my/weather/forecast/?limit=3000'), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
}

function cacheOf(service: MetMalaysiaService): Cache<unknown> {
  return (service as unknown as { cache: Cache<unknown> }).cache;
}

describe('MetMalaysiaService', () => {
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
    expect(MALAYSIA_MAX_RESPONSE_BYTES).toBe(3_145_728);
    expect(MET_MALAYSIA_REQUEST_TIMEOUT_MS).toBe(6_000);
    mockCreate.mockClear();
    new MetMalaysiaService();
    const config = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config.maxContentLength).toBe(3_145_728);
    expect(config.maxBodyLength).toBe(3_145_728);
    expect(config.maxRedirects).toBe(0);
    expect((config.headers as Record<string, string>).Accept).toBe('application/json');
    expect(config.timeout).toBe(Math.min(CacheConfig.apiTimeoutMs, 6_000));
  });

  describe('request', () => {
    it('sends the documented URL (with the final slash) and params, nothing else (positive control)', async () => {
      mockGet.mockImplementation(() => ok(BODY));
      const rows = await new MetMalaysiaService().getDistrictForecasts();
      expect(rows.length).toBeGreaterThan(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toBe('https://api.data.gov.my/weather/forecast/');
      expect(config.params).toEqual({ contains: 'Ds@location__location_id', limit: 3000 });
      expect(config.params).toEqual(malaysiaForecastParams());
    });

    it('honours a baseUrl override', async () => {
      mockGet.mockImplementation(() => ok(BODY));
      await new MetMalaysiaService({ baseUrl: 'http://127.0.0.1:9' }).getDistrictForecasts();
      expect((mockGet.mock.calls[0] as [string])[0]).toBe('http://127.0.0.1:9/weather/forecast/');
    });
  });

  describe('error mapping', () => {
    const cases: Array<[string, { code?: string; status?: number; message?: string }, string]> = [
      ['429', { status: 429 }, 'MET Malaysia rate limit exceeded'],
      ['503', { status: 503 }, 'MET Malaysia server error (status 503)'],
      ['404', { status: 404 }, 'MET Malaysia returned status 404'],
      ['400', { status: 400 }, 'MET Malaysia returned status 400'],
      ['301', { status: 301 }, 'MET Malaysia returned status 301'],
      ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 3145728 exceeded' }, 'MET Malaysia response too large'],
      ['timeout', { code: 'ECONNABORTED' }, 'MET Malaysia request timed out'],
      ['ETIMEDOUT', { code: 'ETIMEDOUT' }, 'MET Malaysia request timed out'],
      ['ECONNREFUSED', { code: 'ECONNREFUSED' }, 'Unable to connect to MET Malaysia'],
      ['EHOSTUNREACH', { code: 'EHOSTUNREACH' }, 'Unable to connect to MET Malaysia'],
      ['unknown', { code: 'EWHATEVER' }, 'Unknown error occurred while contacting MET Malaysia']
    ];

    for (const [name, props, text] of cases) {
      it(`maps ${name} to a fixed text, one request (no retry), one warn, marked logged`, async () => {
        mockGet.mockImplementation(() => Promise.reject(axiosErr(props)));
        const error = await new MetMalaysiaService().getDistrictForecasts().catch((e: Error) => e);
        expect((error as Error).message).toBe(text);
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(wasLogged(error)).toBe(true);
      });
    }

    const unusable: Array<[string, unknown]> = [
      ['empty list', []],
      ['empty string', ''],
      ['null', null],
      ['400 body object', { status: 400, message: 'bad' }],
      ['array of junk', [1, 'x', null]]
    ];
    for (const [name, data] of unusable) {
      it(`an unusable 200 (${name}) throws the fixed text, logs UNUSABLE_BODY once and is not cached`, async () => {
        mockGet.mockImplementation(() => ok(data));
        const service = new MetMalaysiaService();
        const error = await service.getDistrictForecasts().catch((e: Error) => e);
        expect((error as Error).message).toBe(MALAYSIA_UNUSABLE_MESSAGE);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({ service: 'MetMalaysia', code: 'UNUSABLE_BODY', status: 200 });
        expect(wasLogged(error)).toBe(true);
        expect(cacheOf(service).getStats().size).toBe(0);
        await service.getDistrictForecasts().catch(() => undefined);
        expect(mockGet).toHaveBeenCalledTimes(2);
      });
    }

    it('never carries a URL, host or district name in a message or a logger argument', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })));
      const error = await new MetMalaysiaService().getDistrictForecasts().catch((e: Error) => e);
      mockGet.mockImplementation(() => ok([]));
      const error2 = await new MetMalaysiaService().getDistrictForecasts().catch((e: Error) => e);
      const text = JSON.stringify([
        (error as Error).message,
        (error2 as Error).message,
        warnSpy.mock.calls,
        errorSpy.mock.calls
      ]);
      for (const needle of ['http', 'data.gov.my', 'Kuching', 'Langkawi', 'weather/forecast']) {
        expect(text).not.toContain(needle);
      }
    });
  });

  describe('cache', () => {
    it('two sequential calls make one request, and one more after 60 minutes', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.parse('2026-12-14T02:00:00Z'));
      mockGet.mockImplementation(() => ok(BODY));
      const service = new MetMalaysiaService();
      await service.getDistrictForecasts();
      await service.getDistrictForecasts();
      expect(mockGet).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.parse('2026-12-14T02:59:00Z'));
      await service.getDistrictForecasts();
      expect(mockGet).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.parse('2026-12-14T03:00:01Z'));
      await service.getDistrictForecasts();
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('a cached list gives a later day\'s answer to a later clock (G7)', async () => {
      mockGet.mockImplementation(() => ok(BODY));
      const service = new MetMalaysiaService();
      const first = await service.getDistrictForecasts();
      const second = await service.getDistrictForecasts();
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
      const day1 = selectMalaysiaDays(second, 'Ds001', 7, Date.parse('2026-12-14T02:00:00Z'));
      const day2 = selectMalaysiaDays(second, 'Ds001', 7, Date.parse('2026-12-15T02:00:00Z'));
      expect(day1[0]?.date).toBe('2026-12-14');
      expect(day2[0]?.date).toBe('2026-12-15');
    });

    it('CACHE_ENABLED=false gives two requests and writes nothing (G169)', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockImplementation(() => ok(BODY));
      const service = new MetMalaysiaService();
      await service.getDistrictForecasts();
      await service.getDistrictForecasts();
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(cacheOf(service).getStats().size).toBe(0);
    });

    it('CACHE_ENABLED=false ignores an entry already held (the read guard, G169)', async () => {
      mockGet.mockImplementation(() => ok(BODY));
      const service = new MetMalaysiaService();
      await service.getDistrictForecasts();
      (CacheConfig as { enabled: boolean }).enabled = false;
      await service.getDistrictForecasts();
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('two concurrent cold calls make one request', async () => {
      let release: (v: unknown) => void = () => undefined;
      mockGet.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
      const service = new MetMalaysiaService();
      const a = service.getDistrictForecasts();
      const b = service.getDistrictForecasts();
      release({ data: BODY, status: 200 });
      expect((await a).length).toBeGreaterThan(0);
      expect((await b).length).toBeGreaterThan(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });
});
