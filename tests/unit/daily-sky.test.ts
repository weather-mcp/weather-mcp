/** The sky word of a day on the Open-Meteo daily forecast: from the mean cloud cover, not from the highest hour. */
import { describe, expect, it } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { dailySkyCode } from '../../src/utils/dailySky.js';
import { textOf } from '../helpers/toolResult.js';

describe('dailySkyCode', () => {
  it('has its limits at 20, 50 and 80 %', () => {
    expect([0, 19.9, 20, 49.9, 50, 79.9, 80, 100].map(mean => dailySkyCode(3, mean))).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect([0, 1, 2, 3].map(code => dailySkyCode(code, 85))).toEqual([3, 3, 3, 3]);
  });

  it.each([45, 48, 51, 56, 61, 67, 71, 77, 80, 85, 95, 99, 4, -1])('keeps code %i', code => {
    expect(dailySkyCode(code, 5)).toBe(code);
  });

  it('keeps the code with no usable mean', () => {
    expect([undefined, -1, 101].map(mean => dailySkyCode(3, mean))).toEqual([3, 3, 3]);
  });
});

/** Miami, New York and Denver as Open-Meteo gave them on 30 December 2026 (code and mean), then the other cases. */
const CODES = [3, 3, 3, 45, 95, 3, 3, null];
const MEANS = [13, 41, 72, 5, 10, null, 100, 50];

async function words(means: (number | null)[] | undefined, run: 'forecast' | 'summary'): Promise<string[]> {
  const point = { latitude: 51.5, longitude: -0.13 };
  const service = {
    getForecast: async () => ({
      ...point, elevation: 11, timezone: 'Europe/London', utc_offset_seconds: 0,
      daily: {
        time: CODES.map((_code, i) => `2027-01-0${i + 1}`), weather_code: CODES,
        temperature_2m_max: CODES.map(() => 50), temperature_2m_min: CODES.map(() => 40),
        ...(means ? { cloud_cover_mean: means } : {})
      }
    }),
    getWeatherDescription: (code: number) => new OpenMeteoService().getWeatherDescription(code)
  };
  const store = { get: () => undefined, getAll: () => ({}) };
  const ncei = { isAvailable: () => false };
  const result = run === 'forecast'
    ? await handleGetForecast({ ...point, days: 8, source: 'openmeteo' }, {} as never, service as never, ncei as never, store as never, {} as never)
    : await handleGetWeatherSummary({ ...point, days: 8, include: ['forecast'] }, {} as never, service as never, ncei as never, store as never, {} as never);
  return textOf(result).split('\n').filter(line => line.startsWith('**Conditions:**')).map(line => line.slice(16));
}

describe('the Conditions line of a day', () => {
  it.each(['forecast', 'summary'] as const)('%s: the sky by the mean, other weather by the code', async run => {
    expect(await words(MEANS, run)).toEqual(
      ['Clear sky', 'Mainly clear', 'Partly cloudy', 'Foggy', 'Thunderstorm', 'Overcast', 'Overcast']
    );
  });

  it('without the means every word is as it was', async () => {
    expect(await words(undefined, 'forecast')).toEqual(
      ['Overcast', 'Overcast', 'Overcast', 'Foggy', 'Thunderstorm', 'Overcast', 'Overcast']
    );
  });
});
