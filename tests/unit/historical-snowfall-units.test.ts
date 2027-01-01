/**
 * Snowfall unit conversion tests for get_historical_weather (v1.12.0 hardening).
 *
 * Open-Meteo reports hourly `snowfall` and daily `snowfall_sum` in **cm**
 * unless `precipitation_unit=inch` was requested. The historical handler used
 * to relabel the raw cm value with the caller's precipitation unit, silently
 * understating metric snowfall by 10x, and later gave it in mm, which reads like
 * water. It is a depth, in cm as in the forecast. This drives the real
 * handleGetHistoricalWeather with injected fake services (no HTTP).
 *
 * See docs/global-conditions-hardening-implementation-plan.md T3 and
 * docs/global-conditions-hardening-plan.md D1.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { textOf } from '../helpers/toolResult.js';

const COORDS = { latitude: 51.5074, longitude: -0.1278 }; // London — coordinate-only args

/** Hourly archival response with a single non-zero snowfall observation. */
function buildHourlyResponse(snowfallCm: number): OpenMeteoHistoricalResponse {
  return {
    latitude: 51.5,
    longitude: -0.13,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'Europe/London',
    timezone_abbreviation: 'GMT',
    elevation: 11,
    hourly: {
      time: ['2020-01-01T00:00'],
      temperature_2m: [2],
      snowfall: [snowfallCm],
    },
  };
}

/** Daily archival response with a single non-zero snowfall_sum observation. */
function buildDailyResponse(snowfallSumCm: number): OpenMeteoHistoricalResponse {
  return {
    latitude: 51.5,
    longitude: -0.13,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'Europe/London',
    timezone_abbreviation: 'GMT',
    elevation: 11,
    daily: {
      time: ['2020-01-01'],
      temperature_2m_max: [2],
      temperature_2m_min: [-1],
      snowfall_sum: [snowfallSumCm],
    },
  };
}

function buildOpenMeteoFake(response: OpenMeteoHistoricalResponse) {
  return {
    getHistoricalWeather: vi.fn().mockResolvedValue(response),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
  };
}

function callHistorical(
  args: Record<string, unknown>,
  openMeteo: ReturnType<typeof buildOpenMeteoFake>
) {
  const noaa = {}; // Archival dates never touch the NOAA fake.
  const locationStore = {}; // Coordinate-only args: never touched.
  const geocoding = {}; // Coordinate-only args: never touched.

  return handleGetHistoricalWeather(
    args,
    noaa as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    locationStore as unknown as LocationStore,
    geocoding as unknown as GeocodingService
  );
}

