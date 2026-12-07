import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig, getHistoricalDataTTL } from '../../src/config/cache.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import {
  classifySoilMoisture,
  gddDays,
  resolveGddRule,
  SOIL_MOISTURE_LAYERS,
  SOIL_TEMPERATURE_DEPTHS,
} from '../../src/utils/agriculture.js';

type Client = { defaults: { adapter?: unknown } };

function clientOf(service: OpenMeteoService, name: 'forecastClient' | 'client'): Client {
  return (service as unknown as Record<string, Client>)[name];
}

/** Adapter on the real client: the response interceptor and validateStatus run as live. */
function answerWith(
  service: OpenMeteoService,
  name: 'forecastClient' | 'client',
  steps: { status: number; data: unknown }[]
): InternalAxiosRequestConfig[] {
  const calls: InternalAxiosRequestConfig[] = [];
  clientOf(service, name).defaults.adapter = (config: InternalAxiosRequestConfig) => {
    const step = steps[Math.min(calls.length, steps.length - 1)];
    calls.push(config);
    const response: AxiosResponse = {
      data: step.data,
      status: step.status,
      statusText: String(step.status),
      headers: {},
      config,
    };
    const ok = config.validateStatus ? config.validateStatus(step.status) : step.status < 300;
    if (ok) return Promise.resolve(response);
    return Promise.reject(
      new AxiosError(`Request failed with status code ${step.status}`, AxiosError.ERR_BAD_REQUEST, config, {}, response)
    );
  };
  return calls;
}

type Body = {
  daily: Record<string, (number | string | null)[]>;
  daily_units: Record<string, string>;
  hourly: Record<string, (number | string | null)[]>;
  hourly_units: Record<string, string>;
};

