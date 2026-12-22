/**
 * The hourly forecast headings name the month on both paths (NOAA and Open-Meteo), on both clocks.
 * The rows read the `## ` lines, never the whole answer (G96).
 */
import { describe, it, expect, vi } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { textOf } from '../helpers/toolResult.js';

const headings = (text: string): string[] =>
  text.split('\n').filter(l => l.startsWith('## ')).map(l => l.replace(/[\u202F\u00A0]/g, ' '));

async function openMeteo(time: string, timeFormat: '12h' | '24h'): Promise<string[]> {
  const body = {
    latitude: 50.4452,
    longitude: -104.6189,
    elevation: 577,
    timezone: 'America/Regina',
    daily: { time: [time.slice(0, 10)], temperature_2m_max: [31], temperature_2m_min: [20] },
    hourly: { time: [time], temperature_2m: [25] }
  };
  const service = {
    getForecast: vi.fn().mockResolvedValue(body),
    getWeatherDescription: () => 'Clear sky'
  };
  return headings(textOf(await handleGetForecast(
    { latitude: 50.4452, longitude: -104.6189, days: 1, source: 'openmeteo', granularity: 'hourly', time_format: timeFormat },
    {} as never,
    service as never,
    {} as never,
    {} as never
  )));
}

async function noaa(startTime: string, timeFormat: '12h' | '24h'): Promise<string[]> {
  const response = {
    properties: {
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      periods: [{
        number: 1, name: '', startTime, endTime: startTime, isDaytime: true, temperature: 75, temperatureUnit: 'F',
        windSpeed: '5 mph', windDirection: 'N', shortForecast: 'Sunny', detailedForecast: ''
      }]
    }
  };
  const service = {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'BOU', gridX: 1, gridY: 1, timeZone: 'Etc/GMT+7' } }),
    getHourlyForecast: vi.fn().mockResolvedValue(response),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed')),
    getAlerts: vi.fn().mockResolvedValue({ features: [] })
  };
  return headings(textOf(await handleGetForecast(
    { latitude: 39.74, longitude: -104.99, days: 1, source: 'noaa', granularity: 'hourly', time_format: timeFormat },
    service as never,
    {} as never,
    {} as never,
    {} as never
  )));
}

describe('hourly forecast headings name the month', () => {
  it.each([
    ['2026-04-03T11:00', '12h', '## Apr 3, 2026, 11:00 AM'],
    ['2026-04-03T23:00', '24h', '## Apr 3, 2026, 23:00'],
    ['2026-03-04T00:00', '12h', '## Mar 4, 2026, 12:00 AM'],
    ['2026-03-04T00:00', '24h', '## Mar 4, 2026, 00:00']
  ] as const)('%s on the %s clock', async (time, clock, expected) => {
    expect((await openMeteo(time, clock))[0]).toBe(expected);
    expect((await noaa(`${time}:00-07:00`, clock))[0]).toBe(expected);
  });
});
