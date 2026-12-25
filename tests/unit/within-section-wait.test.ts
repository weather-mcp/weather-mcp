/** `withinSectionWait`: the work's own outcome, or a rejection at the limit (plan-small-faults-1225b D2). */
import { setImmediate as eventLoopTurn } from 'node:timers/promises';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SectionWaitExpiredError, withinSectionWait } from '../../src/utils/boundedSection.js';

const unhandled = vi.fn();

beforeEach(() => {
  unhandled.mockClear();
  process.on('unhandledRejection', unhandled);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(async () => {
  vi.useRealTimers();
  await eventLoopTurn();
  process.off('unhandledRejection', unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});

const after = <T>(ms: number, end: () => T): Promise<T> =>
  new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(end());
      } catch (error) {
        reject(error);
      }
    }, ms);
  });
const fail = (): never => {
  throw new Error('down');
};

describe('inside the wait, the outcome of the work, and no timer is left', () => {
  it('a value', async () => {
    await expect(withinSectionWait(12_000, async () => 7)).resolves.toBe(7);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a rejection', async () => {
    await expect(withinSectionWait(12_000, async () => fail())).rejects.toThrow('down');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a synchronous throw', async () => {
    await expect(withinSectionWait(12_000, fail)).rejects.toThrow('down');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts the work at once', async () => {
    const work = vi.fn(async () => 7);
    const pending = withinSectionWait(12_000, work);
    expect(work).toHaveBeenCalledTimes(1);
    await pending;
  });
});

describe('at the limit', () => {
  it('an answer 1 ms before it is returned', async () => {
    const pending = withinSectionWait(12_000, () => after(11_999, () => 'late but there'));
    await vi.advanceTimersByTimeAsync(11_999);
    await expect(pending).resolves.toBe('late but there');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('no answer is a SectionWaitExpiredError, then and not before', async () => {
    const settled = vi.fn();
    const pending = withinSectionWait(12_000, () => new Promise<never>(() => undefined)).catch((error: unknown) => {
      settled();
      return error;
    });
    await vi.advanceTimersByTimeAsync(11_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledTimes(1);
    const error = await pending;
    expect(error).toBeInstanceOf(SectionWaitExpiredError);
    expect(error).toMatchObject({ name: 'SectionWaitExpiredError', message: 'section wait expired' });
  });

  // The unhandled rejection would show in `afterEach`.
  it('a rejection after it is handled', async () => {
    const pending = withinSectionWait(12_000, () => after(30_000, fail)).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toBeInstanceOf(SectionWaitExpiredError);
    expect(vi.getTimerCount()).toBe(0);
  });
});
