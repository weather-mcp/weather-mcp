/**
 * The tide and water-level station indexes refuse a malformed body before it is parsed or cached
 * (plan-coops-index-hygiene T2): an `error` key (a 4xx error envelope included, G187), an empty
 * list, or a `count` that differs from the list is a failure, logged once with its reason and no body
 * text, never cached (G7, G169), and never "no station nearby" (G4, G8).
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
import {
  OBSERVED_COVERAGE_LINE,
  PART_FAILURE_LINES,
  parseStationIndex,
  type StationIndex,
  type StationIndexRefusal,
} from '../../src/utils/tides.js';
import { fetchObservedWaterData, renderObservedSection } from '../../src/handlers/observedWaterSection.js';
import type { NdbcService } from '../../src/services/ndbc.js';

/** Live captures, 2026-11-29 (indexes trimmed to a few dozen verbatim rows; `count` equals the list). */
function fixture(name: string): { count: number; stations: unknown[] } {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as {
    count: number;
    stations: unknown[];
  };
}
const TIDE_INDEX = fixture('coops-stations-tidepredictions.json');
const WL_INDEX = fixture('coops-stations-waterlevels.json');

const SHAPE_ERROR = /^CO-OPS station index was not in the expected shape$/;
/** A body-text sentinel that must never reach a log argument. */
const BODY_SENTINEL = 'station index unavailable sentinel-7731';

const BOSTON = { latitude: 42.3584, longitude: -71.0598 };
const NOW = Date.UTC(2026, 10, 29, 5, 30);

type Method = 'getTideStations' | 'getWaterLevelStations';

interface Delivery {
  kind: 'resolve' | 'reject';
  value: unknown;
}

function axios400(data: unknown): Error {
  return Object.assign(new Error('Request failed with status code 400'), { response: { status: 400, data } });
}

function refusedBodies(good: { count: number; stations: unknown[] }): Array<[string, Delivery, StationIndexRefusal]> {
  const envelope = { error: { message: BODY_SENTINEL }, stations: good.stations, count: good.count };
  return [
    ['a 200 error envelope beside a list', { kind: 'resolve', value: { status: 200, data: envelope } }, 'error'],
    ['a 400 error envelope (G187)', { kind: 'reject', value: axios400(envelope) }, 'error'],
    ['a 200 empty list', { kind: 'resolve', value: { status: 200, data: { stations: [], count: 0 } } }, 'empty'],
    [
      'a 200 list whose count disagrees',
      { kind: 'resolve', value: { status: 200, data: { ...good, count: 3502 } } },
      'count',
    ],
  ];
}

function deliver(d: Delivery): void {
  if (d.kind === 'resolve') mockGet.mockResolvedValueOnce(d.value);
  else mockGet.mockRejectedValueOnce(d.value);
}

function indexSize(s: CoopsService): number {
  return (s as unknown as { indexCache: { getStats(): { size: number } } }).indexCache.getStats().size;
}

