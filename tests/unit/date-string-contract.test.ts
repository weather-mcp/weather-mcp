/**
 * Contract: get_historical_weather dates are YYYY-MM-DD calendar dates only.
 * A calendar check (UTC round-trip), never a parse by `new Date`, and no coercion.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { validateDateString } from '../../src/utils/validation.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const ACCEPTED = [
  '2024-02-29',
  '2024-07-04',
  '1940-01-01',
  '2000-02-29',
  '2024-12-31',
  '0099-01-01',
  '0100-01-01',
  '0999-12-31',
  '0001-01-01',
  '0000-01-01',
];

const REFUSED_FORMAT = [
  'March 7',
  '1',
  '12/25/2024',
  '2024-1-5',
  '2024-07-04T00:00:00Z',
  ' 2024-07-04',
  '2024-07-04 ',
  '2024-07-04\n',
  '',
];

const REFUSED_CALENDAR = [
  '2023-02-29',
  '2024-02-30',
  '2024-04-31',
  '1900-02-29',
  '2024-13-01',
  '2024-00-10',
  '2024-01-00',
];

const ZONES: Array<string | undefined> = [undefined, 'UTC', 'America/New_York', 'Pacific/Auckland'];

describe('validateDateString: calendar dates only', () => {
  const originalTz = process.env.TZ;

  afterEach(() => {
    if (originalTz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = originalTz;
    }
  });

  for (const zone of ZONES) {
    describe(`in zone ${zone ?? '(unchanged)'}`, () => {
      it('runs in the zone it names', () => {
        if (zone === undefined) return;
        process.env.TZ = zone;
        if (zone === 'America/New_York') {
          // Sentinel: a switch that silently failed would make these rows vacuous.
          expect(new Date('2024-03-05').getDate()).toBe(4);
        }
        if (zone === 'Pacific/Auckland') {
          expect(new Date('2024-03-05').getDate()).toBe(5);
          expect(new Date('2024-03-05T20:00:00Z').getDate()).toBe(6);
        }
      });

      for (const value of ACCEPTED) {
        it(`accepts ${value} unchanged`, () => {
          if (zone !== undefined) process.env.TZ = zone;
          expect(validateDateString(value, 'start_date')).toBe(value);
        });
      }

      for (const value of REFUSED_FORMAT) {
        it(`refuses ${JSON.stringify(value)} and names the form`, () => {
          if (zone !== undefined) process.env.TZ = zone;
          expect(() => validateDateString(value, 'start_date')).toThrow(
            /Invalid start_date: "[\s\S]*" is not a valid date format; use YYYY-MM-DD \(for example 2024-07-04\)\./
          );
        });
      }

      for (const value of REFUSED_CALENDAR) {
        it(`refuses ${JSON.stringify(value)} and names the calendar`, () => {
          if (zone !== undefined) process.env.TZ = zone;
          expect(() => validateDateString(value, 'start_date')).toThrow(
            /Invalid start_date: "[\s\S]*" is not a valid YYYY-MM-DD calendar date\./
          );
        });
      }
    });
  }

  it('keeps the non-string message', () => {
    expect(() => validateDateString(20240704, 'end_date')).toThrow(
      'Invalid end_date: must be a string, received number'
    );
    expect(() => validateDateString(undefined, 'end_date')).toThrow('received undefined');
  });
});

describe('get_historical_weather: a bad calendar date reaches no service', () => {
  it('rejects 2024-02-30 and makes no service call', async () => {
    const noaa = { getHistoricalObservations: vi.fn() };
    const openMeteo = { getHistoricalWeather: vi.fn() };
    const locationStore = {}; // coordinates only: never touched
    const geocoding = {};

    await expect(
      handleGetHistoricalWeather(
        { latitude: 51.5074, longitude: -0.1278, start_date: '2024-02-30', end_date: '2024-03-05' },
        noaa as unknown as NOAAService,
        openMeteo as unknown as OpenMeteoService,
        locationStore as unknown as LocationStore,
        geocoding as unknown as GeocodingService
      )
    ).rejects.toThrow(/is not a valid YYYY-MM-DD calendar date\./);

    expect(noaa.getHistoricalObservations).not.toHaveBeenCalled();
    expect(openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
  });
});

describe('get_historical_weather: a bad date is refused before any location lookup', () => {
  const makeSpies = () => {
    const noaa = { getHistoricalObservations: vi.fn() };
    const openMeteo = { getHistoricalWeather: vi.fn() };
    const store = { get: vi.fn(), has: vi.fn(), load: vi.fn() };
    return { noaa, openMeteo, store };
  };
  const run = (
    spies: ReturnType<typeof makeSpies>,
    geocode: ReturnType<typeof vi.fn>,
    args: Record<string, unknown>
  ) =>
    handleGetHistoricalWeather(
      args,
      spies.noaa as unknown as NOAAService,
      spies.openMeteo as unknown as OpenMeteoService,
      spies.store as unknown as LocationStore,
      { geocode } as unknown as GeocodingService
    );

  for (const field of ['start_date', 'end_date'] as const) {
    it(`city_name with a bad ${field} never geocodes`, async () => {
      const spies = makeSpies();
      const geocode = vi.fn(async () => [
        { name: 'Paris', latitude: 48.8566, longitude: 2.3522, country_code: 'FR' },
      ]);
      const args = { city_name: 'Paris', start_date: '2024-03-01', end_date: '2024-03-05', [field]: '2024-02-30' };
      await expect(run(spies, geocode, args)).rejects.toThrow(
        `Invalid ${field}: "2024-02-30" is not a valid YYYY-MM-DD calendar date.`
      );
      expect(geocode).not.toHaveBeenCalled();
      expect(spies.noaa.getHistoricalObservations).not.toHaveBeenCalled();
      expect(spies.openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
    });
  }

  it('a geocoder that would throw does not hide the date refusal', async () => {
    const spies = makeSpies();
    const geocode = vi.fn(async () => {
      throw new Error('geocoder offline');
    });
    await expect(
      run(spies, geocode, { city_name: 'Paris', start_date: '2024-02-30', end_date: '2024-03-05' })
    ).rejects.toThrow(/Invalid start_date: "2024-02-30" is not a valid YYYY-MM-DD calendar date/);
    expect(geocode).not.toHaveBeenCalled();
  });
});
