import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';
import {
  ApiError,
  DataNotFoundError,
  ServiceUnavailableError,
} from '../../src/errors/ApiError.js';

type Client = { defaults: { adapter?: unknown; baseURL?: string } };

function client(service: OpenMeteoService): Client {
  return (service as unknown as { seasonalClient: Client }).seasonalClient;
}

type Step = { status: number; data?: unknown; code?: string; message?: string };

/** Adapter on the real seasonalClient: the response interceptor and handleError run live (G70). */
function answerWith(service: OpenMeteoService, step: Step) {
  const calls: InternalAxiosRequestConfig[] = [];
  client(service).defaults.adapter = (config: InternalAxiosRequestConfig) => {
    calls.push(config);
    if (step.code) {
      return Promise.reject(new AxiosError(step.message ?? 'fail', step.code, config, {}, undefined));
    }
    const response: AxiosResponse = {
      data: step.data,
      status: step.status,
      statusText: String(step.status),
      headers: {},
      config,
    };
    if (step.status >= 200 && step.status < 300) return Promise.resolve(response);
    return Promise.reject(
      new AxiosError(`Request failed with status code ${step.status}`, AxiosError.ERR_BAD_REQUEST, config, {}, response)
    );
  };
  return calls;
}

const GOOD = {
  monthly_units: { time: 'iso8601', temperature_2m_anomaly: 'K', precipitation_anomaly: 'mm' },
  monthly: {
    time: ['2026-11-01', '2026-12-01'],
    temperature_2m_anomaly: [3.1, 1.8],
    precipitation_anomaly: [13.7, -6.8],
  },
};

const ALL_NULL = {
  monthly_units: GOOD.monthly_units,
  monthly: { time: ['2026-11-01'], temperature_2m_anomaly: [null], precipitation_anomaly: [null] },
};

describe('OpenMeteoService.getSeasonalAnomalies', () => {
  let service: OpenMeteoService;
  const originalEnabled = CacheConfig.enabled;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new OpenMeteoService();
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sends exactly the GD1 params to /seasonal on the seasonal host', async () => {
    const calls = answerWith(service, { status: 200, data: GOOD });
    const result = await service.getSeasonalAnomalies(41.88, -87.63);
    expect(result).toEqual(GOOD);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/seasonal');
    expect(calls[0].params).toEqual({
      latitude: 41.88,
      longitude: -87.63,
      monthly: 'temperature_2m_anomaly,precipitation_anomaly',
    });
    expect(client(service).defaults.baseURL).toBe('https://seasonal-api.open-meteo.com/v1');
  });

  it('serves a covered answer from cache on the second call', async () => {
    const calls = answerWith(service, { status: 200, data: GOOD });
    await service.getSeasonalAnomalies(41.88, -87.63);
    const second = await service.getSeasonalAnomalies(41.88, -87.63);
    expect(second).toEqual(GOOD);
    expect(calls).toHaveLength(1);
  });

  it('stores the answer under the unit-free key for the seasonal TTL', async () => {
    answerWith(service, { status: 200, data: GOOD });
    await service.getSeasonalAnomalies(41.88, -87.63);
    const cache = (service as unknown as { cache: Cache }).cache;
    expect(cache.get(Cache.generateKey('openmeteo-seasonal', 41.88, -87.63))).toEqual(GOOD);
    expect(CacheConfig.ttl.seasonal).toBe(12 * 60 * 60 * 1000);
  });

  it('returns null for an all-null answer and serves null from cache', async () => {
    const calls = answerWith(service, { status: 200, data: ALL_NULL });
    expect(await service.getSeasonalAnomalies(0, 0)).toBeNull();
    expect(await service.getSeasonalAnomalies(0, 0)).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('treats an empty time array as not covered', async () => {
    answerWith(service, {
      status: 200,
      data: { monthly: { time: [], temperature_2m_anomaly: [], precipitation_anomaly: [] } },
    });
    expect(await service.getSeasonalAnomalies(1, 1)).toBeNull();
  });

  it('makes every call a request when the cache is disabled', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    const calls = answerWith(service, { status: 200, data: GOOD });
    await service.getSeasonalAnomalies(41.88, -87.63);
    await service.getSeasonalAnomalies(41.88, -87.63);
    expect(calls).toHaveLength(2);
  });

  it.each([
    ['missing monthly', { latitude: 1 }],
    ['empty body', ''],
    ['null monthly', { monthly: null }],
  ])('throws DataNotFoundError for %s and does not cache it', async (_name, data) => {
    const calls = answerWith(service, { status: 200, data });
    await expect(service.getSeasonalAnomalies(5, 5)).rejects.toBeInstanceOf(DataNotFoundError);
    await expect(service.getSeasonalAnomalies(5, 5)).rejects.toBeInstanceOf(DataNotFoundError);
    expect(calls).toHaveLength(2);
  });

  it.each([
    ['temperature', { temperature_2m_anomaly: '°F', precipitation_anomaly: 'mm' }],
    ['precipitation', { temperature_2m_anomaly: 'K', precipitation_anomaly: 'inch' }],
  ])('throws DataNotFoundError for a wrong %s unit and does not cache it', async (_n, monthly_units) => {
    const calls = answerWith(service, { status: 200, data: { ...GOOD, monthly_units } });
    await expect(service.getSeasonalAnomalies(6, 6)).rejects.toBeInstanceOf(DataNotFoundError);
    await expect(service.getSeasonalAnomalies(6, 6)).rejects.toBeInstanceOf(DataNotFoundError);
    expect(calls).toHaveLength(2);
  });

  it('accepts a °C temperature unit', async () => {
    answerWith(service, {
      status: 200,
      data: { ...GOOD, monthly_units: { temperature_2m_anomaly: '°C', precipitation_anomaly: 'mm' } },
    });
    expect(await service.getSeasonalAnomalies(7, 7)).not.toBeNull();
  });

  it('retries a 503 with the default ladder (4 attempts) and rejects with the fixed message', async () => {
    vi.useFakeTimers();
    const calls = answerWith(service, { status: 503, data: {} });
    const settled = service.getSeasonalAnomalies(8, 8).then(
      () => null,
      (e: unknown) => e
    );
    await vi.advanceTimersByTimeAsync(30_000);
    const error = await settled;
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(calls).toHaveLength(4);
    expect((error as Error).message).toMatch(/Open-Meteo/);
  });

  it('maps an oversize body to the fixed text without retrying', async () => {
    const calls = answerWith(service, {
      status: 0,
      code: 'ERR_BAD_RESPONSE',
      message: 'maxContentLength size of 2097152 exceeded',
    });
    const error = await service.getSeasonalAnomalies(9, 9).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as Error).message).toBe('Open-Meteo response too large');
    expect(calls).toHaveLength(1);
  });

  it('maps a 302 to the fixed redirect text without retrying', async () => {
    const calls = answerWith(service, { status: 302, data: '' });
    const error = await service.getSeasonalAnomalies(10, 10).catch((e: unknown) => e);
    expect((error as Error).message).toBe('Open-Meteo returned status 302');
    expect(calls).toHaveLength(1);
  });

  it('rejects invalid coordinates before any request', async () => {
    const calls = answerWith(service, { status: 200, data: GOOD });
    await expect(service.getSeasonalAnomalies(91, 0)).rejects.toThrow(/Invalid latitude/);
    await expect(service.getSeasonalAnomalies(0, 181)).rejects.toThrow(/Invalid longitude/);
    expect(calls).toHaveLength(0);
  });
});
