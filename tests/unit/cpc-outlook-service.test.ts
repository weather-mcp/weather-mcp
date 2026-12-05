import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { CpcOutlookService } from '../../src/services/cpcOutlook.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { CacheConfig } from '../../src/config/cache.js';
import {
  CPC_OUTLOOK_MAX_RESPONSE_BYTES,
  CPC_OUTLOOK_REQUEST_TIMEOUT_MS
} from '../../src/utils/cpcOutlook.js';

const FEATURE = {
  attributes: {
    fcst_date: 1796342400000,
    start_date: 1796860800000,
    end_date: 1797292800000,
    prob: 50,
    cat: 'Above'
  }
};
const BODY = { features: [FEATURE] };
const BASE = '/vector/rest/services/outlooks';

function axiosErr(code: string | undefined, opts: { status?: number; message?: string } = {}) {
  return Object.assign(
    new Error(opts.message ?? 'https://mapservices.weather.noaa.gov/secret axios text'),
    {
      code,
      response: opts.status === undefined ? undefined : { status: opts.status, data: 'body-text' }
    }
  );
}

interface Harness {
  service: CpcOutlookService;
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
  const service = new CpcOutlookService();
  (service as unknown as { client: { defaults: { adapter: AxiosAdapter } } }).client.defaults.adapter = adapter;
  return { service, calls, setNext: (fn) => { current = fn; } };
}

const ok = (body: unknown = BODY) => () => Promise.resolve({ data: body });

