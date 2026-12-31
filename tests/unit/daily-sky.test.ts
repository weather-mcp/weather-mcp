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

  const H = 3600;
  it('is never brighter than the sunshine: under 60, 40 and 20 % of the daylight', () => {
    const at = (share: number, mean = 10): number => dailySkyCode(3, mean, { sunshine: share * 10 * H, daylight: 10 * H });
    expect([1, 0.6, 0.59, 0.4, 0.39, 0.2, 0.19, 0].map(share => at(share))).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    // Thin high cloud: full sunshine never makes the word brighter than the mean.
    expect([at(1, 90), at(1, 60), at(0.5, 60)]).toEqual([3, 2, 2]);
    expect(dailySkyCode(45, 10, { sunshine: 0, daylight: 10 * H })).toBe(45);
  });

  it('reads an exact limit as reached, whatever the division rounds to', () => {
    const at = (sunshine: number, daylight: number): number => dailySkyCode(3, 0, { sunshine, daylight });
    expect([at(3960.2, 19_801), at(3960.19, 19_801), at(3960.21, 19_801)]).toEqual([2, 3, 2]);
    expect([at(7920.06, 19_800.15), at(7920.05, 19_800.15), at(7920.07, 19_800.15)]).toEqual([1, 2, 1]);
    // Every daylight from 5.5 to 10 h in steps of 0.05 s: the limit itself, and 0.01 s less.
    for (let daylight = 19_800; daylight <= 36_000; daylight += 7.05) {
      const day = Math.round(daylight * 20) / 20;
      const limits = [0.6, 0.4, 0.2].map(share => Math.round(day * share * 100) / 100);
      expect([day, ...limits.map(sunshine => at(sunshine, day))]).toEqual([day, 0, 1, 2]);
      expect([day, ...limits.map(sunshine => at(sunshine - 0.01, day))]).toEqual([day, 1, 2, 3]);
    }
  });

  it('is by the mean alone in under 5.5 hours of daylight, where a clear sky has little sunshine too, and with no value', () => {
    expect(dailySkyCode(3, 10, { sunshine: 0, daylight: 5.5 * H })).toBe(3);
    expect(dailySkyCode(3, 10, { sunshine: 0, daylight: 5.5 * H - 1 })).toBe(0);
    for (const day of [{}, { sunshine: 0 }, { daylight: 6 * H }, { sunshine: 0, daylight: 0 }, { sunshine: -1, daylight: 6 * H }]) {
      expect(dailySkyCode(3, 10, day)).toBe(0);
    }
  });
});

/** Miami, New York and Denver as Open-Meteo gave them on 30 December 2026 (code and mean), then the other cases. */
const CODES = [3, 3, 3, 45, 95, 3, 3, null];
const MEANS = [13, 41, 72, 5, 10, null, 100, 50];

async function words(means: (number | null)[] | undefined, run: 'forecast' | 'summary', sunshine?: (number | null)[]): Promise<string[]> {
  const point = { latitude: 51.5, longitude: -0.13 };
  const service = {
    getForecast: async () => ({
      ...point, elevation: 11, timezone: 'Europe/London', utc_offset_seconds: 0,
      daily: {
        time: CODES.map((_code, i) => `2027-01-0${i + 1}`), weather_code: CODES,
        temperature_2m_max: CODES.map(() => 50), temperature_2m_min: CODES.map(() => 40),
        ...(means ? { cloud_cover_mean: means } : {}),
        ...(sunshine ? { sunshine_duration: sunshine, daylight_duration: CODES.map(() => 21_600) } : {})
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

  it.each(['forecast', 'summary'] as const)('%s: a dark day with a clear night is not called clear', async run => {
    expect(await words(MEANS, run, [0, null, 21_600, 0, 0, 0, 0, 0])).toEqual(
      ['Overcast', 'Mainly clear', 'Partly cloudy', 'Foggy', 'Thunderstorm', 'Overcast', 'Overcast']
    );
  });

  it('without the means every word is as it was', async () => {
    expect(await words(undefined, 'forecast')).toEqual(
      ['Overcast', 'Overcast', 'Overcast', 'Foggy', 'Thunderstorm', 'Overcast', 'Overcast']
    );
  });
});
