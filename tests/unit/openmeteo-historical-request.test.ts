/** The archive request and its cache key: each list has the snow depth as its last name. */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { IMPERIAL_PREFERENCES as US, METRIC_PREFERENCES as SI } from '../../src/config/units.js';

const HOURLY =
  'temperature_2m,relative_humidity_2m,dewpoint_2m,apparent_temperature,precipitation,rain,snowfall,weather_code,' +
  'pressure_msl,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m,snow_depth';
const DAILY =
  'temperature_2m_max,temperature_2m_min,temperature_2m_mean,apparent_temperature_max,apparent_temperature_min,' +
  'precipitation_sum,rain_sum,snowfall_sum,precipitation_hours,weather_code,wind_speed_10m_max,wind_gusts_10m_max,' +
  'wind_direction_10m_dominant,snow_depth_max';
const BODY = {
  latitude: 60, longitude: 25, elevation: 11,
  hourly: { time: ['2010-12-25T00:00'], temperature_2m: [20] },
  daily: { time: ['2010-12-25'], temperature_2m_max: [20] }
};
const US_UNITS = { temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch' };
const SI_UNITS = { temperature_unit: 'celsius', wind_speed_unit: 'kmh', precipitation_unit: 'mm' };

type Request = Mock<(path: string, params: Record<string, unknown>) => Promise<unknown>>;
type Store = { get(key: string): unknown; set(key: string, value: unknown, ttl: number): void };

const enabled = CacheConfig.enabled;
let service: OpenMeteoService;
let request: Request;
let cache: Store;

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = true;
  service = new OpenMeteoService();
  const inside = service as unknown as { makeRequest: Request; cache: Store };
  request = vi.fn().mockResolvedValue(BODY) as Request;
  inside.makeRequest = request;
  cache = inside.cache;
});
afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = enabled;
});

const read = (hourly: boolean, prefs = US): Promise<unknown> =>
  service.getHistoricalWeather(60, 25, '2010-12-25', '2010-12-25', hourly, prefs);

it.each([
  ['hourly, imperial', true, US, { ...US_UNITS, hourly: HOURLY }],
  ['hourly, metric', true, SI, { ...SI_UNITS, hourly: HOURLY }],
  ['daily, imperial', false, US, { ...US_UNITS, daily: DAILY }],
  ['daily, metric', false, SI, { ...SI_UNITS, daily: DAILY }]
] as const)('the whole request: %s', async (_name, hourly, prefs, rest) => {
  await read(hourly, prefs);
  expect(request.mock.calls).toEqual([
    ['/archive', { latitude: 60, longitude: 25, start_date: '2010-12-25', end_date: '2010-12-25', timezone: 'auto', ...rest }]
  ]);
});

describe('the cache', () => {
  it.each([
    [true, 'openmeteo-historical:60:25:2010-12-25:2010-12-25:hourly-snow-depth:F-mph-inch'],
    [false, 'openmeteo-historical:60:25:2010-12-25:2010-12-25:daily-snow-depth:F-mph-inch']
  ])('hourly %s: names its series, and does not serve an answer from before the snow depth', async (hourly, key) => {
    cache.set(`openmeteo-historical:60:25:2010-12-25:2010-12-25:${hourly}:F-mph-inch`, { old: true }, 60_000);
    expect(await read(hourly)).toBe(BODY);
    expect(cache.get(key)).toBe(BODY);
    await read(hourly);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('shares no entry between hourly and daily, nor between imperial and metric', async () => {
    await read(true);
    await read(false);
    await read(true, SI);
    await read(false, SI);
    expect(request).toHaveBeenCalledTimes(4);
  });
});
