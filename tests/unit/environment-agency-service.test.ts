/**
 * Unit tests for `EnvironmentAgencyService` (`src/services/environmentAgency.ts`),
 * the UK Environment Agency flood-monitoring client.
 *
 * Mocking follows the `national-cap-service.test.ts` scaffold: a hoisted
 * `mockGet`, and `vi.mock('axios', ...)` exposing only `default.create`. The
 * service under test never installs a response interceptor (unlike
 * `NationalCapService`), so the mocked client here only needs `get`.
 *
 * No network: every request is served from `mockGet`.
 */

import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({
  mockGet: vi.fn()
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args)
    }))
  }
}));

import axios from 'axios';
import {
  EnvironmentAgencyService,
  type EAStationThresholds
} from '../../src/services/environmentAgency.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { parseEaFloods, EaFloodShapeError } from '../../src/utils/eaFloodWarnings.js';
import type { EAStation, EAStationListResponse } from '../../src/types/environmentAgency.js';

function loadFixture<T>(name: string): T {
  const text = readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
  return JSON.parse(text) as T;
}

const L2402_DETAIL = loadFixture<{ items: EAStation }>('ea-station-L2402.json');
const YORK_STATIONS = loadFixture<EAStationListResponse>('ea-stations-york.json');

/** Reach the service's private cache the way this repo's other service tests reach private state. */
function cacheOf(service: EnvironmentAgencyService): Cache<unknown> {
  return (service as unknown as { cache: Cache<unknown> }).cache;
}

function jsonResponse<T>(data: T, status = 200) {
  return Promise.resolve({ data, status });
}

