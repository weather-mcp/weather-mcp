/**
 * RequestSpacer inside a tool budget (retry-sleep-tool-budget T4).
 *
 * A wait the remaining tool budget cannot cover reserves no slot and rejects at once with the
 * seam's spent-budget error. The spacer's clock and sleep are injected, and the budget clock is
 * injected separately into `runWithToolBudget`; no fake timers (G107).
 */

import { describe, it, expect, vi } from 'vitest';
import { RequestSpacer } from '../../src/utils/requestSpacer.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const I = 1000;
type Sleep = (ms: number) => Promise<void>;

/** A recording sleep that never resolves, so callers stay in flight. */
function makeNeverSleep() {
  return vi.fn<Sleep>(() => new Promise<void>(() => {}));
}

/** A recording sleep whose wakes the test releases by hand, in the order it chooses. */
function makeManualSleep() {
  const wakes: Array<() => void> = [];
  const sleep = vi.fn<Sleep>(() => new Promise<void>((resolve) => wakes.push(resolve)));
  return { sleep, wakes };
}

type Settled = { state: 'pending' | 'resolved' | 'rejected'; error?: unknown };

/** Track a promise's state without awaiting it, so a mutant that sleeps forever fails an assertion, not the timeout. */
function track(p: Promise<void>): Settled {
  const s: Settled = { state: 'pending' };
  p.then(
    () => {
      s.state = 'resolved';
    },
    (error: unknown) => {
      s.state = 'rejected';
      s.error = error;
    }
  );
  return s;
}

