/**
 * Utility for resolving location coordinates from various input formats
 */

import { LocationStore, LocationStoreUnreadableError } from '../services/locationStore.js';
import { GeocodingService, GeocodingServiceUnavailableError } from '../services/geocoding.js';
import { validateLatitude, validateLongitude, quoteCallerValue } from './validation.js';
import { isSavedLocationEntry, readStoredMetadata } from './savedLocationShape.js';
import { Cache } from './cache.js';
import { CacheConfig } from '../config/cache.js';
import { getDefaultLocation } from '../config/defaultLocation.js';
import { NominatimService, type QueueWaitObserver } from '../services/nominatim.js';
import { logger, describeErrorForLogging } from './logger.js';
import { errorTextForCaller, CallerInputError } from '../errors/ApiError.js';
import { singleLineText } from './upstreamText.js';
import { toolText } from './toolMention.js';
import { formatOtherPlacesLine, type ChosenPlace, type OtherPlaces } from './otherPlaces.js';

export interface LocationInput {
  latitude?: number;
  longitude?: number;
  location_name?: string;
  city_name?: string;
}

export interface ResolvedLocation {
  latitude: number;
  longitude: number;
  source: 'coordinates' | 'saved_location' | 'geocoded' | 'default';
  location_name?: string;
  /**
   * ISO country code, when known from the resolution path (saved location or
   * geocoded city_name). Casing follows the upstream source as-is (e.g. saved
   * locations store uppercase "US"/"GB"; geocoding providers vary) — consumers
   * normalize as needed. Unset for raw coordinates and for defaults that are
   * not themselves a saved/geocoded location.
   */
  country_code?: string;
  /**
   * Other well-known towns of the same name, for a geocoded bare name. The key is there only when
   * there is one to name. Its absence says nothing: the optional lookup may have failed.
   */
  otherPlaces?: OtherPlaces;
}

/**
 * Build a header line describing how a location name was resolved.
 *
 * Returns an empty string for direct-coordinate requests (nothing to disclose),
 * otherwise a Markdown line showing the matched name and coordinates so an
 * ambiguous saved/geocoded lookup is transparent to the user. Shared across all
 * weather handlers so location disclosure is consistent. A saved or geocoded
 * place whose stored name is missing or cannot be read shows its coordinates and
 * says so, because the caller sent a name and must see which place answered.
 * Under a geocoded bare name that other well-known towns share, a second
 * paragraph names them.
 *
 * @param resolved - Result from resolveLocation/resolveLocationAsync
 * @returns Markdown line or two (each with trailing blank line) or '' for coordinate input
 */
export function formatLocationLine(resolved: ResolvedLocation): string {
  const coords = `${resolved.latitude.toFixed(4)}, ${resolved.longitude.toFixed(4)}`;
  // The name is upstream text (geocoder or saved file) rendered outside a fence: one line only.
  const name = singleLineText(resolved.location_name);

  // A server-default location is always disclosed — the caller supplied no
  // location at all, so the reader must be able to see what was assumed.
  if (resolved.source === 'default') {
    const label = name ? `${name} (${coords})` : coords;
    return `**Location:** ${label} — server default\n\n${formatOtherPlacesLine(resolved.otherPlaces)}`;
  }

  if (resolved.source === 'coordinates') {
    return '';
  }

  const label = name ? `${name} (${coords})` : `${coords} (this place has no readable name)`;
  return `**Location:** ${label}\n\n${formatOtherPlacesLine(resolved.otherPlaces)}`;
}

/**
 * Prepend the resolved-location header to a handler's text content, if any.
 *
 * Mutates the first text block of a standard `{ content: [...] }` handler result
 * so name-based lookups (saved location or geocoded city) surface what matched.
 * A no-op for direct-coordinate requests.
 *
 * `text` is optional in the constraint because a handler may return mixed
 * content — get_weather_imagery's composite branch returns `[text, image]`,
 * and an image block carries no `text`. The runtime guard below already
 * checks for a leading text block, so behaviour is unchanged.
 *
 * @param result - Handler result whose first text block will be prefixed
 * @param resolved - Result from resolveLocationAsync
 * @returns The same result object (for convenient chaining)
 */
export function prependLocationLine<
  T extends { content: Array<{ type: string; text?: string }> }
