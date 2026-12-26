/**
 * Unit tests for `SmokeForecastService`. `vi.mock('axios')` exposes only `default.create`; no socket is opened.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return {
    mockGet,
    mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]) => mockGet(...args) }))
  };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { SmokeForecastService } from '../../src/services/smokeForecast.js';
import { CacheConfig } from '../../src/config/cache.js';
import type { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

interface Raw {
  properties: { Values: unknown[] };
  catalogItems: { features: Array<{ attributes: Record<string, unknown> }> };
}
const sabine = (): Raw =>
  JSON.parse(readFileSync(new URL('../fixtures/nws-smoke/sabine-pass.json', import.meta.url), 'utf8')) as Raw;
const zeros = (): Raw => {
  const body = sabine();
  body.properties.Values = body.properties.Values.map(() => '0');
  return body;
};
const ok = (data: unknown) => Promise.resolve({ data, status: 200 });
const axiosErr = (props: { code?: string; message?: string; status?: number }) =>
  Object.assign(new Error(props.message ?? 'boom https://mapservices.weather.noaa.gov/x?geometry=-93.78'), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
const cacheOf = (service: SmokeForecastService): Cache<unknown> => (service as unknown as { cache: Cache<unknown> }).cache;
const ask = (service: SmokeForecastService) => service.getForecast(29.7834, -93.7765, 'conus');

describe('SmokeForecastService', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  const savedEnabled = CacheConfig.enabled;

  beforeEach(() => {
    mockGet.mockReset();
    mockCreate.mockClear();
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    (CacheConfig as { enabled: boolean }).enabled = true;
  });
  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
    vi.restoreAllMocks();
  });

  it('is bounded: 5 s, 256 KiB, no redirect', () => {
    new SmokeForecastService();
    expect(mockCreate.mock.calls[0]?.[0]).toMatchObject({
      timeout: Math.min(CacheConfig.apiTimeoutMs, 5000),
      maxContentLength: 262_144,
      maxBodyLength: 262_144,
      maxRedirects: 0
    });
    expect(CacheConfig.ttl.smokeForecast).toBe(3_600_000);
  });

  it('a kept answer is used for one hour and no longer', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'], now: Date.parse('2026-12-26T06:00:00Z') });
    try {
      mockGet.mockImplementation(() => ok(sabine()));
      const service = new SmokeForecastService();
      await ask(service);
      vi.advanceTimersByTime(3_599_000);
      await ask(service);
      expect(mockGet).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(2_000);
      await ask(service);
      expect(mockGet).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends exactly the documented request, the point at 2 dp', async () => {
    mockGet.mockImplementation(() => ok(sabine()));
    const forecast = await ask(new SmokeForecastService());
    expect(forecast.hours).toHaveLength(52);
    expect(mockGet.mock.calls).toEqual([[
      'https://mapservices.weather.noaa.gov/raster/rest/services/air_quality/ndgd_smoke_sfc_1hr_avg_time/ImageServer/identify',
      {
        params: {
          geometry: '{"x":-93.78,"y":29.78,"spatialReference":{"wkid":4326}}',
          geometryType: 'esriGeometryPoint',
          returnGeometry: 'false',
          returnCatalogItems: 'true',
          mosaicRule: `{"mosaicMethod":"esriMosaicNone","where":"category=1 AND idp_subset='conus'"}`,
          f: 'json'
        }
      }
    ]]);
  });

  it.each<[string, { code?: string; status?: number; message?: string }, string]>([
    ['429', { status: 429 }, 'NWS smoke forecast rate limit exceeded'],
    ['500', { status: 500 }, 'NWS smoke forecast server error (status 500)'],
    ['404', { status: 404 }, 'NWS smoke forecast returned status 404'],
    ['302', { status: 302 }, 'NWS smoke forecast returned status 302'],
    ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 262144 exceeded' }, 'NWS smoke forecast response too large'],
    ['timeout', { code: 'ECONNABORTED' }, 'NWS smoke forecast request timed out'],
    ['ECONNREFUSED', { code: 'ECONNREFUSED' }, 'Unable to connect to the NWS smoke forecast service'],
    ['unknown', { code: 'EWHATEVER' }, 'Unknown error occurred while contacting the NWS smoke forecast service']
  ])('%s: the fixed text, one request, one line, not cached', async (_name, props, text) => {
    mockGet.mockImplementation(() => Promise.reject(axiosErr(props)));
    const service = new SmokeForecastService();
    const thrown = await ask(service).catch((e: Error) => e);
    expect((thrown as Error).message).toBe(text);
    expect(wasLogged(thrown)).toBe(true);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    await ask(service).catch(() => undefined);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  const broken = (change: (body: Raw) => void): Raw => {
    const body = sabine();
    change(body);
    return body;
  };
  it.each<[string, unknown]>([
    ['an error body', { error: { code: 500, message: 'x' } }],
    ['an empty body', ''],
    ['no raster', { properties: {}, catalogItems: { features: [] } }],
    ['unequal lists', broken((b) => { b.properties.Values.pop(); })],
    ['two sectors', broken((b) => { b.catalogItems.features[0]!.attributes.idp_subset = 'alaska'; })],
    ['two issue times', broken((b) => { b.catalogItems.features[0]!.attributes.idp_issueddate = 1; })],
    ['a repeated hour', broken((b) => { b.catalogItems.features[0] = b.catalogItems.features[1]!; })]
  ])('HTTP 200 with %s: unusable, one line, not cached, asked again', async (_name, data) => {
    mockGet.mockImplementation(() => ok(data));
    const service = new SmokeForecastService();
    const thrown = await ask(service).catch((e: Error) => e);
    expect((thrown as Error).message).toBe('NWS smoke forecast returned an unusable response');
    expect(warn.mock.calls).toEqual([
      ['NWS smoke forecast request failed', { service: 'NwsSmoke', operation: 'getForecast', status: 200, code: 'UNUSABLE_BODY' }]
    ]);
    expect(cacheOf(service).getStats().size).toBe(0);
    mockGet.mockImplementation(() => ok(sabine()));
    expect((await ask(service)).hours).toHaveLength(52);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('no message or logger argument has a URL, a host or a coordinate', async () => {
    const service = new SmokeForecastService();
    const thrown: unknown[] = [];
    mockGet.mockImplementation(() => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })));
    thrown.push(((await ask(service).catch((e: Error) => e)) as Error).message);
    mockGet.mockImplementation(() => ok({ error: { message: 'https://x' } }));
    thrown.push(((await ask(service).catch((e: Error) => e)) as Error).message);
    expect(warn).toHaveBeenCalledTimes(2);
    const text = JSON.stringify([thrown, warn.mock.calls, error.mock.calls]);
    for (const needle of ['http', 'mapservices', '29.78', '93.7', 'boom']) expect(text).not.toContain(needle);
  });

  it('keeps an answer for the hour, only zeros included', async () => {
    mockGet.mockImplementation(() => ok(zeros()));
    const service = new SmokeForecastService();
    const first = await ask(service);
    expect(first.hours.every((h) => h.ugPerM3 === 0)).toBe(true);
    expect(await ask(service)).toEqual(first);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('shares an answer inside one 2 dp cell, and not over cells or sectors', async () => {
    mockGet.mockImplementation(() => ok(sabine()));
    const service = new SmokeForecastService();
    await service.getForecast(29.7834, -93.7765, 'conus');
    await service.getForecast(29.7799, -93.7801, 'conus');
    expect(mockGet).toHaveBeenCalledTimes(1);
    await service.getForecast(29.79, -93.78, 'conus');
    await service.getForecast(29.78, -93.77, 'conus');
    await service.getForecast(29.78, -93.78, 'alaska');
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it('two callers at once share one request', async () => {
    let release: (v: unknown) => void = () => undefined;
    mockGet.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    const service = new SmokeForecastService();
    const both = Promise.all([ask(service), ask(service)]);
    release({ data: sabine(), status: 200 });
    expect((await both).map((f) => f.hours.length)).toEqual([52, 52]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('CACHE_ENABLED=false asks each time and writes nothing', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    mockGet.mockImplementation(() => ok(sabine()));
    const service = new SmokeForecastService();
    await ask(service);
    await ask(service);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(cacheOf(service).getStats().size).toBe(0);
  });
});
