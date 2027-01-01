/**
 * The forecast of `get_air_quality` on the clock of the place, where Open-Meteo gives the whole answer in one UTC
 * offset. The AQI of a row is the UTC hour that it stands for, so a wrong label shows. Only `Date` is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { fullOffsetLabel, hourlyBlock, type OneOffset } from '../helpers/oneOffsetAnswer.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
/** A US point, so that the US index is the scale. The answer names its own zone. */
const POINT = { latitude: 39.74, longitude: -104.99 };

const DENVER_SPRING: OneOffset = { zone: 'America/Denver', offsetSeconds: -25200, from: '2027-03-13', days: 3 };
const DENVER_AUTUMN: OneOffset = { zone: 'America/Denver', offsetSeconds: -21600, from: '2027-11-06', days: 3 };
const NEWFOUNDLAND: OneOffset = { zone: 'America/St_Johns', offsetSeconds: -12600, from: '2027-01-10', days: 1 };
const DELHI: OneOffset = { zone: 'Asia/Kolkata', offsetSeconds: 19800, from: '2027-01-10', days: 2 };

function body(answer: OneOffset, readingAt: string, uv?: Record<number, number>) {
  const { time, us_aqi } = hourlyBlock(answer, ['us_aqi']);
  return {
    ...POINT,
    elevation: 20,
    timezone: answer.zone as unknown,
    utc_offset_seconds: answer.offsetSeconds,
    current: { time: fullOffsetLabel(readingAt, answer.offsetSeconds), interval: 3600, us_aqi: 55, european_aqi: 40 },
    hourly: { time, us_aqi, ...(uv ? { uv_index: us_aqi.map(hour => uv[Number(hour)] ?? 0) } : {}) }
  };
}

async function render(answer: unknown, now: string): Promise<string> {
  vi.setSystemTime(new Date(now));
  return textOf(await handleGetAirQuality(
    { ...POINT, forecast: true }, { getAirQuality: vi.fn().mockResolvedValue(answer) } as never, NONE, NONE
  )).replace(/[\u202F\u00A0]/g, ' ');
}

