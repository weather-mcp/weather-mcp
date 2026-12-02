/**
 * `runWithFreshToolBudget` (design plan `plan-shared-pull-budget`, §2): a nested budget of the
 * enclosing budget's length, starting now, on the enclosing clock.
 */
import { describe, it, expect } from 'vitest';
import {
  runWithToolBudget,
  runWithFreshToolBudget,
  remainingToolBudgetMs,
} from '../../src/utils/toolBudget.js';

describe('runWithFreshToolBudget', () => {
  it('outside a run, fn runs with no budget', async () => {
    const seen = await runWithFreshToolBudget(() => Promise.resolve(remainingToolBudgetMs()));
    expect(seen).toBeUndefined();
  });

  it('nested, the remainder resets to the full length and counts down on the enclosing clock', async () => {
    let t = 0;
    const seen: (number | undefined)[] = [];
    await runWithToolBudget(
      55_000,
      async () => {
        t = 54_700;
        seen.push(remainingToolBudgetMs()); // enclosing: 300 left
        await runWithFreshToolBudget(() => {
          seen.push(remainingToolBudgetMs()); // fresh: full length
          t = 64_700;
          seen.push(remainingToolBudgetMs()); // 10 000 into the fresh budget
          return Promise.resolve();
        });
        seen.push(remainingToolBudgetMs()); // enclosing again, untouched: spent
      },
      { now: () => t }
    );
    expect(seen).toEqual([300, 55_000, 45_000, 0]);
  });

  it('repeats an operator budget longer than the floor', async () => {
    const t = 0;
    const seen = await runWithToolBudget(
      120_000,
      () => runWithFreshToolBudget(() => Promise.resolve(remainingToolBudgetMs())),
      { now: () => t }
    );
    expect(seen).toBe(120_000);
  });

  it("passes fn's value and rejection through", async () => {
    const boom = new Error('boom');
    await expect(
      runWithToolBudget(55_000, () => runWithFreshToolBudget(() => Promise.reject(boom)), { now: () => 0 })
    ).rejects.toBe(boom);
    await expect(
      runWithToolBudget(55_000, () => runWithFreshToolBudget(() => Promise.resolve(7)), { now: () => 0 })
    ).resolves.toBe(7);
  });
});
