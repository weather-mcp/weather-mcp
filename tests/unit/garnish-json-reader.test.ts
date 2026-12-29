/**
 * `createGarnishJsonReader` (`src/utils/garnishJsonReader.ts`), exercised with an invented product, never a
 * pilot. Pins the order the rules depend on: parse before the cache write, the write inside the shared pull
 * (G195), fixed texts per failure, one warn with exactly `{ service, operation, status, code }`, the
 * logged mark, the two cache guards (G169), the budget answer (G249) and the client bounds. Expected values
 * are literals (G160). `axios` is mocked at `create` only.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockPost, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  const mockPost = vi.fn();
  return {
    mockGet,
    mockPost,
    mockCreate: vi.fn((config: unknown) => ({
      config,
      get: (...args: unknown[]) => mockGet(...args),
      post: (...args: unknown[]) => mockPost(...args)
    }))
  };
});

vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { createGarnishJsonReader, type GarnishJsonReaderConfig } from '../../src/utils/garnishJsonReader.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { getUserAgent } from '../../src/utils/version.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

interface Widget {
  id: string;
}

const SENTINEL = 'SENTINEL-7f3a';
const BASE = 'https://widgets.example.invalid';
const PATH = '/v1/widgets.json';
const KEY = 'widgets:1.23:4.56';
const TTL = 123456;
const OP = 'getWidgetsNear';
const WARN = 'Widget request failed';
const SERVICE = 'WidgetSvc';
const UNUSABLE = 'Widget service returned an unusable response';
const TIMED_OUT = 'Widget request timed out';

/** Transforms the body, so a raw-body write is visible. Refuses anything without an `items` array. */
function parseWidgets(body: unknown): Widget[] {
  if (typeof body !== 'object' || body === null || !Array.isArray((body as { items?: unknown }).items)) {
    throw new Error(`unusable ${SENTINEL}`);
  }
  return ((body as { items: unknown[] }).items).map(x => ({ id: `w-${String(x)}` }));
}

function makeConfig(cache: Cache<Widget[]>, overrides: Partial<GarnishJsonReaderConfig<Widget[]>> = {}) {
  return {
    service: SERVICE,
    failureMessage: WARN,
    baseUrl: BASE,
    timeoutMs: 4321,
    maxBytes: 98765,
    messages: {
      tooLarge: 'Widget response too large',
      redirected: 'Widget request was redirected',
      status: (s: number) => (s === 429 ? 'Widget rate limit exceeded' : s >= 500 ? `Widget server error (status ${s})` : `Widget returned status ${s}`),
      timedOut: TIMED_OUT,
      connect: 'Unable to connect to the Widget service',
      unexpected: 'Unknown error occurred while contacting the Widget service'
    },
    unusableMessage: UNUSABLE,
    parse: parseWidgets,
    cache,
    ...overrides
  } satisfies GarnishJsonReaderConfig<Widget[]>;
}

