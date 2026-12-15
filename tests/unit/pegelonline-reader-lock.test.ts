/**
 * Characterization lock for `PegelonlineService` (`src/services/pegelonline.ts`): what the service does today, pinned as
 * literals (G160) so a refactor onto a shared reader can be proven to change nothing observable.
 * Pins the whole warn call, the cache write (key, TTL, value), no write on failure, the client
 * and request config, and the spent-budget answer (G249). `axios` is mocked at `create` only.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return {
    mockGet,
    mockCreate: vi.fn((config: unknown) => ({
      config,
      get: (...args: unknown[]) => mockGet(...args)
    }))
  };
});

vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { PegelonlineService } from '../../src/services/pegelonline.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { getUserAgent } from '../../src/utils/version.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const BODY: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/pegelonline/duisburg.json', import.meta.url), 'utf8')
);
const LAT = 51.43;
const LON = 6.77;
const WARN_MESSAGE = 'PEGELONLINE request failed';
const SERVICE = 'PEGELONLINE';
const OPERATION = 'getStationsNear';
const CACHE_KEY = 'pegelonline:stations:51.43:6.77';
const TIMEOUT_TEXT = 'PEGELONLINE request timed out';
const UNUSABLE_TEXT = 'PEGELONLINE returned an unusable response';

function call(service: PegelonlineService): Promise<unknown> {
  return service.getStationsNear(LAT, LON);
}

function axiosErr(props: { code?: string; status?: number }) {
  return Object.assign(new Error('boom https://example.invalid/x?lat=1'), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
}

describe('PegelonlineService reader lock', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let setSpy: ReturnType<typeof vi.spyOn>;
  const savedEnabled = CacheConfig.enabled;

  beforeEach(() => {
    mockGet.mockReset();
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    setSpy = vi.spyOn(Cache.prototype, 'set');
    (CacheConfig as { enabled: boolean }).enabled = true;
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const failures: Array<[string, () => Promise<unknown>, number | undefined, string | undefined]> = [
    ['a 503', () => Promise.reject(axiosErr({ status: 503 })), 503, undefined],
    ['ECONNREFUSED', () => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })), undefined, 'ECONNREFUSED'],
    ['an unusable 200', () => Promise.resolve({ data: '', status: 200 }), 200, 'UNUSABLE_BODY']
  ];

  for (const [name, answer, status, code] of failures) {
    it(`pins the whole warn call and writes no cache entry for ${name}`, async () => {
      mockGet.mockImplementation(answer);
      const error = await call(new PegelonlineService()).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(wasLogged(error)).toBe(true);
      if (name === 'a 503') expect((error as Error).message).toBe('PEGELONLINE server error (status 503)');
      if (name === 'ECONNREFUSED') expect((error as Error).message).toBe('Unable to connect to the PEGELONLINE service');
      if (name === 'an unusable 200') expect((error as Error).message).toBe(UNUSABLE_TEXT);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const args = warnSpy.mock.calls[0] as [string, Record<string, unknown>];
      expect(args).toEqual([WARN_MESSAGE, { service: SERVICE, operation: OPERATION, status, code }]);
      expect(Object.keys(args[1]).sort()).toEqual(['code', 'operation', 'service', 'status']);
      expect(setSpy).not.toHaveBeenCalled();
    });
  }

  it('writes one cache entry: the literal key, a 600000 ms TTL, the resolved rows', async () => {
    mockGet.mockImplementation(() => Promise.resolve({ data: BODY, status: 200 }));
    const rows = await call(new PegelonlineService());
    expect(Array.isArray(rows)).toBe(true);
    expect((rows as unknown[]).length).toBe(14);
    expect(setSpy).toHaveBeenCalledTimes(1);
    const [key, value, ttl] = setSpy.mock.calls[0] as [string, unknown, number];
    expect(key).toBe(CACHE_KEY);
    expect(ttl).toBe(600000);
    expect(value).toEqual(rows);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('pins the client config and sends params only on the get', async () => {
    mockCreate.mockClear();
    mockGet.mockImplementation(() => Promise.resolve({ data: BODY, status: 200 }));
    const service = new PegelonlineService();
    const config = mockCreate.mock.calls[0]?.[0] as { headers: Record<string, string> };
    expect(config.headers.Accept).toBe('application/json');
    expect(config.headers['User-Agent']).toBe(getUserAgent());
    expect(Object.keys(config.headers).sort()).toEqual(['Accept', 'User-Agent']);
    await call(service);
    const getArgs = mockGet.mock.calls[0] as [string, Record<string, unknown>];
    expect(Object.keys(getArgs[1])).toEqual(['params']);
  });

  it('a spent budget answers as the request timeout, sends nothing, warns once ECONNABORTED, marks logged (G249)', async () => {
    const error = await runWithToolBudget(0, () => call(new PegelonlineService())).catch((e: unknown) => e);
    expect((error as Error).message).toBe(TIMEOUT_TEXT);
    expect(wasLogged(error)).toBe(true);
    expect(mockGet).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]).toEqual([
      WARN_MESSAGE,
      { service: SERVICE, operation: OPERATION, status: undefined, code: 'ECONNABORTED' }
    ]);
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('a budget that ends while the pull is in flight answers the same way; the joiner still gets rows', async () => {
    let release!: (v: { data: unknown; status: number }) => void;
    mockGet.mockReturnValue(new Promise(res => { release = res; }));
    const service = new PegelonlineService(); // before fake timers (G133)
    vi.useFakeTimers();
    const clock = { now: () => Date.now() };
    const first = runWithToolBudget(1_000, () => call(service), clock).then(
      v => ({ v }),
      (e: unknown) => ({ e })
    );
    const second = runWithToolBudget(55_000, () => call(service), clock);
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await first;
    expect('e' in result).toBe(true);
    const err = (result as { e: Error }).e;
    expect(err.message).toBe(TIMEOUT_TEXT);
    expect(wasLogged(err)).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]).toEqual([
      WARN_MESSAGE,
      { service: SERVICE, operation: OPERATION, status: undefined, code: 'ECONNABORTED' }
    ]);
    release({ data: BODY, status: 200 });
    const rows = await second;
    expect((rows as unknown[]).length).toBe(14);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
