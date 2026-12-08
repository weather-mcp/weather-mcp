/**
 * A CO-OPS station index that skipped an unreadable row is incomplete, like a trimmed one
 * (plan-coops-dropped-rows T3): the service logs one `securityEvent` warn with counts only, returns the
 * index with its `dropped` count, and never caches it, so the next call reads again (G7, G8). A complete
 * index is cached as before. `CACHE_ENABLED=false` changes nothing about the answer or the warn (G169);
 * a cold concurrent pair shares one request (G185).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({ get: (...args: unknown[]) => mockGet(...args) }))
  }
}));

import { CoopsService } from '../../src/services/coops.js';
import { logger } from '../../src/utils/logger.js';
import { COOPS_INDEX_MAX_ROWS } from '../../src/utils/tides.js';

interface IndexBody {
  count?: number;
  stations: unknown[];
}

function fixture(name: string): IndexBody {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as IndexBody;
}

const DROPPED_MESSAGE = 'CO-OPS station index skipped unreadable rows';
const TRIMMED_MESSAGE = 'CO-OPS station index trimmed to the row cap';
/** The bad row's name: it must never reach a log argument (G62: the exact sentinel, not a word). */
const SENTINEL = 'Sentinel Harbor';
const BAD_ROW = { id: '', name: SENTINEL, lat: 1, lng: 2 };

type Method = 'getTideStations' | 'getWaterLevelStations' | 'getWaterTempStations';
type CacheField = 'indexCache' | 'waterTempIndexCache';

interface Case {
  method: Method;
  good: IndexBody;
  cache: CacheField;
  /** `stations.length + dropped` for the good body plus one bad row, as a literal. */
  rows: number;
}

const CASES: Case[] = [
  { method: 'getTideStations', good: fixture('coops-stations-tidepredictions.json'), cache: 'indexCache', rows: 31 },
  { method: 'getWaterLevelStations', good: fixture('coops-stations-waterlevels.json'), cache: 'indexCache', rows: 25 },
  {
    method: 'getWaterTempStations',
    good: fixture('coops-water-temp/stations-expanded.json'),
    cache: 'waterTempIndexCache',
    rows: 6
  },
];

/** The good body with one unreadable row appended; `count` matches, so the refusal does not fire. */
function withBadRow(good: IndexBody): IndexBody {
  const stations = [...good.stations, BAD_ROW];
  return { ...good, count: stations.length, stations };
}

/** `COOPS_INDEX_MAX_ROWS + 1` rows: the bad row first (inside the cap), every other row valid. */
function overCapWithBadRow(): IndexBody {
  const stations: unknown[] = [BAD_ROW];
  for (let i = 1; i <= COOPS_INDEX_MAX_ROWS; i++) {
    stations.push({ id: `S${i}`, name: `Station ${i}`, lat: 10, lng: 10 });
  }
  return { count: stations.length, stations };
}

function cacheSize(s: CoopsService, field: CacheField): number {
  return (s as unknown as Record<CacheField, { getStats(): { size: number } }>)[field].getStats().size;
}