>(result: T, resolved: ResolvedLocation): T {
  const locationLine = formatLocationLine(resolved);
  const first = result.content[0];
  if (locationLine && first?.type === 'text' && typeof first.text === 'string') {
    first.text = locationLine + first.text;
  }
  return result;
}

/**
 * Prepend an already-formatted critical-alert banner to a handler's text content, if any.
 *
 * Mutates the first text block of a standard `{ content: [...] }` handler result,
 * the same shape `prependLocationLine` uses. This function stays deliberately
 * ignorant of what a critical alert is or how one is formatted — it takes the
 * finished `banner` string and only prepends it, so this file never imports
 * `src/utils/criticalAlert.ts` and never grows a dependency cycle.
 *
 * Ordering: the banner is outermost. Callers run `prependLocationLine` first
 * and this function second, so rendered text reads `banner` -> `**Location:**`
 * -> `# Heading`. That ordering is exactly what leaves the two whole-string
 * `prependLocationLine` locks in `tests/unit/locationResolver.test.ts`
 * unedited — this function only ever adds *above* the location line, never
 * between it and the heading.
 *
 * `text` is optional in the constraint for the same reason it is on
 * `prependLocationLine`: a handler may return mixed content (e.g.
 * get_weather_imagery's composite branch returns `[text, image]`), and an
 * image block carries no `text`. The runtime guard below already checks for
 * a leading text block, so behaviour is unchanged.
 *
 * @param result - Handler result whose first text block will be prefixed
 * @param banner - Already-formatted banner string (empty string is a no-op)
 * @returns The same result object (for convenient chaining)
 */
export function prependCriticalAlertBanner<
  T extends { content: Array<{ type: string; text?: string }> }
>(result: T, banner: string): T {
  const first = result.content[0];
  if (banner && first?.type === 'text' && typeof first.text === 'string') {
    first.text = banner + first.text;
  }
  return result;
}

/**
 * Cached geocode result for a free-text city name.
 * City coordinates are effectively static, so these are cached with an
 * Infinity TTL (see CacheConfig.ttl.geocoding).
 */
interface CachedCityGeocode {
  latitude: number;
  longitude: number;
  display_name: string;
  country_code?: string;
}

// Module-level cache for city_name -> coordinates lookups.
const cityGeocodeCache = new Cache<CachedCityGeocode>(CacheConfig.maxSize);

/**
 * Build the cache key for a city geocode lookup.
 */
function cityGeocodeKey(cityName: string): string {
  return `city-geocode:${cityName.toLowerCase().trim()}`;
}

/** The other places of a name, "none" included. A lookup that failed is never written. */
const otherPlacesCache = new Cache<OtherPlaces>(CacheConfig.maxSize);

/**
 * One token (G5). It holds the chosen place too, because two lookups of one name can choose two
 * places when a provider was down for one of them, and each has its own namesakes.
 */
function otherPlacesKey(name: string, place: ChosenPlace): string {
  const code = place.country_code?.toUpperCase() ?? null;
  return `other-places:${JSON.stringify([cityGeocodeKey(name), place.latitude, place.longitude, code])}`;
}

/**
 * Clear the module-level city geocode cache, and the other places kept beside it.
 * Exposed primarily for tests to guarantee a clean slate.
 */
export function clearCityGeocodeCache(): void {
  cityGeocodeCache.clear();
  otherPlacesCache.clear();
}

/**
 * Other well-known towns with the name that the caller sent, from the cache or by one optional lookup.
 * Garnish: `undefined` (not known) on any failure, never a throw. Pass the result object of
 * `geocode()` itself where there is one, or the service cannot use the list it holds for it.
 */
export async function otherPlacesFor(
  name: string,
  place: ChosenPlace,
  geocodingService: GeocodingService
): Promise<OtherPlaces | undefined> {
  try {
    const key = otherPlacesKey(name, place);
    const cached = CacheConfig.enabled ? otherPlacesCache.get(key) : undefined;
    if (cached) return cached;

    // Many tests plant a geocoder that has `geocode` only.
    const found = await geocodingService.findOtherPlaces?.(name, place);
    if (found !== undefined && CacheConfig.enabled) {
      otherPlacesCache.set(key, found, CacheConfig.ttl.geocoding);
    }
    return found;
  } catch {
    return undefined;
  }
}

/** The optional field of a resolved location: absent, not `undefined`, with nothing to name. */
function otherPlacesField(others: OtherPlaces | undefined): Pick<ResolvedLocation, 'otherPlaces'> {
  return others !== undefined && others.places.length > 0 ? { otherPlaces: others } : {};
}

