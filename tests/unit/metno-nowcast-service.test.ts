/**
 * MET Norway's radar nowcast client (src/services/metnoNowcast.ts): what is sent, how long an answer is held, and
 * a fixed error for every failure. `axios.create` is mocked, so the request options are seen and no test reaches
 * the network. The system clock moves, so the freshness test and the cache move together (G306).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  return { mockGet: get, mockCreate: vi.fn<(config: Record<string, unknown>) => { get: typeof get }>(() => ({ get })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import {
  METNO_NOWCAST_MAX_RESPONSE_BYTES,
  METNO_NOWCAST_TIMEOUT_MS,
  MetnoNowcastService
} from '../../src/services/metnoNowcast.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

const START = Date.parse('2026-12-27T18:08:59Z');
const MINUTE = 60_000;
const MADE = 'Sun, 27 Dec 2026 18:08:07 GMT';
const URL_ = 'https://api.met.no/weatherapi/nowcast/2.0/complete';
/** Sentinel point: 6 decimals, so that a log line or an error that carries it is seen. */
const LAT = 59.913868;
const LON = 10.752245;

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/metno-nowcast/${name}.json`, import.meta.url), 'utf8'));

type Headers = Record<string, string>;
const http = (minutes: number): string => new Date(Date.now() + minutes * MINUTE).toUTCString();
/** An answer sent now; `minutes` is how far `Expires` lies after `Date`. */
function answer(
  data: unknown = fixture('oslo-dry'),
  { status = 200, minutes = 3, headers = {} }: { status?: number; minutes?: number; headers?: Headers } = {}
): object {
  return { status, data, headers: { date: http(0), expires: http(minutes), 'last-modified': MADE, ...headers } };
}
function rejection(props: { status?: number; code?: string; message?: string; headers?: Headers; refused?: boolean }): Error {
  return Object.assign(new Error(props.message ?? `boom ${URL_}?lat=${LAT}&lon=${LON}`), {
    code: props.code,
    ...(props.status === undefined
      ? {}
      : {
          response: {
            status: props.status,
            headers: props.headers ?? {},
            ...(props.refused
              ? { statusText: 'Proxy refused CONNECT', request: { protocol: 'https:', socket: { encrypted: false } } }
              : {})
          }
        })
  });
}
const wait = (ms: number): void => {
  vi.setSystemTime(Date.now() + ms);
};
const sentHeaders = (call: number): Headers | undefined =>
  (mockGet.mock.calls[call][1] as { headers?: Headers }).headers;
const warned = (): unknown[][] => vi.mocked(logger.warn).mock.calls;

const enabled = CacheConfig.enabled;
const setCaching = (on: boolean): void => {
  (CacheConfig as { enabled: boolean }).enabled = on;
};

let one: MetnoNowcastService;
const ask = (): ReturnType<MetnoNowcastService['getNowcast']> => one.getNowcast(LAT, LON);

beforeEach(() => {
  mockGet.mockReset();
  mockCreate.mockClear();
  one = new MetnoNowcastService();
  vi.useFakeTimers({ now: START });
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  setCaching(enabled);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the request', () => {
  it('sends 4 decimals, names the client with a contact link, and is bounded', async () => {
    mockGet.mockResolvedValue(answer());
    expect(await ask()).toMatchObject({ status: 'ok' });
    expect(mockGet.mock.calls).toEqual([[URL_, { params: { lat: 59.9139, lon: 10.7522 } }]]);

    const config = mockCreate.mock.calls[0][0] as {
      headers: Headers;
      validateStatus: (status: number) => boolean;
      adapter: unknown;
    };
    expect(config.headers['User-Agent']).toMatch(
      /^weather-mcp\/\S+ \(\+https:\/\/github\.com\/weather-mcp\/weather-mcp\)$/
    );
    expect(config).toMatchObject({ timeout: 8_000, maxRedirects: 0, maxContentLength: 65_536, maxBodyLength: 65_536 });
    expect(METNO_NOWCAST_TIMEOUT_MS).toBe(8_000);
    expect(METNO_NOWCAST_MAX_RESPONSE_BYTES).toBe(65_536);
    expect(config.adapter).toBeTypeOf('function');
    expect([200, 203, 304, 301, 403, 422, 500].map(s => config.validateStatus(s))).toEqual([
      true, true, true, false, false, false, false
    ]);
  });

  it('two calls at once make one request, and so do two points that are equal at 4 decimals', async () => {
    mockGet.mockResolvedValue(answer());
    await Promise.all([ask(), ask(), one.getNowcast(59.91391, 10.75221)]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});

describe('how long an answer is held', () => {
  /** The number of requests for one call now, one at `heldMs - 1` and one at `heldMs`. */
  async function heldFor(heldMs: number, headers: Headers): Promise<void> {
    mockGet.mockImplementation(async () => answer(undefined, { headers }));
    await ask();
    wait(heldMs - 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(1);
    wait(1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(2);
  }

  it.each([
    [true, 5, 5], [false, 5, 5], // until Expires
    [true, 1, 1], [false, 1, 1], // sooner than the default
    [true, 120, 15], [false, 120, 15], // the most
    [true, 0, 3], [true, -10, 3], [false, -10, 3] // no use: the default
  ])('caching %s, Expires %i minutes ahead: %i minutes', async (caching, minutes, held) => {
    setCaching(caching);
    await heldFor(held * MINUTE, { expires: http(minutes) });
  });

  it.each([[''], ['0'], ['Wed, 31 Feb 2027 13:00:00 GMT']])('Expires "%s": 3 minutes', async expires => {
    await heldFor(3 * MINUTE, { expires });
  });

  it('a place that no radar reaches is held too', async () => {
    mockGet.mockImplementation(async () => answer(fixture('jotunheimen-no-coverage')));
    expect([await ask(), await ask()]).toEqual([{ status: 'no-coverage' }, { status: 'no-coverage' }]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});

describe('a conditional request', () => {
  it('sends Last-Modified back as it came, and a 304 renews the series with its own time', async () => {
    mockGet.mockResolvedValueOnce(answer());
    const first = await ask();
    wait(4 * MINUTE);
    mockGet.mockResolvedValueOnce(answer('', { status: 304 }));
    expect(await ask()).toBe(first);
    expect(sentHeaders(0)).toBeUndefined();
    expect(sentHeaders(1)).toEqual({ 'If-Modified-Since': MADE });

    wait(3 * MINUTE - 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(2);
    wait(1);
    mockGet.mockResolvedValueOnce(answer());
    await ask();
    expect(sentHeaders(2)).toEqual({ 'If-Modified-Since': MADE });
  });

  it('is not sent with caching off, nor 30 minutes later', async () => {
    mockGet.mockImplementation(async () => answer());
    setCaching(false);
    await ask();
    wait(4 * MINUTE);
    await ask();
    setCaching(true);
    wait(4 * MINUTE);
    await ask();
    wait(30 * MINUTE + 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(4);
    expect([0, 1, 2, 3].map(sentHeaders)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('is not sent with caching off, although an older answer is still kept', async () => {
    mockGet.mockImplementation(async () => answer());
    await ask();
    wait(4 * MINUTE);
    setCaching(false);
    await ask();
    expect(sentHeaders(1)).toBeUndefined();
  });

  it('a 304 to a request with no validator is a failure', async () => {
    mockGet.mockResolvedValueOnce(answer('', { status: 304 }));
    await expect(ask()).rejects.toThrow('MET Norway radar nowcast answer is not usable');

    // Held, but with no Last-Modified: still nothing was asked about it.
    mockGet.mockResolvedValueOnce({ ...answer(), headers: {} });
    await ask();
    wait(4 * MINUTE);
    mockGet.mockResolvedValueOnce(answer('', { status: 304 }));
    await expect(ask()).rejects.toThrow('MET Norway radar nowcast answer is not usable');
  });

  it('two points that settle in the opposite order keep their own validators', async () => {
    const parked: Array<(value: object) => void> = [];
    mockGet.mockImplementation(() => new Promise(resolve => parked.push(resolve)));
    const oslo = one.getNowcast(59.9139, 10.7522);
    const vaasa = one.getNowcast(63.096, 21.6158);
    parked[1](answer(undefined, { headers: { 'last-modified': 'Sun, 27 Dec 2026 18:02:00 GMT' } }));
    await vaasa;
    parked[0](answer(undefined, { headers: { 'last-modified': 'Sun, 27 Dec 2026 18:01:00 GMT' } }));
    await oslo;
    wait(4 * MINUTE);
    mockGet.mockImplementation(async () => answer());
    await one.getNowcast(59.9139, 10.7522);
    await one.getNowcast(63.096, 21.6158);
    expect(sentHeaders(2)).toEqual({ 'If-Modified-Since': 'Sun, 27 Dec 2026 18:01:00 GMT' });
    expect(sentHeaders(3)).toEqual({ 'If-Modified-Since': 'Sun, 27 Dec 2026 18:02:00 GMT' });
  });
});

describe('outside the product area', () => {
  it.each(['Outsidegeographicarea', 'OUTSIDEGEOGRAPHICAREA', 'outsideGeographicArea'])(
    '422 with the error class %s is no-coverage, held 3 minutes',
    async errorClass => {
      mockGet.mockImplementation(async () => {
        throw rejection({ status: 422, headers: { 'x-errorclass': errorClass, expires: http(60), 'last-modified': MADE } });
      });
      expect(await ask()).toEqual({ status: 'no-coverage' });
      wait(3 * MINUTE - 1);
      expect(await ask()).toEqual({ status: 'no-coverage' });
      expect(mockGet).toHaveBeenCalledTimes(1);
      wait(1);
      await ask();
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(sentHeaders(1)).toBeUndefined();
      expect(warned()).toEqual([]);
    }
  );

  it.each<[string, Headers]>([['no error class', {}], ['another error class', { 'x-errorclass': 'Badrequest' }]])(
    '422 with %s is a failure',
    async (_name, headers) => {
      mockGet.mockRejectedValue(rejection({ status: 422, headers }));
      await expect(ask()).rejects.toThrow('MET Norway radar nowcast is not available (status 422)');
    }
  );

  it('the same class on another status is a failure', async () => {
    mockGet.mockRejectedValue(rejection({ status: 400, headers: { 'x-errorclass': 'Outsidegeographicarea' } }));
    await expect(ask()).rejects.toThrow('MET Norway radar nowcast is not available (status 400)');
  });
});

describe('failures', () => {
  it('a 203 is used, with one line in the log', async () => {
    mockGet.mockResolvedValue(answer(undefined, { status: 203 }));
    expect(await ask()).toMatchObject({ status: 'ok' });
    expect(warned()).toEqual([
      ['MET Norway radar nowcast answered from a deprecated version', { service: 'MetNoNowcast', status: 203 }]
    ]);
  });

  const line = (fields: object): unknown[] => [
    'MET Norway radar nowcast request failed',
    { service: 'MetNoNowcast', ...fields }
  ];
  const large = 'maxContentLength size of 65536 exceeded';
  it.each<[string, Parameters<typeof rejection>[0], string, object]>([
    ['403', { status: 403 }, 'is not available (status 403)', { status: 403, securityEvent: true }],
    ['429', { status: 429 }, 'rate limit exceeded', { status: 429 }],
    ['503', { status: 503 }, 'is not available (status 503)', { status: 503 }],
    ['a redirect', { status: 302 }, 'is not available (status 302)', { status: 302 }],
    ['a timeout', { code: 'ECONNABORTED' }, 'request timed out', { code: 'ECONNABORTED' }],
    ['too large', { code: 'ERR_BAD_RESPONSE', message: large }, 'response too large', { code: 'ERR_BAD_RESPONSE' }],
    ['another error', {}, 'request failed', {}]
  ])('%s: one request, one line in the log, a fixed text', async (_name, props, text, fields) => {
    mockGet.mockRejectedValue(rejection(props));
    const error = await ask().catch((e: unknown) => e);
    expect((error as Error).message).toBe(`MET Norway radar nowcast ${text}`);
    expect(wasLogged(error)).toBe(true);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(warned()).toEqual([line(fields)]);
  });

  it('no connection', async () => {
    mockGet.mockRejectedValue(rejection({ code: 'ENOTFOUND' }));
    await expect(ask()).rejects.toThrow('Unable to connect to MET Norway radar nowcast');
    expect(warned()).toEqual([line({ code: 'ENOTFOUND' })]);
  });

  it.each([403, 429, 422])("a proxy's refusal with %i is no answer from MET Norway", async status => {
    mockGet.mockRejectedValue(
      rejection({ status, refused: true, headers: { 'x-errorclass': 'Outsidegeographicarea' } })
    );
    await expect(ask()).rejects.toThrow('Unable to connect to MET Norway radar nowcast');
    expect(warned()).toEqual([line({ code: 'PROXY_REFUSED' })]);
  });

  it.each([[''], [null], [{}], ['<html>']])('the body %j is a failure, logged once', async body => {
    mockGet.mockResolvedValue(answer(body));
    const error = await ask().catch((e: unknown) => e);
    expect((error as Error).message).toBe('MET Norway radar nowcast answer is not usable');
    expect(wasLogged(error)).toBe(true);
    expect(warned()).toEqual([line({ status: 200, code: 'UNUSABLE_BODY' })]);
  });

  it.each<[string, () => Promise<object>]>([
    ['a failed request', () => Promise.reject(rejection({ status: 503, headers: { expires: http(10) } }))],
    ['an unreadable body', () => Promise.resolve(answer({}, { minutes: 10 }))]
  ])('%s is not held, and the older series does not answer for it', async (_name, bad) => {
    mockGet.mockResolvedValueOnce(answer());
    await ask();
    wait(4 * MINUTE);
    mockGet.mockImplementationOnce(bad);
    await expect(ask()).rejects.toThrow();
    mockGet.mockResolvedValueOnce(answer());
    expect(await ask()).toMatchObject({ status: 'ok' });
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('no log line and no error text holds a coordinate, a host or a URL', async () => {
    const seen: string[] = [];
    const outcomes: Array<() => Promise<object>> = [
      () => Promise.reject(rejection({ status: 403 })),
      () => Promise.reject(rejection({ code: 'ENOTFOUND' })),
      () => Promise.reject(rejection({ code: 'ECONNABORTED' })),
      () => Promise.reject(rejection({})),
      () => Promise.resolve(answer('')),
      () => Promise.resolve(answer(undefined, { status: 203 }))
    ];
    for (const outcome of outcomes) {
      mockGet.mockImplementationOnce(outcome);
      await ask().catch((e: unknown) => seen.push((e as Error).message));
    }
    expect(seen).toHaveLength(5);
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      for (const args of vi.mocked(logger[level]).mock.calls as unknown[][]) {
        // An `Error` would print as `{}` in JSON, so it is refused by itself.
        expect(args.some(arg => arg instanceof Error)).toBe(false);
        seen.push(JSON.stringify(args));
      }
    }
    expect(seen).toHaveLength(11);
    expect(seen.join('\n')).not.toMatch(/59\.9|10\.75|api\.met\.no|https?:/);
  });
});
