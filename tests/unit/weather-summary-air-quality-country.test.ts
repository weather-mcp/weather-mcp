/**
 * The summary hands the air-quality section the resolved location's own country
 * (eighth positional argument) and nothing in the three slots before it.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const airQualityMock = vi.fn();

const alertsMock = vi.fn();

vi.mock('../../src/handlers/airQualityHandler.js', () => ({
  handleGetAirQuality: (...args: unknown[]) => airQualityMock(...args),
}));
vi.mock('../../src/handlers/alertsHandler.js', () => ({
  handleGetAlerts: (...args: unknown[]) => alertsMock(...args),
}));
vi.mock('../../src/handlers/criticalAlertBanner.js', () => ({
  resolveCriticalAlertBanner: async () => '',
}));

import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NominatimService } from '../../src/services/nominatim.js';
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
    alertsMock.mockReset();
    alertsMock.mockResolvedValue({ content: [{ type: 'text', text: 'alerts' }] });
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

  it('passes undefined for raw in-overlap coordinates, even when the alerts lookup learns "ca"', async () => {
    const nominatim = { reverseCountry: vi.fn(async () => 'ca') };
    await handleGetWeatherSummary(
      { include: ['alerts', 'air_quality'], latitude: 49.28, longitude: -123.12 },
      {} as unknown as NOAAService,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      store,
      geocoding,
      undefined,
      undefined,
      nominatim as unknown as NominatimService,
      undefined,
      undefined,
      undefined,
      true
    );
    // The alerts section ran with the shared lookup, and its answer reached the alerts slot only.
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(alertsMock.mock.calls[0][10]).toBe('ca');
    const call = airQualityMock.mock.calls[0];
    expect(call[6]).toBeUndefined();
    expect(call[7]).toBeUndefined();
  });

  it('leaves the sub-call argument keys unchanged', async () => {
    await summary({ location_name: 'north' });
    const keys = Object.keys(airQualityMock.mock.calls[0][0] as object).sort();
    expect(keys).toEqual(['detail', 'latitude', 'longitude']);
  });
});