function warnCalls(): unknown[][] {
  return (logger.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
}

function refusalWarns(): unknown[][] {
  return warnCalls().filter((c) => c[0] === 'CO-OPS station index refused');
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

const METHODS: Array<[Method, { count: number; stations: unknown[] }]> = [
  ['getTideStations', TIDE_INDEX],
  ['getWaterLevelStations', WL_INDEX],
];

describe.each(METHODS)('CoopsService.%s refuses a malformed index', (method, good) => {
  it.each(refusedBodies(good))('%s: rejects with the fixed text, warns once, caches nothing', async (_n, d, reason) => {
    deliver(d);
    deliver(d);
    const s = new CoopsService();
    await expect(s[method]()).rejects.toThrow(SHAPE_ERROR);
    expect(refusalWarns()).toEqual([['CO-OPS station index refused', { service: 'CO-OPS', reason }]]);
    expect(JSON.stringify(warnCalls())).not.toContain(BODY_SENTINEL);
    expect(indexSize(s)).toBe(0);
    expect(mockGet).toHaveBeenCalledTimes(1);

    await expect(s[method]()).rejects.toThrow(SHAPE_ERROR);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('failure then recovery: a refused body, then the good body resolves and is cached', async () => {
    mockGet.mockResolvedValueOnce({ status: 200, data: { stations: [], count: 0 } });
    mockGet.mockResolvedValueOnce({ status: 200, data: good });
    const s = new CoopsService();
    await expect(s[method]()).rejects.toThrow(SHAPE_ERROR);
    const second = await s[method]();
    expect(second.stations).toHaveLength(good.stations.length);
    expect(second.trimmed).toBe(false);
    expect(mockGet).toHaveBeenCalledTimes(2);
    const third = await s[method]();
    expect(third).toEqual(second);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(indexSize(s)).toBe(1);
  });

  it('G185: a cold concurrent pair on a refused body makes one request and both reject', async () => {
    mockGet.mockResolvedValue({ status: 200, data: { stations: [], count: 0 } });
    const s = new CoopsService();
    const [a, b] = await Promise.allSettled([s[method](), s[method]()]);
    expect(mockGet).toHaveBeenCalledTimes(1);
    for (const r of [a, b]) {
      expect(r.status).toBe('rejected');
      if (r.status === 'rejected') expect(String((r.reason as Error).message)).toMatch(SHAPE_ERROR);
    }
    expect(indexSize(s)).toBe(0);
  });

  it('G10: the good body resolves to exactly the parse of that body and logs no warn', async () => {
    mockGet.mockResolvedValue({ status: 200, data: good });
    const index = await new CoopsService()[method]();
    const expected: StationIndex = parseStationIndex(good);
    expect(expected.stations.length).toBeGreaterThan(0);
    expect(index).toEqual(expected);
    expect(warnCalls()).toEqual([]);
  });

  it('G169: with CACHE_ENABLED=false a refused body throws the same text', async () => {
    vi.stubEnv('CACHE_ENABLED', 'false');
    vi.resetModules();
    const { CoopsService: Fresh } = await import('../../src/services/coops.js');
    mockGet.mockResolvedValue({ status: 200, data: { stations: [], count: 0 } });
    const s = new Fresh();
    await expect(s[method]()).rejects.toThrow(SHAPE_ERROR);
    await expect(s[method]()).rejects.toThrow(SHAPE_ERROR);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});

describe('the observed section through the real service', () => {
  it('an empty tide and water-level index renders both failure lines, never the coverage line', async () => {
    const service = new CoopsService();
    const get = vi.fn(async (_path: string, cfg: { params: Record<string, string> }) => {
      if (cfg.params.type === 'tidepredictions' || cfg.params.type === 'waterlevels') {
        return { status: 200, data: { stations: [], count: 0 } };
      }
      throw new Error(`unexpected request ${JSON.stringify(cfg.params)}`);
    });
    (service as unknown as { client: { get: typeof get } }).client = { get };
    const ndbc = {
      getLatestObservations: vi.fn<NdbcService['getLatestObservations']>(async () => ({ rows: [], trimmed: false })),
    };

    const data = await fetchObservedWaterData(
      BOSTON.latitude,
      BOSTON.longitude,
      service,
      ndbc as unknown as NdbcService,
      NOW
    );
    expect(data.tide).toEqual({ kind: 'failed' });
    expect(data.waterLevel).toEqual({ kind: 'failed' });
    expect(data.buoy).toEqual({ kind: 'none-nearby' });

    const section = renderObservedSection(data, 'America/New_York');
    const lines = section.split('\n');
    expect(lines).toContain(PART_FAILURE_LINES.tide);
    expect(lines).toContain(PART_FAILURE_LINES.waterLevel);
    expect(section.split(OBSERVED_COVERAGE_LINE).length - 1).toBe(0);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
