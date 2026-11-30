import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import {
  DataNotFoundError,
  InvalidLocationError,
  RateLimitError,
  ServiceUnavailableError,
} from '../../src/errors/ApiError.js';

type Client = { defaults: { adapter?: unknown } };

function client(service: OpenMeteoService): Client {
  return (service as unknown as { forecastClient: Client }).forecastClient;
}

/** Adapter on the real forecastClient: the response interceptor and validateStatus run as live. */
function answerWith(service: OpenMeteoService, status: number, data: unknown): InternalAxiosRequestConfig[] {
  const calls: InternalAxiosRequestConfig[] = [];
  client(service).defaults.adapter = (config: InternalAxiosRequestConfig) => {
    calls.push(config);
    const response: AxiosResponse = { data, status, statusText: String(status), headers: {}, config };
    const ok = config.validateStatus ? config.validateStatus(status) : status >= 200 && status < 300;
    if (ok) return Promise.resolve(response);
    return Promise.reject(
      new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_REQUEST, config, {}, response)
    );
  };
  return calls;
}

const GOOD: Record<string, unknown> = {
  latitude: 1,
  longitude: 2,
  timezone: 'America/Chicago',
  daily_units: { shortwave_radiation_sum: 'MJ/m²' },
  daily: {
    time: ['2026-12-03', '2026-12-04'],
    shortwave_radiation_sum: [11.4, 9.7],
    sunshine_duration: [20812, 18000],
    daylight_duration: [36360, 36300],
  },
};

function withUnit(unit: string | undefined): Record<string, unknown> {
  return { ...GOOD, daily_units: unit === undefined ? {} : { shortwave_radiation_sum: unit } };
}

describe('OpenMeteoService.getSolarDaily', () => {
  let service: OpenMeteoService;
  const originalEnabled = CacheConfig.enabled;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new OpenMeteoService();
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
  });

  it('sends exactly the GD1 params to /forecast, with no unit parameter', async () => {
    const calls = answerWith(service, 200, GOOD);
    await service.getSolarDaily(36.1, -115.2, 5);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/forecast');
    expect(calls[0].params).toEqual({
      latitude: 36.1,
      longitude: -115.2,
      forecast_days: 5,
      timezone: 'auto',
      daily: 'shortwave_radiation_sum,sunshine_duration,daylight_duration',
    });
  });

  it('uses its own cache key and serves a second call from cache', async () => {
    const calls = answerWith(service, 200, GOOD);
    await service.getSolarDaily(36.1, -115.2, 5);
    await service.getSolarDaily(36.1, -115.2, 5);
    expect(calls).toHaveLength(1);
    const key = Cache.generateKey('openmeteo-solar-daily', 36.1, -115.2, 5);
    expect(key).not.toBe(Cache.generateKey('openmeteo-forecast', 36.1, -115.2, 5, false, 'imperial'));
    expect(key).not.toBe(Cache.generateKey('openmeteo-thermal-hours', 36.1, -115.2, 5));
    await service.getSolarDaily(36.1, -115.2, 6);
    expect(calls).toHaveLength(2);
  });

  it('does not share a cache entry with getThermalStressHours for the same point', async () => {
    const hourly = { ...GOOD, hourly: { time: ['2026-12-03T00:00'] } };
    const calls = answerWith(service, 200, hourly);
    await service.getThermalStressHours(36.1, -115.2, 5);
    await service.getSolarDaily(36.1, -115.2, 5);
    expect(calls).toHaveLength(2);
  });

  it('CACHE_ENABLED=false makes every call a request', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    const calls = answerWith(service, 200, GOOD);
    await service.getSolarDaily(36.1, -115.2, 5);
    await service.getSolarDaily(36.1, -115.2, 5);
    expect(calls).toHaveLength(2);
    expect(service.getCacheStats().size).toBe(0);
  });

  it('makes exactly one request on a 503 (no retry) and rejects with ServiceUnavailableError', async () => {
    const calls = answerWith(service, 503, {});
    await expect(service.getSolarDaily(36.1, -115.2, 5)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(calls).toHaveLength(1);
  });

  it('marks a 429 rejection as logged', async () => {
    const calls = answerWith(service, 429, {});
    const err = await service.getSolarDaily(36.1, -115.2, 5).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect(wasLogged(err)).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['empty string', ''],
    ['null', null],
    ['no daily', { latitude: 1 }],
    ['daily without time', { daily: {} }],
  ])('rejects %s with DataNotFoundError and does not cache it', async (_label, body) => {
    const calls = answerWith(service, 200, body);
    await expect(service.getSolarDaily(36.1, -115.2, 5)).rejects.toBeInstanceOf(DataNotFoundError);
    await expect(service.getSolarDaily(36.1, -115.2, 5)).rejects.toBeInstanceOf(DataNotFoundError);
    expect(calls).toHaveLength(2);
    expect(service.getCacheStats().size).toBe(0);
  });

  it('rejects a changed radiation unit with the GD2 message and does not cache it', async () => {
    const calls = answerWith(service, 200, withUnit('Wh/m²'));
    await expect(service.getSolarDaily(36.1, -115.2, 5)).rejects.toThrow(
      'Solar radiation data is not in the expected unit'
    );
    await expect(service.getSolarDaily(36.1, -115.2, 5)).rejects.toBeInstanceOf(DataNotFoundError);
    expect(calls).toHaveLength(2);
    expect(service.getCacheStats().size).toBe(0);
  });

  it.each([['MJ/m²', 'MJ/m²'], ['absent', undefined]])('accepts the unit %s', async (_label, unit) => {
    answerWith(service, 200, withUnit(unit));
    const response = await service.getSolarDaily(36.1, -115.2, 5);
    expect(response.daily?.shortwave_radiation_sum).toEqual([11.4, 9.7]);
  });

  it.each([0, 17, -1])('rejects days=%s before any request', async days => {
    const calls = answerWith(service, 200, GOOD);
    await expect(service.getSolarDaily(36.1, -115.2, days)).rejects.toBeInstanceOf(InvalidLocationError);
    expect(calls).toHaveLength(0);
  });

  it('rejects invalid coordinates before any request', async () => {
    const calls = answerWith(service, 200, GOOD);
    await expect(service.getSolarDaily(91, 0, 5)).rejects.toThrow();
    await expect(service.getSolarDaily(0, 181, 5)).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});
