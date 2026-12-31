/**
 * The rows, lines and spaces at the edges of a clock change: the repeated hour where rows stand on the half hour,
 * a day missing at the change, metadata of a wrong type, and times that do not exist. The value of a row is the UTC
 * hour that it stands for. Labels are literals. Only `Date` is faked.
 */
import { DateTime } from 'luxon';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { dailyDates, fullOffsetLabel, hourlyBlock, type OneOffset } from '../helpers/oneOffsetAnswer.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const POINT = { latitude: 50.4452, longitude: -104.6189 };
const plain = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

const forecast = async (answer: unknown, args: Record<string, unknown> = {}): Promise<string> => textOf(await handleGetForecast(
  { ...POINT, granularity: 'hourly', source: 'openmeteo', detail: 'full', days: 2, ...args },
  NONE, { getForecast: async () => answer, getWeatherDescription: () => 'Fair' } as never, NONE, NONE
));
const airQuality = async (answer: unknown): Promise<string> => plain(textOf(await handleGetAirQuality(
  { ...POINT, forecast: true }, { getAirQuality: async () => answer } as never, NONE, NONE
)));
const hourlyBody = (answer: OneOffset) => ({
  elevation: 10, timezone: answer.zone, utc_offset_seconds: answer.offsetSeconds,
  daily: { time: dailyDates(answer) }, hourly: hourlyBlock(answer, ['temperature_2m']),
});
const airBody = (answer: OneOffset, reading: string) => ({
  ...POINT, elevation: 10, timezone: answer.zone, utc_offset_seconds: answer.offsetSeconds,
  current: { time: reading, interval: 3600, us_aqi: 5, european_aqi: 5 }, hourly: hourlyBlock(answer, ['us_aqi', 'european_aqi']),
});
/** The first UTC hour in the ranges of the air quality forecast. */
const firstAqi = (text: string): number => Number(/^- \*\*.*AQI (\d+)/m.exec(text.split('## Air Quality Forecast')[1])?.[1]);

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('the repeated hour starts with the pass that is running', () => {
  // The clocks go back at 16:30Z in South Australia (3 April), and at 04:30Z in Newfoundland (7 November).
  const zones: [string, number[], string, string, number][] = [
    ['Australia/Adelaide', [37800, 34200], '2027-04-04', '2027-04-03T16:30:00Z', 16],
    ['Australia/Broken_Hill', [37800, 34200], '2027-04-04', '2027-04-03T16:30:00Z', 16],
    ['America/St_Johns', [-9000, -12600], '2027-11-07', '2027-11-07T04:30:00Z', 4],
  ];
  const cases = zones.flatMap(([zone, offsets, date, rollback, first]) => offsets.flatMap(offsetSeconds =>
    ([[-1, first], [0, first + 1], [1, first + 1], [29 * 60_000, first + 1], [30 * 60_000, first + 1], [60 * 60_000 - 1, first + 1]] as const)
      .map(([after, hour]) => ({ zone, offsetSeconds, date, at: Date.parse(rollback) + after, after, hour }))));

  it.each(cases)('$zone in $offsetSeconds, $after ms after the clocks go back: $hour UTC', async ({ zone, offsetSeconds, date, at, hour }) => {
    vi.setSystemTime(at);
    const answer: OneOffset = { zone, offsetSeconds, from: date, days: 2 };
    const text = plain(await forecast(hourlyBody(answer)));
    // The forecast begins with the row that runs: in the first half hour that is the last one of the first pass.
    expect(/^\*\*Temperature:\*\* (\d+)/m.exec(text)?.[1]).toBe(String(new Date(at).getUTCHours()));
    // The reading is of the first pass, and then of now: neither brings the first pass back.
    for (const reading of ['2027-04-03T16:00Z', new Date(at).toISOString()]) {
      const label = zone === 'America/St_Johns' && reading.startsWith('2027-04') ? '2027-11-07T04:00Z' : reading;
      expect(firstAqi(await airQuality(airBody(answer, fullOffsetLabel(label, offsetSeconds))))).toBe(hour);
    }
  });

  it('a slow clock does not bring back the pass before the reading', async () => {
    vi.setSystemTime(Date.parse('2027-04-03T16:20Z'));
    const answer: OneOffset = { zone: 'Australia/Adelaide', offsetSeconds: 37800, from: '2027-04-04', days: 2 };
    expect(firstAqi(await airQuality(airBody(answer, fullOffsetLabel('2027-04-03T16:40Z', 37800))))).toBe(17);
  });
});