/** Let every queued continuation run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function expectBudgetError(error: unknown): void {
  expect(error).toBeInstanceOf(Error);
  expect((error as Error & { code?: string }).code).toBe('ECONNABORTED');
  expect((error as Error).message).toBe('timeout of 0ms exceeded');
}

describe('RequestSpacer and the tool budget', () => {
  it('1. outside a run, reservations are spaced as before (smoke)', () => {
    const sleep = makeNeverSleep();
    const spacer = new RequestSpacer(I, { now: () => 10_000, sleep });

    void spacer.reserve();
    void spacer.reserve();
    void spacer.reserve();

    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000]);
  });

  it('2. a wait past the remainder rejects at once, writes nothing, and pushes no later caller back', async () => {
    const sleep = makeNeverSleep();
    const onWait = vi.fn();
    const spacer = new RequestSpacer(I, { now: () => 10_000, sleep });
    let first: Settled | undefined;
    let second: Settled | undefined;
    let third: Settled | undefined;
    const thirdOnWait = vi.fn();

    await runWithToolBudget(
      1_500,
      () => {
        first = track(spacer.reserve(onWait));
        second = track(spacer.reserve(onWait));
        third = track(spacer.reserve(thirdOnWait));
        return Promise.resolve();
      },
      { now: () => 0 }
    );
    await flush();

    expect(first?.state).toBe('resolved');
    // The second caller (wait 1 000 < 1 500) was admitted: it sleeps and onWait saw it.
    expect(second?.state).toBe('pending');
    expect(onWait.mock.calls).toEqual([[1000]]);
    // The third (wait 2 000 >= 1 500) rejected at once, with no sleep and no onWait.
    expect(third?.state).toBe('rejected');
    expectBudgetError(third?.error);
    expect(thirdOnWait).not.toHaveBeenCalled();
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000]);

    // A fourth caller outside any run gets slot 2 000, not 3 000.
    void spacer.reserve();
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000]);
  });

  it('3. a wait equal to the remainder rejects', async () => {
    const sleep = makeNeverSleep();
    const spacer = new RequestSpacer(I, { now: () => 10_000, sleep });
    let tie: Settled | undefined;

    await runWithToolBudget(
      1_000,
      () => {
        void spacer.reserve();
        tie = track(spacer.reserve());
        return Promise.resolve();
      },
      { now: () => 0 }
    );
    await flush();

    expect(tie?.state).toBe('rejected');
    expectBudgetError(tie?.error);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("4. the re-check refuses a sleep the reserving caller's remainder cannot cover", async () => {
    // G122 shape: A starts at 10 000; B (slot 11 000) and C (slot 12 000) are delivered together
    // at 12 000. B releases there, so C's re-check finds a newer start and needs 1 000 more.
    let t = 10_000;
    const { sleep, wakes } = makeManualSleep();
    const spacer = new RequestSpacer(I, { now: () => t, sleep });
    let c: Settled | undefined;

    await spacer.reserve(); // A, idle
    // C's budget shares the spacer clock: deadline 12 500, so at the reservation C's wait of
    // 2 000 fits (remaining 2 500), and at the re-check (12 000) only 500 remains.
    const b = track(spacer.reserve());
    await runWithToolBudget(
      2_500,
      () => {
        c = track(spacer.reserve());
        return Promise.resolve();
      },
      { now: () => t }
    );
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 2000]);
    expect(c?.state).toBe('pending');

    // Wake both in one turn, from inside a different, generous run: the re-check must read the
    // context C reserved in, not the waker's.
    t = 12_000;
    await runWithToolBudget(
      1_000_000,
      () => {
        wakes[0]();
        wakes[1]();
        return Promise.resolve();
      },
      { now: () => t }
    );
    await flush();

    expect(b.state).toBe('resolved');
    expect(c?.state).toBe('rejected');
    expectBudgetError(c?.error);
    // No re-check sleep was taken for C.
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('4b. outside a run the same re-check sleeps the remainder (control)', async () => {
    let t = 10_000;
    const { sleep, wakes } = makeManualSleep();
    const spacer = new RequestSpacer(I, { now: () => t, sleep });

    await spacer.reserve();
    const b = track(spacer.reserve());
    const c = track(spacer.reserve());
    t = 12_000;
    wakes[0]();
    wakes[1]();
    await flush();

    expect(b.state).toBe('resolved');
    expect(c.state).toBe('pending');
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 2000, 1000]);
  });

  it('6. a waiter whose budget ran out before a coalesced wake records no start, so the next caller is not spaced behind it', async () => {
    // A starts at 10 000. W (budget 1 500, deadline 11 500, slot 11 000) and X (outside any run,
    // slot 12 000) are delivered together at 12 000 after a stall. The interval is clear for W, but
    // its budget is spent: the seam would refuse its request, so W must not record a start.
    let t = 10_000;
    const { sleep, wakes } = makeManualSleep();
    const spacer = new RequestSpacer(I, { now: () => t, sleep });
    let w: Settled | undefined;

    await spacer.reserve(); // A, idle
    await runWithToolBudget(
      1_500,
      () => {
        w = track(spacer.reserve());
        return Promise.resolve();
      },
      { now: () => t }
    );
    const x = track(spacer.reserve());
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 2000]);

    t = 12_000;
    wakes[0]();
    wakes[1]();
    await flush();

    expect(w?.state).toBe('rejected');
    expectBudgetError(w?.error);
    // X starts at once: no re-check sleep behind a start that never went out.
    expect(x.state).toBe('resolved');
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('6b. the same wake with budget left releases the waiter, and the next caller is spaced behind it (control)', async () => {
    let t = 10_000;
    const { sleep, wakes } = makeManualSleep();
    const spacer = new RequestSpacer(I, { now: () => t, sleep });
    let w: Settled | undefined;

    await spacer.reserve();
    await runWithToolBudget(
      55_000,
      () => {
        w = track(spacer.reserve());
        return Promise.resolve();
      },
      { now: () => t }
    );
    const x = track(spacer.reserve());

    t = 12_000;
    wakes[0]();
    wakes[1]();
    await flush();

    expect(w?.state).toBe('resolved');
    expect(x.state).toBe('pending');
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 2000, 1000]);
  });

  it('5. a spent budget with a zero wait resolves (the seam answers it)', async () => {
    const sleep = makeNeverSleep();
    const spacer = new RequestSpacer(I, { now: () => 10_000, sleep });
    let idle: Settled | undefined;

    await runWithToolBudget(
      0,
      () => {
        idle = track(spacer.reserve());
        return Promise.resolve();
      },
      { now: () => 0 }
    );
    await flush();

    expect(idle?.state).toBe('resolved');
    expect(sleep).not.toHaveBeenCalled();
  });
});
