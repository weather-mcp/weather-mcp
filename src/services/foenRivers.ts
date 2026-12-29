/**
 * Service for the river and lake gauges of the Swiss Federal Office for the Environment (FOEN / BAFU) on its data
 * platform: the national station list, and the 10-minute means of a few stations. One GraphQL query each, by POST,
 * keyless.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails the tool
 * call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`): it throws a fixed message and logs once; the section decides to omit itself. No
 * retry. The two readers share one circuit breaker, because they are one product.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the fixed messages, the
 * caches and their keys. `src/utils/foenRivers.ts` has the queries, parses and owns the constants. The parse runs before
 * the cache write, so an unusable answer is never cached.
 *
 * **Slow.** The values of 12 stations took 5 seconds. The request may take 15, longer than the section waits, so that a
 * late answer fills the cache for the next call.
 *
 * **The publisher's 10 minutes.** FOEN's conditions ask for current data to be loaded at most every 10 minutes. So both
 * answers are held that long with `CACHE_ENABLED=false` too (`keepWhenCacheOff`). With the cache on the list is held for
 * 12 hours, or 10 minutes when it is short. A failure is never held.
 *
 * **One hold and one pull for each station.** Two places near each other ask for sets that overlap, and a key for the
 * whole set would load the common stations twice. So a call asks only for the stations that are not held and not on their
 * way, in one request. A station that gave no rows is held too.
 *
 * **Privacy.** No coordinate is sent. The station numbers are, and they show FOEN the area. Each is tested before it goes
 * into a query or a key (G5). No message or log argument carries a URL, a coordinate, a station or a river; logs carry
 * `{ service, operation, status, code }` only.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import { createCircuitBreaker } from '../utils/circuitBreaker.js';
import {
  FOEN_LIST_MAX_RESPONSE_BYTES,
  FOEN_LIST_UNUSABLE_MESSAGE,
  FOEN_READINGS_MAX_RESPONSE_BYTES,
  FOEN_READINGS_UNUSABLE_MESSAGE,
  FOEN_STATIONS_QUERY,
  FOEN_WHOLE_LIST_STATIONS,
  foenReadingsQuery,
  isFoenStationId,
  parseFoenReadings,
  parseFoenStations
} from '../utils/foenRivers.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { logger } from '../utils/logger.js';
import { markLogged } from '../utils/loggedFailure.js';
import type { NationalReadings, NationalStation, NationalStationSeries, NumberedGaugeSource } from '../utils/nationalGauges.js';
import { budgetTimeoutError, sharedPull } from '../utils/sharedPull.js';

const FOEN_BASE_URL = 'https://data.bafu.admin.ch';
const FOEN_PATH = '/api';

/** Per-request cap, applied as the smaller of this and the client timeout. */
export const FOEN_REQUEST_TIMEOUT_MS = 15_000;

/** Fewest stations that the hold has room for, whatever `CACHE_MAX_SIZE` is (253 in service seen). */
export const FOEN_HELD_STATIONS_MIN = 1_000;
const READINGS_LABEL = 'Swiss river readings';

