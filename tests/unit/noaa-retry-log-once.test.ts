/**
 * One NOAA log line per retried request, not per attempt (plan-noaa-retry-log-once T1). The real
 * handleError runs through the captured interceptor (G70); sleeps are walked with fake timers.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

const { mockGet, handlers } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  handlers: [] as Array<(e: unknown) => unknown>
}));

// `get` rejections run through the captured response-interceptor rejected handler, so the real
// handleError builds the error the caller sees.
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      create: vi.fn(() => {
        let rejected: ((e: unknown) => unknown) | undefined;
        return {
          get: async (...args: unknown[]) => {
            try {
              return await mockGet(...args);
            } catch (e) {
              if (rejected !== undefined) return rejected(e);
              throw e;
            }
          },
          interceptors: {
            response: {
              use: (_ok: unknown, bad: (e: unknown) => unknown) => {
                rejected = bad;
                handlers.push(bad);
              }
            }
          }
        };
      })
    }
  };
});

import { NOAAService } from '../../src/services/noaa.js';
import { logger } from '../../src/utils/logger.js';
import { CacheConfig } from '../../src/config/cache.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

function httpError(status: number, data: unknown = { detail: 'detail text' }): AxiosError {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  const response = { status, statusText: '', headers: {}, config, data } as AxiosResponse;
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response);
}

function handle(svc: NOAAService, e: AxiosError): Promise<never> {
  return (svc as unknown as { handleError: (e: AxiosError) => Promise<never> }).handleError(e);
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

let warnSpy: MockInstance<typeof logger.warn>;
let errorSpy: MockInstance<typeof logger.error>;
const cacheWas = CacheConfig.enabled;

beforeEach(() => {
  mockGet.mockReset();
  handlers.length = 0;
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  vi.spyOn(Math, 'random').mockReturnValue(0);
  (CacheConfig as { enabled: boolean }).enabled = false;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
});

const POINTS = { properties: { cwa: 'BOU', gridX: 1, gridY: 2 } };

function answers(...seq: Array<number | 'ok'>): void {
  for (const a of seq) {
    if (a === 'ok') mockGet.mockImplementationOnce(() => Promise.resolve({ data: POINTS }));
    else mockGet.mockImplementationOnce(() => Promise.reject(httpError(a)));
  }
}

/** Run a call with fake timers walking every backoff sleep (G133: the service is built first). */
async function settle<T>(run: () => Promise<T>): Promise<{ value?: T; error?: unknown }> {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  const out: { value?: T; error?: unknown } = {};
  const p = run().then((v) => { out.value = v; }, (e: unknown) => { out.error = e; });
  await vi.advanceTimersByTimeAsync(10_000);
  await p;
  return out;
}

function lines(): unknown[][] {
  return [...warnSpy.mock.calls, ...errorSpy.mock.calls];
}