/**
 * Thrown when a saved alias is found but its stored coordinates are not usable
 * (a hand-edited string, NaN or out-of-range value). A distinct type so the
 * WEATHER_DEFAULT_LOCATION fallback can tell "this alias is saved but broken"
 * from "this is not a saved alias" — only the second may be geocoded as a place
 * name. Renders exactly like a plain Error.
 */
export class SavedLocationCoordinateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SavedLocationCoordinateError';
  }
}

/**
 * The kind of a coordinate argument as the refusal names it: `missing` for an
 * absent one (`undefined` or `null`), else its `typeof`. Never the value.
 */
function coordinateKind(value: unknown): string {
  return value === undefined || value === null ? 'missing' : typeof value;
}

/**
 * Present coordinates must be a pair of valid numbers. "Present" means neither
 * `undefined` nor `null` (a client's "unset"). When neither coordinate is
 * present this returns and resolution goes on to the other inputs. When either
 * is present, a pair that is not two numbers is refused by type name, never by
 * value, and never falls through to `location_name`, `city_name` or the server
 * default: the caller asked about a place, so another one must not answer.
 * Numeric strings are refused, not coerced. Two numbers then go through the
 * range validators, which refuse NaN and out-of-range values.
 *
 * @returns the validated pair, or undefined when neither coordinate is present
 */
export function assertCoordinateInput(
  args: LocationInput
): { latitude: number; longitude: number } | undefined {
  const latitude: unknown = args.latitude;
  const longitude: unknown = args.longitude;
  const latitudePresent = latitude !== undefined && latitude !== null;
  const longitudePresent = longitude !== undefined && longitude !== null;

  if (!latitudePresent && !longitudePresent) {
    return undefined;
  }

  if (typeof latitude !== 'number' || typeof longitude !== 'number') {
    throw new Error(
      'Invalid coordinates: latitude and longitude must both be numbers ' +
      `(received latitude: ${coordinateKind(latitude)}, longitude: ${coordinateKind(longitude)}).`
    );
  }

  validateLatitude(latitude);
  validateLongitude(longitude);
  return { latitude, longitude };
}

/** The arguments that name a place for a tool, each only where the tool declares it. */
const PLACE_INPUTS = ['latitude', 'longitude', 'location_name', 'city_name', 'location_query', 'station'];

/** Words that name a place, as `placeWordOf` spells them: lower case, with no `_`, `-` or space. */
const PLACE_WORDS: ReadonlySet<string> = new Set([
  'location', 'locationname', 'locationquery', 'place', 'placename', 'city', 'cityname', 'town', 'address',
  'alias', 'name', 'query',
  'lat', 'latitude', 'lon', 'lng', 'long', 'longitude', 'coordinates', 'coords', 'latlon', 'latlng',
  'zip', 'zipcode', 'postalcode', 'postcode', 'country', 'countrycode', 'state', 'province', 'region', 'county',
  'station', 'stationid', 'icao', 'icaocode', 'airport', 'loc', 'locations', 'coordinate', 'cities', 'q'
]);

function placeWordOf(argName: string): string {
  return argName.toLowerCase().replace(/[_\-\s]/g, '');
}

