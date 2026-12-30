/** Open-Meteo's `pressure_msl` is the pressure at sea level, and the line says so. The number is the one it sends. */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { textOf } from '../helpers/toolResult.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-15T18:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

async function pressureLines(args: Record<string, unknown>): Promise<string[]> {
  const openMeteo = {
    getHistoricalWeather: vi.fn().mockResolvedValue({
      latitude: 51.5, longitude: -0.13, utc_offset_seconds: 0, timezone: 'Europe/London', elevation: 11,
      hourly: { time: ['2020-01-01T00:00', '2020-01-01T01:00'], temperature_2m: [2, 2], pressure_msl: [1012, null] }
    }),
    getWeatherDescription: vi.fn(() => 'TESTWX')
  };
  const text = textOf(await handleGetHistoricalWeather(
    { latitude: 51.5074, longitude: -0.1278, start_date: '2020-01-01', end_date: '2020-01-01', ...args },
    {} as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  ));
  return text.split('\n').filter(line => line.includes('Pressure'));
}

describe('the pressure of an archive hour', () => {
  it.each([['metric', '1012 hPa'], ['imperial', '29.88 inHg']])('is named as sea-level pressure (%s)', async (units, shown) => {
    expect(await pressureLines({ units })).toEqual([`- **Pressure:** ${shown} (sea level)`]);
  });
});
