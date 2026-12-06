import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import {
  SwpcService,
  SWPC_AURORA_MAX_RESPONSE_BYTES,
  SWPC_PRODUCT_MAX_RESPONSE_BYTES,
  SWPC_ALERTS_MAX_RESPONSE_BYTES
} from '../../src/services/swpc.js';
import { SwpcShapeError } from '../../src/utils/spaceWeather.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { CacheConfig } from '../../src/config/cache.js';

// Fixtures: see the capture note at the head of tests/unit/space-weather.test.ts.
const fixture = (n: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8'));
const KP = fixture('swpc-kp-20261130.json');
const SCALES = fixture('swpc-scales-20261130.json');
const OVATION = fixture('swpc-ovation-20261130-trimmed.json');
const ALERTS = fixture('swpc-alerts-20261205.json');

function axiosErr(code: string | undefined, opts: { status?: number; message?: string } = {}) {
  return Object.assign(
    new Error(opts.message ?? 'https://services.swpc.noaa.gov/opaque axios text'),
    {
      code,
      response: opts.status === undefined ? undefined : { status: opts.status, data: 'body-text' }
    }
  );
}

interface Harness {
  service: SwpcService;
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
  const service = new SwpcService();
  // The stub replaces the deadline wrapper; the wrapper has its own tests.
  (service as unknown as { client: { defaults: { adapter: AxiosAdapter } } }).client.defaults.adapter = adapter;
  return { service, calls, setNext: (fn) => { current = fn; } };
}

const ok = (data: unknown) => () => Promise.resolve({ data });
const fail = (e: unknown) => () => Promise.reject(e);

function warnArgs(): string {
  return JSON.stringify((logger.warn as unknown as { mock: { calls: unknown[] } }).mock.calls);
}
function warnCount(): number {
  return (logger.warn as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
}
function internals(s: SwpcService): { inFlight: number; sizes: number[] } {
  const p = s as unknown as {
    inFlight: Map<string, unknown>;
    auroraCache: { getStats(): { size: number } };
    kpCache: { getStats(): { size: number } };
    scalesCache: { getStats(): { size: number } };
    alertsCache: { getStats(): { size: number } };
  };
  return {
    inFlight: p.inFlight.size,
    sizes: [p.auroraCache.getStats().size, p.kpCache.getStats().size, p.scalesCache.getStats().size, p.alertsCache.getStats().size]
  };
}

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('SwpcService requests', () => {
  it('requests each file at its exact path with no params and no coordinate', async () => {
    const h = harness(ok(OVATION));
    const grid = await h.service.getAuroraGrid();
    expect(grid.cells).toHaveLength(65_160);
    h.setNext(ok(KP));
    expect((await h.service.getKpRows()).length).toBe(81);
    h.setNext(ok(SCALES));
    expect((await h.service.getScales()).observed?.scale).toBe('0');
    h.setNext(ok(ALERTS));
    expect((await h.service.getAlerts()).messages.length).toBeGreaterThan(0);

    expect(h.calls.map((c) => c.url)).toEqual([
      '/json/ovation_aurora_latest.json',
      '/products/noaa-planetary-k-index-forecast.json',
      '/products/noaa-scales.json',
      '/products/alerts.json'
    ]);
    for (const c of h.calls) {
      expect(c.baseURL).toBe('https://services.swpc.noaa.gov');
      expect(c.params).toBeUndefined();
      expect('params' in c).toBe(false);
      expect(c.maxRedirects).toBe(0);
      expect(c.headers.get('Accept')).toBe('application/json');
      expect(String(c.headers.get('User-Agent'))).toMatch(/^weather-mcp\/\S+$/);
    }
  });

  it('the grid uses the client cap; Kp and scales carry the 64 KiB cap', async () => {
    const h = harness(ok(OVATION));
    await h.service.getAuroraGrid();
    h.setNext(ok(KP));
    await h.service.getKpRows();
    h.setNext(ok(SCALES));
    await h.service.getScales();
    h.setNext(ok(ALERTS));
    await h.service.getAlerts();
    expect(h.calls[0]!.maxContentLength).toBe(SWPC_AURORA_MAX_RESPONSE_BYTES);
    expect(h.calls[1]!.maxContentLength).toBe(SWPC_PRODUCT_MAX_RESPONSE_BYTES);
    expect(h.calls[2]!.maxContentLength).toBe(SWPC_PRODUCT_MAX_RESPONSE_BYTES);
    expect(h.calls[3]!.maxContentLength).toBe(SWPC_ALERTS_MAX_RESPONSE_BYTES);
    expect(SWPC_ALERTS_MAX_RESPONSE_BYTES).toBe(256 * 1024);
    // at least 8x what was measured (30,796 B on 2026-12-05)
    expect(SWPC_ALERTS_MAX_RESPONSE_BYTES).toBeGreaterThanOrEqual(8 * 30_796);
    expect(SWPC_AURORA_MAX_RESPONSE_BYTES).toBe(8 * 1024 * 1024);
    expect(SWPC_PRODUCT_MAX_RESPONSE_BYTES).toBe(64 * 1024);
    // at least 8x what was measured (920,347 / 6,905 / 1,096 B)
    expect(SWPC_AURORA_MAX_RESPONSE_BYTES).toBeGreaterThanOrEqual(8 * 920_347);
    expect(SWPC_PRODUCT_MAX_RESPONSE_BYTES).toBeGreaterThanOrEqual(8 * 6_905);
  });
});

describe('SwpcService caching', () => {
  it('serves a second call from cache, each method', async () => {
    const h = harness(ok(KP));
    await h.service.getKpRows();
    await h.service.getKpRows();
    h.setNext(ok(SCALES));
    await h.service.getScales();
    await h.service.getScales();
    h.setNext(ok(OVATION));
    await h.service.getAuroraGrid();
    await h.service.getAuroraGrid();
    h.setNext(ok(ALERTS));
    await h.service.getAlerts();
    await h.service.getAlerts();
    expect(h.calls).toHaveLength(4);
  });

  it('makes two requests with CACHE_ENABLED=false and caches nothing (G169)', async () => {
    vi.spyOn(CacheConfig, 'enabled', 'get').mockReturnValue(false);
    const h = harness(ok(KP));
    await h.service.getKpRows();
    await h.service.getKpRows();
    h.setNext(ok(SCALES));
    await h.service.getScales();
    await h.service.getScales();
    h.setNext(ok(ALERTS));
    await h.service.getAlerts();
    await h.service.getAlerts();
    expect(h.calls).toHaveLength(6);
    expect(internals(h.service).sizes).toEqual([0, 0, 0, 0]);
  });

  it('does not read a warm cache while CACHE_ENABLED=false', async () => {
    const h = harness(ok(KP));
    await h.service.getKpRows();
    vi.spyOn(CacheConfig, 'enabled', 'get').mockReturnValue(false);
    await h.service.getKpRows();
    expect(h.calls).toHaveLength(2);
  });

  it('shares one request between concurrent cold calls, each method (G185, G113)', async () => {
    const h = harness(ok(KP));
    const [a, b] = await Promise.all([h.service.getKpRows(), h.service.getKpRows()]);
    expect(a).toBe(b);
    expect(h.calls).toHaveLength(1);
    h.setNext(ok(SCALES));
    const [c, d] = await Promise.all([h.service.getScales(), h.service.getScales()]);
    expect(c).toBe(d);
    h.setNext(ok(OVATION));
    const [e, f] = await Promise.all([h.service.getAuroraGrid(), h.service.getAuroraGrid()]);
    expect(e).toBe(f);
    h.setNext(ok(ALERTS));
    const [g, i] = await Promise.all([h.service.getAlerts(), h.service.getAlerts()]);
    expect(g).toBe(i);
    expect(h.calls).toHaveLength(4);
    expect(internals(h.service).inFlight).toBe(0);
  });

  it('keeps the four products on separate keys while overlapping', async () => {
    const h = harness(() => Promise.resolve({ data: KP }));
    // One call per product started together; each gets its own request.
    const adapterData: Record<string, unknown> = {
      '/json/ovation_aurora_latest.json': OVATION,
      '/products/noaa-planetary-k-index-forecast.json': KP,
      '/products/noaa-scales.json': SCALES,
      '/products/alerts.json': ALERTS
    };
    const svc = h.service as unknown as { client: { defaults: { adapter: AxiosAdapter } } };
    svc.client.defaults.adapter = async (config) => {
      h.calls.push(config);
      return { data: adapterData[String(config.url)], status: 200, statusText: 'OK', headers: {}, config };
    };
    await Promise.all([
      h.service.getAuroraGrid(),
      h.service.getKpRows(),
      h.service.getScales(),
      h.service.getAlerts()
    ]);
    expect(h.calls).toHaveLength(4);
  });

  it('removes the in-flight entry after a rejection and does not cache it', async () => {
    const h = harness(fail(axiosErr('ECONNABORTED')));
    await expect(h.service.getKpRows()).rejects.toThrow();
    await expect(h.service.getScales()).rejects.toThrow();
    await expect(h.service.getAuroraGrid()).rejects.toThrow();
    await expect(h.service.getAlerts()).rejects.toThrow();
    expect(internals(h.service)).toEqual({ inFlight: 0, sizes: [0, 0, 0, 0] });
  });

  it('uses its own TTL entry at each set', async () => {
    const h = harness(ok(OVATION));
    const p = h.service as unknown as {
      auroraCache: { set: (...a: unknown[]) => void };
      kpCache: { set: (...a: unknown[]) => void };
      scalesCache: { set: (...a: unknown[]) => void };
      alertsCache: { set: (...a: unknown[]) => void };
    };
    const aSpy = vi.spyOn(p.auroraCache, 'set');
    const kSpy = vi.spyOn(p.kpCache, 'set');
    const sSpy = vi.spyOn(p.scalesCache, 'set');
    const lSpy = vi.spyOn(p.alertsCache, 'set');
    await h.service.getAuroraGrid();
    h.setNext(ok(KP));
    await h.service.getKpRows();
    h.setNext(ok(SCALES));
    await h.service.getScales();
    h.setNext(ok(ALERTS));
    await h.service.getAlerts();
    expect(aSpy.mock.calls[0]![2]).toBe(CacheConfig.ttl.swpcAurora);
    expect(kSpy.mock.calls[0]![2]).toBe(CacheConfig.ttl.swpcKp);
    expect(sSpy.mock.calls[0]![2]).toBe(CacheConfig.ttl.swpcScales);
    expect(lSpy.mock.calls[0]![2]).toBe(CacheConfig.ttl.swpcAlerts);
    expect(CacheConfig.ttl.swpcAlerts).toBe(5 * 60 * 1000);
    expect(CacheConfig.ttl.swpcAurora).toBe(5 * 60 * 1000);
    expect(CacheConfig.ttl.swpcKp).toBe(15 * 60 * 1000);
    expect(CacheConfig.ttl.swpcScales).toBe(15 * 60 * 1000);
  });

  it('keys carry no caller input', async () => {
    const h = harness(ok(KP));
    await h.service.getKpRows();
    const keys = Array.from(
      (h.service as unknown as { kpCache: { cache: Map<string, unknown> } }).kpCache.cache.keys()
    );
    expect(keys).toEqual(['swpc:kp']);
  });
});

describe('SwpcService failures', () => {
  const methods: Array<['getAuroraGrid' | 'getKpRows' | 'getScales' | 'getAlerts', string]> = [
    ['getAuroraGrid', 'aurora grid'],
    ['getKpRows', 'Kp index'],
    ['getScales', 'space weather scales'],
    ['getAlerts', 'watches and warnings']
  ];

  const cases: Array<[string, unknown, (product: string) => string]> = [
    ['oversize', axiosErr('ERR_BAD_RESPONSE', { status: undefined, message: 'maxContentLength size of 65536 exceeded' }), (p) => `SWPC ${p} response too large`],
    ['3xx', axiosErr(undefined, { status: 302 }), (p) => `SWPC ${p} redirected`],
    ['404', axiosErr('ERR_BAD_REQUEST', { status: 404 }), (p) => `SWPC ${p} returned status 404`],
    ['429', axiosErr('ERR_BAD_REQUEST', { status: 429 }), () => 'SWPC rate limit reached'],
    ['500', axiosErr('ERR_BAD_RESPONSE', { status: 500 }), (p) => `SWPC ${p} unavailable (server error)`],
    ['ECONNABORTED', axiosErr('ECONNABORTED'), (p) => `SWPC ${p} request timed out`],
    ['ETIMEDOUT', axiosErr('ETIMEDOUT'), (p) => `SWPC ${p} request timed out`],
    ['ERR_CANCELED', axiosErr('ERR_CANCELED'), (p) => `SWPC ${p} request timed out`],
    ['ECONNREFUSED', axiosErr('ECONNREFUSED'), () => 'Unable to connect to SWPC'],
    ['unknown', axiosErr('EWHATEVER'), (p) => `SWPC ${p} request failed unexpectedly`],
    ['non-axios', new Error('https://services.swpc.noaa.gov/x secret'), (p) => `SWPC ${p} request failed unexpectedly`]
  ];

  for (const [method, product] of methods) {
    describe(method, () => {
      for (const [name, error, expected] of cases) {
        it(`${name}: fixed text, one request, one warn, marked logged`, async () => {
          const h = harness(fail(error));
          const caught = await h.service[method]().then(
            () => undefined,
            (e: unknown) => e as Error
          );
          expect(caught?.message).toBe(expected(product));
          expect(h.calls).toHaveLength(1);
          expect(warnCount()).toBe(1);
          expect(wasLogged(caught)).toBe(true);
          const all = `${caught?.message}${warnArgs()}`;
          for (const leak of ['services.swpc', 'https://', 'axios text', 'body-text', 'secret']) {
            expect(all).not.toContain(leak);
          }
          expect(logger.error).not.toHaveBeenCalled();
        });
      }

      it('empty body (G111): fixed text, one warn, marked logged, not cached', async () => {
        const h = harness(ok(''));
        const caught = await h.service[method]().then(
          () => undefined,
          (e: unknown) => e as Error
        );
        expect(caught?.message).toBe(`SWPC ${product} was empty`);
        expect(wasLogged(caught)).toBe(true);
        expect(warnCount()).toBe(1);
        expect(internals(h.service).sizes).toEqual([0, 0, 0, 0]);
      });

      it('a refused body rejects with the parser error, logs once, and is not cached', async () => {
        const h = harness(ok({ unusable: 'SECRET-BODY' }));
        const caught = await h.service[method]().then(
          () => undefined,
          (e: unknown) => e as Error
        );
        expect(caught).toBeInstanceOf(SwpcShapeError);
        expect(wasLogged(caught)).toBe(true);
        expect(warnCount()).toBe(1);
        expect(`${caught?.message}${warnArgs()}`).not.toContain('SECRET-BODY');
        expect(warnArgs()).toContain('SHAPE');
        await h.service[method]().catch(() => undefined);
        expect(h.calls).toHaveLength(2);
      });
    });
  }

  it('logs { service, product, status, code } and nothing else on a transport failure', async () => {
    const h = harness(fail(axiosErr('ERR_BAD_RESPONSE', { status: 503 })));
    await h.service.getKpRows().catch(() => undefined);
    const calls = (logger.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(calls).toEqual([
      ['SWPC request failed', { service: 'SWPC', product: 'Kp index', status: 503, code: 'ERR_BAD_RESPONSE' }]
    ]);
  });

  it('warns once with a count when Kp rows are skipped, and still returns the usable rows', async () => {
    const rows = [
      { time_tag: '2026-11-30T12:00:00', kp: 2, observed: 'observed', noaa_scale: null },
      { time_tag: 'bad', kp: 2, observed: 'observed', noaa_scale: null }
    ];
    const h = harness(ok(rows));
    expect(await h.service.getKpRows()).toHaveLength(1);
    expect((logger.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls).toEqual([
      ['SWPC Kp rows skipped', { service: 'SWPC', product: 'Kp index', skipped: 1 }]
    ]);
  });
});

describe('SwpcService alerts log', () => {
  it('caches the whole parsed log, warns once for ignored messages on a fresh parse only', async () => {
    const other = {
      product_id: 'XXXX',
      issue_datetime: '2026-12-04 23:13:08.267',
      message:
        'Space Weather Message Code: EXTRA1\r\nSerial Number: 1\r\nIssue Time: 2026 Dec 04 2313 UTC\r\n\r\nNOTE: x'
    };
    const h = harness(ok([...(ALERTS as unknown[]), other]));
    const first = await h.service.getAlerts();
    expect(first.ignored).toBe(1);
    const calls = () => (logger.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(calls()).toEqual([
      ['SWPC alerts messages ignored', { service: 'SWPC', product: 'watches and warnings', ignored: first.ignored }]
    ]);
    expect(await h.service.getAlerts()).toBe(first);
    expect(calls()).toHaveLength(1);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.params).toBeUndefined();
  });

  it('stays silent when nothing is ignored', async () => {
    const h = harness(ok(ALERTS));
    const log = await h.service.getAlerts();
    expect(log.ignored).toBe(0);
    expect(warnCount()).toBe(0);
  });
});
