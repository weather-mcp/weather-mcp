import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { mkdtempSync, rmSync, readdirSync, statSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { ArchiveTableStore } from '../../src/services/archiveTableStore.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import {
  CLIMATE_TREND_TABLE_KIND,
  getClimateTrendTableCacheKey,
  parseClimateTrendDaily,
} from '../../src/utils/climateTrend.js';

type Client = { defaults: { adapter?: unknown } };
type Private = { cache: OpenMeteoService['cache'] };

function answerWith(service: OpenMeteoService, data: unknown): InternalAxiosRequestConfig[] {
  const calls: InternalAxiosRequestConfig[] = [];
  (service as unknown as { client: Client }).client.defaults.adapter = (config: InternalAxiosRequestConfig) => {
    calls.push(config);
    const response: AxiosResponse = { data, status: 200, statusText: '200', headers: {}, config };
    return Promise.resolve(response);
  };
  return calls;
}

const LAST_YEAR = 2025;
const LAT = 40.7128;
const LON = -74.006;
const KEY = getClimateTrendTableCacheKey(LAT, LON, LAST_YEAR);

/** A 1950..lastYear daily body with non-round values; `breakDay` nulls one day of the final year. */
function body(opts: { breakDay?: boolean } = {}): Record<string, unknown> {
  const time: string[] = [];
  const temps: (number | null)[] = [];
  const precs: number[] = [];
  let i = 0;
  for (let t = Date.UTC(1950, 0, 1); t <= Date.UTC(LAST_YEAR, 11, 31); t += 86_400_000, i++) {
    time.push(new Date(t).toISOString().slice(0, 10));
    temps.push(11 + Math.sin(i / 7) * 13.37 + 0.1 / 3);
    precs.push(Math.abs(Math.sin(i / 5)) * 4.321);
  }
  if (opts.breakDay) temps[temps.length - 5] = null;
  return {
    daily_units: { temperature_2m_mean: '°C', precipitation_sum: 'mm' },
    daily: { time, temperature_2m_mean: temps, precipitation_sum: precs },
  };
}

function entryFiles(dir: string): string[] {
  return readdirSync(dir).filter((n) => /^climate-trend-v\d+-[0-9a-f]{32}\.json$/.test(n));
}

