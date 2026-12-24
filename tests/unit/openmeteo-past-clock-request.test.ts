/** The two archive requests for a range that had another offset than today: what is sent, checked and stored. */
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CacheConfig } from '../../src/config/cache.js';
import { IMPERIAL_PREFERENCES as US, METRIC_PREFERENCES as SI } from '../../src/config/units.js';
import type { PastPeriodsRequest, PastUtcRequest } from '../../src/utils/pastClock.js';
import { answerTo, archiveService, type Params } from '../helpers/pastArchive.js';

const HOURLY =
  'temperature_2m,relative_humidity_2m,dewpoint_2m,apparent_temperature,precipitation,rain,snowfall,weather_code,' +
  'pressure_msl,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m,snow_depth';
const DAILY =
  'temperature_2m_max,temperature_2m_min,temperature_2m_mean,apparent_temperature_max,apparent_temperature_min,' +
  'precipitation_sum,rain_sum,snowfall_sum,precipitation_hours,weather_code,wind_speed_10m_max,wind_gusts_10m_max,' +
  'wind_direction_10m_dominant,snow_depth_max';
const US_UNITS = { temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch' };
const SI_UNITS = { temperature_unit: 'celsius', wind_speed_unit: 'kmh', precipitation_unit: 'mm' };
const MISMATCH = 'The answer of the weather archive does not match the days asked for, so none of it is shown.';
const UNREADABLE = 'The times in the answer of the weather archive could not be read, so none of it is shown.';

const UTC: PastUtcRequest = { form: 'utc', startDate: '2026-07-01', endDate: '2026-07-02' };
const PERIODS: PastPeriodsRequest = {
  form: 'periods',
  periods: [
    { timezone: 'GMT-6', offsetSeconds: -21600, startDate: '2026-10-15', endDate: '2026-11-01' },
    { timezone: 'GMT-7', offsetSeconds: -25200, startDate: '2026-11-02', endDate: '2026-11-20' },
  ],
};
const ONE: PastPeriodsRequest = {
  form: 'periods',
  periods: [{ timezone: 'GMT+10:30', offsetSeconds: 37800, startDate: '2026-01-01', endDate: '2026-02-10' }],
};

type Archive = ReturnType<typeof archiveService>;
const hours = (a: Archive, prefs = US, plan: PastUtcRequest | undefined = UTC) =>
  a.service.getHistoricalWeather(40, -105, '2026-07-01', '2026-07-01', true, prefs, plan);
const days = (a: Archive, prefs = US, plan: PastPeriodsRequest | undefined = PERIODS) =>
  a.service.getHistoricalWeather(40, -105, '2026-10-15', '2026-11-20', false, prefs, plan);

/** The entries that the service has stored: key and time to live. */
function stores(a: Archive): Array<[string, number]> {
  const cache = (a.service as unknown as { cache: { set: (key: string, value: unknown, ttl: number) => void } }).cache;
  const seen: Array<[string, number]> = [];
  const set = cache.set.bind(cache);
  cache.set = (key, value, ttl) => {
    seen.push([key, ttl]);
    set(key, value, ttl);
  };
  return seen;
}

const enabled = CacheConfig.enabled;
beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = true;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T18:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
  (CacheConfig as { enabled: boolean }).enabled = enabled;
});