/** Given means neither `undefined`, `null` nor `''`: a client's ways to leave an argument unset. */
function isGiven(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/**
 * A place sent only under a name that the tool does not declare is refused. The
 * server checks no arguments against a schema, so `get_alerts({city: "Paris"})`
 * would lose the name and answer for the server default, for the same reason as a
 * malformed coordinate: the caller asked about a place, so another one must not
 * answer. `save_location` would take such a call as a change of details.
 *
 * Beside a declared place the unknown name is let through: the declared place
 * answers, and models often add a `country` to a `city_name`. A name that is not
 * a place word is never refused. A tool with no `latitude` is not checked.
 *
 * The message names the argument and never its value, which can be an object.
 *
 * @param declared the argument names in the tool's schema
 */
export function assertPlaceArgumentsDeclared(
  tool: string,
  args: Record<string, unknown> | undefined,
  declared: readonly string[]
): void {
  if (args === undefined || !declared.includes('latitude')) {
    return;
  }
  const given = Object.entries(args).filter(([, value]) => isGiven(value));
  const namesPlace = given.some(([name, value]) =>
    PLACE_INPUTS.includes(name) && declared.includes(name) &&
    // validateStationId reads a blank station as omitted, so it names no place.
    !(name === 'station' && typeof value === 'string' && value.trim() === '')
  );
  if (namesPlace) {
    return;
  }
  const unknown = given.find(([name]) => !declared.includes(name) && PLACE_WORDS.has(placeWordOf(name)));
  if (unknown === undefined) {
    return;
  }
  const remedy = declared.includes('location_query')
    ? 'Send the place as location_query, or as latitude, longitude and name. Nothing was saved.'
    : 'Send the place as city_name (a place name), location_name (a saved alias), or latitude and longitude' +
      (declared.includes('station') ? ', or send station (an ICAO code).' : '.');
  throw new CallerInputError(`${tool} has no parameter "${quoteCallerValue(unknown[0])}". ${remedy}`);
}

/**
 * A present place name must be a string. "Present" means neither `undefined`,
 * `null` nor `''` (a client's "unset"), so `0` and `false` are present. A present
 * name of another type is refused by type, never by value, and never falls
 * through to the next input or the server default, for the same reason as a
 * malformed coordinate.
 *
 * This is a plain Error, which resolveDefaultLocation's catch would take for "not
 * a saved alias" and geocode. It cannot be thrown in there: that function passes
 * a string.
 *
 * @returns the name unchanged, or undefined when it is not present
 */
function assertNameInput(field: 'location_name' | 'city_name', value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new Error(`${field} must be a string (received: ${typeof value}).`);
  }
  return value;
}

/**
 * Resolve location coordinates from either direct coordinates or a saved location name
 *
 * @param args - Arguments containing either (latitude + longitude) OR location_name
 * @param locationStore - Location store instance
 * @returns Resolved coordinates and metadata
 * @throws Error if neither coordinates nor location_name provided, if location_name is
 *   not a string (it never falls through to the coordinates), or if validation fails
 */
export function resolveLocation(
  args: LocationInput,
  locationStore: LocationStore
): ResolvedLocation {
  // Check if location_name is provided
  const nameInput = assertNameInput('location_name', args.location_name);
  if (nameInput !== undefined) {
    const locationName = nameInput.toLowerCase().trim();

    if (locationName.length === 0) {
      throw new Error('location_name cannot be empty');
    }

    // Try exact alias match first. The file is hand-editable, so the stored value
    // is read as `unknown`: presence is the own key, not truthiness.
    const exact: unknown = locationStore.get(locationName);

    // A saved alias whose value is not an object is present and broken, never
    // absent. Refusing it here, by name, keeps WEATHER_DEFAULT_LOCATION from
    // geocoding the alias as a place name (resolveDefaultLocation rethrows this class).
    if (exact !== undefined && !isSavedLocationEntry(exact)) {
      // Stored keys are hand-editable: quoteCallerValue shows an unsafe character as a visible escape.
      throw new SavedLocationCoordinateError(
        `Saved location "${quoteCallerValue(locationName)}" cannot be used: the entry is not an object.` +
        toolText(
          ' Replace it with save_location, or remove it with remove_saved_location.',
          toolText(' Replace it with save_location.') + toolText(' Remove it with remove_saved_location.')
        )
      );
    }

    let savedLocation: Record<string, unknown> | undefined = exact;
    let matchedAlias = locationName;

    // If not found, try matching against alternate names
    if (savedLocation === undefined) {
      const allLocations: Record<string, unknown> = locationStore.getAll();

      for (const [alias, location] of Object.entries(allLocations)) {
        // A hand-edited neighbour that is not an object, or whose alternateNames
        // is not a list of strings, is skipped, so it cannot break every lookup
        // that misses an exact alias.
        if (!isSavedLocationEntry(location)) {
          continue;
        }
        const alternateNames = readStoredMetadata(location).fields.alternateNames;
        if (alternateNames !== undefined && alternateNames.length > 0) {
          const normalizedAlternates = alternateNames.map(name =>
            name.toLowerCase().trim()
          );

          if (normalizedAlternates.includes(locationName)) {
            savedLocation = location;
            matchedAlias = alias;
            break;
          }
        }
      }
    }

    if (savedLocation === undefined) {
      const available = Object.keys(locationStore.getAll());
      // Stored keys are hand-editable: quoteCallerValue shows an unsafe character as a visible escape.
      throw new CallerInputError(
        `Saved location "${quoteCallerValue(locationName)}" not found.\n\n` +
        (available.length > 0
          ? `Available locations: ${available.map((key) => quoteCallerValue(key)).join(', ')}`
          : `No saved locations yet.${toolText(' Use save_location to create one.')}`) +
        toolText('\n\nUse list_saved_locations to see all saved locations.')
      );
    }

    // The file is hand-editable: refuse a stored coordinate that is not usable
    // rather than send it upstream. Only the coordinates are checked — a bad
    // name does not stop a weather tool, because nothing here reads it.
    const { latitude, longitude } = savedLocation;
    try {
      validateLatitude(latitude);
      validateLongitude(longitude);
    } catch (error) {
      // Stored keys are hand-editable: quoteCallerValue shows an unsafe character as a visible escape.
      throw new SavedLocationCoordinateError(
        `Saved location "${quoteCallerValue(matchedAlias)}" has an invalid coordinate: ` +
        `${error instanceof Error ? error.message : String(error)}. Repair or remove it.`
      );
    }

    return {
      latitude,
      longitude,
      source: 'saved_location',
      location_name: matchedAlias,
      // An unusable optional country code is dropped, not refused: the caller
      // then takes the coordinate-based country lookup instead.
      country_code: typeof savedLocation.country_code === 'string'
        ? savedLocation.country_code
        : undefined
    };
  }

  // Check if direct coordinates are provided. A present but malformed pair is
  // refused by assertCoordinateInput rather than reaching the generic message.
  const coordinates = assertCoordinateInput(args);
  if (coordinates !== undefined) {
    return {
      latitude: coordinates.latitude,
      longitude: coordinates.longitude,
      source: 'coordinates'
    };
  }

  // Neither location_name nor coordinates provided
  throw new Error(
    'Either location_name OR (latitude + longitude) must be provided.\n\n' +
    'Examples:\n' +
    '  - Using coordinates: latitude=47.6062, longitude=-122.3321\n' +
    '  - Using saved location: location_name="home"' +
    toolText('\n\nUse save_location to save frequently used locations.')
  );
}