function warnCallsOf(log: typeof logger): unknown[][] {
  return (log.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
}

function warnCalls(): unknown[][] {
  return warnCallsOf(logger);
}

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe.each(CASES)('CoopsService.$method with a skipped row', ({ method, good, cache, rows }) => {
  it('resolves with dropped: 1, warns once with counts only, and is not cached', async () => {
    const body = withBadRow(good);
    mockGet.mockResolvedValue({ status: 200, data: body });
    const s = new CoopsService();

    const index = await s[method]();
    expect(index.dropped).toBe(1);
    expect(index.trimmed).toBe(false);
    expect(index.stations).toHaveLength(good.stations.length);
    expect(warnCalls()).toEqual([
      [DROPPED_MESSAGE, { service: 'CO-OPS', dropped: 1, rows, securityEvent: true }],
    ]);
    expect(cacheSize(s, cache)).toBe(0);
    expect(mockGet).toHaveBeenCalledTimes(1);

    await s[method]();
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(cacheSize(s, cache)).toBe(0);
  });

  it('a complete body resolves with no dropped key, no warn, and the second call is a cache hit', async () => {
    mockGet.mockResolvedValue({ status: 200, data: good });
    const s = new CoopsService();

    const index = await s[method]();
    expect('dropped' in index).toBe(false);
    expect(warnCalls()).toEqual([]);
    const second = await s[method]();
    expect(second).toEqual(index);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(cacheSize(s, cache)).toBe(1);
  });

  it('recovery: a dropped body, then the complete body is cached and the third call makes no request', async () => {
    mockGet.mockResolvedValueOnce({ status: 200, data: withBadRow(good) });
    mockGet.mockResolvedValueOnce({ status: 200, data: good });
    const s = new CoopsService();

    expect((await s[method]()).dropped).toBe(1);
    const second = await s[method]();
    expect('dropped' in second).toBe(false);
    expect(mockGet).toHaveBeenCalledTimes(2);
    const third = await s[method]();
    expect(third).toEqual(second);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(cacheSize(s, cache)).toBe(1);
  });

  it('a spaced id counts as dropped, is not cached, and a repaired body is read again and cached', async () => {
    const spaced = { ...good, count: good.stations.length + 1, stations: [...good.stations, { id: '  ', name: 'x', lat: 1, lng: 2 }] };
    mockGet.mockResolvedValueOnce({ status: 200, data: spaced });
    mockGet.mockResolvedValueOnce({ status: 200, data: good });
    const s = new CoopsService();

    expect((await s[method]()).dropped).toBe(1);
    expect(cacheSize(s, cache)).toBe(0);
    const second = await s[method]();
    expect('dropped' in second).toBe(false);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(cacheSize(s, cache)).toBe(1);
  });

  it('G185: a cold concurrent pair on a dropped body makes one request and both get the incomplete index', async () => {
    mockGet.mockResolvedValue({ status: 200, data: withBadRow(good) });
    const s = new CoopsService();

    const [a, b] = await Promise.all([s[method](), s[method]()]);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(a.dropped).toBe(1);
    expect(b).toEqual(a);
    expect(warnCalls().filter((c) => c[0] === DROPPED_MESSAGE)).toHaveLength(1);
    expect(cacheSize(s, cache)).toBe(0);
  });

  it('G169: with CACHE_ENABLED=false the dropped body still resolves with dropped: 1 and warns', async () => {
    vi.stubEnv('CACHE_ENABLED', 'false');
    vi.resetModules();
    // G21: the re-imported service logs through the re-imported logger; spy on that one.
    const { logger: freshLogger } = await import('../../src/utils/logger.js');
    vi.spyOn(freshLogger, 'warn').mockImplementation(() => undefined);
    const { CoopsService: Fresh } = await import('../../src/services/coops.js');
    mockGet.mockResolvedValue({ status: 200, data: withBadRow(good) });
    const s = new Fresh();

    expect((await s[method]()).dropped).toBe(1);
    expect(warnCallsOf(freshLogger)).toEqual([
      [DROPPED_MESSAGE, { service: 'CO-OPS', dropped: 1, rows, securityEvent: true }],
    ]);
    await s[method]();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('an index over the cap with a skipped row logs both warns, is returned, and is not cached', async () => {
    mockGet.mockResolvedValue({ status: 200, data: overCapWithBadRow() });
    const s = new CoopsService();

    const index = await s[method]();
    expect(index.trimmed).toBe(true);
    expect(index.dropped).toBe(1);
    expect(index.stations).toHaveLength(19999);
    expect(warnCalls()).toEqual([
      [TRIMMED_MESSAGE, { service: 'CO-OPS', maxRows: 20000, securityEvent: true }],
      [DROPPED_MESSAGE, { service: 'CO-OPS', dropped: 1, rows: 20000, securityEvent: true }],
    ]);
    expect(cacheSize(s, cache)).toBe(0);
    await s[method]();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('no warn argument carries the skipped row text', async () => {
    const body = withBadRow(good);
    // Positive control: the sentinel is in the body the service reads.
    expect(JSON.stringify(body)).toContain(SENTINEL);
    mockGet.mockResolvedValue({ status: 200, data: body });
    await new CoopsService()[method]();

    expect(warnCalls()).toHaveLength(1);
    for (const call of warnCalls()) {
      for (const arg of call) expect(JSON.stringify(arg)).not.toContain(SENTINEL);
    }
  });
});
