/**
 * `WEATHER_DEFAULT_LOCATION` never reaches a remote caller through the text of a
 * failed default resolution (plan-default-location-remote-echo, T1).
 *
 * Each of the three throws in `resolveDefaultLocation` is a `DefaultLocationError`:
 * the local `message` quotes the value, as before, byte for byte; the
 * `remoteMessage` names the variable but not its value. Only the geocoder-down
 * variant carries its cause, because an outage message never quotes the query;
 * the invalid-coordinates cause (the validator) and the not-geocodable cause (a
 * no-match) both echo the value, so their remote texts carry none.
 *
 * Every remote row opens `runWithCallerAudience(true, …)` around the whole
 * `resolveLocationAsync` call, because `remoteMessage` is built at throw time
 * (G171). Every row uses its own sentinel: the city geocode cache is
 * module-global and case-insensitive (G189).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  resolveLocationAsync,
  clearCityGeocodeCache,
  DefaultLocationError,
} from '../../src/utils/locationResolver.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import {
  GeocodingNotFoundError,
  GeocodingServiceUnavailableError,
  type GeocodingService,
  type GeocodingResult,
} from '../../src/services/geocoding.js';
import { errorTextForCaller, formatErrorForUser } from '../../src/errors/ApiError.js';
import { runWithCallerAudience } from '../../src/utils/callerAudience.js';
import { quoteCallerValue } from '../../src/utils/validation.js';

const ENV_KEY = 'WEATHER_DEFAULT_LOCATION';

const REMOTE_INVALID_COORDINATES =
  'The server\'s configured default location (WEATHER_DEFAULT_LOCATION) is a "lat,lon" pair ' +
  'outside the valid range. The server\'s operator must correct it.';

const REMOTE_GEOCODER_DOWN_PREFIX =
  'The server\'s configured default location (WEATHER_DEFAULT_LOCATION) could not be resolved: ' +
  'it is not a saved location alias or a "lat,lon" pair, so it has to be geocoded, and ' +
  'geocoding failed:\n\n';

const REMOTE_NOT_GEOCODABLE =
  'The server\'s configured default location (WEATHER_DEFAULT_LOCATION) could not be resolved: ' +
  'it is not a saved location alias, a "lat,lon" pair, or a geocodable place name. ' +
  'The server\'s operator must correct it.';

/** The real fixed shape of an all-providers-failed outage (`src/services/geocoding.ts`). */
const OUTAGE_TEXT =
  'Location lookup is unavailable right now, so the location could not be resolved.\n\n' +
  'Tried 1 provider(s): Census.gov is unavailable\n\n' +
  'Suggestions:\n' +
  '- Retry in a minute or two\n' +
  '- Pass latitude and longitude directly; that skips location lookup';

/** The real shape of a provider no-match, which quotes the query (`src/services/geocoding.ts`). */
function notFoundText(query: string): string {
  return (
    `No locations found matching "${quoteCallerValue(query)}".\n\n` +
    'Tried 1 provider(s): Census.gov found nothing\n\n' +
    'Suggestions:\n' +
    '- Add more detail (e.g., "Paris, France" instead of "Paris")\n' +
    '- Check spelling\n' +
    '- Use a nearby major city\n' +
    '- Try providing coordinates directly (latitude, longitude)'
  );
}

/** The resolver's own no-match refusal when the geocoder returns `[]`. */
function resolverNoMatchText(cityName: string): string {
  return (
    `Could not find a location matching "${quoteCallerValue(cityName)}".\n\n` +
    'Try a more specific name (e.g. "Paris, France" or "Bend, Oregon"), ' +
    'or use search_location to look up coordinates.'
  );
}

/** A store that holds no alias, so every default falls through to the geocode. */
const emptyStore = {
  get: () => undefined,
  getAll: () => ({}),
} as unknown as LocationStore;

function geocoderReturning(results: GeocodingResult[]): GeocodingService {
  return { geocode: vi.fn(async () => results) } as unknown as GeocodingService;
}

function geocoderThrowing(error: Error): GeocodingService {
  return { geocode: vi.fn(async () => { throw error; }) } as unknown as GeocodingService;
}

/** Resolve with no location and return the rejection; fail if it resolves. */
async function failure(geocoder: GeocodingService): Promise<DefaultLocationError> {
  try {
    await resolveLocationAsync({}, emptyStore, geocoder);
  } catch (caught) {
    expect(caught).toBeInstanceOf(DefaultLocationError);
    return caught as DefaultLocationError;
  }
  throw new Error('expected the default location to fail to resolve');
}

