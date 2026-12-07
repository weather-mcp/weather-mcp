/**
 * `sharedPull` optional caller wait limit. Fake pulls; the budget clock is the faked `Date.now`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sharedPull } from '../../src/utils/sharedPull.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const FULL = 55_000;
const clock = { now: () => Date.now() };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
}

class TimedOut extends Error {}
const spent = (): never => {
  throw new TimedOut('X request timed out');
};

function track<T>(p: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown; at?: number } = { settled: false };
  p.then(
    v => Object.assign(state, { settled: true, value: v, at: Date.now() }),
    e => Object.assign(state, { settled: true, error: e, at: Date.now() })
  );
  return state;
}

describe('sharedPull wait limit', () => {
  let t0: number;
  beforeEach(() => {
    vi.useFakeTimers();
    t0 = Date.now();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a joiner with a limit settles at the limit while the pull completes and caches', async () => {
    const map = new Map<string, Promise<unknown>>();
    const upstream = deferred<string>();
    const start = vi.fn(() => upstream.promise);

    const leader = track(runWithToolBudget(FULL, () => sharedPull(map, 'k', start, spent), clock));
    const joiner = track(
      runWithToolBudget(FULL, () => sharedPull(map, 'k', start, spent, 5_000), clock)
    );

    await vi.advanceTimersByTimeAsync(5_000);
    expect(joiner.error).toBeInstanceOf(TimedOut);
    expect(joiner.at! - t0).toBe(5_000);
    expect(leader.settled).toBe(false);

    upstream.resolve('answer');
    await vi.advanceTimersByTimeAsync(0);
    expect(leader.value).toBe('answer');
    expect(start).toHaveBeenCalledTimes(1);
    expect(map.size).toBe(0);
  });

  it('a limit larger than the remainder: the remainder wins', async () => {
    const map = new Map<string, Promise<unknown>>();
    const upstream = deferred<string>();
    const call = track(
      runWithToolBudget(300, () => sharedPull(map, 'k', () => upstream.promise, spent, 20_000), clock)
    );
    await vi.advanceTimersByTimeAsync(300);
    expect(call.error).toBeInstanceOf(TimedOut);
    expect(call.at! - t0).toBe(300);
  });

  it('no limit keeps today\'s timing: waits the whole remainder', async () => {
    const map = new Map<string, Promise<unknown>>();
    const upstream = deferred<string>();
    const call = track(
      runWithToolBudget(8_000, () => sharedPull(map, 'k', () => upstream.promise, spent), clock)
    );
    await vi.advanceTimersByTimeAsync(7_999);
    expect(call.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(call.error).toBeInstanceOf(TimedOut);
    expect(call.at! - t0).toBe(8_000);
  });

  it.each([[NaN], [0], [-5]])('an invalid limit (%s) is ignored', async limit => {
    const map = new Map<string, Promise<unknown>>();
    const upstream = deferred<string>();
    const call = track(
      runWithToolBudget(8_000, () => sharedPull(map, 'k', () => upstream.promise, spent, limit), clock)
    );
    await vi.advanceTimersByTimeAsync(7_999);
    expect(call.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(call.error).toBeInstanceOf(TimedOut);
    expect(call.at! - t0).toBe(8_000);
  });

  it('outside a budget the limit is ignored and the pull itself is returned', async () => {
    const map = new Map<string, Promise<unknown>>();
    const upstream = deferred<string>();
    const returned = sharedPull(map, 'k', () => upstream.promise, spent, 100);
    // The very promise stored under the key, not a wrapper around it.
    expect(map.get('k')).toBeDefined();
    expect(returned).toBe(map.get('k'));
    const call = track(returned);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(call.settled).toBe(false);
    upstream.resolve('answer');
    await vi.advanceTimersByTimeAsync(0);
    expect(call.value).toBe('answer');
  });
});
