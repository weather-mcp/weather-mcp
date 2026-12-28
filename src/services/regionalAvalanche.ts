/**
 * Service for the avalanche bulletins of the warning services of Austria and the Italian Alps, keyless, each
 * published under CC BY 4.0. `get_alerts` shows them for those places.
 *
 * **Contract.** A failure is a `RegionalAvalancheError` with one of six fixed reasons. It is never an empty answer,
 * never cached and never answered from an older file. There is no retry here. A 404 is a failure too: whether a service
 * takes its file away in summer is not known.
 *
 * **One file for each service, no coordinate and no region sent.** The place is found on this computer
 * (`src/utils/regionalAvalanche.ts`), so a service learns only that somebody asked for its state or province.
 *
 * **Terms** (read 2026-12-27): `avalanche.report` permits direct requests "within the scope of customary use and normal
 * user interaction", with a "unique User-Agent", and recommends "retrieving the current version before any further use".
 * So a file is held for 5 minutes only, and not at all with CACHE_ENABLED=false. AINEVA's open-data page
 * (https://bollettini.aineva.it/content/more/open-data/en.html) names no limit and no key.
 *
 * Seen 2026-12-27: 7 to 22 KB, under 0.4 s, published daily at 16:00 UTC. The published `static.avalanche.report`
 * answers 301 to `avalanche.report`, so that one is asked (no redirect is followed).
 */

import axios, { AxiosInstance } from 'axios';
import type { CaamlBulletins } from '../types/caamlBulletin.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isAxiosLikeError } from '../utils/fixedTextErrorMapper.js';
import { nveFailureReason, type NveFailureReason } from '../utils/nveFailure.js';
import { getUserAgent } from '../utils/version.js';
import {
  AVALANCHE_SERVICES,
  REGIONAL_MAX_BULLETINS,
  readRegionalBulletin,
  type AvalancheServiceId,
  type RegionalBulletinList
} from '../utils/regionalAvalanche.js';
import { freshUntil } from '../utils/slfBulletin.js';

/** Every address stands here whole. Vorarlberg has none: no licence was found for its bulletin. */
const BULLETIN_URLS: Readonly<Record<Exclude<AvalancheServiceId, 'AT-08'>, string>> = {
  'AT-02': 'https://avalanche.report/bulletins/latest/AT-02_en_CAAMLv6.json',
  'AT-03': 'https://static.at-03.lawinen-warnung.eu/bulletins/latest/AT-03_en_CAAMLv6.json',
  'AT-04': 'https://static.at-04.lawinen-warnung.eu/bulletins/latest/AT-04_en_CAAMLv6.json',
  'AT-05': 'https://static.at-05.lawinen-warnung.eu/bulletins/latest/AT-05_en_CAAMLv6.json',
  'AT-06': 'https://static.at-06.lawinen-warnung.eu/bulletins/latest/AT-06_en_CAAMLv6.json',
  'AT-07': 'https://avalanche.report/bulletins/latest/AT-07_en_CAAMLv6.json',
  'IT-32-BZ': 'https://avalanche.report/bulletins/latest/IT-32-BZ_en_CAAMLv6.json',
  'IT-32-TN': 'https://avalanche.report/bulletins/latest/IT-32-TN_en_CAAMLv6.json',
  'IT-21': 'https://bollettini.aineva.it/albina_files/latest/IT-21_en_CAAMLv6.json',
  'IT-23': 'https://bollettini.aineva.it/albina_files/latest/IT-23_en_CAAMLv6.json',
  'IT-25': 'https://bollettini.aineva.it/albina_files/latest/IT-25_en_CAAMLv6.json',
  'IT-34': 'https://bollettini.aineva.it/albina_files/latest/IT-34_en_CAAMLv6.json',
  'IT-36': 'https://bollettini.aineva.it/albina_files/latest/IT-36_en_CAAMLv6.json'
};

/** The services that are asked. */
export type ReadAvalancheServiceId = keyof typeof BULLETIN_URLS;

/** Measured 2026-12-27: 21,775 bytes at most, so this is over 40 times that. */
export const REGIONAL_AVALANCHE_MAX_RESPONSE_BYTES = 1024 * 1024;

