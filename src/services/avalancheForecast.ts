/**
 * Service for the avalanche forecast of the Norwegian Water Resources and Energy Directorate (NVE), keyless,
 * published under NLOD (compatible with CC BY 3.0). `get_alerts` shows it for mainland Norway and Svalbard.
 *
 * **Contract.** A failure is an `AvalancheForecastError` with one of six fixed reasons. It is never an empty
 * answer, never cached and never answered from an older forecast. There is no retry here. A day that could not be
 * read is part of an answer and says so, and such an answer is not cached.
 *
 * **NVE gets a region number and dates, never a coordinate.** The list of regions is asked whole, the point is
 * matched to an outline on this computer (`src/utils/avalancheForecast.ts`), and then the rows of that one region
 * are asked. `Warning/Coordinate` would save a request a day and would send the point.
 *
 * Terms (read 2026-12-26): free to use, no key, no registration, no request limit stated, no robots file on this
 * host. A version of the interface lives at least 6 months after a newer one and is then deleted without notice, so
 * the version stands in one constant; after a deletion every call is a stated failure.
 *
 * Seen 2026-12-26: 350 KB for the regions, 8 KB for one region's three days, no usable cache header, and HTTP 500
 * for an unknown region number.
 */

import axios, { AxiosInstance } from 'axios';
import type { NveRegion, NveWarning } from '../types/avalanche.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isAxiosLikeError, mapRequestFailure } from '../utils/fixedTextErrorMapper.js';
import {
  AVALANCHE_LINK,
  AVALANCHE_MAX_REGIONS,
  osloDates,
  readDays,
  readRegions,
  regionAt,
  type AvalancheDay,
  type AvalancheRegion,
  type AvalancheRegionList
} from '../utils/avalancheForecast.js';

const NVE_ORIGIN = 'https://api01.nve.no';
const NVE_PATH = '/hydrology/forecast/avalanche/v6.3.2/api';
/** English, as far as NVE translates. */
const LANGUAGE = 2;

/** Measured 2026-12-26: 350 KB, so this is over 8 times that. */
export const AVALANCHE_REGIONS_MAX_RESPONSE_BYTES = 3 * 1024 * 1024;
/** Measured 2026-12-26: 8 KB for three days, and 243 KB for two days of all 46 regions. */
export const AVALANCHE_FORECAST_MAX_RESPONSE_BYTES = 1024 * 1024;

export type AvalancheFailureReason =
  | 'timed out'
  | 'could not connect'
  | 'too large'
  | 'rate limit'
  | 'not available'
  | 'unreadable answer';

/** The one failure of this service. Outside `ApiServiceName`, as for the other peripheral services. */
export class AvalancheForecastError extends Error {
  constructor(readonly reason: AvalancheFailureReason) {
    super(
      `NVE's avalanche forecast could not be read (${reason}), so a warning may be in force. ` +
      `This is not an all-clear. Look here: ${AVALANCHE_LINK}`
    );
    this.name = 'AvalancheForecastError';
  }
}

export type AvalancheForecast =
  | { state: 'outside' }
  | { state: 'region'; region: AvalancheRegion; days: readonly AvalancheDay[] };

export interface AvalancheForecastServiceConfig {
  timeout?: number;
  /** For a local test server. The versioned path stays in this file. */
  origin?: string;
}