const forecastPart = (text: string): string => text.slice(text.indexOf('## Air Quality Forecast'));
/** The lines of the days: a heading or a range, without the category. */
const lines = (text: string): string[] =>
  [...forecastPart(text).matchAll(/^(?:### (.*?) — peak|- \*\*(\d.*?):\*\* US AQI (\S+)) .*$/gm)]
    .map(m => m[1] ?? `${m[2]} = ${m[3]}`);
const total = (text: string): string => /Forecast covers .*?\./.exec(text)?.[0] ?? '';
const NO_FORECAST = '*No AQI forecast data available for this location.*';

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('air quality hours over a clock change', () => {
  it('spring: a day of 23 hours', async () => {
    const text = await render(body(DENVER_SPRING, '2027-03-13T07:00Z'), '2027-03-13T07:10:00Z');
    expect(lines(text)).toEqual([
      'Saturday, Mar 13', '12 AM – 5 AM = 7-12', '6 AM – 11 AM = 13-18', '12 PM – 5 PM = 0-23', '6 PM – 11 PM = 1-6',
      'Sunday, Mar 14', '12 AM – 5 AM = 7-11', '6 AM – 11 AM = 12-17', '12 PM – 5 PM = 18-23', '6 PM – 11 PM = 0-5',
      'Monday, Mar 15', '12 AM – 5 AM = 6-11', '6 AM – 11 AM = 12-17', '12 PM – 5 PM = 18-23', '6 PM – 11 PM = 0-5'
    ]);
    expect(total(text)).toBe('Forecast covers 71 hours across 3 day(s).');
  });

  it('autumn: a day of 25 hours', async () => {
    const text = await render(body(DENVER_AUTUMN, '2027-11-06T06:00Z'), '2027-11-06T06:10:00Z');
    expect(lines(text)).toEqual([
      'Saturday, Nov 6', '12 AM – 5 AM = 6-11', '6 AM – 11 AM = 12-17', '12 PM – 5 PM = 18-23', '6 PM – 11 PM = 0-5',
      'Sunday, Nov 7', '12 AM – 5 AM = 6-12', '6 AM – 11 AM = 13-18', '12 PM – 5 PM = 0-23', '6 PM – 11 PM = 1-6',
      'Monday, Nov 8', '12 AM – 5 AM = 7-12', '6 AM – 11 AM = 13-18', '12 PM – 5 PM = 0-23', '6 PM – 10 PM = 1-5'
    ]);
    expect(total(text)).toBe('Forecast covers 72 hours across 3 day(s).');
  });

  it('the hours of strong sun move with the clock', async () => {
    // 17Z to 20Z: 10 AM to 1 PM on Saturday, 11 AM to 2 PM on Sunday.
    const text = await render(body(DENVER_SPRING, '2027-03-13T07:00Z', { 17: 4, 18: 5, 19: 5, 20: 4 }), '2027-03-13T07:10:00Z');
    expect(text.split('\n').filter(l => l.includes('UV 3 or higher:')).slice(0, 2)).toEqual([
      '- **UV 3 or higher:** 10 AM through 1 PM', '- **UV 3 or higher:** 11 AM through 2 PM'
    ]);
  });

  it.each<[string, number]>([['stored before the change', -21600], ['fresh', -25200]])(
    'autumn, in the second 1 AM hour: the hour that is over is not in the range (%s)', async (_name, offsetSeconds) => {
      const answer: OneOffset = { ...DENVER_AUTUMN, offsetSeconds, from: '2027-11-07', days: 1 };
      expect(lines(await render(body(answer, '2027-11-07T07:00Z'), '2027-11-07T07:50:00Z'))[1]).toBe('1 AM – 5 AM = 7-12');
      // The reading can be from the first pass or from the second.
      for (const reading of ['2027-11-07T07:45Z', '2027-11-07T08:15Z']) {
        expect(lines(await render(body(answer, reading), '2027-11-07T08:20:00Z'))[1]).toBe('1 AM – 5 AM = 8-12');
      }
      // A clock that is behind the reading.
      expect(lines(await render(body(answer, '2027-11-07T08:15Z'), '2027-11-07T07:50:00Z'))[1]).toBe('1 AM – 5 AM = 8-12');
    });

  it('an answer stored before the change and read after it', async () => {
    const service = new OpenMeteoService();
    const get = vi.fn().mockResolvedValue({ data: body({ ...DENVER_SPRING, from: '2027-03-14', days: 2 }, '2027-03-14T08:00Z') });
    (service as unknown as { airQualityClient: { get: unknown } }).airQualityClient.get = get;
    const ask = async (now: string): Promise<string> => {
      vi.setSystemTime(new Date(now));
      return textOf(await handleGetAirQuality({ ...POINT, forecast: true }, service, NONE, NONE));
    };
    expect(lines(await ask('2027-03-14T08:45:00Z'))[1]).toBe('1 AM – 5 AM = 8-11');
    expect(lines(await ask('2027-03-14T09:15:00Z'))[1]).toBe('3 AM – 5 AM = 9-11');
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe('air quality hours in places with a part-hour offset', () => {
  // The row of 4:30 PM is the hour that runs at 5:10 PM. Ranges print whole hours.
  it('Delhi: the whole text', async () => {
    const text = forecastPart(await render(body(DELHI, '2027-01-10T11:30Z'), '2027-01-10T11:40:00Z'));
    expect(text).toBe([
      '## Air Quality Forecast',
      '',
      '### Sunday, Jan 10 — peak US AQI 18 (Good)',
      '',
      '- **4 PM – 5 PM:** US AQI 11-12 (Good)',
      '- **6 PM – 11 PM:** US AQI 13-18 (Good)',
      '',
      '### Monday, Jan 11 — peak US AQI 23 (Good)',
      '',
      '- **12 AM – 5 AM:** US AQI 0-23 (Good)',
      '- **6 AM – 11 AM:** US AQI 1-6 (Good)',
      '- **12 PM – 5 PM:** US AQI 7-12 (Good)',
      '- **6 PM – 11 PM:** US AQI 13-18 (Good)',
      '',
      "*Forecast covers 32 hours across 2 day(s). Each period's category reflects its peak AQI.*",
      ''
    ].join('\n'));
  });

  it.each<[string, OneOffset, string, string, string, string]>([
    ["St John's", NEWFOUNDLAND, '2027-01-10T03:30Z', '2027-01-10T03:40:00Z', '12 AM – 5 AM = 4-9', '6 PM – 10 PM = 0-23'],
    ['Marquesas', { zone: 'Pacific/Marquesas', offsetSeconds: -34200, from: '2027-01-10', days: 1 }, '2027-01-10T09:30Z', '2027-01-10T09:40:00Z',
      '12 AM – 5 AM = 10-15', '6 PM – 10 PM = 4-8']
  ])('%s: the row of the day before is gone', async (_name, answer, reading, now, first, last) => {
    const text = await render(body(answer, reading), now);
    expect([lines(text)[1], lines(text).at(-1)]).toEqual([first, last]);
    expect(total(text)).toBe('Forecast covers 23 hours across 1 day(s).');
    // The row of 11:30 PM is in the source's next day, which this answer does not have.
    expect(text).toContain('*The air quality model provided no data for the final 1 requested hour(s).*');
  });

  it.each([['2027-01-11T02:30Z', '2027-01-11T02:40:00Z'], ['2027-01-11T02:00Z', '2027-01-11T02:40:00Z'], ['2027-01-11T02:30Z', '2027-01-11T02:20:00Z']])(
    "St John's in the hour of 10:30 PM, with a reading of %s: that hour is left", async (reading, now) => {
      const text = await render(body(NEWFOUNDLAND, reading), now);
      expect(lines(text)).toEqual(['Sunday, Jan 10', '10 PM – 10 PM = 2']);
    });

  it("St John's at 11:40 PM with no later day: nothing is left", async () => {
    const text = await render(body(NEWFOUNDLAND, '2027-01-11T03:00Z'), '2027-01-11T03:10:00Z');
    expect(forecastPart(text)).toContain(NO_FORECAST);
    expect(lines(text)).toEqual([]);
  });

  describe('the days that are asked for', () => {
    const GANDER = { latitude: 48.9569, longitude: -54.6089 };
    /** The source as it is: as many days as it is asked for. */
    const ask = async (point: object, answer: OneOffset, args: Record<string, unknown>, more: Record<string, unknown> = {}) => {
      vi.setSystemTime(new Date('2027-01-10T17:40:00Z'));
      const getAirQuality = vi.fn(async (_lat: number, _lon: number, _forecast: boolean, days: number) =>
        ({ ...body({ ...answer, days }, '2027-01-10T17:30Z'), ...more }));
      const text = textOf(await handleGetAirQuality({ ...point, ...args }, { getAirQuality } as never, NONE, NONE)).replace(/[\u202F\u00A0]/g, ' ');
      return { text, days: getAirQuality.mock.calls[0][3] };
    };

    it.each([[1, 2], [6, 7]])('Newfoundland, %i days: one more is asked for, and only its first row is shown', async (forecast_days, asked) => {
      const { text, days } = await ask(GANDER, NEWFOUNDLAND, { forecast: true, forecast_days });
      expect(days).toBe(asked);
      expect(lines(text)[1]).toMatch(/^1 PM – 5 PM = /);
      expect(lines(text).at(-1)).toMatch(/^6 PM – 11 PM = /);
      expect(total(text)).toBe(`Forecast covers ${11 + (forecast_days - 1) * 24} hours across ${forecast_days} day(s).`);
      expect(text).not.toMatch(/requested hour|loaded before midnight/);
    });

    it('7 days, all that the model has: the last hour is counted as missing', async () => {
      const { text, days } = await ask(GANDER, NEWFOUNDLAND, { forecast: true, forecast_days: 7 });
      expect(days).toBe(7);
      expect(text).toContain('*The air quality model provided no data for the final 1 requested hour(s).*');
    });

    it('a day that ended since the answer came needs no note: the day more stands in for it', async () => {
      const { text } = await ask(GANDER, { ...NEWFOUNDLAND }, { forecast: true, forecast_days: 2 }, {
        ...body({ ...NEWFOUNDLAND, days: 2 }, '2027-01-10T17:30Z'), pastDaysDropped: 1
      });
      expect(text).not.toContain('loaded before midnight');
      expect(total(text)).toBe('Forecast covers 34 hours across 2 day(s).');
      expect(text).toContain('for the final 1 requested hour(s).*');
    });

    it.each<[string, object, OneOffset]>([['Denver', POINT, { ...DENVER_SPRING, from: '2027-01-10' }], ['Delhi', { latitude: 28.61, longitude: 77.21 }, DELHI]])(
      '%s is asked for the days of the call', async (_name, point, answer) => {
        expect((await ask(point, answer, { forecast: true, forecast_days: 2 })).days).toBe(2);
      });

    it('Newfoundland without a forecast is asked for the same as before', async () => {
      expect((await ask(GANDER, NEWFOUNDLAND, {})).days).toBe(5);
    });
  });

  it('a zone name that cannot be read: the offset and the coordinates give the same list', async () => {
    const answer = body(NEWFOUNDLAND, '2027-01-10T03:30Z');
    const text = await render({ ...answer, timezone: 'Not/AZone' }, '2027-01-10T03:40:00Z');
    expect(total(text)).toBe('Forecast covers 23 hours across 1 day(s).');
    expect(text.replace('Not/AZone', NEWFOUNDLAND.zone)).toBe(await render(answer, '2027-01-10T03:40:00Z'));
  });
});

it('the summary has the current values only', async () => {
  vi.setSystemTime(new Date('2027-01-10T11:40:00Z'));
  const getAirQuality = vi.fn().mockResolvedValue(body(DELHI, '2027-01-10T11:30Z'));
  const text = textOf(await handleGetWeatherSummary(
    { latitude: 28.61, longitude: 77.21, include: ['air_quality'] }, NONE, { getAirQuality } as never, NONE, NONE, NONE
  )).replace(/[\u202F\u00A0]/g, ' ');
  expect(text).toContain('**Modelled Values For:** Jan 10, 2027, 5:00 PM');
  expect(text).not.toContain('Air Quality Forecast');
  expect(getAirQuality.mock.calls[0]?.[2] ?? false).toBe(false);
});
