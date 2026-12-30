/**
 * Multi-Service Geocoding Service
 * Implements automatic fallback strategy across multiple geocoding providers
 * for maximum reliability and coverage
 */

import axios, { AxiosInstance } from 'axios';
import { logger, isPiiLoggingEnabled, describeErrorForLogging } from '../utils/logger.js';
import { placeKind } from '../utils/placeKind.js';
import { RequestSpacer } from '../utils/requestSpacer.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { NOMINATIM_MIN_INTERVAL_MS } from './nominatim.js';
import { CallerInputError } from '../errors/ApiError.js';
import { quoteCallerValue } from '../utils/validation.js';
import {
  createCircuitBreaker,
  isRefusedTunnel,
  type CircuitBreaker,
  type Permit,
  type SourceOutcome
} from '../utils/circuitBreaker.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import { MIN_RETRY_ATTEMPT_MS, remainingToolBudgetMs } from '../utils/toolBudget.js';
import {
  MAX_CANDIDATES,
  isBarePlaceName,
  selectOtherPlaces,
  type ChosenPlace,
  type OtherPlaces
} from '../utils/otherPlaces.js';

/**
 * Serialize query parameters using RFC 3986 percent-encoding (spaces -> %20).
 *
 * Axios's default serializer encodes spaces as "+" (application/x-www-form-urlencoded
 * style). Nominatim treats such "+"-encoded queries inconsistently — notably it can
 * return ZERO matches at limit=1 for a query that returns matches with %20 encoding
 * (e.g. "Clare, MI"). Forcing %20 keeps geocoding results stable across providers and
 * result limits. Shared by every provider client below.
 */
export function rfc3986ParamsSerializer(params: Record<string, unknown>): string {
  return Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join('&');
}

/**
 * Minimum number of results requested from an upstream provider, regardless of the
 * caller's requested limit. Some providers (Nominatim in particular) rank or de-duplicate
 * unreliably when asked for a single result, so we always request a small floor and then
 * slice down to the caller's limit. Prevents fragile limit=1 lookups (e.g. the on-demand
 * city_name resolver) from spuriously returning "no results".
 */
const PROVIDER_RESULT_FLOOR = 5;

/**
 * Response-size cap shared by the three provider clients. Design sweep 2026-11-27: the largest
 * geocoding answer (Nominatim `/search?q=Springfield&limit=50` with details) was 34,863 decoded
 * bytes. ≥ 8× that gives the 2 MiB floor.
 */
const GEOCODING_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/**
 * The whole time of the optional request for other places of a name. Measured 2026-12-25 over 77
 * names: median 0.14 s, the first request of a run 0.6 s.
 */
const OTHER_PLACES_TIMEOUT_MS = 1_500;

/**
 * The least tool budget with which that request is sent: its own limit, and five useful attempts for
 * what the tool does after it (G220). It was set when the five sections of `get_weather_summary` ran in a
 * row; now that they run beside each other it is more than enough, and it stays.
 */
const OTHER_PLACES_MIN_BUDGET_MS = OTHER_PLACES_TIMEOUT_MS + 5 * MIN_RETRY_ATTEMPT_MS;

/**
 * Geocoding result with standardized format across all providers
 */
export interface GeocodingResult {
  name: string;
  display_name: string;
  latitude: number;
  longitude: number;
  country?: string;
  country_code?: string;
  admin1?: string;  // State/region
  admin2?: string;  // County/district
  timezone?: string;
  elevation?: number | null;
  population?: number | null;
  /** GeoNames feature code (Open-Meteo). */
  feature_code?: string;
  /** The kind of place in the source's own word (Nominatim). */
  place_kind?: string;
  confidence: 'high' | 'medium' | 'low';
  source: 'census' | 'nominatim' | 'openmeteo';
}

/**
 * No provider matched the query, and at least one of them answered (empty, or
 * declined the input with a 4xx other than 429). The query is the likely problem.
 */
export class GeocodingNotFoundError extends CallerInputError {
  constructor(message: string) {
    super(message);
    this.name = 'GeocodingNotFoundError';
  }
}

/**
 * Every provider tried failed to answer (timeout, 429, 5xx, no response, or a body
 * that could not be parsed). Nothing looked at the query, so it says nothing about it.
 */
