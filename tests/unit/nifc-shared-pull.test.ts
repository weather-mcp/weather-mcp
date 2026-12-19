/**
 * NIFC's two layers join equal reads through `sharedPull`: one request for equal calls in flight,
 * so a slow, older answer can never replace a newer one in the cache.
 *
 * This file is apart from `shared-pull-sites-feeds.test.ts` because that one mocks axios with
 * `create` only, and NIFC also reads `isAxiosError`. Here axios is real and the stub sits on the
 * instance's `client.get`, the seam the service calls (G70).
 *
 * Fake timers: the service is built before `vi.useFakeTimers()` (G133), time moves only through
 * `advanceTimersByTimeAsync`, and the budget clock is the faked `Date` (G155).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NIFCService } from '../../src/services/nifc.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const BOX = [-117, 43, -116, 44] as const;
const TIMED_OUT = 'NIFC service request timed out. The service may be temporarily unavailable.';
const UNEXPECTED = 'NIFC service returned an unexpected response.';
const clock = { now: () => Date.now() };

interface Layer {
  name: string;
  /** The log field only the incident layer adds. */
  layerField: Record<string, string>;
  call: (service: NIFCService) => Promise<unknown>;
}

const LAYERS: Layer[] = [
  { name: 'outlines', layerField: {}, call: s => s.queryFirePerimeters(...BOX) },
  { name: 'incidents', layerField: { layer: 'incidents' }, call: s => s.queryIncidentLocations(...BOX) }
];

const answer = (name: string): { features: unknown[] } => ({ features: [{ attributes: { IncidentName: name } }] });

