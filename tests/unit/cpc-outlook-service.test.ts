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

type Next = (config: InternalAxiosRequestConfig) => Promise<{ data: unknown }>;

interface Harness {
  service: CpcOutlookService;
  calls: InternalAxiosRequestConfig[];
  setNext(fn: Next): void;
}

function harness(next: Next): Harness {
  const calls: InternalAxiosRequestConfig[] = [];
  let current = next;
  const adapter: AxiosAdapter = async (config) => {
    calls.push(config);
    const r = await current(config);
    return { data: r.data, status: 200, statusText: 'OK', headers: {}, config };
  };
  const service = new CpcOutlookService();
  (service as unknown as { client: { defaults: { adapter: AxiosAdapter } } }).client.defaults.adapter = adapter;
  return { service, calls, setNext: (fn) => { current = fn; } };
}

const ok = (body: unknown = BODY): Next => () => Promise.resolve({ data: body });

const PATH_6_10_T = `${BASE}/cpc_6_10_day_outlk/MapServer/0/query`;

/** `answer` for the 6-10 day temperature layer only; the other three answer BODY. */
const only610T = (answer: Next): Next => (config) =>
  config.url === PATH_6_10_T ? answer(config) : Promise.resolve({ data: BODY });

type Entry = Awaited<ReturnType<CpcOutlookService['getOutlook']>>[number];

function entry(results: readonly Entry[], window: string, variable: string): Entry {
  const found = results.find((r) => r.window === window && r.variable === variable);
  if (found === undefined) throw new Error(`no ${window} ${variable} entry`);
  return found;
}

/** The error of the 6-10 day temperature entry; throws when that layer did not fail. */
function error610T(results: readonly Entry[]): unknown {
  const e = entry(results, '6-10', 'temperature');
  if (!('error' in e)) throw new Error('6-10 temperature did not fail');
  return e.error;
}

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
    await h.service.getOutlook(40.71, -74.01);
    const c = h.calls[0];
    expect(c.baseURL).toBe('https://mapservices.weather.noaa.gov');
    expect(c.maxRedirects).toBe(0);
    expect(c.maxContentLength).toBe(65536);
    expect(c.headers.get('Accept')).toBe('application/json');
    expect(String(c.headers.get('User-Agent'))).toMatch(/^weather-mcp\/[\d.]+$/);
  });

  it('one point makes four requests, in window then variable order', async () => {
    const h = harness(ok());
    await h.service.getOutlook(40.7128, -74.006);
    expect(h.calls.map((c) => c.url)).toEqual([
      `${BASE}/cpc_6_10_day_outlk/MapServer/0/query`,
      `${BASE}/cpc_6_10_day_outlk/MapServer/1/query`,
      `${BASE}/cpc_8_14_day_outlk/MapServer/0/query`,
      `${BASE}/cpc_8_14_day_outlk/MapServer/1/query`
    ]);
  });

  it.each([
    ['6-10', 'temperature', 'cpc_6_10_day_outlk', 0],
    ['6-10', 'precipitation', 'cpc_6_10_day_outlk', 1],
    ['8-14', 'temperature', 'cpc_8_14_day_outlk', 0],
    ['8-14', 'precipitation', 'cpc_8_14_day_outlk', 1]
  ] as const)('%s %s: path and params, 2 dp, 5 s cap', async (_w, _v, svc, layer) => {
    const h = harness(ok());
    await h.service.getOutlook(40.7128, -74.006);
    const matching = h.calls.filter((c) => c.url === `${BASE}/${svc}/MapServer/${layer}/query`);
    expect(matching).toHaveLength(1);
    const c = matching[0];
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

  it('returns the four parsed layers, by window and variable', async () => {
    const h = harness(ok());
    const results = await h.service.getOutlook(40, -100);
    expect(results.map((r) => [r.window, r.variable])).toEqual([
      ['6-10', 'temperature'],
      ['6-10', 'precipitation'],
      ['8-14', 'temperature'],
      ['8-14', 'precipitation']
    ]);
    expect(entry(results, '6-10', 'temperature')).toEqual({
      window: '6-10',
      variable: 'temperature',
      layer: {
        kind: 'category',
        cat: 'Above',
        prob: 50,
        startMs: 1796860800000,
        endMs: 1797292800000,
        issuedMs: 1796342400000
      }
    });
  });
});

