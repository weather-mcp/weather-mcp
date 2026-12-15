/**
 * The shared reader for keyless JSON **garnish** sources: one GET, one parser, one cache entry.
 *
 * **Garnish only.** A failure here never fails a tool call: the reader throws a fixed message,
 * logs it once and marks it logged; the caller's section decides to omit itself. No retry, no
 * request spacing. A contract reader or a keyed service does not use this module: their failure
 * and key rules differ.
 *
 * **What the service keeps.** The base URL, the path, the request parameters, point rounding,
 * the cache itself and its key (`Cache.generateKey`), the TTL entry, the clock and its public
 * method. The byte limit is the service's own measured `<SERVICE>_MAX_RESPONSE_BYTES` constant,
 * passed in as `maxBytes`. The parser is the product's pure function in `src/utils/`.
 *
 * **What the reader keeps** is the order the rules depend on:
 * - a bounded client: `maxRedirects: 0` (a 3xx is an error, never followed), the byte limit on
 *   both directions (it refuses a body, it never trims one, G8) and the deadline adapter, which
 *   owns the request timer (G114);
 * - a request failure goes through `mapRequestFailure` to the service's fixed texts;
 * - the parse sits outside the request's `try`, so it is never mapped as a transport failure. An
 *   empty body arrives as `''` (G111) and goes to the parser. An unusable body throws a plain
 *   new `Error(unusableMessage)`; `UNUSABLE_BODY` and the status are log fields only;
 * - every thrown error is logged once at `warn` with exactly `{ service, operation, status, code }`
 *   and marked logged. Never the error, its message, the path, the parameters or the key (G123);
 * - the cache read and the cache write follow `CacheConfig.enabled` separately (G169). The write
 *   is inside the shared pull, after the parse, so a failure is never cached and the value is
 *   written even when every caller has stopped waiting (G195). Any parsed value is cached, `[]`
 *   included;
 * - concurrent same-key pulls join through `sharedPull` only, with no `await` between the cache
 *   read and the join (G20). The budget answer is the request-timeout answer (G249).
 */

import axios, { type AxiosInstance, type AxiosResponse } from 'axios';
import type { Cache } from './cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from './logger.js';
import { markLogged } from './loggedFailure.js';
import { getUserAgent } from './version.js';
import { withRequestDeadline } from './httpDeadline.js';
import { sharedPull, budgetTimeoutError } from './sharedPull.js';
import { isAxiosLikeError, mapRequestFailure, type FixedFailureTexts } from './fixedTextErrorMapper.js';

export interface GarnishJsonReaderConfig<T> {
  /** The `service` log field, e.g. `EcccSwob`. */
  service: string;
  /** The `logger.warn` message for every failure, e.g. `ECCC station readings request failed`. */
  failureMessage: string;
  baseUrl: string;
  timeoutMs: number;
  /** The service's measured `<SERVICE>_MAX_RESPONSE_BYTES`. */
  maxBytes: number;
  /** The `Accept` header. Default `application/json`. */
  accept?: string;
  /** Passed to `mapRequestFailure` unchanged. */
  messages: FixedFailureTexts;
  /** The thrown text for a 200 answer the parser refuses. */
  unusableMessage: string;
  /** The product's own parser. Throws on an unusable body. */
  parse: (body: unknown) => T;
  /** Owned by the service, so its tests can read it. */
  cache: Cache<T>;
}

export interface GarnishJsonReader<T> {
  /** One GET of `${baseUrl}${path}` with `{ params }`, then the parse. Logs and marks on failure. */
  read(operation: string, path: string, params: Record<string, unknown>): Promise<T>;
  /** Cache read, then one shared pull of `fetch` that writes the parsed value. */
  pull(operation: string, cacheKey: string, ttlMs: number, fetch: () => Promise<T>): Promise<T>;
}

export function createGarnishJsonReader<T>(config: GarnishJsonReaderConfig<T>): GarnishJsonReader<T> {
  const client: AxiosInstance = axios.create({
    timeout: config.timeoutMs,
    headers: {
      'Accept': config.accept ?? 'application/json',
      'User-Agent': getUserAgent()
    },
    // A 3xx is an error, never followed.
    maxRedirects: 0,
    maxContentLength: config.maxBytes,
    maxBodyLength: config.maxBytes,
    adapter: withRequestDeadline()
  });

  /** Concurrent same-key pulls join one promise through `sharedPull` only. */
  const inFlight = new Map<string, Promise<unknown>>();

  /** Log a failure once with status and code only, and mark the thrown error as logged. */
  function fail(operation: string, status: number | undefined, code: string | undefined, thrown: Error): never {
    logger.warn(config.failureMessage, {
      service: config.service,
      operation,
      status,
      code
    });
    markLogged(thrown);
    throw thrown;
  }

  function failRequest(operation: string, error: unknown): never {
    return fail(
      operation,
      isAxiosLikeError(error) ? error.response?.status : undefined,
      isAxiosLikeError(error) ? error.code : undefined,
      mapRequestFailure(error, config.messages)
    );
  }

  async function read(operation: string, path: string, params: Record<string, unknown>): Promise<T> {
    let response: AxiosResponse<unknown>;
    try {
      response = await client.get<unknown>(`${config.baseUrl}${path}`, { params });
    } catch (error) {
      failRequest(operation, error);
    }

    // Outside the request's try: a parse failure is never mapped as a transport failure.
    let value: T;
    try {
      value = config.parse(response.data);
    } catch {
      fail(operation, response.status, 'UNUSABLE_BODY', new Error(config.unusableMessage));
    }
    return value;
  }

  function pull(operation: string, cacheKey: string, ttlMs: number, fetch: () => Promise<T>): Promise<T> {
    const cached = CacheConfig.enabled ? config.cache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }

    // No await between the cache read and the join (G20).
    return sharedPull(
      inFlight,
      cacheKey,
      async () => {
        const value = await fetch();
        if (CacheConfig.enabled) {
          config.cache.set(cacheKey, value, ttlMs);
        }
        return value;
      },
      () => failRequest(operation, budgetTimeoutError())
    );
  }

  return { read, pull };
}
