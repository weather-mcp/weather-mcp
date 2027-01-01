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
      parse: parseShomReadings,
      cache: this.readingCache
    });
  }

  /** Every usable gauge of the national list. Tells Shom nothing about the place. */
  async getGauges(): Promise<ShomGauge[]> {
    const { gauges } = await this.listReader.pull(
      'getGauges',
      Cache.generateKey('shom', 'gauges'),
      (list) =>
        list.damagedRows > 0 || list.gauges.length < SHOM_SHORT_LIST
          ? CacheConfig.ttl.shomShortList
          : CacheConfig.ttl.shomGauges,
      async () => {
        await this.spacer.reserve();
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
    );
    return gauges;
  }

  /** The last 4 hours of one gauge. `id` comes from `getGauges`, which keeps digits only. */
  async getReadings(id: string): Promise<ShomReadings> {
    return this.readingReader.pull(
      'getReadings',
      Cache.generateKey('shom', 'readings', id),
      CacheConfig.ttl.shomReadings,
      async () => {
        await this.spacer.reserve();
        return this.readingReader.read('getReadings', `${READINGS_PATH}/${id}`, shomReadingParams(Date.now()));
      }
    );
  }
}
