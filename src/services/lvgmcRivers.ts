/**
 * Service for the hourly water levels of the Latvian Environment, Geology and Meteorology Centre (LVĢMC) through the API
 * of the national open data portal: the list of the hydrological stations and the newest levels, both for the whole
 * country. One JSON request each, keyless.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`): it throws a fixed message and logs once; the section decides to omit itself. No
 * retry. The two readers share one circuit breaker, because they are one product. The weather values of the same portal
 * (`lvgmcObservations.ts`) have breakers of their own.
 *
 * **While the portal reloads a table its API answers 404.** That is a failure like any other; the breaker does not
 * count it.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the fixed messages, the
 * caches and their keys. `src/utils/lvgmcRivers.ts` has the two queries, parses and owns the constants. The parse runs
 * before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** The list 12 hours, or 10 minutes when it is short, and the levels 10 minutes, on the entries of the
 * measured station readings. Raw facts only: ages and choices are made at read time. A failure is never cached.
 *
 * No coordinate and no station is sent. No message or log argument carries a URL, a coordinate or a station; logs carry
 * `{ service, operation, status, code }` only.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import { createCircuitBreaker } from '../utils/circuitBreaker.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import {
  LVGMC_RIVER_LIST_UNUSABLE_MESSAGE,
  LVGMC_RIVER_MAX_RESPONSE_BYTES,
  LVGMC_RIVER_READINGS_PARAMS,
  LVGMC_RIVER_READINGS_UNUSABLE_MESSAGE,
  LVGMC_RIVER_STATIONS_PARAMS,
  LVGMC_RIVER_WHOLE_LIST_STATIONS,
  parseLvgmcRiverReadings,
  parseLvgmcRiverStations
} from '../utils/lvgmcRivers.js';
import type { NationalGaugeSource, NationalReadings, NationalStation } from '../utils/nationalGauges.js';

/** Base URL of the portal's API. */
const LVGMC_RIVERS_BASE_URL = 'https://data.gov.lv/dati/api/3/action';
const LVGMC_RIVERS_PATH = '/datastore_search';

/** Per-request cap, applied as the smaller of this and the client timeout. */
export const LVGMC_RIVER_REQUEST_TIMEOUT_MS = 5_000;

export interface LvgmcRiversServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class LvgmcRiversService implements NationalGaugeSource {
  readonly country = 'lv';
  private stations: GarnishJsonReader<NationalStation[]>;
  private readings: GarnishJsonReader<NationalReadings>;

  constructor(config: LvgmcRiversServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, LVGMC_RIVER_REQUEST_TIMEOUT_MS),
      baseUrl = LVGMC_RIVERS_BASE_URL
    } = config;
    // One object in both readers: one product, one breaker.
    const breaker = CIRCUIT_BREAKER.enabled
      ? createCircuitBreaker({
          failureThreshold: CIRCUIT_BREAKER.failureThreshold,
          restMs: CIRCUIT_BREAKER.restMs,
          maxRestMs: CIRCUIT_BREAKER.maxRestMs
        })
      : undefined;
    // Fixed messages only: never a URL, a body or a raw axios error.
    const common = (label: string) => ({
      service: 'LvgmcRivers',
      failureMessage: `${label} request failed`,
      baseUrl,
      timeoutMs: timeout,
      maxBytes: LVGMC_RIVER_MAX_RESPONSE_BYTES,
      messages: {
        tooLarge: `${label} response too large`,
        status: (s: number) => {
          if (s === 429) return `${label} rate limit exceeded`;
          if (s >= 500) return `${label} server error (status ${s})`;
          return `${label} returned status ${s}`;
        },
        timedOut: `${label} request timed out`,
        connect: 'Unable to connect to the Latvian river gauge service',
        unexpected: 'Unknown error occurred while contacting the Latvian river gauge service'
      },
      ...(breaker === undefined ? {} : { breaker, skippedMessage: `${label} request skipped: the source is resting` })
    });
    this.stations = createGarnishJsonReader<NationalStation[]>({
      ...common('Latvian river station list'),
      unusableMessage: LVGMC_RIVER_LIST_UNUSABLE_MESSAGE,
      // The clock at receipt: the dates are tested once, never at a later read of the cache.
      parse: (body) => parseLvgmcRiverStations(body, Date.now()),
      cache: new Cache(CacheConfig.maxSize)
    });
    this.readings = createGarnishJsonReader<NationalReadings>({
      ...common('Latvian river readings'),
      unusableMessage: LVGMC_RIVER_READINGS_UNUSABLE_MESSAGE,
      parse: parseLvgmcRiverReadings,
      cache: new Cache(CacheConfig.maxSize)
    });
  }

  /** The open stations of the country. */
  async getStations(): Promise<NationalStation[]> {
    // A table that is being filled again agrees with its own count (G410).
    const ttlFor = (list: NationalStation[]): number =>
      list.length < LVGMC_RIVER_WHOLE_LIST_STATIONS ? CacheConfig.ttl.measuredReadings : CacheConfig.ttl.measuredStations;
    return this.stations.pull('getStations', Cache.generateKey('lvgmc-river', 'stations'), ttlFor, () =>
      this.stations.read('getStations', LVGMC_RIVERS_PATH, { ...LVGMC_RIVER_STATIONS_PARAMS })
    );
  }

  /** The newest levels of the country, by station number. */
  async getReadings(): Promise<NationalReadings> {
    return this.readings.pull('getReadings', Cache.generateKey('lvgmc-river', 'readings'), CacheConfig.ttl.measuredReadings, () =>
      this.readings.read('getReadings', LVGMC_RIVERS_PATH, { ...LVGMC_RIVER_READINGS_PARAMS })
    );
  }
}
