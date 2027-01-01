/**
 * The bounded wait of a section, in two forms:
 * - `runBoundedSection`, for a section that is left out without a word: races its work against a limit,
 *   never rejects, and writes at most one line to the log that explains a missing section.
 * - `withinSectionWait`, for a caller with its own failure path, whether that path prints a line in the answer
 *   or not: the work's own outcome, or a rejection at the limit. It writes nothing; the caller's one failure
 *   path gives the text, if any, and the log line.
 *
 * What follows is about `runBoundedSection`.
 *
 * **The clock decides as well as the timer (G293).** A timer callback cannot run during synchronous work, so
 * a failure can land past the limit before the callback has set any flag. `isOver()` therefore tests the
 * end instant too. A failure or an empty end past the limit counts as an expired wait. A section with text
 * that arrives late, before the callback ran, is still returned.
 *
 * **One line.** Inside the wait, the line is the section's own, written through `omit` or `onFailure`. After
 * it, the line is `onExpired`. Whoever wrote first is the last. The helper writes no text itself and does
 * not read `wasLogged`: each section's `onFailure` does.
 *
 * In both, the timer is ref'd (G114), its callback is bound to the scheduling context (G201), and it is
 * cleared on every path. The work is not cancelled: a late answer is still cached for the next call.
 */

import { AsyncResource } from 'node:async_hooks';

/** What the work sees of its wait. */
export interface WaitState {
  /** True once the limit has passed, by the clock or by the timer. Writes nothing. */
  isOver(): boolean;
  /** Ends the section with no text: calls `log` when the wait is not over, and returns `''`. */
  omit(log: () => void): '';
}

/**
 * @param limitMs The section's own wait.
 * @param work The section's text, or `''` for no section. Starts at once; a synchronous throw is a failure.
 * @param onFailure Called for a failure inside the wait.
 * @param onExpired Called when the wait ends with no text and no line was written.
 */
export async function runBoundedSection(
  limitMs: number,
  work: (state: WaitState) => Promise<string>,
  onFailure: (error: unknown) => void,
  onExpired: () => void
): Promise<string> {
  const endsAtMs = performance.now() + limitMs;
  let expired = false;
  let explained = false;
  const state: WaitState = {
    isOver() {
      if (!expired && performance.now() >= endsAtMs) expired = true;
      return expired;
    },
    omit(log) {
      if (!state.isOver()) {
        explained = true;
        log();
      }
      return '';
    }
  };

  const EXPIRED = Symbol('expired');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<typeof EXPIRED>((resolve) => {
    timer = setTimeout(AsyncResource.bind(() => resolve(EXPIRED)), limitMs);
  });

  // The rejection handler is attached before the race, so a late failure is never unhandled.
  const guarded = (async () => work(state))().catch((error: unknown) => state.omit(() => onFailure(error)));

  try {
    const result = await Promise.race([guarded, expiry]);
    if (result !== EXPIRED && (result !== '' || !state.isOver())) return result;
    expired = true;
    if (!explained) onExpired();
    return '';
  } finally {
    clearTimeout(timer);
  }
}

/** The wait of a `withinSectionWait` caller ended before its work did. */
export class SectionWaitExpiredError extends Error {
  constructor() {
    super('section wait expired');
    this.name = 'SectionWaitExpiredError';
  }
}

/**
 * `work`'s own outcome, or a `SectionWaitExpiredError` once `limitMs` has passed. For a caller with its own
 * failure path, stated or silent: that path answers either way. The work starts at once, and a synchronous throw is a
 * rejection. The work is not cancelled, and the race handles its late rejection.
 *
 * The work gets `remainingMs`, what is left of its wait by the clock or by the timer (G293), `0` when it has ended. Work
 * of several steps reads it before each one, and hands it to a service that queues its requests.
 */
export async function withinSectionWait<T>(
  limitMs: number,
  work: (remainingMs: () => number) => Promise<T>
): Promise<T> {
  const endsAtMs = performance.now() + limitMs;
  let expired = false;
  const remainingMs = (): number => (expired ? 0 : Math.max(0, endsAtMs - performance.now()));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(AsyncResource.bind(() => {
      expired = true;
      reject(new SectionWaitExpiredError());
    }), limitMs);
  });
  try {
    return await Promise.race([work(remainingMs), expiry]);
  } finally {
    clearTimeout(timer);
  }
}
