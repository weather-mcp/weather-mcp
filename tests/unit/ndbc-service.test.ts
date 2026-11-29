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

import { NdbcService } from '../../src/services/ndbc.js';
import { logger } from '../../src/utils/logger.js';
import { CacheConfig } from '../../src/config/cache.js';
import { NDBC_MAX_RESPONSE_BYTES, NDBC_MAX_ROWS, selectNearestBuoy } from '../../src/utils/buoyObs.js';

/** Trimmed live capture, 2026-11-29 (T2): 23 data rows under both header lines. */
const LATEST_OBS = readFileSync(new URL('../fixtures/ndbc-latest-obs.txt', import.meta.url), 'utf8');
const HEADER_LINES = LATEST_OBS.split('\n').slice(0, 2).join('\n');
const DATA_LINE = LATEST_OBS.split('\n')[2]!;
/** The live shape of a bad NDBC path: an HTML page. */
const HTML_404 = '<!DOCTYPE html><html><head><title>404 Not Found</title></head><body>Not Found</body></html>';

/** Just after the fixture's newest rows (05:00Z). */
const NOW = Date.UTC(2026, 10, 29, 5, 2);
/** Boston Harbor; 44013 (04:40Z) is the nearest fresh buoy. */
const BOSTON = { lat: 42.36, lon: -71.05 };

function axiosErr(code: string | undefined, opts: { status?: number; message?: string; data?: unknown } = {}) {
  return Object.assign(
    new Error(opts.message ?? 'https://www.ndbc.noaa.gov/data/latest_obs/latest_obs.txt axios text'),
    {
      code,
      response: opts.status === undefined ? undefined : { status: opts.status, data: 'data' in opts ? opts.data : 'body-text' }
    }
  );
}

function cacheSize(s: NdbcService): number {
  return (s as unknown as { cache: { getStats(): { size: number } } }).cache.getStats().size;
}

