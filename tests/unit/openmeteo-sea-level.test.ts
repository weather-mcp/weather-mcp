import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { Cache } from '../../src/utils/cache.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';

type Client = { defaults: { adapter?: unknown } };
type CacheView = { cache: { get(key: string): unknown } };

function marineClient(service: OpenMeteoService): Client {
  return (service as unknown as { marineClient: Client }).marineClient;
}

function answerWith(service: OpenMeteoService, status: number, data: unknown) {
  const calls: InternalAxiosRequestConfig[] = [];
  marineClient(service).defaults.adapter = (config: InternalAxiosRequestConfig) => {
    calls.push(config);
    const response: AxiosResponse = { data, status, statusText: String(status), headers: {}, config };
    return Promise.resolve(response);
  };
  return calls;
}

const GOOD = {
  current: { time: '2026-12-03T10:00', sea_surface_temperature: 25.1 },
  hourly: { time: ['2026-12-03T10:00'], sea_level_height_msl: [0.3] },
};
const ALL_NULL = {
  current: { time: '2026-12-03T10:00', sea_surface_temperature: null },
  hourly: { time: ['2026-12-03T10:00'], sea_level_height_msl: [null] },
};

describe('OpenMeteoService.getSeaLevelAndTemperature', () => {
  let service: OpenMeteoService;
  const originalEnabled = CacheConfig.enabled;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new OpenMeteoService();
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
  });

  it('requests /marine with exactly the seven parameters', async () => {
    const calls = answerWith(service, 200, GOOD);
    await service.getSeaLevelAndTemperature(21.3, -157.9);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/marine');
    expect(calls[0].params).toEqual({
      latitude: 21.3,
      longitude: -157.9,
      current: 'sea_surface_temperature',
      hourly: 'sea_level_height_msl',
      timezone: 'GMT',
      past_hours: 1,
      forecast_hours: 54,
    });
  });

  it('does not retry: one ECONNRESET is one call and a rejection', async () => {
    let n = 0;
    marineClient(service).defaults.adapter = (config: InternalAxiosRequestConfig) => {
      n++;
      return Promise.reject(new AxiosError('reset', 'ECONNRESET', config));
    };
    await expect(service.getSeaLevelAndTemperature(21.3, -157.9)).rejects.toBeDefined();
    expect(n).toBe(1);
  });

  it('uses its own key namespace and serves a second call from cache', async () => {
    const spy = vi.spyOn(Cache, 'generateKey');
    const calls = answerWith(service, 200, GOOD);
    await service.getSeaLevelAndTemperature(21.3, -157.9);
    await service.getSeaLevelAndTemperature(21.3, -157.9);
    expect(calls).toHaveLength(1);
    expect(spy).toHaveBeenCalledWith('openmeteo-marine-sea-level', 21.3, -157.9);
  });

  it('caches an all-null 200 and returns it', async () => {
    const calls = answerWith(service, 200, ALL_NULL);
    const first = await service.getSeaLevelAndTemperature(21.3, -157.9);
    const second = await service.getSeaLevelAndTemperature(21.3, -157.9);
    expect(first).toEqual(ALL_NULL);
    expect(second).toEqual(ALL_NULL);
    expect(calls).toHaveLength(1);
  });

  it.each([['empty string', ''], ['null', null], ['array', []], ['string', 'x']])(
    'throws the fixed message for a %s body and does not cache it',
    async (_label, body) => {
      const calls = answerWith(service, 200, body);
      await expect(service.getSeaLevelAndTemperature(21.3, -157.9)).rejects.toThrow(DataNotFoundError);
      await expect(service.getSeaLevelAndTemperature(21.3, -157.9)).rejects.toThrow(
        'No sea level data available for the specified location'
      );
      expect(calls).toHaveLength(2);
    }
  );

  it('with the cache disabled, requests every time and writes nothing', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    const calls = answerWith(service, 200, GOOD);
    await service.getSeaLevelAndTemperature(21.3, -157.9);
    await service.getSeaLevelAndTemperature(21.3, -157.9);
    expect(calls).toHaveLength(2);
    const key = Cache.generateKey('openmeteo-marine-sea-level', 21.3, -157.9);
    expect((service as unknown as CacheView).cache.get(key)).toBeUndefined();
  });

  it('leaves getMarine on its own params and key namespace', async () => {
    const spy = vi.spyOn(Cache, 'generateKey');
    const calls = answerWith(service, 200, { current: { time: '2026-12-03T10:00', wave_height: 1 } });
    await service.getMarine(21.3, -157.9);
    expect(calls[0].url).toBe('/marine');
    const params = calls[0].params as Record<string, unknown>;
    expect(params.timezone).toBe('auto');
    expect(params.past_hours).toBeUndefined();
    expect(String(params.current)).toContain('wave_height');
    expect(spy).toHaveBeenCalledWith('openmeteo-marine', 21.3, -157.9, false, 5);
  });
});
