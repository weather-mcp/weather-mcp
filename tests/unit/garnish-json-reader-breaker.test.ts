/**
 * `createGarnishJsonReader` with a circuit breaker, exercised with an invented product and a real
 * breaker on an injected clock. Pins what reaches the breaker (requests and parsed answers, never a
 * caller's wait), what a resting source costs (no request, no warn, no cache write) and the two
 * state-change lines. Times and texts are literals (G160). The reader without a breaker is covered by
 * `garnish-json-reader.test.ts`. `axios` is mocked at `create` only.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: { create: () => ({ get: (...args: unknown[]): unknown => mockGet(...args) }) }
}));

import { createGarnishJsonReader, type GarnishJsonReaderConfig } from '../../src/utils/garnishJsonReader.js';
import { createCircuitBreaker } from '../../src/utils/circuitBreaker.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

interface Widget {
  id: string;
}

const SENTINEL = 'SENTINEL-7f3a';
const OP = 'getWidgetsNear';
const SERVICE = 'WidgetSvc';
const WARN = 'Widget request failed';
const TIMED_OUT = 'Widget request timed out';
const UNUSABLE = 'Widget service returned an unusable response';
const SKIPPED = 'Widget request skipped';
const OPENED = 'Optional source resting after repeated failures';
const RECOVERED = 'Optional source answering again';

function parseWidgets(body: unknown): Widget[] {
  if (typeof body !== 'object' || body === null || !Array.isArray((body as { items?: unknown }).items)) {
    throw new Error(`unusable ${SENTINEL}`);
  }
  return (body as { items: unknown[] }).items.map(x => ({ id: `w-${String(x)}` }));
}

function axiosErr(props: { code?: string; status?: number; message?: string; headers?: Record<string, string> }): Error {
  return Object.assign(new Error(props.message ?? 'boom'), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status, headers: props.headers }
  });
}

const GOOD = { data: { items: [1] }, status: 200 };
const PARSED: Widget[] = [{ id: 'w-1' }];
const HANG = axiosErr({ code: 'ECONNABORTED' });

describe('createGarnishJsonReader with a breaker', () => {
  let cache: Cache<Widget[]>;
  let clock: number;
  let points: number;
  const savedEnabled = CacheConfig.enabled;

  const warn = (): unknown[][] => vi.mocked(logger.warn).mock.calls;
  const info = (): unknown[][] => vi.mocked(logger.info).mock.calls;
  const debug = (): unknown[][] => vi.mocked(logger.debug).mock.calls;
  const clearLogs = (): void => {
    for (const spy of [logger.warn, logger.info, logger.debug, logger.error]) vi.mocked(spy).mockClear();
  };

  function build(overrides: Partial<GarnishJsonReaderConfig<Widget[]>> = {}) {
    const reader = createGarnishJsonReader<Widget[]>({
      service: SERVICE,
      failureMessage: WARN,
      baseUrl: 'https://widgets.example.invalid',
      timeoutMs: 4321,
      maxBytes: 98765,
      messages: {
        tooLarge: 'Widget response too large',
        redirected: 'Widget request was redirected',
        status: (s: number) => `Widget returned status ${s}`,
        timedOut: TIMED_OUT,
        connect: 'Unable to connect to the Widget service',
        unexpected: 'Unknown Widget error'
      },
      unusableMessage: UNUSABLE,
      parse: parseWidgets,
      cache,
      breaker: createCircuitBreaker(
        { failureThreshold: 3, restMs: 60_000, maxRestMs: 600_000 },
        { now: () => clock }
      ),
      skippedMessage: SKIPPED,
      ...overrides
    });
    /** A new point per call by default, so the cache never answers. */
    const get = (key = `point-${++points}`): Promise<Widget[]> =>
      reader.pull(OP, key, 1000, () => reader.read(OP, '/v1/widgets.json', { key }));
    /** The thrown text, or the value. */
    const ask = (key?: string): Promise<unknown> => get(key).catch((e: unknown) => (e as Error).message);
    return { reader, get, ask };
  }

  /** Three failures one after another, then a clean slate for the counts. */
  async function open(ask: () => Promise<unknown>, rejection: unknown = HANG): Promise<void> {
    mockGet.mockRejectedValue(rejection);
    for (let i = 0; i < 3; i++) await ask();
    expect(mockGet).toHaveBeenCalledTimes(3);
    mockGet.mockReset();
    mockGet.mockResolvedValue(GOOD);
  }

  beforeEach(() => {
    mockGet.mockReset();
    clock = 1_000;
    points = 0;
    cache = new Cache<Widget[]>(100);
    for (const level of ['warn', 'info', 'debug', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }
    (CacheConfig as { enabled: boolean }).enabled = true;
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
    cache.destroy();
  });

  describe('a resting source', () => {
    it.each([
      ['the configured text', {}, SKIPPED],
      ['the default text', { skippedMessage: undefined }, 'Request skipped: the source is resting']
    ])('sends nothing and throws %s, marked logged, with one debug line', async (_name, overrides, text) => {
      const { get, ask } = build(overrides);
      await open(ask);
      clearLogs();
      const set = vi.spyOn(cache, 'set');

      const error = await get().catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(text);
      expect(wasLogged(error)).toBe(true);
      expect(mockGet).not.toHaveBeenCalled();
      expect(warn()).toEqual([]);
      expect(info()).toEqual([]);
      expect(debug()).toEqual([['Optional source request skipped', { service: SERVICE, operation: OP }]]);
      expect(set).not.toHaveBeenCalled();
    });

    it('still serves a cached point, with no log line', async () => {
      const { ask } = build();
      mockGet.mockResolvedValueOnce(GOOD);
      expect(await ask('kept')).toEqual(PARSED);
      mockGet.mockReset();
      await open(ask);
      clearLogs();

      expect(await ask('kept')).toEqual(PARSED);
      expect(mockGet).not.toHaveBeenCalled();
      expect([...warn(), ...info(), ...debug()]).toEqual([]);
    });

    it('logs the opening once, with the failure kind and the rest', async () => {
      const { ask } = build();
      await open(ask);
      expect(warn().filter(([message]) => message === OPENED)).toEqual([
        [OPENED, { service: SERVICE, operation: OP, state: 'opened', failure: 'transport', restMs: 60_000 }]
      ]);
      expect(warn().filter(([message]) => message === WARN)).toHaveLength(3);
      expect(info()).toEqual([]);
    });
  });

  describe('after the rest', () => {
    it('sends one request for three parallel points, and a success lets every call pass again', async () => {
      const { ask } = build();
      await open(ask);
      clock += 59_999;
      expect(await ask()).toBe(SKIPPED);
      clock += 1;
      clearLogs();

      expect(await Promise.all([ask(), ask(), ask()])).toEqual([PARSED, SKIPPED, SKIPPED]);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(info()).toEqual([[RECOVERED, { service: SERVICE, operation: OP, state: 'recovered' }]]);
      expect(warn()).toEqual([]);

      expect(await Promise.all([ask(), ask()])).toEqual([PARSED, PARSED]);
      expect(mockGet).toHaveBeenCalledTimes(3);
      expect(info()).toHaveLength(1);
    });

    it('a failed probe logs its own failure only, and the source rests again', async () => {
      const { ask } = build();
      await open(ask);
      clock += 60_000;
      clearLogs();
      mockGet.mockRejectedValueOnce(HANG);

      expect(await ask()).toBe(TIMED_OUT);
      expect(warn()).toEqual([[WARN, { service: SERVICE, operation: OP, status: undefined, code: 'ECONNABORTED' }]]);
      expect(info()).toEqual([]);
      expect(await ask()).toBe(SKIPPED);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('two callers for one key share the probe and its answer', async () => {
      const { ask } = build();
      await open(ask);
      clock += 60_000;
      expect(await Promise.all([ask('same'), ask('same')])).toEqual([PARSED, PARSED]);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('a synchronous throw from the client gives the probe back', async () => {
      const { ask } = build();
      await open(ask);
      clock += 60_000;
      mockGet.mockImplementationOnce(() => {
        throw new TypeError('our own defect');
      });
      expect(await ask()).toBe('Unknown Widget error');
      expect(await ask()).toEqual(PARSED);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });

  describe('what does not count', () => {
    it('three callers whose tool budget ends before the request does', async () => {
      const { get, ask } = build(); // before fake timers (G133)
      vi.useFakeTimers();
      mockGet.mockReturnValue(new Promise(() => undefined));
      for (let i = 0; i < 3; i++) {
        const caller = runWithToolBudget(1_000, () => get(), { now: () => Date.now() }).catch(
          (e: unknown) => (e as Error).message
        );
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await caller).toBe(TIMED_OUT);
      }
      mockGet.mockResolvedValue(GOOD);
      expect(await ask()).toEqual(PARSED);
      expect(mockGet).toHaveBeenCalledTimes(4);
    });

    it('three 400s', async () => {
      const { ask } = build();
      await open(ask, axiosErr({ status: 400 }));
      expect(await ask()).toEqual(PARSED);
    });

    it('three empty lists', async () => {
      const { ask } = build();
      mockGet.mockResolvedValue({ data: { items: [] }, status: 200 });
      for (let i = 0; i < 4; i++) expect(await ask()).toEqual([]);
      expect(mockGet).toHaveBeenCalledTimes(4);
    });

    it('two failures before a success', async () => {
      const { ask } = build();
      for (let i = 0; i < 2; i++) {
        mockGet.mockRejectedValueOnce(HANG).mockRejectedValueOnce(HANG).mockResolvedValueOnce(GOOD);
        await ask();
        await ask();
        expect(await ask()).toEqual(PARSED);
      }
      expect(mockGet).toHaveBeenCalledTimes(6);
    });

    it('three parallel failures, which are one', async () => {
      const { ask } = build();
      mockGet.mockRejectedValue(HANG);
      expect(await Promise.all([ask(), ask(), ask()])).toEqual([TIMED_OUT, TIMED_OUT, TIMED_OUT]);
      mockGet.mockResolvedValue(GOOD);
      expect(await ask()).toEqual(PARSED);
      expect(mockGet).toHaveBeenCalledTimes(4);
    });
  });

  describe('what counts beside a transport failure', () => {
    it('three bodies that the parser refuses', async () => {
      const { ask } = build();
      mockGet.mockResolvedValue({ data: '', status: 200 }); // G111: an empty body is ''
      for (let i = 0; i < 3; i++) expect(await ask()).toBe(UNUSABLE);
      expect(await ask()).toBe(SKIPPED);
      expect(mockGet).toHaveBeenCalledTimes(3);
      expect(warn()).toContainEqual([
        OPENED,
        { service: SERVICE, operation: OP, state: 'opened', failure: 'payload', restMs: 60_000 }
      ]);
    });

    it('three oversize answers', async () => {
      const { ask } = build();
      await open(ask, axiosErr({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 98765 exceeded' }));
      expect(await ask()).toBe(SKIPPED);
      expect(mockGet).not.toHaveBeenCalled();
    });

    it.each([
      ['seconds', '300'],
      ['a date', 'Tue, 15 Dec 2026 13:05:00 GMT'] // 300 s after the wall clock below
    ])('a 429 rests the source for its Retry-After, given as %s', async (_name, retryAfter) => {
      vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 15, 13, 0, 0));
      const { ask } = build();
      await open(ask, axiosErr({ status: 429, headers: { 'retry-after': retryAfter } }));
      expect(warn()).toContainEqual([
        OPENED,
        { service: SERVICE, operation: OP, state: 'opened', failure: 'quota', restMs: 300_000 }
      ]);
      clock += 299_999;
      expect(await ask()).toBe(SKIPPED);
      expect(mockGet).not.toHaveBeenCalled();
      clock += 1;
      expect(await ask()).toEqual(PARSED);
    });
  });

  it('no log argument or thrown text holds the URL, parameters, key, header or upstream message (G123)', async () => {
    const { reader } = build({ baseUrl: `https://${SENTINEL}.example.invalid` });
    const thrown: unknown[] = [];
    const run = async (): Promise<void> => {
      const key = `${SENTINEL}-${++points}`;
      await reader
        .pull(OP, key, 1000, () => reader.read(OP, `/${SENTINEL}`, { q: SENTINEL }))
        .catch((e: unknown) => thrown.push(e));
    };
    mockGet.mockRejectedValueOnce(axiosErr({ code: 'ECONNRESET', message: SENTINEL }));
    await run();
    mockGet.mockResolvedValueOnce({ data: { bad: SENTINEL }, status: 200 });
    await run();
    mockGet.mockRejectedValueOnce(axiosErr({ status: 429, message: SENTINEL, headers: { 'retry-after': SENTINEL } }));
    await run(); // opens
    await run(); // skipped
    clock += 60_000;
    mockGet.mockResolvedValueOnce({ data: { items: [SENTINEL] }, status: 200 });
    await run(); // recovers

    expect(mockGet).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(mockGet.mock.calls)).toContain(SENTINEL); // the sentinel was sent
    expect(thrown).toHaveLength(4);
    for (const e of thrown) {
      expect((e as Error).message).not.toContain(SENTINEL);
      expect((e as Error).cause).toBeUndefined();
      expect(JSON.stringify(Object.entries(e as object))).not.toContain(SENTINEL);
    }
    expect([warn().length, info().length, debug().length]).toEqual([4, 1, 1]);
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
    for (const args of [...warn(), ...info(), ...debug()]) {
      expect(JSON.stringify(args)).not.toContain(SENTINEL);
      for (const a of args) expect(a).not.toBeInstanceOf(Error);
    }
  });
});
