/**
 * Service for interacting with NIFC (National Interagency Fire Center) ArcGIS REST API
 */

import axios, { AxiosInstance } from 'axios';
import type { NIFCQueryResponse, NIFCIncidentResponse } from '../types/wildfire.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { validateLatitude, validateLongitude } from '../utils/validation.js';
import { logger, redactCoordinatesForLogging, describeErrorForLogging } from '../utils/logger.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';

/** Fixed message for an HTTP 200 whose body is not a fire-perimeter feature list (G4). */
const UNEXPECTED_RESPONSE_MESSAGE = 'NIFC service returned an unexpected response.';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Is a FeatureServer 200 body a feature list? A plain object, no ArcGIS
 * `error` key, `features` an array of plain objects (the handler reads
 * `feature.attributes` on each one), and `exceededTransferLimit` absent or a
 * boolean: the handler reads it as the page-cut signal, so a `null`, `0`, `""`
 * or object there is a shape it does not recognise, not a complete page.
 * `{ features: [] }` is the honest empty.
 */
function isFeatureListEnvelope(body: unknown): body is NIFCQueryResponse & NIFCIncidentResponse {
  return isPlainObject(body)
    && body.error === undefined
    && Array.isArray(body.features)
    && body.features.every(isPlainObject)
    && (body.exceededTransferLimit === undefined || typeof body.exceededTransferLimit === 'boolean');
}

/** Steps per degree (4 dp). Both layers' boxes are rounded to it, outward, for the cache key and the request. */
const BOX_SCALE = 1e4;

/** The largest 4 dp value not above `value`: a west or south edge, moved outward. */
function floorToBoxStep(value: number): number {
  const steps = Math.floor(value * BOX_SCALE);
  const rounded = steps / BOX_SCALE;
  // `value * 1e4` can round up to a whole number; step back so the edge never moves inward.
  return rounded > value ? (steps - 1) / BOX_SCALE : rounded;
}

/** The smallest 4 dp value not below `value`: an east or north edge, moved outward. */
function ceilToBoxStep(value: number): number {
  const steps = Math.ceil(value * BOX_SCALE);
  const rounded = steps / BOX_SCALE;
  return rounded < value ? (steps + 1) / BOX_SCALE : rounded;
}

/**
 * Response-size cap, shared by both layers this service reads (perimeters and incident locations).
 * Design sweep 2026-11-27: the perimeter query with no bounding box (every current US perimeter) was
 * 1,070,545 decoded bytes. ≥ 8×, rounded up to a multiple of 4 MiB. The incident-location query is
 * smaller per row and is bounded by the publisher's 2,000-row page.
 */
const NIFC_MAX_RESPONSE_BYTES = 12 * 1024 * 1024;

export interface NIFCServiceConfig {
  baseURL?: string;
  timeout?: number;
}

export class NIFCService {
  private client: AxiosInstance;
  private cache: Cache;
  /** Concurrent same-key pulls join one promise through `sharedPull` only. The layer is in the key. */
  private inFlight = new Map<string, Promise<unknown>>();

  // NIFC WFIGS Feature Server URL for current fire perimeters
  private readonly featureServerUrl = 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters_Current/FeatureServer/0';

  // NIFC WFIGS current incident locations: one point per reported incident, with or without an outline
  private readonly incidentServerUrl = 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Incident_Locations_Current/FeatureServer/0';

