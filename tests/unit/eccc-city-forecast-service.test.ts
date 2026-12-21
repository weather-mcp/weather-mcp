/**
 * Unit tests for `EcccCityForecastService` (`src/services/ecccCityForecast.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened. Bodies are the live
 * captures in `tests/fixtures/eccc-city-forecast/`. The breaker cases move `performance.now`
 * (G271) and build every service before any fake timer (G133).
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

import {
  EcccCityForecastService,
  CITY_FORECAST_REQUEST_TIMEOUT_MS
} from '../../src/services/ecccCityForecast.js';
import {
  CITY_FORECAST_MAX_RESPONSE_BYTES,
  CITY_FORECAST_UNUSABLE_MESSAGE,
  cityForecastPoint,
  cityForecastRequestParams
} from '../../src/utils/cityForecast.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { CIRCUIT_BREAKER } from '../../src/config/circuitBreaker.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

function capture(name: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/eccc-city-forecast/${name}.json`, import.meta.url), 'utf8')
  );
}

const OTTAWA = capture('ottawa');
const SKIPPED = 'ECCC city forecast request skipped: the source is resting';

function ok(data: unknown) {
  return Promise.resolve({ data, status: 200 });
}

function axiosErr(props: { code?: string; message?: string; status?: number }) {
  return Object.assign(new Error(props.message ?? 'boom https://api.weather.gc.ca/x?bbox=45.42'), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
}

function cacheOf(service: EcccCityForecastService): Cache<unknown> {
  return (service as unknown as { cache: Cache<unknown> }).cache;
}

describe('EcccCityForecastService', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let infoSpy: ReturnType<typeof vi.spyOn>;
  let debugSpy: ReturnType<typeof vi.spyOn>;
  let clock: number;
  const savedEnabled = CacheConfig.enabled;
  const savedBreaker = CIRCUIT_BREAKER.enabled;

  beforeEach(() => {
    mockGet.mockReset();
    clock = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    (CacheConfig as { enabled: boolean }).enabled = true;
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
    CIRCUIT_BREAKER.enabled = savedBreaker;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('pins the byte cap and the request cap to literals, and both axios limits to the cap (G160)', () => {
    expect(CITY_FORECAST_MAX_RESPONSE_BYTES).toBe(2_621_440);
    expect(CITY_FORECAST_REQUEST_TIMEOUT_MS).toBe(5000);
    mockCreate.mockClear();
    new EcccCityForecastService();
    const config = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config.maxContentLength).toBe(2_621_440);
    expect(config.maxBodyLength).toBe(2_621_440);
    expect(config.maxRedirects).toBe(0);
    expect((config.headers as Record<string, string>).Accept).toBe('application/json');
    expect(config.timeout).toBe(Math.min(CacheConfig.apiTimeoutMs, 5000));
  });

  it('does not cache a page that repeats a place: the next call asks again and gets the healthy one', async () => {
    const healthy = OTTAWA as { features: unknown[] };
    const damaged = { ...healthy, features: [healthy.features[0], healthy.features[1], healthy.features[1]] };
    mockGet.mockImplementationOnce(() => ok(damaged)).mockImplementationOnce(() => ok(healthy));
    const service = new EcccCityForecastService();
    await expect(service.getForecastsNear(45.4215, -75.6972)).rejects.toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
    expect((await service.getForecastsNear(45.4215, -75.6972)).map((place) => place.name)).toContain('Ottawa');
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  describe('request', () => {
    it('sends the documented URL and exactly f, bbox and limit (positive control)', async () => {
      mockGet.mockImplementation(() => ok(OTTAWA));
      const places = await new EcccCityForecastService().getForecastsNear(45.4215, -75.6972);
      expect(places.length).toBeGreaterThan(0);
      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toBe('https://api.weather.gc.ca/collections/citypageweather-realtime/items');
      expect(config.params).toEqual(cityForecastRequestParams(cityForecastPoint(45.42, -75.7)));
      expect(Object.keys(config.params).sort()).toEqual(['bbox', 'f', 'limit']);
    });

    it('honours a baseUrl override', async () => {
      mockGet.mockImplementation(() => ok(OTTAWA));
      await new EcccCityForecastService({ baseUrl: 'http://127.0.0.1:9' }).getForecastsNear(45.42, -75.7);
      expect((mockGet.mock.calls[0] as [string])[0]).toBe(
        'http://127.0.0.1:9/collections/citypageweather-realtime/items'
      );
    });
  });

  describe('error mapping', () => {
    const cases: Array<[string, { code?: string; status?: number; message?: string }, string]> = [
      ['429', { status: 429 }, 'ECCC city forecast rate limit exceeded'],
      ['503', { status: 503 }, 'ECCC city forecast server error (status 503)'],
      ['404', { status: 404 }, 'ECCC city forecast returned status 404'],
      ['301', { status: 301 }, 'ECCC city forecast returned status 301'],
      ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 2621440 exceeded' }, 'ECCC city forecast response too large'],
      ['timeout', { code: 'ECONNABORTED' }, 'ECCC city forecast request timed out'],
      ['ETIMEDOUT', { code: 'ETIMEDOUT' }, 'ECCC city forecast request timed out'],
      ['ECONNREFUSED', { code: 'ECONNREFUSED' }, 'Unable to connect to the ECCC city forecast API'],
      ['EHOSTUNREACH', { code: 'EHOSTUNREACH' }, 'Unable to connect to the ECCC city forecast API'],
      ['unknown', { code: 'EWHATEVER' }, 'Unknown error occurred while contacting the ECCC city forecast API']
    ];

    for (const [name, props, text] of cases) {
      it(`maps ${name} to a fixed text, one request, one warn, marked logged`, async () => {
        mockGet.mockImplementation(() => Promise.reject(axiosErr(props)));
        const error = await new EcccCityForecastService().getForecastsNear(45.42, -75.7).catch((e: Error) => e);
        expect((error as Error).message).toBe(text);
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]?.[0]).toBe('ECCC city forecast request failed');
        expect(wasLogged(error)).toBe(true);
      });
    }

    const unusable: Array<[string, unknown]> = [
      ['wrong type', { type: 'Error', features: [] }],
      ['numberMatched missing', { type: 'FeatureCollection', features: [] }],
      ['empty string', ''],
      ['400 body object', { status: 400, message: 'bad' }],
      ['array of junk', [1, 'x', null]]
    ];
    for (const [name, data] of unusable) {
      it(`an unusable 200 (${name}) throws the fixed text, logs UNUSABLE_BODY once and is not cached`, async () => {
        mockGet.mockImplementation(() => ok(data));
        const service = new EcccCityForecastService();
        const error = await service.getForecastsNear(45.42, -75.7).catch((e: Error) => e);
        expect((error as Error).message).toBe(CITY_FORECAST_UNUSABLE_MESSAGE);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({
          service: 'EcccCityForecast',
          code: 'UNUSABLE_BODY',
          status: 200
        });
        expect(wasLogged(error)).toBe(true);
        expect(cacheOf(service).getStats().size).toBe(0);
        await service.getForecastsNear(45.42, -75.7).catch(() => undefined);
        expect(mockGet).toHaveBeenCalledTimes(2);
      });
    }

    it('never retries: a 429 and a 503 are one request each', async () => {
      for (const status of [429, 503]) {
        mockGet.mockReset();
        mockGet.mockImplementation(() => Promise.reject(axiosErr({ status })));
        await new EcccCityForecastService().getForecastsNear(45.42, -75.7).catch(() => undefined);
        expect(mockGet).toHaveBeenCalledTimes(1);
      }
    });

    it('never carries a URL, host, coordinate, place or region in a message or a logger argument', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })));
      const error = await new EcccCityForecastService().getForecastsNear(45.4215, -75.6972).catch((e: Error) => e);
      mockGet.mockImplementation(() => ok({ status: 400 }));
      const error2 = await new EcccCityForecastService().getForecastsNear(45.4215, -75.6972).catch((e: Error) => e);
      const text = JSON.stringify([
        (error as Error).message,
        (error2 as Error).message,
        warnSpy.mock.calls,
        errorSpy.mock.calls
      ]);
      for (const needle of ['http', 'api.weather.gc.ca', '45.42', '75.69', 'Ottawa', 'Kanata', 'Gatineau']) {
        expect(text).not.toContain(needle);
      }
    });
  });

  describe('cache', () => {
    it('caches a parsed list', async () => {
      mockGet.mockImplementation(() => ok(OTTAWA));
      const service = new EcccCityForecastService();
      const first = await service.getForecastsNear(45.42, -75.7);
      const second = await service.getForecastsNear(45.42, -75.7);
      expect(second).toEqual(first);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('caches an empty list too', async () => {
      mockGet.mockImplementation(() => ok(capture('empty')));
      const service = new EcccCityForecastService();
      expect(await service.getForecastsNear(45.42, -75.7)).toEqual([]);
      expect(await service.getForecastsNear(45.42, -75.7)).toEqual([]);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(cacheOf(service).getStats().size).toBe(1);
    });

    it('two points inside one 2 dp cell share a request and two cells do not', async () => {
      mockGet.mockImplementation(() => ok(OTTAWA));
      const service = new EcccCityForecastService();
      await service.getForecastsNear(45.4212, -75.6972);
      await service.getForecastsNear(45.4249, -75.7049);
      expect(mockGet).toHaveBeenCalledTimes(1);
      await service.getForecastsNear(45.43, -75.7);
      await service.getForecastsNear(45.42, -75.69);
      expect(mockGet).toHaveBeenCalledTimes(3);
    });

    it('goes upstream again after 30 minutes and not before', async () => {
      mockGet.mockImplementation(() => ok(OTTAWA));
      const service = new EcccCityForecastService();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.UTC(2026, 11, 21, 16));
      await service.getForecastsNear(45.42, -75.7);
      vi.setSystemTime(Date.UTC(2026, 11, 21, 16, 29, 59));
      await service.getForecastsNear(45.42, -75.7);
      expect(mockGet).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.UTC(2026, 11, 21, 16, 30, 1));
      await service.getForecastsNear(45.42, -75.7);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('CACHE_ENABLED=false gives two requests and writes nothing (G169)', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockImplementation(() => ok(OTTAWA));
      const service = new EcccCityForecastService();
      await service.getForecastsNear(45.42, -75.7);
      await service.getForecastsNear(45.42, -75.7);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(cacheOf(service).getStats().size).toBe(0);
    });

    it('CACHE_ENABLED=false ignores an entry already held (the read guard, G169)', async () => {
      mockGet.mockImplementation(() => ok(OTTAWA));
      const service = new EcccCityForecastService();
      await service.getForecastsNear(45.42, -75.7);
      (CacheConfig as { enabled: boolean }).enabled = false;
      await service.getForecastsNear(45.42, -75.7);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('two concurrent cold calls make one request', async () => {
      let release: (v: unknown) => void = () => undefined;
      mockGet.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
      const service = new EcccCityForecastService();
      const a = service.getForecastsNear(45.42, -75.7);
      const b = service.getForecastsNear(45.42, -75.7);
      release({ data: OTTAWA, status: 200 });
      expect((await a).length).toBeGreaterThan(0);
      expect((await b).length).toBeGreaterThan(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('breaker', () => {
    const ask = (service: EcccCityForecastService, n: number): Promise<unknown> =>
      service.getForecastsNear(40 + n, -100).catch((e: unknown) => (e as Error).message);
    const hang = (message = 'boom'): Error => Object.assign(new Error(message), { code: 'ECONNABORTED' });

    it('three failures at three points rest the source for 60 000 ms, then one request goes', async () => {
      const service = new EcccCityForecastService();
      mockGet.mockRejectedValue(hang());
      for (let i = 0; i < 3; i++) await ask(service, i);
      expect(mockGet).toHaveBeenCalledTimes(3);

      expect(await ask(service, 3)).toBe(SKIPPED);
      expect(mockGet).toHaveBeenCalledTimes(3);

      clock += 59_999;
      expect(await ask(service, 4)).toBe(SKIPPED);
      expect(mockGet).toHaveBeenCalledTimes(3);

      clock += 1;
      await ask(service, 5);
      expect(mockGet).toHaveBeenCalledTimes(4);
    });

    it('a cached point is still answered while the source rests', async () => {
      const service = new EcccCityForecastService();
      mockGet.mockImplementation(() => ok(OTTAWA));
      await service.getForecastsNear(45.42, -75.7);
      mockGet.mockReset();
      mockGet.mockRejectedValue(hang());
      for (let i = 0; i < 3; i++) await ask(service, i);
      expect(await ask(service, 3)).toBe(SKIPPED);
      expect((await service.getForecastsNear(45.42, -75.7)).length).toBeGreaterThan(0);
    });

    it('two instances do not share state', async () => {
      const first = new EcccCityForecastService();
      const second = new EcccCityForecastService();
      mockGet.mockRejectedValue(hang());
      for (let i = 0; i < 3; i++) await ask(first, i);
      expect(await ask(first, 3)).toBe(SKIPPED);
      expect(mockGet).toHaveBeenCalledTimes(3);

      mockGet.mockReset();
      mockGet.mockRejectedValue(hang());
      await ask(second, 4);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('with the switch off at construction, five failures are five requests', async () => {
      CIRCUIT_BREAKER.enabled = false;
      const service = new EcccCityForecastService();
      mockGet.mockRejectedValue(hang());
      for (let i = 0; i < 5; i++) await ask(service, i);
      expect(mockGet).toHaveBeenCalledTimes(5);
    });

    it('no thrown text or log argument holds a URL, a host, a coordinate, a place or a region', async () => {
      const service = new EcccCityForecastService();
      mockGet.mockRejectedValue(
        hang('timeout https://api.weather.gc.ca/collections?bbox=45.42,-75.70 Ottawa Kanata')
      );
      const thrown: unknown[] = [];
      for (let i = 0; i < 5; i++) {
        thrown.push(await service.getForecastsNear(45.42, -75.7 - i / 100).catch((e: unknown) => (e as Error).message));
      }
      expect(thrown).toContain(SKIPPED);
      clock += 60_000;
      mockGet.mockResolvedValue({ data: OTTAWA, status: 200 });
      await service.getForecastsNear(45.42, -75.7);
      const logged: unknown[][] = [];
      for (const spy of [warnSpy, infoSpy, debugSpy, errorSpy]) {
        logged.push(...spy.mock.calls);
      }
      const text = JSON.stringify([thrown, logged]);
      expect(text).toContain('"state":"opened"');
      expect(text).toContain('"state":"recovered"');
      for (const secret of ['api.weather.gc.ca', 'https', '45.42', '75.7', 'Ottawa', 'Kanata']) {
        expect(text).not.toContain(secret);
      }
    });
  });
});
