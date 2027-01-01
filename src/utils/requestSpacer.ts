/**
 * Reservation-based spacing of request starts.
 *
 * A caller reserves its start slot synchronously, then waits for the slot to
 * arrive. Reading the clock and writing the next free slot happen in one
 * synchronous run, so concurrent callers can never be handed the same slot.
 * The old shape (read the last-request time, sleep, write the time after the
 * sleep) let every caller that arrived during the sleep read the same stale
 * value and start together.
 *
 * A reservation alone spaces the *nominal* slots. When the event loop is
 * blocked past two deadlines, Node delivers both overdue timers in one turn,
 * so each waiter re-checks the last actual start on every wake and sleeps the
 * remainder (G122).
 *
 * Inside a tool call the spacer also reads the remaining tool budget
 * (`toolBudget.ts`): a wait the budget cannot cover is refused with the seam's
 * spent-budget error (`budgetTimeoutError`, `sharedPull.ts`) instead of being
 * slept. Neither module imports this one, so there is no cycle.
 */

import { remainingToolBudgetMs } from './toolBudget.js';
import { budgetTimeoutError } from './sharedPull.js';

export interface RequestSpacerDeps {
  /**
   * Clock in ms. Defaults to `performance.now`, a monotonic clock: only
   * differences between readings are compared, so the epoch is irrelevant and
   * a system-clock correction cannot stretch or shrink a wait.
   */
  now?: () => number;
  /** Sleep for `ms`. Defaults to a ref'd global `setTimeout`, looked up at call time. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Spaces request **starts** at least `minIntervalMs` apart.
 *
 * Spacing is on starts, not completions: a slow request does not delay the
 * next slot. The queue depth is unbounded by decision (design section 1,
 * which names the revisit trigger). The budget is whatever set of callers
 * share one instance. Pure and I/O-free apart from the injected clock and
 * sleep.
 *
 * Spacing is re-checked against the last actual start on every wake, so
 * overdue timers delivered in one turn cannot dispatch together. A sleep that
 * resolves without moving the clock is an injection error and rejects, rather
 * than spinning.
 *
 * Inside a tool call, a wait the remaining budget cannot cover reserves no
 * slot and rejects at once with the seam's spent-budget error; outside one,
 * the spacer is unchanged.
 */
export class RequestSpacer {
  private nextSlot = Number.NEGATIVE_INFINITY;
  /** Clock reading at which the most recent caller was released. */
  private lastStart = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly minIntervalMs: number,
    deps: RequestSpacerDeps = {}
  ) {
    if (typeof minIntervalMs !== 'number' || !Number.isFinite(minIntervalMs) || minIntervalMs < 0) {
      throw new RangeError('RequestSpacer minIntervalMs must be a finite number >= 0');
    }
    this.now = deps.now ?? (() => performance.now());
    // The global is read when a sleep starts, never captured at module load,
    // so a spy installed later still sees the call. The timer is ref'd: the
    // wait is short and a caller is awaiting it.
    this.sleep =
      deps.sleep ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  }

  /**
   * Reserve the next start slot synchronously; resolve when it arrives.
   * `onWait` runs synchronously, once, with the wait in ms, only when the
   * wait is greater than zero.
   *
   * Inside a tool call, a wait of at least the remaining budget rejects with
   * `budgetTimeoutError()` and writes nothing: `nextSlot` and `lastStart` stay
   * as they were and `onWait` is not called, so the refused caller pushes no
   * later caller back. The tie rejects (the request would start at a spent
   * budget). A zero wait is never refused here; the seam answers a spent budget.
   *
   * Not `async`: the read of the clock, the read of the budget, the decision
   * and the write of `nextSlot` must be one synchronous run, with no `await`
   * above the write (G20).
   *
   * `isWantedIn(ms)` says whether anybody still waits for the answer `ms` from
   * now. A start that nobody would wait for is refused in the same way as one
   * past the budget, here and again after each sleep. Without it nothing changes.
   */
  reserve(onWait?: (waitMs: number) => void, isWantedIn: (ms: number) => boolean = () => true): Promise<void> {
    const now = this.now();
    const slot = Math.max(now, this.nextSlot);
    const wait = slot - now;
    const remaining = remainingToolBudgetMs();
    if ((wait > 0 && remaining !== undefined && wait >= remaining) || !isWantedIn(wait)) {
      return Promise.reject(budgetTimeoutError());
    }
    this.nextSlot = slot + this.minIntervalMs;
    if (wait <= 0) {
      this.release(now);
      return Promise.resolve();
    }
    onWait?.(wait);
    return this.sleep(wait).then(() => this.recheck(now, isWantedIn));
  }

  /**
   * After a wake: release if a full interval has passed since the last actual
   * start, else sleep the remainder and look again. The read, the compare and
   * the record are one synchronous run, so a sibling woken in the same turn
   * sees the start just recorded. `onWait` is not called for these sleeps.
   *
   * Runs in a `.then` continuation, which keeps the reserving caller's async
   * context, so the budget read here is that caller's. A remainder the
   * re-check sleep would reach rejects with `budgetTimeoutError()`. The
   * waiter's nominal slot is not returned: later reservations already sit
   * behind it, and moving `nextSlot` back could hand two callers one slot.
   */
  private recheck(before: number, isWantedIn: (ms: number) => boolean): Promise<void> {
    const now = this.now();
    if (now === before) {
      return Promise.reject(
        new Error('RequestSpacer: the injected sleep resolved without advancing the injected clock')
      );
    }
    const due = this.lastStart + this.minIntervalMs;
    const remaining = remainingToolBudgetMs();
    if (!isWantedIn(Math.max(0, due - now))) {
      return Promise.reject(budgetTimeoutError());
    }
    if (now < due) {
      if (remaining !== undefined && due - now >= remaining) {
        return Promise.reject(budgetTimeoutError());
      }
      return this.sleep(due - now).then(() => this.recheck(now, isWantedIn));
    }
    // The interval is clear, but a spent budget means the seam refuses this request before it is
    // sent. Recording it as a start would space the next caller behind a request that never went
    // out, so reject instead, and leave `nextSlot` as it is (as the rejection above does). The
    // read, the decision and `release` stay one synchronous run (G20).
    if (remaining !== undefined && remaining <= 0) {
      return Promise.reject(budgetTimeoutError());
    }
    this.release(now);
    return Promise.resolve();
  }

  /** Record an actual start and keep later reservations behind it. */
  private release(now: number): void {
    this.lastStart = now;
    this.nextSlot = Math.max(this.nextSlot, now + this.minIntervalMs);
  }
}
