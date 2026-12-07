import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig, getHistoricalDataTTL } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import {
  CLIMATE_TREND_RATE_LIMIT_MESSAGE,
  getClimateTrendTableCacheKey,
} from '../../src/utils/climateTrend.js';
import {
  DataNotFoundError,
  RateLimitError,
  ServiceUnavailableError,
} from '../../src/errors/ApiError.js';

type Client = { defaults: { adapter?: unknown } };

function client(service: OpenMeteoService): Client {
  return (service as unknown as { client: Client }).client;
}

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

const LAST_YEAR = 2025;
const LAT = 40.7128;
const LON = -74.006;

/** A synthetic 1950..lastYear daily body; `breakDay` nulls one day of the final year. */
function body(lastYear = LAST_YEAR, opts: { breakDay?: boolean; tempUnit?: string; extra?: number } = {}): Record<string, unknown> {
  const time: string[] = [];
  const temps: (number | null)[] = [];
  const precs: number[] = [];
  const start = Date.UTC(1950, 0, 1);
  const end = Date.UTC(lastYear, 11, 31);
  for (let t = start; t <= end; t += 86_400_000) {
    time.push(new Date(t).toISOString().slice(0, 10));
    temps.push(10);
    precs.push(2);
  }
  if (opts.breakDay) temps[temps.length - 5] = null;
  for (let i = 0; i < (opts.extra ?? 0); i++) {
    time.push('2026-01-01');
    temps.push(1);
    precs.push(1);
  }
  return {
    daily_units: { temperature_2m_mean: opts.tempUnit ?? '°C', precipitation_sum: 'mm' },
    daily: { time, temperature_2m_mean: temps, precipitation_sum: precs },
  };
}

