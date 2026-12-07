/**
 * Unit tests for `EcccAqhiService` (`src/services/ecccAqhi.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened.
 * Fixtures are live captures (2026-12-07). The clock is frozen to
 * 2026-12-07T03:50:00Z, just after the newest fixture stamp (observation
 * 03:00Z, answer timeStamp 03:42Z) (G67).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args)
    }))
  }
}));

import {
  EcccAqhiService,
  ECCC_AQHI_MAX_RESPONSE_BYTES,
  ECCC_AQHI_REQUEST_TIMEOUT_MS
} from '../../src/services/ecccAqhi.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { AQHI_STATION_LIST_LIMIT, AQHI_UNUSABLE_MESSAGE } from '../../src/utils/ecccAqhi.js';

function loadFixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
}

const STATIONS = loadFixture('eccc-aqhi-stations.json');
const OBS_FAFFD = loadFixture('eccc-aqhi-observation-FAFFD.json');
const OBS_EHHUN = loadFixture('eccc-aqhi-observation-EHHUN.json');
const FCST_FAFFD = loadFixture('eccc-aqhi-forecast-FAFFD.json');

function ok<T>(data: T) {
  return Promise.resolve({ data, status: 200 });
}

function cacheOf(service: EcccAqhiService): Cache<unknown> {
  return (service as unknown as { cache: Cache<unknown> }).cache;
}

function axiosErr(props: { code?: string; message?: string; status?: number }) {
  return Object.assign(new Error(props.message ?? 'boom https://api.weather.gc.ca/x?location_id=FAFFD'), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
}

describe('EcccAqhiService', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const savedEnabled = CacheConfig.enabled;

  beforeEach(() => {
    mockGet.mockReset();
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T03:50:00Z'));
    (CacheConfig as { enabled: boolean }).enabled = true;
  });

  afterEach(() => {
    vi.useRealTimers();
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
  });

  it('exports the measured bound and the request cap', () => {
    expect(ECCC_AQHI_MAX_RESPONSE_BYTES).toBe(262144);
    expect(ECCC_AQHI_REQUEST_TIMEOUT_MS).toBe(5000);
  });

  describe('requests', () => {
    it('getStations sends the documented request and returns the parsed list (positive control, G47)', async () => {
      mockGet.mockImplementation(() => ok(STATIONS));
      const list = await new EcccAqhiService().getStations();
      expect(list.stations).toHaveLength(134);
      expect(list.dropped).toBe(0);
      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toBe('https://api.weather.gc.ca/collections/aqhi-stations/items');
      expect(config.params).toEqual({
        f: 'json',
        limit: AQHI_STATION_LIST_LIMIT,
        properties: 'location_id,location_name_en'
      });
    });

    it('getLatestObservation sends location_id and latest=true', async () => {
      mockGet.mockImplementation(() => ok(OBS_FAFFD));
      const body = await new EcccAqhiService().getLatestObservation('FAFFD');
      expect(body).toEqual(OBS_FAFFD);
      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toBe('https://api.weather.gc.ca/collections/aqhi-observations-realtime/items');
      expect(config.params).toEqual({ f: 'json', location_id: 'FAFFD', latest: true });
    });

    it('getLatestPeriodForecast sends the period params and no properties', async () => {
      mockGet.mockImplementation(() => ok(FCST_FAFFD));
      const body = await new EcccAqhiService().getLatestPeriodForecast('FAFFD');
      expect(body).toEqual(FCST_FAFFD);
      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toBe('https://api.weather.gc.ca/collections/aqhi-forecasts-realtime/items');
      expect(config.params).toEqual({
        f: 'json',
        location_id: 'FAFFD',
        aqhi_type: 'AQHI-Forecast-Period',
        sortby: '-publication_datetime',
        limit: 1
      });
      expect(config.params).not.toHaveProperty('properties');
    });

    it('honours a baseUrl override', async () => {
      mockGet.mockImplementation(() => ok(OBS_FAFFD));
      await new EcccAqhiService({ baseUrl: 'http://127.0.0.1:9' }).getLatestObservation('FAFFD');
      expect((mockGet.mock.calls[0] as [string])[0]).toBe('http://127.0.0.1:9/collections/aqhi-observations-realtime/items');
    });
  });

  describe('cache expiry (M3)', () => {
    const MIN = 60_000;
    const HOUR = 60 * MIN;

    async function expiry(
      ttl: number,
      call: (service: EcccAqhiService) => Promise<unknown>,
      data: unknown
    ): Promise<void> {
      mockGet.mockImplementation(() => ok(data));
      const service = new EcccAqhiService();
      await call(service);
      expect(mockGet).toHaveBeenCalledTimes(1);
      vi.setSystemTime(new Date(Date.parse('2026-12-07T03:50:00Z') + ttl - 1));
      await call(service);
      expect(mockGet).toHaveBeenCalledTimes(1);
      vi.setSystemTime(new Date(Date.parse('2026-12-07T03:50:00Z') + ttl + 1));
      await call(service);
      expect(mockGet).toHaveBeenCalledTimes(2);
    }

    it('station list expires at 24 h', () => expiry(24 * HOUR, s => s.getStations(), STATIONS));
    it('observation expires at 15 min', () => expiry(15 * MIN, s => s.getLatestObservation('FAFFD'), OBS_FAFFD));
    it('forecast expires at 30 min', () => expiry(30 * MIN, s => s.getLatestPeriodForecast('FAFFD'), FCST_FAFFD));
  });

  describe('caching', () => {
    it('caches the list once and re-reads it, under the documented key and TTL clock', async () => {
      mockGet.mockImplementation(() => ok(STATIONS));
      const service = new EcccAqhiService();
      await service.getStations();
      await service.getStations();
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(cacheOf(service).get(Cache.generateKey('eccc-aqhi', 'stations'))).toBeDefined();
    });

    it('caches observation and forecast per location under separate keys', async () => {
      mockGet.mockImplementation((_u: string, c: { params: { location_id: string } }) =>
        ok(c.params.location_id === 'FAFFD' ? OBS_FAFFD : OBS_EHHUN));
      const service = new EcccAqhiService();
      await service.getLatestObservation('FAFFD');
      await service.getLatestObservation('FAFFD');
      await service.getLatestObservation('EHHUN');
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(cacheOf(service).get(Cache.generateKey('eccc-aqhi', 'observation', 'FAFFD'))).toBeDefined();
      mockGet.mockImplementation(() => ok(FCST_FAFFD));
      await service.getLatestPeriodForecast('FAFFD');
      expect(cacheOf(service).get(Cache.generateKey('eccc-aqhi', 'forecast', 'FAFFD'))).toBeDefined();
    });

    it('caches a zero-feature observation (the honest empty)', async () => {
      mockGet.mockImplementation(() => ok(OBS_EHHUN));
      const service = new EcccAqhiService();
      expect(await service.getLatestObservation('EHHUN')).toEqual(OBS_EHHUN);
      await service.getLatestObservation('EHHUN');
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('does not cache a rejected request', async () => {
      mockGet.mockImplementationOnce(() => Promise.reject(axiosErr({ status: 503 })));
      const service = new EcccAqhiService();
      await expect(service.getLatestObservation('FAFFD')).rejects.toThrow('ECCC AQHI server error (status 503)');
      mockGet.mockImplementation(() => ok(OBS_FAFFD));
      await expect(service.getLatestObservation('FAFFD')).resolves.toEqual(OBS_FAFFD);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('CACHE_ENABLED=false makes two requests for two calls and writes nothing', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockImplementation(() => ok(OBS_FAFFD));
      const service = new EcccAqhiService();
      await service.getLatestObservation('FAFFD');
      await service.getLatestObservation('FAFFD');
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(cacheOf(service).get(Cache.generateKey('eccc-aqhi', 'observation', 'FAFFD'))).toBeUndefined();
    });

    it('two concurrent cold calls share one request', async () => {
      let release: (v: { data: unknown; status: number }) => void = () => undefined;
      mockGet.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
      const service = new EcccAqhiService();
      const a = service.getLatestObservation('FAFFD');
      const b = service.getLatestObservation('FAFFD');
      release({ data: OBS_FAFFD, status: 200 });
      expect(await a).toEqual(OBS_FAFFD);
      expect(await b).toEqual(OBS_FAFFD);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('unusable bodies', () => {
    it.each([['empty string', ''], ['null', null]])('a %s body throws the fixed text (G111)', async (_n, data) => {
      mockGet.mockImplementation(() => ok(data));
      const service = new EcccAqhiService();
      await expect(service.getStations()).rejects.toThrow(AQHI_UNUSABLE_MESSAGE);
      await expect(service.getLatestObservation('FAFFD')).rejects.toThrow(AQHI_UNUSABLE_MESSAGE);
      await expect(service.getLatestPeriodForecast('FAFFD')).rejects.toThrow(AQHI_UNUSABLE_MESSAGE);
    });

    it('a type:"Error" body throws and is not cached (R1)', async () => {
      mockGet.mockImplementation(() => ok({ type: 'Error', code: 'NoApplicableCode', description: 'x' }));
      const service = new EcccAqhiService();
      await expect(service.getLatestObservation('FAFFD')).rejects.toThrow(AQHI_UNUSABLE_MESSAGE);
      expect(cacheOf(service).get(Cache.generateKey('eccc-aqhi', 'observation', 'FAFFD'))).toBeUndefined();
      mockGet.mockImplementation(() => ok(OBS_FAFFD));
      await service.getLatestObservation('FAFFD');
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('a structurally malformed 200 is never cached; the next call re-requests and gets the healthy body (B1)', async () => {
      const cases: Array<[string, unknown]> = [
        ['null feature', { type: 'FeatureCollection', features: [null], numberMatched: 1, numberReturned: 1 }],
        ['wrong location_id', { ...(OBS_FAFFD as Record<string, unknown>), features: (OBS_FAFFD as { features: Array<Record<string, unknown>> }).features.map(f => ({ ...f, properties: { ...(f.properties as object), location_id: 'OTHER' } })) }],
        ['string aqhi', { ...(OBS_FAFFD as Record<string, unknown>), features: (OBS_FAFFD as { features: Array<Record<string, unknown>> }).features.map(f => ({ ...f, properties: { ...(f.properties as object), aqhi: '10+' } })) }],
      ];
      for (const [, bad] of cases) {
        mockGet.mockReset();
        const service = new EcccAqhiService();
        mockGet.mockImplementationOnce(() => ok(bad));
        await expect(service.getLatestObservation('FAFFD')).rejects.toThrow(AQHI_UNUSABLE_MESSAGE);
        expect(cacheOf(service).get(Cache.generateKey('eccc-aqhi', 'observation', 'FAFFD'))).toBeUndefined();
        mockGet.mockImplementation(() => ok(OBS_FAFFD));
        await expect(service.getLatestObservation('FAFFD')).resolves.toEqual(OBS_FAFFD);
        expect(mockGet).toHaveBeenCalledTimes(2);
      }
    });

    it('a forecast with a null period is never cached (B1)', async () => {
      const bad = JSON.parse(JSON.stringify(FCST_FAFFD)) as { features: Array<{ properties: { forecast_period: Record<string, unknown> } }> };
      bad.features[0].properties.forecast_period.period_2 = null;
      const service = new EcccAqhiService();
      mockGet.mockImplementationOnce(() => ok(bad));
      await expect(service.getLatestPeriodForecast('FAFFD')).rejects.toThrow(AQHI_UNUSABLE_MESSAGE);
      mockGet.mockImplementation(() => ok(FCST_FAFFD));
      await expect(service.getLatestPeriodForecast('FAFFD')).resolves.toEqual(FCST_FAFFD);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('a string count is unusable on a station list and a per-community page (M2)', async () => {
      const service = new EcccAqhiService();
      mockGet.mockImplementation(() => ok({ ...(STATIONS as Record<string, unknown>), numberMatched: '134' }));
      await expect(service.getStations()).rejects.toThrow(AQHI_UNUSABLE_MESSAGE);
      mockGet.mockImplementation(() => ok({ type: 'FeatureCollection', features: [], numberMatched: '1' }));
      await expect(service.getLatestObservation('FAFFD')).rejects.toThrow(AQHI_UNUSABLE_MESSAGE);
    });

    it('a contradicted empty page throws and is not cached (R1)', async () => {
      mockGet.mockImplementation(() => ok({ type: 'FeatureCollection', features: [], numberMatched: 3, numberReturned: 0 }));
      const service = new EcccAqhiService();
      await expect(service.getLatestPeriodForecast('FAFFD')).rejects.toThrow(AQHI_UNUSABLE_MESSAGE);
      expect(cacheOf(service).get(Cache.generateKey('eccc-aqhi', 'forecast', 'FAFFD'))).toBeUndefined();
    });

    it('an incomplete station list throws and is not cached', async () => {
      const incomplete = { ...(STATIONS as Record<string, unknown>), numberMatched: 999 };
      mockGet.mockImplementation(() => ok(incomplete));
      const service = new EcccAqhiService();
      await expect(service.getStations()).rejects.toThrow(AQHI_UNUSABLE_MESSAGE);
      expect(cacheOf(service).get(Cache.generateKey('eccc-aqhi', 'stations'))).toBeUndefined();
    });

    it('warns once with the dropped count when rows are malformed, and still caches the list', async () => {
      const body = JSON.parse(JSON.stringify(STATIONS)) as { features: Array<{ properties: Record<string, unknown> }>; numberMatched: number };
      body.features[0].properties.location_id = 'bad id!';
      mockGet.mockImplementation(() => ok(body));
      const service = new EcccAqhiService();
      const list = await service.getStations();
      expect(list.dropped).toBe(1);
      const calls = warnSpy.mock.calls.filter((c: unknown[]) => c[0] === 'ECCC AQHI station list had malformed rows');
      expect(calls).toHaveLength(1);
      expect(calls[0][1]).toMatchObject({ service: 'EcccAqhi', dropped: 1, securityEvent: true });
      await service.getStations();
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('error mapper', () => {
    const cases: Array<[string, ReturnType<typeof axiosErr>, string]> = [
      ['oversize', axiosErr({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 262144 exceeded' }), 'ECCC AQHI response too large'],
      ['429', axiosErr({ status: 429 }), 'ECCC AQHI rate limit exceeded'],
      ['500', axiosErr({ status: 500 }), 'ECCC AQHI server error (status 500)'],
      ['404', axiosErr({ status: 404 }), 'ECCC AQHI returned status 404'],
      ['301', axiosErr({ status: 301 }), 'ECCC AQHI returned status 301'],
      ['ECONNABORTED', axiosErr({ code: 'ECONNABORTED' }), 'ECCC AQHI request timed out'],
      ['ETIMEDOUT', axiosErr({ code: 'ETIMEDOUT' }), 'ECCC AQHI request timed out'],
      ['ERR_CANCELED', axiosErr({ code: 'ERR_CANCELED' }), 'ECCC AQHI request timed out'],
      ['ECONNREFUSED', axiosErr({ code: 'ECONNREFUSED' }), 'Unable to connect to the ECCC AQHI API'],
      ['ENOTFOUND', axiosErr({ code: 'ENOTFOUND' }), 'Unable to connect to the ECCC AQHI API'],
      ['unknown', axiosErr({ code: 'EWEIRD' }), 'Unknown error occurred while contacting the ECCC AQHI API']
    ];

    it.each(cases)('%s maps to its fixed text, logs once, marks logged, leaks no URL', async (_n, err, text) => {
      mockGet.mockImplementation(() => Promise.reject(err));
      const service = new EcccAqhiService();
      const error = await service.getLatestObservation('FAFFD').then(() => null, (e: Error) => e);
      expect(error?.message).toBe(text);
      expect(wasLogged(error)).toBe(true);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();
      const [msg, meta] = warnSpy.mock.calls[0] as [string, Record<string, unknown>];
      expect(msg).toBe('ECCC AQHI request failed');
      expect(meta.service).toBe('EcccAqhi');
      expect(meta.operation).toBe('getLatestObservation');
      const flat = JSON.stringify([error?.message, warnSpy.mock.calls]);
      expect(flat).not.toMatch(/https?:\/\//);
      expect(flat).not.toContain('api.weather.gc.ca');
      expect(flat).not.toContain('FAFFD');
      expect(flat).not.toMatch(/-?\d+\.\d{3,}/);
    });

    it('an unusable body logs once with code UNUSABLE_BODY and no location id', async () => {
      mockGet.mockImplementation(() => ok(''));
      const error = await new EcccAqhiService().getLatestObservation('FAFFD').then(() => null, (e: Error) => e);
      expect(wasLogged(error)).toBe(true);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][1]).toMatchObject({ service: 'EcccAqhi', operation: 'getLatestObservation', status: 200, code: 'UNUSABLE_BODY' });
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('FAFFD');
    });
  });
});