// In winter, as the dates asked for.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-15T18:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('handleGetHistoricalWeather — snowfall unit conversion', () => {
  describe('hourly observations', () => {
    it('prints metric snowfall in cm, as it is sent', async () => {
      const openMeteo = buildOpenMeteoFake(buildHourlyResponse(0.5));

      const result = await callHistorical(
        {
          ...COORDS,
          start_date: '2020-01-01',
          end_date: '2020-01-02',
          units: 'metric',
        },
        openMeteo
      );
      const text = textOf(result);

      expect(text).toContain('**Snowfall:** 0.5 cm\n');
      expect(text).not.toMatch(/Snowfall:.* mm/);
    });

    it('passes imperial snowfall through unchanged with the "in" label', async () => {
      const openMeteo = buildOpenMeteoFake(buildHourlyResponse(0.2));

      const result = await callHistorical(
        {
          ...COORDS,
          start_date: '2020-01-01',
          end_date: '2020-01-02',
          units: 'imperial',
        },
        openMeteo
      );
      const text = textOf(result);

      expect(text).toContain('**Snowfall:** 0.2 in');
    });
  });

  it.each(['0.5', null, {}, Number.NaN])('leaves out an amount that is no number (%j) and keeps the other rows', async bad => {
    const args = { ...COORDS, start_date: '2020-01-01', units: 'metric' };
    const hourly = buildHourlyResponse(0.5);
    hourly.hourly = { time: ['2020-01-01T00:00', '2020-01-01T01:00'], temperature_2m: [2, 3], snowfall: [bad, 0.7] as number[] };
    const hours = textOf(await callHistorical({ ...args, end_date: '2020-01-02' }, buildOpenMeteoFake(hourly)));
    expect(hours.match(/Snowfall:.*/g)).toEqual(['Snowfall:** 0.7 cm']);
    expect(hours.match(/Temperature:\*\* [23]°C/g)).toHaveLength(2);

    const daily = buildDailyResponse(1.2);
    daily.daily = { time: ['2020-01-01', '2020-01-02'], temperature_2m_max: [2, 3], temperature_2m_min: [-1, 0], snowfall_sum: [bad, 1.4] as number[] };
    const days = textOf(await callHistorical({ ...args, end_date: '2020-03-01' }, buildOpenMeteoFake(daily)));
    expect(days.match(/Snowfall:.*/g)).toEqual(['Snowfall:** 1.4 cm']);
    expect(days.match(/High.*[23]°C/g)).toHaveLength(2);
  });

  it.each(['0.5', null, {}])('leaves out a precipitation amount that is no number (%j) and keeps the other rows', async bad => {
    const args = { ...COORDS, start_date: '2020-01-01', units: 'metric' };
    const hourly = buildHourlyResponse(0);
    hourly.hourly = {
      time: ['2020-01-01T00:00', '2020-01-01T01:00'], temperature_2m: [-9, 3], weather_code: [61, 61], precipitation: [bad, 0.7] as number[],
    };
    const hours = textOf(await callHistorical({ ...args, end_date: '2020-01-02' }, buildOpenMeteoFake(hourly)));
    expect(hours.match(/Precipitation:.*/g)).toEqual(['Precipitation:** 0.70 mm']);
    expect(hours).toContain('no value for 1 of the 2 hours shown');
    expect(hours).not.toContain('The model gives rain at');
    hourly.hourly.precipitation = [0.5, 0.7];
    const wet = textOf(await callHistorical({ ...args, end_date: '2020-01-02' }, buildOpenMeteoFake(hourly)));
    expect(wet).toMatch(/The model gives rain at .* in one of these hours/);
    expect(hours.match(/Temperature:\*\* (-9|3)°C/g)).toHaveLength(2);

    const daily = buildDailyResponse(0);
    daily.daily = {
      time: ['2020-01-01', '2020-01-02'], temperature_2m_max: [-9, 3], temperature_2m_min: [-12, 0], weather_code: [61, 61],
      precipitation_sum: [bad, 1.4] as number[],
    };
    const days = textOf(await callHistorical({ ...args, end_date: '2020-03-01' }, buildOpenMeteoFake(daily)));
    expect(days.match(/Precipitation:.*/g)).toEqual(['Precipitation:** 1.40 mm']);
    expect(days).not.toContain('Rain Below Freezing');
    expect(days.match(/High.*(-9|3)°C/g)).toHaveLength(2);
  });

  describe('daily summaries', () => {
    it('prints metric snowfall_sum in cm, as it is sent', async () => {
      const openMeteo = buildOpenMeteoFake(buildDailyResponse(1.2));

      const result = await callHistorical(
        {
          ...COORDS,
          start_date: '2020-01-01',
          end_date: '2020-03-01', // > 31 days: daily summaries path
          units: 'metric',
        },
        openMeteo
      );
      const text = textOf(result);

      expect(text).toContain('**Snowfall:** 1.2 cm\n');
      expect(text).not.toMatch(/Snowfall:.* mm/);
    });

    it('passes imperial snowfall_sum through unchanged with the "in" label', async () => {
      const openMeteo = buildOpenMeteoFake(buildDailyResponse(0.8));

      const result = await callHistorical(
        {
          ...COORDS,
          start_date: '2020-01-01',
          end_date: '2020-03-01',
          units: 'imperial',
        },
        openMeteo
      );
      const text = textOf(result);

      expect(text).toContain('**Snowfall:** 0.8 in');
    });
  });
});