export class GeocodingServiceUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeocodingServiceUnavailableError';
  }
}

/**
 * A provider did not answer. The message is one of four fixed forms naming the
 * provider — `<Name> timed out`, `<Name> rate-limited the request`,
 * `<Name> response too large`, `<Name> is unavailable` — and never carries the query, a URL or upstream text.
 * Exported for tests only.
 */
export class GeocodingProviderFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeocodingProviderFailure';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Classify a provider's caught error. Returns `null` when the upstream answered by
 * declining the input (a 4xx other than 429, e.g. Census's 400 for an address over
 * 100 characters); the provider then reports an empty answer. Anything else is a
 * failure. An existing `GeocodingProviderFailure` (a shape failure thrown inside the
 * provider's `try`) passes through unchanged.
 */
function failureFor(name: string, error: unknown): GeocodingProviderFailure | null {
  if (error instanceof GeocodingProviderFailure) {
    return error;
  }
  if (axios.isAxiosError(error)) {
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      return new GeocodingProviderFailure(`${name} timed out`);
    }
    // An oversize answer carries no `response`. Gated on the code *and* the message.
    if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
      return new GeocodingProviderFailure(`${name} response too large`);
    }
    const status = error.response?.status;
    if (status === 429) {
      return new GeocodingProviderFailure(`${name} rate-limited the request`);
    }
    if (status !== undefined && status >= 400 && status < 500) {
      return null;
    }
  }
  return new GeocodingProviderFailure(`${name} is unavailable`);
}

/**
 * Geocoding provider interface
 */
interface GeocodingProvider {
  name: string;
  geocode(query: string, limit: number): Promise<GeocodingResult[]>;
}

/**
 * Census.gov Geocoding Provider
 * Best for: US locations (cities, states, addresses)
 * Coverage: United States only
 * Rate limit: No strict limit (but we throttle to be respectful)
 */
class CensusGovProvider implements GeocodingProvider {
  name = 'Census.gov';
  private client: AxiosInstance;
  private spacer: RequestSpacer;

  constructor() {
    this.client = axios.create({
      baseURL: 'https://geocoding.geo.census.gov/geocoder',
      timeout: 10000,
      headers: {
        'Accept': 'application/json'
      },
      paramsSerializer: { serialize: rfc3986ParamsSerializer },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: GEOCODING_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
      // A repeat would start outside the spacer.
      repeatOnReset: false,
    });

    // Rate limit to 5 requests/second to be respectful
    this.spacer = new RequestSpacer(1000 / 5);
  }

