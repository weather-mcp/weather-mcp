import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { NOAAService } from '../../src/services/noaa.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';
import {
  InvalidLocationError,
  RateLimitError,
  ServiceUnavailableError
} from '../../src/errors/ApiError.js';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

/**
 * NWPS gauge status (RF-27, T1): the bounding-box list and the stage/flow series
 * are cached on CacheConfig.ttl.nwpsGaugeStatus (30 min), and a failed list fetch
 * propagates the error handleError mapped — after exactly one request, and never
 * an unparameterised /gauges request (the removed whole-catalogue fallback).
 *
 * The stub replaces the NWPS client's adapter, so the real response interceptor
 * and handleError run. Only Date is faked (G133): Cache expiry reads Date.now(),
 * and the cache-cleanup interval stays on the real clock.
 */

const T0 = new Date('2026-11-10T12:00:00Z').getTime();
const MINUTE = 60_000;
const MEMPHIS_BOX = { west: -90.6, south: 34.7, east: -89.5, north: 35.6 };

type Call = { url?: string; params?: Record<string, unknown> };
type Step = { status: number; data?: unknown } | { code: string };

type Client = { defaults: { adapter?: unknown } };

function nwpsClient(service: NOAAService): Client {
  return (service as unknown as { nwpsClient: Client }).nwpsClient;
}

function scriptAdapter(service: NOAAService, steps: Step[]): { calls: Call[] } {
  const calls: Call[] = [];
  nwpsClient(service).defaults.adapter = (config: InternalAxiosRequestConfig) => {
    const step = steps[Math.min(calls.length, steps.length - 1)];
    calls.push({ url: config.url, params: config.params as Record<string, unknown> | undefined });
    if ('code' in step) {
      return Promise.reject(new AxiosError(`timeout of 30000ms exceeded`, step.code, config));
    }
    const response = {
      data: step.data ?? {},
      status: step.status,
      statusText: String(step.status),
      headers: {},
      config,
      request: {}
    };
    if (step.status >= 200 && step.status < 300) {
      return Promise.resolve(response);
    }
    return Promise.reject(
      new AxiosError(`Request failed with status code ${step.status}`, AxiosError.ERR_BAD_RESPONSE, config, {}, response)
    );
  };
  return { calls };
}

const LIST_BODY = {
  gauges: [
    {
      lid: 'MEMT1',
      name: 'Mississippi River at Memphis',
      latitude: 35.1495,
      longitude: -90.049,
      status: {
        observed: { primary: 12.3, primaryUnit: 'ft', secondary: -999, secondaryUnit: 'kcfs', floodCategory: 'no_flooding', validTime: '2026-11-10T11:00:00Z' },
        forecast: { primary: -999, primaryUnit: 'ft', secondary: -999, secondaryUnit: 'kcfs', floodCategory: '', validTime: '' }
      }
    }
  ]
};

const SERIES_BODY = { observed: { data: [] }, forecast: { data: [] } };

function list(service: NOAAService): Promise<unknown> {
  return service.getNWPSGaugesInBoundingBox(MEMPHIS_BOX.west, MEMPHIS_BOX.south, MEMPHIS_BOX.east, MEMPHIS_BOX.north);
}

function assertEveryCallParameterised(calls: Call[]): void {
  for (const call of calls) {
    expect(call.url).toBe('/gauges');
    expect(call.params).toBeDefined();
    expect(call.params?.['bbox.xmin']).toBe(String(MEMPHIS_BOX.west));
    expect(call.params?.srid).toBe('EPSG_4326');
  }
}

