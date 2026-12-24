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

  const hoursOf = (date: string): string[] => Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, '0')}:00`);
  const answer = (hourly: boolean, time: unknown[]) => (hourly ? { hourly: { time } } : { daily: { time } });

  // A finished range never expires, so a damaged answer in the cache would stay for as long as the server runs.
  describe.each([
    ['a finished range', '2010-12-24', '2010-12-25'],
    ['a range that reaches today', new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), new Date().toISOString().slice(0, 10)],
  ])('%s', (_range, start, end) => {
    const ask = (hourly: boolean): Promise<unknown> => service.getHistoricalWeather(60, 25, start, end, hourly, US);

    it.each([
      ['hourly, out of order', true, [...hoursOf(end), ...hoursOf(start)]],
      ['hourly, a time that is null', true, [hoursOf(start)[0], null]],
      ['daily, out of order', false, [end, start]],
      ['daily, a time that is null', false, [start, null]],
    ])('a damaged answer is served once and not stored, and the good one after it is: %s', async (_name, hourly, bad) => {
      const damaged = answer(hourly, bad);
      const good = answer(hourly, hourly ? [...hoursOf(start), ...hoursOf(end)] : [start, end]);
      request.mockResolvedValueOnce(damaged).mockResolvedValueOnce(good);
      expect(await ask(hourly)).toBe(damaged);
      expect(await ask(hourly)).toBe(good);
      expect(await ask(hourly)).toBe(good);
      expect(request).toHaveBeenCalledTimes(2);
    });
  });

  // In November an hour can come twice, in March one can be missing.
  const november = hoursOf('2026-11-01');
  november.splice(2, 0, '2026-11-01T01:00');
  it.each([
    ['one day, hourly', true, hoursOf('2010-12-25')],
    ['one day, daily', false, ['2010-12-25']],
    ['a leap day, hourly', true, [...hoursOf('2024-02-28'), ...hoursOf('2024-02-29'), ...hoursOf('2024-03-01')]],
    ['a leap day, daily', false, ['2024-02-28', '2024-02-29', '2024-03-01']],
    ['a repeated hour', true, november],
    ['a skipped hour', true, hoursOf('2026-03-08').filter(time => !time.endsWith('T02:00'))],
  ])('a normal answer is stored: %s', async (_name, hourly, time) => {
    request.mockResolvedValue(answer(hourly, time));
    await read(hourly);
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