describe('OpenMeteoService.getClimateTrendTable', () => {
  let service: OpenMeteoService;
  let warn: ReturnType<typeof vi.spyOn>;
  const originalEnabled = CacheConfig.enabled;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new OpenMeteoService();
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const inFlight = (): number =>
    (service as unknown as { climateTrendInFlight: Map<string, unknown> }).climateTrendInFlight.size;

  it('sends the exact archive request and no unit param', async () => {
    const calls = answerWith(service, 200, body());
    const table = await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/archive');
    expect(calls[0].params).toEqual({
      latitude: 40.71,
      longitude: -74.01,
      start_date: '1950-01-01',
      end_date: '2025-12-31',
      daily: 'temperature_2m_mean,precipitation_sum',
      models: 'era5',
      timezone: 'GMT',
    });
    expect(table.rows).toHaveLength(76);
    expect(table.lastYear).toBe(LAST_YEAR);
  });

  it('serves a second call from cache with no adapter call', async () => {
    const calls = answerWith(service, 200, body());
    const a = await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    const b = await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(calls).toHaveLength(1);
    expect(b).toBe(a);
  });

  it('caches under the 2 dp key with the finalized TTL once the year is old enough', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    answerWith(service, 200, body());
    const set = vi.spyOn((service as unknown as { cache: { set: (...a: unknown[]) => void } }).cache, 'set');
    await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0][0]).toBe('climate-trend-table:40.71:-74.01:2025');
    expect(set.mock.calls[0][0]).toBe(getClimateTrendTableCacheKey(LAT, LON, LAST_YEAR));
    expect(set.mock.calls[0][2]).toBe(getHistoricalDataTTL('2025-12-31'));
    expect(set.mock.calls[0][2]).toBe(Infinity);
  });

  it('caches a table with an incomplete year on the recent-historical TTL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    answerWith(service, 200, body(LAST_YEAR, { breakDay: true }));
    const set = vi.spyOn((service as unknown as { cache: { set: (...a: unknown[]) => void } }).cache, 'set');
    const table = await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(table.incompleteYears.temperature).toEqual([2025]);
    expect(set.mock.calls[0][2]).toBe(CacheConfig.ttl.recentHistorical);
  });

  it('makes two requests with CACHE_ENABLED=false', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    const calls = answerWith(service, 200, body());
    await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(calls).toHaveLength(2);
  });

  it('joins two concurrent cold calls into one adapter call', async () => {
    const calls = answerWith(service, 200, body());
    const [a, b] = await Promise.all([
      service.getClimateTrendTable(LAT, LON, LAST_YEAR),
      service.getClimateTrendTable(LAT, LON, LAST_YEAR),
    ]);
    expect(calls).toHaveLength(1);
    expect(a.rows).toHaveLength(76);
    expect(b.rows).toHaveLength(76);
    expect(inFlight()).toBe(0);
  });

  it('a 429 makes one call, rejects with the fixed text and logs one rate-limit warn', async () => {
    const calls = answerWith(service, 429, {});
    const err = await service.getClimateTrendTable(LAT, LON, LAST_YEAR).catch((e: unknown) => e);
    expect(calls).toHaveLength(1);
    expect(err).toBeInstanceOf(RateLimitError);
    expect((err as RateLimitError).userMessage).toBe(CLIMATE_TREND_RATE_LIMIT_MESSAGE);
    expect(warn.mock.calls.filter((c: unknown[]) => c[0] === 'Rate limit exceeded')).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(inFlight()).toBe(0);
  });

  it('a 503 makes one call and rejects ServiceUnavailableError', async () => {
    const calls = answerWith(service, 503, {});
    await expect(service.getClimateTrendTable(LAT, LON, LAST_YEAR)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(calls).toHaveLength(1);
    expect(inFlight()).toBe(0);
  });

  it('a failed pull caches nothing: the next call reaches the adapter again', async () => {
    let calls = answerWith(service, 429, {});
    await expect(service.getClimateTrendTable(LAT, LON, LAST_YEAR)).rejects.toBeInstanceOf(RateLimitError);
    calls = answerWith(service, 200, { daily: {} });
    await expect(service.getClimateTrendTable(LAT, LON, LAST_YEAR)).rejects.toBeInstanceOf(DataNotFoundError);
    expect(calls).toHaveLength(1);
    calls = answerWith(service, 200, body());
    const table = await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(calls).toHaveLength(1);
    expect(table.rows).toHaveLength(76);
    expect(inFlight()).toBe(0);
  });

  it('refuses a unit mismatch with the fixed text', async () => {
    answerWith(service, 200, body(LAST_YEAR, { tempUnit: '°F' }));
    const err = await service.getClimateTrendTable(LAT, LON, LAST_YEAR).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DataNotFoundError);
    expect((err as DataNotFoundError).userMessage).toBe('Climate trend data is not in the expected units');
  });

  it.each([
    ['an empty time series', { daily_units: { temperature_2m_mean: '°C', precipitation_sum: 'mm' }, daily: { time: [], temperature_2m_mean: [], precipitation_sum: [] } }],
    ['no valid date', { daily_units: { temperature_2m_mean: '°C', precipitation_sum: 'mm' }, daily: { time: ['x', 'y'], temperature_2m_mean: [1, 2], precipitation_sum: [1, 2] } }],
  ])('refuses %s, caches nothing and reaches the adapter again', async (_name, data) => {
    let calls = answerWith(service, 200, data);
    const err = await service.getClimateTrendTable(LAT, LON, LAST_YEAR).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DataNotFoundError);
    expect((err as DataNotFoundError).userMessage).toBe('Climate trend data is not usable at this location');
    expect(calls).toHaveLength(1);
    calls = answerWith(service, 200, data);
    await service.getClimateTrendTable(LAT, LON, LAST_YEAR).catch(() => undefined);
    expect(calls).toHaveLength(1);
    expect(inFlight()).toBe(0);
  });

  it('refuses an over-length series with the fixed text', async () => {
    answerWith(service, 200, body(LAST_YEAR, { extra: 1 }));
    const err = await service.getClimateTrendTable(LAT, LON, LAST_YEAR).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DataNotFoundError);
    expect((err as DataNotFoundError).userMessage).toBe('Climate trend data is not usable at this location');
  });

  it('rejects with the budget-timeout answer when the tool budget is spent', async () => {
    const calls = answerWith(service, 200, body());
    const err = await runWithToolBudget(5, async () => {
      await new Promise(r => setTimeout(r, 20));
      return service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableError);
    expect(calls).toHaveLength(0);
  });
});
