/**
 * Contract: every get_historical_weather date refusal runs before the location is resolved.
 * The refusal cases use no fake timers (G133): future dates use year 2999. The control proves a handler that
 * refused everything could not pass (G10, G41).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const FUTURE_START = /^Start date \(2999-01-01\) cannot be in the future\. Current date is \d{4}-\d{2}-\d{2} \(UTC\)\.$/;
const FUTURE_END = /^End date \(2999-01-01\) cannot be in the future\. Current date is \d{4}-\d{2}-\d{2} \(UTC\)\.$/;

const CASES: Array<[string, string, string, string | RegExp]> = [
  ['format', 'March 7', '2024-03-08', 'Invalid start_date: "March 7" is not a valid date format; use YYYY-MM-DD (for example 2024-07-04).'],
  ['calendar', '2024-02-30', '2024-03-08', 'Invalid start_date: "2024-02-30" is not a valid YYYY-MM-DD calendar date.'],
  ['before 1940', '1939-12-31', '1940-01-02', 'Invalid start_date: "1939-12-31" is before 1940-01-01, the earliest date get_historical_weather covers.'],
  ['order', '2025-01-02', '2025-01-01', 'Invalid date range: start_date must be before or equal to end_date'],
  ['future start', '2999-01-01', '2999-01-02', FUTURE_START],
  ['future end', '2024-01-01', '2999-01-01', FUTURE_END],
  [
    'span',
    '2023-01-01',
    '2024-01-02',
    'Invalid date range: 2023-01-01 to 2024-01-02 is 367 days; get_historical_weather returns at most 366 days per call. Split the range into calls of a year or less.'
  ]
];

const makeSpies = () => ({
  noaa: { getHistoricalObservations: vi.fn() },
  openMeteo: { getHistoricalWeather: vi.fn(), getArchiveZone: vi.fn() },
  store: { get: vi.fn(), has: vi.fn(), load: vi.fn() }
});

const run = (spies: ReturnType<typeof makeSpies>, geocode: ReturnType<typeof vi.fn>, args: Record<string, unknown>) =>
  handleGetHistoricalWeather(
    args,
    spies.noaa as unknown as NOAAService,
    spies.openMeteo as unknown as OpenMeteoService,
    spies.store as unknown as LocationStore,
    { geocode } as unknown as GeocodingService
  );

const PARIS = [{ name: 'Paris', latitude: 48.8566, longitude: 2.3522, country_code: 'FR' }];

function expectNoLookup(spies: ReturnType<typeof makeSpies>, geocode: ReturnType<typeof vi.fn>): void {
  expect(geocode).not.toHaveBeenCalled();
  expect(spies.store.get).not.toHaveBeenCalled();
  expect(spies.store.has).not.toHaveBeenCalled();
  expect(spies.store.load).not.toHaveBeenCalled();
  expect(spies.noaa.getHistoricalObservations).not.toHaveBeenCalled();
  expect(spies.openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
}

describe('get_historical_weather: every date refusal precedes the location lookup', () => {
  // The resolver caches city lookups module-wide; a warm cache would hide a geocoder call.
  beforeEach(() => {
    clearCityGeocodeCache();
  });

  const expectRefusal = async (promise: Promise<unknown>, message: string | RegExp): Promise<void> => {
    if (typeof message === 'string') {
      await expect(promise).rejects.toThrow(new RegExp(`^${message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    } else {
      await expect(promise).rejects.toThrow(message);
    }
  };

  for (const [label, start, end, message] of CASES) {
    it(`${label}: refused with no lookup`, async () => {
      const spies = makeSpies();
      const geocode = vi.fn(async () => PARIS);
      await expectRefusal(run(spies, geocode, { city_name: 'Paris', start_date: start, end_date: end }), message);
      expectNoLookup(spies, geocode);
    });

    it(`${label}: a geocoder that would throw does not hide it`, async () => {
      const spies = makeSpies();
      const geocode = vi.fn(async () => {
        throw new Error('geocoder offline');
      });
      await expectRefusal(run(spies, geocode, { city_name: 'Paris', start_date: start, end_date: end }), message);
      expectNoLookup(spies, geocode);
    });
  }

  it('control: a 366-day range does reach the geocoder and the Open-Meteo archive', async () => {
    const spies = makeSpies();
    spies.openMeteo.getHistoricalWeather.mockRejectedValue(new Error('stop here'));
    const geocode = vi.fn(async () => PARIS);
    await run(spies, geocode, { city_name: 'Paris', start_date: '2024-01-01', end_date: '2024-12-31' }).catch(
      () => undefined
    );
    expect(geocode).toHaveBeenCalledTimes(1);
    expect(spies.openMeteo.getHistoricalWeather).toHaveBeenCalledTimes(1);
  });
});

// Two clocks (codex-M1): validationNow is read before the location resolves, routingNow after
// it. Only Date is faked: no timer is involved, and the geocoder stub moves the clock itself.
describe('get_historical_weather: routing reads its own clock after the location resolves', () => {
  const SEATTLE = [{ name: 'Seattle', latitude: 47.6062, longitude: -122.3321, country_code: 'US' }];
  // Midnight in Seattle (UTC-8): a date is a day of the place.
  const BEFORE_MIDNIGHT = new Date('2026-12-04T07:59:59.900Z');
  const AFTER_MIDNIGHT = new Date('2026-12-04T08:00:00.100Z');

  beforeEach(() => {
    clearCityGeocodeCache();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE_MIDNIGHT);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const crossMidnightGeocoder = () =>
    vi.fn(async () => {
      vi.setSystemTime(AFTER_MIDNIGHT);
      return SEATTLE;
    });

  it('provider choice: a start 7 days back is archival once geocoding crosses midnight', async () => {
    const spies = makeSpies();
    spies.openMeteo.getHistoricalWeather.mockRejectedValue(new Error('stop here'));
    spies.noaa.getHistoricalObservations.mockRejectedValue(new Error('stop here'));
    const geocode = crossMidnightGeocoder();
    await run(spies, geocode, { city_name: 'Seattle', start_date: '2026-11-27', end_date: '2026-12-03' }).catch(
      () => undefined
    );
    expect(geocode).toHaveBeenCalledTimes(1);
    expect(spies.openMeteo.getHistoricalWeather).toHaveBeenCalledTimes(1);
    expect(spies.noaa.getHistoricalObservations).not.toHaveBeenCalled();
  });

  it('NOAA end clamp: a same-day request ends at the end of the day, not at the entry instant', async () => {
    const spies = makeSpies();
    spies.noaa.getHistoricalObservations.mockResolvedValue({ features: [] });
    const geocode = crossMidnightGeocoder();
    await run(spies, geocode, { city_name: 'Seattle', start_date: '2026-12-03', end_date: '2026-12-03' });
    expect(spies.noaa.getHistoricalObservations).toHaveBeenCalledTimes(1);
    const end = spies.noaa.getHistoricalObservations.mock.calls[0][3] as Date;
    expect(end.toISOString()).toBe('2026-12-04T07:59:59.999Z');
  });
});
