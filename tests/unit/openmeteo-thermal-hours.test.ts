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
function answerWith(service: OpenMeteoService, status: number, data: unknown) {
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

const GOOD = {
  latitude: 1,
  longitude: 2,
  timezone: 'America/Chicago',
  hourly: {
    time: ['2026-07-01T00:00'],
    temperature_2m: [90],
    relative_humidity_2m: [60],
    wind_speed_10m: [5],
    is_day: [1],
    cloud_cover: [10],
  },
};

describe('OpenMeteoService.getThermalStressHours', () => {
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

  it('sends the five hourly variables in fixed F / mph, auto timezone and the day count', async () => {
    const calls = answerWith(service, 200, GOOD);
    await service.getThermalStressHours(36.1, -115.2, 5);
    expect(calls).toHaveLength(1);
    const params = calls[0].params as Record<string, unknown>;
    expect(params.hourly).toBe('temperature_2m,relative_humidity_2m,wind_speed_10m,is_day,cloud_cover');
    expect(params.temperature_unit).toBe('fahrenheit');
    expect(params.wind_speed_unit).toBe('mph');
    expect(params.timezone).toBe('auto');
    expect(params.forecast_days).toBe(5);
    expect(params.latitude).toBe(36.1);
    expect(params.longitude).toBe(-115.2);
    expect(calls[0].url).toBe('/forecast');
  });

  it('uses its own cache key and serves a second call from cache', async () => {
    const calls = answerWith(service, 200, GOOD);
    await service.getThermalStressHours(36.1, -115.2, 5);
    await service.getThermalStressHours(36.1, -115.2, 5);
    expect(calls).toHaveLength(1);
    expect(Cache.generateKey('openmeteo-thermal-hours', 36.1, -115.2, 5)).not.toBe(
      Cache.generateKey('openmeteo-forecast', 36.1, -115.2, 5, false, 'imperial')
    );
    await service.getThermalStressHours(36.1, -115.2, 6);
    expect(calls).toHaveLength(2);
  });

  it('CACHE_ENABLED=false makes every call a request', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    const calls = answerWith(service, 200, GOOD);
    await service.getThermalStressHours(36.1, -115.2, 5);
    await service.getThermalStressHours(36.1, -115.2, 5);
    expect(calls).toHaveLength(2);
    expect(service.getCacheStats().size).toBe(0);
  });

  it('makes exactly one request on a 503 (no retry) and rejects with ServiceUnavailableError', async () => {
    const calls = answerWith(service, 503, {});
    await expect(service.getThermalStressHours(36.1, -115.2, 5)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(calls).toHaveLength(1);
  });

  it.each([['empty string', ''], ['no hourly', { latitude: 1 }], ['hourly without time', { hourly: {} }], ['null', null]])(
    'rejects %s with DataNotFoundError and does not cache it',
    async (_label, body) => {
      const calls = answerWith(service, 200, body);
      await expect(service.getThermalStressHours(36.1, -115.2, 5)).rejects.toBeInstanceOf(DataNotFoundError);
      await expect(service.getThermalStressHours(36.1, -115.2, 5)).rejects.toBeInstanceOf(DataNotFoundError);
      expect(calls).toHaveLength(2);
      expect(service.getCacheStats().size).toBe(0);
    }
  );

  it.each([0, 17, -1])('rejects days=%s before any request', async days => {
    const calls = answerWith(service, 200, GOOD);
    await expect(service.getThermalStressHours(36.1, -115.2, days)).rejects.toBeInstanceOf(InvalidLocationError);
    expect(calls).toHaveLength(0);
  });

  it('rejects invalid coordinates before any request', async () => {
    const calls = answerWith(service, 200, GOOD);
    await expect(service.getThermalStressHours(91, 0, 5)).rejects.toThrow();
    await expect(service.getThermalStressHours(0, 181, 5)).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  describe('logged-failure mark (real interceptor)', () => {
    it('marks a 400 rejection as logged, once logged', async () => {
      answerWith(service, 400, { error: true, reason: 'bad thing' });
      const err = await service.getThermalStressHours(36.1, -115.2, 5).catch(e => e);
      expect(err).toBeInstanceOf(InvalidLocationError);
      expect(wasLogged(err)).toBe(true);
      expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    it('marks a 429 rejection as logged, once logged', async () => {
      const calls = answerWith(service, 429, {});
      const err = await service.getThermalStressHours(36.1, -115.2, 5).catch(e => e);
      expect(err).toBeInstanceOf(RateLimitError);
      expect(wasLogged(err)).toBe(true);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(calls).toHaveLength(1);
    });

    it.each([503, 404, 500])('does not mark a %s rejection', async status => {
      answerWith(service, status, {});
      const err = await service.getThermalStressHours(36.1, -115.2, 5).catch(e => e);
      expect(err).toBeInstanceOf(Error);
      expect(wasLogged(err)).toBe(false);
    });

    it('does not mark a shape rejection', async () => {
      answerWith(service, 200, '');
      const err = await service.getThermalStressHours(36.1, -115.2, 5).catch(e => e);
      expect(err).toBeInstanceOf(DataNotFoundError);
      expect(wasLogged(err)).toBe(false);
    });
  });
});
