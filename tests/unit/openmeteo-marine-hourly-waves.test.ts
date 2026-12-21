/**
 * The marine forecast asks for the hourly wave height in the same request as
 * the daily block, and only then. A stored body loses the same leading hours as
 * days after local midnight, and a body whose hourly axis is unusable is served
 * once and not stored.
 * The marine client's adapter is stubbed; only `Date` is faked, after the service is built.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import type { OpenMeteoMarineResponse } from '../../src/types/openmeteo.js';

type Client = { defaults: { adapter?: unknown } };

function stub(service: OpenMeteoService, data: unknown): InternalAxiosRequestConfig[] {
  const calls: InternalAxiosRequestConfig[] = [];
  (service as unknown as { marineClient: Client }).marineClient.defaults.adapter = (
    config: InternalAxiosRequestConfig
  ) => {
    calls.push(config);
    const response: AxiosResponse = { data, status: 200, statusText: '200', headers: {}, config };
    return Promise.resolve(response);
  };
  return calls;
}

const REGINA = 'America/Regina'; // UTC-6 all year
const DATES = ['2025-01-10', '2025-01-11', '2025-01-12'];
const AT_2345 = '2025-01-11T05:45:00Z'; // 23:45 on the first date in Regina
const AT_0005 = '2025-01-11T06:05:00Z'; // 00:05 on the second

const hoursOf = (date: string): string[] =>
  Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, '0')}:00`);

function body(hourlyTime: string[] | undefined): OpenMeteoMarineResponse {
  const hourly =
    hourlyTime === undefined
      ? undefined
      : { time: hourlyTime, wave_height: hourlyTime.map((_, i) => 1000 + i) };
  return {
    latitude: 50.2,
    longitude: -5.6,
    timezone: REGINA,
    current: { time: `${DATES[0]}T23:45`, wave_height: 1.5 },
    daily: { time: [...DATES], wave_height_max: [3000, 3001, 3002] },
    ...(hourly ? { hourly } : {}),
  } as unknown as OpenMeteoMarineResponse;
}

describe('OpenMeteoService.getMarine, hourly wave height', () => {
  const originalEnabled = CacheConfig.enabled;
  let service: OpenMeteoService;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new OpenMeteoService();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(AT_2345));
  });

  afterEach(() => {
    vi.useRealTimers();
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
  });

  it('asks for the hourly wave height, and nothing else hourly, with the daily forecast', async () => {
    const calls = stub(service, body(DATES.flatMap(hoursOf)));
    await service.getMarine(50.2, -5.6, true, 3);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/marine');
    const params = calls[0].params as Record<string, string | number>;
    expect(params.hourly).toBe('wave_height');
    expect(params.timezone).toBe('auto');
    expect(params.forecast_days).toBe(3);
    expect(params.daily).toBe(
      'wave_height_max,wave_direction_dominant,wave_period_max,wind_wave_height_max,' +
        'wind_wave_direction_dominant,wind_wave_period_max,wind_wave_peak_period_max,' +
        'swell_wave_height_max,swell_wave_direction_dominant,swell_wave_period_max,' +
        'swell_wave_peak_period_max'
    );
    expect(params.current).toBe(
      'wave_height,wave_direction,wave_period,wind_wave_height,wind_wave_direction,' +
        'wind_wave_period,wind_wave_peak_period,swell_wave_height,swell_wave_direction,' +
        'swell_wave_period,swell_wave_peak_period,ocean_current_velocity,ocean_current_direction'
    );
  });

  it('sends exactly latitude, longitude, timezone and current without the forecast', async () => {
    const calls = stub(service, { ...body(undefined), daily: undefined });
    await service.getMarine(50.2, -5.6, false);
    expect(calls).toHaveLength(1);
    const params = calls[0].params as Record<string, string | number>;
    expect(Object.keys(params).sort()).toEqual(['current', 'latitude', 'longitude', 'timezone']);
    expect(params.hourly).toBeUndefined();
  });

  it('cuts the hourly block with the daily block after one local midnight', async () => {
    const hours = DATES.flatMap(hoursOf);
    const calls = stub(service, body(hours));
    await service.getMarine(50.2, -5.6, true, 3);
    vi.setSystemTime(new Date(AT_0005));
    const read = await service.getMarine(50.2, -5.6, true, 3);
    expect(calls).toHaveLength(1);
    expect(read.pastDaysDropped).toBe(1);
    expect(read.daily?.time[0]).toBe(DATES[1]);
    expect(read.hourly?.time[0]).toBe(`${DATES[1]}T00:00`);
    expect(read.hourly?.time).toHaveLength(48);
    expect(read.hourly?.wave_height).toHaveLength(48);
    // Each hour has its own value, so a cut from the wrong end shows.
    expect(read.hourly?.wave_height?.[0]).toBe(1024);
    expect(read.hourly?.wave_height?.[47]).toBe(1071);
  });

  it('returns a good daily block with an empty hourly axis, and does not store it', async () => {
    const calls = stub(service, body([]));
    const first = await service.getMarine(50.2, -5.6, true, 3);
    expect(first.daily?.time).toEqual(DATES);
    await service.getMarine(50.2, -5.6, true, 3);
    expect(calls).toHaveLength(2);
  });
});