describe('CpcOutlookService cache and single flight (one entry per point, codex-B1)', () => {
  it('a second call at the same point makes no request', async () => {
    const h = harness(ok());
    await h.service.getOutlook(40, -100);
    await h.service.getOutlook(40, -100);
    expect(h.calls).toHaveLength(4);
    expect(cacheSize(h.service)).toBe(1);
  });

  it('caches an honest empty answer with the rest of the point', async () => {
    const h = harness(ok({ features: [] }));
    const results = await h.service.getOutlook(40, -100);
    expect(entry(results, '6-10', 'temperature')).toEqual({ window: '6-10', variable: 'temperature', layer: { kind: 'empty' } });
    await h.service.getOutlook(40, -100);
    expect(h.calls).toHaveLength(4);
  });

  it('points equal at 2 dp share a key; different at 2 dp do not', async () => {
    const h = harness(ok());
    await h.service.getOutlook(40.001, -100.004);
    await h.service.getOutlook(39.999, -99.996);
    expect(h.calls).toHaveLength(4);
    await h.service.getOutlook(40.02, -100);
    expect(h.calls).toHaveLength(8);
  });

  it('two concurrent cold calls make four requests and leave no in-flight entry', async () => {
    const releases: ((v: { data: unknown }) => void)[] = [];
    const h = harness(() => new Promise((res) => { releases.push(res); }));
    const a = h.service.getOutlook(40, -100);
    const b = h.service.getOutlook(40, -100);
    await vi.waitFor(() => expect(h.calls).toHaveLength(4));
    for (const release of releases) release({ data: BODY });
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toEqual(rb);
    expect(h.calls).toHaveLength(4);
    expect(inFlightSize(h.service)).toBe(0);
  });

  it('CACHE_ENABLED=false writes nothing and re-requests', async () => {
    const prior = CacheConfig.enabled;
    (CacheConfig as { enabled: boolean }).enabled = false;
    try {
      const h = harness(ok());
      await h.service.getOutlook(40, -100);
      await h.service.getOutlook(40, -100);
      expect(h.calls).toHaveLength(8);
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
      await h.service.getOutlook(40, -100);
      vi.setSystemTime(new Date('2026-12-05T14:59:00Z'));
      await h.service.getOutlook(40, -100);
      expect(h.calls).toHaveLength(4);
      vi.setSystemTime(new Date('2026-12-05T15:01:00Z'));
      await h.service.getOutlook(40, -100);
      expect(h.calls).toHaveLength(8);
    } finally {
      vi.useRealTimers();
    }
  });

  it('one failed layer: the pull returns its outcomes uncached, and the next call asks for all four again', async () => {
    const h = harness(only610T(() => Promise.reject(axiosErr('ECONNRESET'))));
    const first = await h.service.getOutlook(40, -100);
    expect((error610T(first) as Error).message).toBe('Unable to connect to the CPC outlook service');
    expect(entry(first, '6-10', 'precipitation')).toMatchObject({ layer: { kind: 'category' } });
    expect(entry(first, '8-14', 'temperature')).toMatchObject({ layer: { kind: 'category' } });
    expect(entry(first, '8-14', 'precipitation')).toMatchObject({ layer: { kind: 'category' } });
    expect(cacheSize(h.service)).toBe(0);
    expect(inFlightSize(h.service)).toBe(0);
    h.setNext(ok());
    const second = await h.service.getOutlook(40, -100);
    expect(h.calls).toHaveLength(8);
    expect(second.every((r) => 'layer' in r)).toBe(true);
    expect(cacheSize(h.service)).toBe(1);
  });

  it('one unusable layer beside three empties: nothing cached (the empties are not kept)', async () => {
    const h = harness((config) =>
      Promise.resolve({ data: config.url === PATH_6_10_T ? { error: { code: 400 } } : { features: [] } })
    );
    await h.service.getOutlook(40, -100);
    expect(cacheSize(h.service)).toBe(0);
    await h.service.getOutlook(40, -100);
    expect(h.calls).toHaveLength(8);
  });
});

