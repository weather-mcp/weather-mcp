import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NOAAService } from '../../src/services/noaa.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { ServiceUnavailableError, type ApiServiceName } from '../../src/errors/ApiError.js';

/**
 * Retry backoff ladder and jitter (branch feat/vacuous-unit-tests, T8).
 *
 * Both services sleep `2 ** retries * 1000 * (0.5 + Math.random() * 0.5)` ms
 * between attempts. `Math.random` is pinned to its two ends, so the delay is
 * known exactly, and the fake clock is advanced to 1 ms before each fire time
 * and then past it. The spy sits at `client.get`, under the ladder (G70).
 * `Math.random` is read nowhere else on these two paths.
 *
 * The sleep is a bare `setTimeout`, and fake timers truncate a fractional delay
 * to an integer, as Node does: the ceiling delays are 999, 1999 and 3999 ms.
 */

const DENVER = { lat: 39.7392, lon: -104.9903 };

// 1 try + the default 3 retries.
const ATTEMPTS = 4;

type Client = { get: (...args: unknown[]) => Promise<unknown> };

function retryable(service: ApiServiceName): ServiceUnavailableError {
  return new ServiceUnavailableError(service, new Error('x'));
}

/**
 * Start the call, then walk the clock. `fireTimes` are the cumulative ms at
 * which retry 1, 2, 3 must fire. Before each, the count must still be n + 1.
 */
async function walkLadder(
  start: () => Promise<unknown>,
  calls: () => number,
  fireTimes: number[]
): Promise<void> {
  const pending = start().then(
    () => new Error('expected a rejection, got a resolution'),
    (e: unknown) => e
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(calls()).toBe(1);
  let now = 0;
  for (let n = 0; n < fireTimes.length; n++) {
    await vi.advanceTimersByTimeAsync(fireTimes[n] - 1 - now);
    expect(calls()).toBe(n + 1);
    await vi.advanceTimersByTimeAsync(1);
    now = fireTimes[n];
    expect(calls()).toBe(n + 2);
  }
  await vi.advanceTimersByTimeAsync(0);
  await pending;
  expect(calls()).toBe(ATTEMPTS);
}

describe('retry backoff ladder', () => {
  const originalEnabled = CacheConfig.enabled;
  let noaa: NOAAService;
  let openMeteo: OpenMeteoService;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    // Construct before the fake clock: the cache-cleanup interval stays real (G133).
    noaa = new NOAAService();
    openMeteo = new OpenMeteoService();
    vi.useFakeTimers();
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function noaaSpy() {
    const client = (noaa as unknown as { client: Client }).client;
    return vi.spyOn(client, 'get').mockRejectedValue(retryable('NOAA'));
  }

  function openMeteoSpy() {
    const client = (openMeteo as unknown as { forecastClient: Client }).forecastClient;
    return vi.spyOn(client, 'get').mockRejectedValue(retryable('OpenMeteo'));
  }

  it('NOAA getAlerts, jitter floor (random 0): retries fire at 500, 1500, 3500 ms', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const spy = noaaSpy();
    await walkLadder(() => noaa.getAlerts(DENVER.lat, DENVER.lon), () => spy.mock.calls.length, [500, 1500, 3500]);
  });

  it('NOAA getAlerts, jitter ceiling (random 0.999999): retries fire at 999, 2998, 6997 ms', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999999);
    const spy = noaaSpy();
    await walkLadder(() => noaa.getAlerts(DENVER.lat, DENVER.lon), () => spy.mock.calls.length, [999, 2998, 6997]);
  });

  it('Open-Meteo getForecast, jitter floor (random 0): retries fire at 500, 1500, 3500 ms', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const spy = openMeteoSpy();
    await walkLadder(() => openMeteo.getForecast(DENVER.lat, DENVER.lon), () => spy.mock.calls.length, [500, 1500, 3500]);
  });

  it('Open-Meteo getForecast, jitter ceiling (random 0.999999): retries fire at 999, 2998, 6997 ms', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999999);
    const spy = openMeteoSpy();
    await walkLadder(() => openMeteo.getForecast(DENVER.lat, DENVER.lon), () => spy.mock.calls.length, [999, 2998, 6997]);
  });
});

// ---------------------------------------------------------------------------
// Inside a tool budget (retry-sleep-tool-budget T2). Appended; the cases above
// are the lock and are unchanged. ES imports hoist, so these sit here.
// ---------------------------------------------------------------------------

import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { RateLimitError } from '../../src/errors/ApiError.js';
import { runWithToolBudget, skippedBackoffMs } from '../../src/utils/toolBudget.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import type { MockInstance } from 'vitest';

/**
 * A backoff the budget cannot fit is not taken (`backoffFitsToolBudget`): the
 * ladder ends with the error it has. `Math.random` is pinned to 0, so the
 * delays are 500, 1 000, 2 000 ms, and a sleep is taken only when the
 * remainder is more than the delay plus 5 000 ms.
 *
 * Neither `NOAAService.getAlerts` nor `OpenMeteoService.getForecast` goes
 * through `sharedPull`: the ladder reads the budget this test opens, not a
 * fresh one. The budget clock is the faked `Date` (G155).
 *
 * Same-instance and timing cases stub `client.get` (G70). NOAA's warn and
 * `wasLogged` cases need the real interceptor (triage codex-R3): only a 429
 * records a ladder warn, so the adapter is stubbed to answer 429 and
 * `handleError` builds the `RateLimitError` the caller sees.
 */