describe('a daily answer with a hole or with a wrong offset', () => {
  const daily = (dates: string[], offset: unknown) => ({
    elevation: 10, timezone: 'America/Denver', utc_offset_seconds: offset,
    daily: {
      time: dates, temperature_2m_max: dates.map(() => 60), temperature_2m_min: dates.map(() => 40),
      sunrise: dates.map(date => `${date}T06:30`), sunset: dates.map(date => `${date}T18:10`),
    },
  });
  const both = async (answer: unknown): Promise<string[]> => [
    plain(await forecast(answer, { granularity: 'daily', days: 3 })),
    plain(textOf(await handleGetWeatherSummary(
      { ...POINT, include: ['forecast'], source: 'openmeteo', forecast_days: 3 }, NONE,
      { getForecast: async () => answer, getWeatherDescription: () => 'Fair' } as never, NONE, NONE, NONE
    ))),
  ];
  beforeEach(() => { vi.setSystemTime(Date.parse('2027-03-13T18:00Z')); });

  it.each([
    ['is missing', ['2027-03-13', '2027-03-15']],
    ['cannot be read', ['2027-03-13', 'bad', '2027-03-15']],
  ])('the day of the change %s: the days after it still have their line', async (_name, dates) => {
    for (const text of await both(daily(dates, -25200))) {
      expect(text).toContain('*The clocks change at this location on Mar 14, 2027. The source keeps one clock for all days of a forecast, so the values for the days after it are for');
    }
  });

  it('no line for a hole with no change near it, and none for a change after the last day', async () => {
    for (const dates of [['2027-03-10', '2027-03-12'], ['2027-03-11', '2027-03-13']]) {
      for (const text of await both(daily(dates, -25200))) expect(text).not.toContain('The clocks change');
    }
  });

  it('an offset that is an object leaves the sun times of the source', async () => {
    const offset: unknown = JSON.parse('{"toString":0}');
    for (const text of await both(daily(['2027-03-13', '2027-03-14', '2027-03-15'], offset))) {
      expect(text).not.toContain('unavailable');
      expect(text.match(/6:30 AM/g)?.length).toBeGreaterThanOrEqual(1);
    }
    expect((await both(daily(['2027-03-13', '2027-03-14', '2027-03-15'], offset)))[0].match(/\*\*Sunrise:\*\* 6:30 AM/g)).toHaveLength(3);
  });
});

describe('a time that does not exist', () => {
  it('a 15-minute series with a quarter on 30 February is no nowcast', async () => {
    vi.setSystemTime(Date.parse('2027-03-02T07:50Z'));
    const nowcast = (time: string[]) => ({
      getNowcast: async () => ({
        status: 'covered', model: 'gfs_hrrr',
        response: { timezone: 'America/Denver', utc_offset_seconds: -25200, minutely_15: { time, precipitation: [5, 0], precipitation_probability: [50, 20] } },
      }),
    });
    const ask = async (time: string[]): Promise<string> =>
      plain(textOf(await handleGetForecast({ ...POINT, granularity: 'minutely' }, NONE, nowcast(time) as never, NONE, NONE)));
    expect(await ask(['2027-03-02T00:45', '2027-03-02T01:00'])).toContain('| 12:45 AM | none |');
    for (const times of [['2027-02-30T01:00', '2027-03-02T01:00'], ['2027-02-30T01:00', '2027-02-30T01:15']]) {
      await expect(ask(times)).rejects.toThrow('No 15-minute forecast data');
    }
  });

  it.each(['2027-02-30T20:00', '2027-03-02T25:00', 'soon'])('a reading at %s does not cut the hours: the clock of the server does', async reading => {
    vi.setSystemTime(Date.parse('2027-03-02T08:00Z')); // 13:30 in Delhi, in the row 13:30 (08Z).
    const answer: OneOffset = { zone: 'Asia/Kolkata', offsetSeconds: 19800, from: '2027-03-02', days: 1 };
    expect(firstAqi(await airQuality(airBody(answer, reading)))).toBe(8);
  });
});

describe('the bytes of the hourly headings', () => {
  // For its own zones UTC and GMT Luxon prints the space of this Node's language data: U+202F on Node 22 and 24, a
  // plain space on Node 26. Every other zone has a plain space.
  const luxonSpace = DateTime.utc(2027, 1, 15, 10).setLocale('en-US').toLocaleString(DateTime.TIME_SIMPLE).charAt(5);
  it.each([
    ['UTC', 0, luxonSpace, '10:00'], ['GMT', 0, luxonSpace, '10:00'], ['Africa/Accra', 0, ' ', '10:00'], ['America/Denver', -25200, ' ', '3:00'],
  ])('%s', async (zone, offsetSeconds, space, clock) => {
    vi.setSystemTime(Date.parse('2027-01-15T10:15Z'));
    const text = await forecast(hourlyBody({ zone, offsetSeconds, from: '2027-01-15', days: 2 }));
    expect(/^## .*$/m.exec(text)?.[0]).toBe(`## Jan 15, 2027, ${clock}${space}AM`);
  });
});