describe('the request', () => {
  it.each([['imperial', US, US_UNITS], ['metric', SI, SI_UNITS]] as const)('hours in UTC, %s', async (_name, prefs, units) => {
    const archive = archiveService();
    await hours(archive, prefs);
    expect(archive.request.mock.calls).toEqual([
      ['/archive', { latitude: 40, longitude: -105, start_date: '2026-07-01', end_date: '2026-07-02', timezone: 'GMT', ...units, hourly: HOURLY }],
    ]);
  });

  it.each([['imperial', US, US_UNITS], ['metric', SI, SI_UNITS]] as const)('days in two periods, one request, %s', async (_name, prefs, units) => {
    const archive = archiveService();
    await days(archive, prefs);
    expect(archive.request.mock.calls).toEqual([
      ['/archive', {
        latitude: '40,40', longitude: '-105,-105', start_date: '2026-10-15,2026-11-02', end_date: '2026-11-01,2026-11-20',
        timezone: 'GMT-6,GMT-7', ...units, daily: DAILY,
      }],
    ]);
  });

  it('reads the object that one period gives', async () => {
    const archive = archiveService();
    const answer = await days(archive, US, ONE);
    expect(answer.daily?.time).toHaveLength(41);
    const params = archive.request.mock.calls[0][1];
    expect(params).toMatchObject({ latitude: '40', timezone: 'GMT+10:30', start_date: '2026-01-01', end_date: '2026-02-10' });
    expect(axios.getUri({ url: '/archive', params })).toContain('timezone=GMT%2B10:30');
  });

  it('is that of today without a plan, and so is the key', async () => {
    const archive = archiveService(-25200);
    const seen = stores(archive);
    await archive.service.getHistoricalWeather(40, -105, '2026-12-01', '2026-12-02', true, US);
    expect(archive.request.mock.calls[0][1]).toEqual({
      latitude: 40, longitude: -105, start_date: '2026-12-01', end_date: '2026-12-02', timezone: 'auto', ...US_UNITS, hourly: HOURLY,
    });
    expect(seen.map(([key]) => key)).toEqual(['openmeteo-historical:40:-105:2026-12-01:2026-12-02:hourly-snow-depth:F-mph-inch']);
  });
});

describe('the cache', () => {
  it('has a key of its own for each form', async () => {
    const archive = archiveService();
    const seen = stores(archive);
    await hours(archive);
    await days(archive);
    expect(seen).toEqual([
      ['openmeteo-historical:40:-105:2026-07-01:2026-07-02:hourly-snow-depth:F-mph-inch:GMT', Infinity],
      ['openmeteo-historical:40:-105:daily-snow-depth:F-mph-inch:[["GMT-6","2026-10-15","2026-11-01"],["GMT-7","2026-11-02","2026-11-20"]]', Infinity],
    ]);
  });

  it('does not mix the UTC hours with those of today for the same dates', async () => {
    const archive = archiveService(-25200);
    const utc = await hours(archive, US, UTC);
    const today = await archive.service.getHistoricalWeather(40, -105, UTC.startDate, UTC.endDate, true, US);
    expect(archive.request).toHaveBeenCalledTimes(2);
    expect(today.hourly?.temperature_2m?.[0]).not.toBe(utc.hourly?.temperature_2m?.[0]);
  });

  it('does not mix two sets of periods over the same dates', async () => {
    const archive = archiveService();
    await days(archive);
    const other: PastPeriodsRequest = { form: 'periods', periods: [{ timezone: 'GMT-6', offsetSeconds: -21600, startDate: '2026-10-15', endDate: '2026-11-20' }] };
    const answer = await days(archive, US, other);
    expect(archive.request).toHaveBeenCalledTimes(2);
    expect(answer.utc_offset_seconds).toBe(-21600);
  });

  it('makes no second request, and gives the same answer', async () => {
    const archive = archiveService();
    for (const ask of [hours, days] as const) {
      archive.request.mockClear();
      const first = await ask(archive);
      const second = await ask(archive);
      expect(archive.request).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
    }
  });

  it('holds the bodies as they came, not the joined answer', async () => {
    const archive = archiveService();
    const cache = (archive.service as unknown as { cache: { set: (...args: unknown[]) => void } }).cache;
    const set = vi.spyOn(cache, 'set');
    await days(archive);
    expect(set.mock.calls[0][1]).toEqual(answerTo(archive.request.mock.calls[0][1]));
  });

  it('keeps a range that ends today for one hour', async () => {
    const archive = archiveService();
    const seen = stores(archive);
    await archive.service.getHistoricalWeather(40, -105, '2026-10-30', '2026-12-24', true, US, { form: 'utc', startDate: '2026-10-30', endDate: '2026-12-24' });
    await archive.service.getHistoricalWeather(40, -105, '2026-10-15', '2026-12-24', false, US, {
      form: 'periods',
      periods: [PERIODS.periods[0], { ...PERIODS.periods[1], endDate: '2026-12-24' }],
    });
    expect(seen.map(([, ttl]) => ttl)).toEqual([CacheConfig.ttl.recentHistorical, CacheConfig.ttl.recentHistorical]);
    expect(CacheConfig.ttl.recentHistorical).toBe(3_600_000);
  });

  it('chooses the time from the last local date, not from the UTC date after it', async () => {
    const archive = archiveService();
    const seen = stores(archive);
    // On 24 December the 16th is a finished date and the 17th is not.
    await archive.service.getHistoricalWeather(40, -105, '2026-10-30', '2026-12-16', true, US, { form: 'utc', startDate: '2026-10-30', endDate: '2026-12-17' });
    expect(seen[0][1]).toBe(Infinity);
  });
});