beforeEach(() => {
  vi.spyOn(logger, 'info').mockImplementation(() => {});
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
  vi.spyOn(logger, 'error').mockImplementation(() => {});
  vi.spyOn(logger, 'debug').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('NWPS gauge list — cached on the 30-minute status clock', () => {
  it('reuses the list at +20 min and re-fetches at +31 min', async () => {
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [{ status: 200, data: LIST_BODY }]);

    const first = await list(service);
    expect(first).toHaveLength(1);
    expect(calls).toHaveLength(1);

    vi.setSystemTime(T0 + 20 * MINUTE);
    await list(service);
    expect(calls).toHaveLength(1);

    vi.setSystemTime(T0 + 31 * MINUTE);
    await list(service);
    expect(calls).toHaveLength(2);
    assertEveryCallParameterised(calls);
  });
});

describe('NWPS gauge list — one outward box for the cache key and the request', () => {
  type Box = [west: number, south: number, east: number, north: number];

  /** The four edges sent, in (west, south, east, north) order. */
  function requestedEdges(call: Call): number[] {
    return ['bbox.xmin', 'bbox.ymin', 'bbox.xmax', 'bbox.ymax'].map(name => Number(call.params?.[name]));
  }

  it('two callers 0.004° apart share one request that holds both boxes', async () => {
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [{ status: 200, data: LIST_BODY }]);

    await service.getNWPSGaugesInBoundingBox(-90.5705, 38.176, -89.6205, 39.077);
    await service.getNWPSGaugesInBoundingBox(-90.5745, 38.176, -89.6245, 39.077);

    expect(calls).toHaveLength(1);
    expect(calls[0].params).toEqual({
      'bbox.xmin': '-90.58',
      'bbox.ymin': '38.17',
      'bbox.xmax': '-89.62',
      'bbox.ymax': '39.08',
      srid: 'EPSG_4326'
    });
  });

  // [label, box asked for, box sent]
  const ROWS: Array<[string, Box, Box]> = [
    ['western longitudes', [-90.5705, 38.176, -89.6205, 39.077], [-90.58, 38.17, -89.62, 39.08]],
    ['eastern longitudes (Guam)', [144.3312, 12.9937, 145.2574, 13.8943], [144.33, 12.99, 145.26, 13.9]],
    ['southern latitudes', [-171.1734, -14.7212, -170.2316, -13.8189], [-171.18, -14.73, -170.23, -13.81]],
    ['edges on the limits', [-180, -90, 180, 90], [-180, -90, 180, 90]],
    ['edges just inside the limits', [-179.999, -89.999, 179.999, 89.999], [-180, -90, 180, 90]]
  ];

  it.each(ROWS)('%s: the key names the box that was sent, rounded outward', async (_label, asked, sent) => {
    const set = vi.spyOn(Cache.prototype, 'set');
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [{ status: 200, data: LIST_BODY }]);

    await service.getNWPSGaugesInBoundingBox(...asked);

    expect(calls).toHaveLength(1);
    const edges = requestedEdges(calls[0]);
    expect(edges).toEqual(sent);
    expect(edges[0]).toBeLessThanOrEqual(asked[0]);
    expect(edges[1]).toBeLessThanOrEqual(asked[1]);
    expect(edges[2]).toBeGreaterThanOrEqual(asked[2]);
    expect(edges[3]).toBeGreaterThanOrEqual(asked[3]);

    const keys = set.mock.calls.map(([key]) => key).filter(key => key.startsWith('nwps-gauges-bbox:'));
    expect(keys).toEqual([`nwps-gauges-bbox:${sent.map(edge => edge.toFixed(2)).join(',')}`]);
    expect(keys[0].slice('nwps-gauges-bbox:'.length).split(',').map(Number)).toEqual(edges);
  });

  it('an inverted box is refused on the raw edges, before any request', async () => {
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [{ status: 200, data: LIST_BODY }]);
    // Both boxes would be in order after the outward rounding.
    await expect(service.getNWPSGaugesInBoundingBox(-90.571, 38, -90.579, 39)).rejects.toThrow(
      'Invalid bounding box: west longitude must be less than east longitude'
    );
    await expect(service.getNWPSGaugesInBoundingBox(-91, 38.179, -90, 38.171)).rejects.toThrow(
      'Invalid bounding box: south latitude must be less than north latitude'
    );
    expect(calls).toHaveLength(0);
  });
});

describe('NWPS stage/flow series — the same status clock', () => {
  it('reuses the series at +20 min and re-fetches at +31 min', async () => {
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [{ status: 200, data: SERIES_BODY }]);

    await service.getNWPSStageFlow('MEMT1');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/gauges/MEMT1/stageflow');

    vi.setSystemTime(T0 + 20 * MINUTE);
    await service.getNWPSStageFlow('MEMT1');
    expect(calls).toHaveLength(1);

    vi.setSystemTime(T0 + 31 * MINUTE);
    await service.getNWPSStageFlow('MEMT1');
    expect(calls).toHaveLength(2);
  });
});

