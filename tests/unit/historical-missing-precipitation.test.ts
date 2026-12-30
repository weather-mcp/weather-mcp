/** An hour with no precipitation value has no line, as a dry hour has none; the header says how many there are. */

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

async function render(precipitation: (number | null)[], limit?: number): Promise<string> {
  const openMeteo = {
    getHistoricalWeather: vi.fn().mockResolvedValue({
      latitude: 51.5, longitude: -0.13, utc_offset_seconds: 0, timezone: 'Europe/London', elevation: 11,
      hourly: {
        time: ['2020-01-01T00:00', '2020-01-01T01:00', '2020-01-01T02:00', '2020-01-01T03:00'],
        temperature_2m: [2, 2, 2, 2],
        precipitation,
      },
    }),
    getWeatherDescription: vi.fn(() => 'TESTWX'),
  };
  return textOf(await handleGetHistoricalWeather(
    { latitude: 51.5074, longitude: -0.1278, start_date: '2020-01-01', end_date: '2020-01-01', ...(limit ? { limit } : {}) },
    {} as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  ));
}

describe('hourly past weather with missing precipitation', () => {
  it('counts the hours without a value among those shown', async () => {
    const line = '- **Precipitation not known:** no value for 2 of the 4 hours shown. An hour with no precipitation line is dry only if it has a value.\n';
    expect(await render([0, null, 0.1, null])).toContain(line);
    expect(await render([0, 0.1])).toContain(line);
  });

  it('says nothing when every shown hour has one, a 0 included', async () => {
    expect(await render([0, 0, 0.1, 0])).not.toContain('not known');
    expect(await render([0, 0, 0.1, null], 3)).not.toContain('not known');
  });
});
