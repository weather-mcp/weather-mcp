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
 * **Today's file.** AINEVA's bulletins run from midnight to midnight in Italy, and from about 17:00 the latest file has only
 * tomorrow's. So when nothing in it has begun, the file of the Italian date is read too, with a limit of its own. Then
 * today's file is the answer and the latest one is its `next`; or today's could not be read, and the latest one says that
 * (`todayUnread`). That is no failure of the call, and it is not held. The other services never need a second request:
 * their latest file stays in force until the next one is out.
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
  isAnyInForce,
  isForLater,
  readRegionalBulletin,
  type AvalancheServiceId,
  type RegionalBulletinList
} from '../utils/regionalAvalanche.js';
import { freshUntil } from '../utils/slfBulletin.js';

interface BulletinUrls {
  latest: string;
  /** The file for a day in Italy, `YYYY-MM-DD`. For the services whose latest file leaves today's bulletin out in the evening. */
  onDate?: (date: string) => string;
}

/** Every host and folder stands here whole. Vorarlberg has none: no licence was found for its bulletin. */
const BULLETIN_URLS: Readonly<Record<Exclude<AvalancheServiceId, 'AT-08'>, BulletinUrls>> = {
  'AT-02': { latest: 'https://avalanche.report/bulletins/latest/AT-02_en_CAAMLv6.json' },
  'AT-03': { latest: 'https://static.at-03.lawinen-warnung.eu/bulletins/latest/AT-03_en_CAAMLv6.json' },
  'AT-04': { latest: 'https://static.at-04.lawinen-warnung.eu/bulletins/latest/AT-04_en_CAAMLv6.json' },
  'AT-05': { latest: 'https://static.at-05.lawinen-warnung.eu/bulletins/latest/AT-05_en_CAAMLv6.json' },
  'AT-06': { latest: 'https://static.at-06.lawinen-warnung.eu/bulletins/latest/AT-06_en_CAAMLv6.json' },
  'AT-07': { latest: 'https://avalanche.report/bulletins/latest/AT-07_en_CAAMLv6.json' },
  'IT-32-BZ': { latest: 'https://avalanche.report/bulletins/latest/IT-32-BZ_en_CAAMLv6.json' },
  'IT-32-TN': { latest: 'https://avalanche.report/bulletins/latest/IT-32-TN_en_CAAMLv6.json' },
  'IT-21': {
    latest: 'https://bollettini.aineva.it/albina_files/latest/IT-21_en_CAAMLv6.json',
    onDate: date => `https://bollettini.aineva.it/albina_files/${date}/${date}_IT-21_en_CAAMLv6.json`
  },
  'IT-23': {
    latest: 'https://bollettini.aineva.it/albina_files/latest/IT-23_en_CAAMLv6.json',
    onDate: date => `https://bollettini.aineva.it/albina_files/${date}/${date}_IT-23_en_CAAMLv6.json`
  },
  'IT-25': {
    latest: 'https://bollettini.aineva.it/albina_files/latest/IT-25_en_CAAMLv6.json',
    onDate: date => `https://bollettini.aineva.it/albina_files/${date}/${date}_IT-25_en_CAAMLv6.json`
  },
  'IT-34': {
    latest: 'https://bollettini.aineva.it/albina_files/latest/IT-34_en_CAAMLv6.json',
    onDate: date => `https://bollettini.aineva.it/albina_files/${date}/${date}_IT-34_en_CAAMLv6.json`
  },
  'IT-36': {
    latest: 'https://bollettini.aineva.it/albina_files/latest/IT-36_en_CAAMLv6.json',
    onDate: date => `https://bollettini.aineva.it/albina_files/${date}/${date}_IT-36_en_CAAMLv6.json`
  }
};

/** The services that are asked. */
export type ReadAvalancheServiceId = keyof typeof BULLETIN_URLS;

/** Measured 2026-12-27: 21,775 bytes at most, so this is over 40 times that. */
export const REGIONAL_AVALANCHE_MAX_RESPONSE_BYTES = 1024 * 1024;

export type RegionalAvalancheFailureReason = NveFailureReason;

/** Inside the 6 seconds that an answer waits, so that a slow file of today still leaves the latest one in the answer. */
const TODAY_TIMEOUT_MS = 3_000;