describe('EnvironmentAgencyService', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mockGet.mockReset();
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  function makeService(): EnvironmentAgencyService {
    return new EnvironmentAgencyService();
  }

  // ------------------------------------------------------------------
  // getStationsNear — G6, unfiltered
  // ------------------------------------------------------------------
  describe('getStationsNear', () => {
    it('returns the unfiltered list — the riverName filter is read-time, not fetch-time (G6)', async () => {
      mockGet.mockImplementation(() => jsonResponse(YORK_STATIONS));
      const service = makeService();

      const result = await service.getStationsNear(53.96, -1.08, 25);

      // The fixture carries a mix of stations with and without riverName.
      const withRiver = (YORK_STATIONS.items as EAStation[]).filter(
        s => typeof s.riverName === 'string'
      ).length;
      const withoutRiver = (YORK_STATIONS.items as EAStation[]).length - withRiver;
      expect(withRiver).toBeGreaterThan(0);
      expect(withoutRiver).toBeGreaterThan(0);

      // Nothing is filtered out — every fixture station comes back.
      expect(result.stations).toHaveLength((YORK_STATIONS.items as EAStation[]).length);
      expect(result.stations.some(s => s.riverName === undefined)).toBe(true);
      expect(result.truncated).toBe(false);
    });
  });

  // ------------------------------------------------------------------
  // getLatestLevelReadings — cached whole, keyed by measure URL
  // ------------------------------------------------------------------
  describe('getLatestLevelReadings', () => {
    it('caches the bulk readings map whole, keyed by measure @id', async () => {
      const measureId = 'http://environment.data.gov.uk/flood-monitoring/id/measures/L2402-level-stage-i-15_min-m';
      mockGet.mockImplementation(() =>
        jsonResponse({
          items: [{ measure: measureId, dateTime: '2026-09-02T19:15:00Z', value: 0.562 }]
        })
      );
      const service = makeService();

      const result = await service.getLatestLevelReadings();
      expect(result.readings.get(measureId)).toEqual({ dateTime: '2026-09-02T19:15:00Z', value: 0.562 });
      expect(result.truncated).toBe(false);

      // Cached whole: a second call within TTL makes no new request.
      mockGet.mockClear();
      const second = await service.getLatestLevelReadings();
      expect(mockGet).not.toHaveBeenCalled();
      expect(second.readings.get(measureId)?.value).toBe(0.562);
    });

    it('drops an item with a null value rather than coercing it to 0', async () => {
      const measureId = 'http://environment.data.gov.uk/flood-monitoring/id/measures/some-measure';
      mockGet.mockImplementation(() =>
        jsonResponse({
          items: [{ measure: measureId, dateTime: '2026-09-02T19:15:00Z', value: null }]
        })
      );
      const service = makeService();
      const result = await service.getLatestLevelReadings();
      expect(result.readings.has(measureId)).toBe(false);
    });

    it.each([['a list', [1.1, 1.2]], ['a list of one', [1.1]], ['an empty list', []], ['a number as text', '1.1'], ['a word', 'abc'], ['an empty text', '']])(
      'keeps a value that is %s as sent and not a number', async (_name, value) => {
        mockGet.mockImplementation(() => jsonResponse({ items: [{ measure: 'm1', dateTime: '2026-09-02T19:15:00Z', value }] }));
        const { readings } = await makeService().getLatestLevelReadings();
        expect(readings.get('m1')).toEqual({ dateTime: '2026-09-02T19:15:00Z', value: NaN });
      }
    );

    it.each([['absent', {}], ['true', { value: true }], ['an object', { value: { a: 1 } }], ['not finite', { value: Infinity }]])(
      'drops an item whose value is %s, as before', async (_name, fields) => {
        mockGet.mockImplementation(() => jsonResponse({ items: [{ measure: 'm1', dateTime: '2026-09-02T19:15:00Z', ...fields }] }));
        expect((await makeService().getLatestLevelReadings()).readings.has('m1')).toBe(false);
      }
    );

    it.each([['absent', {}], ['null', { dateTime: null }], ['a number', { dateTime: 5 }], ['empty', { dateTime: '' }]])(
      'keeps a text or a list whose time is %s, with no time made up', async (_name, time) => {
        for (const value of ['abc', [1.1]]) {
          mockGet.mockImplementation(() => jsonResponse({ items: [{ measure: 'm1', value, ...time }] }));
          expect((await makeService().getLatestLevelReadings()).readings.get('m1')).toEqual({ dateTime: '', value: NaN });
        }
      }
    );

    it('still drops a null value and a number that have no time', async () => {
      mockGet.mockImplementation(() => jsonResponse({ items: [{ measure: 'm1', value: null }, { measure: 'm2', value: 1.2 }] }));
      expect((await makeService().getLatestLevelReadings()).readings.size).toBe(0);
    });

    it('keeps the newest of the values that are not a number, by the moment and in any order', async () => {
      const at = (dateTime?: string) => ({ measure: 'm1', value: 'abc', ...(dateTime === undefined ? {} : { dateTime }) });
      // 20:00+01:00 is 19:00Z, so the text that sorts last is the older one
      const [older, newer, unreadable] = [at('2026-09-02T20:00:00+01:00'), at('2026-09-02T19:15:00Z'), at('yesterday')];
      const cases: Array<[unknown[], string]> = [
        [[older, newer], '2026-09-02T19:15:00Z'], [[newer, older], '2026-09-02T19:15:00Z'],
        [[older, unreadable, newer], 'yesterday'], [[unreadable, older], 'yesterday'], [[older, at()], '']
      ];
      for (const [items, expected] of cases) {
        mockGet.mockImplementation(() => jsonResponse({ items }));
        expect((await makeService().getLatestLevelReadings()).readings.get('m1')).toEqual({ dateTime: expected, value: NaN });
      }
    });

    it('never puts a list in the place of a number for the same measure, in either order', async () => {
      const number = { measure: 'm1', dateTime: '2026-09-02T19:15:00Z', value: 3.4 };
      const list = { measure: 'm1', dateTime: '2026-09-02T19:30:00Z', value: [1.1] };
      for (const items of [[number, list], [list, number]]) {
        mockGet.mockImplementation(() => jsonResponse({ items }));
        expect((await makeService().getLatestLevelReadings()).readings.get('m1')?.value).toBe(3.4);
      }
    });
  });

  // ------------------------------------------------------------------
  // Cache key shape — G5
  // ------------------------------------------------------------------
  describe('cache key shape (G5)', () => {
    it('getStationsNear keys on the generateKey tuple, distinct per component', async () => {
      mockGet.mockImplementation(() => jsonResponse({ items: [] }));
      const service = makeService();
      await service.getStationsNear(53.96, -1.08, 25);

      const expectedKey = Cache.generateKey('ea', 'stations', 53.96, -1.08, 25);
      expect(cacheOf(service).get(expectedKey)).toBeDefined();
    });

    it('getLatestLevelReadings keys on a fixed no-argument tuple', async () => {
      mockGet.mockImplementation(() => jsonResponse({ items: [] }));
      const service = makeService();
      await service.getLatestLevelReadings();

      const expectedKey = Cache.generateKey('ea', 'readings-latest');
      expect(cacheOf(service).get(expectedKey)).toBeDefined();
    });

    it('getStationDetail keys on the station reference, alphanumeric identifiers kept distinct', async () => {
      mockGet.mockImplementation(() => jsonResponse(L2402_DETAIL));
      const service = makeService();
      await service.getStationDetail('L2402');

      const expectedKey = Cache.generateKey('ea', 'station', 'L2402');
      expect(cacheOf(service).get(expectedKey)).toBeDefined();

      // A different reference must not collide with L2402's entry.
      const otherKey = Cache.generateKey('ea', 'station', 'E70824');
      expect(cacheOf(service).get(otherKey)).toBeUndefined();
    });
  });

  // ------------------------------------------------------------------
  // Single-flight / rejection hygiene
  // ------------------------------------------------------------------
  describe('single-flight and rejection hygiene', () => {
    it('collapses concurrent same-key calls into one request', async () => {
      let resolveFn: ((value: unknown) => void) | undefined;
      mockGet.mockImplementation(
        () =>
          new Promise(resolve => {
            resolveFn = resolve;
          })
      );
      const service = makeService();

      const p1 = service.getStationsNear(53.96, -1.08, 25);
      const p2 = service.getStationsNear(53.96, -1.08, 25);

      expect(mockGet).toHaveBeenCalledTimes(1);
      resolveFn!({ data: { items: [] }, status: 200 });

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toEqual(r2);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('a rejected pull is neither cached nor left in the in-flight map — a later call issues a new request', async () => {
      mockGet.mockImplementationOnce(() => Promise.reject({ response: { status: 500 } }));
      const service = makeService();

      await expect(service.getStationsNear(53.96, -1.08, 25)).rejects.toThrow(
        'Environment Agency flood-monitoring server error (status 500)'
      );

      const key = Cache.generateKey('ea', 'stations', 53.96, -1.08, 25);
      expect(cacheOf(service).get(key)).toBeUndefined();
      expect(
        (service as unknown as { inFlight: Map<string, Promise<unknown>> }).inFlight.has(key)
      ).toBe(false);

      mockGet.mockImplementationOnce(() => jsonResponse({ items: [] }));
      const second = await service.getStationsNear(53.96, -1.08, 25);
      expect(second.stations).toEqual([]);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });

  // ------------------------------------------------------------------
  // Fixed error messages — no URL ever leaks
  // ------------------------------------------------------------------
  describe('fixed error messages', () => {
    it('429 -> rate limit exceeded', async () => {
      mockGet.mockImplementation(() => Promise.reject({ response: { status: 429 } }));
      const service = makeService();
      await expect(service.getStationsNear(1, 1, 1)).rejects.toThrow(
        'Environment Agency flood-monitoring rate limit exceeded'
      );
    });

    it('5xx -> server error, naming the status', async () => {
      mockGet.mockImplementation(() => Promise.reject({ response: { status: 503 } }));
      const service = makeService();
      await expect(service.getStationsNear(1, 1, 1)).rejects.toThrow(
        'Environment Agency flood-monitoring server error (status 503)'
      );
    });

    it('other non-2xx -> generic status message', async () => {
      mockGet.mockImplementation(() => Promise.reject({ response: { status: 404 } }));
      const service = makeService();
      await expect(service.getStationsNear(1, 1, 1)).rejects.toThrow(
        'Environment Agency flood-monitoring returned status 404'
      );
    });

    it('timeout -> fixed timeout message', async () => {
      mockGet.mockImplementation(() => Promise.reject({ code: 'ECONNABORTED' }));
      const service = makeService();
      await expect(service.getStationsNear(1, 1, 1)).rejects.toThrow(
        'Environment Agency flood-monitoring request timed out'
      );
    });

    it('connection failure -> fixed connection message', async () => {
      mockGet.mockImplementation(() => Promise.reject({ code: 'ENOTFOUND' }));
      const service = makeService();
      await expect(service.getStationsNear(1, 1, 1)).rejects.toThrow(
        'Unable to connect to the Environment Agency flood-monitoring API'
      );
    });

    it.each(['ECONNRESET', 'EAI_AGAIN', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH'])(
      'connection code %s -> fixed connection message, one request',
      async (code) => {
        mockGet.mockImplementation(() => Promise.reject({ code }));
        const service = makeService();
        await expect(service.getStationsNear(1, 1, 1)).rejects.toThrow(
          'Unable to connect to the Environment Agency flood-monitoring API'
        );
        expect(mockGet).toHaveBeenCalledTimes(1);
      }
    );

    it('oversize body -> fixed too-large message', async () => {
      mockGet.mockImplementation(() =>
        Promise.reject({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 4194304 exceeded' })
      );
      const service = makeService();
      await expect(service.getStationsNear(1, 1, 1)).rejects.toThrow(
        'Environment Agency flood-monitoring response too large'
      );
    });

    it('no thrown message and no logger argument contains a URL', async () => {
      const cases: unknown[] = [
        { response: { status: 429 } },
        { response: { status: 503 } },
        { response: { status: 404 } },
        { code: 'ECONNABORTED' },
        { code: 'ENOTFOUND' },
        { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 4194304 exceeded https://environment.data.gov.uk/leak' }
      ];

      for (const rejection of cases) {
        warnSpy.mockClear();
        errorSpy.mockClear();
        mockGet.mockImplementation(() => Promise.reject(rejection));
        const service = makeService();
        let thrown: Error | undefined;
        try {
          await service.getStationsNear(1, 1, 1);
        } catch (e) {
          thrown = e as Error;
        }
        expect(thrown).toBeInstanceOf(Error);
        expect(thrown!.message).not.toContain('environment.data.gov.uk');

        const allLoggerCalls = [...warnSpy.mock.calls, ...errorSpy.mock.calls];
        expect(JSON.stringify(allLoggerCalls)).not.toContain('environment.data.gov.uk');
      }
    });
  });

  // ------------------------------------------------------------------
  // G7 — the centrepiece: what is actually stored in the cache
  // ------------------------------------------------------------------
  describe('getStationDetail — G7, the threshold projection', () => {
    it('caches an object carrying typicalRangeHigh/typicalRangeLow and NO latestReading or reading value anywhere', async () => {
      mockGet.mockImplementation(() => jsonResponse(L2402_DETAIL));
      const service = makeService();

      const returned = await service.getStationDetail('L2402');
      expect(returned).not.toBeNull();
      expect(returned!.typicalRangeHigh).toBe(2.247);
      expect(returned!.typicalRangeLow).toBe(0.417);

      // The proof: read the cache value back directly, not the return value.
      const cacheKey = Cache.generateKey('ea', 'station', 'L2402');
      const cached = cacheOf(service).get(cacheKey) as EAStationThresholds;
      expect(cached).toBeDefined();
      expect(cached.typicalRangeHigh).toBe(2.247);
      expect(cached.typicalRangeLow).toBe(0.417);

      // No reading field anywhere in the cached object — by construction,
      // not by scanning for a specific key name.
      expect(cached).not.toHaveProperty('latestReading');
      expect(cached).not.toHaveProperty('measures');
      const serializedCached = JSON.stringify(cached);
      // The two live reading values on the L2402 fixture (0.562 m Stage,
      // 2.438 mAOD Downstream Stage) must not appear in what was stored.
      expect(serializedCached).not.toContain('0.562');
      expect(serializedCached).not.toContain('2.438');
      // And the exact fields a raw response/measure would carry are absent.
      expect(Object.keys(cached).sort()).toEqual(['datum', 'highestOnRecord', 'scaleMax', 'typicalRangeHigh', 'typicalRangeLow']);
    });

    it('a second call within TTL is served from cache — no new request, still no reading field', async () => {
      mockGet.mockImplementation(() => jsonResponse(L2402_DETAIL));
      const service = makeService();

      await service.getStationDetail('L2402');
      mockGet.mockClear();
      const second = await service.getStationDetail('L2402');

      expect(mockGet).not.toHaveBeenCalled();
      expect(second).not.toHaveProperty('latestReading');
      expect(second!.typicalRangeHigh).toBe(2.247);
    });

    it('a stageScale arriving as a URL string yields null, not a throw', async () => {
      const listShapedDetail = {
        items: {
          ...L2402_DETAIL.items,
          stageScale: 'http://environment.data.gov.uk/flood-monitoring/id/stations/L2402/stageScale'
        }
      };
      mockGet.mockImplementation(() => jsonResponse(listShapedDetail));
      const service = makeService();

      await expect(service.getStationDetail('L2402')).resolves.toBeNull();
    });
  });

  // ------------------------------------------------------------------
  // Bounds
  // ------------------------------------------------------------------
  describe('bounds', () => {
    const rows = (n: number): EAStation[] =>
      Array.from({ length: n }, (_unused, i) => ({ notation: `S${i}`, riverName: 'Test River' }));

    it.each([1001, 3622, 10_000])('keeps all of a list of %i stations, with no warning', async n => {
      mockGet.mockImplementation(() => jsonResponse({ items: rows(n) }));

      const result = await makeService().getStationsNear(1, 1, 1);
      expect(result.truncated).toBe(false);
      expect(result.stations).toHaveLength(n);
      expect(result.stations.at(-1)?.notation).toBe(`S${n - 1}`);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('keeps no station of a list of 10,001, and warns once', async () => {
      mockGet.mockImplementation(() => jsonResponse({ items: rows(10_001) }));

      expect(await makeService().getStationsNear(1, 1, 1)).toEqual({ stations: [], truncated: true });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        'Environment Agency station list exceeds max entries',
        expect.objectContaining({ length: 10_001, maxEntries: 10_000, securityEvent: true })
      );
    });

    it('allows a body of 32 MiB', () => {
      vi.mocked(axios.create).mockClear();
      makeService();
      expect(axios.create).toHaveBeenCalledWith(
        expect.objectContaining({ maxContentLength: 33_554_432, maxBodyLength: 33_554_432 })
      );
    });
  });

  // ------------------------------------------------------------------
  // getFloodWarnings — alerts TTL, parsed projection, fixed refusals
  // ------------------------------------------------------------------
  describe('getFloodWarnings', () => {
    const TETBURY = loadFixture<unknown>('ea-floods-tetbury-20261204.json');

    it('requests /id/floods with lat, long and dist only, rounded to 4 dp', async () => {
      mockGet.mockImplementation(() => jsonResponse(TETBURY));
      const service = makeService();

      await service.getFloodWarnings(51.63804, -2.15899);

      expect(mockGet).toHaveBeenCalledTimes(1);
      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toMatch(/\/id\/floods$/);
      expect(config.params).toEqual({ lat: 51.638, long: -2.159, dist: 1 });
    });

    it('resolves the Tetbury fixture to the parsed projection', async () => {
      mockGet.mockImplementation(() => jsonResponse(TETBURY));
      const list = await makeService().getFloodWarnings(51.638, -2.159);
      expect(list).toEqual(parseEaFloods(TETBURY));
      expect(list.items).toHaveLength(1);
      expect(list.items[0].floodAreaId).toBe('112WAFTUBA');
      expect(list.items[0].level).toBe(3);
    });

    it('serves a second call, and a 5-dp neighbour rounding to the same 4 dp, from one request', async () => {
      mockGet.mockImplementation(() => jsonResponse(TETBURY));
      const service = makeService();
      await service.getFloodWarnings(51.638, -2.159);
      await service.getFloodWarnings(51.638, -2.159);
      await service.getFloodWarnings(51.63804, -2.15896);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('collapses two concurrent cold calls onto one request (G185)', async () => {
      let resolveFn: ((v: unknown) => void) | undefined;
      mockGet.mockImplementation(() => new Promise(resolve => { resolveFn = resolve; }));
      const service = makeService();
      const p1 = service.getFloodWarnings(51.638, -2.159);
      const p2 = service.getFloodWarnings(51.638, -2.159);
      expect(mockGet).toHaveBeenCalledTimes(1);
      resolveFn!({ data: TETBURY, status: 200 });
      const [a, b] = await Promise.all([p1, p2]);
      expect(a).toEqual(b);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('stores the parsed projection under the key and the alerts TTL', async () => {
      mockGet.mockImplementation(() => jsonResponse(TETBURY));
      const service = makeService();
      const setSpy = vi.spyOn(cacheOf(service), 'set');

      const list = await service.getFloodWarnings(51.638, -2.159);

      const key = Cache.generateKey('ea', 'floods', 51.638, -2.159, 1);
      expect(key).toBe('ea:floods:51.638:-2.159:1');
      expect(setSpy).toHaveBeenCalledTimes(1);
      expect(setSpy).toHaveBeenCalledWith(key, list, CacheConfig.ttl.alerts);
      expect(JSON.stringify(cacheOf(service).get(key))).not.toContain('polygon');
    });

    it('refuses a wrong-shaped 200: fixed message, one warn, not cached, logged mark set', async () => {
      mockGet.mockImplementation(() => jsonResponse({ items: {} }));
      const service = makeService();

      let thrown: unknown;
      try {
        await service.getFloodWarnings(51.638, -2.159);
      } catch (e) {
        thrown = e;
      }
      expect((thrown as Error).message).toBe('Environment Agency flood warnings response is not usable');
      expect(wasLogged(thrown)).toBe(true);
      const refusals = warnSpy.mock.calls.filter(
        (c: unknown[]) => c[0] === 'Environment Agency flood warnings response not usable'
      );
      expect(refusals).toHaveLength(1);
      expect(refusals[0][1]).toEqual({
        service: 'EnvironmentAgency',
        operation: 'getFloodWarnings',
        securityEvent: true
      });

      await expect(service.getFloodWarnings(51.638, -2.159)).rejects.toThrow('not usable');
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['timeout', { code: 'ECONNABORTED' }, 'Environment Agency flood-monitoring request timed out'],
      ['429', { response: { status: 429 } }, 'Environment Agency flood-monitoring rate limit exceeded'],
      ['500', { response: { status: 500 } }, 'Environment Agency flood-monitoring server error (status 500)'],
      ['404', { response: { status: 404 } }, 'Environment Agency flood-monitoring returned status 404'],
      ['ENOTFOUND', { code: 'ENOTFOUND' }, 'Unable to connect to the Environment Agency flood-monitoring API'],
      ['ECONNRESET', { code: 'ECONNRESET' }, 'Unable to connect to the Environment Agency flood-monitoring API'],
      ['EAI_AGAIN', { code: 'EAI_AGAIN' }, 'Unable to connect to the Environment Agency flood-monitoring API'],
      ['EPIPE', { code: 'EPIPE' }, 'Unable to connect to the Environment Agency flood-monitoring API'],
      ['ENETUNREACH', { code: 'ENETUNREACH' }, 'Unable to connect to the Environment Agency flood-monitoring API'],
      ['EHOSTUNREACH', { code: 'EHOSTUNREACH' }, 'Unable to connect to the Environment Agency flood-monitoring API'],
      [
        'oversize',
        { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 4194304 exceeded' },
        'Environment Agency flood-monitoring response too large'
      ]
    ])('transport failure (%s): fixed message, logged mark, no coordinate or host in any log', async (_n, rejection, message) => {
      mockGet.mockImplementation(() => Promise.reject(rejection));
      const service = makeService();

      let thrown: unknown;
      try {
        await service.getFloodWarnings(51.638, -2.159);
      } catch (e) {
        thrown = e;
      }
      expect((thrown as Error).message).toBe(message);
      expect(wasLogged(thrown)).toBe(true);
      expect(thrown).not.toBeInstanceOf(EaFloodShapeError);
      const logged = JSON.stringify([...warnSpy.mock.calls, ...errorSpy.mock.calls]);
      expect(logged).not.toContain('51.6');
      expect(logged).not.toContain('environment.data.gov.uk');
      expect((thrown as Error).message).not.toContain('51.6');
      expect((thrown as Error).message).not.toContain('environment.data.gov.uk');
    });

    it('warns once about an unreadable entry on the fresh parse, not on the cache hit', async () => {
      mockGet.mockImplementation(() => jsonResponse({ items: [42] }));
      const service = makeService();

      const first = await service.getFloodWarnings(51.638, -2.159);
      expect(first.unreadable).toBe(1);
      const unreadableWarns = () =>
        warnSpy.mock.calls.filter((c: unknown[]) => (c[1] as Record<string, unknown> | undefined)?.unreadable !== undefined);
      expect(unreadableWarns()).toHaveLength(1);
      expect(unreadableWarns()[0][1]).toEqual({
        service: 'EnvironmentAgency',
        operation: 'getFloodWarnings',
        unreadable: 1
      });

      await service.getFloodWarnings(51.638, -2.159);
      expect(unreadableWarns()).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------
  // A 200 body with no usable `items`
  // ------------------------------------------------------------------
  describe('wrong-shaped 200 body', () => {
    const REFUSAL = 'Environment Agency flood-monitoring response is not usable';
    const HTML = '<!DOCTYPE html><html><body>Down for maintenance</body></html>';
    const MEASURE_ID = 'http://environment.data.gov.uk/flood-monitoring/id/measures/L2402-level-stage-i-15_min-m';
    const RIVER_STATION = { notation: 'L2402', riverName: 'River Ouse' };
    const GOOD_READING = { measure: MEASURE_ID, dateTime: '2026-09-02T19:15:00Z', value: 0.562 };
    /** 22 km north and 22 km east of the request: in the Agency's square, outside its 25 km circle. */
    const CORNER_RIVER = { notation: 'CORNER', riverName: 'River Corner', lat: 54.16, long: -0.75 };
    const L2412 = (YORK_STATIONS.items as EAStation[]).find(s => s.notation === 'L2412') as EAStation;
    /** L2412 itself has only a `Stage` measure. */
    const TIDAL = {
      ...L2412,
      measures: [{ '@id': `${MEASURE_ID}-tidal`, qualifier: 'Tidal Level', unitName: 'mAOD', parameter: 'level' }]
    } as EAStation;

    interface RequestCase {
      operation: string;
      key: string;
      call: (service: EnvironmentAgencyService) => Promise<unknown>;
      /** An entry that the request can use. */
      good: unknown;
      /** Asserts that an answer was built from `good`, with `dropped` unreadable entries beside it. */
      expectGood: (result: unknown, dropped?: number) => void;
    }

    const STATIONS: RequestCase = {
      operation: 'getStationsNear',
      key: 'ea:stations:53.96:-1.08:25',
      call: service => service.getStationsNear(53.96, -1.08, 25),
      good: RIVER_STATION,
      expectGood: (result, dropped) =>
        expect(result).toStrictEqual({
          stations: [RIVER_STATION],
          truncated: false,
          ...(dropped === undefined ? {} : { unreadable: dropped })
        })
    };
    const READINGS: RequestCase = {
      operation: 'getLatestLevelReadings',
      key: 'ea:readings-latest',
      call: service => service.getLatestLevelReadings(),
      good: GOOD_READING,
      expectGood: result =>
        expect(result).toEqual({
          readings: new Map([[MEASURE_ID, { dateTime: '2026-09-02T19:15:00Z', value: 0.562 }]]),
          truncated: false
        })
    };
    const DETAIL: RequestCase = {
      operation: 'getStationDetail',
      key: 'ea:station:L2402',
      call: service => service.getStationDetail('L2402'),
      good: L2402_DETAIL.items,
      expectGood: result =>
        expect(result).toEqual({
          datum: 4.621,
          typicalRangeHigh: 2.247,
          typicalRangeLow: 0.417,
          scaleMax: 4.5,
          highestOnRecord: { value: 4.197, date: '2012-09-27', openedYear: 1991 }
        })
    };
    const REQUESTS = [STATIONS, READINGS, DETAIL];

    const BAD_BODIES: Array<[string, unknown]> = [
      ['an HTML string', HTML],
      ['an empty string', ''],
      ['null', null],
      ['[]', []],
      ['{}', {}],
      ['{items: null}', { items: null }],
      ["{items: 'x'}", { items: 'x' }],
      ['{items: [null]}', { items: [null] }]
    ];

    const refusalRows: Array<[string, string, RequestCase, unknown]> = [
      ...REQUESTS.flatMap(request =>
        BAD_BODIES.map(([name, body]): [string, string, RequestCase, unknown] => [
          request.operation,
          name,
          request,
          body
        ])
      ),
      ['getStationsNear', '{items: {}}', STATIONS, { items: {} }],
      ['getLatestLevelReadings', '{items: {}}', READINGS, { items: {} }],
      // The one readable station is not a river gauge, so the unreadable entry may be one.
      ['getStationsNear', 'an unreadable entry beside a station with no river name', STATIONS, { items: [null, L2412] }],
      // The one readable river gauge is outside the radius, so the unreadable entry may be one inside it.
      ['getStationsNear', 'an unreadable entry beside a corner river gauge', STATIONS, { items: [null, CORNER_RIVER] }],
      [
        'getStationsNear',
        'an unreadable entry beside a corner river gauge and a tidal station inside the radius',
        STATIONS,
        { items: [null, CORNER_RIVER, TIDAL] }
      ],
      // A river name that gives no name: the station may be a river gauge, so it is not a tidal one.
      ...([['an object', { name: 'River Ouse' }], ['a number', 7], ['an array with no name', [null, '']]] as const).flatMap(
        ([name, riverName]): Array<[string, string, RequestCase, unknown]> => {
          const bad = { notation: 'BAD', riverName, lat: 53.97, long: -1 };
          return [
            ['getStationsNear', `a station whose river name is ${name}`, STATIONS, { items: [bad] }],
            ['getStationsNear', `that beside a tidal station, for ${name}`, STATIONS, { items: [bad, TIDAL] }],
            ['getStationsNear', `that beside a corner river gauge, for ${name}`, STATIONS, { items: [bad, CORNER_RIVER] }]
          ];
        }
      )
    ];

    async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
      try {
        await promise;
      } catch (error) {
        return error as Error;
      }
      throw new Error('expected a rejection');
    }

    function expectOneRefusalWarning(operation: string): void {
      expect(warnSpy.mock.calls).toEqual([
        [
          'Environment Agency response not usable',
          { service: 'EnvironmentAgency', operation, securityEvent: true }
        ]
      ]);
    }

    beforeEach(() => {
      warnSpy.mockClear();
      errorSpy.mockClear();
    });

    it.each(refusalRows)('%s refuses %s, caches nothing and asks again', async (operation, _name, request, body) => {
      mockGet.mockImplementationOnce(() => jsonResponse(body));
      const service = makeService();

      const error = await rejectionOf(request.call(service));
      expect(error.message).toBe(REFUSAL);
      expectOneRefusalWarning(operation);
      expect(cacheOf(service).get(request.key)).toBeUndefined();

      mockGet.mockImplementationOnce(() => jsonResponse({ items: [request.good] }));
      request.expectGood(await request.call(service));
      expect(mockGet).toHaveBeenCalledTimes(2);
      // The same literal key holds the good answer, so its absence above was a real miss.
      expect(cacheOf(service).get(request.key)).toBeDefined();
    });

    it.each([
      ['getStationsNear', STATIONS, { stations: [], truncated: false }],
      ['getLatestLevelReadings', READINGS, { readings: new Map(), truncated: false }]
    ])('%s reads an empty array as a real empty answer and caches it', async (_operation, request, empty) => {
      mockGet.mockImplementation(() => jsonResponse({ items: [] }));
      const service = makeService();

      expect(await request.call(service)).toEqual(empty);
      expect(await request.call(service)).toEqual(empty);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it.each([
      ['{items: []}', { items: [] }],
      ['{items: {}}', { items: {} }]
    ])('getStationDetail reads %s as no range published', async (_name, body) => {
      mockGet.mockImplementation(() => jsonResponse(body));
      await expect(makeService().getStationDetail('L2402')).resolves.toBeNull();
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it.each(REQUESTS.map((r): [string, RequestCase] => [r.operation, r]))(
      '%s drops unreadable entries, uses the good one and warns once with the count',
      async (operation, request) => {
        mockGet.mockImplementation(() => jsonResponse({ items: [null, 'x', [], request.good] }));
        const service = makeService();

        request.expectGood(await request.call(service), 3);
        request.expectGood(await request.call(service), 3);

        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls).toEqual([
          [
            'Environment Agency response contained unreadable entries',
            { service: 'EnvironmentAgency', operation, unreadable: 3 }
          ]
        ]);
      }
    );

    it('keeps and caches a fully readable list with no river gauge in it', async () => {
      expect(L2412.riverName).toBeUndefined();
      mockGet.mockImplementation(() => jsonResponse({ items: [L2412] }));
      const service = makeService();

      const expected = { stations: [L2412], truncated: false };
      expect(await STATIONS.call(service)).toEqual(expected);
      expect(await STATIONS.call(service)).toEqual(expected);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('drops and counts a station whose river name cannot be read when a river gauge is inside', async () => {
      const bad = { notation: 'BAD', riverName: { name: 'River Ouse' } };
      mockGet.mockImplementation(() => jsonResponse({ items: [bad, RIVER_STATION] }));
      expect(await STATIONS.call(makeService())).toEqual({ stations: [RIVER_STATION], truncated: false, unreadable: 1 });
      expect(warnSpy.mock.calls).toEqual([
        [
          'Environment Agency response contained unreadable entries',
          { service: 'EnvironmentAgency', operation: 'getStationsNear', unreadable: 1 }
        ]
      ]);
    });

    it('drops and counts a station with an impossible position, and keeps one with no position', async () => {
      const inside = { notation: 'IN', riverName: 'River Ouse', lat: 53.97, long: -1 };
      const items = [{ ...inside, lat: 0, long: 0 }, inside, { ...inside, lat: undefined }, { ...inside, lat: 95 }];
      mockGet.mockImplementation(() => jsonResponse({ items }));
      expect(await STATIONS.call(makeService())).toEqual({ stations: items.slice(1), truncated: false, unreadable: 1 });
      expect(warnSpy.mock.calls).toEqual([
        [
          'Environment Agency response contained unreadable entries',
          { service: 'EnvironmentAgency', operation: 'getStationsNear', unreadable: 1 }
        ]
      ]);
    });

    it('keeps an array of river names, and an absent, null or blank one, without a warning', async () => {
      const items = [['River Ouse', 'River Foss'], undefined, null, ' '].map((riverName, i) => ({ notation: `S${i}`, riverName }));
      mockGet.mockImplementation(() => jsonResponse({ items }));
      expect(await STATIONS.call(makeService())).toEqual({ stations: items, truncated: false });
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('keeps a fully readable list whose only river gauge is in a corner', async () => {
      mockGet.mockImplementation(() => jsonResponse({ items: [CORNER_RIVER] }));
      expect(await STATIONS.call(makeService())).toEqual({ stations: [CORNER_RIVER], truncated: false });
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('keeps the corner stations in the list when an entry was dropped and a river gauge is inside', async () => {
      const inside = { ...CORNER_RIVER, notation: 'INSIDE', lat: 53.97, long: -1 };
      mockGet.mockImplementation(() => jsonResponse({ items: [null, CORNER_RIVER, inside] }));
      expect(await STATIONS.call(makeService())).toEqual({ stations: [CORNER_RIVER, inside], truncated: false, unreadable: 1 });
    });

    it('still answers "too many stations" for a list over the limit with an unreadable entry', async () => {
      const items = [null, ...Array.from({ length: 10_001 }, () => CORNER_RIVER)];
      mockGet.mockImplementation(() => jsonResponse({ items }));
      expect(await STATIONS.call(makeService())).toEqual({ stations: [], truncated: true });
    });

    it('keeps a station with no river name beside a river gauge when an entry was dropped', async () => {
      mockGet.mockImplementation(() => jsonResponse({ items: [null, L2412, RIVER_STATION] }));
      expect(await STATIONS.call(makeService())).toEqual({
        stations: [L2412, RIVER_STATION],
        truncated: false,
        unreadable: 1
      });
    });

    it.each(REQUESTS.map((r): [string, RequestCase] => [r.operation, r]))(
      '%s shares one request, one refusal and one warning between concurrent callers',
      async (operation, request) => {
        mockGet.mockImplementation(() => jsonResponse(HTML));
        const service = makeService();

        const errors = await Promise.all([
          rejectionOf(request.call(service)),
          rejectionOf(request.call(service))
        ]);

        expect(errors.map(e => e.message)).toEqual([REFUSAL, REFUSAL]);
        expect(mockGet).toHaveBeenCalledTimes(1);
        expectOneRefusalWarning(operation);
      }
    );

    it.each(REQUESTS.map((r): [string, RequestCase] => [r.operation, r]))(
      '%s puts no body text in the message or in any log',
      async (_operation, request) => {
        const marker = 'SECRET-BODY-TEXT';
        const spies = [
          warnSpy,
          errorSpy,
          vi.spyOn(logger, 'info').mockImplementation(() => undefined),
          vi.spyOn(logger, 'debug').mockImplementation(() => undefined)
        ];

        mockGet.mockImplementationOnce(() => jsonResponse(`<html>${marker}</html>`));
        const service = makeService();
        const error = await rejectionOf(request.call(service));
        expect(error.message).not.toContain(marker);

        mockGet.mockImplementationOnce(() => jsonResponse({ items: [marker, request.good] }));
        request.expectGood(await request.call(service), 1);

        // Both warnings were written, so the check below reads real arguments.
        expect(warnSpy).toHaveBeenCalledTimes(2);
        for (const spy of spies) {
          for (const arg of spy.mock.calls.flat()) {
            expect(inspect(arg, { depth: null })).not.toContain(marker);
          }
        }
      }
    );
  });

  // ------------------------------------------------------------------
  // Transport config
  // ------------------------------------------------------------------
  describe('transport config', () => {
    it('creates the axios client with maxRedirects: 0 and a bounded content length', () => {
      makeService();
      const createMock = axios.create as unknown as { mock: { calls: unknown[][] } };
      const config = createMock.mock.calls[createMock.mock.calls.length - 1][0] as Record<string, unknown>;
      expect(config.maxRedirects).toBe(0);
      expect(typeof config.maxContentLength).toBe('number');
      expect(config.timeout).toBe(CacheConfig.apiTimeoutMs);
    });
  });
});
