/**
 * Present coordinates must be a finite number pair, in both resolvers
 * (design contract 4 and 6, plan-input-contracts-source-date T4).
 *
 * A server default is configured for the whole file (the review's Christchurch
 * reproduction), so a malformed pair that fell through would answer for it.
 * The store and every weather service are recording fakes whose every method
 * throws, and the geocoder is a spy that answers, so a refusal that ran after
 * the store read or the geocode would show up in the records. Every absent
 * field is absent by literal (G95): no helper supplies a default.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  resolveLocation,
  resolveLocationAsync,
  clearCityGeocodeCache,
  type LocationInput
} from '../../src/utils/locationResolver.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import {
  validateSource,
  validateDateString,
  FORECAST_SOURCES
} from '../../src/utils/validation.js';
import { errorTextForCaller } from '../../src/errors/ApiError.js';
import { runWithCallerAudience } from '../../src/utils/callerAudience.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AcisService } from '../../src/services/acis.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { SpcService } from '../../src/services/spc.js';
import type { CpcService } from '../../src/services/cpc.js';

const ENV_KEY = 'WEATHER_DEFAULT_LOCATION';
const DEFAULT_PAIR = '-43.53,172.63';

/**
 * A fake whose every method records its call and throws. Property reads are
 * not recorded; calls are.
 */
function recordingFake<T>(name: string, calls: string[]): T {
  return new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then' || typeof prop === 'symbol') {
        return undefined;
      }
      return () => {
        calls.push(`${name}.${String(prop)}`);
        throw new Error(`${name}.${String(prop)} must not be called`);
      };
    }
  }) as T;
}

let savedEnv: string | undefined;
let calls: string[];
let geocode: ReturnType<typeof vi.fn>;
let geocoding: GeocodingService;
let store: LocationStore;

beforeEach(() => {
  savedEnv = process.env[ENV_KEY];
  process.env[ENV_KEY] = DEFAULT_PAIR;
  clearCityGeocodeCache();
  calls = [];
  // A geocoder that answers, so a check moved below the lookup would resolve
  // rather than fail on "no match".
  geocode = vi.fn(async () => [
    { latitude: 48.8566, longitude: 2.3522, display_name: 'Paris, France', country_code: 'fr' }
  ]);
  geocoding = { geocode } as unknown as GeocodingService;
  store = recordingFake<LocationStore>('store', calls);
});

afterEach(() => {
  if (savedEnv === undefined) {
    delete process.env[ENV_KEY];
  } else {
    process.env[ENV_KEY] = savedEnv;
  }
});

function asInput(args: Record<string, unknown>): LocationInput {
  return args as unknown as LocationInput;
}

async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a rejection');
}

