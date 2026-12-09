import type { TestContext } from 'vitest';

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