function cacheSize(s: CpcOutlookService): number {
  return (s as unknown as { cache: { getStats(): { size: number } } }).cache.getStats().size;
}
function inFlightSize(s: CpcOutlookService): number {
  return (s as unknown as { inFlight: Map<string, unknown> }).inFlight.size;
}
function warnCalls(): unknown[][] {
  return (logger.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
}

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('CpcOutlookService request', () => {
  it('constants are the literal values the design settled', () => {
    expect(CPC_OUTLOOK_REQUEST_TIMEOUT_MS).toBe(5000);
    expect(CPC_OUTLOOK_MAX_RESPONSE_BYTES).toBe(65536);
  });

  it('client config: host, headers, no redirects, size cap', async () => {
    const h = harness(ok());
    await h.service.getOutlookLayer('6-10', 'temperature', 40.71, -74.01);
    const c = h.calls[0];
    expect(c.baseURL).toBe('https://mapservices.weather.noaa.gov');
    expect(c.maxRedirects).toBe(0);
    expect(c.maxContentLength).toBe(65536);
    expect(c.headers.get('Accept')).toBe('application/json');
    expect(String(c.headers.get('User-Agent'))).toMatch(/^weather-mcp\/[\d.]+$/);
  });

  it.each([
    ['6-10', 'temperature', 'cpc_6_10_day_outlk', 0],
    ['6-10', 'precipitation', 'cpc_6_10_day_outlk', 1],
    ['8-14', 'temperature', 'cpc_8_14_day_outlk', 0],
    ['8-14', 'precipitation', 'cpc_8_14_day_outlk', 1]
  ] as const)('%s %s: path and params, 2 dp, 5 s cap', async (w, v, svc, layer) => {
    const h = harness(ok());
    await h.service.getOutlookLayer(w, v, 40.7128, -74.006);
    expect(h.calls).toHaveLength(1);
    const c = h.calls[0];
    expect(c.url).toBe(`${BASE}/${svc}/MapServer/${layer}/query`);
    expect(c.timeout).toBe(5000);
    expect(c.params).toEqual({
      geometry: '-74.01,40.71',
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: 'fcst_date,start_date,end_date,prob,cat',
      returnGeometry: 'false',
      f: 'json'
    });
  });

  it('returns the parsed layer', async () => {
    const h = harness(ok());
    await expect(h.service.getOutlookLayer('6-10', 'temperature', 40, -100)).resolves.toEqual({
      kind: 'category',
      cat: 'Above',
      prob: 50,
      startMs: 1796860800000,
      endMs: 1797292800000,
      issuedMs: 1796342400000
    });
  });
});

describe('CpcOutlookService cache and single flight', () => {
  it('a second call with the same key makes no request', async () => {
    const h = harness(ok());
    await h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
    await h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
    expect(h.calls).toHaveLength(1);
  });

  it('caches an honest empty answer', async () => {
    const h = harness(ok({ features: [] }));
    await expect(h.service.getOutlookLayer('6-10', 'temperature', 40, -100)).resolves.toEqual({ kind: 'empty' });
    await h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
    expect(h.calls).toHaveLength(1);
  });

  it('points equal at 2 dp share a key; different at 2 dp do not', async () => {
    const h = harness(ok());
    await h.service.getOutlookLayer('6-10', 'temperature', 40.001, -100.004);
    await h.service.getOutlookLayer('6-10', 'temperature', 39.999, -99.996);
    expect(h.calls).toHaveLength(1);
    await h.service.getOutlookLayer('6-10', 'temperature', 40.02, -100);
    expect(h.calls).toHaveLength(2);
  });

  it('a different window or variable never shares a key', async () => {
    const h = harness(ok());
    await h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
    await h.service.getOutlookLayer('8-14', 'temperature', 40, -100);
    await h.service.getOutlookLayer('6-10', 'precipitation', 40, -100);
    await h.service.getOutlookLayer('8-14', 'precipitation', 40, -100);
    expect(h.calls).toHaveLength(4);
  });

  it('two concurrent cold calls make one request and leave no in-flight entry', async () => {
    let release: (v: { data: unknown }) => void = () => undefined;
    const h = harness(() => new Promise((res) => { release = res; }));
    const a = h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
    const b = h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    release({ data: BODY });
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toEqual(rb);
    expect(h.calls).toHaveLength(1);
    expect(inFlightSize(h.service)).toBe(0);
  });

  it('CACHE_ENABLED=false writes nothing and re-requests', async () => {
    const prior = CacheConfig.enabled;
    (CacheConfig as { enabled: boolean }).enabled = false;
    try {
      const h = harness(ok());
      await h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
      await h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
      expect(h.calls).toHaveLength(2);
      expect(cacheSize(h.service)).toBe(0);
    } finally {
      (CacheConfig as { enabled: boolean }).enabled = prior;
    }
  });

  it('an entry expires after 3 hours, not before', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
      const h = harness(ok());
      await h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
      vi.setSystemTime(new Date('2026-12-05T14:59:00Z'));
      await h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
      expect(h.calls).toHaveLength(1);
      vi.setSystemTime(new Date('2026-12-05T15:01:00Z'));
      await h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
      expect(h.calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('CpcOutlookService failures', () => {
  it.each([
    ['error body', { error: { code: 400, message: 'Unable to complete operation.' } }],
    ['no features', { foo: 1 }],
    ['non-object', 'html page'],
    ['non-empty, none usable', { features: [{ attributes: { cat: 'Weird', prob: 50 } }] }]
  ])('%s throws, marks logged and caches nothing', async (_n, body) => {
    const h = harness(ok(body));
    let caught: unknown;
    await h.service.getOutlookLayer('6-10', 'temperature', 40, -100).catch((e) => { caught = e; });
    expect(caught).toBeInstanceOf(Error);
    expect(wasLogged(caught)).toBe(true);
    expect(cacheSize(h.service)).toBe(0);
    expect(inFlightSize(h.service)).toBe(0);
    await h.service.getOutlookLayer('6-10', 'temperature', 40, -100).catch(() => undefined);
    expect(h.calls).toHaveLength(2);
  });

  it('a parse failure warns once with the unusable shape', async () => {
    const h = harness(ok({ error: { code: 400 } }));
    await h.service.getOutlookLayer('8-14', 'precipitation', 40.5, -100.5).catch(() => undefined);
    const unusable = warnCalls().filter((c) => c[0] === 'CPC outlook response unusable');
    expect(unusable).toEqual([[
      'CPC outlook response unusable',
      { service: 'CPC', window: '8-14', variable: 'precipitation', errorClass: 'Error' }
    ]]);
    expect(warnCalls()).toHaveLength(1);
  });

  it('a parse failure warns once across two concurrent waiters', async () => {
    let release: (v: { data: unknown }) => void = () => undefined;
    const h = harness(() => new Promise((res) => { release = res; }));
    const a = h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
    const b = h.service.getOutlookLayer('6-10', 'temperature', 40, -100);
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    release({ data: { error: { code: 400 } } });
    const results = await Promise.allSettled([a, b]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(h.calls).toHaveLength(1);
    expect(warnCalls().filter((c) => c[0] === 'CPC outlook response unusable')).toHaveLength(1);
    expect(warnCalls()).toHaveLength(1);
  });

  it('an empty body (G111) throws the fixed text and caches nothing', async () => {
    for (const empty of ['', null, undefined]) {
      const h = harness(() => Promise.resolve({ data: empty }));
      await expect(h.service.getOutlookLayer('6-10', 'temperature', 40, -100)).rejects.toThrow(
        'Empty CPC outlook response'
      );
      expect(cacheSize(h.service)).toBe(0);
    }
  });

  it.each([
    [axiosErr('ERR_BAD_RESPONSE', { message: 'maxContentLength size of 65536 exceeded' }), 'CPC outlook response too large'],
    [axiosErr('ERR_BAD_RESPONSE', { status: 302 }), 'CPC outlook redirected'],
    [axiosErr('ERR_BAD_REQUEST', { status: 404 }), 'CPC outlook returned status 404'],
    [axiosErr('ERR_BAD_RESPONSE', { status: 500 }), 'CPC outlook returned status 500'],
    [axiosErr('ECONNABORTED'), 'CPC outlook request timed out'],
    [axiosErr('ETIMEDOUT'), 'CPC outlook request timed out'],
    [axiosErr('ECONNREFUSED'), 'Unable to connect to the CPC outlook service'],
    [axiosErr(undefined), 'CPC outlook unreachable']
  ])('maps a request failure to fixed text, once, never retried (%#)', async (err, text) => {
    const h = harness(() => Promise.reject(err));
    let caught: unknown;
    await h.service.getOutlookLayer('6-10', 'temperature', 40, -100).catch((e) => { caught = e; });
    expect((caught as Error).message).toBe(text);
    expect(wasLogged(caught)).toBe(true);
    expect(h.calls).toHaveLength(1);
    expect(cacheSize(h.service)).toBe(0);
    expect(JSON.stringify(warnCalls())).not.toContain('secret');
    expect(warnCalls().filter((c) => c[0] === 'CPC outlook request failed')).toHaveLength(1);
  });

  it('a failure then a success: the failure is not remembered', async () => {
    const h = harness(() => Promise.reject(axiosErr('ECONNABORTED')));
    await h.service.getOutlookLayer('6-10', 'temperature', 40, -100).catch(() => undefined);
    h.setNext(ok());
    await expect(h.service.getOutlookLayer('6-10', 'temperature', 40, -100)).resolves.toMatchObject({ kind: 'category' });
  });

  it('no warn carries a coordinate', async () => {
    const h = harness(() => Promise.reject(axiosErr('ECONNABORTED')));
    await h.service.getOutlookLayer('6-10', 'temperature', 40.1234, -100.5678).catch(() => undefined);
    h.setNext(ok({ error: {} }));
    await h.service.getOutlookLayer('8-14', 'temperature', 40.1234, -100.5678).catch(() => undefined);
    const logged = JSON.stringify(warnCalls());
    expect(logged).not.toContain('40.12');
    expect(logged).not.toContain('100.56');
    expect(logged).not.toContain('40.1234');
  });
});