  async geocode(query: string, limit: number): Promise<GeocodingResult[]> {
    await this.spacer.reserve();

    try {
      logger.debug('Census.gov geocode', isPiiLoggingEnabled() ? { query } : undefined);

      const response = await this.client.get('/locations/onelineaddress', {
        params: {
          address: query,
          benchmark: 'Public_AR_Current',
          format: 'json'
        }
      });

      const body: unknown = response.data;
      if (!isRecord(body)) {
        throw new GeocodingProviderFailure(`${this.name} is unavailable`);
      }
      const matches = isRecord(body.result) ? body.result.addressMatches : undefined;
      if (matches != null && !Array.isArray(matches)) {
        throw new GeocodingProviderFailure(`${this.name} is unavailable`);
      }
      if (!Array.isArray(matches) || matches.length === 0) {
        logger.debug('Census.gov: No results found');
        return [];
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- no Census item type exists in src/types/; `usablePlaces` tests what the mapping reads
      const results = usablePlaces(this.name, matches, (match: any) => ({
        name: match.matchedAddress,
        display_name: match.matchedAddress,
        // Census.gov uses longitude, latitude (x, y) order
        latitude: match.coordinates?.y,
        longitude: match.coordinates?.x,
        country: 'United States',
        country_code: 'US',
        admin1: match.addressComponents?.state,
        admin2: match.addressComponents?.county,
        confidence: 'high', // Census.gov is authoritative for US locations
        source: 'census'
      })).slice(0, limit);

      logger.debug(`Census.gov: Found ${results.length} result(s)`);
      return results;

    } catch (error) {
      logger.debug('Census.gov error', describeErrorForLogging(error));
      const failure = failureFor(this.name, error);
      if (failure) throw failure;
      return []; // Declined (4xx other than 429): an answer, not a failure
    }
  }
}

/** A text that is not blank. */
function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/** A coordinate: a number, or a text that is a decimal number as a whole (Nominatim sends text). Else NaN. */
function toDegrees(value: unknown): number {
  if (typeof value === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i.test(value)) return Number(value);
  return typeof value === 'number' ? value : NaN;
}

/**
 * The places of a provider's rows that have a name and a position. Other rows are left out. When no row is
 * left, the provider has failed (it did not answer "no match"), so the next one is asked.
 */
function usablePlaces(
  provider: string,
  rows: unknown[],
  read: (row: Record<string, unknown>) => GeocodingResult
): GeocodingResult[] {
  const places = rows
    .filter(isRecord)
    .map(read)
    .map(place => ({ ...place, latitude: toDegrees(place.latitude), longitude: toDegrees(place.longitude) }))
    .filter(place =>
      hasText(place.name) && hasText(place.display_name) &&
      Math.abs(place.latitude) <= 90 && Math.abs(place.longitude) <= 180
    );
  if (places.length === 0) {
    throw new GeocodingProviderFailure(`${provider} is unavailable`);
  }
  return places;
}

/**
 * Nominatim (OpenStreetMap) Provider
 * Best for: Worldwide locations, landmarks, natural language queries
 * Coverage: Global
 * Rate limit: 1 request/second (strictly enforced)
 */
class NominatimProvider implements GeocodingProvider {
  name = 'Nominatim';
  private client: AxiosInstance;
  private spacer: RequestSpacer;

  constructor(spacer?: RequestSpacer) {
    this.client = axios.create({
      baseURL: 'https://nominatim.openstreetmap.org',
      timeout: 10000,
      headers: {
        'User-Agent': '(weather-mcp, github.com/weather-mcp/weather-mcp)',
        'Accept': 'application/json'
      },
      paramsSerializer: { serialize: rfc3986ParamsSerializer },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: GEOCODING_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
      // One request a second: a repeat would start outside the spacer.
      repeatOnReset: false,
    });

    // Strict 1 request/second rate limit as per Nominatim usage policy
    this.spacer = spacer ?? new RequestSpacer(NOMINATIM_MIN_INTERVAL_MS);
  }

  async geocode(query: string, limit: number): Promise<GeocodingResult[]> {
    await this.spacer.reserve();

    try {
      logger.debug('Nominatim geocode', isPiiLoggingEnabled() ? { query } : undefined);

      const response = await this.client.get('/search', {
        params: {
          q: query,
          format: 'json',
          addressdetails: 1,
          limit: Math.min(limit, 50), // Nominatim max is 50
          'accept-language': 'en'
        }
      });

      if (!Array.isArray(response.data)) {
        throw new GeocodingProviderFailure(`${this.name} is unavailable`);
      }
      if (response.data.length === 0) {
        logger.debug('Nominatim: No results found');
        return [];
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- no Nominatim/Open-Meteo item type exists in src/types/, and the callback compares fields (item.importance > 0.6), so an all-optional type would change how undefined evaluates; revisit when a plan touches this callback
      const results = usablePlaces(this.name, response.data, (item: any) => {
        const address = item.address || {};

        // Determine confidence based on importance and type
        let confidence: 'high' | 'medium' | 'low' = 'medium';
        if (item.importance > 0.6) confidence = 'high';
        else if (item.importance < 0.3) confidence = 'low';

        return {
          name: hasText(item.name) ? item.name : item.display_name,
          display_name: item.display_name,
          latitude: item.lat,
          longitude: item.lon,
          country: address.country,
          country_code: typeof address.country_code === 'string' ? address.country_code.toUpperCase() : undefined,
          admin1: address.state || address.region,
          admin2: address.county,
          place_kind: placeKind(item),
          confidence,
          source: 'nominatim'
        };
      });

      logger.debug(`Nominatim: Found ${results.length} result(s)`);
      return results;

    } catch (error) {
      logger.debug('Nominatim error', describeErrorForLogging(error));
      const failure = failureFor(this.name, error);
      if (failure) throw failure;
      return []; // Declined (4xx other than 429): an answer, not a failure
    }
  }
}

/**
 * Open-Meteo Geocoding Provider (existing implementation as fallback)
 * Best for: Reliable global coverage with detailed metadata
 * Coverage: Global
 * Rate limit: Part of 10,000 requests/day shared limit
 */
class OpenMeteoProvider implements GeocodingProvider {
  name = 'Open-Meteo';
  private client: AxiosInstance;