function warnCalls(): unknown[][] {
  return (logger.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
}

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('NdbcService client', () => {
  it('builds one text client on the NDBC host with the bounds keys', () => {
    mockCreate.mockClear();
    new NdbcService({ timeout: 12_000 });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    const config = mockCreate.mock.calls[0]![0] as Record<string, unknown>;
    expect(config).toMatchObject({
      baseURL: 'https://www.ndbc.noaa.gov',
      timeout: 12_000,
      responseType: 'text',
      maxRedirects: 0,
      maxContentLength: NDBC_MAX_RESPONSE_BYTES
    });
    expect(typeof config.adapter).toBe('function');
    expect((config.headers as Record<string, string>)['User-Agent']).toMatch(
      /^weather-mcp\/\S+ \(\+https:\/\/github\.com\/weather-mcp\/weather-mcp\)$/
    );
  });

  it('pins the TTL to the file max-age', () => {
    expect(CacheConfig.ttl.ndbcLatestObs).toBe(10 * 60 * 1000);
  });
});

describe('NdbcService latest observations', () => {
  it('fetches latest_obs.txt, parses it by header name and caches the rows', async () => {
    mockGet.mockResolvedValue({ status: 200, data: LATEST_OBS });
    const s = new NdbcService();
    const setSpy = vi.spyOn((s as unknown as { cache: { set: (...a: unknown[]) => void } }).cache, 'set');
    const obs = await s.getLatestObservations();
    expect(setSpy).toHaveBeenCalledWith(expect.any(String), obs, 10 * 60 * 1000);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet.mock.calls[0]).toEqual(['/data/latest_obs/latest_obs.txt']);
    expect(obs.trimmed).toBe(false);
    expect(obs.rows).toHaveLength(23);
    expect(obs.rows.find((r) => r.id === '44013')).toEqual({
      id: '44013',
      lat: 42.346,
      lon: -70.651,
      timeMs: Date.UTC(2026, 10, 29, 4, 40),
      wdir: 250,
      wspd: 8,
      gst: 10,
      pres: 1004.6,
      atmp: 9.6,
      wtmp: 10.7
    });
    expect(await s.getLatestObservations()).toBe(obs);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(cacheSize(s)).toBe(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('G7/G72: the cached value keeps every row; staleness is judged per call against now', async () => {
    mockGet.mockResolvedValue({ status: 200, data: LATEST_OBS });
    const s = new NdbcService();
    const first = await s.getLatestObservations();
    // BUZM3 is 4 h old at NOW and is still in the cached rows: nothing was filtered at fetch time.
    expect(first.rows.some((r) => r.id === 'BUZM3')).toBe(true);
    expect(selectNearestBuoy(first.rows, BOSTON.lat, BOSTON.lon, NOW)?.row.id).toBe('44013');

    // The same cached object, read three hours later, no longer yields 44013.
    const later = await s.getLatestObservations();
    expect(later).toBe(first);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(selectNearestBuoy(later.rows, BOSTON.lat, BOSTON.lon, Date.UTC(2026, 10, 29, 7, 41))).toBeNull();
  });

  it('G185: a cold concurrent pair makes one upstream call', async () => {
    let resolve!: (v: unknown) => void;
    mockGet.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const s = new NdbcService();
    const a = s.getLatestObservations();
    const b = s.getLatestObservations();
    resolve({ status: 200, data: LATEST_OBS });
    const [x, y] = await Promise.all([a, b]);
    expect(x).toBe(y);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('releases the in-flight slot after a failure, so the next call goes upstream', async () => {
    mockGet.mockRejectedValueOnce(axiosErr('ECONNREFUSED')).mockResolvedValueOnce({ status: 200, data: LATEST_OBS });
    const s = new NdbcService();
    await expect(s.getLatestObservations()).rejects.toThrow(/^Unable to connect to NDBC$/);
    await expect(s.getLatestObservations()).resolves.toMatchObject({ trimmed: false });
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('a header with no data lines is an honest empty file', async () => {
    mockGet.mockResolvedValue({ status: 200, data: `${HEADER_LINES}\n` });
    await expect(new NdbcService().getLatestObservations()).resolves.toEqual({ rows: [], trimmed: false });
  });

  it.each([
    ["'' (G111)", '', /^NDBC latest observations were not in the expected shape$/],
    ['an HTML page (no #STN header)', HTML_404, /^NDBC latest observations were not in the expected shape$/],
    ['a non-string body', { rows: [] }, /^NDBC latest observations were not in the expected shape$/],
    ['null', null, /^NDBC latest observations were not in the expected shape$/],
    ['a header and only unusable rows', `${HEADER_LINES}\nbroken row\n`, /^NDBC latest observations had no usable rows$/]
  ])('a 200 carrying %s throws a fixed text and is not cached (G4)', async (_n, data, text) => {
    mockGet.mockResolvedValue({ status: 200, data });
    const s = new NdbcService();
    await expect(s.getLatestObservations()).rejects.toThrow(text);
    expect(cacheSize(s)).toBe(0);
    await expect(s.getLatestObservations()).rejects.toThrow(text);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('G4: an HTML 404 is a failure, never zero rows', async () => {
    mockGet.mockRejectedValue(axiosErr('ERR_BAD_REQUEST', { status: 404, data: HTML_404 }));
    const s = new NdbcService();
    const outcome = await s.getLatestObservations().then(
      (v) => ({ resolved: v }),
      (e: unknown) => ({ rejected: e })
    );
    expect(outcome).toEqual({ rejected: new Error('NDBC is not available') });
    expect(cacheSize(s)).toBe(0);
    expect(JSON.stringify(warnCalls())).not.toContain('Not Found');
  });

  it('R1: a trimmed row set logs a securityEvent warn, resolves trimmed: true, and is not cached (G8)', async () => {
    const big = `${HEADER_LINES}\n${Array.from({ length: NDBC_MAX_ROWS + 1 }, () => DATA_LINE).join('\n')}\n`;
    mockGet.mockResolvedValue({ status: 200, data: big });
    const s = new NdbcService();
    const obs = await s.getLatestObservations();
    expect(obs.trimmed).toBe(true);
    expect(obs.rows).toHaveLength(NDBC_MAX_ROWS);
    expect(logger.warn).toHaveBeenCalledWith('NDBC latest observations trimmed to the row cap', {
      service: 'NDBC',
      maxRows: NDBC_MAX_ROWS,
      securityEvent: true
    });
    expect(cacheSize(s)).toBe(0);
    await s.getLatestObservations();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('a row set at the cap is cached and logs nothing', async () => {
    const full = `${HEADER_LINES}\n${Array.from({ length: NDBC_MAX_ROWS }, () => DATA_LINE).join('\n')}\n`;
    mockGet.mockResolvedValue({ status: 200, data: full });
    const s = new NdbcService();
    await expect(s.getLatestObservations()).resolves.toMatchObject({ trimmed: false });
    expect(cacheSize(s)).toBe(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('NdbcService transport failures', () => {
  it.each([
    ['oversize', axiosErr('ERR_BAD_RESPONSE', { message: 'maxContentLength size of 1048576 exceeded' }), 'NDBC response too large'],
    ['301 (http:// answers 301)', axiosErr('ERR_BAD_REQUEST', { status: 301 }), 'NDBC redirected'],
    ['403', axiosErr('ERR_BAD_REQUEST', { status: 403 }), 'NDBC is not available'],
    ['404 HTML', axiosErr('ERR_BAD_REQUEST', { status: 404, data: HTML_404 }), 'NDBC is not available'],
    ['429', axiosErr('ERR_BAD_REQUEST', { status: 429 }), 'NDBC is not available'],
    ['500', axiosErr('ERR_BAD_RESPONSE', { status: 500 }), 'NDBC is not available'],
    ['ECONNABORTED', axiosErr('ECONNABORTED'), 'NDBC request timed out'],
    ['ETIMEDOUT', axiosErr('ETIMEDOUT'), 'NDBC request timed out'],
    ['ERR_CANCELED', axiosErr('ERR_CANCELED'), 'NDBC request timed out'],
    ['ECONNREFUSED', axiosErr('ECONNREFUSED'), 'Unable to connect to NDBC'],
    ['EHOSTUNREACH', axiosErr('EHOSTUNREACH'), 'Unable to connect to NDBC'],
    ['ENOTFOUND', axiosErr('ENOTFOUND'), 'Unable to connect to NDBC'],
    ['unknown', axiosErr('EWHATEVER'), 'NDBC is not available'],
    ['non-object rejection', 'boom', 'NDBC is not available']
  ])('maps %s to a fixed text with one request, no cache and no leak', async (_n, err, text) => {
    mockGet.mockRejectedValue(err);
    const s = new NdbcService();
    const failure = await s.getLatestObservations().then(
      () => undefined,
      (e: unknown) => e
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(text);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(cacheSize(s)).toBe(0);
    const logged = JSON.stringify([warnCalls(), (logger.error as unknown as { mock: { calls: unknown[] } }).mock.calls]);
    expect(logged).not.toContain('ndbc.noaa.gov');
    expect(logged).not.toContain('latest_obs');
    expect(logged).not.toContain('axios text');
    expect(logged).not.toContain('body-text');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs service, status and code only, through logger.warn', async () => {
    mockGet.mockRejectedValue(axiosErr('ERR_BAD_RESPONSE', { status: 503 }));
    await expect(new NdbcService().getLatestObservations()).rejects.toThrow();
    expect(logger.warn).toHaveBeenCalledWith('NDBC request failed', {
      service: 'NDBC',
      status: 503,
      code: 'ERR_BAD_RESPONSE'
    });
    expect(warnCalls()).toHaveLength(1);
  });
});

describe('NdbcService with CACHE_ENABLED=false (G169)', () => {
  it('retains nothing, so a second call goes upstream, but still dedupes in flight', async () => {
    vi.stubEnv('CACHE_ENABLED', 'false');
    vi.resetModules();
    const { NdbcService: Fresh } = await import('../../src/services/ndbc.js');
    mockGet.mockResolvedValue({ status: 200, data: LATEST_OBS });
    const s = new Fresh();
    await s.getLatestObservations();
    await s.getLatestObservations();
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(cacheSize(s as unknown as NdbcService)).toBe(0);

    mockGet.mockClear();
    await Promise.all([s.getLatestObservations(), s.getLatestObservations()]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
