import { describe, it, expect } from 'vitest';
import type { TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';

const SKIPPED = new Error('skipped');

function fakeCtx(result: unknown): { ctx: TestContext; skipNotes: string[] } {
  const skipNotes: string[] = [];
  const ctx = {
    task: { result },
    skip: (note?: string) => {
      skipNotes.push(note ?? '');
      throw SKIPPED;
    },
  } as unknown as TestContext;
  return { ctx, skipNotes };
}

describe('skipUnverified', () => {
  it('skips with the note on a first attempt', () => {
    const { ctx, skipNotes } = fakeCtx({ state: 'run', attempts: [] });
    expect(() => skipUnverified(ctx, 'SWPC: transport failure (x)')).toThrow(SKIPPED);
    expect(skipNotes).toEqual(['SWPC: transport failure (x)']);
  });

  it('skips when the result has no attempts field', () => {
    const { ctx, skipNotes } = fakeCtx(undefined);
    expect(() => skipUnverified(ctx, 'n')).toThrow(SKIPPED);
    expect(skipNotes).toEqual(['n']);
  });

  it('rethrows the failed first attempt instead of skipping on a retry', () => {
    const { ctx, skipNotes } = fakeCtx({
      state: 'run',
      attempts: [{ state: 'fail', retryIndex: 0 }],
      errors: [{ name: 'AssertionError', message: 'expected 1 to be 2' }],
    });
    let thrown: unknown;
    try {
      skipUnverified(ctx, 'transport on retry');
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe('expected 1 to be 2');
    expect((thrown as Error).name).toBe('AssertionError');
    expect(skipNotes).toEqual([]);
  });
});