  constructor() {
    this.client = axios.create({
      baseURL: 'https://geocoding-api.open-meteo.com/v1',
      timeout: 10000,
      headers: {
        'Accept': 'application/json'
      },
      paramsSerializer: { serialize: rfc3986ParamsSerializer },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: GEOCODING_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });
  }

  /** `timeoutMs` is given by the optional lookup of other places only; absent, the client's own limit holds. */
  async geocode(query: string, limit: number, timeoutMs?: number): Promise<GeocodingResult[]> {
    try {
      logger.debug('Open-Meteo geocode', isPiiLoggingEnabled() ? { query } : undefined);

      const response = await this.client.get('/search', {
        params: {
          name: query,
          count: Math.min(limit, 100),
          language: 'en',
          format: 'json'
        },
        ...(timeoutMs === undefined ? {} : { timeout: timeoutMs })
      });

      const body: unknown = response.data;
      if (!isRecord(body)) {
        throw new GeocodingProviderFailure(`${this.name} is unavailable`);
      }
      const found = body.results;
      if (found != null && !Array.isArray(found)) {
        throw new GeocodingProviderFailure(`${this.name} is unavailable`);
      }
      if (!Array.isArray(found) || found.length === 0) {
        logger.debug('Open-Meteo: No results found');
        return [];
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- no Nominatim/Open-Meteo item type exists in src/types/, and the callback compares fields (item.importance > 0.6), so an all-optional type would change how undefined evaluates; revisit when a plan touches this callback
      const results = usablePlaces(this.name, found, (item: any) => ({
        name: item.name,
        display_name: [item.name, item.admin1, item.admin2, item.country]
          .filter(Boolean)
          .join(', '),
        latitude: item.latitude,
        longitude: item.longitude,
        country: item.country,
        // An explicit null would pass a caller's `!== undefined` test and then break a string call.
        country_code: typeof item.country_code === 'string' ? item.country_code : undefined,
        admin1: item.admin1,
        admin2: item.admin2,
        timezone: item.timezone,
        elevation: item.elevation,
        population: item.population,
        feature_code: item.feature_code,
        confidence: 'medium', // Open-Meteo is reliable but not authoritative
        source: 'openmeteo'
      }));

      logger.debug(`Open-Meteo: Found ${results.length} result(s)`);
      return results;

    } catch (error) {
      logger.debug('Open-Meteo error', describeErrorForLogging(error));
      // A proxy's refusal is no answer of this host and no failure of it (G266).
      if (
        timeoutMs !== undefined &&
        axios.isAxiosError(error) &&
        error.response &&
        isRefusedTunnel(error.response)
      ) {
        throw new Error('Open-Meteo was not reached: the proxy refused the connection');
      }
      const failure = failureFor(this.name, error);
      if (failure) throw failure;
      return []; // Declined (4xx other than 429): an answer, not a failure
    }
  }
}

/**
 * Multi-Service Geocoding Service
 * Automatically tries multiple providers in order with intelligent fallback
 */
export class GeocodingService {
  private census: CensusGovProvider;
  private nominatim: NominatimProvider;
  private openmeteo: OpenMeteoProvider;

  /**
   * Rests the optional lookup of other places only. It never guards `geocode()`, where the same host is
   * the last provider of a lookup that must be tried.
   */
  private readonly otherPlacesBreaker: CircuitBreaker | undefined = CIRCUIT_BREAKER.enabled
    ? createCircuitBreaker({
        failureThreshold: CIRCUIT_BREAKER.failureThreshold,
        restMs: CIRCUIT_BREAKER.restMs,
        maxRestMs: CIRCUIT_BREAKER.maxRestMs
      })
    : undefined;

