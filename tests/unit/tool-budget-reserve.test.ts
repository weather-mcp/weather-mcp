/**
 * `runWithToolBudgetReserve`: the enclosing deadline moved earlier by a fixed reserve, so a later
 * step in the same tool call keeps the last slice.
 */
import { describe, it, expect } from 'vitest';
import {
  runWithToolBudget,
  runWithFreshToolBudget,
  runWithToolBudgetReserve,
  remainingToolBudgetMs,
} from '../../src/utils/toolBudget.js';

describe('runWithToolBudgetReserve', () => {
  it('outside a run, fn runs with no budget', async () => {
    const seen = await runWithToolBudgetReserve(5_000, () => Promise.resolve(remainingToolBudgetMs()));
    expect(seen).toBeUndefined();
  });

  it('inside a run, the remainder is cut by the reserve and counts down on the enclosing clock', async () => {
    let t = 0;
    const seen: (number | undefined)[] = [];
    await runWithToolBudget(
      55_000,
      () =>
        runWithToolBudgetReserve(5_000, () => {
          seen.push(remainingToolBudgetMs());
          t = 10_000;
          seen.push(remainingToolBudgetMs());
          return Promise.resolve();
        }),
      { now: () => t }
    );
    expect(seen).toEqual([50_000, 40_000]);
  });

  it('sibling reserve runs end at the same instant', async () => {
    let t = 0;
    const seen: (number | undefined)[] = [];
    await runWithToolBudget(
      55_000,
      async () => {
        await runWithToolBudgetReserve(5_000, () => {
          seen.push(remainingToolBudgetMs());
          return Promise.resolve();
        });
        t = 40_000;
        await runWithToolBudgetReserve(5_000, () => {
          seen.push(remainingToolBudgetMs());
          return Promise.resolve();
        });
      },
      { now: () => t }
    );
    expect(seen).toEqual([50_000, 10_000]);
    // Both deadlines are 55 000 - 5 000: 0 + 50 000 === 40 000 + 10 000.
    expect(0 + seen[0]!).toBe(t + seen[1]!);
  });

  it('does not change the enclosing budget', async () => {
    const t = 0;
    const seen: (number | undefined)[] = [];
    await runWithToolBudget(
      55_000,
      async () => {
        await runWithToolBudgetReserve(5_000, () => Promise.resolve());
        seen.push(remainingToolBudgetMs());
      },
      { now: () => t }
    );
    expect(seen).toEqual([55_000]);
  });

  it('a reserve above the remainder reads 0, never negative', async () => {
    let t = 0;
    const seen = await runWithToolBudget(
      55_000,
      () => {
        t = 52_000;
        return runWithToolBudgetReserve(5_000, () => Promise.resolve(remainingToolBudgetMs()));
      },
      { now: () => t }
    );
    expect(seen).toBe(0);
  });

  it('a fresh budget started inside keeps the full length (G195)', async () => {
    const t = 0;
    const run = (budget: number): Promise<number | undefined> =>
      runWithToolBudget(
        budget,
        () =>
          runWithToolBudgetReserve(5_000, () =>
            runWithFreshToolBudget(() => Promise.resolve(remainingToolBudgetMs()))
          ),
        { now: () => t }
      );
    expect(await run(55_000)).toBe(55_000);
    expect(await run(90_000)).toBe(90_000);
  });

  it('a non-finite or negative reserve behaves as 0', async () => {
    const t = 0;
    for (const r of [NaN, Infinity, -Infinity, -1, 0]) {
      const seen = await runWithToolBudget(
        55_000,
        () => runWithToolBudgetReserve(r, () => Promise.resolve(remainingToolBudgetMs())),
        { now: () => t }
      );
      expect(seen).toBe(55_000);
    }
  });

  it('literal nesting ends 2x the reserve early', async () => {
    const t = 0;
    const seen = await runWithToolBudget(
      55_000,
      () =>
        runWithToolBudgetReserve(5_000, () =>
          runWithToolBudgetReserve(5_000, () => Promise.resolve(remainingToolBudgetMs()))
        ),
      { now: () => t }
    );
    expect(seen).toBe(45_000);
  });

  it("passes fn's value and rejection through as the same objects", async () => {
    const boom = new Error('boom');
    const value = { v: 1 };
    await expect(
      runWithToolBudget(55_000, () => runWithToolBudgetReserve(5_000, () => Promise.reject(boom)), { now: () => 0 })
    ).rejects.toBe(boom);
    await expect(
      runWithToolBudget(55_000, () => runWithToolBudgetReserve(5_000, () => Promise.resolve(value)), { now: () => 0 })
    ).resolves.toBe(value);
  });
});
