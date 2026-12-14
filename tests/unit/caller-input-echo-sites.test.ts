/**
 * Location, alias and include refusals use the same bounded single-line echo
 * (plan-input-echo-sanitiser T4, decision 5 and amendments A1, A7).
 *
 * Each row drives the real function, then reads the text through the real `formatErrorForUser`.
 * A value holding a network code name is quoted verbatim, a long value is bounded, a line break is
 * escaped. The plain-Error controls show the rewrite still applies elsewhere (G41).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const subMock = vi.fn();
vi.mock('../../src/handlers/currentConditionsHandler.js', () => ({
  handleGetCurrentConditions: (...a: unknown[]) => subMock(...a),
}));
vi.mock('../../src/handlers/forecastHandler.js', () => ({
  handleGetForecast: (...a: unknown[]) => subMock(...a),
}));
vi.mock('../../src/handlers/alertsHandler.js', () => ({
  handleGetAlerts: (...a: unknown[]) => subMock(...a),
}));
vi.mock('../../src/handlers/airQualityHandler.js', () => ({
  handleGetAirQuality: (...a: unknown[]) => subMock(...a),
}));
vi.mock('../../src/handlers/lightningHandler.js', () => ({
  handleGetLightningActivity: (...a: unknown[]) => subMock(...a),
}));

import type { AxiosInstance } from 'axios';
import { CallerInputError, formatErrorForUser } from '../../src/errors/ApiError.js';
import { resolveLocationAsync, clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { handleGetSavedLocation, handleRemoveSavedLocation } from '../../src/handlers/savedLocationsHandler.js';
import { GeocodingService, GeocodingNotFoundError } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';

const ELLIPSIS = '…';

async function caught(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected a throw');
}

function fakeStore(): LocationStore {
  return {
    get: () => undefined,
    getAll: () => ({}),
    remove: () => false,
    removeAndCount: () => undefined,
    count: () => 0,
  } as unknown as LocationStore;
}

const emptyGeocoder = { geocode: async () => [] } as unknown as GeocodingService;

beforeEach(() => {
  clearCityGeocodeCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('saved-location not-found (resolver)', () => {
  it('quotes a code name verbatim and is a CallerInputError', async () => {
    const err = await caught(resolveLocationAsync({ location_name: 'ETIMEDOUT' }, fakeStore(), emptyGeocoder));
    expect(err).toBeInstanceOf(CallerInputError);
    expect(formatErrorForUser(err)).toMatch(/^Error: Saved location "etimedout" not found\./);
  });

  it('control: a plain Error holding the code name is still rewritten', () => {
    expect(formatErrorForUser(new Error('ETIMEDOUT'))).not.toContain('ETIMEDOUT');
  });

  it('bounds a 5,000-character name', async () => {
    const err = await caught(resolveLocationAsync({ location_name: 'x'.repeat(5000) }, fakeStore(), emptyGeocoder));
    const text = formatErrorForUser(err);
    expect(text).toContain(`"${'x'.repeat(64)}${ELLIPSIS}"`);
    expect(text.length).toBeLessThan(1024);
  });

  it('escapes an inner line break and keeps the first line intact', async () => {
    const err = await caught(resolveLocationAsync({ location_name: 'a\nb' }, fakeStore(), emptyGeocoder));
    const text = formatErrorForUser(err);
    expect(text.split('\n')[0]).toBe('Error: Saved location "a\\nb" not found.');
  });
});

describe('city not-found', () => {
  it('defensive empty-list branch: quotes a code name verbatim', async () => {
    const err = await caught(resolveLocationAsync({ city_name: 'ETIMEDOUT' }, fakeStore(), emptyGeocoder));
    expect(err).toBeInstanceOf(CallerInputError);
    expect(formatErrorForUser(err)).toMatch(/^Error: Could not find a location matching "ETIMEDOUT"\./);
  });

  it('A1: a geocoder throwing the real GeocodingNotFoundError renders the name verbatim', async () => {
    const real = new GeocodingNotFoundError('No locations found matching "ETIMEDOUT".\n\nTried 3 provider(s): x');
    const geocoder = { geocode: async () => { throw real; } } as unknown as GeocodingService;
    const err = await caught(resolveLocationAsync({ city_name: 'ETIMEDOUT' }, fakeStore(), geocoder));
    expect(err).toBeInstanceOf(CallerInputError);
    expect(err.name).toBe('GeocodingNotFoundError');
    expect(formatErrorForUser(err)).toMatch(/^Error: No locations found matching "ETIMEDOUT"\./);
  });

  it('A1: the real service bounds and escapes its query echo', async () => {
    const svc = new GeocodingService();
    const providers = svc as unknown as Record<string, { client: AxiosInstance; spacer?: { reserve: () => Promise<void> } }>;
    for (const k of ['census', 'nominatim'] as const) {
      vi.spyOn(providers[k].spacer as { reserve: () => Promise<void> }, 'reserve').mockResolvedValue();
    }
    const empty: Record<string, unknown> = {
      census: { result: { addressMatches: [] } },
      nominatim: [],
      openmeteo: {},
    };
    for (const k of ['census', 'nominatim', 'openmeteo']) {
      vi.spyOn(providers[k].client, 'get').mockImplementation((() => Promise.resolve({ data: empty[k] })) as never);
    }
    const err = await caught(svc.geocode('ETIMEDOUT\n' + 'y'.repeat(100), 1));
    expect(err).toBeInstanceOf(GeocodingNotFoundError);
    expect(err).toBeInstanceOf(CallerInputError);
    const text = formatErrorForUser(err);
    expect(text.split('\n')[0]).toBe(`Error: No locations found matching "ETIMEDOUT\\n${'y'.repeat(54)}${ELLIPSIS}".`);
  });

  it('bounds a 5,000-character city name on the defensive branch', async () => {
    const err = await caught(resolveLocationAsync({ city_name: 'x'.repeat(5000) }, fakeStore(), emptyGeocoder));
    const text = formatErrorForUser(err);
    expect(text).toContain(`"${'x'.repeat(64)}${ELLIPSIS}"`);
    expect(text.length).toBeLessThan(1024);
  });

  it('escapes an inner line break on the defensive branch', async () => {
    const err = await caught(resolveLocationAsync({ city_name: 'a\nb' }, fakeStore(), emptyGeocoder));
    expect(formatErrorForUser(err).split('\n')[0]).toBe('Error: Could not find a location matching "a\\nb".');
  });
});

describe('get / remove saved location not-found', () => {
  it.each([
    ['get', handleGetSavedLocation],
    ['remove', handleRemoveSavedLocation],
  ] as const)('%s: code name quoted, CallerInputError', async (_n, fn) => {
    const err = await caught(fn({ alias: 'ETIMEDOUT' }, fakeStore()));
    expect(err).toBeInstanceOf(CallerInputError);
    expect(formatErrorForUser(err)).toMatch(/^Error: Location "etimedout" not found\./);
  });

  it.each([
    ['get', handleGetSavedLocation],
    ['remove', handleRemoveSavedLocation],
  ] as const)('%s: bounds a 5,000-character alias and escapes a line break', async (_n, fn) => {
    const long = formatErrorForUser(await caught(fn({ alias: 'x'.repeat(5000) }, fakeStore())));
    expect(long).toContain(`"${'x'.repeat(64)}${ELLIPSIS}"`);
    expect(long.length).toBeLessThan(1024);
    const brk = formatErrorForUser(await caught(fn({ alias: 'a\nb' }, fakeStore())));
    expect(brk.split('\n')[0]).toBe('Error: Location "a\\nb" not found.');
  });
});

describe('summary include entry (Seattle coordinates, A7)', () => {
  const services = {
    noaa: {} as unknown as NOAAService,
    openMeteo: {} as unknown as OpenMeteoService,
    ncei: {} as unknown as NCEIService,
    store: {} as unknown as LocationStore,
    geocoding: {} as unknown as GeocodingService,
  };
  const call = (include: unknown) =>
    handleGetWeatherSummary(
      { latitude: 47.6062, longitude: -122.3321, include },
      services.noaa, services.openMeteo, services.ncei, services.store, services.geocoding
    );

  it('an object with a null toString is "[object]", a CallerInputError, not a TypeError', async () => {
    const err = await caught(call([{ toString: null }]));
    expect(err).toBeInstanceOf(CallerInputError);
    expect(err).not.toBeInstanceOf(TypeError);
    expect(err.message).toContain('Invalid include entry "[object]".');
  });

  it('a function is "[function]"', async () => {
    const err = await caught(call([() => 1]));
    expect(err).toBeInstanceOf(CallerInputError);
    expect(err.message).toContain('Invalid include entry "[function]".');
  });

  it('a code name string is quoted verbatim through formatErrorForUser', async () => {
    const err = await caught(call(['ETIMEDOUT']));
    expect(formatErrorForUser(err)).toMatch(/^Error: Invalid include entry "ETIMEDOUT"\. Valid sections:/);
  });

  it('control: an ordinary bad string keeps the old text', async () => {
    const err = await caught(call(['bogus']));
    expect(err.message).toBe(
      'Invalid include entry "bogus". Valid sections: current, forecast, alerts, air_quality, lightning.'
    );
  });

  it('null and number render by kind', async () => {
    expect((await caught(call([null]))).message).toContain('"null"');
    expect((await caught(call([7]))).message).toContain('"7"');
  });
});