  /** Open-Meteo's whole list, by the result that `geocode()` returned first from it. */
  private readonly openMeteoLists = new WeakMap<object, GeocodingResult[]>();

  constructor(options: { nominatimSpacer?: RequestSpacer } = {}) {
    this.census = new CensusGovProvider();
    this.nominatim = new NominatimProvider(options.nominatimSpacer);
    this.openmeteo = new OpenMeteoProvider();
  }

  /**
   * Detect if query is likely a US location
   * Helps optimize provider selection
   */
  private isLikelyUSLocation(query: string): boolean | null {
    const lowerQuery = query.toLowerCase();

    // State abbreviations
    const stateAbbreviations = [
      'al', 'ak', 'az', 'ar', 'ca', 'co', 'ct', 'de', 'fl', 'ga',
      'hi', 'id', 'il', 'in', 'ia', 'ks', 'ky', 'la', 'me', 'md',
      'ma', 'mi', 'mn', 'ms', 'mo', 'mt', 'ne', 'nv', 'nh', 'nj',
      'nm', 'ny', 'nc', 'nd', 'oh', 'ok', 'or', 'pa', 'ri', 'sc',
      'sd', 'tn', 'tx', 'ut', 'vt', 'va', 'wa', 'wv', 'wi', 'wy'
    ];

    // Check for state abbreviations (e.g., "Seattle, WA")
    for (const state of stateAbbreviations) {
      if (lowerQuery.includes(`, ${state}`) || lowerQuery.endsWith(` ${state}`)) {
        return true;
      }
    }

    // Check for explicit country mentions (US or USA)
    if (lowerQuery.includes('usa') ||
        lowerQuery.includes('u.s.a') ||
        lowerQuery.includes('united states')) {
      return true;
    }

    // Check for explicit non-US country mentions
    const nonUSKeywords = [
      'france', 'germany', 'japan', 'china', 'uk', 'england',
      'canada', 'mexico', 'australia', 'india', 'brazil'
    ];

    for (const keyword of nonUSKeywords) {
      if (lowerQuery.includes(keyword)) {
        return false;
      }
    }

    // Default: Assume might be US (we'll try Census.gov first, then fallback)
    return null; // null means "uncertain"
  }

  /**
   * Geocode a location query with automatic multi-service fallback
   *
   * Strategy:
   * 1. If likely US: Try Census.gov first (fast, authoritative)
   * 2. Try Nominatim (worldwide, good natural language support)
   * 3. Fallback to Open-Meteo (reliable, detailed metadata)
   *
   * @param query - Location search query (e.g., "Seattle, WA", "Paris, France")
   * @param limit - Maximum number of results to return
   * @returns Array of geocoding results from the first provider that found a match
   * @throws {GeocodingNotFoundError} No provider matched, and at least one answered
   *   (empty or declined) — the query is the likely problem
   * @throws {GeocodingServiceUnavailableError} Every provider tried failed to answer —
   *   nothing looked at the query
   */
  async geocode(query: string, limit: number = 5): Promise<GeocodingResult[]> {
    const isLikelyUS = this.isLikelyUSLocation(query);
    const providers: GeocodingProvider[] = [];

    // Build provider order based on query characteristics
    if (isLikelyUS === true) {
      // Definitely US - try Census.gov first
      providers.push(this.census, this.nominatim, this.openmeteo);
      logger.debug('Provider strategy: US-optimized (Census → Nominatim → Open-Meteo)');
    } else if (isLikelyUS === false) {
      // Definitely non-US - skip Census.gov
      providers.push(this.nominatim, this.openmeteo);
      logger.debug('Provider strategy: International (Nominatim → Open-Meteo)');
    } else {
      // Uncertain - try all providers
      providers.push(this.census, this.nominatim, this.openmeteo);
      logger.debug('Provider strategy: Uncertain (Census → Nominatim → Open-Meteo)');
    }

    // One fixed-text outcome per provider tried, and whether any of them answered.
    const outcomes: string[] = [];
    let answered = false;

    // Always request at least PROVIDER_RESULT_FLOOR from upstream (providers rank
    // unreliably at limit=1), then slice to the caller's requested limit.
    const providerLimit = Math.max(limit, PROVIDER_RESULT_FLOOR);

    // Try each provider in order
    for (const provider of providers) {
      try {
        logger.debug(`Trying provider: ${provider.name}`);
        const results = await provider.geocode(query, providerLimit);

        if (results.length > 0) {
          logger.info(`Geocoding successful via ${provider.name}: ${results.length} result(s)`);
          if (provider === this.openmeteo) this.openMeteoLists.set(results[0], results);
          return results.slice(0, limit);
        }

        logger.debug(`${provider.name}: No results found`);
        answered = true;
        outcomes.push(`${provider.name} found no match`);

      } catch (error) {
        // A provider throws only GeocodingProviderFailure; anything else (a spacer
        // rejection from reserve(), outside the provider's try) gets the same fixed
        // text, so raw error text never reaches the message.
        const outcome = error instanceof GeocodingProviderFailure
          ? error.message
          : `${provider.name} is unavailable`;
        logger.debug(`${provider.name} failed: ${outcome}`);
        outcomes.push(outcome);

        // Continue to next provider
        continue;
      }
    }

    const tried = `Tried ${providers.length} provider(s): ${outcomes.join('; ')}`;

    // Every provider failed: nothing looked at the query, so give no spelling advice.
    if (!answered) {
      throw new GeocodingServiceUnavailableError(
        `Location lookup is unavailable right now, so the location could not be resolved.\n\n` +
        `${tried}\n\n` +
        `Suggestions:\n` +
        `- Retry in a minute or two\n` +
        `- Pass latitude and longitude directly; that skips location lookup`
      );
    }

    // At least one provider answered with no match (any failures stay listed).
    throw new GeocodingNotFoundError(
      `No locations found matching "${quoteCallerValue(query)}".\n\n` +
      `${tried}\n\n` +
      `Suggestions:\n` +
      `- Add more detail (e.g., "Paris, France" instead of "Paris")\n` +
      `- Check spelling\n` +
      `- Use a nearby major city\n` +
      `- Try providing coordinates directly (latitude, longitude)`
    );
  }

