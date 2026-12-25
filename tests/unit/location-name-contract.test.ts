/**
 * A present location_name or city_name must be a string, in both resolvers.
 *
 * The caller asked about a place, so a name of another type must never be
 * skipped and answered for the next input or the server default. The store's
 * every method records and throws, and the geocoder answers, so a check that
 * ran too late, or not at all, shows up in the records. Every absent field is
 * written as a literal: no helper supplies one.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The texts here name the saved-location tools, which the default tool list does not have.
vi.hoisted(() => { process.env.ENABLED_TOOLS = 'full'; });

import {
  resolveLocation,
  resolveLocationAsync,
  clearCityGeocodeCache,
  type LocationInput
} from '../../src/utils/locationResolver.js';
import { errorTextForCaller } from '../../src/errors/ApiError.js';
import { runWithCallerAudience } from '../../src/utils/callerAudience.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const ENV_KEY = 'WEATHER_DEFAULT_LOCATION';
const DEFAULT_PAIR = '-43.53,172.63';
const DEFAULT_ANSWER = { latitude: -43.53, longitude: 172.63, source: 'default' };
const PARIS_ANSWER = {
  latitude: 48.8566,
  longitude: 2.3522,
  source: 'geocoded',
  location_name: 'Paris, France',
  country_code: 'fr'
};
const HOME_ANSWER = {
  latitude: 10,
  longitude: 20,
  source: 'saved_location',
  location_name: 'home',
  country_code: 'US'
};
const PAIR_ANSWER = { latitude: 47.6, longitude: -122.3, source: 'coordinates' };

const NOTHING_GIVEN =
  'Provide one of: coordinates (latitude + longitude), a saved location_name, or a city_name.\n\n' +
  'Examples:\n' +
  '  - Using coordinates: latitude=47.6062, longitude=-122.3321\n' +
  '  - Using saved location: location_name="home"\n' +
  '  - Using a city name: city_name="Paris, France"\n\n' +
  'Use save_location to save frequently used locations. The server operator can ' +
  'also set the WEATHER_DEFAULT_LOCATION environment variable to supply a ' +
  'fallback location for calls like this one.';

/** A store whose every method records its call and throws. */
function refusingStore(calls: string[]): LocationStore {
  return new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then' || typeof prop === 'symbol') {
        return undefined;
      }
      return () => {
        calls.push(String(prop));
        throw new Error(`store.${String(prop)} must not be called`);
      };
    }
  }) as LocationStore;
}

