/**
 * Service for the keyless Shom REFMAR tide gauges (France and its territories, `services.data.shom.fr`): the national
 * gauge list, and the last 4 hours of raw heights of one gauge.
 *
 * **Garnish, not contract.** The request, the failure mapping, the log line and the shared pull are the shared
 * reader's (`src/utils/garnishJsonReader.ts`). No retry. Shom states no request rate, so starts are 1 s apart and the
 * seam never sends one twice.
 *
 * **Three-layer split.** `src/utils/shomTideGauges.ts` builds the parameters, parses the bodies and owns the
 * constants. The parse runs before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** The list 24 hours (10 minutes when it is short or has a damaged row, so that a gauge
 * missing from it is not missed for a day): metadata only. The readings 5 minutes by gauge number, an
 * answer with no rows too. A failure is never cached. Age and choice are worked out by the caller.
 *
 * **The readings are read as text, not JSON**: only the text form names the zero of the heights beside them. Shom
 * labels both forms `text/html`, so the content type proves nothing. The gauge's full record would name the zero
 * too, but holds names and mail addresses, and is not read.
 *
 * No message or log argument carries a URL, a coordinate, a gauge number or name.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { createGarnishJsonReader, type GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { RequestSpacer } from '../utils/requestSpacer.js';
import {
  SHOM_LIST_MAX_RESPONSE_BYTES,
  SHOM_READINGS_MAX_RESPONSE_BYTES,
  SHOM_SHORT_LIST,
  SHOM_UNUSABLE_MESSAGE,
  parseShomGauges,
  parseShomReadings,
  shomReadingParams,
  type ShomGauge,
  type ShomGaugeList,
  type ShomReadings
} from '../utils/shomTideGauges.js';

/** What is left of a caller's wait, in ms. `0`: it has ended. */
type RemainingMs = () => number;
const FOREVER: RemainingMs = () => Infinity;

const SHOM_BASE_URL = 'https://services.data.shom.fr';
const LIST_PATH = '/maregraphie/service/tidegauges';
const READINGS_PATH = '/maregraphie/observation/txt';

/** Per-request cap, applied as the smaller of this and the client timeout. Answers took 0.3 to 3.9 s. */
export const SHOM_REQUEST_TIMEOUT_MS = 10_000;
/** Request starts are at least this far apart. */
export const SHOM_MIN_INTERVAL_MS = 1_000;

export interface ShomServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
  /** Spacing override for tests. */
  minIntervalMs?: number;
}

export class ShomService {
  private listCache: Cache<ShomGaugeList>;
  private readingCache: Cache<ShomReadings>;
  private listReader: GarnishJsonReader<ShomGaugeList>;
  private readingReader: GarnishJsonReader<ShomReadings>;
  private spacer: RequestSpacer;
  /** The callers of each pull: what is left of the wait of each one. */
  private waiting = new Map<string, Set<RemainingMs>>();

  constructor(config: ShomServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, SHOM_REQUEST_TIMEOUT_MS),
      baseUrl = SHOM_BASE_URL,
      minIntervalMs = SHOM_MIN_INTERVAL_MS
    } = config;

    this.listCache = new Cache(CacheConfig.maxSize);
    this.readingCache = new Cache(CacheConfig.maxSize);
    this.spacer = new RequestSpacer(minIntervalMs);

    const shared = {
      service: 'Shom',
      failureMessage: 'Shom tide gauge request failed',
      baseUrl,
      timeoutMs: timeout,
      repeatOnReset: false as const,
      wholeOnly: true as const,
      messages: {
        tooLarge: 'Shom tide gauge response too large',
        status: (s: number) => {
          if (s === 429) {
            return 'Shom tide gauge rate limit exceeded';
          }
          if (s >= 500) {
            return `Shom tide gauge server error (status ${s})`;
          }
          return `Shom tide gauge service returned status ${s}`;
        },
        timedOut: 'Shom tide gauge request timed out',
        connect: 'Unable to connect to the Shom tide gauge service',
        unexpected: 'Unknown error occurred while contacting the Shom tide gauge service'
      },
      unusableMessage: SHOM_UNUSABLE_MESSAGE
    };
    this.listReader = createGarnishJsonReader<ShomGaugeList>({
      ...shared,
      maxBytes: SHOM_LIST_MAX_RESPONSE_BYTES,
      parse: parseShomGauges,
      cache: this.listCache
    });
    this.readingReader = createGarnishJsonReader<ShomReadings>({
      ...shared,
      accept: 'text/plain',
      maxBytes: SHOM_READINGS_MAX_RESPONSE_BYTES,
      parse: (body) => parseShomReadings(body, Date.now()),
      cache: this.readingCache
    });
  }

  /**
   * Runs `pull` with the caller on the list of those that wait for `key`. `start` reserves the slot of its request, and
   * refuses one that no caller would still wait for: callers share a pull, so the end of one wait does not stop it.
   */
  private async whileWaiting<T>(
    key: string,
    remainingMs: RemainingMs,
    pull: (start: () => Promise<void>) => Promise<T>
  ): Promise<T> {
    const callers = this.waiting.get(key) ?? new Set<RemainingMs>();
    // A function of its own, so that two callers with the same one count as two.
    const caller = (): number => remainingMs();
    callers.add(caller);
    this.waiting.set(key, callers);
    try {
      return await pull(() => this.spacer.reserve(undefined, (ms) => [...callers].some((left) => left() > ms)));
    } finally {
      callers.delete(caller);
      if (callers.size === 0 && this.waiting.get(key) === callers) this.waiting.delete(key);
    }
  }

  /**
   * Every usable gauge of the national list. Tells Shom nothing about the place. `remainingMs` is what is left of the
   * caller's wait; without it the caller waits to the end.
   */
  async getGauges(remainingMs: RemainingMs = FOREVER): Promise<ShomGauge[]> {
    const key = Cache.generateKey('shom', 'gauges');
    const { gauges } = await this.whileWaiting(key, remainingMs, (start) => this.listReader.pull(
      'getGauges',
      key,
      (list) =>
        list.damagedRows > 0 || list.gauges.length < SHOM_SHORT_LIST
          ? CacheConfig.ttl.shomShortList
          : CacheConfig.ttl.shomGauges,
      async () => {
        await start();
        const list = await this.listReader.read('getGauges', LIST_PATH, {});
        if (list.damagedRows > 0) {
          logger.warn('Shom tide gauge list has damaged rows; held for a short time', {
            service: 'Shom',
            operation: 'getGauges',
            damagedRows: list.damagedRows,
            securityEvent: false
          });
        }
        return list;
      }
    ));
    return gauges;
  }

  /** The last 4 hours of one gauge. `id` comes from `getGauges`, which keeps digits only. `remainingMs` as there. */
  async getReadings(id: string, remainingMs: RemainingMs = FOREVER): Promise<ShomReadings> {
    const key = Cache.generateKey('shom', 'readings', id);
    return this.whileWaiting(key, remainingMs, (start) => this.readingReader.pull(
      'getReadings',
      key,
      CacheConfig.ttl.shomReadings,
      async () => {
        await start();
        return this.readingReader.read('getReadings', `${READINGS_PATH}/${id}`, shomReadingParams(Date.now()));
      }
    ));
  }
}