  /**
   * Other well-known towns with the bare name `query`, for the place that the lookup chose. Pass the
   * result object of `geocode()` itself where there is one: its list may be known already.
   *
   * Garnish: one request of `OTHER_PLACES_TIMEOUT_MS` at most, no retry, never a throw. An empty
   * selection means none. `undefined` means not known, and a caller must not keep it.
   */
  async findOtherPlaces(query: string, place: ChosenPlace): Promise<OtherPlaces | undefined> {
    if (!isBarePlaceName(query)) return { places: [], more: false };

    const known = this.openMeteoLists.get(place);
    if (known !== undefined) return selectOtherPlaces(query, place, known);

    const remaining = remainingToolBudgetMs();
    if (remaining !== undefined && remaining < OTHER_PLACES_MIN_BUDGET_MS) return undefined;

    // No await between the permit and the request (G20). Every way out settles the permit, because a
    // probe that is never settled would rest the source for good.
    const permit = this.otherPlacesBreaker?.acquire();
    if (permit === null) return undefined;
    let outcome: SourceOutcome = { kind: 'neutral' };
    try {
      const candidates = await this.openmeteo.geocode(query, MAX_CANDIDATES, OTHER_PLACES_TIMEOUT_MS);
      outcome = { kind: 'success' };
      return selectOtherPlaces(query, place, candidates);
    } catch (error) {
      if (error instanceof GeocodingProviderFailure) {
        outcome = { kind: 'failure', failure: 'transport' };
      }
      return undefined;
    } finally {
      this.settleOtherPlaces(permit, outcome);
    }
  }

  /** Tell the breaker what the request showed, and log a change of state, without the name. */
  private settleOtherPlaces(permit: Permit | undefined, outcome: SourceOutcome): void {
    const breaker = this.otherPlacesBreaker;
    if (breaker === undefined || permit === undefined) return;
    const state = breaker.settle(permit, outcome);
    const context = { service: 'OpenMeteoGeocoding', operation: 'otherPlaces', state };
    if (state === 'opened') {
      logger.warn('Optional source resting after repeated failures', {
        ...context,
        restMs: breaker.currentRestMs()
      });
    } else if (state === 'recovered') {
      logger.info('Optional source answering again', context);
    }
  }
}