describe.each([['with the cache', true], ['without it', false]])('an answer that is not the one asked for, %s', (_name, cached) => {
  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = cached;
  });

  const spoil = (change: (bodies: Array<Record<string, never>>) => unknown) => async (_path: string, params: Params): Promise<unknown> =>
    change(answerTo(params) as Array<Record<string, never>>);

  it.each<[string, (bodies: Array<Record<string, never>>) => unknown]>([
    ['one body for two periods', b => b[0]],
    ['a short list', b => b.slice(0, 1)],
    ['the wrong order', b => [...b].reverse()],
    ['another offset', b => [b[0], { ...b[1], utc_offset_seconds: -21600 }]],
    ['a missing date', b => [b[0], { ...b[1], daily: { time: (b[1] as unknown as { daily: { time: string[] } }).daily.time.slice(1) } }]],
    ['another unit in the second period', b => [b[0], { ...b[1], daily_units: { snow_depth_max: 'ft' } }]],
    ['null', () => null],
  ])('days: %s', async (_case, change) => {
    const archive = archiveService();
    const seen = stores(archive);
    archive.request.mockImplementationOnce(spoil(change));
    await expect(days(archive)).rejects.toThrow(new Error(MISMATCH));
    expect(seen).toEqual([]);
    expect((await days(archive)).daily?.time).toHaveLength(37);
    expect(seen).toHaveLength(cached ? 1 : 0);
  });

  const timesOf = (b: Record<string, unknown>): string[] => (b.hourly as { time: string[] }).time;
  const without = (b: Record<string, unknown>, out: (i: number) => boolean) => ({
    ...b,
    hourly: Object.fromEntries(Object.entries(b.hourly as Record<string, unknown[]>).map(([name, list]) => [name, list.filter((_, i) => !out(i))])),
  });

  it.each<[string, (body: Record<string, unknown>) => unknown, string]>([
    ['another offset', b => ({ ...b, utc_offset_seconds: -25200 }), MISMATCH],
    ['no offset', b => ({ ...b, utc_offset_seconds: undefined }), MISMATCH],
    ['null', () => null, MISMATCH],
    ['the hours of another month', () => answerTo({ hourly: 'x', start_date: '2026-08-01', end_date: '2026-08-02', timezone: 'GMT' }), MISMATCH],
    ['only the first UTC date', () => answerTo({ hourly: 'x', start_date: '2026-07-01', end_date: '2026-07-01', timezone: 'GMT' }), MISMATCH],
    ['three hours missing in the middle', b => without(b, i => i >= 20 && i < 23), MISMATCH],
    ['one hour twice, another missing', b => ({ ...b, hourly: { time: timesOf(b).map((time, i, all) => (i === 21 ? all[20] : time)) } }), MISMATCH],
    ['an hour too many', b => ({ ...b, hourly: { time: [...timesOf(b), '2026-07-03T00:00'] } }), MISMATCH],
    ['a time that does not exist', b => ({ ...b, hourly: { time: ['2026-07-01T06:00', '2026-07-01T25:00'] } }), UNREADABLE],
    ['a null time', b => ({ ...b, hourly: { time: ['2026-07-01T06:00', null] } }), UNREADABLE],
  ])('hours: %s', async (_case, change, text) => {
    const archive = archiveService();
    const seen = stores(archive);
    archive.request.mockImplementationOnce(async (_path, params) => change(answerTo(params) as Record<string, unknown>));
    await expect(hours(archive)).rejects.toThrow(new Error(text));
    expect(seen).toEqual([]);
    expect((await hours(archive)).hourly?.time).toHaveLength(48);
    expect(seen).toHaveLength(cached ? 1 : 0);
  });

  it('hours: no rows give the error of a range with no data, with the dates asked for', async () => {
    const archive = archiveService();
    archive.request.mockResolvedValueOnce({ utc_offset_seconds: 0, hourly: { time: [] } });
    await expect(hours(archive)).rejects.toThrow('No historical weather data available for the specified date range (2026-07-01 to 2026-07-01).');
  });
});
