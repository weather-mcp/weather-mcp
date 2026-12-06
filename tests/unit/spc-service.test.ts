import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({ get: (...args: unknown[]) => mockGet(...args) }))
  }
}));

import { SpcService } from '../../src/services/spc.js';
import { logger } from '../../src/utils/logger.js';

const GOOD = { type: 'FeatureCollection', features: [] };

function axiosErr(code: string | undefined, opts: { status?: number; message?: string } = {}) {
  return Object.assign(new Error(opts.message ?? 'https://www.spc.noaa.gov/secret axios text'), {
    code,
    response: opts.status === undefined ? undefined : { status: opts.status, data: 'body-text' }
  });
}

function cacheSize(s: SpcService): number {
  return (s as unknown as { cache: { getStats(): { size: number } } }).cache.getStats().size;
}

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('SpcService', () => {
  it('requests the day file path once and caches the parsed file', async () => {
    mockGet.mockResolvedValue({ status: 200, data: GOOD });
    const s = new SpcService();
    const a = await s.getDayOutlook(2);
    const b = await s.getDayOutlook(2);
    expect(a).toEqual({ features: [] });
    expect(b).toBe(a);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet.mock.calls[0][0]).toBe('/products/outlook/day2otlk_cat.lyr.geojson');
  });

  it.each([
    ['oversize', axiosErr('ERR_BAD_RESPONSE', { message: 'maxContentLength size of 1 exceeded' }), 'SPC outlook response too large'],
    ['3xx', axiosErr('ERR_BAD_REQUEST', { status: 302 }), 'SPC outlook redirected'],
    ['500', axiosErr('ERR_BAD_RESPONSE', { status: 500 }), 'SPC outlook returned status 500'],
    ['404', axiosErr('ERR_BAD_REQUEST', { status: 404 }), 'SPC outlook returned status 404'],
    ['ECONNABORTED', axiosErr('ECONNABORTED'), 'SPC outlook request timed out'],
    ['ETIMEDOUT', axiosErr('ETIMEDOUT'), 'SPC outlook request timed out'],
    ['ERR_CANCELED', axiosErr('ERR_CANCELED'), 'SPC outlook request timed out'],
    ['ECONNREFUSED', axiosErr('ECONNREFUSED'), 'Unable to connect to the SPC'],
    ['EHOSTUNREACH', axiosErr('EHOSTUNREACH'), 'Unable to connect to the SPC'],
    ['unknown', axiosErr('EWHATEVER'), 'SPC outlook request failed unexpectedly']
  ])('maps %s to a fixed text with one request and no leak', async (_n, err, text) => {
    mockGet.mockRejectedValue(err);
    const s = new SpcService();
    await expect(s.getDayOutlook(1)).rejects.toThrow(new RegExp(`^${text}$`));
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(cacheSize(s)).toBe(0);
    const logged = JSON.stringify((logger.error as unknown as { mock: { calls: unknown[] } }).mock.calls);
    expect(logged).not.toContain('spc.noaa.gov');
    expect(logged).not.toContain('axios text');
    expect(logged).not.toContain('body-text');
  });

  it('logs status and code only', async () => {
    mockGet.mockRejectedValue(axiosErr('ERR_BAD_RESPONSE', { status: 503 }));
    await expect(new SpcService().getDayOutlook(1)).rejects.toThrow();
    expect(logger.error).toHaveBeenCalledWith('SPC outlook request failed', undefined, {
      service: 'SPC',
      status: 503,
      code: 'ERR_BAD_RESPONSE'
    });
  });

  it.each([
    ['empty string', ''],
    ['null', null],
    ['HTML string', '<html><body>maintenance</body></html>'],
    ['empty object', {}]
  ])('refuses a %s body and does not cache it', async (_n, data) => {
    mockGet.mockResolvedValue({ status: 200, data });
    const s = new SpcService();
    await expect(s.getDayOutlook(1)).rejects.toThrow(/^SPC outlook is not a/);
    expect(cacheSize(s)).toBe(0);
    await expect(s.getDayOutlook(1)).rejects.toThrow();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('dedupes concurrent same-day pulls and releases the slot after a failure', async () => {
    let resolve!: (v: unknown) => void;
    mockGet.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const s = new SpcService();
    const p1 = s.getDayOutlook(3);
    const p2 = s.getDayOutlook(3);
    resolve({ status: 200, data: GOOD });
    await Promise.all([p1, p2]);
    expect(mockGet).toHaveBeenCalledTimes(1);

    mockGet.mockReset();
    mockGet.mockRejectedValueOnce(axiosErr('ECONNREFUSED')).mockResolvedValueOnce({ status: 200, data: GOOD });
    const t = new SpcService();
    await expect(t.getDayOutlook(1)).rejects.toThrow();
    await expect(t.getDayOutlook(1)).resolves.toBeDefined();
  });

  it('keeps separate days under separate keys', async () => {
    mockGet.mockResolvedValue({ status: 200, data: GOOD });
    const s = new SpcService();
    await s.getDayOutlook(1);
    await s.getDayOutlook(2);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});

describe('SpcService with CACHE_ENABLED=false', () => {
  it('retains nothing, makes two requests, but still dedupes in flight', async () => {
    vi.stubEnv('CACHE_ENABLED', 'false');
    vi.resetModules();
    const { SpcService: Fresh } = await import('../../src/services/spc.js');
    mockGet.mockResolvedValue({ status: 200, data: GOOD });
    const s = new Fresh();
    await s.getDayOutlook(1);
    expect(cacheSize(s as unknown as SpcService)).toBe(0);
    await s.getDayOutlook(1);
    expect(mockGet).toHaveBeenCalledTimes(2);

    mockGet.mockReset();
    mockGet.mockResolvedValue({ status: 200, data: GOOD });
    await Promise.all([s.getDayOutlook(2), s.getDayOutlook(2)]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
