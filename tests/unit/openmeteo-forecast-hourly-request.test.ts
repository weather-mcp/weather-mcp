/** The forecast request and its cache key: the hourly list has the freezing level, and only the daily request has the mean cloud cover. */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';

const DAILY =
  'weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,sunrise,sunset,' +
  'daylight_duration,sunshine_duration,uv_index_max,precipitation_sum,rain_sum,showers_sum,snowfall_sum,precipitation_hours,' +
  'precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant';
const HOURLY =
  'temperature_2m,relative_humidity_2m,dewpoint_2m,apparent_temperature,precipitation_probability,precipitation,rain,showers,' +
  'snowfall,snow_depth,weather_code,pressure_msl,cloud_cover,visibility,wind_speed_10m,wind_direction_10m,wind_gusts_10m,' +
  'uv_index,is_day,freezing_level_height';
const BODY = {
  latitude: 50, longitude: -104, elevation: 577, timezone: 'America/Regina',
  daily: { time: ['2026-01-10'] },
  hourly: { time: ['2026-01-10T00:00'], temperature_2m: [20] }
};

const enabled = CacheConfig.enabled;
let service: OpenMeteoService;
let get: Mock;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-10T20:20:00Z'));
  (CacheConfig as { enabled: boolean }).enabled = true;
  service = new OpenMeteoService();
  get = vi.fn().mockImplementation(async () => ({ data: BODY }));
  (service as unknown as { forecastClient: { get: Mock } }).forecastClient.get = get;
});
afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = enabled;
  vi.useRealTimers();
});

const paramsOf = (call: number): Record<string, unknown> => (get.mock.calls[call][1] as { params: Record<string, unknown> }).params;
const cache = (): { get(key: string): unknown; set(key: string, value: unknown, ttl: number): void } =>
  (service as unknown as { cache: { get(key: string): unknown; set(key: string, value: unknown, ttl: number): void } }).cache;

describe('daily', () => {
  it.each([
    ['imperial', IMPERIAL_PREFERENCES, { temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch' }],
    ['metric', METRIC_PREFERENCES, { temperature_unit: 'celsius', wind_speed_unit: 'kmh', precipitation_unit: 'mm' }]
  ])('the whole %s request', async (_name, prefs, units) => {
    await service.getForecast(50, -104, 7, false, prefs);
    expect(paramsOf(0)).toEqual({ latitude: 50, longitude: -104, forecast_days: 7, timezone: 'auto', ...units, daily: `${DAILY},cloud_cover_mean` });
  });

  it('keeps its cache key', async () => {
    await service.getForecast(50, -104, 7, false, IMPERIAL_PREFERENCES);
    expect(cache().get('openmeteo-forecast:50:-104:7:false:F-mph-inch')).toBeDefined();
  });
});

describe('hourly', () => {
  it('asks for the freezing level after the older names, and not for a snowfall height', async () => {
    await service.getForecast(50, -104, 7, true, IMPERIAL_PREFERENCES);
    expect(paramsOf(0)['hourly']).toBe(HOURLY);
    expect(paramsOf(0)['daily']).toBe(DAILY);
  });

  it('does not serve a body stored under the older key, and serves its own', async () => {
    cache().set('openmeteo-forecast:50:-104:7:true:F-mph-inch', { body: BODY, receivedAt: Date.now() }, 60_000);
    await service.getForecast(50, -104, 7, true, IMPERIAL_PREFERENCES);
    expect(get).toHaveBeenCalledTimes(1);
    await service.getForecast(50, -104, 7, true, IMPERIAL_PREFERENCES);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('shares no entry with daily, nor imperial with metric', async () => {
    await service.getForecast(50, -104, 7, true, IMPERIAL_PREFERENCES);
    await service.getForecast(50, -104, 7, false, IMPERIAL_PREFERENCES);
    await service.getForecast(50, -104, 7, true, METRIC_PREFERENCES);
    expect(get).toHaveBeenCalledTimes(3);
  });
});