describe('OpenMeteoService climate trend table on disk', () => {
  let dir: string;
  let info: MockInstance<typeof logger.info>;
  const originalEnabled = CacheConfig.enabled;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    dir = mkdtempSync(join(tmpdir(), 'wx-climate-trend-disk-'));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  function makeService(): OpenMeteoService {
    return new OpenMeteoService({ archiveTableStore: new ArchiveTableStore(dir) });
  }

  it('a miss fetches once and writes; a fresh instance reads it with zero adapter calls, value for value', async () => {
    const first = makeService();
    const firstCalls = answerWith(first, body());
    const a = await first.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(firstCalls).toHaveLength(1);
    expect(entryFiles(dir)).toHaveLength(1);

    const second = makeService();
    const secondCalls = answerWith(second, body());
    const b = await second.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(secondCalls).toHaveLength(0);
    expect(b).toEqual(a);
    for (let i = 0; i < a.rows.length; i++) {
      expect(Object.is(b.rows[i]!.tempMeanC, a.rows[i]!.tempMeanC)).toBe(true);
      expect(Object.is(b.rows[i]!.precipTotalMm, a.rows[i]!.precipTotalMm)).toBe(true);
    }

    const hits = info.mock.calls.filter((c) => c[0] === 'Climate trend table disk cache hit');
    expect(hits).toHaveLength(1);
    expect(hits[0]![1]).toEqual({ latitude: 40.71, longitude: -74.01 });
  });

  it('a disk hit fills memory with the finalized TTL, so the next call does not read the disk', async () => {
    const seed = makeService();
    answerWith(seed, body());
    await seed.getClimateTrendTable(LAT, LON, LAST_YEAR);

    const store = new ArchiveTableStore(dir);
    const readSpy = vi.spyOn(store, 'read');
    const service = new OpenMeteoService({ archiveTableStore: store });
    const calls = answerWith(service, body());
    const setSpy = vi.spyOn((service as unknown as Private).cache, 'set');
    await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(readSpy.mock.calls[0]![0]).toBe(CLIMATE_TREND_TABLE_KIND);
    expect(readSpy.mock.calls[0]![1]).toBe(KEY);
    expect(calls).toHaveLength(0);
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy.mock.calls[0]![0]).toBe(KEY);
    expect(setSpy.mock.calls[0]![2]).toBe(Infinity);
  });

  it('uses a store hit verbatim, without a request', async () => {
    const fake = parseClimateTrendDaily(body(), LAST_YEAR);
    fake.rows[0]!.tempMeanC = 1.5;
    const store = { read: vi.fn().mockReturnValue(fake), write: vi.fn() } as unknown as ArchiveTableStore;
    const service = new OpenMeteoService({ archiveTableStore: store });
    const calls = answerWith(service, body());
    const result = await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(calls).toHaveLength(0);
    expect(result.rows[0]!.tempMeanC).toBe(1.5);
  });

  it('an invalid entry (a tampered table) is a miss: one fetch, then the entry is replaced', async () => {
    const seed = makeService();
    answerWith(seed, body());
    await seed.getClimateTrendTable(LAT, LON, LAST_YEAR);
    const [name] = entryFiles(dir);
    const path = join(dir, name!);
    const envelope = JSON.parse(readFileSync(path, 'utf8')) as { table: { rows: { year: number }[] } };
    envelope.table.rows[3]!.year = 1999;
    writeFileSync(path, JSON.stringify(envelope));

    const service = makeService();
    const calls = answerWith(service, body());
    await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(calls).toHaveLength(1);

    const third = makeService();
    const thirdCalls = answerWith(third, body());
    await third.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(thirdCalls).toHaveLength(0);
    expect(entryFiles(dir)).toEqual([name]);
  });

  it('a body with one incomplete year writes no entry; memory still answers the next call', async () => {
    const service = makeService();
    const calls = answerWith(service, body({ breakDay: true }));
    const table = await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(table.incompleteYears.temperature).toEqual([LAST_YEAR]);
    await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(calls).toHaveLength(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('within the correction window after the last year (early January) writes no entry', async () => {
    vi.setSystemTime(new Date('2026-01-05T00:00:00Z'));
    const service = makeService();
    const setSpy = vi.spyOn((service as unknown as Private).cache, 'set');
    answerWith(service, body());
    await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy.mock.calls[0]![2]).toBe(CacheConfig.ttl.recentHistorical);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a store-less instance fetches as before and writes nothing', async () => {
    const service = new OpenMeteoService();
    const calls = answerWith(service, body());
    await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    expect(calls).toHaveLength(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  describe('CACHE_ENABLED=false', () => {
    it('does not read a pre-seeded entry', async () => {
      const seed = makeService();
      answerWith(seed, body());
      await seed.getClimateTrendTable(LAT, LON, LAST_YEAR);
      expect(entryFiles(dir)).toHaveLength(1);

      (CacheConfig as { enabled: boolean }).enabled = false;
      const store = new ArchiveTableStore(dir);
      const readSpy = vi.spyOn(store, 'read');
      const service = new OpenMeteoService({ archiveTableStore: store });
      const calls = answerWith(service, body());
      await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
      expect(calls).toHaveLength(1);
      expect(readSpy).not.toHaveBeenCalled();
    });

    it('does not write an entry', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      const store = new ArchiveTableStore(dir);
      const writeSpy = vi.spyOn(store, 'write');
      const service = new OpenMeteoService({ archiveTableStore: store });
      answerWith(service, body());
      await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
      expect(writeSpy).not.toHaveBeenCalled();
      expect(readdirSync(dir)).toEqual([]);
    });
  });

  describe('a stored table the write guard would not have admitted is a miss (hand-edited file)', () => {
    it('an incomplete table under the key is not promoted; the fetch replaces it', async () => {
      const store = new ArchiveTableStore(dir);
      const incomplete = parseClimateTrendDaily(body({ breakDay: true }), LAST_YEAR);
      expect(incomplete.incompleteYears.temperature).toEqual([LAST_YEAR]);
      store.write(CLIMATE_TREND_TABLE_KIND, KEY, incomplete);
      expect(store.read(CLIMATE_TREND_TABLE_KIND, KEY)).toEqual(incomplete);

      const service = new OpenMeteoService({ archiveTableStore: store });
      const calls = answerWith(service, body());
      const table = await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
      expect(calls).toHaveLength(1);
      expect(table.incompleteYears.temperature).toEqual([]);
      expect(info.mock.calls.some((c) => c[0] === 'Climate trend table disk cache hit')).toBe(false);
      expect(store.read(CLIMATE_TREND_TABLE_KIND, KEY)).toEqual(table);
    });

    it('a table whose lastYear differs from the request is not promoted', async () => {
      const store = new ArchiveTableStore(dir);
      const full = parseClimateTrendDaily(body(), LAST_YEAR);
      const older = { ...full, lastYear: LAST_YEAR - 1, rows: full.rows.slice(0, -1) };
      store.write(CLIMATE_TREND_TABLE_KIND, KEY, older);
      expect(store.read(CLIMATE_TREND_TABLE_KIND, KEY)).toEqual(older);

      const service = new OpenMeteoService({ archiveTableStore: store });
      const calls = answerWith(service, body());
      const table = await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
      expect(calls).toHaveLength(1);
      expect(table.lastYear).toBe(LAST_YEAR);
      expect(info.mock.calls.some((c) => c[0] === 'Climate trend table disk cache hit')).toBe(false);
    });
  });

  it('a shortened time axis is refused through the service and nothing is written', async () => {
    const service = makeService();
    const b = body();
    const daily = b['daily'] as Record<string, unknown[]>;
    const cut = (daily['time'] as string[]).indexOf('2001-01-01') + 1;
    for (const k of ['time', 'temperature_2m_mean', 'precipitation_sum']) daily[k]!.length = cut;
    answerWith(service, b);
    await expect(service.getClimateTrendTable(LAT, LON, LAST_YEAR)).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a stored complete 1950-2025 entry is about 6 KB, far under the per-entry cap', async () => {
    const service = makeService();
    answerWith(service, body());
    await service.getClimateTrendTable(LAT, LON, LAST_YEAR);
    const [name] = entryFiles(dir);
    const size = statSync(join(dir, name!)).size;
    expect(size).toBeGreaterThan(4_000);
    expect(size).toBeLessThan(8_000);
  });
});
