import type { TestContext } from 'vitest';
import { parseEnvBoolean } from '../../src/utils/envBoolean.js';

/**
 * The one way a live test reports "this run could not verify the upstream".
 *
 * Under the live project's `retry: 1`, Vitest 5.1.0 records each finished attempt in
 * `ctx.task.result.attempts` (`{ state, errors, retryIndex, ... }`) and keeps the failed
 * attempts' errors in `ctx.task.result.errors`. A skip on attempt 2 would replace a failed
 * attempt 1 with a skipped result, so a real assertion failure would read as a skip. When an
 * earlier attempt failed, rethrow that attempt's error; otherwise skip with the note.
 */
export function skipUnverified(ctx: TestContext, note: string): never {
  const result = ctx.task.result;
  const failedBefore = result?.attempts?.some((a) => a.state === 'fail') ?? false;
  if (failedBefore) {
    const recorded = result?.errors?.[0];
    const error = new Error(recorded?.message ?? 'a previous attempt of this test failed');
    if (recorded?.name) error.name = recorded.name;
    if (recorded?.stack) error.stack = recorded.stack;
    throw error;
  }
  return ctx.skip(note);
}

/**
 * Skips a case that asks a rationed source, when `LIVE_SKIP_RATIONED` is on. Off by default. An
 * unreadable value fails the case, so a typing mistake never sends a request. Call it first in the
 * case, before a service is built. A release still needs one full run.
 */
export function skipRationed(ctx: TestContext, source: string): void {
  const on = parseEnvBoolean(process.env.LIVE_SKIP_RATIONED);
  if (on === 'invalid') {
    throw new Error('LIVE_SKIP_RATIONED must be true, false, 1 or 0');
  }
  if (on === true) {
    skipUnverified(ctx, `${source}: left out by LIVE_SKIP_RATIONED`);
  }
}