/**
 * Resolve location coordinates from direct coordinates, a saved location name,
 * or a free-text city name that is geocoded on demand.
 *
 * Resolution precedence: coordinates > location_name (saved) > city_name (geocoded)
 * > server default (WEATHER_DEFAULT_LOCATION, when configured). An input is read
 * only when the ones before it are absent. A present one of the wrong type is an
 * error: it never falls through to the next input or to the default. Geocoded city
 * lookups are cached (see cityGeocodeCache) so repeated requests for the same
 * place do not re-hit the geocoding providers.
 *
 * @param args - Arguments containing coordinates, a saved location_name, or a city_name
 * @param locationStore - Location store instance (for saved locations)
 * @param geocodingService - Geocoding service (for city_name lookups)
 * @returns Resolved coordinates and metadata
 * @throws Error if nothing usable is provided (and no default is configured),
 *   validation fails, or geocoding finds no match
 */
export async function resolveLocationAsync(
  args: LocationInput,
  locationStore: LocationStore,
  geocodingService: GeocodingService
): Promise<ResolvedLocation> {
  // 1. Explicit coordinates take precedence. A present but malformed pair throws
  // here, before any store read or geocode: it never falls through to
  // location_name, city_name or the server default.
  const coordinates = assertCoordinateInput(args);
  if (coordinates !== undefined) {
    return {
      latitude: coordinates.latitude,
      longitude: coordinates.longitude,
      source: 'coordinates'
    };
  }

  // 2. Saved location by name (reuse the synchronous resolver's matching logic)
  const locationName = assertNameInput('location_name', args.location_name);
  if (locationName !== undefined) {
    return resolveLocation({ location_name: locationName }, locationStore);
  }

  // 3. Free-text city name -> geocode on demand
  const cityInput = assertNameInput('city_name', args.city_name);
  if (cityInput !== undefined) {
    const cityName = cityInput.trim();

    if (cityName.length === 0) {
      throw new Error('city_name cannot be empty');
    }

    const cacheKey = cityGeocodeKey(cityName);

    if (CacheConfig.enabled) {
      const cached = cityGeocodeCache.get(cacheKey);
      if (cached) {
        return {
          latitude: cached.latitude,
          longitude: cached.longitude,
          source: 'geocoded',
          location_name: cached.display_name,
          country_code: cached.country_code,
          ...otherPlacesField(await otherPlacesFor(cityName, cached, geocodingService))
        };
      }
    }

    const results = await geocodingService.geocode(cityName, 1);

    if (!results || results.length === 0) {
      throw new CallerInputError(
        `Could not find a location matching "${quoteCallerValue(cityName)}".\n\n` +
        'Try a more specific name (e.g. "Paris, France" or "Bend, Oregon")' +
        toolText(', or use search_location to look up coordinates.', '.')
      );
    }

    const best = results[0];

    if (CacheConfig.enabled) {
      cityGeocodeCache.set(
        cacheKey,
        {
          latitude: best.latitude,
          longitude: best.longitude,
          display_name: best.display_name,
          country_code: best.country_code
        },
        CacheConfig.ttl.geocoding
      );
    }

    return {
      latitude: best.latitude,
      longitude: best.longitude,
      source: 'geocoded',
      location_name: best.display_name,
      country_code: best.country_code,
      // After the place is in the cache, so that a slow lookup cannot lose it.
      ...otherPlacesField(await otherPlacesFor(cityName, best, geocodingService))
    };
  }

  // 4. Nothing provided -> configured server default, if any
  const defaultLocation = getDefaultLocation();
  if (defaultLocation) {
    return resolveDefaultLocation(defaultLocation, locationStore, geocodingService);
  }

  // Nothing usable provided
  throw new Error(
    'Provide one of: coordinates (latitude + longitude), a saved location_name, or a city_name.\n\n' +
    'Examples:\n' +
    '  - Using coordinates: latitude=47.6062, longitude=-122.3321\n' +
    '  - Using saved location: location_name="home"\n' +
    '  - Using a city name: city_name="Paris, France"\n\n' +
    toolText('Use save_location to save frequently used locations. ') +
    'The server operator can ' +
    'also set the WEATHER_DEFAULT_LOCATION environment variable to supply a ' +
    'fallback location for calls like this one.'
  );
}

