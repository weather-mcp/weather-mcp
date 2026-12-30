/**
 * Service for the station reports (SYNOP) of many national weather services: the messages of the last 130 minutes
 * inside a box around one 2 dp point, one request to the WIS2 Global Replay of Environment and Climate Change
 * Canada (ECCC). The Korea Meteorological Administration runs the same service (`wis2grep.kma.go.kr`). It is not
 * asked: a second host would double the wait of a failure.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never
 * fails the tool call. The request, the failure mapping, the log line and the shared pull are the shared
 * reader's (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the fixed
 * messages, the cache and its key. `src/utils/wis2Observations.ts` builds the request parameters and
 * parses the body. The parse runs before the cache write, so an unusable answer is never cached.
 *
 * **Cache.** The parsed reports are cached under the 2 dp point, an empty list included, for every country in the
 * box. No age, choice or clock is stored. A failure is never cached.
 *
 * **What leaves this computer.** The box, 26 km to each side of the 2 dp point. No message or log argument carries
 * a URL, a coordinate or a station.
 */

import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { measuredPoint } from '../utils/measuredNearby.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import {
  WIS2_MAX_RESPONSE_BYTES,
  WIS2_UNUSABLE_MESSAGE,
  parseWis2Readings,
  wis2Box,
  wis2RequestParams,
  type Wis2Reading
} from '../utils/wis2Observations.js';

/** Base URL of the Global Replay. */
const WIS2_BASE_URL = 'https://wis2-grep.weather.gc.ca';
const WIS2_PATH = '/collections/wis2-notification-messages/items';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const WIS2_REQUEST_TIMEOUT_MS = 5_000;

export interface Wis2ObservationsServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class Wis2ObservationsService {
  private reader: GarnishJsonReader<Wis2Reading[]>;

  constructor(config: Wis2ObservationsServiceConfig = {}) {
    const { timeout = Math.min(CacheConfig.apiTimeoutMs, WIS2_REQUEST_TIMEOUT_MS), baseUrl = WIS2_BASE_URL } = config;

    this.reader = createMeasuredReader({
      service: 'WIS2',
      label: 'WIS2 station reports',
      contact: 'the WIS2 station reports service',
      baseUrl,
      timeoutMs: timeout,
      maxBytes: WIS2_MAX_RESPONSE_BYTES,
      unusableMessage: WIS2_UNUSABLE_MESSAGE,
      parse: parseWis2Readings
    });
  }

  /** The newest report of each station near a point (2 dp). `[]`, with no request, where one box cannot hold the circle. */
  async getReadingsNear(latitude: number, longitude: number): Promise<Wis2Reading[]> {
    const box = wis2Box(latitude, longitude);
    if (box === undefined) return [];
    const point = measuredPoint(latitude, longitude);
    // The parts are two numbers: no colon in an untrusted string (G5).
    const entry = Cache.generateKey('wis2-observations', point.latitude, point.longitude);

    return this.reader.pull('getReadingsNear', entry, CacheConfig.ttl.measuredReadings, () =>
      // The window start is the clock at send time; it is never part of the cache key.
      this.reader.read('getReadingsNear', WIS2_PATH, wis2RequestParams(box, Date.now()))
    );
  }
}