  constructor(config: NIFCServiceConfig = {}) {
    const {
      timeout = CacheConfig.apiTimeoutMs
    } = config;

    this.cache = new Cache(CacheConfig.maxSize);

    this.client = axios.create({
      timeout,
      headers: {
        'Accept': 'application/json'
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: NIFC_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });
  }

  /**
   * Get cache statistics
   */
  getCacheStats() {
    return this.cache.getStats();
  }

  /**
   * Clear the cache
   */
  clearCache(): void {
    this.cache.clear();
  }

  /**
   * Query fire perimeters within a bounding box. The box is rounded outward to 4 dp, so the answer
   * can hold a fire just outside it. Equal calls in flight share one request, so an older answer
   * never replaces a newer one in the cache.
   * @param west Western longitude boundary
   * @param south Southern latitude boundary
   * @param east Eastern longitude boundary
   * @param north Northern latitude boundary
   * @returns Fire perimeter features within the bounding box
   * @throws {Error} `NIFC service returned an unexpected response.` for an
   *   HTTP 200 whose body is not a feature list (never cached)
   */
  async queryFirePerimeters(
    west: number,
    south: number,
    east: number,
    north: number
  ): Promise<NIFCQueryResponse> {
    // Validate bounding box
    validateLongitude(west);
    validateLongitude(east);
    validateLatitude(south);
    validateLatitude(north);

    if (west >= east) {
      throw new Error('Invalid bounding box: west longitude must be less than east longitude');
    }
    if (south >= north) {
      throw new Error('Invalid bounding box: south latitude must be less than north latitude');
    }

    // Rounded outward once, and the same edges are both the key and the request. A key rounded
    // to the nearest step could stand for a smaller box than the next caller's: a hit would then
    // miss a fire between the two (codex-B1). The handler filters by radius afterwards, so the
    // slightly larger box is safe. The box stays within range: ±180 and ±90 are whole steps.
    const boxWest = floorToBoxStep(west);
    const boxSouth = floorToBoxStep(south);
    const boxEast = ceilToBoxStep(east);
    const boxNorth = ceilToBoxStep(north);
    const cacheKey = Cache.generateKey('nifc-fire-perimeters', `${boxWest},${boxSouth},${boxEast},${boxNorth}`);
    const cached = CacheConfig.enabled ? this.cache.get(cacheKey) : undefined;
    if (cached) {
      // Redact bounding box coordinates for privacy
      const sw = redactCoordinatesForLogging(south, west);
      const ne = redactCoordinatesForLogging(north, east);
      logger.info('NIFC cache hit', {
        bbox: `${sw.lon},${sw.lat},${ne.lon},${ne.lat}`
      });
      return cached as NIFCQueryResponse;
    }

    // No `await` between the cache read and the join (G20). The write is inside the pull.
    return sharedPull(
      this.inFlight,
      cacheKey,
      async () => {
        const result = await this.queryFeatureServer(boxWest, boxSouth, boxEast, boxNorth);
        if (CacheConfig.enabled) {
          // Cached for CacheConfig.ttl.firePerimeters (WFIGS refresh cadence)
          this.cache.set(cacheKey, result, CacheConfig.ttl.firePerimeters);
        }
        return result;
      },
      () => this.failSpentBudget()
    );
  }

  /**
   * Query the NIFC ArcGIS Feature Server
   */
  private async queryFeatureServer(
    west: number,
    south: number,
    east: number,
    north: number
  ): Promise<NIFCQueryResponse> {
    const body = await this.requestFeatureServer(west, south, east, north, this.featureServerUrl, this.outlineParams(west, south, east, north));

    // ArcGIS reports a query error as HTTP 200 with an `error` object and no
    // `features` (measured live 2026-11-25). That is an error, never an empty
    // list (G4). Thrown outside the request `catch`, so it is never mapped to
    // `Failed to query NIFC fire perimeters.`, and before the `cache.set` in
    // `queryFirePerimeters`'s shared pull (`ttl.firePerimeters`), so it is never cached.
    // Nothing from the body is logged.
    if (!isFeatureListEnvelope(body)) {
      logger.warn('NIFC returned an unexpected response', { status: 200, securityEvent: true });
      throw new Error(UNEXPECTED_RESPONSE_MESSAGE);
    }

    logger.info('NIFC query complete', {
      featureCount: body.features?.length || 0,
      exceeded: body.exceededTransferLimit || false
    });

    return body;
  }

  /**
   * The outline layer's query parameters. Order and values are pinned by a test: the request
   * URL, and so its upstream cache behaviour, must not change.
   */
  private outlineParams(west: number, south: number, east: number, north: number): URLSearchParams {
    return new URLSearchParams({
      f: 'json', // Response format
      geometry: `${west},${south},${east},${north}`, // Bounding box
      geometryType: 'esriGeometryEnvelope',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: '*', // Return all fields
      returnGeometry: 'true',
      returnCentroid: 'false',
      returnExceededLimitFeatures: 'false',
      maxAllowableOffset: '0.0001', // Simplify geometry slightly for performance
      where: '1=1' // No additional filters (query all active fires)
    });
  }

  /**
   * The incident-location layer's query parameters: points only, planned burns left out
   * (a row with no category is kept), the eight fields the answer reads, in WGS84.
   */
  private incidentParams(west: number, south: number, east: number, north: number): URLSearchParams {
    return new URLSearchParams({
      f: 'json',
      geometry: `${west},${south},${east},${north}`,
      geometryType: 'esriGeometryEnvelope',
      spatialRel: 'esriSpatialRelIntersects',
      outSR: '4326',
      returnGeometry: 'true',
      where: "IncidentTypeCategory IS NULL OR IncidentTypeCategory <> 'RX'",
      outFields: 'IrwinID,IncidentName,IncidentTypeCategory,IncidentSize,PercentContained,FireDiscoveryDateTime,InitialLatitude,InitialLongitude'
    });
  }

  /**
   * Query the incident-location layer within a bounding box: every reported non-planned-burn
   * incident point, with or without a mapped outline. Same box checks, outward rounding, shared
   * request, envelope check and fixed errors as `queryFirePerimeters`; the whole answer is cached
   * unfiltered.
   * @throws {Error} `NIFC service returned an unexpected response.` for an HTTP 200 whose body
   *   is not a feature list (never cached)
   */
  async queryIncidentLocations(
    west: number,
    south: number,
    east: number,
    north: number
  ): Promise<NIFCIncidentResponse> {
    validateLongitude(west);
    validateLongitude(east);
    validateLatitude(south);
    validateLatitude(north);

    if (west >= east) {
      throw new Error('Invalid bounding box: west longitude must be less than east longitude');
    }
    if (south >= north) {
      throw new Error('Invalid bounding box: south latitude must be less than north latitude');
    }

    // Rounded outward once for both the key and the request, as in `queryFirePerimeters`.
    const boxWest = floorToBoxStep(west);
    const boxSouth = floorToBoxStep(south);
    const boxEast = ceilToBoxStep(east);
    const boxNorth = ceilToBoxStep(north);
    const cacheKey = Cache.generateKey('nifc-incident-locations', `${boxWest},${boxSouth},${boxEast},${boxNorth}`);
    const cached = CacheConfig.enabled ? this.cache.get(cacheKey) : undefined;
    if (cached) {
      const sw = redactCoordinatesForLogging(south, west);
      const ne = redactCoordinatesForLogging(north, east);
      logger.info('NIFC cache hit', {
        bbox: `${sw.lon},${sw.lat},${ne.lon},${ne.lat}`,
        layer: 'incidents'
      });
      return cached as NIFCIncidentResponse;
    }

    // No `await` between the cache read and the join (G20). The write is inside the pull.
    return sharedPull(
      this.inFlight,
      cacheKey,
      async () => {
        const result = await this.queryIncidentServer(boxWest, boxSouth, boxEast, boxNorth);
        if (CacheConfig.enabled) {
          // Cached for CacheConfig.ttl.firePerimeters (the same WFIGS refresh cadence)
          this.cache.set(cacheKey, result, CacheConfig.ttl.firePerimeters);
        }
        return result;
      },
      () => this.failSpentBudget('incidents')
    );
  }

  private async queryIncidentServer(
    west: number,
    south: number,
    east: number,
    north: number
  ): Promise<NIFCIncidentResponse> {
    const body = await this.requestFeatureServer(
      west, south, east, north, this.incidentServerUrl, this.incidentParams(west, south, east, north), 'incidents'
    );

    // Same refusal as the outline layer (G4), outside the request `catch` and before any cache write.
    if (!isFeatureListEnvelope(body)) {
      logger.warn('NIFC returned an unexpected response', { status: 200, securityEvent: true, layer: 'incidents' });
      throw new Error(UNEXPECTED_RESPONSE_MESSAGE);
    }

    logger.info('NIFC query complete', {
      featureCount: body.features?.length || 0,
      exceeded: body.exceededTransferLimit || false,
      layer: 'incidents'
    });

    return body;
  }

  /**
   * The FeatureServer request alone: the raw response body, or a fixed-message error.
   * `layer` is added to the log lines of the incident layer only; the outline layer's are unchanged.
   */
  private async requestFeatureServer(
    west: number,
    south: number,
    east: number,
    north: number,
    serverUrl: string,
    params: URLSearchParams,
    layer?: 'incidents'
  ): Promise<unknown> {
    const layerField = layer ? { layer } : {};
    try {
      const url = `${serverUrl}/query?${params.toString()}`;

      // Redact bounding box coordinates for privacy
      const sw = redactCoordinatesForLogging(south, west);
      const ne = redactCoordinatesForLogging(north, east);
      logger.info(layer ? 'Querying NIFC incident locations' : 'Querying NIFC fire perimeters', {
        bbox: `${sw.lon},${sw.lat},${ne.lon},${ne.lat}`,
        url: serverUrl,
        ...layerField
      });

      const response = await this.client.get<unknown>(url);
      return response.data;
    } catch (error) {
      this.failRequest(error, layer);
    }
  }

  /**
   * The one failure path of a request: one log line with no URL and no upstream text, then a
   * fixed message.
   */
  private failRequest(error: unknown, layer?: 'incidents'): never {
    const layerField = layer ? { layer } : {};
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    logger.error('NIFC query failed', undefined, { ...describeErrorForLogging(error), status, ...layerField });

    // Every message is fixed text: transport and upstream wording never reach
    // the user. Timeouts first, then the shared connection-failure set (G138).
    if (axios.isAxiosError(error)) {
      // An oversize answer carries no `response`. Gated on the code *and* the message: another
      // ERR_BAD_RESPONSE keeps the generic fixed text at the end. Contract path: it throws, never "no fires".
      if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
        throw new Error('NIFC service response too large.');
      }
      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        throw new Error('NIFC service request timed out. The service may be temporarily unavailable.');
      }
      if (isConnectionFailureCode(error.code)) {
        throw new Error('Unable to connect to the NIFC service. The service may be unreachable from this network.');
      }
      if (status === 400) {
        throw new Error('Invalid query parameters for NIFC service.');
      }
      if (status === 503) {
        throw new Error('NIFC service is temporarily unavailable. Please try again later.');
      }
      if (typeof status === 'number') {
        throw new Error(`NIFC service returned HTTP ${status}.`);
      }
    }

    throw new Error('Failed to query NIFC fire perimeters.');
  }

  /**
   * The answer for a caller whose tool budget is spent: the same as a request timeout. The mapper
   * reads a code only from an axios error, so the synthetic timeout carries the axios mark.
   */
  private failSpentBudget(layer?: 'incidents'): never {
    return this.failRequest(Object.assign(budgetTimeoutError(), { isAxiosError: true as const }), layer);
  }
}
