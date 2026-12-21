import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockCreate: vi.fn()
}));

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  mockCreate.mockImplementation(() => ({
    get: mockGet
  }));
  return {
    default: {
      ...actual.default,
      create: mockCreate,
      isAxiosError: actual.default.isAxiosError
    }
  };
});

import { FIRMSService, FIRMS_GLOBAL_PROBE_TIMEOUT_MS } from '../../src/services/firms.js';
import { FIRMS_PRODUCTS } from '../../src/utils/firmsProducts.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';

const N20 = FIRMS_PRODUCTS[0];
const N21 = FIRMS_PRODUCTS[1];

const MAP_VALUE = 'zz9plural-test-value';

const HEADER =
  'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight';
const ROW_A = '48.2,11.5,325.0,0.4,0.4,2026-08-13,0048,N,nominal,2.0NRT,288.0,9.7,N';
const ROW_B = '-15.8,-47.9,330.0,0.4,0.4,2026-08-13,0050,N,high,2.0NRT,290.0,12.1,N';

const HEADER_ONLY = `${HEADER}\n`;
const WITH_ROWS = `${HEADER}\n${ROW_A}\n${ROW_B}`;
const CUT_ROW = `${HEADER}\n${ROW_A}\n-15.8,-47.9,330.0,0.4,0.4,2026-08-1`;
const UNREADABLE_ROWS = `${HEADER}\nnot,a,row\nstill,not,one`;

function reply(data: string, status = 206, headers?: Record<string, string>) {
  // A 206 of the whole (short) file carries a complete Content-Range, as NASA's does.
  const length = Buffer.byteLength(data);
  const defaults: Record<string, string> =
    status === 206 && length > 0 ? { 'content-range': `bytes 0-${length - 1}/${length}` } : {};
  return Promise.resolve({ data, status, headers: headers ?? defaults });
}

function axiosError(opts: { status?: number; code?: string; message?: string }) {
  return Object.assign(new Error(opts.message ?? 'request failed'), {
    isAxiosError: true,
    code: opts.code,
    ...(opts.status !== undefined ? { response: { status: opts.status, data: '' } } : {})
  });
}

const N20_GLOBAL_URL =
  'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Global_24h.csv';

function loggedArgs(): string {
  const calls = [
    ...vi.mocked(logger.warn).mock.calls,
    ...vi.mocked(logger.info).mock.calls,
    ...vi.mocked(logger.error).mock.calls,
    ...vi.mocked(logger.debug).mock.calls
  ];
  return JSON.stringify(calls, (_k, v) => (v instanceof Error ? { message: v.message, stack: v.stack } : v));
}