describe('CpcOutlookService failures', () => {
  it.each([
    ['error body', { error: { code: 400, message: 'Unable to complete operation.' } }],
    ['no features', { foo: 1 }],
    ['non-object', 'html page'],
    ['non-empty, none usable', { features: [{ attributes: { cat: 'Weird', prob: 50 } }] }],
    ['transfer limit exceeded, empty', { features: [], exceededTransferLimit: true }],
    ['transfer limit exceeded, non-empty', { features: [FEATURE], exceededTransferLimit: true }]
  ])('%s fails that layer, marks it logged and caches nothing', async (_n, body) => {
    const h = harness(only610T(() => Promise.resolve({ data: body })));
    const results = await h.service.getOutlook(40, -100);
    const caught = error610T(results);
    expect(caught).toBeInstanceOf(Error);
    expect(wasLogged(caught)).toBe(true);
    expect(cacheSize(h.service)).toBe(0);
    expect(inFlightSize(h.service)).toBe(0);
    await h.service.getOutlook(40, -100);
    expect(h.calls).toHaveLength(8);
  });

  it('a parse failure warns once with the unusable shape', async () => {
    const h = harness((config) =>
      Promise.resolve({
        data: config.url === `${BASE}/cpc_8_14_day_outlk/MapServer/1/query` ? { error: { code: 400 } } : BODY
      })
    );
    await h.service.getOutlook(40.5, -100.5);
    const unusable = warnCalls().filter((c) => c[0] === 'CPC outlook response unusable');
    expect(unusable).toEqual([[
      'CPC outlook response unusable',
      { service: 'CPC', window: '8-14', variable: 'precipitation', errorClass: 'Error' }
    ]]);
    expect(warnCalls()).toHaveLength(1);
  });

  it('a parse failure warns once across two concurrent waiters', async () => {
    const releases: ((v: { data: unknown }) => void)[] = [];
    const h = harness(only610T(() => new Promise((res) => { releases.push(res); })));
    const a = h.service.getOutlook(40, -100);
    const b = h.service.getOutlook(40, -100);
    await vi.waitFor(() => expect(h.calls).toHaveLength(4));
    for (const release of releases) release({ data: { error: { code: 400 } } });
    const [ra, rb] = await Promise.all([a, b]);
    expect(error610T(ra)).toBeInstanceOf(Error);
    expect(error610T(rb)).toBe(error610T(ra));
    expect(h.calls).toHaveLength(4);
    expect(warnCalls().filter((c) => c[0] === 'CPC outlook response unusable')).toHaveLength(1);
    expect(warnCalls()).toHaveLength(1);
  });

  it('an empty body (G111) fails that layer with the fixed text and caches nothing', async () => {
    for (const empty of ['', null, undefined]) {
      const h = harness(only610T(() => Promise.resolve({ data: empty })));
      const results = await h.service.getOutlook(40, -100);
      expect((error610T(results) as Error).message).toBe('Empty CPC outlook response');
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
    [axiosErr(undefined), 'CPC outlook request failed unexpectedly'],
    [axiosErr('ERR_BAD_OPTION'), 'CPC outlook request failed unexpectedly']
  ])('maps a request failure to fixed text, once, never retried (%#)', async (err, text) => {
    const h = harness(only610T(() => Promise.reject(err)));
    const results = await h.service.getOutlook(40, -100);
    const caught = error610T(results);
    expect((caught as Error).message).toBe(text);
    expect(wasLogged(caught)).toBe(true);
    expect(h.calls.filter((c) => c.url === PATH_6_10_T)).toHaveLength(1);
    expect(h.calls).toHaveLength(4);
    expect(cacheSize(h.service)).toBe(0);
    expect(JSON.stringify(warnCalls())).not.toContain('secret');
    expect(warnCalls().filter((c) => c[0] === 'CPC outlook request failed')).toHaveLength(1);
  });

  it('a failure then a success: the failure is not remembered', async () => {
    const h = harness(only610T(() => Promise.reject(axiosErr('ECONNABORTED'))));
    await h.service.getOutlook(40, -100);
    h.setNext(ok());
    const results = await h.service.getOutlook(40, -100);
    expect(entry(results, '6-10', 'temperature')).toMatchObject({ layer: { kind: 'category' } });
  });

  it('no warn carries a coordinate', async () => {
    const h = harness(only610T(() => Promise.reject(axiosErr('ECONNABORTED'))));
    await h.service.getOutlook(40.1234, -100.5678);
    h.setNext(ok({ error: {} }));
    await h.service.getOutlook(40.1234, -100.5678);
    const logged = JSON.stringify(warnCalls());
    expect(warnCalls().length).toBeGreaterThan(0);
    expect(logged).not.toContain('40.12');
    expect(logged).not.toContain('100.56');
    expect(logged).not.toContain('40.1234');
  });
});
