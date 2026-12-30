/**
 * The shared reader for keyless JSON **garnish** sources: one GET (or POST), one parser, one cache entry.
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
 * - the cache read and the cache write follow `CacheConfig.enabled` separately (G169), unless `keepWhenCacheOff` is set. The write
 *   is inside the shared pull, after the parse, so a failure is never cached and the value is
 *   written even when every caller has stopped waiting (G195). Any parsed value is cached, `[]`
 *   included;
 * - concurrent same-key pulls join through `sharedPull` only, with no `await` between the cache
 *   read and the join (G20). The budget answer is the request-timeout answer (G249).
 *
 * **The optional breaker.** A service can pass a `CircuitBreaker`, so a source that keeps failing
 * is left alone for a while. It is for garnish only, like this module: a resting contract source
 * would be a silent gap. The breaker sees requests and their parsed answers, nothing else. A cached
 * value is served whatever its state, and a caller that stops waiting says nothing about the source,
 * so the budget answer never reaches it. A skip sends nothing, throws a fixed text and is not
 * cached. Its log line is `debug`, because the failures before it were already logged at `warn`.
 *
 * **Two options for a source with its own rules.** `method: 'post'` sends the parameters as the body, for an API that
 * takes a query document. The HTTP seam never repeats a POST. `keepWhenCacheOff` holds the answers with
 * `CACHE_ENABLED=false` too. A source's written terms on how often it may be loaded are the only reason to set it.
 */

import axios, { type AxiosInstance, type AxiosResponse } from 'axios';
import type { Cache } from './cache.js';
import { classifySourceFailure, type CircuitBreaker, type Permit, type SourceOutcome } from './circuitBreaker.js';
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
  /** Set for a body that is not UTF-8 text or JSON: the parser then gets bytes, a zero-length `Buffer` for an empty body. */
  responseType?: 'arraybuffer';
  /** Set for a source that limits its requests: the HTTP seam then never sends one of them twice. */
  repeatOnReset?: false;
  /** Set for a source that can answer with a part of the rows: a status other than 200 is then an unusable answer. */
  wholeOnly?: true;
  /** Set for an API that takes its parameters as a JSON body. Default a GET with a query string. */
  method?: 'post';
  /** Set only where the source's terms limit how often it is loaded: the answers are held with the cache off too. */
  keepWhenCacheOff?: true;
  /** Passed to `mapRequestFailure` unchanged. */
  messages: FixedFailureTexts;
  /** The thrown text for a 200 answer the parser refuses. */
  unusableMessage: string;
  /** The product's own parser. Throws on an unusable body. */
  parse: (body: unknown) => T;
  /** Owned by the service, so its tests can read it. */
  cache: Cache<T>;
  /** Owned by the service: one breaker per product. Without it every `read` sends its request. */
  breaker?: CircuitBreaker;
  /** The thrown text when the breaker refuses a request. Default `DEFAULT_SKIPPED_MESSAGE`. */
  skippedMessage?: string;
}

const DEFAULT_SKIPPED_MESSAGE = 'Request skipped: the source is resting';

export interface GarnishJsonReader<T> {
  /**
   * One GET of `${baseUrl}${path}` with `{ params }`, or one POST with them as the body, then the parse. Logs and marks on failure.
   * Sends nothing and throws while the breaker rests the source.
   *
   * `parse` takes the place of the configured parser for this one request, for a product whose check needs to
   * know what was asked. It runs in the same place, so what it refuses is logged once and never cached.
   */
  read(
    operation: string,
    path: string,
    params: Record<string, unknown>,
    parse?: (body: unknown) => T
  ): Promise<T>;
  /**
   * Cache read, then one shared pull of `fetch` that writes the parsed value.
   *
   * `ttlMs` can depend on the value, for a source whose answer can be incomplete and should then be asked for
   * again soon.
   */
  pull(operation: string, cacheKey: string, ttlMs: number | ((value: T) => number), fetch: () => Promise<T>): Promise<T>;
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
    ...(config.repeatOnReset === false ? { repeatOnReset: false } : {}),
    adapter: withRequestDeadline()
  });

  const holds = (): boolean => CacheConfig.enabled || config.keepWhenCacheOff === true;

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

  function skip(operation: string): never {
    logger.debug('Optional source request skipped', { service: config.service, operation });
    const thrown = new Error(config.skippedMessage ?? DEFAULT_SKIPPED_MESSAGE);
    markLogged(thrown);
    throw thrown;
  }

  /** Tell the breaker what the request showed, and log a change of state. No permit, no breaker. */
  function settle(operation: string, permit: Permit | undefined, outcome: SourceOutcome): void {
    const { breaker, service } = config;
    if (breaker === undefined || permit === undefined) return;
    const state = breaker.settle(permit, outcome);
    if (state === 'opened' && outcome.kind === 'failure') {
      logger.warn('Optional source resting after repeated failures', {
        service,
        operation,
        state,
        failure: outcome.failure,
        restMs: breaker.currentRestMs()
      });
    } else if (state === 'recovered') {
      logger.info('Optional source answering again', { service, operation, state });
    }
    // A failed probe ('reopened') gets no line here: its own failure is logged.
  }

  async function read(
    operation: string,
    path: string,
    params: Record<string, unknown>,
    parse: (body: unknown) => T = config.parse
  ): Promise<T> {
    // No await between the permit and the request (G20). Every way out below settles the permit before
    // it throws, because a probe that is never settled would rest the source for good.
    const permit = config.breaker?.acquire();
    if (permit === null) skip(operation);

    let response: AxiosResponse<unknown>;
    try {
      const url = `${config.baseUrl}${path}`;
      const options = config.responseType === undefined ? {} : { responseType: config.responseType };
      response = await (config.method === 'post'
        ? client.post<unknown>(url, params, options)
        : client.get<unknown>(url, { params, ...options }));
    } catch (error) {
      settle(operation, permit, classifySourceFailure(error, Date.now()));
      failRequest(operation, error);
    }

    // Outside the request's try: a parse failure is never mapped as a transport failure.
    let value: T;
    try {
      if (config.wholeOnly === true && response.status !== 200) throw new Error(config.unusableMessage);
      value = parse(response.data);
    } catch {
      settle(operation, permit, { kind: 'failure', failure: 'payload' });
      fail(operation, response.status, 'UNUSABLE_BODY', new Error(config.unusableMessage));
    }
    settle(operation, permit, { kind: 'success' });
    return value;
  }

  function pull(
    operation: string,
    cacheKey: string,
    ttlMs: number | ((value: T) => number),
    fetch: () => Promise<T>
  ): Promise<T> {
    const cached = holds() ? config.cache.get(cacheKey) : undefined;
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }

    // No await between the cache read and the join (G20).
    return sharedPull(
      inFlight,
      cacheKey,
      async () => {
        const value = await fetch();
        if (holds()) {
          config.cache.set(cacheKey, value, typeof ttlMs === 'function' ? ttlMs(value) : ttlMs);
        }
        return value;
      },
      () => failRequest(operation, budgetTimeoutError())
    );
  }

  return { read, pull };
}
