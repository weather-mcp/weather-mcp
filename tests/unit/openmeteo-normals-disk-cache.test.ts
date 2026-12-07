import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { ArchiveTableStore } from '../../src/services/archiveTableStore.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import {
  computeNormalsTable,
  isCompleteNormalsResponse,
  NORMALS_PERIOD_DAY_COUNT,
  NORMALS_TABLE_KIND
} from '../../src/utils/normals.js';
import { logger } from '../../src/utils/logger.js';

// Pass-through spies over the fs calls the store makes, for the "no store, no disk" row.
const { fsCalls } = vi.hoisted(() => ({ fsCalls: [] as string[] }));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const wrap = <F extends (...args: never[]) => unknown>(name: string, fn: F): F =>
    ((...args: Parameters<F>) => {
      fsCalls.push(name);
      return fn(...args);
    }) as F;
  return {
    ...actual,
    openSync: wrap('openSync', actual.openSync),
    readSync: wrap('readSync', actual.readSync),
    writeSync: wrap('writeSync', actual.writeSync),
    renameSync: wrap('renameSync', actual.renameSync),
    mkdirSync: wrap('mkdirSync', actual.mkdirSync),
    readdirSync: wrap('readdirSync', actual.readdirSync)
  };
});

type OpenMeteoPrivate = {
  makeRequest: (...args: Parameters<OpenMeteoService['makeRequest']>) => Promise<unknown>;
  cache: OpenMeteoService['cache'];
};

const LAT = 39.0997;
const LON = -94.5786;

/** A full 1991-2020 daily axis with non-round values, so identity checks mean something. */
function buildFullResponse(): OpenMeteoHistoricalResponse {
  const time: string[] = [];
  const high: number[] = [];
  const low: number[] = [];
  const precip: number[] = [];
  const end = Date.UTC(2020, 11, 31);
  let i = 0;
  for (let t = Date.UTC(1991, 0, 1); t <= end; t += 86_400_000, i++) {
    time.push(new Date(t).toISOString().slice(0, 10));
    high.push(10 + Math.sin(i / 7) * 13.37 + 0.1 / 3);
    low.push(-2 + Math.cos(i / 11) * 9.11 + 0.2 / 7);
    precip.push(Math.abs(Math.sin(i / 5)) * 4.321);
  }
  return {
    latitude: LAT,
    longitude: LON,
    elevation: 268,
    timezone: 'UTC',
    timezone_abbreviation: 'UTC',
    generationtime_ms: 0.5,
    utc_offset_seconds: 0,
    daily: { time, temperature_2m_max: high, temperature_2m_min: low, precipitation_sum: precip }
  };
}

function spyRequest(service: OpenMeteoService, body: unknown) {
  return vi
    .spyOn(service as unknown as OpenMeteoPrivate, 'makeRequest')
    .mockResolvedValue(body);
}

function entryFiles(dir: string): string[] {
  return readdirSync(dir).filter((n) => /^normals-v\d+-[0-9a-f]{32}\.json$/.test(n));
}

describe('isCompleteNormalsResponse', () => {
  it('accepts the full axis', () => {
    expect(isCompleteNormalsResponse(buildFullResponse())).toBe(true);
  });

  it('refuses non-objects, missing daily and missing arrays', () => {
    expect(isCompleteNormalsResponse(undefined)).toBe(false);
    expect(isCompleteNormalsResponse(null)).toBe(false);
    expect(isCompleteNormalsResponse('x')).toBe(false);
    expect(isCompleteNormalsResponse({})).toBe(false);
    expect(isCompleteNormalsResponse({ daily: null })).toBe(false);
    expect(isCompleteNormalsResponse({ daily: {} })).toBe(false);
  });

  it('refuses a wrong length, first day or last day', () => {
    expect(NORMALS_PERIOD_DAY_COUNT).toBe(10_958);
    const short = buildFullResponse();
    short.daily!.time = short.daily!.time!.slice(0, 10_957);
    expect(isCompleteNormalsResponse(short)).toBe(false);

    const first = buildFullResponse();
    first.daily!.time![0] = '1991-01-02';
    expect(isCompleteNormalsResponse(first)).toBe(false);

    const last = buildFullResponse();
    last.daily!.time![10_957] = '2020-12-30';
    expect(isCompleteNormalsResponse(last)).toBe(false);
  });

  it('refuses a variable that is missing or a different length', () => {
    for (const name of ['temperature_2m_max', 'temperature_2m_min', 'precipitation_sum'] as const) {
      const missing = buildFullResponse();
      delete (missing.daily as unknown as Record<string, unknown>)[name];
      expect(isCompleteNormalsResponse(missing)).toBe(false);

      const shorter = buildFullResponse();
      const dailyRec = shorter.daily as unknown as Record<string, unknown[]>;
      dailyRec[name] = dailyRec[name].slice(1);
      expect(isCompleteNormalsResponse(shorter)).toBe(false);
    }
  });
});