/**
 * Country resolution, in the order get_alerts uses: a `country_code` the
 * resolution path already knows (saved location / geocoded city) > a cached
 * country-level Nominatim reverse lookup > nothing (the caller falls back to
 * `isInUS`).
 *
 * A missing service (test harnesses) skips the lookup silently; only a
 * *failed* lookup sets `lookupFailed`, which earns the one-line note.
 */
export async function resolveCountryCode(
  resolvedCountryCode: string | undefined,
  latitude: number,
  longitude: number,
  nominatimService?: NominatimService,
  onQueueWait?: QueueWaitObserver
): Promise<{ countryCode: string | null; lookupFailed: boolean }> {
  // Sources vary in casing; normalize to lowercase once.
  let countryCode: string | null = resolvedCountryCode
    ? resolvedCountryCode.toLowerCase()
    : null;
  let lookupFailed = false;

  if (!countryCode && nominatimService) {
    try {
      // Two arguments unless an observer is given: callers' exact-argument locks (G93).
      countryCode =
        onQueueWait === undefined
          ? await nominatimService.reverseCountry(latitude, longitude)
          : await nominatimService.reverseCountry(latitude, longitude, onQueueWait);
    } catch (error) {
      lookupFailed = true;
      logger.warn(
        'Reverse country lookup failed; falling back to coordinate routing',
        describeErrorForLogging(error)
      );
    }
  }

  return { countryCode, lookupFailed };
}

/** The country of one point, for sections of one answer that share a single `resolveCountryCode`. */
export type CountryLookup = () => ReturnType<typeof resolveCountryCode>;

/**
 * True only when a supplied country code names a country other than `expected` (lowercase), in any
 * casing. Such a place needs no request to a source of `expected`.
 *
 * An empty code is no code, and so is anything that is not a string: a saved file can hold either.
 * The sections call this outside their own `catch`, so it never throws (G261). `false` is no proof
 * of the country; a section still confirms it with a positive test (G99).
 */
export function isKnownOtherCountry(code: unknown, expected: string): boolean {
  return typeof code === 'string' && code !== '' && code.toLowerCase() !== expected;
}