interface Deferred {
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

function deferred(): Deferred {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function stubGet(service: NIFCService) {
  return vi.spyOn((service as unknown as { client: { get: (...a: unknown[]) => unknown } }).client, 'get');
}

/** The rejection of a promise, or a failed test when it resolves. */
async function failure(promise: Promise<unknown>): Promise<Error> {
  const caught = await promise.then(() => undefined, (e: unknown) => e);
  expect(caught).toBeInstanceOf(Error);
  return caught as Error;
}

let error: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.spyOn(logger, 'info').mockImplementation(() => {});
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  error = vi.spyOn(logger, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function withCacheOff(run: () => Promise<void>): Promise<void> {
  const config = CacheConfig as { enabled: boolean };
  const saved = config.enabled;
  config.enabled = false;
  try {
    await run();
  } finally {
    config.enabled = saved;
  }
}

describe.each(LAYERS)('NIFC shared pull: $name', ({ layerField, call }) => {
  function expectOneTimeoutLogLine(): void {
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      'NIFC query failed',
      undefined,
      expect.objectContaining({ code: 'ECONNABORTED', status: undefined, ...layerField })
    );
    const fields = error.mock.calls[0][2] as Record<string, unknown>;
    expect('layer' in fields).toBe('layer' in layerField);
  }

  it('two equal calls in flight make one request, and a third call reads the cache', async () => {
    const service = new NIFCService();
    const slow = deferred();
    // A second request would get another answer at once: the race this guards against.
    const get = stubGet(service).mockReturnValueOnce(slow.promise).mockResolvedValue({ data: answer('Second') });

    const first = call(service);
    const second = call(service);
    slow.resolve({ data: answer('First') });

    await expect(first).resolves.toEqual(answer('First'));
    await expect(second).resolves.toEqual(answer('First'));
    await expect(call(service)).resolves.toEqual(answer('First'));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('the cache holds the answer when the pull settles, even if its caller has left', async () => {
    const service = new NIFCService();
    const slow = deferred();
    const get = stubGet(service).mockReturnValueOnce(slow.promise).mockResolvedValue({ data: answer('Second') });
    vi.useFakeTimers();

    const left = failure(runWithToolBudget(1_000, () => call(service), clock));
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await left).message).toBe(TIMED_OUT);

    slow.resolve({ data: answer('First') });
    await vi.advanceTimersByTimeAsync(0);
    await expect(call(service)).resolves.toEqual(answer('First'));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'a pull that rejects',
      (d: Deferred) => d.reject(Object.assign(new Error('raw upstream text'), { isAxiosError: true, response: { status: 503 } })),
      'NIFC service is temporarily unavailable. Please try again later.'
    ],
    [
      'an ArcGIS error body',
      (d: Deferred) => d.resolve({ data: { error: { code: 400, message: 'raw upstream text' } } }),
      UNEXPECTED
    ]
  ])('%s: both callers get the fixed text, nothing is cached, the next call asks again', async (_label, settle, message) => {
    const service = new NIFCService();
    const bad = deferred();
    const get = stubGet(service).mockReturnValueOnce(bad.promise).mockResolvedValue({ data: answer('Good') });

    const first = failure(call(service));
    const second = failure(call(service));
    settle(bad);

    expect((await first).message).toBe(message);
    expect((await second).message).toBe(message);
    expect(get).toHaveBeenCalledTimes(1);
    expect(error.mock.calls.length + warn.mock.calls.length).toBe(1);
    expect(service.getCacheStats().size).toBe(0);

    await expect(call(service)).resolves.toEqual(answer('Good'));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('a budget spent at entry answers as a request timeout, with no request', async () => {
    const service = new NIFCService();
    const get = stubGet(service).mockResolvedValue({ data: answer('Unused') });

    const caught = await failure(runWithToolBudget(0, () => call(service)));

    expect(caught.message).toBe(TIMED_OUT);
    expect(get).not.toHaveBeenCalled();
    expectOneTimeoutLogLine();
  });

  it('a budget that ends in flight times out that caller only; the joiner gets the answer', async () => {
    const service = new NIFCService();
    const slow = deferred();
    const get = stubGet(service).mockReturnValueOnce(slow.promise).mockResolvedValue({ data: answer('Second') });
    vi.useFakeTimers();

    const first = failure(runWithToolBudget(1_000, () => call(service), clock));
    const second = runWithToolBudget(55_000, () => call(service), clock);
    const secondSettled = vi.fn();
    void second.then(secondSettled, secondSettled);

    await vi.advanceTimersByTimeAsync(1_000);
    expect((await first).message).toBe(TIMED_OUT);
    expectOneTimeoutLogLine();
    expect(secondSettled).not.toHaveBeenCalled();

    slow.resolve({ data: answer('First') });
    await expect(second).resolves.toEqual(answer('First'));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('with the cache off, calls in sequence ask each time and nothing is stored', async () => {
    await withCacheOff(async () => {
      const service = new NIFCService();
      const get = stubGet(service).mockResolvedValue({ data: answer('Any') });
      await call(service);
      expect(service.getCacheStats().size).toBe(0);
      await call(service);
      expect(get).toHaveBeenCalledTimes(2);
      expect(service.getCacheStats().size).toBe(0);
    });
  });

  it('with the cache off, calls in flight together ask once and nothing is stored', async () => {
    await withCacheOff(async () => {
      const service = new NIFCService();
      const slow = deferred();
      const get = stubGet(service).mockReturnValueOnce(slow.promise).mockResolvedValue({ data: answer('Second') });
      const both = Promise.all([call(service), call(service)]);
      slow.resolve({ data: answer('First') });
      await expect(both).resolves.toEqual([answer('First'), answer('First')]);
      expect(get).toHaveBeenCalledTimes(1);
      expect(service.getCacheStats().size).toBe(0);
    });
  });
});

describe('NIFC shared pull: the two layers', () => {
  it('on one box in flight together, each layer asks its own server and gets its own answer', async () => {
    const service = new NIFCService();
    const get = stubGet(service).mockImplementation(async (url: unknown) => ({
      data: answer(String(url).includes('WFIGS_Incident_Locations_Current') ? 'Incident' : 'Outline')
    }));
    await expect(Promise.all([
      service.queryFirePerimeters(...BOX),
      service.queryIncidentLocations(...BOX)
    ])).resolves.toEqual([answer('Outline'), answer('Incident')]);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