/** A store that holds one place, `home`, and records the aliases read. */
function homeStore(reads: string[]): LocationStore {
  return {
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
  geocode = vi.fn(async () => [
    { latitude: 48.8566, longitude: 2.3522, display_name: 'Paris, France', country_code: 'fr' }
  ]);
  geocoding = { geocode } as unknown as GeocodingService;
  store = refusingStore(calls);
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

function expectNoLookup(): void {
  expect(calls).toEqual([]);
  expect(geocode).not.toHaveBeenCalled();
}

/** Each wrong-typed name, and the type that the refusal gives for it. */
const BAD_NAMES: ReadonlyArray<readonly [string, unknown, string]> = [
  ['an object', { name: 'Seattle' }, 'object'],
  ['an array', ['home'], 'object'],
  ['42', 42, 'number'],
  ['0', 0, 'number'],
  ['NaN', NaN, 'number'],
  ['true', true, 'boolean'],
  ['false', false, 'boolean']
];

const DEFAULTS: ReadonlyArray<readonly [string, string | undefined]> = [
  ['with a default set', DEFAULT_PAIR],
  ['with no default', undefined]
];

describe.each(DEFAULTS)('resolveLocationAsync %s', (_label, defaultLocation) => {
  beforeEach(() => {
    if (defaultLocation === undefined) {
      delete process.env[ENV_KEY];
    }
  });

  it.each(BAD_NAMES)('refuses a location_name of %s', async (_name, value, type) => {
    const error = await rejectionOf(
      resolveLocationAsync(asInput({ location_name: value }), store, geocoding)
    );
    expect(error.message).toBe(`location_name must be a string (received: ${type}).`);
    expectNoLookup();
  });

  it.each(BAD_NAMES)('refuses a city_name of %s', async (_name, value, type) => {
    const error = await rejectionOf(
      resolveLocationAsync(asInput({ city_name: value }), store, geocoding)
    );
    expect(error.message).toBe(`city_name must be a string (received: ${type}).`);
    expectNoLookup();
  });

  it.each([
    ['location_name', { location_name: '   ' }],
    ['city_name', { city_name: '   ' }]
  ])('refuses a %s of spaces as empty, not as absent', async (field, args) => {
    const error = await rejectionOf(resolveLocationAsync(args, store, geocoding));
    expect(error.message).toBe(`${field} cannot be empty`);
    expectNoLookup();
  });
});

describe('the refusal names the type and never the value', () => {
  it.each([
    ['location_name', { location_name: { name: 'SECRET-PLACE' } }, 'object'],
    ['location_name', { location_name: ['SECRET-PLACE'] }, 'object'],
    ['location_name', { location_name: 987654 }, 'number'],
    ['city_name', { city_name: { name: 'SECRET-PLACE' } }, 'object'],
    ['city_name', { city_name: ['SECRET-PLACE'] }, 'object'],
    ['city_name', { city_name: 987654 }, 'number']
  ])('%s: %j', async (field, args, type) => {
    const error = await rejectionOf(resolveLocationAsync(asInput(args), store, geocoding));
    expect(error.message).toBe(`${field} must be a string (received: ${type}).`);
    expect(error.message).not.toContain('SECRET-PLACE');
    expect(error.message).not.toContain('987654');
  });
});

describe('an input is read only when the ones before it are absent', () => {
  it.each([
    ['location_name', { latitude: 47.6, longitude: -122.3, location_name: { name: 'x' } }],
    ['city_name', { latitude: 47.6, longitude: -122.3, city_name: false }],
    ['location_name and city_name', { latitude: 47.6, longitude: -122.3, location_name: 0, city_name: ['x'] }]
  ])('valid coordinates answer beside a bad %s', async (_label, args) => {
    const resolved = await resolveLocationAsync(asInput(args), store, geocoding);
    expect(resolved).toEqual(PAIR_ANSWER);
    expectNoLookup();
  });

  /** Arguments that record each read of a name. */
  function countingInput(
    pair: { latitude?: number; longitude?: number },
    names: { location_name: unknown; city_name: unknown },
    reads: string[]
  ): LocationInput {
    return asInput({
      latitude: pair.latitude,
      longitude: pair.longitude,
      get location_name() {
        reads.push('location_name');
        return names.location_name;
      },
      get city_name() {
        reads.push('city_name');
        return names.city_name;
      }
    });
  }

  it('valid coordinates leave both names unread', async () => {
    const reads: string[] = [];
    const input = countingInput(
      { latitude: 47.6, longitude: -122.3 },
      { location_name: 'home', city_name: 'Paris' },
      reads
    );
    expect(await resolveLocationAsync(input, store, geocoding)).toEqual(PAIR_ANSWER);
    expect(reads).toEqual([]);
    expectNoLookup();
  });

  it('a saved location_name leaves city_name unread', async () => {
    const reads: string[] = [];
    const aliases: string[] = [];
    const input = countingInput(
      { latitude: undefined, longitude: undefined },
      { location_name: 'home', city_name: 'Paris' },
      reads
    );
    expect(await resolveLocationAsync(input, homeStore(aliases), geocoding)).toEqual(HOME_ANSWER);
    // The recorder works: location_name was read. city_name was not.
    expect(new Set(reads)).toEqual(new Set(['location_name']));
    expect(aliases).toEqual(['home']);
    expect(geocode).not.toHaveBeenCalled();
  });

  it.each(BAD_NAMES)('a location_name of %s is refused beside a good city_name', async (_name, value, type) => {
    const error = await rejectionOf(
      resolveLocationAsync(asInput({ location_name: value, city_name: 'Paris' }), store, geocoding)
    );
    expect(error.message).toBe(`location_name must be a string (received: ${type}).`);
    expectNoLookup();
  });

  it.each(BAD_NAMES)('a saved location_name answers beside a city_name of %s', async (_name, value) => {
    const aliases: string[] = [];
    const resolved = await resolveLocationAsync(
      asInput({ location_name: 'home', city_name: value }),
      homeStore(aliases),
      geocoding
    );
    expect(resolved).toEqual(HOME_ANSWER);
    expect(aliases).toEqual(['home']);
    expect(geocode).not.toHaveBeenCalled();
  });

  it('two bad names: location_name is the one refused', async () => {
    const error = await rejectionOf(
      resolveLocationAsync(asInput({ location_name: 42, city_name: true }), store, geocoding)
    );
    expect(error.message).toBe('location_name must be a string (received: number).');
    expectNoLookup();
  });
});

describe('undefined, null and an empty string are absent names', () => {
  const ABSENT: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ['location_name undefined', { location_name: undefined }],
    ['location_name null', { location_name: null }],
    ['location_name empty', { location_name: '' }],
    ['city_name undefined', { city_name: undefined }],
    ['city_name null', { city_name: null }],
    ['city_name empty', { city_name: '' }],
    ['both undefined', { location_name: undefined, city_name: undefined }],
    ['both null', { location_name: null, city_name: null }],
    ['both empty', { location_name: '', city_name: '' }]
  ];

  it.each(ABSENT)('%s: the default answers', async (_label, args) => {
    expect(await resolveLocationAsync(asInput(args), store, geocoding)).toEqual(DEFAULT_ANSWER);
    expectNoLookup();
  });

  it.each(ABSENT)('%s, with no default: the call is told what to give', async (_label, args) => {
    delete process.env[ENV_KEY];
    const error = await rejectionOf(resolveLocationAsync(asInput(args), store, geocoding));
    expect(error.message).toBe(NOTHING_GIVEN);
    expectNoLookup();
  });

  it.each([
    ['undefined', { location_name: undefined, city_name: 'Paris' }],
    ['null', { location_name: null, city_name: 'Paris' }],
    ['empty', { location_name: '', city_name: 'Paris' }]
  ])('location_name %s beside a city_name: the city answers', async (_label, args) => {
    expect(await resolveLocationAsync(asInput(args), store, geocoding)).toEqual(PARIS_ANSWER);
    expect(geocode.mock.calls).toEqual([['Paris', 1]]);
    expect(calls).toEqual([]);
  });
});

describe('resolveLocation (sync) has the same location_name rule', () => {
  it.each(BAD_NAMES)('refuses a location_name of %s', (_name, value, type) => {
    const error = throwOf(() => resolveLocation(asInput({ location_name: value }), store));
    expect(error.message).toBe(`location_name must be a string (received: ${type}).`);
    expect(calls).toEqual([]);
  });

  // This resolver reads the name before the coordinates.
  it.each(BAD_NAMES)('refuses a location_name of %s beside valid coordinates', (_name, value, type) => {
    const error = throwOf(() =>
      resolveLocation(asInput({ location_name: value, latitude: 47.6, longitude: -122.3 }), store)
    );
    expect(error.message).toBe(`location_name must be a string (received: ${type}).`);
    expect(calls).toEqual([]);
  });

  it.each([
    ['undefined', { location_name: undefined, latitude: 47.6, longitude: -122.3 }],
    ['null', { location_name: null, latitude: 47.6, longitude: -122.3 }],
    ['empty', { location_name: '', latitude: 47.6, longitude: -122.3 }]
  ])('goes on to the coordinates when location_name is %s', (_label, args) => {
    expect(resolveLocation(asInput(args), store)).toEqual(PAIR_ANSWER);
    expect(calls).toEqual([]);
  });

  it('refuses a location_name of spaces as empty', () => {
    const error = throwOf(() => resolveLocation({ location_name: '   ' }, store));
    expect(error.message).toBe('location_name cannot be empty');
    expect(calls).toEqual([]);
  });
});

describe('a remote caller reads the same refusal', () => {
  it.each([
    [{ location_name: ['home'] }, 'location_name must be a string (received: object).'],
    [{ city_name: 0 }, 'city_name must be a string (received: number).']
  ])('%j', async (args, expected) => {
    const error = await rejectionOf(resolveLocationAsync(asInput(args), store, geocoding));
    expect(runWithCallerAudience(true, () => errorTextForCaller(error))).toBe(expected);
  });
});
