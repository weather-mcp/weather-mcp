import { describe, it, expect } from 'vitest';
import {
  MIN_RETRY_ATTEMPT_MS,
  backoffFitsToolBudget,
  runWithToolBudget,
  runWithFreshToolBudget
} from '../../src/utils/toolBudget.js';
import { CONNECT_TIMEOUT_MS } from '../../src/utils/httpDeadline.js';

/** Run `fn` on a 10 000 ms budget with a clock the test moves by hand. */
function inRun<T>(fn: (setTime: (t: number) => void) => Promise<T>): Promise<T> {
  let t = 0;
  return runWithToolBudget(10_000, () => fn((v) => { t = v; }), { now: () => t });
}

describe('backoffFitsToolBudget', () => {
  it('MIN_RETRY_ATTEMPT_MS is at least the connect cut', () => {
    expect(MIN_RETRY_ATTEMPT_MS).toBeGreaterThanOrEqual(CONNECT_TIMEOUT_MS);
  });

  it('is true outside a run', () => {
    expect(backoffFitsToolBudget(0)).toBe(true);
    expect(backoffFitsToolBudget(4_000)).toBe(true);
    expect(backoffFitsToolBudget(Infinity)).toBe(true);
  });

  it('is true below the boundary', async () => {
    await inRun(async () => {
      expect(backoffFitsToolBudget(4_999)).toBe(true);
    });
  });

  it('is false at the boundary', async () => {
    await inRun(async () => {
      expect(backoffFitsToolBudget(5_000)).toBe(false);
    });
  });

  it('is false past the boundary', async () => {
    await inRun(async () => {
      expect(backoffFitsToolBudget(6_000)).toBe(false);
    });
  });

  it('is false for NaN, Infinity and a negative delay inside a run', async () => {
    await inRun(async () => {
      expect(backoffFitsToolBudget(NaN)).toBe(false);
      expect(backoffFitsToolBudget(Infinity)).toBe(false);
      expect(backoffFitsToolBudget(-1)).toBe(false);
    });
  });

  it('is false for delay 0 once the budget is spent', async () => {
    await inRun(async (setTime) => {
      setTime(10_000);
      expect(backoffFitsToolBudget(0)).toBe(false);
    });
  });

  it('reads the fresh budget inside runWithFreshToolBudget (G195)', async () => {
    await inRun(async (setTime) => {
      setTime(9_900); // 100 ms left on the enclosing run
      expect(backoffFitsToolBudget(0)).toBe(false);
      await runWithFreshToolBudget(async () => {
        expect(backoffFitsToolBudget(0)).toBe(true);
        expect(backoffFitsToolBudget(4_999)).toBe(true);
        expect(backoffFitsToolBudget(5_000)).toBe(false);
      });
      expect(backoffFitsToolBudget(0)).toBe(false);
    });
  });
});
