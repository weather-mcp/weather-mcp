/**
 * NominatimService reverse lookup when the shared spacer refuses a wait the tool budget cannot
 * cover (retry-sleep-tool-budget T4).
 *
 * `reverseCountry` runs `fetchReverseCountry` in a shared pull, so the spacer reads the pull's
 * fresh budget, of the enclosing budget's length (G195). The queue is therefore pushed deeper
 * than a whole budget. The spacer's clock and sleep are injected; no fake timers (G107).
 * `client.get` is stubbed on the instance and asserted called in a control step before any
 * "not called" claim (G41).
 *
 * The geocoding side (a provider's spacer rejection becomes `<Name> is unavailable`, never the
 * raw error) is covered by `geocoding-failures.test.ts` case 9.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AxiosInstance } from 'axios';
import { NominatimService, NOMINATIM_MIN_INTERVAL_MS } from '../../src/services/nominatim.js';
import { RequestSpacer } from '../../src/utils/requestSpacer.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';

const MUNICH = { lat: 48.1372, lon: 11.5755 };
const TORONTO = { lat: 43.6532, lon: -79.3832 };
const REVERSE_DE = { data: { address: { country_code: 'de' } } };
const BUDGET_MS = 55_000;
type Sleep = (ms: number) => Promise<void>;

function stubGet(svc: NominatimService) {
  return vi.spyOn((svc as unknown as { client: AxiosInstance }).client, 'get');
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('reverseCountry behind a spacer queue longer than the budget', () => {
  it('rejects with ServiceUnavailableError(Nominatim) and sends nothing', async () => {
    const clock = { t: 10_000 };
    // Never resolves: the queued reservations below stay in flight and only move nextSlot.
    const sleep = vi.fn<Sleep>(() => new Promise<void>(() => {}));
    const spacer = new RequestSpacer(NOMINATIM_MIN_INTERVAL_MS, { now: () => clock.t, sleep });
    const svc = new NominatimService({ spacer });
    const get = stubGet(svc).mockResolvedValue(REVERSE_DE);
    const budgetDeps = { now: () => clock.t };

    // Control: with an idle spacer the same drive reaches the stub.
    await expect(
      runWithToolBudget(BUDGET_MS, () => svc.reverseCountry(MUNICH.lat, MUNICH.lon), budgetDeps)
    ).resolves.toBe('de');
    expect(get).toHaveBeenCalledTimes(1);

    // Push the queue 60 s out: the next slot is beyond any fresh 55 s budget.
    for (let i = 0; i < 60; i++) void spacer.reserve();
    const sleepsBefore = sleep.mock.calls.length;

    const err = await caught(
      runWithToolBudget(BUDGET_MS, () => svc.reverseCountry(TORONTO.lat, TORONTO.lon), budgetDeps)
    );

    expect(err).toBeInstanceOf(ServiceUnavailableError);
    expect((err as ServiceUnavailableError).service).toBe('Nominatim');
    expect((err as ServiceUnavailableError).causeCode).toBe('ECONNABORTED');
    expect(get).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls.length).toBe(sleepsBefore);
  });

  it('propagates a spacer injection error unchanged', async () => {
    // The sleep resolves without moving the clock: the spacer's re-check rejects.
    const sleep = vi.fn<Sleep>(() => Promise.resolve());
    const spacer = new RequestSpacer(NOMINATIM_MIN_INTERVAL_MS, { now: () => 10_000, sleep });
    const svc = new NominatimService({ spacer });
    const get = stubGet(svc).mockResolvedValue(REVERSE_DE);

    await expect(svc.reverseCountry(MUNICH.lat, MUNICH.lon)).resolves.toBe('de');
    expect(get).toHaveBeenCalledTimes(1);

    const err = await caught(svc.reverseCountry(TORONTO.lat, TORONTO.lon));

    expect(err).not.toBeInstanceOf(ServiceUnavailableError);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(
      'RequestSpacer: the injected sleep resolved without advancing the injected clock'
    );
    expect(get).toHaveBeenCalledTimes(1);
  });
});