describe('FIRMSService.hasGlobalDetections', () => {
  const warn = () => vi.mocked(logger.warn).mock.calls;

  beforeEach(() => {
    mockGet.mockReset();
    mockCreate.mockClear();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('pins the probe timeout literal', () => {
    expect(FIRMS_GLOBAL_PROBE_TIMEOUT_MS).toBe(10000);
  });

  it('1: a header-only 206 is false, from one ranged GET of the product Global file', async () => {
    mockGet.mockImplementation(() => reply(HEADER_ONLY));
    const service = new FIRMSService();

    expect(await service.hasGlobalDetections(N20)).toBe(false);

    expect(mockGet).toHaveBeenCalledTimes(1);
    const [url, config] = mockGet.mock.calls[0];
    expect(url).toBe(N20_GLOBAL_URL);
    expect(config.headers).toEqual({ Range: 'bytes=0-1023' });
    expect(config.timeout).toBe(10000);
  });

  it('2: rows with the last row cut mid-field are true', async () => {
    mockGet.mockImplementation(() => reply(CUT_ROW));
    const service = new FIRMSService();
    expect(await service.hasGlobalDetections(N20)).toBe(true);
  });

  it('3: a 200 whole body (Range ignored) is read the same way', async () => {
    mockGet.mockImplementationOnce(() => reply(WITH_ROWS, 200));
    const service = new FIRMSService();
    expect(await service.hasGlobalDetections(N20)).toBe(true);

    mockGet.mockImplementationOnce(() => reply(HEADER_ONLY, 200));
    expect(await service.hasGlobalDetections(N21)).toBe(false);
  });

  it('4: false and true are both cached, per product', async () => {
    mockGet.mockImplementation((url: string) =>
      reply(url.includes('noaa-20') ? HEADER_ONLY : WITH_ROWS)
    );
    const service = new FIRMSService();

    expect(await service.hasGlobalDetections(N20)).toBe(false);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(await service.hasGlobalDetections(N20)).toBe(false);
    expect(mockGet).toHaveBeenCalledTimes(1);

    expect(await service.hasGlobalDetections(N21)).toBe(true);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(await service.hasGlobalDetections(N21)).toBe(true);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['an empty string', ''],
    ['HTML', '<html><body>Maintenance</body></html>'],
    ['a header with only unreadable rows', UNREADABLE_ROWS]
  ])('5: %s is undefined, warned once, not cached', async (_name, body) => {
    mockGet.mockImplementation(() => reply(body, 200));
    const service = new FIRMSService();

    expect(await service.hasGlobalDetections(N20)).toBeUndefined();
    expect(warn()).toHaveLength(1);
    expect(warn()[0][0]).toBe('FIRMS global file check failed');
    expect(warn()[0][1]).toMatchObject({ product: 'VIIRS_NOAA20_NRT', status: 200 });

    expect(await service.hasGlobalDetections(N20)).toBeUndefined();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['ECONNABORTED', axiosError({ code: 'ECONNABORTED', message: 'timeout of 10000ms exceeded' }), undefined, 'ECONNABORTED'],
    ['no response', axiosError({ code: 'ENOTFOUND' }), undefined, 'ENOTFOUND'],
    ['416', axiosError({ status: 416 }), 416, undefined],
    ['429', axiosError({ status: 429 }), 429, undefined],
    ['503', axiosError({ status: 503 }), 503, undefined],
    ['301', axiosError({ status: 301 }), 301, undefined],
    ['oversize', axiosError({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1 exceeded' }), undefined, 'ERR_BAD_RESPONSE']
  ])('6: %s is undefined, no throw, one GET, one warn, not cached', async (_n, err, status, code) => {
    mockGet.mockImplementation(() => Promise.reject(err));
    const service = new FIRMSService();

    await expect(service.hasGlobalDetections(N20)).resolves.toBeUndefined();
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(warn()).toHaveLength(1);
    expect(warn()[0][0]).toBe('FIRMS global file check failed');
    expect(warn()[0][1]).toEqual({ product: 'VIIRS_NOAA20_NRT', status, code });

    await service.hasGlobalDetections(N20);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('7: with a map key set, no logger argument holds the key, a URL or the axios message', async () => {
    const service = new FIRMSService({ mapKey: MAP_VALUE });
    const failures = [
      reply(HEADER_ONLY),
      reply(WITH_ROWS),
      reply(''),
      Promise.reject(axiosError({ status: 503, message: `Request failed for ${N20_GLOBAL_URL}/${MAP_VALUE}` })),
      Promise.reject(axiosError({ code: 'ECONNABORTED', message: `timeout ${MAP_VALUE} https://firms.modaps.eosdis.nasa.gov` }))
    ];
    for (const next of failures) {
      mockGet.mockImplementationOnce(() => next);
      service.clearCache();
      await service.hasGlobalDetections(N20);
    }

    const logged = loggedArgs();
    expect(logged).not.toContain(MAP_VALUE);
    expect(logged).not.toContain('https://');
    expect(logged).not.toContain('firms.modaps');
    expect(logged).not.toContain('Request failed');
    expect(logged).not.toContain('timeout ');
  });

  it('9: a header-only 206 whose Content-Range says more follows is undefined, warned with 206, not cached', async () => {
    const total = Buffer.byteLength(HEADER_ONLY) + 4000;
    mockGet.mockImplementationOnce(() =>
      reply(HEADER_ONLY, 206, { 'content-range': `bytes 0-${Buffer.byteLength(HEADER_ONLY) - 1}/${total}` })
    );
    mockGet.mockImplementationOnce(() => reply(WITH_ROWS));
    const service = new FIRMSService();

    expect(await service.hasGlobalDetections(N20)).toBeUndefined();
    expect(warn()).toHaveLength(1);
    expect(warn()[0][0]).toBe('FIRMS global file check failed');
    expect(warn()[0][1]).toEqual({
      product: 'VIIRS_NOAA20_NRT',
      status: 206,
      code: 'INCOMPLETE_RANGE',
      securityEvent: true
    });

    // Nothing was cached: the next call asks again.
    expect(await service.hasGlobalDetections(N20)).toBe(true);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a missing header', {}],
    ['an unreadable header', { 'content-range': 'bytes */112' }],
    ['a range not starting at 0', { 'content-range': 'bytes 5-111/112' }],
    ['an unknown total', { 'content-range': 'bytes 0-111/*' }]
  ])('10: a header-only 206 with %s is undefined, not cached', async (_n, headers) => {
    mockGet.mockImplementation(() => reply(HEADER_ONLY, 206, headers));
    const service = new FIRMSService();
    expect(await service.hasGlobalDetections(N20)).toBeUndefined();
    expect(warn()[0][1]).toMatchObject({ status: 206, code: 'INCOMPLETE_RANGE' });
    await service.hasGlobalDetections(N20);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('11: a malformed 206 body is logged with status 206', async () => {
    mockGet.mockImplementation(() => reply('<html>Maintenance</html>', 206));
    const service = new FIRMSService();
    expect(await service.hasGlobalDetections(N20)).toBeUndefined();
    expect(warn()[0][1]).toMatchObject({ status: 206, code: 'NO_HEADER' });
  });

  it('12: a cached false expires at 30 minutes (1,800,000 ms), not before', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-21T12:00:00.000Z'));
      mockGet.mockImplementation(() => reply(HEADER_ONLY));
      const service = new FIRMSService();

      expect(await service.hasGlobalDetections(N20)).toBe(false);
      expect(mockGet).toHaveBeenCalledTimes(1);

      vi.setSystemTime(new Date('2026-12-21T12:29:59.000Z'));
      expect(await service.hasGlobalDetections(N20)).toBe(false);
      expect(mockGet).toHaveBeenCalledTimes(1);

      vi.setSystemTime(new Date('2026-12-21T12:30:01.000Z'));
      expect(await service.hasGlobalDetections(N20)).toBe(false);
      expect(mockGet).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('8: with the cache disabled, two calls make two requests', async () => {
    const config = CacheConfig as { enabled: boolean };
    const before = config.enabled;
    config.enabled = false;
    try {
      mockGet.mockImplementation(() => reply(HEADER_ONLY));
      const service = new FIRMSService();
      await service.hasGlobalDetections(N20);
      await service.hasGlobalDetections(N20);
      expect(mockGet).toHaveBeenCalledTimes(2);
      // The write guard is masked by the read guard, so pin it by what was stored.
      expect(service.getCacheStats().size).toBe(0);
    } finally {
      config.enabled = before;
    }
  });
});
