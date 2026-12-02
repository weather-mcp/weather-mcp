import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { RateLimitError } from '../../src/errors/ApiError.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

/**
 * The climate normals pull's one retry inside a tool budget
 * (retry-sleep-tool-budget T2). `fetchNormalsTable` retries a 429 once after
 * `2 000 + random * 500` ms; `Math.random` is pinned to 0, so the delay is
 * 2 000 ms and the retry is taken only when the remainder is more than
 * 2 000 + 5 000 ms. The test sits before the `'retrying once'` warn, so the log
 * never claims a retry that does not happen.
 *
 * The pull goes through `sharedPull`, which runs it on a fresh budget of the
 * same length from the pull's start (t = 0 here): the remainder is the
 * budget this test opens. The spy sits at the archive `client.get`, under
 * `makeRequest` and its ladder (G70). The service is built before the fake
 * clock (G133); the budget clock is the faked `Date` (G155).
 */

type Client = { get: (...args: unknown[]) => Promise<unknown> };

const KC = { lat: 39.0997, lon: -94.5786 };
const RETRY_WARN = 'Climate normals archive pull rate-limited, retrying once';

function availableFixture(): OpenMeteoHistoricalResponse {
  const count = 20;
  const time = Array.from({ length: count }, (_, i) => `${1991 + i}-01-15`);
  return {
    latitude: KC.lat,
    longitude: KC.lon,
    elevation: 268,
    timezone: 'UTC',
    timezone_abbreviation: 'UTC',
    generationtime_ms: 0.5,
    utc_offset_seconds: 0,
    daily: {
      time,
      temperature_2m_max: Array(count).fill(10),
      temperature_2m_min: Array(count).fill(0),
      precipitation_sum: Array(count).fill(5),
    },
  };
}

describe('climate normals retry — inside a tool budget', () => {
  const originalEnabled = CacheConfig.enabled;
  let service: OpenMeteoService;
  let warnSpy: MockInstance<typeof logger.warn>;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    service = new OpenMeteoService();
    vi.useFakeTimers();
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function archiveGet() {
    return vi.spyOn((service as unknown as { client: Client }).client, 'get');
  }

  function underBudget<T>(budgetMs: number, fn: () => Promise<T>): Promise<{ value?: T; error?: unknown }> {
    const base = Date.now();
    return runWithToolBudget(budgetMs, fn, { now: () => Date.now() - base }).then(
      value => ({ value }),
      (error: unknown) => ({ error })
    );
  }

  it('budget 7 000 (boundary): no retry — the 429 propagates, one call, no "retrying once" warn', async () => {
    const rateLimited = new RateLimitError('OpenMeteo');
    const spy = archiveGet().mockRejectedValue(rateLimited);

    const pending = underBudget(7_000, () => service.getClimateNormals(KC.lat, KC.lon, 1, 15));
    await vi.advanceTimersByTimeAsync(3_000);
    const out = await pending;

    expect(out.error).toBe(rateLimited);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls.filter(c => c[0] === RETRY_WARN)).toHaveLength(0);
  });

  it('budget 8 000: the retry runs at 2 000 ms as today and the table resolves', async () => {
    const spy = archiveGet()
      .mockRejectedValueOnce(new RateLimitError('OpenMeteo'))
      .mockResolvedValue({ data: availableFixture() });

    const pending = underBudget(8_000, () => service.getClimateNormals(KC.lat, KC.lon, 1, 15));
    await vi.advanceTimersByTimeAsync(1_999);
    expect(spy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(spy).toHaveBeenCalledTimes(2);
    const out = await pending;

    expect(out.error).toBeUndefined();
    expect(out.value?.tempHigh).toBeCloseTo(50, 0);
    expect(warnSpy.mock.calls.filter(c => c[0] === RETRY_WARN)).toHaveLength(1);
  });
});
