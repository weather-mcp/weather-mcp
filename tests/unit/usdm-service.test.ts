import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  const mockCreate = vi.fn((...createArgs: unknown[]) => {
    void createArgs;
    return { get: (...args: unknown[]) => mockGet(...args) };
  });
  return { mockGet, mockCreate };
});

vi.mock('axios', () => ({
  default: { create: mockCreate }
}));

import { UsdmService } from '../../src/services/usdm.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { CacheConfig } from '../../src/config/cache.js';
import { CONNECTION_FAILURE_CODES } from '../../src/utils/connectionFailure.js';
import {
  CENSUS_GEOGRAPHIES_MAX_RESPONSE_BYTES,
  USDM_MAX_RESPONSE_BYTES
} from '../../src/utils/droughtMonitor.js';

const fixture = (n: string): string => readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8');
const CHICAGO = fixture('census-geographies-chicago.json');
const TORONTO = fixture('census-geographies-toronto.json');
const ROWS = fixture('usdm-county-17031.json');

const NOW = Date.UTC(2026, 10, 30, 12);
const LAT = 41.8781234;
const LON = -87.6298765;

function axiosErr(code: string | undefined, opts: { status?: number; message?: string } = {}) {
  return Object.assign(new Error(opts.message ?? 'https://usdmdataservices.unl.edu/api?aoi=17031 axios text'), {
    code,
    response: opts.status === undefined ? undefined : { status: opts.status, data: 'body-text Cook County' }
  });
}

