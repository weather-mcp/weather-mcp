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
import {
  ACIS_NORMALS_REQUEST_TIMEOUT_MS,
  buildNormalsBbox,
  normalsSlot
} from '../../src/utils/acisNormals.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const STATIONS = fixture('acis-multistn-boulder-normals.json');
const TABLE = fixture('acis-stndata-boulder-normals-2024.json');

describe('AcisService normals', () => {
  const savedEnabled = CacheConfig.enabled;
  let service: AcisService;

  beforeEach(() => {
    mockPost.mockReset();
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new AcisService();
  });
  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
  });

  describe('findNormalsStations', () => {
    it('posts the box around the rounded point with the two temperature normals', async () => {
      mockPost.mockResolvedValue({ data: STATIONS });
      const list = await service.findNormalsStations(40.01234, -105.27891);
      expect(list.length).toBeGreaterThan(0);
      const [url, body, config] = mockPost.mock.calls[0];
      expect(url).toBe('/MultiStnData');
      expect(body).toEqual({
        bbox: buildNormalsBbox(40.01, -105.28),
        date: '2024-07-01',
        elems: [
          { name: 'maxt', normal: '1' },
          { name: 'mint', normal: '1' }
        ],
        meta: 'name,sids,ll,elev'
      });
      expect(config).toEqual({ timeout: ACIS_NORMALS_REQUEST_TIMEOUT_MS });
    });

    it('caps the per-request timeout at the configured timeout when that is shorter', async () => {
      mockPost.mockResolvedValue({ data: { data: [] } });
      await new AcisService({ timeout: 1000 }).findNormalsStations(10.5, -100.5);
      expect(mockPost.mock.calls[0][2]).toEqual({ timeout: 1000 });
    });

    it('makes one upstream call for two concurrent cold callers', async () => {
      let release: (v: unknown) => void = () => undefined;
      mockPost.mockReturnValue(new Promise(r => { release = r; }));
      const a = service.findNormalsStations(40.01, -105.27);
      const b = service.findNormalsStations(40.01, -105.27);
      release({ data: STATIONS });
      const [ra, rb] = await Promise.all([a, b]);
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(ra).toEqual(rb);
    });

    it('caches an empty list (none-here) and makes no second request', async () => {
      mockPost.mockResolvedValue({ data: { data: [] } });
      expect(await service.findNormalsStations(40.9, -119.1)).toEqual([]);
      expect(await service.findNormalsStations(40.9, -119.1)).toEqual([]);
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('does not cache a thrown parse, and the next call retries', async () => {
      mockPost.mockResolvedValueOnce({ data: { error: 'no data available' } });
      await expect(service.findNormalsStations(41.1, -100.1)).rejects.toThrow('Malformed ACIS MultiStnData response');
      mockPost.mockResolvedValueOnce({ data: { data: [] } });
      expect(await service.findNormalsStations(41.1, -100.1)).toEqual([]);
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('does not cache a 200 error envelope carrying an empty list; the next call re-requests', async () => {
      mockPost.mockResolvedValueOnce({ data: { error: 'x', data: [] } });
      await expect(service.findNormalsStations(40.015, -105.27)).rejects.toThrow('Malformed ACIS MultiStnData response');
      mockPost.mockResolvedValueOnce({ data: STATIONS });
      const list = await service.findNormalsStations(40.015, -105.27);
      expect(list.length).toBeGreaterThan(0);
      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(mockPost.mock.calls.map(c => c[0])).toEqual(['/MultiStnData', '/MultiStnData']);
    });

    it('throws fixed text on an empty-string body', async () => {
      mockPost.mockResolvedValue({ data: '' });
      await expect(service.findNormalsStations(42.1, -100.1)).rejects.toThrow('Malformed ACIS MultiStnData response');
    });

    it('writes nothing and always requests when the cache is disabled', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockPost.mockResolvedValue({ data: { data: [] } });
      await service.findNormalsStations(43.1, -100.1);
      await service.findNormalsStations(43.1, -100.1);
      expect(mockPost).toHaveBeenCalledTimes(2);
      (CacheConfig as { enabled: boolean }).enabled = true;
      await service.findNormalsStations(43.1, -100.1);
      expect(mockPost).toHaveBeenCalledTimes(3);
      await service.findNormalsStations(43.1, -100.1);
      expect(mockPost).toHaveBeenCalledTimes(3);
    });
  });

  describe('getNormalsTable', () => {
    it('posts the 2024 range and returns a table whose 12-04 slot resolves', async () => {
      mockPost.mockResolvedValue({ data: TABLE });
      const table = await service.getNormalsTable('050848 2');
      const [url, body, config] = mockPost.mock.calls[0];
      expect(url).toBe('/StnData');
      expect(body).toEqual({
        sid: '050848 2',
        sdate: '2024-01-01',
        edate: '2024-12-31',
        elems: [
          { name: 'maxt', normal: '1' },
          { name: 'mint', normal: '1' },
          { name: 'pcpn', normal: '1' }
        ],
        meta: 'sids'
      });
      expect(config).toEqual({ timeout: ACIS_NORMALS_REQUEST_TIMEOUT_MS });
      expect(normalsSlot(table, 12, 4)).toMatchObject({ tempHigh: 48, tempLow: 22 });
    });

    it('makes one upstream call for two concurrent cold callers', async () => {
      let release: (v: unknown) => void = () => undefined;
      mockPost.mockReturnValue(new Promise(r => { release = r; }));
      const a = service.getNormalsTable('050848 2');
      const b = service.getNormalsTable('050848 2');
      release({ data: TABLE });
      await Promise.all([a, b]);
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('caches the whole table: a second call makes no request', async () => {
      mockPost.mockResolvedValue({ data: TABLE });
      await service.getNormalsTable('050848 2');
      await service.getNormalsTable('050848 2');
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('does not cache a failure; a "no data" body and an empty body throw fixed text', async () => {
      mockPost.mockResolvedValueOnce({ data: { error: 'no data available' } });
      await expect(service.getNormalsTable('050848 2')).rejects.toThrow('ACIS has no normals for this station');
      mockPost.mockResolvedValueOnce({ data: '' });
      await expect(service.getNormalsTable('050848 2')).rejects.toThrow();
      mockPost.mockResolvedValueOnce({ data: TABLE });
      await service.getNormalsTable('050848 2');
      expect(mockPost).toHaveBeenCalledTimes(3);
    });

    it('does not cache a 200 error envelope beside usable rows; the next call re-requests', async () => {
      mockPost.mockResolvedValueOnce({
        data: { error: 'temporary backend failure', data: [['2024-12-04', '48', '22', '0.02']] }
      });
      await expect(service.getNormalsTable('050848 2')).rejects.toThrow('Malformed ACIS StnData response');
      mockPost.mockResolvedValueOnce({ data: TABLE });
      const table = await service.getNormalsTable('050848 2');
      expect(normalsSlot(table, 12, 4)).toMatchObject({ tempHigh: 48, tempLow: 22 });
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('writes nothing when the cache is disabled', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockPost.mockResolvedValue({ data: TABLE });
      await service.getNormalsTable('050848 2');
      await service.getNormalsTable('050848 2');
      expect(mockPost).toHaveBeenCalledTimes(2);
      (CacheConfig as { enabled: boolean }).enabled = true;
      await service.getNormalsTable('050848 2');
      await service.getNormalsTable('050848 2');
      expect(mockPost).toHaveBeenCalledTimes(3);
    });
  });
});

describe('AcisService getNormalsTable reply station check', () => {
  const savedEnabled = CacheConfig.enabled;
  const withMeta = (meta: unknown): { data: unknown } => ({
    data: { ...(TABLE as Record<string, unknown>), meta }
  });
  const withoutMeta = (): { data: unknown } => {
    const copy = { ...(TABLE as Record<string, unknown>) };
    delete copy.meta;
    return { data: copy };
  };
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
    mockPost.mockResolvedValue({ data: TABLE });
    await service.getNormalsTable('050848 2');
    expect((mockPost.mock.calls[0][1] as Record<string, unknown>).meta).toBe('sids');
  });

  it('accepts a sid the fixture lists', async () => {
    mockPost.mockResolvedValue({ data: TABLE });
    await expect(service.getNormalsTable('USC00050848 6')).resolves.toBeDefined();
  });

  it('accepts a matching id part under a different type suffix', async () => {
    mockPost.mockResolvedValue(withMeta({ sids: ['050848 7'] }));
    await expect(service.getNormalsTable('050848 2')).resolves.toBeDefined();
  });

  it('rejects a mismatching reply with the fixed text, names no sid, and caches nothing', async () => {
    mockPost.mockResolvedValueOnce(withMeta({ sids: ['999999 2'] }));
    mockPost.mockResolvedValueOnce({ data: TABLE });
    const err = await service.getNormalsTable('050848 2').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('ACIS station mismatch');
    expect((err as Error).message).not.toContain('050848');
    await expect(service.getNormalsTable('050848 2')).resolves.toBeDefined();
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['meta missing', (): { data: unknown } => withoutMeta()],
    ['meta empty', (): { data: unknown } => withMeta({})],
    ['sids a string', (): { data: unknown } => withMeta({ sids: '999999 2' })],
    ['sids an object', (): { data: unknown } => withMeta({ sids: { a: '999999 2' } })]
  ])('accepts when %s', async (_name, make) => {
    mockPost.mockResolvedValue(make());
    await expect(service.getNormalsTable('050848 2')).resolves.toBeDefined();
  });
});

describe('AcisService station-list cap (normals)', () => {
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
    [0, 5000],
    [-1, 5000]
  ])('a passed cap of %s sends timeout %s', async (cap, expected) => {
    mockPost.mockResolvedValue({ data: { data: [] } });
    await new AcisService().findNormalsStations(40.01, -105.27, cap);
    expect(mockPost.mock.calls[0][2]).toEqual({ timeout: expected });
  });

  it('never outruns the client timeout', async () => {
    mockPost.mockResolvedValue({ data: { data: [] } });
    await new AcisService({ timeout: 12000 }).findNormalsStations(40.01, -105.27, 20000);
    expect(mockPost.mock.calls[0][2]).toEqual({ timeout: 12000 });
    mockPost.mockClear();
    await new AcisService({ timeout: 1000 }).findNormalsStations(10.5, -100.5, 20000);
    expect(mockPost.mock.calls[0][2]).toEqual({ timeout: 1000 });
  });

  it('the cache key ignores the cap', async () => {
    mockPost.mockResolvedValue({ data: STATIONS });
    const service = new AcisService();
    await service.findNormalsStations(40.01, -105.27, 5000);
    await service.findNormalsStations(40.01, -105.27, 20000);
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('the one-station table request keeps the 5 s cap whatever cap the list took', async () => {
    const service = new AcisService();
    mockPost.mockResolvedValueOnce({ data: { data: [] } });
    await service.findNormalsStations(40.01, -105.27, 20000);
    mockPost.mockResolvedValueOnce({ data: TABLE });
    await service.getNormalsTable('050848 2');
    expect(mockPost.mock.calls[1][0]).toBe('/StnData');
    expect(mockPost.mock.calls[1][2]).toEqual({ timeout: 5000 });
  });

  it('parses precipitation-only and three-element rows to the same candidates as two-element rows', async () => {
    const meta = (id: string, lon: number) => ({
      ll: [lon, 40.0],
      sids: [`${id} 2`, `USC00${id} 6`],
      name: `STN ${id}`,
      elev: 5000
    });
    const three = {
      data: [
        { meta: meta('111111', -105.2), data: ['46', '17', '0.02'] },
        { meta: meta('222222', -105.3), data: ['M', 'M', '0.11'] },
        { meta: meta('333333', -105.4), data: ['48', '22', '0.02'] }
      ]
    };
    const two = {
      data: [
        { meta: meta('111111', -105.2), data: ['46', '17'] },
        { meta: meta('333333', -105.4), data: ['48', '22'] }
      ]
    };
    mockPost.mockResolvedValueOnce({ data: three });
    const a = await new AcisService().findNormalsStations(40.0, -105.2);
    mockPost.mockResolvedValueOnce({ data: two });
    const b = await new AcisService().findNormalsStations(40.0, -105.2);
    expect(a.length).toBe(2);
    expect(a).toEqual(b);
  });
});
