/**
 * NominatimService's queue-wait observer (canada-arm-queue-deadline T1).
 *
 * The spacer's clock is injected and frozen; sleeps are pending promises keyed by due time, so a
 * reservation never moves the clock (the shared-budget fixture's sleep does, which would change
 * the third lookup's wait). No fake timers (G133). `client.get` is stubbed on the instance.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AxiosInstance } from 'axios';
import { NominatimService, NOMINATIM_MIN_INTERVAL_MS } from '../../src/services/nominatim.js';
import { RequestSpacer } from '../../src/utils/requestSpacer.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { resolveCountryCode } from '../../src/utils/locationResolver.js';

const MUNICH = { lat: 48.1372, lon: 11.5755 };
const PARIS = { lat: 48.8566, lon: 2.3522 };
const ROME = { lat: 41.9028, lon: 12.4964 };
const REVERSE_DE = { data: { address: { country_code: 'de' } } };

type Pending = { due: number; release: () => void };

function makeSpacer() {
  const clock = { t: 10_000 };
  const pending: Pending[] = [];
  const sleep = vi.fn((ms: number) => {
    const due = clock.t + ms;
    return new Promise<void>((resolve) => pending.push({ due, release: resolve }));
  });
  const spacer = new RequestSpacer(NOMINATIM_MIN_INTERVAL_MS, { now: () => clock.t, sleep });
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  // Advance to each due time in order, release that sleep, let its continuation run.
  const drain = async (): Promise<void> => {
    await flush();
    while (pending.length > 0) {
      pending.sort((a, b) => a.due - b.due);
      const next = pending.shift() as Pending;
      clock.t = Math.max(clock.t, next.due);
      next.release();
      await flush();
    }
  };
  return { spacer, clock, sleep, drain, flush };
}

function stubGet(svc: NominatimService) {
  return vi.spyOn((svc as unknown as { client: AxiosInstance }).client, 'get');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('reverseCountry queue-wait observer', () => {
  it('a. an unqueued cold lookup does not call the observer', async () => {
    const { spacer } = makeSpacer();
    const svc = new NominatimService({ spacer });
    const get = stubGet(svc).mockResolvedValue(REVERSE_DE);
    const observer = vi.fn();
    await expect(svc.reverseCountry(MUNICH.lat, MUNICH.lon, observer)).resolves.toBe('de');
    expect(get).toHaveBeenCalledTimes(1);
    expect(observer).not.toHaveBeenCalled();
  });

  it('b. three lookups started together see none, one and two intervals', async () => {
    const { spacer, drain, flush } = makeSpacer();
    const svc = new NominatimService({ spacer });
    const get = stubGet(svc).mockResolvedValue(REVERSE_DE);
    const seen: Array<number[]> = [[], [], []];
    const points = [MUNICH, PARIS, ROME];
    const lookups = points.map((p, i) =>
      svc.reverseCountry(p.lat, p.lon, (ms) => seen[i].push(ms))
    );
    await flush();
    expect(seen).toEqual([[], [NOMINATIM_MIN_INTERVAL_MS], [2 * NOMINATIM_MIN_INTERVAL_MS]]);
    await drain();
    await expect(Promise.all(lookups)).resolves.toEqual(['de', 'de', 'de']);
    expect(get).toHaveBeenCalledTimes(3);
    expect(seen.map((s) => s.length)).toEqual([0, 1, 1]);
  });

  it('c. a cache hit does not call the observer', async () => {
    const { spacer } = makeSpacer();
    const svc = new NominatimService({ spacer });
    stubGet(svc).mockResolvedValue(REVERSE_DE);
    await svc.reverseCountry(MUNICH.lat, MUNICH.lon);
    // Queue the spacer so a non-hit would wait.
    void spacer.reserve();
    const observer = vi.fn();
    await expect(svc.reverseCountry(MUNICH.lat, MUNICH.lon, observer)).resolves.toBe('de');
    expect(observer).not.toHaveBeenCalled();
  });

  it('d. a joined pull drops the second caller observer', async () => {
    const { spacer, drain, flush } = makeSpacer();
    const svc = new NominatimService({ spacer });
    const get = stubGet(svc).mockResolvedValue(REVERSE_DE);
    void spacer.reserve(); // occupy the first slot so the pull queues
    const first = vi.fn();
    const second = vi.fn();
    const a = svc.reverseCountry(MUNICH.lat, MUNICH.lon, first);
    const b = svc.reverseCountry(MUNICH.lat, MUNICH.lon, second);
    await flush();
    await drain();
    await expect(Promise.all([a, b])).resolves.toEqual(['de', 'de']);
    expect(get).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('e. a throwing observer does not break the lookup', async () => {
    const { spacer, drain, flush } = makeSpacer();
    const svc = new NominatimService({ spacer });
    const get = stubGet(svc).mockResolvedValue(REVERSE_DE);
    void spacer.reserve();
    const observer = vi.fn(() => {
      throw new Error('boom');
    });
    const lookup = svc.reverseCountry(MUNICH.lat, MUNICH.lon, observer);
    await flush();
    await drain();
    await expect(lookup).resolves.toBe('de');
    expect(observer).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('f. resolveCountryCode forwards two arguments without an observer, three with one', async () => {
    const reverseCountry = vi.fn(async (...args: unknown[]) => (args.length >= 0 ? 'de' : null));
    const svc = { reverseCountry } as unknown as NominatimService;
    await resolveCountryCode(undefined, 1, 2, svc);
    expect(reverseCountry).toHaveBeenCalledWith(1, 2);
    expect(reverseCountry.mock.calls[0]).toHaveLength(2);
    const observer = vi.fn();
    await resolveCountryCode(undefined, 3, 4, svc, observer);
    expect(reverseCountry.mock.calls[1]).toHaveLength(3);
    expect(reverseCountry.mock.calls[1][2]).toBe(observer);
  });

  it('g. a budget-refused wait does not call the observer', async () => {
    const { spacer, clock } = makeSpacer();
    const svc = new NominatimService({ spacer });
    const get = stubGet(svc).mockResolvedValue(REVERSE_DE);
    // Control: an idle spacer reaches the stub.
    await expect(svc.reverseCountry(PARIS.lat, PARIS.lon)).resolves.toBe('de');
    expect(get).toHaveBeenCalledTimes(1);
    // Push the queue deeper than a 1.5 s budget.
    void spacer.reserve();
    void spacer.reserve();
    const observer = vi.fn();
    await expect(
      runWithToolBudget(1500, () => svc.reverseCountry(MUNICH.lat, MUNICH.lon, observer), {
        now: () => clock.t
      })
    ).rejects.toBeInstanceOf(Error);
    expect(observer).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(1);
  });
});