describe('retry backoff ladder — inside a tool budget', () => {
  const originalEnabled = CacheConfig.enabled;
  let noaa: NOAAService;
  let openMeteo: OpenMeteoService;
  let warnSpy: MockInstance<typeof logger.warn>;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    // Construct before the fake clock: the cache-cleanup interval stays real (G133).
    noaa = new NOAAService();
    openMeteo = new OpenMeteoService();
    vi.useFakeTimers();
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function underBudget<T>(budgetMs: number, fn: () => Promise<T>): Promise<unknown> {
    const base = Date.now();
    return runWithToolBudget(budgetMs, fn, { now: () => Date.now() - base }).then(
      () => new Error('expected a rejection, got a resolution'),
      (e: unknown) => e
    );
  }

  /** Every NOAA request answers 429 through the real response interceptor. */
  function noaa429Adapter(): ReturnType<typeof vi.fn> {
    const client = (noaa as unknown as { client: { defaults: { adapter: unknown } } }).client;
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      const response = { status: 429, statusText: '', headers: {}, config, data: {} } as AxiosResponse;
      throw new AxiosError('Request failed with status code 429', 'ERR_BAD_REQUEST', config, undefined, response);
    });
    client.defaults.adapter = adapter;
    return adapter;
  }

  it('NOAA, budget 5 500: the first backoff (500) does not fit → the same error, one call, no sleep', async () => {
    const error = retryable('NOAA');
    const spy = vi.spyOn((noaa as unknown as { client: Client }).client, 'get').mockRejectedValue(error);

    const pending = underBudget(5_500, () => noaa.getAlerts(DENVER.lat, DENVER.lon));
    await vi.advanceTimersByTimeAsync(10_000);
    const caught = await pending;

    expect(caught).toBe(error);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((caught as ServiceUnavailableError).causeCode).not.toBe('ECONNABORTED');
    expect(skippedBackoffMs(caught)).toBe(500);
  });

  it('NOAA 429, budget 5 500: one ladder warn with no attempts key, and the error is marked logged', async () => {
    const adapter = noaa429Adapter();

    const pending = underBudget(5_500, () => noaa.getAlerts(DENVER.lat, DENVER.lon));
    await vi.advanceTimersByTimeAsync(10_000);
    const caught = await pending;

    expect(caught).toBeInstanceOf(RateLimitError);
    expect(adapter).toHaveBeenCalledTimes(1);
    const ladderWarns = warnSpy.mock.calls.filter(c => c[0] === 'Rate limit exceeded');
    expect(ladderWarns).toEqual([['Rate limit exceeded', { service: 'NOAA', securityEvent: true }]]);
    expect(wasLogged(caught)).toBe(true);
  });

  it('NOAA, budget 5 501: the first retry fires at 500 ms as today', async () => {
    const spy = vi.spyOn((noaa as unknown as { client: Client }).client, 'get').mockRejectedValue(retryable('NOAA'));

    const pending = underBudget(5_501, () => noaa.getAlerts(DENVER.lat, DENVER.lon));
    await vi.advanceTimersByTimeAsync(499);
    expect(spy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(spy).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    await pending;
    // 1 000 + 5 000 does not fit the 5 001 left at 500 ms: the ladder ends there.
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('NOAA 429, budget 6 400: sleeps 500, then the 1 000 backoff does not fit → two calls, attempts: 2, marked logged', async () => {
    const adapter = noaa429Adapter();

    const pending = underBudget(6_400, () => noaa.getAlerts(DENVER.lat, DENVER.lon));
    await vi.advanceTimersByTimeAsync(0);
    expect(adapter).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    const caught = await pending;

    expect(caught).toBeInstanceOf(RateLimitError);
    expect(adapter).toHaveBeenCalledTimes(2);
    const ladderWarns = warnSpy.mock.calls.filter(c => c[0] === 'Rate limit exceeded');
    expect(ladderWarns).toEqual([['Rate limit exceeded', { service: 'NOAA', securityEvent: true, attempts: 2 }]]);
    expect(wasLogged(caught)).toBe(true);
    expect(skippedBackoffMs(caught)).toBe(1_000);
  });

  it('Open-Meteo, budget 5 500: the first backoff does not fit → the same error, one call', async () => {
    const error = retryable('OpenMeteo');
    const client = (openMeteo as unknown as { forecastClient: Client }).forecastClient;
    const spy = vi.spyOn(client, 'get').mockRejectedValue(error);

    const pending = underBudget(5_500, () => openMeteo.getForecast(DENVER.lat, DENVER.lon));
    await vi.advanceTimersByTimeAsync(10_000);
    const caught = await pending;

    expect(caught).toBe(error);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(skippedBackoffMs(caught)).toBe(500);
  });

  it('Open-Meteo, budget 5 501: the first retry fires at 500 ms as today', async () => {
    const client = (openMeteo as unknown as { forecastClient: Client }).forecastClient;
    const spy = vi.spyOn(client, 'get').mockRejectedValue(retryable('OpenMeteo'));

    const pending = underBudget(5_501, () => openMeteo.getForecast(DENVER.lat, DENVER.lon));
    await vi.advanceTimersByTimeAsync(499);
    expect(spy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(spy).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    await pending;
    // 1 000 + 5 000 does not fit the 5 001 left at 500 ms: the ladder ends there.
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('outside a budget the ladder is unchanged: four calls', async () => {
    const spy = vi.spyOn((noaa as unknown as { client: Client }).client, 'get').mockRejectedValue(retryable('NOAA'));
    await walkLadder(() => noaa.getAlerts(DENVER.lat, DENVER.lon), () => spy.mock.calls.length, [500, 1500, 3500]);
  });
});