/**
 * Thrown when `WEATHER_DEFAULT_LOCATION` cannot be resolved.
 *
 * `message` quotes the configured value, because the machine's owner set it and
 * needs to see it to correct it. `remoteMessage` is the same statement for a
 * caller on another machine (the HTTP entry): it names the variable but never
 * its value, and addresses the remedy to the server's operator. The value is
 * free text and may be a street address. `errorTextForCaller`
 * (`src/errors/ApiError.ts`) picks between the two.
 *
 * `remoteMessage` is built at throw time. The geocoder-down variant embeds
 * `errorTextForCaller(cause)`, which reads the caller audience then; that is
 * correct only because the resolver runs inside the dispatch's
 * `runWithCallerAudience` scope (`src/server/weatherServer.ts`), so the cause's
 * text is already the remote caller's.
 */
export class DefaultLocationError extends Error {
  readonly remoteMessage: string;

  constructor(message: string, remoteMessage: string) {
    super(message);
    this.name = 'DefaultLocationError';
    this.remoteMessage = remoteMessage;
  }
}

/**
 * Resolve the WEATHER_DEFAULT_LOCATION value to coordinates.
 *
 * The value may be a "lat,lon" coordinate pair, a saved location alias (or
 * alternate name), or a free-text place name — tried in that order. Free-text
 * lookups reuse the city geocode path, so they hit the same cache and only
 * geocode once per process. Whatever matches is reported with
 * source: 'default' so output always discloses that the location was assumed.
 *
 * @throws DefaultLocationError naming WEATHER_DEFAULT_LOCATION when the value cannot be resolved
 */
async function resolveDefaultLocation(
  raw: string,
  locationStore: LocationStore,
  geocodingService: GeocodingService
): Promise<ResolvedLocation> {
  // "lat,lon" coordinate pair
  const coordMatch = raw.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (coordMatch) {
    const latitude = Number(coordMatch[1]);
    const longitude = Number(coordMatch[2]);
    try {
      validateLatitude(latitude);
      validateLongitude(longitude);
    } catch (error) {
      throw new DefaultLocationError(
        `Invalid WEATHER_DEFAULT_LOCATION coordinates "${raw}": ` +
        `${error instanceof Error ? error.message : String(error)}`,
        // No cause text: the validator's message echoes the value.
        `The server's configured default location (WEATHER_DEFAULT_LOCATION) is a "lat,lon" pair ` +
        `outside the valid range. The server's operator must correct it.`
      );
    }
    return { latitude, longitude, source: 'default' };
  }

  // Saved location alias (including alternate names)
  try {
    const saved = resolveLocation({ location_name: raw }, locationStore);
    return { ...saved, source: 'default' };
  } catch (error) {
    // An unreadable saved-locations file is not "this alias is not saved" — the
    // alias may well be in there. Falling through would geocode the alias as a
    // place name and return the weather for wherever Nominatim puts "home",
    // which is worse than an error. Every other failure here really does mean
    // "not a saved alias" and still falls through to the geocode below.
    // A saved alias with an unusable coordinate is the same case: the alias is
    // there, it is broken, and geocoding its name would be a wrong-place answer.
    if (
      error instanceof LocationStoreUnreadableError ||
      error instanceof SavedLocationCoordinateError
    ) {
      throw error;
    }
  }

  // Free-text place name -> geocode (shares the city_name cache)
  try {
    const geocoded = await resolveLocationAsync({ city_name: raw }, locationStore, geocodingService);
    return { ...geocoded, source: 'default' };
  } catch (error) {
    if (error instanceof GeocodingServiceUnavailableError) {
      throw new DefaultLocationError(
        `Could not resolve WEATHER_DEFAULT_LOCATION="${raw}". It is not a saved location alias ` +
        `or a "lat,lon" pair, so it has to be geocoded, and geocoding failed:\n\n${error.message}`,
        // The one variant with a cause: an outage message never carries the query.
        `The server's configured default location (WEATHER_DEFAULT_LOCATION) could not be resolved: ` +
        `it is not a saved location alias or a "lat,lon" pair, so it has to be geocoded, and ` +
        `geocoding failed:\n\n${errorTextForCaller(error)}`
      );
    }
    throw new DefaultLocationError(
      `Could not resolve WEATHER_DEFAULT_LOCATION="${raw}" — it is not a saved ` +
      `location alias, a "lat,lon" pair, or a geocodable place name.\n\n` +
      `${errorTextForCaller(error)}`,
      // No cause text: a no-match cause quotes the value.
      `The server's configured default location (WEATHER_DEFAULT_LOCATION) could not be resolved: ` +
      `it is not a saved location alias, a "lat,lon" pair, or a geocodable place name. ` +
      `The server's operator must correct it.`
    );
  }
}
