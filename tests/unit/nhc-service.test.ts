import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet, mockCreate } = vi.hoisted(() => ({ mockGet: vi.fn(), mockCreate: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: (...args: unknown[]) => {
      mockCreate(...args);
      return { get: (...a: unknown[]) => mockGet(...a) };
    }
  }
}));

import { NhcService } from '../../src/services/nhc.js';
import { logger } from '../../src/utils/logger.js';
import { CacheConfig } from '../../src/config/cache.js';

const fixture = (name: string): string => new URL(`../fixtures/${name}`, import.meta.url).pathname;

const EMPTY_FEED = JSON.parse(readFileSync(fixture('nhc-current-storms-empty.json'), 'utf-8')) as unknown;
const FEED_2024 = JSON.parse(readFileSync(fixture('nhc-current-storms-20240927.json'), 'utf-8')) as {
  activeStorms: Array<Record<string, unknown>>;
};

const CONE_FILE = 'AL092024_016Aadv_CONE.kmz';
const CONE_URL = `https://www.nhc.noaa.gov/storm_graphics/api/${CONE_FILE}`;

/** The real Helene cone as the http adapter's `arraybuffer` answer would hand it over. */
function coneArrayBuffer(): ArrayBuffer {
  const buf = readFileSync(fixture('nhc-cone-al092024-016Aadv.kmz'));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

function axiosErr(code: string | undefined, opts: { status?: number; message?: string } = {}) {
  return Object.assign(
    new Error(opts.message ?? `${CONE_URL} secret axios text`),
    {
      code,
      response: opts.status === undefined ? undefined : { status: opts.status, data: 'body-text' }
    }
  );
}

interface CacheView {
  getStats(): { size: number };
}
function feedCacheSize(s: unknown): number {
  return (s as { feedCache: CacheView }).feedCache.getStats().size;
}
function coneCacheSize(s: unknown): number {
  return (s as { coneCache: CacheView }).coneCache.getStats().size;
}

function loggedText(): string {
  return JSON.stringify([
    (logger.error as unknown as { mock: { calls: unknown[] } }).mock.calls,
    (logger.warn as unknown as { mock: { calls: unknown[] } }).mock.calls
  ]);
}

beforeEach(() => {
  mockGet.mockReset();
  mockCreate.mockReset();
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('NhcService client', () => {
  it('builds one bounded client on the NHC host', () => {
    new NhcService();
    expect(mockCreate).toHaveBeenCalledTimes(1);
    const config = mockCreate.mock.calls[0][0] as Record<string, unknown>;
    expect(config.baseURL).toBe('https://www.nhc.noaa.gov');
    expect(config.maxRedirects).toBe(0);
    expect(config.maxContentLength).toBe(1024 * 1024);
    expect(typeof config.adapter).toBe('function');
    expect((config.headers as Record<string, string>)['User-Agent']).toMatch(
      /^weather-mcp\/\S+ \(\+https:\/\/github\.com\/weather-mcp\/weather-mcp\)$/
    );
  });

  it('names the NHC host exactly once in its source (the cone path is relative to it)', () => {
    const src = readFileSync(new URL('../../src/services/nhc.ts', import.meta.url), 'utf-8');
    expect(src.match(/www\.nhc\.noaa\.gov/g)).toHaveLength(1);
  });

  it('pins the cone TTL to one day', () => {
    expect(CacheConfig.ttl.tropicalConeFile).toBe(24 * 60 * 60 * 1000);
  });
});

describe('NhcService.getActiveStorms', () => {
  it('requests the feed once and caches the parsed answer under the alerts TTL', async () => {
    mockGet.mockResolvedValue({ status: 200, data: EMPTY_FEED });
    const s = new NhcService();
    const a = await s.getActiveStorms();
    const b = await s.getActiveStorms();
    expect(a).toEqual({ storms: [], trimmed: false });
    expect(b).toBe(a);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet.mock.calls[0][0]).toBe('/CurrentStorms.json');
    const opts = mockGet.mock.calls[0][1] as Record<string, unknown>;
    expect(opts.responseType).toBeUndefined();
  });

  it('stores the feed with CacheConfig.ttl.alerts', async () => {
    mockGet.mockResolvedValue({ status: 200, data: EMPTY_FEED });
    const s = new NhcService();
    const setSpy = vi.spyOn((s as unknown as { feedCache: { set: (...a: unknown[]) => void } }).feedCache, 'set');
    await s.getActiveStorms();
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy.mock.calls[0][2]).toBe(CacheConfig.ttl.alerts);
  });

  it('parses the 2024 capture to its three storms', async () => {
    mockGet.mockResolvedValue({ status: 200, data: FEED_2024 });
    const { storms, trimmed } = await new NhcService().getActiveStorms();
    expect(trimmed).toBe(false);
    expect(storms.map((x) => x.id)).toEqual(['al092024', 'al102024', 'ep102024']);
  });

  it('shares one request between two cold concurrent callers', async () => {
    let resolve!: (v: unknown) => void;
    mockGet.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const s = new NhcService();
    const p1 = s.getActiveStorms();
    const p2 = s.getActiveStorms();
    resolve({ status: 200, data: EMPTY_FEED });
    const [a, b] = await Promise.all([p1, p2]);
    expect(a).toBe(b);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['empty string', ''],
    ['null', null],
    ['HTML string', '<html><body>maintenance</body></html>'],
    ['empty object', {}],
    ['activeStorms object', { activeStorms: {} }]
  ])('refuses a %s body and does not cache it', async (_n, data) => {
    mockGet.mockResolvedValue({ status: 200, data });
    const s = new NhcService();
    await expect(s.getActiveStorms()).rejects.toThrow(/^NHC storm feed returned an unexpected shape$/);
    expect(feedCacheSize(s)).toBe(0);
    await expect(s.getActiveStorms()).rejects.toThrow();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('warns once with securityEvent on a trimmed feed, and still caches it', async () => {
    const base = FEED_2024.activeStorms[0];
    const many = Array.from({ length: 31 }, (_v, i) => ({ ...base, id: `al${String(i).padStart(2, '0')}2024` }));
    mockGet.mockResolvedValue({ status: 200, data: { activeStorms: many } });
    const s = new NhcService();
    const parsed = await s.getActiveStorms();
    expect(parsed.trimmed).toBe(true);
    expect(parsed.storms).toHaveLength(30);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('NHC storm feed trimmed to the record cap', {
      service: 'NHC',
      cap: 30,
      securityEvent: true
    });
    await s.getActiveStorms();
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(feedCacheSize(s)).toBe(1);
  });

  it('does not warn on an untrimmed feed', async () => {
    mockGet.mockResolvedValue({ status: 200, data: FEED_2024 });
    await new NhcService().getActiveStorms();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['oversize', axiosErr('ERR_BAD_RESPONSE', { message: 'maxContentLength size of 1 exceeded' }), 'NHC storm feed response too large'],
    ['3xx', axiosErr('ERR_BAD_REQUEST', { status: 301 }), 'NHC storm feed redirected'],
    ['404', axiosErr('ERR_BAD_REQUEST', { status: 404 }), 'NHC storm feed is not available'],
    ['500', axiosErr('ERR_BAD_RESPONSE', { status: 500 }), 'NHC storm feed is not available'],
    ['ECONNABORTED', axiosErr('ECONNABORTED'), 'NHC storm feed request timed out'],
    ['ETIMEDOUT', axiosErr('ETIMEDOUT'), 'NHC storm feed request timed out'],
    ['ERR_CANCELED', axiosErr('ERR_CANCELED'), 'NHC storm feed request timed out'],
    ['ECONNREFUSED', axiosErr('ECONNREFUSED'), 'Unable to connect to the NHC'],
    ['EHOSTUNREACH', axiosErr('EHOSTUNREACH'), 'Unable to connect to the NHC'],
    ['unknown', axiosErr('EWHATEVER'), 'NHC storm feed is not available']
  ])('maps %s to a fixed text with one request, no cache and no leak', async (_n, err, text) => {
    mockGet.mockRejectedValue(err);
    const s = new NhcService();
    const failure = await s.getActiveStorms().then(
      () => undefined,
      (e: unknown) => e
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(text);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(feedCacheSize(s)).toBe(0);
    const logged = loggedText();
    expect(logged).not.toContain('nhc.noaa.gov');
    expect(logged).not.toContain('axios text');
    expect(logged).not.toContain('body-text');
    expect(logged).not.toContain('CurrentStorms');
  });

  it('logs status and code only, through the empty Error slot', async () => {
    mockGet.mockRejectedValue(axiosErr('ERR_BAD_RESPONSE', { status: 503 }));
    await expect(new NhcService().getActiveStorms()).rejects.toThrow();
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith('NHC request failed', undefined, {
      service: 'NHC',
      status: 503,
      code: 'ERR_BAD_RESPONSE'
    });
  });

  it('does not cache a failure: the next call goes upstream again', async () => {
    mockGet.mockRejectedValueOnce(axiosErr('ECONNREFUSED')).mockResolvedValueOnce({ status: 200, data: EMPTY_FEED });
    const s = new NhcService();
    await expect(s.getActiveStorms()).rejects.toThrow();
    await expect(s.getActiveStorms()).resolves.toEqual({ storms: [], trimmed: false });
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});

describe('NhcService.getCone', () => {
  it('requests the matched path relative to baseURL as an arraybuffer and parses the real cone', async () => {
    mockGet.mockResolvedValue({ status: 200, data: coneArrayBuffer() });
    const s = new NhcService();
    const rings = await s.getCone(CONE_URL);
    expect(rings.length).toBeGreaterThanOrEqual(1);
    expect(rings[0].length).toBeGreaterThanOrEqual(4);
    // [lat, lon] order: Helene's cone lies over the south-eastern US and Gulf.
    const [lat, lon] = rings[0][0];
    expect(lat).toBeGreaterThan(15);
    expect(lat).toBeLessThan(50);
    expect(lon).toBeLessThan(-60);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet.mock.calls[0][0]).toBe(`/storm_graphics/api/${CONE_FILE}`);
    const opts = mockGet.mock.calls[0][1] as Record<string, unknown>;
    expect(opts.responseType).toBe('arraybuffer');
  });

  it('accepts a Buffer body too (what the node http adapter hands back)', async () => {
    mockGet.mockResolvedValue({ status: 200, data: readFileSync(fixture('nhc-cone-al092024-016Aadv.kmz')) });
    const rings = await new NhcService().getCone(CONE_URL);
    expect(rings.length).toBeGreaterThanOrEqual(1);
  });

  it('caches the rings by file name under tropicalConeFile; a second call makes no request', async () => {
    mockGet.mockResolvedValue({ status: 200, data: coneArrayBuffer() });
    const s = new NhcService();
    const setSpy = vi.spyOn((s as unknown as { coneCache: { set: (...a: unknown[]) => void } }).coneCache, 'set');
    const a = await s.getCone(CONE_URL);
    const b = await s.getCone(CONE_URL);
    expect(b).toBe(a);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy.mock.calls[0][0]).toBe(`nhc:cone:${CONE_FILE}`);
    expect(setSpy.mock.calls[0][2]).toBe(CacheConfig.ttl.tropicalConeFile);
  });

  it('shares one request between two cold concurrent callers of one cone', async () => {
    let resolve!: (v: unknown) => void;
    mockGet.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const s = new NhcService();
    const p1 = s.getCone(CONE_URL);
    const p2 = s.getCone(CONE_URL);
    resolve({ status: 200, data: coneArrayBuffer() });
    const [a, b] = await Promise.all([p1, p2]);
    expect(a).toBe(b);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['plain http', 'http://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_CONE.kmz'],
    ['look-alike host', 'https://www.nhc.noaa.gov.evil.example/storm_graphics/api/AL092024_016Aadv_CONE.kmz'],
    ['query string', `${CONE_URL}?x=1`],
    ['track product', 'https://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_TRACK.kmz'],
    ['loopback', 'https://127.0.0.1/storm_graphics/api/AL092024_016Aadv_CONE.kmz'],
    ['empty', '']
  ])('refuses a %s URL with zero requests', async (_n, url) => {
    const s = new NhcService();
    await expect(s.getCone(url)).rejects.toThrow(/^NHC forecast cone URL was refused$/);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('refuses a non-string URL with zero requests', async () => {
    const s = new NhcService();
    await expect(s.getCone(42 as unknown as string)).rejects.toThrow(/^NHC forecast cone URL was refused$/);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('treats a 200 HTML page as a cone failure, not zero rings, and does not cache it', async () => {
    const html = new TextEncoder().encode('<html><body>Page not found</body></html>');
    mockGet.mockResolvedValue({ status: 200, data: html.buffer });
    const s = new NhcService();
    await expect(s.getCone(CONE_URL)).rejects.toThrow(/^KMZ archive is malformed$/);
    expect(coneCacheSize(s)).toBe(0);
  });

  it('treats a string or object body as a cone failure', async () => {
    mockGet.mockResolvedValueOnce({ status: 200, data: 'PK not bytes' });
    mockGet.mockResolvedValueOnce({ status: 200, data: {} });
    const s = new NhcService();
    await expect(s.getCone(CONE_URL)).rejects.toThrow(/^NHC forecast cone returned an unexpected body$/);
    await expect(s.getCone(CONE_URL)).rejects.toThrow(/^NHC forecast cone returned an unexpected body$/);
    expect(coneCacheSize(s)).toBe(0);
  });

  it.each([
    ['oversize', axiosErr('ERR_BAD_RESPONSE', { message: 'maxContentLength size of 1 exceeded' }), 'NHC forecast cone response too large'],
    ['3xx', axiosErr('ERR_BAD_REQUEST', { status: 302 }), 'NHC forecast cone redirected'],
    ['404', axiosErr('ERR_BAD_REQUEST', { status: 404 }), 'NHC forecast cone is not available'],
    ['500', axiosErr('ERR_BAD_RESPONSE', { status: 500 }), 'NHC forecast cone is not available'],
    ['ECONNABORTED', axiosErr('ECONNABORTED'), 'NHC forecast cone request timed out'],
    ['ETIMEDOUT', axiosErr('ETIMEDOUT'), 'NHC forecast cone request timed out'],
    ['ECONNREFUSED', axiosErr('ECONNREFUSED'), 'Unable to connect to the NHC'],
    ['EHOSTUNREACH', axiosErr('EHOSTUNREACH'), 'Unable to connect to the NHC'],
    ['unknown', axiosErr('EWHATEVER'), 'NHC forecast cone is not available']
  ])('maps %s to a fixed text with one request, no cache and no file name', async (_n, err, text) => {
    mockGet.mockRejectedValue(err);
    const s = new NhcService();
    const failure = await s.getCone(CONE_URL).then(
      () => undefined,
      (e: unknown) => e
    );
    expect((failure as Error).message).toBe(text);
    expect((failure as Error).message).not.toContain(CONE_FILE);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(coneCacheSize(s)).toBe(0);
    const logged = loggedText();
    expect(logged).not.toContain('nhc.noaa.gov');
    expect(logged).not.toContain(CONE_FILE);
    expect(logged).not.toContain('AL092024');
    expect(logged).not.toContain('axios text');
  });

  it('does not cache a failed cone: the next call goes upstream again', async () => {
    mockGet
      .mockRejectedValueOnce(axiosErr('ETIMEDOUT'))
      .mockResolvedValueOnce({ status: 200, data: coneArrayBuffer() });
    const s = new NhcService();
    await expect(s.getCone(CONE_URL)).rejects.toThrow();
    await expect(s.getCone(CONE_URL)).resolves.toBeDefined();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('keeps separate cones under separate keys', async () => {
    mockGet.mockResolvedValueOnce({ status: 200, data: coneArrayBuffer() });
    const other = readFileSync(fixture('nhc-cone-al102024-006adv.kmz'));
    mockGet.mockResolvedValueOnce({ status: 200, data: other });
    const s = new NhcService();
    await s.getCone(CONE_URL);
    await s.getCone('https://www.nhc.noaa.gov/storm_graphics/api/AL102024_006adv_CONE.kmz');
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(mockGet.mock.calls[1][0]).toBe('/storm_graphics/api/AL102024_006adv_CONE.kmz');
  });
});

describe('NhcService with CACHE_ENABLED=false', () => {
  it('retains no feed, goes upstream each call, but still dedupes in flight', async () => {
    vi.stubEnv('CACHE_ENABLED', 'false');
    vi.resetModules();
    const { NhcService: Fresh } = await import('../../src/services/nhc.js');
    mockGet.mockResolvedValue({ status: 200, data: EMPTY_FEED });
    const s = new Fresh();
    await s.getActiveStorms();
    expect(feedCacheSize(s)).toBe(0);
    await s.getActiveStorms();
    expect(mockGet).toHaveBeenCalledTimes(2);

    mockGet.mockClear();
    await Promise.all([s.getActiveStorms(), s.getActiveStorms()]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('retains no cone, goes upstream each call, but still dedupes in flight', async () => {
    vi.stubEnv('CACHE_ENABLED', 'false');
    vi.resetModules();
    const { NhcService: Fresh } = await import('../../src/services/nhc.js');
    mockGet.mockImplementation(() => Promise.resolve({ status: 200, data: coneArrayBuffer() }));
    const s = new Fresh();
    await s.getCone(CONE_URL);
    expect(coneCacheSize(s)).toBe(0);
    await s.getCone(CONE_URL);
    expect(mockGet).toHaveBeenCalledTimes(2);

    mockGet.mockClear();
    await Promise.all([s.getCone(CONE_URL), s.getCone(CONE_URL)]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
