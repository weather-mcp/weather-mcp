/**
 * Service for the avalanche bulletin of the WSL Institute for Snow and Avalanche Research SLF, keyless, published
 * under CC BY 4.0. `get_alerts` shows it for Switzerland.
 *
 * **Contract.** A failure is an `SlfBulletinError` with one of six fixed reasons. It is never an empty answer, never
 * cached and never answered from an older list. There is no retry here. "This cannot be known for the point" is such a
 * failure too, so the caller has one kind of it; the list behind it did arrive, and that one is held.
 *
 * **One national file, no coordinate sent.** It is asked whole and matched to the point on this computer
 * (`src/utils/slfBulletin.ts`), so one held list serves every point.
 *
 * **Terms** (read 2026-12-27): CC BY 4.0 with the name and a link; and "it is not permitted to use [the interfaces] in
 * a form that could impair, overload or damage the infrastructure". So a list is held for 15 minutes, a damaged one for
 * 5, with CACHE_ENABLED=false too, and nothing here asks without a question about a Swiss place.
 *
 * Seen 2026-12-27: 2.4 MB (130 KB on the wire), about a second, no cache header. The address with a version is "for a
 * stable response format"; the one without "may change in the future". Version 4 leaves out the regions without a level.
 */

import axios, { AxiosInstance } from 'axios';
import type { SlfCollection } from '../types/slfBulletin.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isAxiosLikeError } from '../utils/fixedTextErrorMapper.js';
import { nveFailureReason, type NveFailureReason } from '../utils/nveFailure.js';
import {
  SLF_BULLETIN_LINK,
  SLF_MAX_REGIONS,
  bulletinAt,
  freshUntil,
  readBulletin,
  type SlfAnswer,
  type SlfBulletinList
} from '../utils/slfBulletin.js';

const SLF_BULLETIN_URL = 'https://aws.slf.ch/api/bulletin/caaml/v5/en/geojson';

/** Measured 2026-12-27: 2.39 MB, so this is over 8 times that. */
export const SLF_BULLETIN_MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

export type SlfFailureReason = NveFailureReason;

/** The one failure of this service. Outside `ApiServiceName`, as for the other peripheral services. */
export class SlfBulletinError extends Error {
  constructor(readonly reason: SlfFailureReason) {
    super(
      `SLF's avalanche bulletin could not be read (${reason}), so a warning may be in force. ` +
      `This is not an all-clear. Look here: ${SLF_BULLETIN_LINK}`
    );
    this.name = 'SlfBulletinError';
  }
}

export interface SlfBulletinServiceConfig {
  timeout?: number;
}

export class SlfBulletinService {
  private client: AxiosInstance;
  private cache: Cache<SlfBulletinList>;
  private inFlight = new Map<string, Promise<SlfBulletinList>>();

  constructor(config: SlfBulletinServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;

    this.cache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      timeout,
      headers: { Accept: 'application/json' },
      maxRedirects: 0,
      maxContentLength: SLF_BULLETIN_MAX_RESPONSE_BYTES,
      maxBodyLength: SLF_BULLETIN_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** What the bulletin in force says for the warning region that holds the point. */
  async getBulletinAt(latitude: number, longitude: number): Promise<SlfAnswer> {
    const answer = bulletinAt(await this.getBulletin(), latitude, longitude);
    if (answer === undefined) {
      logger.warn('SLF avalanche level not known for the place', { service: 'SLF' });
      throw new SlfBulletinError('unreadable answer');
    }
    return answer;
  }

  /** Every region with its outline. One request. A list that is not whole is an answer, and it is held for a shorter time. */
  async getBulletin(): Promise<SlfBulletinList> {
    const cacheKey = Cache.generateKey('slf-avalanche', 'bulletin');
    // Neither this read nor the write is under `CacheConfig.enabled`: SLF's terms forbid needless load.
    const held = this.cache.get(cacheKey);
    if (held) {
      return held;
    }
    return sharedPull(this.inFlight, cacheKey, () => this.pull(cacheKey), () => this.failRequest(budgetTimeoutError()));
  }

  private async pull(cacheKey: string): Promise<SlfBulletinList> {
    // Before the request, so that a bulletin that ended while it ran is seen as a boundary.
    const startedMs = Date.now();
    let response;
    try {
      response = await this.client.get<SlfCollection>(SLF_BULLETIN_URL);
    } catch (error) {
      this.failRequest(error);
    }
    const list = readBulletin(response.data);
    if (list === undefined) {
      logger.warn('SLF avalanche answer not usable', { service: 'SLF', status: response.status });
      throw new SlfBulletinError('unreadable answer');
    }
    if (list.trimmed) {
      logger.warn('SLF avalanche region list exceeds max entries', {
        service: 'SLF',
        maxEntries: SLF_MAX_REGIONS,
        securityEvent: true
      });
    }
    const damaged = !list.whole || list.entries.some(({ reading }) => reading.state === 'rated' && reading.mayBeHigher);
    if (damaged) {
      logger.warn('SLF avalanche bulletin has an entry that could not be read, so it is held for a short time only', { service: 'SLF' });
    }
    // A damaged list is held too, or each question about a Swiss place would load the whole file again. It says the same
    // each time, so nothing is hidden. The second try of `get_weather_summary` in one call can get it; that is accepted.
    const holdMs = damaged ? CacheConfig.ttl.alerts : CacheConfig.ttl.slfBulletin;
    const freshMs = freshUntil(list, startedMs, holdMs) - Date.now();
    if (freshMs > 0) {
      this.cache.set(cacheKey, list, freshMs);
    }
    return list;
  }

  /** Log status and code only. */
  private failRequest(error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    const status = failure?.response?.status;
    logger.warn('SLF avalanche request failed', {
      service: 'SLF',
      ...(status !== undefined ? { status } : {}),
      ...(failure?.code !== undefined ? { code: failure.code } : {})
    });
    throw new SlfBulletinError(nveFailureReason(error));
  }
}