export interface FoenRiversServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class FoenRiversService implements NumberedGaugeSource {
  readonly country = 'ch';
  readonly byStation = true;
  private stations: GarnishJsonReader<NationalStation[]>;
  private readings: GarnishJsonReader<NationalReadings>;
  /** The series by station; an empty object for a station that gave no rows. */
  private readonly held = new Cache<NationalStationSeries>(Math.max(CacheConfig.maxSize, FOEN_HELD_STATIONS_MIN));
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(config: FoenRiversServiceConfig = {}) {
    const { timeout = Math.min(CacheConfig.apiTimeoutMs, FOEN_REQUEST_TIMEOUT_MS), baseUrl = FOEN_BASE_URL } = config;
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
      service: 'FoenRivers',
      failureMessage: `${label} request failed`,
      baseUrl,
      timeoutMs: timeout,
      method: 'post' as const,
      keepWhenCacheOff: true as const,
      messages: {
        tooLarge: `${label} response too large`,
        status: (s: number) => {
          if (s === 429) return `${label} rate limit exceeded`;
          if (s >= 500) return `${label} server error (status ${s})`;
          return `${label} returned status ${s}`;
        },
        timedOut: `${label} request timed out`,
        connect: 'Unable to connect to the Swiss river gauge service',
        unexpected: 'Unknown error occurred while contacting the Swiss river gauge service'
      },
      ...(breaker === undefined ? {} : { breaker, skippedMessage: `${label} request skipped: the source is resting` })
    });
    this.stations = createGarnishJsonReader<NationalStation[]>({
      ...common('Swiss river station list'),
      unusableMessage: FOEN_LIST_UNUSABLE_MESSAGE,
      maxBytes: FOEN_LIST_MAX_RESPONSE_BYTES,
      parse: parseFoenStations,
      cache: new Cache(CacheConfig.maxSize)
    });
    this.readings = createGarnishJsonReader<NationalReadings>({
      ...common(READINGS_LABEL),
      unusableMessage: FOEN_READINGS_UNUSABLE_MESSAGE,
      maxBytes: FOEN_READINGS_MAX_RESPONSE_BYTES,
      // Every read brings the parser of its own stations.
      parse: () => {
        throw new Error(FOEN_READINGS_UNUSABLE_MESSAGE);
      },
      // Not used: only `read` is called, and `held` has the values.
      cache: new Cache(CacheConfig.maxSize)
    });
  }

  /** The stations in service. */
  async getStations(): Promise<NationalStation[]> {
    const ttlFor = (list: NationalStation[]): number =>
      CacheConfig.enabled && list.length >= FOEN_WHOLE_LIST_STATIONS
        ? CacheConfig.ttl.measuredStations
        : CacheConfig.ttl.foenRivers;
    return this.stations.pull('getStations', Cache.generateKey('foen-river', 'stations'), ttlFor, () =>
      this.stations.read('getStations', FOEN_PATH, { query: FOEN_STATIONS_QUERY })
    );
  }

  /**
   * The levels and discharges of these stations, by station number. One request for those that are not held and not on
   * their way. When one of the requests it waits on fails, the call fails with that error; what came is held.
   */
  async getReadings(stationIds: readonly string[]): Promise<NationalReadings> {
    const ids = [...new Set(stationIds)].sort();
    if (ids.length === 0 || !ids.every(isFoenStationId)) throw new Error('Swiss river station number is not usable');

    const missing: string[] = [];
    let request: Promise<NationalReadings> | undefined;
    const load = async (id: string, key: string): Promise<NationalStationSeries> => {
      missing.push(id);
      // The request starts in a microtask, when every station of this call has been looked at. The window is made then.
      request ??= Promise.resolve().then(() =>
        this.readings.read('getReadings', FOEN_PATH, { query: foenReadingsQuery(missing, Date.now()) }, (body) =>
          parseFoenReadings(body, missing)
        )
      );
      const series = (await request).get(id) ?? {};
      this.held.set(key, series, CacheConfig.ttl.foenRivers);
      return series;
    };
    // One log line for the call, not one for each station.
    let late: Error | undefined;
    const budgetSpent = (): never => {
      late ??= this.budgetFailure();
      throw late;
    };

    // No await between the look at the hold and the join (G20).
    const series = await Promise.all(
      ids.map((id) => {
        const key = Cache.generateKey('foen-river', id);
        return this.held.get(key) ?? sharedPull(this.inFlight, key, () => load(id, key), budgetSpent);
      })
    );
    return new Map(
      ids.flatMap((id, i) => {
        const { level, flow } = series[i]!;
        return level === undefined && flow === undefined ? [] : [[id, series[i]!] as const];
      })
    );
  }

  /** The answer to a caller whose tool budget is spent: the text and the log line of a request timeout. */
  private budgetFailure(): Error {
    const { code } = budgetTimeoutError();
    logger.warn(`${READINGS_LABEL} request failed`, { service: 'FoenRivers', operation: 'getReadings', status: undefined, code });
    const thrown = new Error(`${READINGS_LABEL} request timed out`);
    markLogged(thrown);
    return thrown;
  }
}
