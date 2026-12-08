/**
 * The summary hands the air-quality section the resolved location's own country
 * (eighth positional argument) and nothing in the three slots before it.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const airQualityMock = vi.fn();

vi.mock('../../src/handlers/airQualityHandler.js', () => ({
  handleGetAirQuality: (...args: unknown[]) => airQualityMock(...args),
}));

import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const savedCanada = {
  name: 'Toronto, Ontario, Canada',
  latitude: 43.65,
  longitude: -79.38,
  timezone: 'America/Toronto',
  country_code: 'CA',
  saved_at: '2025-01-01T00:00:00.000Z',
  updated_at: '2025-01-01T00:00:00.000Z',
};

const store = {
  get: vi.fn((alias: string) => (alias === 'north' ? savedCanada : undefined)),
} as unknown as LocationStore;
const geocoding = {} as unknown as GeocodingService;

function summary(args: Record<string, unknown>) {
  return handleGetWeatherSummary(
    { include: ['air_quality'], ...args },
    {} as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    store,
    geocoding
  );
}

describe('get_weather_summary air-quality country', () => {
  beforeEach(() => {
    airQualityMock.mockReset();
    airQualityMock.mockResolvedValue({ content: [{ type: 'text', text: 'aq' }] });
  });

  it('passes a saved location country_code as the eighth argument', async () => {
    await summary({ location_name: 'north' });
    expect(airQualityMock).toHaveBeenCalledTimes(1);
    const call = airQualityMock.mock.calls[0];
    expect(call[7]).toBe('CA');
    expect(call[4]).toBeUndefined();
    expect(call[5]).toBeUndefined();
    expect(call[6]).toBeUndefined();
  });

  it('passes undefined for raw coordinates, and no Nominatim service', async () => {
    await summary({ latitude: 49.28, longitude: -123.12 });
    const call = airQualityMock.mock.calls[0];
    expect(call[6]).toBeUndefined();
    expect(call[7]).toBeUndefined();
  });

  it('leaves the sub-call argument keys unchanged', async () => {
    await summary({ location_name: 'north' });
    const keys = Object.keys(airQualityMock.mock.calls[0][0] as object).sort();
    expect(keys).not.toContain('location_name');
    expect(keys).not.toContain('city_name');
    expect(keys).not.toContain('country_code');
    expect(keys).toContain('latitude');
    expect(keys).toContain('longitude');
  });
});