describe('OpenMeteoService normals table on disk', () => {
  let dir: string;
  let infoSpy: MockInstance<typeof logger.info>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wx-normals-disk-'));
    fsCalls.length = 0;
    infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
    rmSync(dir, { recursive: true, force: true });
  });

  function makeService(): OpenMeteoService {
    return new OpenMeteoService({ archiveTableStore: new ArchiveTableStore(dir) });
  }

  it('a second instance reads the first one\'s table with zero requests, number for number', async () => {
    const body = buildFullResponse();
    const first = makeService();
    const firstSpy = spyRequest(first, body);
    const a = await first.getClimateNormals(LAT, LON, 1, 15);
    expect(firstSpy).toHaveBeenCalledTimes(1);
    expect(entryFiles(dir)).toHaveLength(1);

    const second = makeService();
    const secondSpy = spyRequest(second, body);
    const b = await second.getClimateNormals(LAT, LON, 1, 15);
    expect(secondSpy).not.toHaveBeenCalled();
    expect(b).toEqual(a);

    const diskTable = (second as unknown as OpenMeteoPrivate).cache.get('normals-table:39.1:-94.58') as Record<
      string,
      Record<string, number> | null
    >;
    const expected = computeNormalsTable(body);
    expect(Object.keys(diskTable)).toHaveLength(366);
    for (const key of Object.keys(expected)) {
      const want = expected[key];
      const got = diskTable[key];
      if (want === null) {
        expect(got).toBeNull();
        continue;
      }
      for (const field of ['tempHigh', 'tempLow', 'precipitation', 'sampleCount'] as const) {
        expect(Object.is(got![field], want[field])).toBe(true);
      }
    }

    const hits = infoSpy.mock.calls.filter((c) => c[0] === 'Climate normals table disk cache hit');
    expect(hits).toHaveLength(1);
    expect(hits[0][1]).toEqual({ lat: 39.1, lon: -94.58 });
  });

  it('a disk hit fills memory, so the next call does not read the disk', async () => {
    const body = buildFullResponse();
    const first = makeService();
    spyRequest(first, body);
    await first.getClimateNormals(LAT, LON, 1, 15);

    const store = new ArchiveTableStore(dir);
    const readSpy = vi.spyOn(store, 'read');
    const second = new OpenMeteoService({ archiveTableStore: store });
    const req = spyRequest(second, body);
    await second.getClimateNormals(LAT, LON, 1, 15);
    await second.getClimateNormals(LAT, LON, 2, 15);
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(req).not.toHaveBeenCalled();
  });

  it('an invalid file is a miss: one request, then the entry is replaced', async () => {
    const body = buildFullResponse();
    const seed = makeService();
    spyRequest(seed, body);
    await seed.getClimateNormals(LAT, LON, 1, 15);
    const [name] = entryFiles(dir);
    writeFileSync(join(dir, name), '{"not":"an envelope"}');

    const service = makeService();
    const req = spyRequest(service, body);
    await service.getClimateNormals(LAT, LON, 1, 15);
    expect(req).toHaveBeenCalledTimes(1);

    const third = makeService();
    const thirdReq = spyRequest(third, body);
    await third.getClimateNormals(LAT, LON, 1, 15);
    expect(thirdReq).not.toHaveBeenCalled();
    expect(entryFiles(dir)).toEqual([name]);
  });

  it('useArchiveTableStore on a store-less instance behaves as the config path', async () => {
    const body = buildFullResponse();
    const first = new OpenMeteoService();
    first.useArchiveTableStore(new ArchiveTableStore(dir));
    spyRequest(first, body);
    await first.getClimateNormals(LAT, LON, 1, 15);
    expect(entryFiles(dir)).toHaveLength(1);

    const second = new OpenMeteoService();
    second.useArchiveTableStore(new ArchiveTableStore(dir));
    const req = spyRequest(second, body);
    await second.getClimateNormals(LAT, LON, 1, 15);
    expect(req).not.toHaveBeenCalled();

    second.useArchiveTableStore(undefined);
    second.clearCache();
    await second.getClimateNormals(LAT, LON, 1, 15);
    expect(req).toHaveBeenCalledTimes(1);
  });

  it('a store-less instance makes no fs calls during a normals fetch', async () => {
    const service = new OpenMeteoService();
    spyRequest(service, buildFullResponse());
    fsCalls.length = 0;
    await service.getClimateNormals(LAT, LON, 1, 15);
    expect(fsCalls).toEqual([]);
  });

  it('uses a store hit verbatim, without a request', async () => {
    const fake = computeNormalsTable(buildFullResponse());
    fake['01-15'] = { tempHigh: 1.5, tempLow: -1.5, precipitation: 0.25, sampleCount: 30 };
    const store = { read: vi.fn().mockReturnValue(fake), write: vi.fn() } as unknown as ArchiveTableStore;
    const service = new OpenMeteoService({ archiveTableStore: store });
    const req = spyRequest(service, buildFullResponse());
    const result = await service.getClimateNormals(LAT, LON, 1, 15);
    expect(req).not.toHaveBeenCalled();
    expect(result?.tempHigh).toBe(1.5);
    expect((store.read as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(NORMALS_TABLE_KIND);
    expect((store.read as ReturnType<typeof vi.fn>).mock.calls[0][1]).toBe('normals-table:39.1:-94.58');
  });

  describe('an incomplete body is never written to disk', () => {
    it.each([
      ['an empty object', {}],
      ['a truncated axis', (() => {
        const b = buildFullResponse();
        const n = 5000;
        b.daily!.time = b.daily!.time!.slice(0, n);
        b.daily!.temperature_2m_max = b.daily!.temperature_2m_max!.slice(0, n);
        b.daily!.temperature_2m_min = b.daily!.temperature_2m_min!.slice(0, n);
        b.daily!.precipitation_sum = b.daily!.precipitation_sum!.slice(0, n);
        return b;
      })()]
    ])('%s: memory answers as before, no entry; a later complete body is written and read', async (_label, bad) => {
      const first = makeService();
      const badSpy = spyRequest(first, bad);
      // A bad body may leave the slot empty, which throws the existing not-found answer.
      await first.getClimateNormals(LAT, LON, 1, 15).catch(() => undefined);
      expect(badSpy).toHaveBeenCalledTimes(1);
      await first.getClimateNormals(LAT, LON, 2, 15).catch(() => undefined);
      expect(badSpy).toHaveBeenCalledTimes(1); // memory still serves it
      expect(entryFiles(dir)).toHaveLength(0);

      const second = makeService();
      const good = spyRequest(second, buildFullResponse());
      await second.getClimateNormals(LAT, LON, 1, 15);
      expect(good).toHaveBeenCalledTimes(1);
      expect(entryFiles(dir)).toHaveLength(1);

      const third = makeService();
      const thirdReq = spyRequest(third, buildFullResponse());
      await third.getClimateNormals(LAT, LON, 1, 15);
      expect(thirdReq).not.toHaveBeenCalled();
    });
  });

  describe('CACHE_ENABLED=false', () => {
    async function reimport() {
      vi.stubEnv('CACHE_ENABLED', 'false');
      vi.resetModules();
      const { OpenMeteoService: Svc } = await import('../../src/services/openmeteo.js');
      const { ArchiveTableStore: Store } = await import('../../src/services/archiveTableStore.js');
      const { CacheConfig: Config } = await import('../../src/config/cache.js');
      const { logger: log } = await import('../../src/utils/logger.js');
      vi.spyOn(log, 'info').mockImplementation(() => undefined);
      vi.spyOn(log, 'warn').mockImplementation(() => undefined);
      expect(Config.enabled).toBe(false);
      return { Svc, Store };
    }

    it('does not read a pre-seeded entry', async () => {
      const seed = makeService();
      spyRequest(seed, buildFullResponse());
      await seed.getClimateNormals(LAT, LON, 1, 15);
      expect(entryFiles(dir)).toHaveLength(1);

      const { Svc, Store } = await reimport();
      const service = new Svc({ archiveTableStore: new Store(dir) });
      const req = vi
        .spyOn(service as unknown as OpenMeteoPrivate, 'makeRequest')
        .mockResolvedValue(buildFullResponse());
      await service.getClimateNormals(LAT, LON, 1, 15);
      expect(req).toHaveBeenCalledTimes(1);
    });

    it('does not write an entry', async () => {
      const { Svc, Store } = await reimport();
      const service = new Svc({ archiveTableStore: new Store(dir) });
      vi.spyOn(service as unknown as OpenMeteoPrivate, 'makeRequest').mockResolvedValue(buildFullResponse());
      await service.getClimateNormals(LAT, LON, 1, 15);
      expect(readdirSync(dir)).toEqual([]);
    });
  });
});