describe('NWPS gauge list — a failure propagates after one parameterised request', () => {
  it('429 → RateLimitError', async () => {
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [{ status: 429, data: {} }]);
    await expect(list(service)).rejects.toBeInstanceOf(RateLimitError);
    expect(calls).toHaveLength(1);
    assertEveryCallParameterised(calls);
  });

  it('400 with the live srid body → InvalidLocationError', async () => {
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [
      { status: 400, data: { code: 3, message: 'parsing field "srid": "EPSG_X" is not a valid value', details: [] } }
    ]);
    await expect(list(service)).rejects.toBeInstanceOf(InvalidLocationError);
    expect(calls).toHaveLength(1);
    assertEveryCallParameterised(calls);
  });

  it('503 → ServiceUnavailableError', async () => {
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [{ status: 503, data: {} }]);
    await expect(list(service)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(calls).toHaveLength(1);
    assertEveryCallParameterised(calls);
  });

  it('ECONNABORTED (timeout) → ServiceUnavailableError', async () => {
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [{ code: 'ECONNABORTED' }]);
    await expect(list(service)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(calls).toHaveLength(1);
    assertEveryCallParameterised(calls);
  });

  it('a failure is not cached: the next call issues a fresh request', async () => {
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [{ status: 503, data: {} }, { status: 200, data: LIST_BODY }]);
    await expect(list(service)).rejects.toBeInstanceOf(ServiceUnavailableError);
    const second = await list(service);
    expect(second).toHaveLength(1);
    expect(calls).toHaveLength(2);
    assertEveryCallParameterised(calls);
  });
});

describe('get_river_conditions — a rate-limited gauge list is an error result', () => {
  it('429 on the list → error block and isError true; detail and series never requested', async () => {
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [{ status: 429, data: {} }]);
    const result = await handleGetRiverConditions(
      { latitude: 35.1495, longitude: -90.049 },
      service,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    );
    expect(result.content[0].text).toContain('❌ **Error retrieving river gauge data**');
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/gauges');
    expect(calls[0].params?.srid).toBe('EPSG_4326');
  });
});

/**
 * Diff-review codex C1 (G4): an HTTP 200 whose body is not the gauge-list envelope
 * is an upstream failure, never an honest empty list. Only `{ gauges: [] }` is empty.
 */
describe('NWPS gauge list — an unusable HTTP-200 body is not an empty list', () => {
  const UNUSABLE: Array<[string, unknown]> = [
    ["axios's empty body ''", ''],
    ['an HTML maintenance page', '<html><body>Scheduled maintenance</body></html>'],
    ['a gateway error object', { error: 'maintenance' }],
    ['gauges: null', { gauges: null }],
    ['a bare array', [LIST_BODY.gauges[0]]],
    ['a non-empty list with no usable member', { gauges: [{}, { lid: 'X', name: 'Y', latitude: 'n/a', longitude: 1, status: {} }] }]
  ];

  it.each(UNUSABLE)('%s → ServiceUnavailableError, and nothing is cached', async (_label, body) => {
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [{ status: 200, data: body }, { status: 200, data: LIST_BODY }]);
    const error: unknown = await list(service).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as Error).message).not.toContain('maintenance');
    const second = await list(service);
    expect(second).toHaveLength(1);
    expect(calls).toHaveLength(2);
    assertEveryCallParameterised(calls);
  });

  it('{ gauges: [] } is the honest empty list, and is cached', async () => {
    const service = new NOAAService();
    const { calls } = scriptAdapter(service, [{ status: 200, data: { gauges: [] } }]);
    expect(await list(service)).toEqual([]);
    expect(await list(service)).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('drops an unusable member beside a usable one, with one securityEvent warning', async () => {
    const service = new NOAAService();
    scriptAdapter(service, [{ status: 200, data: { gauges: [{}, LIST_BODY.gauges[0], null] } }]);
    const result = (await list(service)) as Array<{ lid: string }>;
    expect(result.map(g => g.lid)).toEqual(['MEMT1']);
    expect((result as { unusable?: unknown }).unusable).toEqual([null, null]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      'NWPS gauge list has unusable members',
      expect.objectContaining({ total: 3, dropped: 2, securityEvent: true })
    );
  });
});

