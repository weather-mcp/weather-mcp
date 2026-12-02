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
 * semantics). Two things nest. A shared in-flight pull runs under
 * `runWithFreshToolBudget`, a fresh budget of the same length starting when the
 * pull starts (`sharedPull.ts`), so a pull does not inherit the deadline of
 * whichever tool call happened to start it. A step that must leave a slice for
 * a later step in the same tool call runs under `runWithToolBudgetReserve`,
 * which ends the step's deadline early by a fixed reserve.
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
 * Run `fn` under the enclosing budget's deadline moved `reserveMs` earlier, so
 * a later step in the same tool call keeps the last slice. Outside a run, `fn`
 * runs as it is, with no budget. The enclosing store is not changed.
 *
 * The new deadline comes from the enclosing `deadlineAt`, never from the
 * clock, so sibling calls made at different times end at the same instant. The
 * budget length is kept, so a `runWithFreshToolBudget` started inside (a shared
 * pull) still gets the full length. The deadline is not clamped: a reserve
 * larger than the remainder puts it in the past, and `remainingToolBudgetMs`
 * returns `0`. A reserve that is not finite or not positive is `0`.
 *
 * Literal nesting composes: a reserve inside a reserve ends `2 x reserveMs`
 * early. Callers use it on sibling steps, never nested. This arms no timer
 * (G114); the per-request deadline at the HTTP seam does the aborting.
 */
export function runWithToolBudgetReserve<T>(reserveMs: number, fn: () => Promise<T>): Promise<T> {
  const enclosing = storage.getStore();
  if (enclosing === undefined) {
    return fn();
  }
  const reserve = Number.isFinite(reserveMs) && reserveMs > 0 ? reserveMs : 0;
  const store: ToolBudgetStore = {
    deadlineAt: enclosing.deadlineAt - reserve,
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
