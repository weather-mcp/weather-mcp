/**
 * One wall-clock budget per tool call.
 *
 * A tool call can start many requests, one after another or fanned out. Each
 * request has its own deadline (`httpDeadline.ts`), so the calls together can
 * outlast the client. The budget is the single instant by which the whole tool
 * call must have answered: `max(API_TIMEOUT_MS, 55 000)` ms after it starts.
 *
 * The budget travels in an `AsyncLocalStorage`. Every request a tool call
 * starts can read it at the HTTP seam, so no parameter is threaded through 17
 * handlers and 20 services.
 *
 * Why `max`: an operator who sets `API_TIMEOUT_MS` above the floor asked for
 * longer requests, and the budget must not cut them short. Why 55 000: the
 * MCP SDK abandons a request after `DEFAULT_REQUEST_TIMEOUT_MSEC` (60 000,
 * `protocol.js:8`). The 5 s margin lets the server answer first.
 *
 * Why monotonic: the clock defaults to `performance.now`, as `RequestSpacer`
 * does. Only differences are compared, so a system-clock correction cannot
 * stretch or shrink the budget.
 *
 * This module arms no timer of its own. It holds a deadline instant, not a
 * timer. The per-request deadline, clamped to the remainder, does the
 * aborting (G114).
 *
 * A nested run replaces the budget for its own scope (`AsyncLocalStorage`
 * semantics). A shared in-flight pull nests: it runs under
 * `runWithFreshToolBudget`, a fresh budget of the same length starting when the
 * pull starts (`sharedPull.ts`), so a pull does not inherit the deadline of
 * whichever tool call happened to start it.
 *
 * A retry backoff asks `backoffFitsToolBudget` before it sleeps: it is taken
 * only when a retry can still run after it, so the ladder never sleeps into a
 * spent budget. Outside a run the answer is always yes.
 *
 * Pure and I/O-free apart from the injected clock.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

/** The SDK's 60 000 ms request timeout, less a 5 s margin. */
export const TOOL_BUDGET_FLOOR_MS = 55_000;

export interface ToolBudgetDeps {
  /**
   * Monotonic clock in ms. Defaults to `() => performance.now()`, looked up
   * at call time so a spy installed after import is seen.
   */
  now?: () => number;
}

interface ToolBudgetStore {
  deadlineAt: number;
  now: () => number;
  /** The budget's full length, so a nested fresh budget can repeat it. */
  budgetMs: number;
}

const storage = new AsyncLocalStorage<ToolBudgetStore>();

/**
 * The budget for one tool call: the larger of the configured API timeout and
 * the floor. A non-finite or non-positive input gives the floor.
 */
export function toolBudgetMs(apiTimeoutMs: number): number {
  if (!Number.isFinite(apiTimeoutMs) || apiTimeoutMs <= 0) {
    return TOOL_BUDGET_FLOOR_MS;
  }
  return Math.max(apiTimeoutMs, TOOL_BUDGET_FLOOR_MS);
}

/**
 * Run `fn` with a budget of `budgetMs` starting now. The store is installed
 * synchronously, before `fn` runs its first statement. `fn`'s value passes
 * through and its rejection propagates as the same object.
 */
export function runWithToolBudget<T>(
  budgetMs: number,
  fn: () => Promise<T>,
  deps: ToolBudgetDeps = {}
): Promise<T> {
  const now = deps.now ?? (() => performance.now());
  const store: ToolBudgetStore = { deadlineAt: now() + budgetMs, now, budgetMs };
  return storage.run(store, fn);
}

/**
 * Run `fn` under a fresh budget of the enclosing budget's length, starting
 * now, on the enclosing clock. Outside a run, `fn` runs as it is, with no
 * budget. The enclosing store is not changed.
 *
 * A shared in-flight pull runs here (`sharedPull.ts`): its lifetime is a
 * property of the pull, not of the tool call that started it.
 */
export function runWithFreshToolBudget<T>(fn: () => Promise<T>): Promise<T> {
  const enclosing = storage.getStore();
  if (enclosing === undefined) {
    return fn();
  }
  const store: ToolBudgetStore = {
    deadlineAt: enclosing.now() + enclosing.budgetMs,
    now: enclosing.now,
    budgetMs: enclosing.budgetMs
  };
  return storage.run(store, fn);
}

/**
 * Milliseconds left in the current tool call's budget, or `undefined` outside
 * a run. Never negative: `0` means spent.
 */
export function remainingToolBudgetMs(): number | undefined {
  const store = storage.getStore();
  if (store === undefined) return undefined;
  return Math.max(0, store.deadlineAt - store.now());
}

/**
 * The least budget a retry attempt needs to be worth starting: 5 s.
 *
 * Evidence. A direct request's connect phase is cut at `CONNECT_TIMEOUT_MS`
 * (5 000 ms, `httpDeadline.ts`); an attempt with less cannot reach its own
 * connect cut, so its failure would be the budget's, not the upstream's. A
 * healthy upstream answers far inside that: measured live on 2026-12-02 (three
 * requests each), NOAA `/points` and the Seattle grid forecast took 70-145 ms,
 * and an Open-Meteo 7-day forecast for Paris 86-125 ms. A literal, because importing `httpDeadline.ts` here would be a
 * cycle; `tests/unit/tool-budget-backoff.test.ts` asserts it stays at or above
 * `CONNECT_TIMEOUT_MS`.
 */
export const MIN_RETRY_ATTEMPT_MS = 5_000;

/**
 * True when sleeping `delayMs` still leaves more than `MIN_RETRY_ATTEMPT_MS`
 * of the tool budget, or outside a run. Strict: at equality it is false. A
 * negative or non-finite delay is false inside a run.
 */
export function backoffFitsToolBudget(delayMs: number): boolean {
  const remaining = remainingToolBudgetMs();
  if (remaining === undefined) return true;
  return (
    Number.isFinite(delayMs) &&
    delayMs >= 0 &&
    remaining > delayMs + MIN_RETRY_ATTEMPT_MS
  );
}

/**
 * Skipped backoffs, by the error the ladder ended with. A ladder that ends
 * early (`backoffFitsToolBudget` false) records the wait it did not take, so a
 * caller that would have acted at a later instant (the forecast handoff to MET
 * Norway, `runWithMetnoHandoff`) can tell that the ladder's error arrived early.
 * Weak keys: an error that is dropped takes its mark with it.
 */
const skippedBackoffs = new WeakMap<object, number>();

/**
 * Record that the ladder ending with `error` skipped a backoff of `delayMs`.
 * A non-object error, or a negative or non-finite delay, records nothing.
 */
export function markSkippedBackoff(error: unknown, delayMs: number): void {
  if (typeof error !== 'object' || error === null) return;
  if (!Number.isFinite(delayMs) || delayMs < 0) return;
  skippedBackoffs.set(error, delayMs);
}

/**
 * The backoff the ladder skipped before it ended with `error`, or `undefined`
 * when it took every backoff (or never reached one).
 */
export function skippedBackoffMs(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  return skippedBackoffs.get(error);
}