describe('get_river_conditions — an unusable gauge-list body is an error result', () => {
  const handle = (service: NOAAService) =>
    handleGetRiverConditions(
      { latitude: 35.1495, longitude: -90.049 },
      service,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    );

  /** A copy of the entry above with one field damaged, so many degrees north of the point asked for. */
  const damaged = (degrees: number, change: Record<string, unknown> = { name: null }): Record<string, unknown> => ({
    ...LIST_BODY.gauges[0], latitude: 35.1495 + degrees, longitude: -90.049, ...change
  });
  const answer = async (...gauges: unknown[]): Promise<string> => {
    const service = new NOAAService();
    scriptAdapter(service, [{ status: 200, data: { gauges } }]);
    vi.spyOn(service, 'getNWPSGauge').mockRejectedValue(new Error('not needed'));
    vi.spyOn(service, 'getNWPSStageFlow').mockRejectedValue(new Error('not needed'));
    const result = await handle(service);
    expect(result.isError).toBeUndefined();
    return result.content[0].text;
  };
  const good = LIST_BODY.gauges[0];
  const far = { ...good, latitude: 35.1495 + 0.5 };

  it('counts the gauges in the radius that cannot be read, and then has no ✅', async () => {
    const clean = await answer(good);
    expect(clean).toContain('✅');
    const line = (text: string): string => `⚪ **Not shown: ${text}. That is not an all-clear.**\n\n`;
    const expected = (text: string): string =>
      clean.replaceAll('✅', '⚪').replace('**Found 1 river gauge**\n\n', `**Found 1 river gauge**\n\n${line(text)}`);
    expect(await answer(good, damaged(0.1))).toBe(expected("1 gauge within 50 km that this server cannot read in NOAA's list"));
    expect(await answer(good, damaged(0.1), damaged(0, { status: 'x' }))).toBe(
      expected("2 gauges within 50 km that this server cannot read in NOAA's list")
    );
    expect(await answer(good, damaged(0, { latitude: '35.1' }))).toBe(
      expected("1 gauge that this server cannot read in NOAA's list, with no usable place, so perhaps farther away than 50 km")
    );
    expect(await answer(good, damaged(0.1), null, damaged(0, { longitude: 999, lid: 4 }))).toBe(
      expected("3 gauges that this server cannot read in NOAA's list, 2 of them with no usable place, so perhaps farther away than 50 km")
    );
  });

  it('says nothing about one outside the radius, and keeps the ✅', async () => {
    expect(await answer(good, damaged(0.5))).toBe(await answer(good));
  });

  it('counts them when no other gauge is in the radius', async () => {
    const text = await answer(far, damaged(0.1));
    expect(text).toContain("⚪ **Not shown: 1 gauge within 50 km that this server cannot read in NOAA's list. That is not an all-clear.**\n\n");
    expect(text).toContain('No other river gauges found within 50 km');
    expect(await answer(far, damaged(0.5))).toBe(await answer(far));
    expect(await answer(far)).toContain('ℹ️ **No river gauges found within 50 km**');
  });

  it('a string body → error block and isError true, never "No river gauges found"', async () => {
    const service = new NOAAService();
    scriptAdapter(service, [{ status: 200, data: 'upstream maintenance page' }]);
    const result = await handle(service);
    const text = result.content[0].text;
    expect(text).toContain('❌ **Error retrieving river gauge data**');
    expect(text).not.toContain('No river gauges found');
    expect(text).not.toContain('maintenance page');
    expect(result.isError).toBe(true);
  });

  it('control: { gauges: [] } → the normal no-gauges answer, with no error flag', async () => {
    const service = new NOAAService();
    scriptAdapter(service, [{ status: 200, data: { gauges: [] } }]);
    const result = await handle(service);
    expect(result.content[0].text).toContain('No river gauges found');
    expect(result.isError).toBeUndefined();
  });
});