describe('NOAA retry ladder: one log line per request', () => {
  it('1: 429 on every attempt writes one line with attempts: 4, and marks the error', async () => {
    const svc = new NOAAService();
    answers(429, 429, 429, 429);
    const out = await settle(() => svc.getPointData(39.74, -104.99));
    expect(lines()).toHaveLength(1);
    expect(warnSpy.mock.calls[0][0]).toBe('Rate limit exceeded');
    expect(warnSpy.mock.calls[0][1]).toEqual({ service: 'NOAA', securityEvent: true, attempts: 4 });
    expect(wasLogged(out.error)).toBe(true);
  });

  it('2: 429, 429, then 200 writes one recovered line and resolves', async () => {
    const svc = new NOAAService();
    answers(429, 429, 'ok');
    const out = await settle(() => svc.getPointData(39.74, -104.99));
    expect(out.error).toBeUndefined();
    expect(out.value).toEqual(POINTS);
    expect(lines()).toHaveLength(1);
    expect(warnSpy.mock.calls[0][1]).toEqual({ service: 'NOAA', securityEvent: true, attempts: 3, recovered: true });
  });

  it('3: a 400 writes one line with no attempts key, and marks the error', async () => {
    const svc = new NOAAService();
    answers(400);
    const out = await settle(() => svc.getPointData(39.74, -104.99));
    expect(lines()).toHaveLength(1);
    expect(warnSpy.mock.calls[0][0]).toBe('Invalid request parameters');
    expect(warnSpy.mock.calls[0][1]).toEqual({ service: 'NOAA', status: 400, detail: 'detail text', securityEvent: true });
    expect(wasLogged(out.error)).toBe(true);
  });

  it.each([429, 400])('4: a maxRetries 0 call writes the same line a direct handleError writes (%s)', async (status) => {
    const svc = new NOAAService();
    answers(status);
    const out = await settle(() => svc.getAlerts(39.74, -104.99, true, 0));
    expect(lines()).toHaveLength(1);
    const ladderLine = JSON.stringify(warnSpy.mock.calls[0]);
    expect(wasLogged(out.error)).toBe(true);

    warnSpy.mockClear();
    await caught(handle(new NOAAService(), httpError(status)));
    expect(JSON.stringify(warnSpy.mock.calls[0])).toBe(ladderLine);
  });

  it('5: a 429 then 5xx to the end writes the 429 line with attempts and does not mark the 5xx', async () => {
    const svc = new NOAAService();
    answers(429, 503, 503, 503);
    const out = await settle(() => svc.getPointData(39.74, -104.99));
    expect(lines()).toHaveLength(1);
    expect(warnSpy.mock.calls[0][1]).toEqual({ service: 'NOAA', securityEvent: true, attempts: 4 });
    expect(wasLogged(out.error)).toBe(false);
  });

  it('6: 5xx on every attempt writes nothing and marks nothing', async () => {
    const svc = new NOAAService();
    answers(503, 503, 503, 503);
    const out = await settle(() => svc.getPointData(39.74, -104.99));
    expect(lines()).toHaveLength(0);
    expect(wasLogged(out.error)).toBe(false);
  });

  it('7: an NWPS 429 (no ladder) writes its warn before the rejection settles', async () => {
    const svc = new NOAAService();
    mockGet.mockImplementationOnce(() => Promise.reject(httpError(429)));
    let countAtCatch = -1;
    try {
      await svc.getNWPSGauge('ABCD1');
    } catch (e) {
      countAtCatch = warnSpy.mock.calls.length;
      expect(wasLogged(e)).toBe(true);
    }
    expect(countAtCatch).toBe(1);
    expect(warnSpy.mock.calls[0]).toEqual(['Rate limit exceeded', { service: 'NOAA', securityEvent: true }]);
  });

  it('8: two concurrent ladders never share a collector (G20)', async () => {
    const svc = new NOAAService();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    mockGet
      .mockImplementationOnce(() => Promise.reject(httpError(429))) // A, attempt 1
      .mockImplementationOnce(() => Promise.reject(httpError(400))) // B, attempt 1 (A is sleeping)
      .mockImplementationOnce(() => Promise.resolve({ data: POINTS })); // A, attempt 2
    const out: { a?: unknown; b?: unknown } = {};
    const a = svc.getPointData(39.74, -104.99).then((v) => { out.a = v; });
    await vi.advanceTimersByTimeAsync(100);
    const b = svc.getPointData(40.01, -105.27).catch((e: unknown) => { out.b = e; });
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([a, b]);
    expect(lines()).toHaveLength(2);
    const byMessage = new Map(warnSpy.mock.calls.map((c) => [c[0], c[1]]));
    expect(byMessage.get('Rate limit exceeded')).toEqual({ service: 'NOAA', securityEvent: true, attempts: 2, recovered: true });
    expect(byMessage.get('Invalid request parameters')).toEqual({ service: 'NOAA', status: 400, detail: 'detail text', securityEvent: true });
    expect(wasLogged(out.b)).toBe(true);
  });
});
