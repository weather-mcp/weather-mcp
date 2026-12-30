import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({ get: (...args: unknown[]) => mockGet(...args) }))
  }
}));

import { SpcService } from '../../src/services/spc.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { STORM_REPORT_MAX_ROWS } from '../../src/utils/stormReports.js';

const FIXTURE = readFileSync('tests/fixtures/spc-reports-250402-filtered.csv', 'utf8');
const HEADS = [
  'Time,F_Scale,Location,County,State,Lat,Lon,Comments',
  'Time,Speed,Location,County,State,Lat,Lon,Comments',
  'Time,Size,Location,County,State,Lat,Lon,Comments'
];

function axiosErr(code: string | undefined, opts: { status?: number; message?: string } = {}) {
  return Object.assign(new Error(opts.message ?? 'https://www.spc.noaa.gov/secret axios text'), {
    code,
    response: opts.status === undefined ? undefined : { status: opts.status, data: 'body-text' }
  });
}

type Svc = { reportCache: { getStats(): { size: number }; set: (...a: unknown[]) => unknown } };
function cacheSize(s: SpcService): number {
  return (s as unknown as Svc).reportCache.getStats().size;
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mockGet.mockReset();
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('SpcService.getStormReports', () => {
  it('requests the dated CSV path as text with the CSV Accept, and serves a second call from cache', async () => {
    mockGet.mockResolvedValue({ status: 200, data: FIXTURE });
    const s = new SpcService();
    const a = await s.getStormReports('2025-04-02');
    const b = await s.getStormReports('2025-04-02');
    expect(a.status).toBe('published');
    expect(b).toBe(a);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet.mock.calls[0][0]).toBe('/climo/reports/250402_rpts_filtered.csv');
    expect(mockGet.mock.calls[0][1]).toEqual({
      responseType: 'text',
      headers: { Accept: 'text/csv, text/plain;q=0.9, */*;q=0.5' }
    });
    if (a.status === 'published') expect(a.file.reports).toHaveLength(602);
  });

  it('keys each day separately', async () => {
    mockGet.mockResolvedValue({ status: 200, data: FIXTURE });
    const s = new SpcService();
    await s.getStormReports('2025-04-02');
    await s.getStormReports('2025-04-03');
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(mockGet.mock.calls[1][0]).toBe('/climo/reports/250403_rpts_filtered.csv');
  });

  it('CACHE_ENABLED=false makes two requests and writes nothing (G169)', async () => {
    vi.stubEnv('CACHE_ENABLED', 'false');
    vi.resetModules();
    const { SpcService: Fresh } = await import('../../src/services/spc.js');
    mockGet.mockResolvedValue({ status: 200, data: FIXTURE });
    const s = new Fresh();
    await s.getStormReports('2025-04-02');
    await s.getStormReports('2025-04-02');
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect((s as unknown as Svc).reportCache.getStats().size).toBe(0);
  });

  it('two concurrent cold calls make one request (G185)', async () => {
    let resolve!: (v: unknown) => void;
    mockGet.mockReturnValue(new Promise((r) => (resolve = r)));
    const s = new SpcService();
    const p1 = s.getStormReports('2025-04-02');
    const p2 = s.getStormReports('2025-04-02');
    resolve({ status: 200, data: FIXTURE });
    const [a, b] = await Promise.all([p1, p2]);
    expect(a).toBe(b);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('a rejected pull is not cached and the next call retries the upstream', async () => {
    mockGet.mockRejectedValueOnce(axiosErr('ECONNREFUSED'));
    mockGet.mockResolvedValueOnce({ status: 200, data: FIXTURE });
    const s = new SpcService();
    await expect(s.getStormReports('2025-04-02')).rejects.toThrow('Unable to connect to the SPC');
    expect((await s.getStormReports('2025-04-02')).status).toBe('published');
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('a 404 is not-published, cached, and not warned', async () => {
    mockGet.mockRejectedValue(axiosErr('ERR_BAD_REQUEST', { status: 404 }));
    const s = new SpcService();
    expect(await s.getStormReports('2010-06-01')).toEqual({ status: 'not-published' });
    expect(await s.getStormReports('2010-06-01')).toEqual({ status: 'not-published' });
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(cacheSize(s)).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['oversize', axiosErr('ERR_BAD_RESPONSE', { message: 'maxContentLength size of 1 exceeded' }), 'SPC storm reports response too large'],
    ['3xx', axiosErr('ERR_BAD_REQUEST', { status: 302 }), 'SPC storm reports redirected'],
    ['500', axiosErr('ERR_BAD_RESPONSE', { status: 500 }), 'SPC storm reports returned status 500'],
    ['403', axiosErr('ERR_BAD_REQUEST', { status: 403 }), 'SPC storm reports returned status 403'],
    ['ECONNABORTED', axiosErr('ECONNABORTED'), 'SPC storm reports request timed out'],
    ['ETIMEDOUT', axiosErr('ETIMEDOUT'), 'SPC storm reports request timed out'],
    ['ECONNREFUSED', axiosErr('ECONNREFUSED'), 'Unable to connect to the SPC'],
    ['unknown', axiosErr('EWHATEVER'), 'SPC storm reports request failed unexpectedly']
  ])('maps %s to fixed text, one request, one warn, marked logged, no leak', async (_n, err, text) => {
    mockGet.mockRejectedValue(err);
    const s = new SpcService();
    let thrown: unknown;
    try {
      await s.getStormReports('2025-04-02');
    } catch (e) {
      thrown = e;
    }
    expect((thrown as Error).message).toBe(text);
    expect(wasLogged(thrown)).toBe(true);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(cacheSize(s)).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('SPC storm reports request failed');
    const logged = JSON.stringify(warn.mock.calls);
    for (const leak of ['spc.noaa.gov', 'axios text', 'body-text', '250402', '2025-04-02']) {
      expect(logged).not.toContain(leak);
      expect((thrown as Error).message).not.toContain(leak);
    }
  });

  it('an empty body and a body missing a section reject with the parser text and are not cached (G111)', async () => {
    const s = new SpcService();
    mockGet.mockResolvedValueOnce({ status: 200, data: '' });
    await expect(s.getStormReports('2025-04-02')).rejects.toThrow('SPC storm reports file has an unexpected shape');
    mockGet.mockResolvedValueOnce({ status: 200, data: `${HEADS[0]}\n${HEADS[1]}\n` });
    await expect(s.getStormReports('2025-04-02')).rejects.toThrow('SPC storm reports file has an unexpected shape');
    expect(cacheSize(s)).toBe(0);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['with an unreadable row', 0, '2026-06-15T18:00:00Z', 15],
    ['over the row limit with an unreadable row', STORM_REPORT_MAX_ROWS, '2026-06-15T18:00:00Z', 15],
    ['with an unreadable row, on the day itself', 0, '2025-04-02T18:00:00Z', 5]
  ])('asks again soon for a file %s, and not before', async (_name, more, start, minutes) => {
    const row = '2245,100,Elk Park,Silver Bow,MT,46.1,-112.5348,(TFX)\n';
    const heads = `${HEADS[0]}\n${HEADS[1]}\n${HEADS[2]}\n`;
    const startMs = Date.parse(start);
    vi.useFakeTimers({ toFake: ['Date'], now: startMs });
    try {
      mockGet.mockResolvedValueOnce({ status: 200, data: `${heads}BAD\n${row.repeat(more)}` }).mockResolvedValue({ status: 200, data: heads + row });
      const s = new SpcService();
      expect(await s.getStormReports('2025-04-02')).toMatchObject({ file: { reports: [], trimmed: more > 0 } });
      vi.setSystemTime(startMs + minutes * 60_000 - 1);
      await s.getStormReports('2025-04-02');
      expect(mockGet).toHaveBeenCalledTimes(1);
      vi.setSystemTime(startMs + minutes * 60_000 + 1);
      expect(await s.getStormReports('2025-04-02')).toMatchObject({ file: { skippedRows: 0, reports: [{ location: 'Elk Park' }] } });
      expect(mockGet).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the final TTL three days after the report day and the filling TTL on it', async () => {
    mockGet.mockResolvedValue({ status: 200, data: FIXTURE });
    for (const [nowMs, expected] of [
      [Date.UTC(2025, 3, 5, 13, 0, 0), CacheConfig.ttl.stormReportsFinal],
      [Date.UTC(2025, 3, 2, 15, 0, 0), CacheConfig.ttl.stormReportsFilling]
    ] as const) {
      const s = new SpcService();
      const set = vi.spyOn((s as unknown as Svc).reportCache, 'set');
      await s.getStormReports('2025-04-02', nowMs);
      expect(set.mock.calls[0][2]).toBe(expected);
    }
    expect(CacheConfig.ttl.stormReportsFinal).toBe(24 * 3_600_000);
    expect(CacheConfig.ttl.stormReportsFilling).toBe(5 * 60_000);
  });

  it('a file over the row cap yields no reports, the trim flag and one securityEvent warn', async () => {
    const rows = Array.from({ length: STORM_REPORT_MAX_ROWS + 1 }, (_, i) => `1300,60,P${i},C,KS,38,-95,c`);
    mockGet.mockResolvedValue({ status: 200, data: [HEADS[0], HEADS[1], ...rows, HEADS[2]].join('\n') });
    const s = new SpcService();
    const r = await s.getStormReports('2025-04-02');
    expect(r.status === 'published' && r.file.trimmed && r.file.reports.length === 0).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][1]).toEqual({ service: 'SPC', maxRows: 5000, securityEvent: true });
  });

  it('rejects an invalid reportDay before any request', async () => {
    const s = new SpcService();
    for (const bad of ['2025-4-2', '20250402', '', 'x', '2025-04-02T00:00', undefined as unknown as string]) {
      await expect(s.getStormReports(bad)).rejects.toThrow('SPC storm reports date is invalid');
    }
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('bounds the report cache at 64 entries, independent of CACHE_MAX_SIZE', async () => {
    mockGet.mockResolvedValue({ status: 200, data: `${HEADS.join('\n')}\n` });
    const s = new SpcService();
    for (let i = 0; i < 70; i += 1) {
      const d = new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10);
      await s.getStormReports(d);
    }
    expect(cacheSize(s)).toBe(64);
  });

  it('leaves the outlook strings byte-identical', async () => {
    mockGet.mockRejectedValue(axiosErr('ECONNABORTED'));
    await expect(new SpcService().getDayOutlook(1)).rejects.toThrow(/^SPC outlook request timed out$/);
    mockGet.mockRejectedValue(axiosErr('ERR_BAD_RESPONSE', { status: 500 }));
    await expect(new SpcService().getDayOutlook(1)).rejects.toThrow(/^SPC outlook returned status 500$/);
  });
});