export class AvalancheForecastService {
  private regionsClient: AxiosInstance;
  private forecastClient: AxiosInstance;
  private base: string;
  private regionsCache: Cache<AvalancheRegionList>;
  private daysCache: Cache<readonly AvalancheDay[]>;
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: AvalancheForecastServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, origin = NVE_ORIGIN } = config;

    this.base = origin + NVE_PATH;
    this.regionsCache = new Cache(CacheConfig.maxSize);
    this.daysCache = new Cache(CacheConfig.maxSize);
    this.regionsClient = axios.create({
      timeout,
      headers: { Accept: 'application/json' },
      maxRedirects: 0,
      maxContentLength: AVALANCHE_REGIONS_MAX_RESPONSE_BYTES,
      maxBodyLength: AVALANCHE_REGIONS_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
    this.forecastClient = axios.create({
      timeout,
      headers: { Accept: 'application/json' },
      maxRedirects: 0,
      maxContentLength: AVALANCHE_FORECAST_MAX_RESPONSE_BYTES,
      maxBodyLength: AVALANCHE_FORECAST_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** NVE's published levels for today and the next two days in Norway, for the region that holds the point. */
  async getForecastAt(latitude: number, longitude: number): Promise<AvalancheForecast> {
    // Once, before any wait, so that the days asked are the days of this call.
    const dates = osloDates(Date.now());
    const region = regionAt(await this.getRegions(), latitude, longitude);
    if (region === 'outside') {
      return { state: 'outside' };
    }
    // In no region that could be read, while another could not: the point may be in that one.
    if (region === 'unknown') {
      logger.warn('NVE avalanche region not known', { service: 'NVE' });
      throw new AvalancheForecastError('unreadable answer');
    }
    return { state: 'region', region, days: await this.getRegionDays(region.id, dates) };
  }

  /** Every region with its outline. One request. A list that is not whole is an answer, and it is not cached. */
  async getRegions(): Promise<AvalancheRegionList> {
    const cacheKey = Cache.generateKey('nve-avalanche', 'regions');
    const held = CacheConfig.enabled ? this.regionsCache.get(cacheKey) : undefined;
    if (held) {
      return held;
    }
    return sharedPull(this.inFlight, cacheKey, () => this.pullRegions(cacheKey), () => this.failRequest(budgetTimeoutError()));
  }

  /** One outcome for each of `dates`, which follow each other. One request. */
  async getRegionDays(regionId: number, dates: readonly string[]): Promise<readonly AvalancheDay[]> {
    // The first date is in the key, so after midnight in Norway yesterday's rows are not found.
    const cacheKey = Cache.generateKey('nve-avalanche', 'days', regionId, dates[0], dates.length);
    const held = CacheConfig.enabled ? this.daysCache.get(cacheKey) : undefined;
    if (held) {
      return held;
    }
    return sharedPull(
      this.inFlight,
      cacheKey,
      () => this.pullDays(cacheKey, regionId, dates),
      () => this.failRequest(budgetTimeoutError())
    );
  }

  private async pullRegions(cacheKey: string): Promise<AvalancheRegionList> {
    let response;
    try {
      response = await this.regionsClient.get<NveRegion[]>(`${this.base}/Region/0`);
    } catch (error) {
      this.failRequest(error);
    }
    const list = readRegions(response.data);
    if (list === undefined) {
      this.failBody(response.status);
    }
    if (list.trimmed) {
      logger.warn('NVE avalanche region list exceeds max entries', {
        service: 'NVE',
        maxEntries: AVALANCHE_MAX_REGIONS,
        securityEvent: true
      });
    }
    if (CacheConfig.enabled && list.whole) {
      this.regionsCache.set(cacheKey, list, CacheConfig.ttl.avalancheRegions);
    }
    return list;
  }

  private async pullDays(cacheKey: string, regionId: number, dates: readonly string[]): Promise<readonly AvalancheDay[]> {
    let response;
    try {
      response = await this.forecastClient.get<NveWarning[]>(
        `${this.base}/Warning/Region/${regionId}/${LANGUAGE}/${dates[0]}/${dates[dates.length - 1]}`
      );
    } catch (error) {
      this.failRequest(error);
    }
    const days = readDays(response.data, regionId, dates);
    if (days === undefined) {
      this.failBody(response.status);
    }
    const allRead = days.every(day => (day.state === 'rated' ? !day.mayBeHigher : day.state === 'none'));
    if (!allRead) {
      logger.warn('NVE avalanche forecast has a day that could not be read', { service: 'NVE' });
    } else if (CacheConfig.enabled) {
      this.daysCache.set(cacheKey, days, CacheConfig.ttl.alerts);
    }
    return days;
  }

  /** An answer came and does not hold what was asked. */
  private failBody(status: number | undefined): never {
    logger.warn('NVE avalanche answer not usable', { service: 'NVE', status });
    throw new AvalancheForecastError('unreadable answer');
  }

  /** Log status and code only: an address holds the region number. */
  private failRequest(error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    const status = failure?.response?.status;
    logger.warn('NVE avalanche request failed', {
      service: 'NVE',
      ...(status !== undefined ? { status } : {}),
      ...(failure?.code !== undefined ? { code: failure.code } : {})
    });
    throw new AvalancheForecastError(failureReason(error));
  }
}

function failureReason(error: unknown): AvalancheFailureReason {
  const texts = {
    tooLarge: 'too large',
    timedOut: 'timed out',
    connect: 'could not connect',
    unexpected: 'not available'
  } as const satisfies Record<string, AvalancheFailureReason>;
  // The mapper decides the branch and gives back one of the texts it was handed.
  return mapRequestFailure(error, {
    ...texts,
    status: code => (code === 429 ? 'rate limit' : 'not available') satisfies AvalancheFailureReason
  }).message as AvalancheFailureReason;
}
