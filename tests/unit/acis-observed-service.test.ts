import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockPost, mockUse } = vi.hoisted(() => ({
  mockPost: vi.fn(),
  mockUse: vi.fn()
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      post: mockPost,
      defaults: { headers: { common: {} as Record<string, string> } },
      interceptors: { response: { use: mockUse } }
    }))
  }
}));

import { AcisService } from '../../src/services/acis.js';
import { CacheConfig } from '../../src/config/cache.js';
import { Cache } from '../../src/utils/cache.js';
import { buildNormalsBbox } from '../../src/utils/acisNormals.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const STATIONS = fixture('acis-multistn-boulder-smry.json');
const DCA = fixture('acis-stndata-dca-observed.json');
const ARBORETUM = fixture('acis-stndata-accumulated.json');
/** DCA with its `meta` removed: a reply that names no station is accepted for any requested sid. */
const DCA_NO_META = { ...(DCA as Record<string, unknown>), meta: undefined };

describe('AcisService observed days', () => {
  const savedEnabled = CacheConfig.enabled;
  let service: AcisService;

  beforeEach(() => {
    mockPost.mockReset();
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new AcisService();
  });
  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('findObservedStations', () => {
    it('posts the box around the rounded point with the two count elements and a 5 s cap', async () => {
      mockPost.mockResolvedValue({ data: STATIONS });
      const list = await service.findObservedStations(40.01234, -105.27891, '2026-11-01', '2026-11-30');
      expect(list.length).toBeGreaterThan(0);
      const [url, body, config] = mockPost.mock.calls[0];
      expect(url).toBe('/MultiStnData');
      expect(body).toEqual({
        bbox: buildNormalsBbox(40.01, -105.28),
        sdate: '2026-11-01',
        edate: '2026-11-30',
        elems: [
          { name: 'maxt', smry: 'cnt_ge_-99', smry_only: 1 },
          { name: 'pcpn', smry: 'cnt_ge_0', smry_only: 1 }
        ],
        meta: 'name,sids,ll,elev'
      });
      expect(config).toEqual({ timeout: 5000 });
    });

    it('caps the per-request timeout at the configured timeout when that is shorter', async () => {
      mockPost.mockResolvedValue({ data: { data: [] } });
      await new AcisService({ timeout: 1000 }).findObservedStations(10.5, -100.5, '2026-11-01', '2026-11-30');
      expect(mockPost.mock.calls[0][2]).toEqual({ timeout: 1000 });
    });

    it('serves a second identical call from cache, and a different range re-requests', async () => {
      mockPost.mockResolvedValue({ data: STATIONS });
      await service.findObservedStations(40.015, -105.27, '2026-11-01', '2026-11-30');
      await service.findObservedStations(40.015, -105.27, '2026-11-01', '2026-11-30');
      expect(mockPost).toHaveBeenCalledTimes(1);
      await service.findObservedStations(40.015, -105.27, '2026-11-01', '2026-11-29');
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('makes one upstream call for two concurrent cold callers', async () => {
      let release: (v: unknown) => void = () => undefined;
      mockPost.mockReturnValue(new Promise(r => { release = r; }));
      const a = service.findObservedStations(40.015, -105.27, '2026-11-01', '2026-11-30');
      const b = service.findObservedStations(40.015, -105.27, '2026-11-01', '2026-11-30');
      release({ data: STATIONS });
      const [ra, rb] = await Promise.all([a, b]);
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(ra).toEqual(rb);
    });

    it('caches an empty list (none-here)', async () => {
      mockPost.mockResolvedValue({ data: { data: [] } });
      expect(await service.findObservedStations(40.9, -119.1, '2026-11-01', '2026-11-30')).toEqual([]);
      expect(await service.findObservedStations(40.9, -119.1, '2026-11-01', '2026-11-30')).toEqual([]);
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('throws on a non-empty list with no usable entry and caches nothing; the same key recovers (codex-M5)', async () => {
      mockPost.mockResolvedValueOnce({
        data: { data: [null, { meta: { sids: ['A 2'], ll: 'malformed' }, smry: ['1', '1'] }] }
      });
      await expect(service.findObservedStations(42.1, -101.1, '2025-01-05', '2025-01-05'))
        .rejects.toThrow('Malformed ACIS MultiStnData response');
      mockPost.mockResolvedValueOnce({
        data: { data: [{ meta: { name: 'RECOVERED', sids: ['A 2'], ll: [-101.1, 42.1] }, smry: ['1', '1'] }] }
      });
      const list = await service.findObservedStations(42.1, -101.1, '2025-01-05', '2025-01-05');
      expect(list.map(c => c.name)).toEqual(['RECOVERED']);
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('throws on an error body and caches nothing; the next call re-requests', async () => {
      mockPost.mockResolvedValueOnce({ data: { error: 'bad args' } });
      await expect(service.findObservedStations(41.1, -100.1, '2026-11-01', '2026-11-30'))
        .rejects.toThrow('Malformed ACIS MultiStnData response');
      mockPost.mockResolvedValueOnce({ data: { data: [] } });
      expect(await service.findObservedStations(41.1, -100.1, '2026-11-01', '2026-11-30')).toEqual([]);
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('writes nothing and always requests when the cache is disabled', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockPost.mockResolvedValue({ data: { data: [] } });
      await service.findObservedStations(43.1, -100.1, '2026-11-01', '2026-11-30');
      await service.findObservedStations(43.1, -100.1, '2026-11-01', '2026-11-30');
      expect(mockPost).toHaveBeenCalledTimes(2);
      (CacheConfig as { enabled: boolean }).enabled = true;
      await service.findObservedStations(43.1, -100.1, '2026-11-01', '2026-11-30');
      await service.findObservedStations(43.1, -100.1, '2026-11-01', '2026-11-30');
      expect(mockPost).toHaveBeenCalledTimes(3);
    });

    it('caches a recent range for an hour and a finalised range forever (G7)', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
      const set = vi.spyOn(Cache.prototype, 'set');
      mockPost.mockResolvedValue({ data: { data: [] } });
      await service.findObservedStations(40.1, -100.1, '2026-11-28', '2026-12-04');
      await service.findObservedStations(40.2, -100.2, '2026-10-01', '2026-10-31');
      expect(set.mock.calls[0][2]).toBe(CacheConfig.ttl.recentHistorical);
      expect(set.mock.calls[1][2]).toBe(CacheConfig.ttl.historicalData);
      expect(CacheConfig.ttl.recentHistorical).not.toBe(CacheConfig.ttl.historicalData);
    });
  });

  describe('getObservedDays', () => {
    it('posts the station id, the range and the five elements with a 5 s cap', async () => {
      mockPost.mockResolvedValue({ data: DCA });
      const days = await service.getObservedDays('DCAthr 9', '2026-11-28', '2026-12-04');
      expect(days).toHaveLength(7);
      const [url, body, config] = mockPost.mock.calls[0];
      expect(url).toBe('/StnData');
      expect(body).toEqual({
        sid: 'DCAthr 9',
        sdate: '2026-11-28',
        edate: '2026-12-04',
        elems: 'maxt,mint,pcpn,snow,snwd',
        meta: 'sids'
      });
      expect(config).toEqual({ timeout: 5000 });
    });

    it('serves a second identical call from cache', async () => {
      mockPost.mockResolvedValue({ data: DCA });
      await service.getObservedDays('DCAthr 9', '2026-11-28', '2026-12-04');
      await service.getObservedDays('DCAthr 9', '2026-11-28', '2026-12-04');
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('makes one upstream call for two concurrent cold callers', async () => {
      let release: (v: unknown) => void = () => undefined;
      mockPost.mockReturnValue(new Promise(r => { release = r; }));
      const a = service.getObservedDays('DCAthr 9', '2026-11-28', '2026-12-04');
      const b = service.getObservedDays('DCAthr 9', '2026-11-28', '2026-12-04');
      release({ data: DCA });
      await Promise.all([a, b]);
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('gives two tuples whose naive colon join collides different keys (G5)', async () => {
      mockPost.mockResolvedValue({ data: DCA_NO_META });
      await service.getObservedDays('p:q', '2026-11-28', '2026-12-04');
      // naive join of ('p', 'q:2026-11-28', '2026-12-04') equals that of ('p:q', '2026-11-28', '2026-12-04')
      mockPost.mockResolvedValueOnce({ data: { data: [] } });
      await expect(service.getObservedDays('p', 'q:2026-11-28', '2026-12-04')).rejects.toThrow();
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('caches a recent range for an hour and a finalised range forever (G7)', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
      const set = vi.spyOn(Cache.prototype, 'set');
      mockPost.mockResolvedValueOnce({ data: DCA });
      await service.getObservedDays('DCAthr 9', '2026-11-28', '2026-12-04');
      mockPost.mockResolvedValueOnce({ data: ARBORETUM });
      await service.getObservedDays('USC00186350', '2026-09-15', '2026-09-25');
      expect(set.mock.calls[0][2]).toBe(CacheConfig.ttl.recentHistorical);
      expect(set.mock.calls[1][2]).toBe(CacheConfig.ttl.historicalData);
    });

    it('throws on an error body and caches nothing; the next call re-requests', async () => {
      mockPost.mockResolvedValueOnce({ data: { error: 'no data available' } });
      await expect(service.getObservedDays('DCAthr 9', '2026-11-28', '2026-12-04')).rejects.toThrow('Malformed ACIS StnData response');
      mockPost.mockResolvedValueOnce({ data: DCA });
      await service.getObservedDays('DCAthr 9', '2026-11-28', '2026-12-04');
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('writes nothing when the cache is disabled', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockPost.mockResolvedValue({ data: DCA });
      await service.getObservedDays('DCAthr 9', '2026-11-28', '2026-12-04');
      await service.getObservedDays('DCAthr 9', '2026-11-28', '2026-12-04');
      expect(mockPost).toHaveBeenCalledTimes(2);
      (CacheConfig as { enabled: boolean }).enabled = true;
      await service.getObservedDays('DCAthr 9', '2026-11-28', '2026-12-04');
      await service.getObservedDays('DCAthr 9', '2026-11-28', '2026-12-04');
      expect(mockPost).toHaveBeenCalledTimes(3);
    });
  });
});

describe('AcisService getObservedDays reply station check', () => {
  const savedEnabled = CacheConfig.enabled;
  const withMeta = (meta: unknown): { data: unknown } => ({
    data: { ...(DCA as Record<string, unknown>), meta }
  });
  const call = (s: AcisService, sid = 'DCAthr 9') => s.getObservedDays(sid, '2026-11-28', '2026-12-04');
  let service: AcisService;

  beforeEach(() => {
    mockPost.mockReset();
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new AcisService();
  });
  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
  });

  it('requests meta sids in the StnData body', async () => {
    mockPost.mockResolvedValue({ data: DCA });
    await call(service);
    expect((mockPost.mock.calls[0][1] as Record<string, unknown>).meta).toBe('sids');
  });

  it('accepts a sid the fixture lists', async () => {
    mockPost.mockResolvedValue({ data: DCA });
    await expect(call(service)).resolves.toBeDefined();
  });

  it('accepts a matching id part under a different type suffix', async () => {
    mockPost.mockResolvedValue(withMeta({ sids: ['DCAthr 3'] }));
    await expect(call(service)).resolves.toBeDefined();
  });

  it('accepts a requested sid with no suffix when the id part matches', async () => {
    mockPost.mockResolvedValue({ data: DCA });
    await expect(call(service, 'DCAthr')).resolves.toBeDefined();
  });

  it('rejects a mismatching reply with the fixed text, names no sid, and caches nothing', async () => {
    mockPost.mockResolvedValueOnce(withMeta({ sids: ['999999 2'] }));
    mockPost.mockResolvedValueOnce({ data: DCA });
    const err = await call(service).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('ACIS station mismatch');
    expect((err as Error).message).not.toContain('DCAthr');
    await expect(call(service)).resolves.toBeDefined();
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['meta missing', (): { data: unknown } => ({ data: DCA_NO_META })],
    ['meta empty', (): { data: unknown } => withMeta({})],
    ['sids a string', (): { data: unknown } => withMeta({ sids: '999999 2' })],
    ['sids an object', (): { data: unknown } => withMeta({ sids: { a: '999999 2' } })]
  ])('accepts when %s', async (_name, make) => {
    mockPost.mockResolvedValue(make());
    await expect(call(service)).resolves.toBeDefined();
  });
});

describe('AcisService station-list cap (observed)', () => {
  const savedEnabled = CacheConfig.enabled;

  beforeEach(() => {
    mockPost.mockReset();
    (CacheConfig as { enabled: boolean }).enabled = true;
  });
  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
  });

  it.each([
    [20000, 20000],
    [12345, 12345],
    [NaN, 5000],
    [0, 5000]
  ])('a passed cap of %s sends timeout %s', async (cap, expected) => {
    mockPost.mockResolvedValue({ data: { data: [] } });
    await new AcisService().findObservedStations(40.01, -105.27, '2026-11-01', '2026-11-30', cap);
    expect(mockPost.mock.calls[0][2]).toEqual({ timeout: expected });
  });

  it('never outruns the client timeout', async () => {
    mockPost.mockResolvedValue({ data: { data: [] } });
    await new AcisService({ timeout: 12000 }).findObservedStations(40.01, -105.27, '2026-11-01', '2026-11-30', 20000);
    expect(mockPost.mock.calls[0][2]).toEqual({ timeout: 12000 });
    mockPost.mockClear();
    await new AcisService({ timeout: 1000 }).findObservedStations(10.5, -100.5, '2026-11-01', '2026-11-30', 20000);
    expect(mockPost.mock.calls[0][2]).toEqual({ timeout: 1000 });
  });

  it('the cache key ignores the cap', async () => {
    mockPost.mockResolvedValue({ data: STATIONS });
    const service = new AcisService();
    await service.findObservedStations(40.01, -105.27, '2026-11-01', '2026-11-30', 5000);
    await service.findObservedStations(40.01, -105.27, '2026-11-01', '2026-11-30', 20000);
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('the one-station days request keeps the 5 s cap whatever cap the list took', async () => {
    const service = new AcisService();
    mockPost.mockResolvedValueOnce({ data: { data: [] } });
    await service.findObservedStations(40.01, -105.27, '2026-11-01', '2026-11-30', 20000);
    mockPost.mockResolvedValueOnce({ data: DCA });
    await service.getObservedDays('USW00013743', '2026-11-01', '2026-11-30').catch(() => undefined);
    expect(mockPost.mock.calls[1][0]).toBe('/StnData');
    expect(mockPost.mock.calls[1][2]).toEqual({ timeout: 5000 });
  });
});