interface Variant {
  name: string;
  value: string;
  geocoder: () => GeocodingService;
  remote: string;
  local: (value: string) => string;
}

const VARIANTS: Variant[] = [
  {
    name: 'invalid coordinates',
    value: '999.25, 0',
    geocoder: () => geocoderReturning([]),
    remote: REMOTE_INVALID_COORDINATES,
    local: (value) =>
      `Invalid WEATHER_DEFAULT_LOCATION coordinates "${value}": ` +
      'Invalid latitude: 999.25. Must be between -90 and 90.'
  },
  {
    name: 'geocoder down',
    value: 'Sentinelton 7Q4X',
    geocoder: () => geocoderThrowing(new GeocodingServiceUnavailableError(OUTAGE_TEXT)),
    remote: REMOTE_GEOCODER_DOWN_PREFIX + OUTAGE_TEXT,
    local: (value) =>
      `Could not resolve WEATHER_DEFAULT_LOCATION="${value}". It is not a saved location alias ` +
      `or a "lat,lon" pair, so it has to be geocoded, and geocoding failed:\n\n${OUTAGE_TEXT}`
  },
  {
    name: 'not geocodable (geocoder returns no result)',
    value: 'Sentinelton 9Z2W',
    geocoder: () => geocoderReturning([]),
    remote: REMOTE_NOT_GEOCODABLE,
    local: (value) =>
      `Could not resolve WEATHER_DEFAULT_LOCATION="${value}" — it is not a saved ` +
      'location alias, a "lat,lon" pair, or a geocodable place name.\n\n' +
      resolverNoMatchText(value)
  },
  {
    name: 'not geocodable (GeocodingNotFoundError quotes the value)',
    value: 'Sentinelton 3M6V',
    geocoder: () => geocoderThrowing(new GeocodingNotFoundError(notFoundText('Sentinelton 3M6V'))),
    remote: REMOTE_NOT_GEOCODABLE,
    local: (value) =>
      `Could not resolve WEATHER_DEFAULT_LOCATION="${value}" — it is not a saved ` +
      'location alias, a "lat,lon" pair, or a geocodable place name.\n\n' +
      notFoundText(value)
  }
];

describe('DefaultLocationError: the configured value stays out of remote text', () => {
  let savedEnv: string | undefined;

  beforeEach(() => {
    savedEnv = process.env[ENV_KEY];
    clearCityGeocodeCache();
  });

  afterEach(() => {
    if (savedEnv === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = savedEnv;
    }
  });

  describe.each(VARIANTS)('$name', ({ value, geocoder, remote, local }) => {
    it('a remote caller reads the fixed remote text, without the value', async () => {
      process.env[ENV_KEY] = value;

      const { text, formatted } = await runWithCallerAudience(true, async () => {
        const error = await failure(geocoder());
        return { text: errorTextForCaller(error), formatted: formatErrorForUser(error) };
      });

      expect(text).toBe(remote);
      expect(text).not.toContain(value);
      expect(formatted).toBe(`Error: ${remote}`);
    });

    it('a local caller reads the old message, value quoted, unchanged', async () => {
      process.env[ENV_KEY] = value;

      const error = await failure(geocoder());

      expect(error.message).toBe(local(value));
      expect(error.message).toContain(`"${value}"`);
      expect(errorTextForCaller(error)).toBe(local(value));
    });

    it('is a DefaultLocationError and an Error, named for its class', async () => {
      process.env[ENV_KEY] = value;

      const error = await failure(geocoder());

      expect(error).toBeInstanceOf(DefaultLocationError);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('DefaultLocationError');
    });
  });

  it('the coordinates remote text carries no part of the validator\'s echo', async () => {
    process.env[ENV_KEY] = '999.25, 0';

    const text = await runWithCallerAudience(true, async () =>
      errorTextForCaller(await failure(geocoderReturning([])))
    );

    expect(text).not.toContain('999');
  });

  it('the geocoder-down remote text ends with the outage text, which names no query', async () => {
    process.env[ENV_KEY] = 'Sentinelton 5H1J';

    const text = await runWithCallerAudience(true, async () =>
      errorTextForCaller(
        await failure(geocoderThrowing(new GeocodingServiceUnavailableError(OUTAGE_TEXT)))
      )
    );

    expect(text.endsWith(`\n\n${OUTAGE_TEXT}`)).toBe(true);
    expect(text).not.toContain('Sentinelton 5H1J');
  });
});
