/**
 * Rain that the model gives at a temperature that does not fit it. On a high mountain Open-Meteo lowers the temperature
 * to the height of the place and keeps the rain (Kilimanjaro, 5,828 m: `High -3°C`, 21 mm of rain, code 61).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import { coldRainDayLine, isRainInTheCold } from '../../src/utils/precipType.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const POINT = { latitude: -3.0674, longitude: 37.3556 };
const DAY_C = '**Rain Below Freezing:** The model gives rain, but the whole day is at -2°C or colder (a limit set by this server): expect snow or ice.\n';
const describeCode = (code: number): string => `WX-${code}`;
const answer = {
  elevation: 5828, timezone: 'Africa/Nairobi', utc_offset_seconds: 10800,
  daily: {
    time: ['2027-01-01', '2027-01-02'], temperature_2m_max: [-3.2, 4], temperature_2m_min: [-8, -1],
    precipitation_sum: [21, 5], rain_sum: [21, 5], showers_sum: [0, 0], snowfall_sum: [0, 0], weather_code: [61, 61]
  },
  hourly: {
    time: Array.from({ length: 24 }, (_, i) => `2027-01-01T${String(i).padStart(2, '0')}:00`),
    temperature_2m: Array.from({ length: 24 }, (_, i) => (i < 12 ? -7 : -1)),
    precipitation: Array(24).fill(1), weather_code: Array.from({ length: 24 }, (_, i) => (i === 3 ? 66 : i === 4 ? 71 : 61))
  }
};
const service = { getForecast: async () => answer, getWeatherDescription: describeCode } as never;
const ask = async (args: Record<string, unknown>): Promise<string> =>
  textOf(await handleGetForecast({ ...POINT, source: 'openmeteo', units: 'metric', days: 2, ...args }, NONE, service, NONE, NONE));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse('2026-12-31T21:10Z')); });
afterEach(() => vi.useRealTimers());

describe('the limit', () => {
  it.each([
    [61, -2, true], [51, -9, true], [82, -20, true],
    [61, -1.4, false], [61, 0, false], [61, null, false], [null, -9, false],
    // Freezing drizzle and freezing rain say it themselves; snow and thunderstorms are no rain word.
    [56, -9, false], [67, -9, false], [75, -9, false], [95, -9, false], [3, -9, false]
  ])('code %s at %s °C: %s', (code, celsius, expected) => {
    expect(isRainInTheCold(code, celsius, METRIC_PREFERENCES)).toBe(expected);
    expect(isRainInTheCold(code, celsius === null ? null : (celsius * 9) / 5 + 32, IMPERIAL_PREFERENCES)).toBe(expected);
  });
});

describe('each code for drizzle, rain or rain showers', () => {
  it.each([51, 53, 55, 61, 63, 65, 80, 81, 82])('%i, in an hour and in a day without a rain part', code => {
    expect(isRainInTheCold(code, -5, METRIC_PREFERENCES)).toBe(true);
    expect(coldRainDayLine({ temperature_2m_max: [-5], weather_code: [code] }, 0, METRIC_PREFERENCES)).toBe(DAY_C);
    expect(coldRainDayLine({ temperature_2m_max: [-1], weather_code: [code] }, 0, METRIC_PREFERENCES)).toBe('');
  });
});

describe('the number that is printed decides', () => {
  it.each([
    [METRIC_PREFERENCES, [-2.4, -2, -1.9, -1.6], [-1.5, -1.4, -1]],
    [IMPERIAL_PREFERENCES, [27.6, 28, 28.4, 28.49], [28.5, 28.6, 29]]
  ])('%#', (prefs, cold, mild) => {
    expect(cold.map(value => isRainInTheCold(61, value, prefs))).toEqual(cold.map(() => true));
    expect(mild.map(value => isRainInTheCold(61, value, prefs))).toEqual(mild.map(() => false));
  });
});

describe('a day', () => {
  const day = (more: Record<string, number | null>): string => coldRainDayLine(
    Object.fromEntries(Object.entries({ temperature_2m_max: -5, ...more }).map(([key, value]) => [key, [value]])), 0, METRIC_PREFERENCES
  );

  it('with a rain part beside the snow has the line, also when the code is one for snow', () => {
    expect(day({ weather_code: 75, precipitation_sum: 55.8, rain_sum: 1.2, showers_sum: 0, snowfall_sum: 38.22 })).toBe(DAY_C);
  });

  it('with snow showers only has none: they are in showers_sum too', () => {
    expect(day({ weather_code: 86, precipitation_sum: 4.4, rain_sum: 0, showers_sum: 3.6, snowfall_sum: 3.08 })).toBe('');
  });

  it('with a freezing code, or with no high, has none', () => {
    expect(day({ weather_code: 67, rain_sum: 5 })).toBe('');
    expect(day({ weather_code: 61, rain_sum: 5, temperature_2m_max: null })).toBe('');
  });
});

describe('the answers', () => {
  it('daily: the line stands under the day it is about, and the amount stays', async () => {
    const [, first, second] = (await ask({})).split(/^## /m);
    expect(first).toContain('**Precipitation:** 21.00 mm\n');
    expect(first).toContain(`**Conditions:** WX-61\n${DAY_C}`);
    expect(second).not.toContain('The model gives rain');
  });

  it('daily in °F', async () => {
    const imperial = { ...answer, daily: { ...answer.daily, temperature_2m_max: [26, 39] } };
    const text = textOf(await handleGetForecast({ ...POINT, source: 'openmeteo', units: 'imperial', days: 2 }, NONE,
      { getForecast: async () => imperial, getWeatherDescription: describeCode } as never, NONE, NONE));
    const [, first, second] = text.split(/^## /m);
    expect(first).toMatch(/^Friday, January 1\n[\s\S]*the whole day is at 28°F or colder/);
    expect(second).toMatch(/^Saturday, January 2\n/);
    expect(second).not.toContain('Rain Below Freezing');
  });

  it('hourly: one line above the rows counts the shown hours', async () => {
    const text = await ask({ granularity: 'hourly', days: 1 });
    expect(text.split('## ')[0]).toContain(
      '*The model gives rain at -2°C or colder (a limit set by this server) in 10 of these hours: expect snow or ice then.*\n\n'
    );
  });

  it('hourly: an hour that is over, and one past the limit of the rows, is not counted', async () => {
    vi.setSystemTime(Date.parse('2027-01-01T06:10Z'));
    const time = Array.from({ length: 72 }, (_, i) => new Date(Date.UTC(2027, 0, 1, i)).toISOString().slice(0, 16));
    // Cold before 9:00, at 10:00 and 11:00, and again after the 24 rows from 9:00 on.
    const hourly = { time, weather_code: time.map(() => 61), temperature_2m: time.map((_, i) => (i < 9 || i === 10 || i === 11 || i >= 33 ? -7 : 3)) };
    const text = textOf(await handleGetForecast({ ...POINT, source: 'openmeteo', units: 'metric', granularity: 'hourly', days: 3, detail: 'summary' }, NONE,
      { getForecast: async () => ({ ...answer, hourly }), getWeatherDescription: describeCode } as never, NONE, NONE));
    expect(text.match(/^## /gm)).toHaveLength(24);
    expect(text).toContain('in 2 of these hours');
  });

  it('the summary has the daily line', async () => {
    const text = textOf(await handleGetWeatherSummary({ ...POINT, include: ['forecast'], source: 'openmeteo', units: 'metric' }, NONE, service, NONE, NONE, NONE));
    const day = (date: string): string => text.split(`## ${date}\n`)[1].split('\n## ')[0];
    expect(day('Friday, January 1')).toContain(DAY_C.trim());
    expect(day('Saturday, January 2')).toContain('High 4°C');
    expect(day('Saturday, January 2')).not.toContain('Rain Below Freezing');
  });

  it.each([[-6, true], [-1, false]])('current conditions at %s °C: %s', async (temperature, expected) => {
    const current = { time: '2027-01-01T00:00', interval: 900, temperature_2m: temperature, precipitation: 0.9, weather_code: 81 };
    const text = textOf(await handleGetCurrentConditions({ ...POINT, units: 'metric' }, NONE,
      { getCurrentConditions: async () => ({ ...answer, current }), getWeatherDescription: describeCode } as never,
      { isAvailable: () => false } as never, NONE, NONE));
    expect(text).toContain('**Conditions:** WX-81\n');
    expect(text.includes('**Rain Below Freezing:** The model gives rain at -2°C or colder (a limit set by this server): expect snow or ice.\n')).toBe(expected);
  });
});