function warnCalls(): unknown[][] {
  return (logger.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
}
function cacheSize(s: UsdmService, which: 'countyCache' | 'rowsCache'): number {
  return (s as unknown as Record<string, { getStats(): { size: number } }>)[which]!.getStats().size;
}

beforeEach(() => {
  mockGet.mockReset();
  mockCreate.mockClear();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('UsdmService clients and TTLs', () => {
  it('builds one client per host with the bounds keys and JSON Accept', () => {
    new UsdmService({ timeout: 12_000 });
    expect(mockCreate).toHaveBeenCalledTimes(2);
    const configs = mockCreate.mock.calls.map((c) => c[0] as Record<string, unknown>);
    const census = configs.find((c) => c.baseURL === 'https://geocoding.geo.census.gov/geocoder')!;
    const usdm = configs.find((c) => c.baseURL === 'https://usdmdataservices.unl.edu/api')!;
    expect(census).toMatchObject({ timeout: 12_000, maxRedirects: 0, maxContentLength: CENSUS_GEOGRAPHIES_MAX_RESPONSE_BYTES });
    expect(usdm).toMatchObject({ timeout: 12_000, maxRedirects: 0, maxContentLength: USDM_MAX_RESPONSE_BYTES });
    for (const c of [census, usdm]) {
      expect(typeof c.adapter).toBe('function');
      const h = c.headers as Record<string, string>;
      expect(h.Accept).toBe('application/json');
      expect(h['User-Agent']).toMatch(/^weather-mcp\/\S+ \(\+https:\/\/github\.com\/weather-mcp\/weather-mcp\)$/);
      expect(h['User-Agent']).not.toContain('@');
    }
  });

  it('pins the TTLs', () => {
    expect(CacheConfig.ttl.countyLookup).toBe(30 * 24 * 60 * 60 * 1000);
    expect(CacheConfig.ttl.droughtMonitor).toBe(6 * 60 * 60 * 1000);
  });
});

describe('UsdmService.getCountyFips', () => {
  it('sends the coordinate at 4 dp and the fixed layer params, and caches the FIPS', async () => {
    mockGet.mockResolvedValue({ status: 200, data: CHICAGO });
    const s = new UsdmService();
    const setSpy = vi.spyOn((s as unknown as { countyCache: { set: (...a: unknown[]) => void } }).countyCache, 'set');
    expect(await s.getCountyFips(LAT, LON)).toBe('17031');
    expect(mockGet).toHaveBeenCalledTimes(1);
    const [path, cfg] = mockGet.mock.calls[0] as [string, { params: Record<string, string> }];
    expect(path).toBe('/geographies/coordinates');
    expect(cfg.params).toEqual({
      x: '-87.6299',
      y: '41.8781',
      benchmark: 'Public_AR_Current',
      vintage: 'Current_Current',
      layers: 'Counties',
      format: 'json'
    });
    expect(setSpy).toHaveBeenCalledWith(expect.any(String), '17031', CacheConfig.ttl.countyLookup);
    expect(await s.getCountyFips(LAT, LON)).toBe('17031');
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('keys by the 4-dp coordinate: a sub-4dp difference is one entry', async () => {
    mockGet.mockResolvedValue({ status: 200, data: CHICAGO });
    const s = new UsdmService();
    await s.getCountyFips(41.87812, -87.62988);
    await s.getCountyFips(41.87814, -87.62986);
    expect(mockGet).toHaveBeenCalledTimes(1);
    await s.getCountyFips(41.8782, -87.6299);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('the Toronto body gives null, cached, and a second call makes no request', async () => {
    mockGet.mockResolvedValue({ status: 200, data: TORONTO });
    const s = new UsdmService();
    expect(await s.getCountyFips(43.6532, -79.3832)).toBeNull();
    expect(cacheSize(s, 'countyCache')).toBe(1);
    expect(await s.getCountyFips(43.6532, -79.3832)).toBeNull();
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('G185: a cold concurrent pair makes one request; a rejected pull leaves no in-flight entry', async () => {
    let resolve!: (v: unknown) => void;
    mockGet.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const s = new UsdmService();
    const a = s.getCountyFips(LAT, LON);
    const b = s.getCountyFips(LAT, LON);
    resolve({ status: 200, data: CHICAGO });
    expect(await a).toBe(await b);
    expect(mockGet).toHaveBeenCalledTimes(1);

    mockGet.mockReset();
    mockGet.mockRejectedValueOnce(axiosErr('ECONNREFUSED')).mockResolvedValueOnce({ status: 200, data: TORONTO });
    const t = new UsdmService();
    await expect(t.getCountyFips(1, 2)).rejects.toThrow();
    expect((t as unknown as { inFlightCounty: Map<string, unknown> }).inFlightCounty.size).toBe(0);
    await expect(t.getCountyFips(1, 2)).resolves.toBeNull();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['empty', ''],
    ['HTML', '<html>nope</html>'],
    ['a non-string body', { result: {} }]
  ])('a refused body (%s) throws a fixed unmarked text and is never cached', async (_n, data) => {
    mockGet.mockResolvedValue({ status: 200, data });
    const s = new UsdmService();
    const err = await s.getCountyFips(LAT, LON).then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(wasLogged(err)).toBe(false);
    expect(cacheSize(s, 'countyCache')).toBe(0);
    await s.getCountyFips(LAT, LON).catch(() => undefined);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});

describe('UsdmService.getCountyRows', () => {
  it('sends only aoi and the window, statisticsType 1, no coordinate; caches under droughtMonitor', async () => {
    mockGet.mockResolvedValue({ status: 200, data: ROWS });
    const s = new UsdmService();
    const setSpy = vi.spyOn((s as unknown as { rowsCache: { set: (...a: unknown[]) => void } }).rowsCache, 'set');
    const rows = await s.getCountyRows('17031', NOW);
    expect(rows.length).toBeGreaterThan(0);
    const [path, cfg] = mockGet.mock.calls[0] as [string, { params: Record<string, string> }];
    expect(path).toBe('/CountyStatistics/GetDroughtSeverityStatisticsByAreaPercent');
    expect(cfg.params).toEqual({ aoi: '17031', startdate: '10/26/2026', enddate: '11/30/2026', statisticsType: '1' });
    expect(setSpy).toHaveBeenCalledWith(expect.any(String), rows, CacheConfig.ttl.droughtMonitor);
    expect(await s.getCountyRows('17031', NOW)).toBe(rows);
    expect(mockGet).toHaveBeenCalledTimes(1);
    // the key moves with the UTC day
    await s.getCountyRows('17031', NOW + 24 * 3600 * 1000);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('parses a JSON body delivered as a string whatever the Content-Type header says', async () => {
    mockGet.mockResolvedValue({ status: 200, data: ROWS, headers: { 'content-type': 'text/csv' } });
    await expect(new UsdmService().getCountyRows('17031', NOW)).resolves.toBeInstanceOf(Array);
  });

  it.each(['1703', '170311', 'abcde', '17031\n', '', '../x'])('refuses fips %j before any request', async (fips) => {
    const s = new UsdmService();
    await expect(s.getCountyRows(fips, NOW)).rejects.toThrow(/^US Drought Monitor county code was not valid$/);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('an empty array is a valid county USDM does not publish: cached, no warn', async () => {
    mockGet.mockResolvedValue({ status: 200, data: '[]' });
    const s = new UsdmService();
    expect(await s.getCountyRows('78030', NOW)).toEqual([]);
    expect(await s.getCountyRows('78030', NOW)).toEqual([]);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['CSV', 'mapDate,fips\n2026-11-24,17031\n'],
    ['empty', ''],
    ['an object', '{"a":1}'],
    ['a non-string body', [{ mapDate: 'x' }]]
  ])('a refused body (%s) is unmarked, never cached, and re-requested', async (_n, data) => {
    mockGet.mockResolvedValue({ status: 200, data });
    const s = new UsdmService();
    const err = await s.getCountyRows('17031', NOW).then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(wasLogged(err)).toBe(false);
    expect(cacheSize(s, 'rowsCache')).toBe(0);
    await s.getCountyRows('17031', NOW).catch(() => undefined);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('G185: concurrent same-key pulls share one request', async () => {
    let resolve!: (v: unknown) => void;
    mockGet.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const s = new UsdmService();
    const a = s.getCountyRows('17031', NOW);
    const b = s.getCountyRows('17031', NOW);
    resolve({ status: 200, data: ROWS });
    expect(await a).toBe(await b);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});

describe('UsdmService transport failures', () => {
  const cases: Array<[string, unknown, string, string]> = [
    ['oversize', axiosErr('ERR_BAD_RESPONSE', { message: 'maxContentLength size of 65536 exceeded' }), 'response too large', 'ERR_BAD_RESPONSE'],
    ['302', axiosErr('ERR_BAD_REQUEST', { status: 302 }), 'redirected', 'ERR_BAD_REQUEST'],
    ['500', axiosErr('ERR_BAD_RESPONSE', { status: 500 }), 'returned status 500', 'ERR_BAD_RESPONSE'],
    ['404', axiosErr('ERR_BAD_REQUEST', { status: 404 }), 'returned status 404', 'ERR_BAD_REQUEST'],
    ['ECONNABORTED', axiosErr('ECONNABORTED'), 'request timed out', 'ECONNABORTED'],
    ['ETIMEDOUT', axiosErr('ETIMEDOUT'), 'request timed out', 'ETIMEDOUT'],
    ['ERR_CANCELED', axiosErr('ERR_CANCELED'), 'request timed out', 'ERR_CANCELED'],
    ['unknown code', axiosErr('EWHATEVER'), 'request failed unexpectedly', 'EWHATEVER'],
    ['non-object', 'boom', 'request failed unexpectedly', undefined as unknown as string]
  ];
  for (const code of CONNECTION_FAILURE_CODES) {
    cases.push([code, axiosErr(code), 'connect', code]);
  }

  const expected = (host: 'Census' | 'USDM', kind: string): string => {
    const label = host === 'Census' ? 'Census county lookup' : 'US Drought Monitor';
    return kind === 'connect' ? `Unable to connect to ${label}` : `${label} ${kind}`;
  };

  it('covers all seven connection codes', () => {
    expect(CONNECTION_FAILURE_CODES.size).toBe(7);
  });

  it.each(cases)('%s maps to a fixed marked text on both hosts, one request, one warn, no leak', async (_n, err, kind, code) => {
    for (const host of ['Census', 'USDM'] as const) {
      mockGet.mockReset();
      (logger.warn as unknown as { mockClear(): void }).mockClear();
      mockGet.mockRejectedValue(err);
      const s = new UsdmService();
      const failure = await (host === 'Census' ? s.getCountyFips(LAT, LON) : s.getCountyRows('17031', NOW)).then(
        () => undefined,
        (e: unknown) => e
      );
      expect((failure as Error).message).toBe(expected(host, kind));
      expect(wasLogged(failure)).toBe(true);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(warnCalls()).toHaveLength(1);
      const status = (err as { response?: { status: number } })?.response?.status;
      expect(warnCalls()[0]![1]).toEqual({ service: host, status, code });
      expect(cacheSize(s, host === 'Census' ? 'countyCache' : 'rowsCache')).toBe(0);
    }
  });
});

describe('UsdmService privacy', () => {
  it('no logger argument and no thrown message carries the FIPS, a coordinate, a county or a URL', async () => {
    const thrown: string[] = [];
    const attempts = [
      () => new UsdmService().getCountyFips(41.87, -87.62),
      () => new UsdmService().getCountyRows('17031', NOW)
    ];
    const errs = [
      axiosErr('ECONNREFUSED'),
      axiosErr('ERR_BAD_RESPONSE', { status: 500 }),
      axiosErr('ERR_BAD_RESPONSE', { message: 'maxContentLength size of 1 exceeded' }),
      axiosErr('ECONNABORTED')
    ];
    for (const attempt of attempts) {
      for (const err of errs) {
        mockGet.mockReset();
        mockGet.mockRejectedValue(err);
        await attempt().catch((e: Error) => thrown.push(e.message));
      }
    }
    for (const bad of ['{"x":1}', 'csv,rows', '']) {
      mockGet.mockReset();
      mockGet.mockResolvedValue({ status: 200, data: bad });
      for (const attempt of attempts) {
        await attempt().catch((e: Error) => thrown.push(e.message));
      }
    }
    const blob = JSON.stringify([thrown, warnCalls(), (logger.error as unknown as { mock: { calls: unknown[] } }).mock.calls]);
    expect(thrown.length).toBeGreaterThan(10);
    for (const needle of ['17031', '41.87', '-87.62', 'Cook', 'unl.edu', 'census.gov', 'http', 'axios text', 'body-text']) {
      expect(blob).not.toContain(needle);
    }
  });
});

describe('UsdmService with CACHE_ENABLED=false (G169)', () => {
  it('retains nothing, reads nothing, but still dedupes in flight', async () => {
    vi.stubEnv('CACHE_ENABLED', 'false');
    vi.resetModules();
    const { UsdmService: Fresh } = await import('../../src/services/usdm.js');
    mockGet.mockResolvedValue({ status: 200, data: CHICAGO });
    const s = new Fresh();
    await s.getCountyFips(LAT, LON);
    await s.getCountyFips(LAT, LON);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(cacheSize(s as unknown as UsdmService, 'countyCache')).toBe(0);

    mockGet.mockReset();
    mockGet.mockResolvedValue({ status: 200, data: ROWS });
    await s.getCountyRows('17031', NOW);
    await s.getCountyRows('17031', NOW);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(cacheSize(s as unknown as UsdmService, 'rowsCache')).toBe(0);

    mockGet.mockClear();
    await Promise.all([s.getCountyRows('17031', NOW), s.getCountyRows('17031', NOW)]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
