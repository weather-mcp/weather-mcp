/**
 * Service for MET Malaysia's weather warnings on data.gov.my, keyless, published under CC BY 4.0. `get_alerts` shows them
 * for Malaysia. The district forecast of the same host is another service (`metMalaysia.ts`), which is garnish.
 *
 * **Contract.** A failure is a `MalaysiaWarningsError` with one of six fixed reasons. It is never an empty answer, never
 * cached and never answered from an older list. An empty list is such a failure too (`src/utils/malaysiaWarnings.ts`).
 *
 * **One national list, nothing about the place sent.** The method takes no argument and the address has no query.
 *
 * **Four requests a minute.** That is the source's limit for its weather data, and the district forecast shares it. So a good
 * list is held for 60 seconds at least, with CACHE_ENABLED=false too; at most three requests start in 60 seconds; there
 * is no retry here, and the seam's repeat on a closed connection is off, because this limit could not count it.
 *
 * Seen 2026-12-29: 3 to 6 rows, 18.5 KB at most, 0.9 to 2.8 seconds. The host redirects without the final slash.
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { getUserAgent } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isAxiosLikeError } from '../utils/fixedTextErrorMapper.js';
import { nveFailureReason, type NveFailureReason } from '../utils/nveFailure.js';
import {
  MALAYSIA_WARNINGS_LINK,
  MALAYSIA_WARNINGS_MAX_RESPONSE_BYTES,
  MALAYSIA_WARNINGS_MAX_ROWS,
  malaysiaWarningsHoldMs,
  readMalaysiaWarnings,
  type MalaysiaWarningList
} from '../utils/malaysiaWarnings.js';

const BASE_URL = 'https://api.data.gov.my';
const PATH = '/weather/warning/';

export const MALAYSIA_WARNINGS_TIMEOUT_MS = 15_000;

/** One less than the source allows, for the district forecast. */
export const MALAYSIA_WARNINGS_MAX_STARTS = 3;
const STARTS_WINDOW_MS = 60_000;

/** The one failure of this service. Outside `ApiServiceName`, as for the other peripheral services. */
export class MalaysiaWarningsError extends Error {
  constructor(readonly reason: NveFailureReason) {
    super(
      `MET Malaysia's warnings could not be read (${reason}), so a warning may be in force. ` +
      `This is not an all-clear. Look here: ${MALAYSIA_WARNINGS_LINK}`
    );
    this.name = 'MalaysiaWarningsError';
  }
}

export interface MetMalaysiaWarningsServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

export class MetMalaysiaWarningsService {
  private client: AxiosInstance;
  private cache: Cache<MalaysiaWarningList>;
  private baseUrl: string;
  private inFlight = new Map<string, Promise<MalaysiaWarningList>>();
  /** When the last requests started, on the monotonic clock. */
  private starts: number[] = [];
  private lastFailure: NveFailureReason | undefined;

  constructor(config: MetMalaysiaWarningsServiceConfig = {}) {
    const { timeout = Math.min(CacheConfig.apiTimeoutMs, MALAYSIA_WARNINGS_TIMEOUT_MS), baseUrl = BASE_URL } = config;

    this.baseUrl = baseUrl;
    this.cache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      timeout,
      headers: { Accept: 'application/json', 'User-Agent': getUserAgent() },
      maxRedirects: 0,
      maxContentLength: MALAYSIA_WARNINGS_MAX_RESPONSE_BYTES,
      maxBodyLength: MALAYSIA_WARNINGS_MAX_RESPONSE_BYTES,
      repeatOnReset: false,
      adapter: withRequestDeadline()
    });
  }

  /** The national list as published. What is in force is worked out by the caller, with its own clock. */
  async getWarnings(): Promise<MalaysiaWarningList> {
    const cacheKey = Cache.generateKey('met-malaysia-warnings');
    // Neither this read nor the write is under `CacheConfig.enabled`, because of the source's limit
    const held = this.cache.get(cacheKey);
    if (held) {
      return held;
    }
    return sharedPull(this.inFlight, cacheKey, () => this.pull(cacheKey), () => {
      // The caller's time is over, which says nothing about the source, so `lastFailure` stays
      this.logFailure(budgetTimeoutError());
      throw new MalaysiaWarningsError('timed out');
    });
  }

  private async pull(cacheKey: string): Promise<MalaysiaWarningList> {
    // No `await` before the request, so that two calls cannot both take the last place (G20)
    const startedMs = performance.now();
    this.starts = this.starts.filter(start => startedMs - start < STARTS_WINDOW_MS);
    if (this.starts.length >= MALAYSIA_WARNINGS_MAX_STARTS) {
      logger.warn('MET Malaysia warnings not asked for: too many requests in the last minute', { service: 'MetMalaysiaWarnings' });
      throw new MalaysiaWarningsError(this.lastFailure ?? 'rate limit');
    }
    this.starts.push(startedMs);

    let response;
    try {
      response = await this.client.get<unknown>(`${this.baseUrl}${PATH}`);
    } catch (error) {
      this.logFailure(error);
      throw this.failure(nveFailureReason(error));
    }
    const list = readMalaysiaWarnings(response.data);
    if (list === undefined) {
      logger.warn('MET Malaysia warnings answer not usable', { service: 'MetMalaysiaWarnings', status: response.status });
      throw this.failure('unreadable answer');
    }
    this.lastFailure = undefined;
    if (list.trimmed) {
      logger.warn('MET Malaysia warning list exceeds max entries', {
        service: 'MetMalaysiaWarnings',
        maxEntries: MALAYSIA_WARNINGS_MAX_ROWS,
        securityEvent: true
      });
    }
    const { alerts, malaysiaWarningsHold } = CacheConfig.ttl;
    this.cache.set(
      cacheKey,
      list,
      CacheConfig.enabled ? malaysiaWarningsHoldMs(list, Date.now(), alerts, malaysiaWarningsHold) : malaysiaWarningsHold
    );
    return list;
  }

  private failure(reason: NveFailureReason): MalaysiaWarningsError {
    this.lastFailure = reason;
    return new MalaysiaWarningsError(reason);
  }

  /** Status and code only. */
  private logFailure(error: unknown): void {
    const failure = isAxiosLikeError(error) ? error : undefined;
    const status = failure?.response?.status;
    logger.warn('MET Malaysia warnings request failed', {
      service: 'MetMalaysiaWarnings',
      ...(status !== undefined ? { status } : {}),
      ...(failure?.code !== undefined ? { code: failure.code } : {})
    });
  }
}