function axiosErr(props: { code?: string; status?: number; message?: string }) {
  return Object.assign(new Error(props.message ?? `boom ${BASE}${PATH}?lat=1`), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
}

const BODY = { items: [1, 2] };
const PARSED: Widget[] = [{ id: 'w-1' }, { id: 'w-2' }];

describe('createGarnishJsonReader', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let setSpy: ReturnType<typeof vi.spyOn>;
  let cache: Cache<Widget[]>;
  const savedEnabled = CacheConfig.enabled;

  function build(overrides: Partial<GarnishJsonReaderConfig<Widget[]>> = {}) {
    const reader = createGarnishJsonReader(makeConfig(cache, overrides));
    const get = () => reader.pull(OP, KEY, TTL, () => reader.read(OP, PATH, { lat: 1.23, lon: 4.56 }));
    return { reader, get };
  }

  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockCreate.mockClear();
    cache = new Cache<Widget[]>(100);
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    setSpy = vi.spyOn(Cache.prototype, 'set');
    (CacheConfig as { enabled: boolean }).enabled = true;
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
    cache.destroy();
  });

  describe('client', () => {
    it('builds one bounded client with the deadline adapter and the two headers', () => {
      build();
      expect(mockCreate).toHaveBeenCalledTimes(1);
      const cfg = mockCreate.mock.calls[0]?.[0] as Record<string, unknown> & { headers: Record<string, string> };
      expect(cfg.timeout).toBe(4321);
      expect(cfg.maxRedirects).toBe(0);
      expect(cfg.maxContentLength).toBe(98765);
      expect(cfg.maxBodyLength).toBe(98765);
      expect(typeof cfg.adapter).toBe('function');
      expect(cfg.headers).toEqual({ 'Accept': 'application/json', 'User-Agent': getUserAgent() });
      expect(Object.keys(cfg).sort()).toEqual(
        ['adapter', 'headers', 'maxBodyLength', 'maxContentLength', 'maxRedirects', 'timeout']
      );
    });

    it('accept overrides the default Accept header', () => {
      build({ accept: 'application/geo+json' });
      const cfg = mockCreate.mock.calls[0]?.[0] as { headers: Record<string, string> };
      expect(cfg.headers.Accept).toBe('application/geo+json');
    });

    it('repeatOnReset: false reaches the client of a source that limits its requests', () => {
      build({ repeatOnReset: false });
      expect((mockCreate.mock.calls[0]?.[0] as { repeatOnReset?: boolean }).repeatOnReset).toBe(false);
    });

    it('responseType reaches the request when it is set, and an empty body then reaches the parser as bytes (G111)', async () => {
      const parse = vi.fn(() => PARSED);
      const reader = createGarnishJsonReader(makeConfig(cache, { responseType: 'arraybuffer', parse }));
      mockGet.mockResolvedValue({ data: Buffer.alloc(0), status: 200 });
      expect(await reader.read(OP, PATH, { a: 1 })).toBe(PARSED);
      expect(mockGet.mock.calls).toStrictEqual([[`${BASE}${PATH}`, { params: { a: 1 }, responseType: 'arraybuffer' }]]);
      expect(parse).toHaveBeenCalledWith(Buffer.alloc(0));
    });

    it('without it the request has no such key', async () => {
      mockGet.mockResolvedValue({ data: BODY, status: 200 });
      await createGarnishJsonReader(makeConfig(cache)).read(OP, PATH, {});
      expect(mockGet.mock.calls[0]?.[1]).toStrictEqual({ params: {} });
    });

    it('GETs baseUrl + path with params only', async () => {
      mockGet.mockResolvedValue({ data: BODY, status: 200 });
      await build().get();
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(mockGet.mock.calls[0]).toEqual([`${BASE}${PATH}`, { params: { lat: 1.23, lon: 4.56 } }]);
    });
  });

  describe('parse and cache order', () => {
    it('writes the parsed value once, after the parser ran, with the caller key and TTL', async () => {
      const order: string[] = [];
      const parse = vi.fn((body: unknown) => {
        order.push('parse');
        return parseWidgets(body);
      });
      setSpy.mockRestore();
      const realSet = Cache.prototype.set;
      setSpy = vi.spyOn(Cache.prototype, 'set').mockImplementation(function (
        this: Cache<unknown>,
        key: string,
        value: unknown,
        ttl: number
      ) {
        order.push('set');
        realSet.call(this, key, value, ttl);
      });
      mockGet.mockResolvedValue({ data: BODY, status: 200 });
      const value = await build({ parse }).get();
      expect(value).toEqual(PARSED);
      expect(order).toEqual(['parse', 'set']);
      expect(setSpy).toHaveBeenCalledTimes(1);
      expect(setSpy.mock.calls[0]).toEqual([KEY, PARSED, 123456]);
      expect(cache.get(KEY)).toEqual(PARSED);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('a second call is served from the cache: one request', async () => {
      mockGet.mockResolvedValue({ data: BODY, status: 200 });
      const { get } = build();
      await get();
      expect(await get()).toEqual(PARSED);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('[] is cached', async () => {
      mockGet.mockResolvedValue({ data: { items: [] }, status: 200 });
      const { get } = build();
      expect(await get()).toEqual([]);
      expect(await get()).toEqual([]);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(setSpy).toHaveBeenCalledTimes(1);
      expect(setSpy.mock.calls[0]).toEqual([KEY, [], 123456]);
    });

    it('a parse failure is unusable, logged once, never cached, and the next call asks again', async () => {
      mockGet.mockResolvedValueOnce({ data: '', status: 200 }); // G111: an empty body is ''
      mockGet.mockResolvedValueOnce({ data: BODY, status: 200 });
      const { get } = build();
      const error = await get().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(UNUSABLE);
      expect(wasLogged(error)).toBe(true);
      expect(Object.hasOwn(error as object, 'code')).toBe(false);
      expect(Object.hasOwn(error as object, 'status')).toBe(false);
      expect(Object.hasOwn(error as object, 'response')).toBe(false);
      expect(Object.hasOwn(error as object, 'cause')).toBe(false);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]).toEqual([WARN, { service: SERVICE, operation: OP, status: 200, code: 'UNUSABLE_BODY' }]);
      expect(setSpy).not.toHaveBeenCalled();
      expect(await get()).toEqual(PARSED);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('a parse failure on a 2xx other than 200 logs that status', async () => {
      mockGet.mockResolvedValue({ data: { nope: true }, status: 203 });
      const error = await build().get().catch((e: unknown) => e);
      expect((error as Error).message).toBe(UNUSABLE);
      expect(warnSpy.mock.calls[0]).toEqual([WARN, { service: SERVICE, operation: OP, status: 203, code: 'UNUSABLE_BODY' }]);
    });
  });

  describe('request failures', () => {
    const rows: Array<[string, unknown, string, number | undefined, string | undefined]> = [
      ['a 429', axiosErr({ status: 429 }), 'Widget rate limit exceeded', 429, undefined],
      ['a 503', axiosErr({ status: 503 }), 'Widget server error (status 503)', 503, undefined],
      ['a 301', axiosErr({ status: 301 }), 'Widget request was redirected', 301, undefined],
      [
        'an oversize body',
        axiosErr({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 98765 exceeded' }),
        'Widget response too large',
        undefined,
        'ERR_BAD_RESPONSE'
      ],
      ['a timeout', axiosErr({ code: 'ECONNABORTED' }), TIMED_OUT, undefined, 'ECONNABORTED'],
      ['a refused connection', axiosErr({ code: 'ECONNREFUSED' }), 'Unable to connect to the Widget service', undefined, 'ECONNREFUSED']
    ];

    for (const [name, rejection, text, status, code] of rows) {
      it(`${name}: its own text, one request, one warn, a marked error, no cache write`, async () => {
        mockGet.mockRejectedValue(rejection);
        const error = await build().get().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe(text);
        expect(error).not.toBe(rejection);
        expect(wasLogged(error)).toBe(true);
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        const args = warnSpy.mock.calls[0] as [string, Record<string, unknown>];
        expect(args).toEqual([WARN, { service: SERVICE, operation: OP, status, code }]);
        expect(Object.keys(args[1])).toEqual(['service', 'operation', 'status', 'code']);
        expect(setSpy).not.toHaveBeenCalled();
      });
    }

    it('a rejected pull leaves nothing behind: the next call asks again and succeeds', async () => {
      mockGet.mockRejectedValueOnce(axiosErr({ status: 503 }));
      mockGet.mockResolvedValueOnce({ data: BODY, status: 200 });
      const { get } = build();
      await expect(get()).rejects.toThrow('Widget server error (status 503)');
      expect(await get()).toEqual(PARSED);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(setSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('single flight', () => {
    it('two concurrent pulls make one request and one cache write', async () => {
      let release!: (v: { data: unknown; status: number }) => void;
      mockGet.mockReturnValue(new Promise(res => { release = res; }));
      const { get } = build();
      const a = get();
      const b = get();
      release({ data: BODY, status: 200 });
      expect(await a).toEqual(PARSED);
      expect(await b).toEqual(PARSED);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(setSpy).toHaveBeenCalledTimes(1);
    });

    it('joins by key: A, B and A overlapping make two requests, and each key keeps its own value', async () => {
      const settle: Record<string, (v: { data: unknown; status: number }) => void> = {};
      mockGet.mockImplementation((url: string) => new Promise(res => { settle[url] = res; }));
      const { reader } = build();
      const start = (key: string, path: string) =>
        reader.pull(OP, key, TTL, () => reader.read(OP, path, {}));
      const a1 = start('key-a', '/a.json');
      const b = start('key-b', '/b.json');
      const a2 = start('key-a', '/a.json');
      expect(mockGet).toHaveBeenCalledTimes(2);
      settle[`${BASE}/b.json`]?.({ data: { items: ['b'] }, status: 200 });
      settle[`${BASE}/a.json`]?.({ data: { items: ['a'] }, status: 200 });
      expect(await a1).toEqual([{ id: 'w-a' }]);
      expect(await b).toEqual([{ id: 'w-b' }]);
      expect(await a2).toEqual([{ id: 'w-a' }]);
      expect(setSpy).toHaveBeenCalledTimes(2);
      expect(cache.get('key-a')).toEqual([{ id: 'w-a' }]);
      expect(cache.get('key-b')).toEqual([{ id: 'w-b' }]);
    });

    it('cache off: A, B and A overlapping make two requests, three right answers and no write', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      const settle: Record<string, (v: { data: unknown; status: number }) => void> = {};
      mockGet.mockImplementation((url: string) => new Promise(res => { settle[url] = res; }));
      const { reader } = build();
      const start = (key: string, path: string) =>
        reader.pull(OP, key, TTL, () => reader.read(OP, path, {}));
      const a1 = start('key-a', '/a.json');
      const b = start('key-b', '/b.json');
      const a2 = start('key-a', '/a.json');
      expect(mockGet).toHaveBeenCalledTimes(2);
      settle[`${BASE}/b.json`]?.({ data: { items: ['b'] }, status: 200 });
      settle[`${BASE}/a.json`]?.({ data: { items: ['a'] }, status: 200 });
      expect(await a1).toEqual([{ id: 'w-a' }]);
      expect(await b).toEqual([{ id: 'w-b' }]);
      expect(await a2).toEqual([{ id: 'w-a' }]);
      expect(setSpy).not.toHaveBeenCalled();
    });
  });

  describe('cache off (G169)', () => {
    it('two requests, no write, and a held entry is ignored', async () => {
      cache.set(KEY, [{ id: 'held' }], 60_000);
      setSpy.mockClear();
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockResolvedValue({ data: BODY, status: 200 });
      const { get } = build();
      expect(await get()).toEqual(PARSED);
      expect(await get()).toEqual(PARSED);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(setSpy).not.toHaveBeenCalled();
    });

    it('cache on: a held entry is returned with no request', async () => {
      cache.set(KEY, [{ id: 'held' }], 60_000);
      const { get } = build();
      expect(await get()).toEqual([{ id: 'held' }]);
      expect(mockGet).not.toHaveBeenCalled();
    });
  });

  describe('keepWhenCacheOff', () => {
    const TEN_MINUTES = 600_000;
    const keep = (overrides: Partial<GarnishJsonReaderConfig<Widget[]>>) => {
      const reader = createGarnishJsonReader(makeConfig(cache, overrides));
      return () => reader.pull(OP, KEY, TEN_MINUTES, () => reader.read(OP, PATH, {}));
    };
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockResolvedValue({ data: BODY, status: 200 });
    });

    it('cache off: one request for two calls, and a second one after the time', async () => {
      const get = keep({ keepWhenCacheOff: true });
      expect(await get()).toEqual(PARSED);
      vi.setSystemTime(1_000_000 + TEN_MINUTES);
      expect(await get()).toEqual(PARSED);
      expect(mockGet).toHaveBeenCalledTimes(1);
      vi.setSystemTime(1_000_000 + TEN_MINUTES + 1);
      await get();
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('without it: two requests and no write', async () => {
      const get = keep({});
      await get();
      await get();
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(setSpy).not.toHaveBeenCalled();
    });

    it('a failure is not held', async () => {
      const get = keep({ keepWhenCacheOff: true });
      mockGet.mockRejectedValueOnce(axiosErr({ status: 503 }));
      await expect(get()).rejects.toThrow('Widget server error (status 503)');
      expect(await get()).toEqual(PARSED);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });

  describe("method: 'post'", () => {
    it('sends the parameters as the body, and never a GET', async () => {
      mockPost.mockResolvedValue({ data: BODY, status: 200 });
      expect(await build({ method: 'post' }).get()).toEqual(PARSED);
      expect(mockPost.mock.calls).toEqual([[`${BASE}${PATH}`, { lat: 1.23, lon: 4.56 }, {}]]);
      expect(mockGet).not.toHaveBeenCalled();
      const cfg = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(cfg).not.toHaveProperty('method');
      expect(cfg).not.toHaveProperty('keepWhenCacheOff');
    });

    it('a failure has the texts of a GET', async () => {
      mockPost.mockRejectedValue(axiosErr({ code: 'ECONNABORTED' }));
      await expect(build({ method: 'post', responseType: 'arraybuffer' }).get()).rejects.toThrow(TIMED_OUT);
      expect((mockPost.mock.calls[0] as unknown[])[2]).toEqual({ responseType: 'arraybuffer' });
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('tool budget (G249, G195)', () => {
    it('a spent budget at entry answers as the request timeout, sends nothing, warns once, marks logged', async () => {
      const { get } = build();
      const error = await runWithToolBudget(0, () => get()).catch((e: unknown) => e);
      expect((error as Error).message).toBe(TIMED_OUT);
      expect(wasLogged(error)).toBe(true);
      expect(mockGet).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]).toEqual([
        WARN,
        { service: SERVICE, operation: OP, status: undefined, code: 'ECONNABORTED' }
      ]);
      expect(setSpy).not.toHaveBeenCalled();
    });

    it('a budget that ends in flight answers as the request timeout; a joiner with time still gets the value', async () => {
      let release!: (v: { data: unknown; status: number }) => void;
      mockGet.mockReturnValue(new Promise(res => { release = res; }));
      const { get } = build(); // before fake timers (G133)
      vi.useFakeTimers();
      const clock = { now: () => Date.now() };
      const first = runWithToolBudget(1_000, () => get(), clock).then(
        v => ({ v }),
        (e: unknown) => ({ e })
      );
      const second = runWithToolBudget(55_000, () => get(), clock);
      await vi.advanceTimersByTimeAsync(1_000);
      const result = await first;
      expect('e' in result).toBe(true);
      const err = (result as { e: Error }).e;
      expect(err.message).toBe(TIMED_OUT);
      expect(wasLogged(err)).toBe(true);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]).toEqual([
        WARN,
        { service: SERVICE, operation: OP, status: undefined, code: 'ECONNABORTED' }
      ]);
      release({ data: BODY, status: 200 });
      expect(await second).toEqual(PARSED);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('the only caller stops waiting; the pull still writes, and the next call is served from the cache', async () => {
      let release!: (v: { data: unknown; status: number }) => void;
      mockGet.mockReturnValue(new Promise(res => { release = res; }));
      const { get } = build(); // before fake timers (G133)
      vi.useFakeTimers();
      // A normal-length budget with little time left (G195): the fresh pull budget is 55 s long.
      let offset = 0;
      const clock = { now: () => Date.now() + offset };
      const only = runWithToolBudget(55_000, async () => {
        offset = 54_000;
        return get();
      }, clock).then(v => ({ v }), (e: unknown) => ({ e }));
      await vi.advanceTimersByTimeAsync(1_000);
      const result = await only;
      expect('e' in result).toBe(true);
      expect((result as { e: Error }).e.message).toBe(TIMED_OUT);
      expect(setSpy).not.toHaveBeenCalled();
      release({ data: BODY, status: 200 });
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
      expect(await get()).toEqual(PARSED);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(setSpy).toHaveBeenCalledTimes(1);
      expect(setSpy.mock.calls[0]).toEqual([KEY, PARSED, 123456]);
    });
  });

  describe('privacy (G123)', () => {
    it('a sentinel in host, path, params, body and upstream message reaches no log argument or thrown message', async () => {
      const spies = [
        warnSpy,
        vi.mocked(logger.error),
        vi.mocked(logger.info),
        vi.mocked(logger.debug)
      ];
      const reader = createGarnishJsonReader(
        makeConfig(cache, { baseUrl: `https://${SENTINEL}.example.invalid` })
      );
      const run = (key: string) =>
        reader
          .pull(OP, key, TTL, () => reader.read(OP, `/${SENTINEL}`, { q: SENTINEL }))
          .catch((e: unknown) => e);

      const thrown: unknown[] = [];
      mockGet.mockRejectedValueOnce(axiosErr({ status: 502, message: `upstream ${SENTINEL}` }));
      thrown.push(await run(`a-${SENTINEL}`));
      mockGet.mockRejectedValueOnce(axiosErr({ code: 'ECONNRESET', message: `upstream ${SENTINEL}` }));
      thrown.push(await run(`b-${SENTINEL}`));
      mockGet.mockResolvedValueOnce({ data: { bad: SENTINEL }, status: 200 });
      thrown.push(await run(`c-${SENTINEL}`));
      thrown.push(await runWithToolBudget(0, () => run(`d-${SENTINEL}`)));
      // A success whose body holds the sentinel, then a cache hit on the same key: neither logs anything.
      mockGet.mockResolvedValueOnce({ data: { items: [SENTINEL] }, status: 200 });
      expect(await run(`e-${SENTINEL}`)).toEqual([{ id: `w-${SENTINEL}` }]);
      expect(await run(`e-${SENTINEL}`)).toEqual([{ id: `w-${SENTINEL}` }]);
      expect(mockGet).toHaveBeenCalledTimes(4);

      expect(mockGet.mock.calls[0]?.[0]).toContain(SENTINEL); // the sentinel was sent
      for (const e of thrown) {
        expect(e).toBeInstanceOf(Error);
        expect((e as Error).message).not.toContain(SENTINEL);
        expect(JSON.stringify(Object.entries(e as object))).not.toContain(SENTINEL);
      }
      expect(warnSpy).toHaveBeenCalledTimes(4);
      expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
      expect(vi.mocked(logger.info)).not.toHaveBeenCalled();
      expect(vi.mocked(logger.debug)).not.toHaveBeenCalled();
      for (const spy of spies) {
        for (const args of spy.mock.calls) {
          expect(JSON.stringify(args)).not.toContain(SENTINEL);
          for (const a of args) expect(a).not.toBeInstanceOf(Error);
        }
      }
    });
  });
});