function fixture(name: string): Body {
  const url = new URL(`../fixtures/open-meteo-agriculture/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Body;
}

const IOWA_LAT = 41.6;
const IOWA_LON = -93.6;

describe('OpenMeteoService.getAgriculturalForecast', () => {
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

  it('sends the GD2 params to /forecast and no unit parameter', async () => {
    const calls = answerWith(service, 'forecastClient', [{ status: 200, data: fixture('iowa') }]);
    await service.getAgriculturalForecast(IOWA_LAT, IOWA_LON);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/forecast');
    const params = calls[0].params as Record<string, unknown>;
    expect(params['models']).toBe('icon_seamless');
    expect(params['forecast_days']).toBe(7);
    expect(params['timezone']).toBe('auto');
    expect(params['daily']).toBe(
      'temperature_2m_max,temperature_2m_min,et0_fao_evapotranspiration,precipitation_sum'
    );
    const hourly = String(params['hourly']).split(',');
    expect(hourly).toHaveLength(9);
    for (const d of SOIL_TEMPERATURE_DEPTHS) expect(hourly).toContain(`soil_temperature_${d}`);
    for (const l of SOIL_MOISTURE_LAYERS) expect(hourly).toContain(`soil_moisture_${l}`);
    for (const key of ['temperature_unit', 'wind_speed_unit', 'precipitation_unit']) {
      expect(params).not.toHaveProperty(key);
    }
  });

  it('caches the parsed object under the unit-free key with the forecast TTL', async () => {
    const calls = answerWith(service, 'forecastClient', [{ status: 200, data: fixture('iowa') }]);
    const setSpy = vi.spyOn(Cache.prototype, 'set');
    const first = await service.getAgriculturalForecast(IOWA_LAT, IOWA_LON);
    expect(setSpy).toHaveBeenCalledTimes(1);
    const [key, value, ttl] = setSpy.mock.calls[0];
    expect(key).toBe(Cache.generateKey('openmeteo-agriculture', IOWA_LAT, IOWA_LON));
    expect(ttl).toBe(CacheConfig.ttl.forecast);
    expect(value).toBe(first);
    expect(value).toHaveProperty('dates');
    expect(value).not.toHaveProperty('daily');
    // A second call (any unit setting; the method takes none) is served from cache.
    const second = await service.getAgriculturalForecast(IOWA_LAT, IOWA_LON);
    expect(second).toBe(first);
    expect(calls).toHaveLength(1);
  });

  it('makes two requests when caching is disabled', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    const calls = answerWith(service, 'forecastClient', [{ status: 200, data: fixture('iowa') }]);
    await service.getAgriculturalForecast(IOWA_LAT, IOWA_LON);
    await service.getAgriculturalForecast(IOWA_LAT, IOWA_LON);
    expect(calls).toHaveLength(2);
  });

  it('rejects a unit mismatch with the fixed text and does not cache it', async () => {
    const bad = fixture('iowa');
    bad.daily_units['et0_fao_evapotranspiration'] = 'inch';
    const calls = answerWith(service, 'forecastClient', [{ status: 200, data: bad }]);
    const setSpy = vi.spyOn(Cache.prototype, 'set');
    const err = await service.getAgriculturalForecast(IOWA_LAT, IOWA_LON).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DataNotFoundError);
    expect((err as DataNotFoundError).message).toBe('Agricultural forecast data is not in the expected units');
    await service.getAgriculturalForecast(IOWA_LAT, IOWA_LON).catch(() => undefined);
    expect(calls).toHaveLength(2);
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('rejects an over-length hourly series with the fixed text and does not cache it', async () => {
    const bad = fixture('iowa');
    const extra = 40;
    const last = String(bad.hourly['time'][bad.hourly['time'].length - 1]);
    for (let i = 0; i < extra; i++) {
      bad.hourly['time'].push(`${last.slice(0, 11)}${String(i % 24).padStart(2, '0')}:00`);
    }
    for (const [name, series] of Object.entries(bad.hourly)) {
      if (name === 'time') continue;
      for (let i = 0; i < extra; i++) series.push(1);
    }
    expect(bad.hourly['time'].length).toBeGreaterThan(200);
    const calls = answerWith(service, 'forecastClient', [{ status: 200, data: bad }]);
    const setSpy = vi.spyOn(Cache.prototype, 'set');
    const err = await service.getAgriculturalForecast(IOWA_LAT, IOWA_LON).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DataNotFoundError);
    expect((err as DataNotFoundError).message).toBe('Agricultural forecast data is not usable at this location');
    await service.getAgriculturalForecast(IOWA_LAT, IOWA_LON).catch(() => undefined);
    expect(calls).toHaveLength(2);
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('retries a 503 once and then succeeds', async () => {
    const calls = answerWith(service, 'forecastClient', [
      { status: 503, data: { error: true, reason: 'down' } },
      { status: 200, data: fixture('iowa') },
    ]);
    const result = await service.getAgriculturalForecast(IOWA_LAT, IOWA_LON);
    expect(result.dates).toHaveLength(7);
    expect(calls).toHaveLength(2);
  });

  it('does not retry a 400', async () => {
    const calls = answerWith(service, 'forecastClient', [
      { status: 400, data: { error: true, reason: 'bad request' } },
    ]);
    await expect(service.getAgriculturalForecast(IOWA_LAT, IOWA_LON)).rejects.toBeInstanceOf(Error);
    expect(calls).toHaveLength(1);
  });

  it('parses the Iowa capture as data', async () => {
    answerWith(service, 'forecastClient', [{ status: 200, data: fixture('iowa') }]);
    const f = await service.getAgriculturalForecast(IOWA_LAT, IOWA_LON);
    expect(f.dates).toHaveLength(7);
    expect(f.hourlyTime).toHaveLength(168);
    expect(classifySoilMoisture(f)).toBe('data');
  });

  it('classifies the Atlantic capture as water-or-ice', async () => {
    answerWith(service, 'forecastClient', [{ status: 200, data: fixture('atlantic') }]);
    const f = await service.getAgriculturalForecast(35, -40);
    expect(classifySoilMoisture(f)).toBe('water-or-ice');
  });

  it('counts a synthetic null last day of the Sao Paulo capture as excluded (usedDays 6)', async () => {
    const body = fixture('sao-paulo');
    body.daily['temperature_2m_max'][6] = null;
    body.daily['temperature_2m_min'][6] = null;
    answerWith(service, 'forecastClient', [{ status: 200, data: body }]);
    const f = await service.getAgriculturalForecast(-23.55, -46.63);
    const days = f.dates.map((_, i) => ({ max: f.tMaxC[i], min: f.tMinC[i] }));
    const result = gddDays(days, resolveGddRule('corn', undefined));
    expect(result.totalDays).toBe(7);
    expect(result.usedDays).toBe(6);
  });
});

describe('OpenMeteoService.getAgriculturalSeasonDays', () => {
  let service: OpenMeteoService;
  const originalEnabled = CacheConfig.enabled;
  const START = '2026-09-07';
  const END = '2026-12-06';

  /** Synthetic body in the archive shape (the live host answered 429 when the fixtures were captured). */
  function archiveBody(start: string, count: number): Record<string, unknown> {
    const t0 = Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5, 7)) - 1, Number(start.slice(8, 10)));
    const time = Array.from({ length: count }, (_, i) => new Date(t0 + i * 86_400_000).toISOString().slice(0, 10));
    return {
      latitude: 41.5,
      longitude: -93.6,
      generationtime_ms: 0.4,
      utc_offset_seconds: -21600,
      timezone: 'America/Chicago',
      timezone_abbreviation: 'GMT-6',
      elevation: 264,
      daily_units: { time: 'iso8601', temperature_2m_max: '°C', temperature_2m_min: '°C' },
      daily: {
        time,
        temperature_2m_max: time.map((_, i) => 20 - (i % 10)),
        temperature_2m_min: time.map((_, i) => 8 - (i % 10)),
      },
    };
  }
  const DAYS = 91;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new OpenMeteoService();
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
  });

  it('sends the archive request that getHistoricalWeather builds for metric daily', async () => {
    const calls = answerWith(service, 'client', [{ status: 200, data: archiveBody(START, DAYS) }]);
    const days = await service.getAgriculturalSeasonDays(IOWA_LAT, IOWA_LON, START, END);
    expect(days).toHaveLength(DAYS);
    expect(days[0]).toEqual({ max: 20, min: 8 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/archive');
    const build = (service as unknown as {
      buildHistoricalParams: (...a: unknown[]) => Record<string, unknown>;
    }).buildHistoricalParams.bind(service);
    expect(calls[0].params).toEqual(build(IOWA_LAT, IOWA_LON, START, END, false, METRIC_PREFERENCES));
  });

  it('caches the parsed array under its own key with the historical TTL of the range end', async () => {
    const calls = answerWith(service, 'client', [{ status: 200, data: archiveBody(START, DAYS) }]);
    const setSpy = vi.spyOn(Cache.prototype, 'set');
    const first = await service.getAgriculturalSeasonDays(IOWA_LAT, IOWA_LON, START, END);
    expect(setSpy).toHaveBeenCalledTimes(1);
    const [key, value, ttl] = setSpy.mock.calls[0];
    expect(key).toBe(Cache.generateKey('openmeteo-agriculture-archive', IOWA_LAT, IOWA_LON, START, END));
    expect(ttl).toBe(getHistoricalDataTTL(END));
    expect(value).toBe(first);
    const second = await service.getAgriculturalSeasonDays(IOWA_LAT, IOWA_LON, START, END);
    expect(second).toBe(first);
    expect(calls).toHaveLength(1);
  });

  it('rejects a malformed 200, does not cache it, and a following valid 200 reaches the adapter', async () => {
    const short = archiveBody(START, DAYS - 1);
    const calls = answerWith(service, 'client', [
      { status: 200, data: short },
      { status: 200, data: archiveBody(START, DAYS) },
    ]);
    const setSpy = vi.spyOn(Cache.prototype, 'set');
    const err = await service.getAgriculturalSeasonDays(IOWA_LAT, IOWA_LON, START, END).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DataNotFoundError);
    expect((err as DataNotFoundError).message).toBe('Agricultural archive data is not usable at this location');
    expect(setSpy).not.toHaveBeenCalled();
    const days = await service.getAgriculturalSeasonDays(IOWA_LAT, IOWA_LON, START, END);
    expect(days).toHaveLength(DAYS);
    expect(calls).toHaveLength(2);
  });

  it('rejects a unit mismatch with the archive units text', async () => {
    const bad = archiveBody(START, DAYS);
    (bad['daily_units'] as Record<string, string>)['temperature_2m_max'] = '°F';
    answerWith(service, 'client', [{ status: 200, data: bad }]);
    await expect(service.getAgriculturalSeasonDays(IOWA_LAT, IOWA_LON, START, END)).rejects.toThrow(
      'Agricultural archive data is not in the expected units'
    );
  });

  it('makes two requests when caching is disabled', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    const calls = answerWith(service, 'client', [{ status: 200, data: archiveBody(START, DAYS) }]);
    await service.getAgriculturalSeasonDays(IOWA_LAT, IOWA_LON, START, END);
    await service.getAgriculturalSeasonDays(IOWA_LAT, IOWA_LON, START, END);
    expect(calls).toHaveLength(2);
  });
});