const ITALIAN_DATE = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' });

/** "2026-12-28" in Italy. */
function italianDate(ms: number): string {
  const parts = ITALIAN_DATE.formatToParts(ms);
  const part = (type: string): string => parts.find(one => one.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

const mayBeHeld = (list: RegionalBulletinList): boolean =>
  list.whole && !list.bulletins.some(one => one.state === 'rated' && one.mayBeHigher);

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
  private readonly todayTimeoutMs: number;
  private cache: Cache<RegionalBulletinList>;
  private inFlight = new Map<string, Promise<RegionalBulletinList>>();

  constructor(config: RegionalAvalancheServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs } = config;

    this.todayTimeoutMs = Math.min(TODAY_TIMEOUT_MS, timeout);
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

  /**
   * The latest file of one service, and today's when the latest one has not begun. One request, or two. A file that is not
   * whole is an answer, and it is not held.
   */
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
      response = await this.client.get<CaamlBulletins>(BULLETIN_URLS[serviceId].latest);
    } catch (error) {
      this.failRequest(serviceId, error);
    }
    const latest = this.readBody(serviceId, response.data);
    if (latest === undefined) {
      logger.warn('Avalanche bulletin answer not usable', { service: serviceId, status: response.status });
      throw new RegionalAvalancheError(serviceId, 'unreadable answer');
    }
    const list = await this.withToday(serviceId, latest);
    if (CacheConfig.enabled && mayBeHeld(list) && (list.next === undefined || mayBeHeld(list.next)) && list.todayUnread === undefined) {
      const freshMs = freshUntil(list, startedMs, CacheConfig.ttl.alerts) - Date.now();
      if (freshMs > 0) {
        this.cache.set(cacheKey, list, freshMs);
      }
    }
    return list;
  }

  /** Read one file, and log what is wrong with it. */
  private readBody(serviceId: ReadAvalancheServiceId, body: unknown): RegionalBulletinList | undefined {
    const list = readRegionalBulletin(body, serviceId);
    if (list?.trimmed) {
      logger.warn('Avalanche bulletin exceeds max entries', { service: serviceId, maxEntries: REGIONAL_MAX_BULLETINS, securityEvent: true });
    }
    if (list?.unknownRegion) {
      logger.warn('Avalanche bulletin names a region that the outlines do not have; they need a new run of their script', { service: serviceId });
    }
    if (list && !mayBeHeld(list)) {
      logger.warn('Avalanche bulletin has an entry that could not be read, so it is not held', { service: serviceId });
    }
    return list;
  }

  /** `latest`, or today's file with `latest` as its next one. Never throws: without today's file `latest` says why. */
  private async withToday(serviceId: ReadAvalancheServiceId, latest: RegionalBulletinList): Promise<RegionalBulletinList> {
    const { onDate } = BULLETIN_URLS[serviceId];
    const nowMs = Date.now();
    if (onDate === undefined || !isForLater(latest, nowMs)) {
      return latest;
    }
    let today: RegionalBulletinList | undefined;
    let failure: { reason: RegionalAvalancheFailureReason; status?: number; code?: string } = { reason: 'unreadable answer' };
    try {
      const { data, status } = await this.client.get<CaamlBulletins>(onDate(italianDate(nowMs)), { timeout: this.todayTimeoutMs });
      failure.status = status;
      today = this.readBody(serviceId, data);
    } catch (error) {
      const { response, code } = isAxiosLikeError(error) ? error : {};
      failure = { reason: nveFailureReason(error), status: response?.status, code };
    }
    // Read again: midnight can pass while the request runs.
    const endedMs = Date.now();
    if (isAnyInForce(latest, endedMs)) {
      return latest;
    }
    if (today !== undefined && isAnyInForce(today, endedMs)) {
      return { ...today, next: latest, boundariesMs: [...new Set([...today.boundariesMs, ...latest.boundariesMs])] };
    }
    const { reason, status, code } = failure;
    logger.warn("Today's avalanche bulletin not read", {
      service: serviceId,
      reason,
      ...(status !== undefined ? { status } : {}),
      ...(code !== undefined ? { code } : {})
    });
    return { ...latest, todayUnread: reason };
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
