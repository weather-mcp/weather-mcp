import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { CpcService } from '../../src/services/cpc.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { CacheConfig } from '../../src/config/cache.js';
import { CPC_MAX_RESPONSE_BYTES } from '../../src/utils/ensoStatus.js';

const PAGE = '<html><body>ENSO Alert System Status: Not Active</body></html>';
const PATH = '/products/analysis_monitoring/enso_advisory/ensodisc.shtml';

function axiosErr(code: string | undefined, opts: { status?: number; message?: string } = {}) {
  return Object.assign(
    new Error(opts.message ?? 'https://www.cpc.ncep.noaa.gov/secret axios text'),
    {
      code,
      response: opts.status === undefined ? undefined : { status: opts.status, data: 'body-text' }
    }
  );
}

interface Harness {
  service: CpcService;
  calls: InternalAxiosRequestConfig[];
  setNext(fn: () => Promise<{ data: unknown }>): void;
}

function harness(next: () => Promise<{ data: unknown }>): Harness {
  const calls: InternalAxiosRequestConfig[] = [];
  let current = next;
  const adapter: AxiosAdapter = async (config) => {
    calls.push(config);
    const r = await current();
    return { data: r.data, status: 200, statusText: 'OK', headers: {}, config };
  };
  const service = new CpcService();
  // The stub replaces the deadline wrapper; the wrapper has its own tests.
  (service as unknown as { client: { defaults: { adapter: AxiosAdapter } } }).client.defaults.adapter = adapter;
  return { service, calls, setNext: (fn) => { current = fn; } };
}

const ok = (...args: [unknown?]) => () => Promise.resolve({ data: args.length ? args[0] : PAGE });

function cacheSize(s: CpcService): number {
  return (s as unknown as { cache: { getStats(): { size: number } } }).cache.getStats().size;
}
function inFlightSize(s: CpcService): number {
  return (s as unknown as { inFlight: Map<string, unknown> }).inFlight.size;
}
function warnArgs(): string {
  return JSON.stringify((logger.warn as unknown as { mock: { calls: unknown[] } }).mock.calls);
}

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('CpcService', () => {
  it('requests the ENSO page path with the documented config', async () => {
    const h = harness(ok());
    await expect(h.service.getEnsoDiscussionPage()).resolves.toBe(PAGE);
    expect(h.calls).toHaveLength(1);
    const c = h.calls[0];
    expect(c.baseURL).toBe('https://www.cpc.ncep.noaa.gov');
    expect(c.url).toBe(PATH);
    expect(c.responseType).toBe('text');
    expect(c.maxRedirects).toBe(0);
    expect(c.maxContentLength).toBe(CPC_MAX_RESPONSE_BYTES);
    expect(c.headers.get('Accept')).toBe('text/html, */*;q=0.5');
    expect(String(c.headers.get('User-Agent'))).toMatch(/^weather-mcp\/[\d.]+$/);
  });

  it('caches the raw text; a second call makes no request', async () => {
    const h = harness(ok());
    const a = await h.service.getEnsoDiscussionPage();
    const b = await h.service.getEnsoDiscussionPage();
    expect(b).toBe(a);
    expect(h.calls).toHaveLength(1);
  });

  it('shares one request between two concurrent cold calls', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const h = harness(async () => { await gate; return { data: PAGE }; });
    const p1 = h.service.getEnsoDiscussionPage();
    const p2 = h.service.getEnsoDiscussionPage();
    release();
    await expect(Promise.all([p1, p2])).resolves.toEqual([PAGE, PAGE]);
    expect(h.calls).toHaveLength(1);
    expect(inFlightSize(h.service)).toBe(0);
  });

  it('does not cache a rejected pull, leaves no in-flight entry, and the next call requests', async () => {
    const h = harness(() => Promise.reject(axiosErr('ECONNREFUSED')));
    await expect(h.service.getEnsoDiscussionPage()).rejects.toThrow();
    expect(cacheSize(h.service)).toBe(0);
    expect(inFlightSize(h.service)).toBe(0);
    h.setNext(ok());
    await expect(h.service.getEnsoDiscussionPage()).resolves.toBe(PAGE);
    expect(h.calls).toHaveLength(2);
  });

  it.each([
    ['oversize', axiosErr('ERR_BAD_RESPONSE', { message: 'maxContentLength size of 1 exceeded' }), 'CPC ENSO page response too large'],
    ['oversize with a status', axiosErr('ERR_BAD_RESPONSE', { status: 200, message: 'maxContentLength size of 1 exceeded' }), 'CPC ENSO page response too large'],
    ['3xx', axiosErr('ERR_BAD_REQUEST', { status: 302 }), 'CPC ENSO page redirected'],
    ['404', axiosErr('ERR_BAD_REQUEST', { status: 404 }), 'CPC ENSO page returned status 404'],
    ['503', axiosErr('ERR_BAD_RESPONSE', { status: 503 }), 'CPC ENSO page returned status 503'],
    ['ECONNABORTED', axiosErr('ECONNABORTED'), 'CPC ENSO page request timed out'],
    ['ETIMEDOUT', axiosErr('ETIMEDOUT'), 'CPC ENSO page request timed out'],
    ['ECONNREFUSED', axiosErr('ECONNREFUSED'), 'Unable to connect to the CPC'],
    ['ENOTFOUND', axiosErr('ENOTFOUND'), 'Unable to connect to the CPC'],
    ['unknown', axiosErr('EWHATEVER'), 'CPC ENSO page unreachable']
  ])('maps %s to a fixed text, one request, one warn, logged mark, no leak', async (_n, err, text) => {
    const h = harness(() => Promise.reject(err));
    const failure = await h.service.getEnsoDiscussionPage().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(text);
    expect(wasLogged(failure)).toBe(true);
    expect(h.calls).toHaveLength(1);
    expect(cacheSize(h.service)).toBe(0);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const logged = warnArgs();
    expect(logged).not.toContain('cpc.ncep');
    expect(logged).not.toContain('http');
    expect(logged).not.toContain('axios text');
    expect(logged).not.toContain('body-text');
  });

  it('logs status and code only', async () => {
    const h = harness(() => Promise.reject(axiosErr('ERR_BAD_RESPONSE', { status: 503 })));
    await expect(h.service.getEnsoDiscussionPage()).rejects.toThrow();
    expect(logger.warn).toHaveBeenCalledWith('CPC ENSO page request failed', {
      service: 'CPC',
      status: 503,
      code: 'ERR_BAD_RESPONSE'
    });
  });

  it.each([[''], [null], [undefined], [{}]])('refuses an empty or non-string 200 body (%j) and caches nothing', async (body) => {
    const h = harness(ok(body));
    const failure = await h.service.getEnsoDiscussionPage().catch((e: unknown) => e);
    expect((failure as Error).message).toBe('CPC ENSO page was empty');
    expect(wasLogged(failure)).toBe(true);
    expect(cacheSize(h.service)).toBe(0);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    h.setNext(ok());
    await expect(h.service.getEnsoDiscussionPage()).resolves.toBe(PAGE);
    expect(h.calls).toHaveLength(2);
  });

  it('makes every call a request when the cache is disabled, and writes nothing', async () => {
    const spy = vi.spyOn(CacheConfig, 'enabled', 'get').mockReturnValue(false);
    try {
      const h = harness(ok());
      await h.service.getEnsoDiscussionPage();
      await h.service.getEnsoDiscussionPage();
      expect(h.calls).toHaveLength(2);
      expect(cacheSize(h.service)).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});
