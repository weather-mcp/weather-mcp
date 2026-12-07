/**
 * The one way a service joins a shared in-flight pull.
 *
 * The rule (design plan `plan-shared-pull-budget`, §1): **a shared pull runs on a full budget of
 * its own, counted from the moment it starts. A caller waits on it for no longer than what is left
 * of the caller's own budget.** The pull's lifetime belongs to the pull; the caller's wait belongs
 * to the caller. Joining never extends a caller's wait and never shortens it.
 *
 * This is G154's rule for the shared MQTT connection, applied to shared requests: bound the
 * caller's wait, never the shared thing. Before it, a pull carried the budget of whichever tool
 * call happened to start it (`toolBudget.ts` is an `AsyncLocalStorage`, and a promise keeps the
 * context it was created in), so a late leader failed a joiner that had time left, and a late
 * joiner waited past its own budget.
 *
 * - A caller whose budget is spent starts nothing and joins nothing: `budgetSpent()` answers at
 *   once, and the map is not read or written.
 * - Otherwise the caller joins the entry for `key`, or starts `start` under a fresh budget
 *   (`runWithFreshToolBudget`) and publishes it. The read, the lookup and the publish are one
 *   synchronous run (G20). The entry is deleted when the pull settles, identity-guarded.
 * - Outside a tool call (no budget) the caller gets the pull itself and no timer is armed.
 * - Inside one, the caller waits on one ref'd timer (G114) of its remaining budget, or of an
 *   optional caller `waitLimitMs` when that is a finite positive number smaller than the
 *   remainder (the smaller of the two wins). Outside a tool call the limit is ignored. When it fires,
 *   `budgetSpent()` runs in the caller's own async context (timers keep the context that set them,
 *   G171) and settles the caller. The pull keeps running, finishes within its own budget, and
 *   writes its cache; a rejection that arrives after every caller has left is handled.
 *
 * `budgetSpent` returns the value to answer with, or throws the error to reject with. Each site
 * makes it equal its own request-timeout answer, usually by passing `budgetTimeoutError()` through
 * its existing log-map-mark path.
 *
 * Reads no axios export: thirteen unit-test mocks of `axios` expose only `create`.
 */

import { remainingToolBudgetMs, runWithFreshToolBudget } from './toolBudget.js';

/**
 * A synthetic request timeout in the seam's spent-budget vocabulary (`httpDeadline.ts`): code
 * `ECONNABORTED`, message `timeout of 0ms exceeded`. A site's mapper reads it as the timeout it
 * already handles.
 */
export function budgetTimeoutError(): Error & { code: 'ECONNABORTED' } {
  return Object.assign(new Error('timeout of 0ms exceeded'), { code: 'ECONNABORTED' as const });
}

/**
 * Join or start the pull for `key` in `inFlight`, and wait on it for no longer than the caller's
 * remaining tool budget, or for `waitLimitMs` when that is finite, positive and smaller. A
 * missing limit, or no budget scope, keeps the old waits. See the module header for the rule.
 */
export function sharedPull<T>(
  inFlight: Map<string, Promise<unknown>>,
  key: string,
  start: () => Promise<T>,
  budgetSpent: () => T,
  waitLimitMs?: number
): Promise<T> {
  const remaining = remainingToolBudgetMs();
  if (remaining === 0) {
    // A throw inside `budgetSpent` becomes a rejection, never a synchronous throw.
    return new Promise<T>(resolve => resolve(budgetSpent()));
  }

  let pull = inFlight.get(key) as Promise<T> | undefined;
  if (pull === undefined) {
    const tracked: Promise<T> = runWithFreshToolBudget(start).finally(() => {
      if (inFlight.get(key) === tracked) {
        inFlight.delete(key);
      }
    });
    // A rejection that arrives after every caller has left is handled, not unhandled.
    tracked.catch(() => undefined);
    inFlight.set(key, tracked);
    pull = tracked;
  }

  if (remaining === undefined) {
    return pull;
  }

  const shared = pull;
  const waitMs =
    waitLimitMs !== undefined && Number.isFinite(waitLimitMs) && waitLimitMs > 0
      ? Math.min(waitLimitMs, remaining)
      : remaining;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    // Ref'd on purpose, G114.
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        resolve(budgetSpent());
      } catch (error) {
        reject(error);
      }
    }, Math.ceil(waitMs));
    shared.then(
      value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
