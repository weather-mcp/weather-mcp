/**
 * `sharedPull` (design plan `plan-shared-pull-budget`, §1–§2; contracts 1–6).
 *
 * Fake pulls, no service. The budget clock is `Date.now`, faked, so it moves with the timers
 * (G155). The helper reads the remainder synchronously at entry, and its timer callback reads no
 * store, so faked timer callbacks running outside the async store are safe here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sharedPull, budgetTimeoutError } from '../../src/utils/sharedPull.js';
import { runWithToolBudget, remainingToolBudgetMs } from '../../src/utils/toolBudget.js';

const FULL = 55_000;
const clock = { now: () => Date.now() };

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class TimedOut extends Error {}
const spent = (): never => {
  throw new TimedOut('X request timed out');
};

/** Settle state of a promise, readable synchronously after a flush. */
function track<T>(p: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown; at?: number } = { settled: false };
  p.then(
    v => Object.assign(state, { settled: true, value: v, at: Date.now() }),
    e => Object.assign(state, { settled: true, error: e, at: Date.now() })
  );
  return state;
}

describe('sharedPull', () => {
  let t0: number;
  beforeEach(() => {
    vi.useFakeTimers();
    t0 = Date.now();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('(1) a late leader does not fail a joiner', async () => {
    const map = new Map<string, Promise<unknown>>();
    const upstream = deferred<string>();
    const start = vi.fn(() => upstream.promise);

    const leader = track(runWithToolBudget(300, () => sharedPull(map, 'k', start, spent), clock));
    await vi.advanceTimersByTimeAsync(50);
    const joiner = track(runWithToolBudget(FULL, () => sharedPull(map, 'k', start, spent), clock));

    await vi.advanceTimersByTimeAsync(300);
    expect(leader.settled).toBe(true);
    expect(leader.error).toBeInstanceOf(TimedOut);
    expect(leader.at! - t0).toBe(300);
    expect(joiner.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1_100);
    upstream.resolve('answer');
    await vi.advanceTimersByTimeAsync(0);
    expect(joiner.value).toBe('answer');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('(2) a late joiner does not overrun: it is released at its own remainder while the leader resolves', async () => {
    const map = new Map<string, Promise<unknown>>();
    const upstream = deferred<string>();
    const start = vi.fn(() => upstream.promise);

    const leader = track(runWithToolBudget(FULL, () => sharedPull(map, 'k', start, spent), clock));
    await vi.advanceTimersByTimeAsync(50);
    const joiner = track(runWithToolBudget(400, () => sharedPull(map, 'k', start, spent), clock));

    await vi.advanceTimersByTimeAsync(400);
    expect(joiner.error).toBeInstanceOf(TimedOut);
    expect(joiner.at! - t0).toBe(450);
    expect(leader.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(2_550);
    upstream.resolve('answer');
    await vi.advanceTimersByTimeAsync(0);
    expect(leader.value).toBe('answer');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('(3) a spent budget starts nothing, and a throwing budgetSpent becomes a rejection', async () => {
    const map = new Map<string, Promise<unknown>>();
    const start = vi.fn(() => Promise.resolve('never'));
    let p: Promise<string> | undefined;
    // No synchronous throw out of the call.
    expect(() => {
      p = runWithToolBudget(0, () => sharedPull(map, 'k', start, spent), clock);
    }).not.toThrow();
    await expect(p).rejects.toBeInstanceOf(TimedOut);
    expect(start).not.toHaveBeenCalled();
    expect(map.size).toBe(0);

    // A budgetSpent that returns a value answers with it.
    const answered = await runWithToolBudget(0, () => sharedPull(map, 'k', start, () => 'view'), clock);
    expect(answered).toBe('view');
    expect(start).not.toHaveBeenCalled();
  });

  it("(3) a spent caller does not join a pull already in flight", async () => {
    const map = new Map<string, Promise<unknown>>();
    const upstream = deferred<string>();
    const start = vi.fn(() => upstream.promise);
    const leader = track(runWithToolBudget(FULL, () => sharedPull(map, 'k', start, spent), clock));
    await expect(runWithToolBudget(0, () => sharedPull(map, 'k', start, spent), clock)).rejects.toBeInstanceOf(
      TimedOut
    );
    upstream.resolve('answer');
    await vi.advanceTimersByTimeAsync(0);
    expect(leader.value).toBe('answer');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("(4) the pull's own store is fresh: inside start the remainder is the full length", async () => {
    const map = new Map<string, Promise<unknown>>();
    let inside: number | undefined;
    const start = vi.fn(() => {
      inside = remainingToolBudgetMs();
      return Promise.resolve('ok');
    });
    await vi.advanceTimersByTimeAsync(0);
    const result = runWithToolBudget(
      FULL,
      async () => {
        await vi.advanceTimersByTimeAsync(54_700); // 300 ms left for the leader
        expect(remainingToolBudgetMs()).toBe(300);
        return sharedPull(map, 'k', start, spent);
      },
      clock
    );
    await expect(result).resolves.toBe('ok');
    expect(inside).toBe(FULL);
  });

  it('(5) nothing is left behind after every caller has left and a late rejection settles', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const map = new Map<string, Promise<unknown>>();
      const upstream = deferred<string>();
      const a = track(runWithToolBudget(300, () => sharedPull(map, 'k', () => upstream.promise, spent), clock));
      const b = track(runWithToolBudget(400, () => sharedPull(map, 'k', () => upstream.promise, spent), clock));
      await vi.advanceTimersByTimeAsync(400);
      expect(a.error).toBeInstanceOf(TimedOut);
      expect(b.error).toBeInstanceOf(TimedOut);
      expect(map.size).toBe(1);

      upstream.reject(new Error('upstream failed late'));
      await vi.advanceTimersByTimeAsync(0);
      // Let Node's unhandled-rejection bookkeeping run on real ticks.
      vi.useRealTimers();
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(map.size).toBe(0);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('(5) a caller settled by the pull leaves no timer', async () => {
    const map = new Map<string, Promise<unknown>>();
    const upstream = deferred<string>();
    const p = runWithToolBudget(FULL, () => sharedPull(map, 'k', () => upstream.promise, spent), clock);
    expect(vi.getTimerCount()).toBe(1);
    upstream.resolve('ok');
    await expect(p).resolves.toBe('ok');
    expect(vi.getTimerCount()).toBe(0);
    expect(map.size).toBe(0);
  });

  it('(6) outside a budget the caller gets the pull itself and no timer is armed', async () => {
    const map = new Map<string, Promise<unknown>>();
    const upstream = deferred<string>();
    const first = sharedPull(map, 'k', () => upstream.promise, spent);
    const second = sharedPull(map, 'k', () => upstream.promise, spent);
    expect(second).toBe(first);
    expect(map.get('k')).toBe(first);
    expect(vi.getTimerCount()).toBe(0);
    upstream.resolve('ok');
    await expect(first).resolves.toBe('ok');
    expect(map.size).toBe(0);
  });

  it('(6) outside a budget the pull runs with no budget', async () => {
    const map = new Map<string, Promise<unknown>>();
    let inside: number | undefined = -1;
    await sharedPull(
      map,
      'k',
      () => {
        inside = remainingToolBudgetMs();
        return Promise.resolve('ok');
      },
      spent
    );
    expect(inside).toBeUndefined();
  });

  it('(7) same-key callers share one start; different keys do not', async () => {
    const map = new Map<string, Promise<unknown>>();
    const start = vi.fn(() => Promise.resolve('ok'));
    await Promise.all([
      runWithToolBudget(FULL, () => sharedPull(map, 'a', start, spent), clock),
      runWithToolBudget(FULL, () => sharedPull(map, 'a', start, spent), clock),
      runWithToolBudget(FULL, () => sharedPull(map, 'b', start, spent), clock),
    ]);
    expect(start).toHaveBeenCalledTimes(2);
    expect(map.size).toBe(0);
  });

  it('a pull rejection reaches every caller still waiting', async () => {
    const map = new Map<string, Promise<unknown>>();
    const upstream = deferred<string>();
    const boom = new Error('boom');
    const a = runWithToolBudget(FULL, () => sharedPull(map, 'k', () => upstream.promise, spent), clock);
    const b = runWithToolBudget(FULL, () => sharedPull(map, 'k', () => upstream.promise, spent), clock);
    upstream.reject(boom);
    await expect(a).rejects.toBe(boom);
    await expect(b).rejects.toBe(boom);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('budgetTimeoutError is in the seam vocabulary', () => {
    const err = budgetTimeoutError();
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('ECONNABORTED');
    expect(err.message).toBe('timeout of 0ms exceeded');
    expect(budgetTimeoutError()).not.toBe(err);
  });
});