function throwOf(fn: () => unknown): Error {
  try {
    fn();
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a throw');
}

/** Each malformed input and the exact message it must get (a pattern for the validators' own messages). */
const REFUSED: ReadonlyArray<readonly [string, Record<string, unknown>, string | RegExp]> = [
  [
    'string pair',
    { latitude: '47.6', longitude: '-122.3' },
    'Invalid coordinates: latitude and longitude must both be numbers (received latitude: string, longitude: string).'
  ],
  [
    'latitude alone',
    { latitude: 47.6 },
    'Invalid coordinates: latitude and longitude must both be numbers (received latitude: number, longitude: missing).'
  ],
  [
    'longitude 0 alone',
    { longitude: 0 },
    'Invalid coordinates: latitude and longitude must both be numbers (received latitude: missing, longitude: number).'
  ],
  ['NaN latitude', { latitude: NaN, longitude: 1 }, /^Invalid latitude: must be a finite number/],
  ['Infinity longitude', { latitude: 47.6, longitude: Infinity }, /^Invalid longitude: must be a finite number/],
  ['out-of-range latitude', { latitude: 91, longitude: 1 }, /^Invalid latitude: 91\. Must be between/],
  [
    'null longitude',
    { latitude: 47.6, longitude: null },
    'Invalid coordinates: latitude and longitude must both be numbers (received latitude: number, longitude: missing).'
  ],
  [
    'null latitude',
    { latitude: null, longitude: 1 },
    'Invalid coordinates: latitude and longitude must both be numbers (received latitude: missing, longitude: number).'
  ],
  [
    'empty-string pair',
    { latitude: '', longitude: '' },
    'Invalid coordinates: latitude and longitude must both be numbers (received latitude: string, longitude: string).'
  ],
  [
    'object and boolean',
    { latitude: { lat: 1 }, longitude: true },
    'Invalid coordinates: latitude and longitude must both be numbers (received latitude: object, longitude: boolean).'
  ],
  [
    'latitude with a location_name',
    { latitude: 47.6, location_name: 'home' },
    'Invalid coordinates: latitude and longitude must both be numbers (received latitude: number, longitude: missing).'
  ],
  [
    'longitude with a city_name',
    { longitude: 1, city_name: 'Paris' },
    'Invalid coordinates: latitude and longitude must both be numbers (received latitude: missing, longitude: number).'
  ],
  [
    'string pair with a city_name',
    { latitude: '47.6', longitude: '-122.3', city_name: 'Paris' },
    'Invalid coordinates: latitude and longitude must both be numbers (received latitude: string, longitude: string).'
  ]
];

describe('resolveLocationAsync: a present coordinate must be part of a valid number pair', () => {
  it.each(REFUSED)('refuses %s before any store read or geocode', async (_label, args, expected) => {
    const error = await rejectionOf(resolveLocationAsync(asInput(args), store, geocoding));
    expect(error).toBeInstanceOf(Error);
    if (typeof expected === 'string') {
      expect(error.message).toBe(expected);
    } else {
      expect(error.message).toMatch(expected);
    }
    expect(calls).toEqual([]);
    expect(geocode).not.toHaveBeenCalled();
  });

  it('never echoes a coordinate value in the type refusal', async () => {
    const error = await rejectionOf(
      resolveLocationAsync(asInput({ latitude: '47.6062', longitude: '-122.3321' }), store, geocoding)
    );
    expect(error.message).not.toContain('47.6062');
    expect(error.message).not.toContain('122.3321');
  });

  it('treats a null pair as absent: the server default answers', async () => {
    const resolved = await resolveLocationAsync(
      asInput({ latitude: null, longitude: null }),
      store,
      geocoding
    );
    expect(resolved).toEqual({ latitude: -43.53, longitude: 172.63, source: 'default' });
    expect(calls).toEqual([]);
    expect(geocode).not.toHaveBeenCalled();
  });

  it('treats a null pair as absent beside a city_name: the city answers', async () => {
    const resolved = await resolveLocationAsync(
      asInput({ latitude: null, longitude: null, city_name: 'Paris' }),
      store,
      geocoding
    );
    expect(resolved.source).toBe('geocoded');
    expect(resolved.latitude).toBe(48.8566);
    expect(geocode).toHaveBeenCalledTimes(1);
  });

  it('accepts (0, 0) as coordinates, not as absent', async () => {
    const resolved = await resolveLocationAsync({ latitude: 0, longitude: 0 }, store, geocoding);
    expect(resolved).toEqual({ latitude: 0, longitude: 0, source: 'coordinates' });
    expect(calls).toEqual([]);
    expect(geocode).not.toHaveBeenCalled();
  });

  it('lets a valid pair win over a location_name, with no store read', async () => {
    const resolved = await resolveLocationAsync(
      { latitude: 47.6, longitude: -122.3, location_name: 'home' },
      store,
      geocoding
    );
    expect(resolved).toEqual({ latitude: 47.6, longitude: -122.3, source: 'coordinates' });
    expect(calls).toEqual([]);
    expect(geocode).not.toHaveBeenCalled();
  });
});

describe('resolveLocation (sync): the coordinate branch gets the coordinate message', () => {
  it.each(REFUSED.filter(([, args]) => args.location_name === undefined))(
    'refuses %s',
    (_label, args, expected) => {
      const error = throwOf(() => resolveLocation(asInput(args), store));
      if (typeof expected === 'string') {
        expect(error.message).toBe(expected);
      } else {
        expect(error.message).toMatch(expected);
      }
      expect(calls).toEqual([]);
    }
  );

  it('keeps location_name first: a saved alias answers beside a malformed coordinate', () => {
    const reads: string[] = [];
    const savedStore = {
      get(alias: string) {
        reads.push(alias);
        return alias === 'home'
          ? { name: 'Home', latitude: 10, longitude: 20, country_code: 'US' }
          : undefined;
      },
      getAll() {
        return {};
      }
    } as unknown as LocationStore;
    const resolved = resolveLocation(asInput({ location_name: 'home', latitude: '47.6' }), savedStore);
    expect(resolved.source).toBe('saved_location');
    expect(resolved.latitude).toBe(10);
    expect(reads).toEqual(['home']);
  });

  it('keeps the generic message when nothing is present', () => {
    const error = throwOf(() => resolveLocation(asInput({ latitude: null, longitude: null }), store));
    expect(error.message.startsWith('Either location_name OR (latitude + longitude) must be provided.')).toBe(true);
  });

  it('accepts (0, 0)', () => {
    expect(resolveLocation({ latitude: 0, longitude: 0 }, store)).toEqual({
      latitude: 0,
      longitude: 0,
      source: 'coordinates'
    });
  });
});

describe('get_forecast: a string pair with a default configured is refused (G19)', () => {
  it('rejects with the coordinate message and makes no service call', async () => {
    const error = await rejectionOf(
      handleGetForecast(
        { latitude: '47.6', longitude: '-122.3' },
        recordingFake<NOAAService>('noaa', calls),
        recordingFake<OpenMeteoService>('openMeteo', calls),
        store,
        geocoding,
        recordingFake<NCEIService>('ncei', calls),
        recordingFake<AcisService>('acis', calls),
        true,
        recordingFake<MetnoService>('metno', calls),
        recordingFake<SpcService>('spc', calls),
        true,
        recordingFake<CpcService>('cpc', calls)
      )
    );
    expect(error.message).toBe(
      'Invalid coordinates: latitude and longitude must both be numbers (received latitude: string, longitude: string).'
    );
    expect(calls).toEqual([]);
    expect(geocode).not.toHaveBeenCalled();
  });
});

describe('the three input-contract messages pass errorTextForCaller unchanged for a remote caller (contract 6)', () => {
  it('coordinate, source and date messages', async () => {
    const coordinate = await rejectionOf(
      resolveLocationAsync(asInput({ latitude: '47.6' }), store, geocoding)
    );
    const source = throwOf(() => validateSource('nooa', FORECAST_SOURCES, 'get_forecast'));
    const date = throwOf(() => validateDateString('2024-02-30', 'start_date'));

    for (const error of [coordinate, source, date]) {
      expect(runWithCallerAudience(true, () => errorTextForCaller(error))).toBe(error.message);
    }
    expect(coordinate.message).toMatch(/^Invalid coordinates: /);
    expect(source.message).toMatch(/^Invalid source "nooa"\. /);
    expect(date.message).toMatch(/^Invalid start_date: "2024-02-30" /);
  });
});