export type RegionalAvalancheFailureReason = NveFailureReason;

/** The one failure of this service. Outside `ApiServiceName`, as for the other peripheral services. */
export class RegionalAvalancheError extends Error {
  constructor(readonly serviceId: ReadAvalancheServiceId, readonly reason: RegionalAvalancheFailureReason) {
    const service = AVALANCHE_SERVICES.find(({ id }) => id === serviceId);
    super(
      `The avalanche bulletin of the ${service?.title} could not be read (${reason}), so a warning may be in force. ` +
      `This is not an all-clear. Look here: ${service?.link}`
    );
    this.name = 'RegionalAvalancheError';
  }
}

export interface RegionalAvalancheServiceConfig {
  timeout?: number;
}

export class RegionalAvalancheService {
  private client: AxiosInstance;
  private cache: Cache<RegionalBulletinList>;
  private inFlight = new Map<string, Promise<RegionalBulletinList>>();

  constructor(config: RegionalAvalancheServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;

    this.cache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      timeout,
      headers: { Accept: 'application/json', 'User-Agent': getUserAgent() },
      maxRedirects: 0,
      maxContentLength: REGIONAL_AVALANCHE_MAX_RESPONSE_BYTES,
      maxBodyLength: REGIONAL_AVALANCHE_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /** The latest file of one service. One request. A file that is not whole is an answer, and it is not held. */
  async getBulletin(serviceId: ReadAvalancheServiceId): Promise<RegionalBulletinList> {
    const cacheKey = Cache.generateKey('regional-avalanche', serviceId);
    // Unlike SLF's, both this read and the write are under `CacheConfig.enabled`: the file is small, and the publisher
    // asks for the current version.
    const held = CacheConfig.enabled ? this.cache.get(cacheKey) : undefined;
    if (held) {
      return held;
    }
    return sharedPull(
      this.inFlight,
      cacheKey,
      () => this.pull(serviceId, cacheKey),
      () => this.failRequest(serviceId, budgetTimeoutError())
    );
  }

  private async pull(serviceId: ReadAvalancheServiceId, cacheKey: string): Promise<RegionalBulletinList> {
    // Before the request, so that a bulletin that ended while it ran is seen as a boundary.
    const startedMs = Date.now();
    let response;
    try {
      response = await this.client.get<CaamlBulletins>(BULLETIN_URLS[serviceId]);
    } catch (error) {
      this.failRequest(serviceId, error);
    }
    const list = readRegionalBulletin(response.data, serviceId);
    if (list === undefined) {
      logger.warn('Avalanche bulletin answer not usable', { service: serviceId, status: response.status });
      throw new RegionalAvalancheError(serviceId, 'unreadable answer');
    }
    if (list.trimmed) {
      logger.warn('Avalanche bulletin exceeds max entries', { service: serviceId, maxEntries: REGIONAL_MAX_BULLETINS, securityEvent: true });
    }
    if (list.unknownRegion) {
      logger.warn('Avalanche bulletin names a region that the outlines do not have; they need a new run of their script', { service: serviceId });
    }
    const damaged = !list.whole || list.bulletins.some(one => one.state === 'rated' && one.mayBeHigher);
    if (damaged) {
      logger.warn('Avalanche bulletin has an entry that could not be read, so it is not held', { service: serviceId });
    } else if (CacheConfig.enabled) {
      const freshMs = freshUntil(list, startedMs, CacheConfig.ttl.alerts) - Date.now();
      if (freshMs > 0) {
        this.cache.set(cacheKey, list, freshMs);
      }
    }
    return list;
  }

  /** Log the service, status and code only. */
  private failRequest(serviceId: ReadAvalancheServiceId, error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    const status = failure?.response?.status;
    logger.warn('Avalanche bulletin request failed', {
      service: serviceId,
      ...(status !== undefined ? { status } : {}),
      ...(failure?.code !== undefined ? { code: failure.code } : {})
    });
    throw new RegionalAvalancheError(serviceId, nveFailureReason(error));
  }
}
