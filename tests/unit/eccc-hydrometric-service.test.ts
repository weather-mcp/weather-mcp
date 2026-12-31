/**
 * Unit tests for `EcccHydrometricService` (`src/services/ecccHydrometric.ts`).
 *
 * Mocking follows `environment-agency-service.test.ts`: a hoisted `mockGet` and
 * `vi.mock('axios', ...)` exposing only `default.create`. No socket is opened.
 *
 * Fixtures are live captures (2026-12-03). The reading fixture is stamped
 * 2026-12-03T15:55:00Z, so the clock is frozen to 15:56:00Z (G67).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args)
    }))
  }
}));

import {
  EcccHydrometricService,
  ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES
} from '../../src/services/ecccHydrometric.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { ECCC_STATION_LIST_LIMIT, readingAgeMinutes, type EcccReading } from '../../src/utils/ecccGauges.js';

function loadFixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
}

const TORONTO = loadFixture('eccc-stations-toronto.json') as { features: unknown[] };
/** The live national list (2026-12-03), trimmed to 400 of 2,627 rows in upstream order. */
const NATIONAL = loadFixture('eccc-stations-national.json');
const READING_02HC003 = loadFixture('eccc-realtime-02HC003.json');

const STATIONS_KEY = Cache.generateKey('eccc', 'stations');

function ok<T>(data: T) {
  return Promise.resolve({ data, status: 200 });
}

function cacheOf(service: EcccHydrometricService): Cache<unknown> {
  return (service as unknown as { cache: Cache<unknown> }).cache;
}

function stationPage(numbers: string[], extra: Record<string, unknown> = {}) {
  return {
    type: 'FeatureCollection',
    numberMatched: numbers.length,
    features: numbers.map((n, i) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-79.5 + i * 0.001, 43.7] },
      properties: { STATION_NUMBER: n, STATION_NAME: `Name ${n}`, PROV_TERR_STATE_LOC: 'ON', STATUS_EN: 'Active', REAL_TIME: 1 }
    })),
    ...extra
  };
}

function readingPage(stamp: string, level: number | null, discharge: number | null, station = 'X') {
  return {
    type: 'FeatureCollection',
    numberMatched: 1,
    features: [{ properties: { STATION_NUMBER: station, DATETIME: stamp, LEVEL: level, DISCHARGE: discharge, LEVEL_SYMBOL_EN: null, DISCHARGE_SYMBOL_EN: null } }]
  };
}

/** The live 02HC003 capture with its rows re-addressed to the station the request names. */
function readingFor(config: { params: { STATION_NUMBER: string } }): { data: unknown; status: number } {
  const body = JSON.parse(JSON.stringify(READING_02HC003)) as { features: Array<{ properties: Record<string, unknown> }> };
  for (const feature of body.features) feature.properties.STATION_NUMBER = config.params.STATION_NUMBER;
  return { data: body, status: 200 };
}

describe('EcccHydrometricService', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const savedEnabled = CacheConfig.enabled;

  beforeEach(() => {
    mockGet.mockReset();
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-03T15:56:00Z'));
    (CacheConfig as { enabled: boolean }).enabled = true;
  });

  afterEach(() => {
    vi.useRealTimers();
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
  });

  describe('getStations', () => {
    it('sends the documented request: no box, Active, REAL_TIME 1, the four parsed properties, limit 10,000', async () => {
      mockGet.mockImplementation(() => ok(NATIONAL));
      await new EcccHydrometricService().getStations();

      expect(mockGet).toHaveBeenCalledTimes(1);
      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toBe('https://api.weather.gc.ca/collections/hydrometric-stations/items');
      expect(config.params).toEqual({
        f: 'json',
        STATUS_EN: 'Active',
        REAL_TIME: 1,
        properties: 'STATION_NUMBER,STATION_NAME,PROV_TERR_STATE_LOC,REAL_TIME',
        limit: ECCC_STATION_LIST_LIMIT
      });
    });

    it('parses the live national capture and finds the Don River gauge (positive control, G47)', async () => {
      mockGet.mockImplementation(() => ok(NATIONAL));
      const result = await new EcccHydrometricService().getStations();
      expect(result.stations).toHaveLength(400);
      expect(result.truncated).toBe(false);
      const don = result.stations.find((s) => s.stationNumber === '02HC024');
      expect(don?.name).toBe('DON RIVER AT TODMORDEN');
      expect(don?.latitude).toBeCloseTo(43.686, 2);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('caches the whole list under one key and serves every later call from it (G6)', async () => {
      mockGet.mockImplementation(() => ok(NATIONAL));
      const service = new EcccHydrometricService();
      await service.getStations();
      const entry = cacheOf(service).get(STATIONS_KEY) as { stations: unknown[] };
      expect(entry.stations).toHaveLength(400);

      // Any point and any radius reads the same list: no second request.
      mockGet.mockClear();
      const second = await service.getStations();
      expect(mockGet).not.toHaveBeenCalled();
      expect(second.stations).toHaveLength(400);
    });

    it('warns with securityEvent when the list is incomplete, and returns no stations (G8)', async () => {
      mockGet.mockImplementation(() => ok(stationPage(['02AA001'], { numberMatched: 3000 })));
      const result = await new EcccHydrometricService().getStations();
      expect(result).toEqual({ stations: [], truncated: true });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]![0]).toBe('ECCC hydrometric station list is incomplete');
      const meta = warnSpy.mock.calls[0]![1] as Record<string, unknown>;
      expect(meta).toEqual({ service: 'EcccHydrometric', limit: ECCC_STATION_LIST_LIMIT, securityEvent: true });
    });

    it.each([
      ['a next link', { links: [{ rel: 'next', href: 'https://example.test/' }] }],
      ['numberReturned above the rows', { numberReturned: 2 }]
    ])('warns once and returns no stations for %s', async (_label, extra) => {
      mockGet.mockImplementation(() => ok(stationPage(['02AA001'], { numberMatched: 1, ...extra })));
      expect(await new EcccHydrometricService().getStations()).toEqual({ stations: [], truncated: true });
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls.map((c: unknown[]) => c[0])).toEqual(['ECCC hydrometric station list is incomplete']);
    });

    it.each([1, 3])('warns once with the count of %i unreadable row(s), and the cached list keeps it', async (bad) => {
      const page = stationPage(['02AA001', '02AA002']);
      const rows: unknown[] = Array.from({ length: bad }, () => ({
        geometry: { type: 'Point', coordinates: [-79.5, 95] },
        properties: { STATION_NUMBER: 'SECRET-ROW-TEXT', STATION_NAME: 'SECRET-ROW-TEXT', REAL_TIME: 1 }
      }));
      const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
      const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
      mockGet.mockImplementation(() => ok({ features: [...rows, ...page.features] }));
      const service = new EcccHydrometricService();

      const first = await service.getStations();
      expect(first.unreadableRows).toBe(bad);
      expect(first.stations).toHaveLength(2);
      expect(warnSpy.mock.calls).toEqual([
        [
          'ECCC hydrometric station list contained unreadable rows',
          { service: 'EcccHydrometric', operation: 'getStations', unreadable: bad, securityEvent: true }
        ]
      ]);

      const second = await service.getStations();
      expect(second.unreadableRows).toBe(bad);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledTimes(1);

      const logged = [warnSpy, errorSpy, infoSpy, debugSpy].map((spy) => JSON.stringify(spy.mock.calls)).join();
      expect(logged).not.toContain('SECRET-ROW-TEXT');
      infoSpy.mockRestore();
      debugSpy.mockRestore();
    });

    it.each([
      ['a repeated station', stationPage(['A', 'A'])],
      ['an unreadable row', { features: [null, ...stationPage(['A']).features] }]
    ])('asks again after 15 minutes, not after a day, for a list with %s', async (_label, damaged) => {
      const start = Date.now();
      mockGet.mockImplementation(() => ok(damaged));
      const service = new EcccHydrometricService();
      expect((await service.getStations()).unreadableRows).toBe(1);
      mockGet.mockImplementation(() => ok(stationPage(['A', 'B'])));

      vi.setSystemTime(start + 14 * 60_000);
      expect((await service.getStations()).unreadableRows).toBe(1);
      expect(mockGet).toHaveBeenCalledTimes(1);

      vi.setSystemTime(start + 15 * 60_000 + 1);
      const corrected = await service.getStations();
      expect(corrected).not.toHaveProperty('unreadableRows');
      expect(corrected.stations.map((s) => s.stationNumber)).toEqual(['A', 'B']);

      // The corrected list is kept for a day
      vi.setSystemTime(start + 23 * 3_600_000);
      await service.getStations();
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('logs nothing for a clean list', async () => {
      mockGet.mockImplementation(() => ok(stationPage(['02AA001'])));
      const list = await new EcccHydrometricService().getStations();
      expect(list).not.toHaveProperty('unreadableRows');
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('writes the station page on the ecccStations TTL and a reading on the ecccReading TTL', async () => {
      const setSpy = vi.spyOn(Cache.prototype, 'set');
      mockGet.mockImplementation((url: string) => ok(url.includes('stations') ? TORONTO : READING_02HC003));
      const service = new EcccHydrometricService();
      await service.getStations();
      await service.getLatestReadings(['02HC003']);
      const ttls = setSpy.mock.calls.map((call) => [String(call[0]).split(':')[1], call[2]]);
      expect(ttls).toEqual([
        ['stations', CacheConfig.ttl.ecccStations],
        ['reading', CacheConfig.ttl.ecccReading]
      ]);
      setSpy.mockRestore();
    });

    it.each([
      ['empty string body (G111)', ''],
      ['null body', null],
      ['HTML string', '<html>maintenance</html>'],
      ['wrong-shaped object', { error: 'maintenance' }],
      ['features is not an array', { features: {} }]
    ])('throws on %s and never returns an empty list (G4)', async (_label, body) => {
      mockGet.mockImplementation(() => ok(body));
      await expect(new EcccHydrometricService().getStations()).rejects.toThrow(
        'ECCC hydrometric station list was in an unexpected format'
      );
    });

    it('does not cache a thrown parse, so the next call asks again', async () => {
      mockGet.mockImplementationOnce(() => ok({ error: 'x' }));
      mockGet.mockImplementationOnce(() => ok(TORONTO));
      const service = new EcccHydrometricService();
      await expect(service.getStations()).rejects.toThrow();
      const result = await service.getStations();
      expect(result.stations).toHaveLength(20);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('makes one request for two concurrent cold calls (G185)', async () => {
      mockGet.mockImplementation(() => ok(TORONTO));
      const service = new EcccHydrometricService();
      await Promise.all([service.getStations(), service.getStations()]);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('makes two requests for two calls and caches nothing when CACHE_ENABLED is false (G169)', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockImplementation(() => ok(TORONTO));
      const service = new EcccHydrometricService();
      await service.getStations();
      await service.getStations();
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(cacheOf(service).get(STATIONS_KEY)).toBeUndefined();
    });
  });

  describe('getLatestReadings', () => {
    it('sends the documented request and parses the live 02HC003 capture', async () => {
      mockGet.mockImplementation(() => ok(READING_02HC003));
      const result = await new EcccHydrometricService().getLatestReadings(['02HC003']);

      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toBe('https://api.weather.gc.ca/collections/hydrometric-realtime/items');
      expect(config.params).toEqual({ f: 'json', STATION_NUMBER: '02HC003', sortby: '-DATETIME', limit: 1 });

      const reading = result.get('02HC003');
      expect(reading).toEqual({
        observedAt: '2026-12-03T15:55:00Z',
        level: 2.263,
        discharge: 3.77,
        levelQualifier: undefined,
        dischargeQualifier: undefined
      });
      expect(readingAgeMinutes((reading as EcccReading).observedAt, new Date())).toBe(1);
    });

    it('caches a reading under its own key and TTL entry, never in the station cache (G7)', async () => {
      mockGet.mockImplementation(() => ok(READING_02HC003));
      const service = new EcccHydrometricService();
      await service.getLatestReadings(['02HC003']);
      expect(cacheOf(service).get(Cache.generateKey('eccc', 'reading', '02HC003'))).toBeTruthy();
      expect(CacheConfig.ttl.ecccReading).toBeLessThan(CacheConfig.ttl.ecccStations);

      mockGet.mockClear();
      await service.getLatestReadings(['02HC003']);
      expect(mockGet).not.toHaveBeenCalled();
    });

    it('maps a 200 with zero features to null and caches the null', async () => {
      mockGet.mockImplementation(() => ok({ type: 'FeatureCollection', features: [], numberMatched: 0 }));
      const service = new EcccHydrometricService();
      const first = await service.getLatestReadings(['05BN002']);
      expect(first.get('05BN002')).toBeNull();
      mockGet.mockClear();
      const second = await service.getLatestReadings(['05BN002']);
      expect(second.get('05BN002')).toBeNull();
      expect(mockGet).not.toHaveBeenCalled();
    });

    it('keeps a live null level and a real zero discharge distinct', async () => {
      mockGet.mockImplementation(() => ok(readingPage('2026-12-03T15:55:00Z', null, 0, 'A')));
      const reading = (await new EcccHydrometricService().getLatestReadings(['A'])).get('A') as EcccReading;
      expect(reading.level).toBeNull();
      expect(reading.discharge).toBe(0);
    });

    it.each([
      ['empty string body (G111)', ''],
      ['null body', null],
      ['wrong-shaped object', { error: 'x' }],
      ['unparsable DATETIME', readingPage('not-a-date', 1, 1)]
    ])('throws on %s and caches nothing', async (_label, body) => {
      mockGet.mockImplementation(() => ok(body));
      const service = new EcccHydrometricService();
      await expect(service.getLatestReadings(['A'])).rejects.toThrow('unexpected format');
      expect(cacheOf(service).get(Cache.generateKey('eccc', 'reading', 'A'))).toBeUndefined();
    });

    it('throws on a 200 that answers for another station and caches nothing (B2)', async () => {
      mockGet.mockImplementation(() => ok(readingPage('2026-12-03T15:55:00Z', 1, 1, 'B')));
      const service = new EcccHydrometricService();
      await expect(service.getLatestReadings(['A'])).rejects.toThrow('unexpected format');
      expect(cacheOf(service).get(Cache.generateKey('eccc', 'reading', 'A'))).toBeUndefined();
      expect(cacheOf(service).get(Cache.generateKey('eccc', 'reading', 'B'))).toBeUndefined();
    });

    /** A failure per station number; every other station has a reading. */
    const failFor = (status: number, ...failing: string[]) =>
      mockGet.mockImplementation((_url: string, config: { params: { STATION_NUMBER: string } }) =>
        failing.includes(config.params.STATION_NUMBER)
          ? Promise.reject(Object.assign(new Error('x'), { response: { status } }))
          : readingFor(config)
      );

    it('one failed reading call marks its station and keeps the others, and is not cached', async () => {
      failFor(503, 'B');
      const service = new EcccHydrometricService();
      const result = await service.getLatestReadings(['A', 'B', 'C']);
      expect(result.get('B')).toBe('unread');
      expect(result.get('A')).toMatchObject({ level: 2.263 });
      expect(result.get('C')).toMatchObject({ level: 2.263 });
      expect(cacheOf(service).get(Cache.generateKey('eccc', 'reading', 'B'))).toBeUndefined();
    });

    it.each([[503, 429, 'server error (status 503)'], [429, 503, 'rate limit exceeded']])(
      'rejects with the failure of the first station (%s, then %s), also when the second one fails sooner', async (first, second, message) => {
        mockGet.mockImplementation(async (_url: string, config: { params: { STATION_NUMBER: string } }) => {
          const isFirst = config.params.STATION_NUMBER === 'A';
          if (isFirst) await new Promise((resolve) => setTimeout(resolve, 5));
          throw Object.assign(new Error('x'), { response: { status: isFirst ? first : second } });
        });
        await expect(new EcccHydrometricService().getLatestReadings(['A', 'B'])).rejects.toThrow(message);
      });

    /** One answer per station: a status that fails, or a page. */
    const answers = (table: Record<string, number | object>) =>
      mockGet.mockImplementation((_url: string, config: { params: { STATION_NUMBER: string } }) => {
        const answer = table[config.params.STATION_NUMBER];
        return typeof answer === 'number' ? Promise.reject(Object.assign(new Error('x'), { response: { status: answer } })) : ok(answer);
      });
    const NOW_STAMP = '2026-12-03T15:55:00Z';

    it('a row with neither level nor discharge is no reading beside a failure, and a 0 is one', async () => {
      const b = readingPage(NOW_STAMP, null, null, 'B');
      Object.assign(b.features[0].properties, { LEVEL: 'bad', DISCHARGE: {} });
      for (const page of [readingPage(NOW_STAMP, null, null, 'B'), b]) {
        answers({ A: 503, B: page });
        await expect(new EcccHydrometricService().getLatestReadings(['A', 'B'])).rejects.toThrow('status 503');
      }
      for (const [level, discharge] of [[0, null], [null, 0]] as const) {
        answers({ A: 503, B: readingPage(NOW_STAMP, level, discharge, 'B') });
        expect((await new EcccHydrometricService().getLatestReadings(['A', 'B'])).get('A')).toBe('unread');
      }
    });

    it('does not keep a reading too far ahead of the clock, so it never turns into a current one', async () => {
      const service = new EcccHydrometricService();
      answers({ B: readingPage('2026-12-03T16:06:00Z', 9, null, 'B') });
      await service.getLatestReadings(['B']);
      answers({ B: readingPage('2026-12-03T15:56:00Z', 1, null, 'B') });
      vi.setSystemTime(new Date('2026-12-03T16:01:01Z')); // 9 m would be in the allowed 5 minutes now
      expect((await service.getLatestReadings(['B'])).get('B')).toMatchObject({ level: 1 });
      await service.getLatestReadings(['B']);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it.each([['a 429', [429]], ['four failures', [503, 503, 503, 503]]])(
      'after %s a station in the cache is still given, with no request', async (_label, [a, b, c, d]) => {
        const empty = { type: 'FeatureCollection', features: [] };
        const table = { A: a, B: b ?? empty, C: c ?? empty, D: d ?? empty, E: readingPage(NOW_STAMP, 7, null, 'E') };
        const service = new EcccHydrometricService();
        answers(table);
        await service.getLatestReadings(['E']);
        const result = await service.getLatestReadings(['A', 'B', 'C', 'D', 'E', 'F']);
        expect(result.get('E')).toMatchObject({ level: 7 });
        expect(result.get('F')).toBe('unread');
        expect(mockGet).toHaveBeenCalledTimes(5);
        await expect(new EcccHydrometricService().getLatestReadings(['A', 'B', 'C', 'D', 'E'])).rejects.toThrow('ECCC hydrometric');
        expect(mockGet).toHaveBeenCalledTimes(9);
      });

    it('rejects when one call failed and the other station has no reading', async () => {
      mockGet.mockImplementation((_url: string, config: { params: { STATION_NUMBER: string } }) =>
        config.params.STATION_NUMBER === 'A'
          ? ok({ type: 'FeatureCollection', features: [] })
          : Promise.reject(Object.assign(new Error('x'), { response: { status: 503 } }))
      );
      await expect(new EcccHydrometricService().getLatestReadings(['A', 'B'])).rejects.toThrow('status 503');
    });

    it('asks no more after a 429, and marks the stations that were not asked', async () => {
      failFor(429, 'B');
      const result = await new EcccHydrometricService().getLatestReadings(['A', 'B', 'C', 'D', 'E']);
      expect(mockGet).toHaveBeenCalledTimes(4);
      expect([...result].filter(([, reading]) => reading === 'unread').map(([number]) => number)).toEqual(['B', 'E']);
    });

    it('asks no more after four failures together', async () => {
      failFor(503, 'A', 'B', 'C', 'D');
      await expect(new EcccHydrometricService().getLatestReadings(['A', 'B', 'C', 'D', 'E'])).rejects.toThrow('status 503');
      expect(mockGet).toHaveBeenCalledTimes(4);
    });

    it('never has more than 4 requests in flight, and covers every station', async () => {
      let inFlight = 0;
      let peak = 0;
      mockGet.mockImplementation(async (_url: string, config: { params: { STATION_NUMBER: string } }) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return readingFor(config);
      });
      const numbers = Array.from({ length: 10 }, (_, i) => `02HC00${i}`);
      const result = await new EcccHydrometricService().getLatestReadings(numbers);
      expect(result.size).toBe(10);
      expect(mockGet).toHaveBeenCalledTimes(10);
      expect(peak).toBe(4);
    });

    it('shares one request between two concurrent cold calls for a station (G185)', async () => {
      mockGet.mockImplementation(() => ok(READING_02HC003));
      const service = new EcccHydrometricService();
      await Promise.all([service.getLatestReadings(['02HC003']), service.getLatestReadings(['02HC003'])]);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('makes two requests for two calls when CACHE_ENABLED is false (G169)', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockImplementation(() => ok(READING_02HC003));
      const service = new EcccHydrometricService();
      await service.getLatestReadings(['02HC003']);
      await service.getLatestReadings(['02HC003']);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(cacheOf(service).get(Cache.generateKey('eccc', 'reading', '02HC003'))).toBeUndefined();
    });

    it('keys distinct stations apart even when the number carries a colon (G5)', async () => {
      mockGet.mockImplementation((_url: string, config: { params: { STATION_NUMBER: string } }) => readingFor(config));
      const service = new EcccHydrometricService();
      await service.getLatestReadings(['a:b', 'a']);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });

  describe('error mapping', () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 5242880 exceeded' }, 'ECCC hydrometric response too large'],
      ['429', { response: { status: 429 } }, 'ECCC hydrometric rate limit exceeded'],
      ['503', { response: { status: 503 } }, 'ECCC hydrometric server error (status 503)'],
      ['500', { response: { status: 500 } }, 'ECCC hydrometric server error (status 500)'],
      ['404', { response: { status: 404 } }, 'ECCC hydrometric returned status 404'],
      ['301', { response: { status: 301 } }, 'ECCC hydrometric returned status 301'],
      ['ECONNABORTED', { code: 'ECONNABORTED' }, 'ECCC hydrometric request timed out'],
      ['ETIMEDOUT', { code: 'ETIMEDOUT' }, 'ECCC hydrometric request timed out'],
      ['ERR_CANCELED', { code: 'ERR_CANCELED' }, 'ECCC hydrometric request timed out'],
      ['ENOTFOUND', { code: 'ENOTFOUND' }, 'Unable to connect to the ECCC hydrometric API'],
      ['ECONNREFUSED', { code: 'ECONNREFUSED' }, 'Unable to connect to the ECCC hydrometric API'],
      ['ECONNRESET', { code: 'ECONNRESET' }, 'Unable to connect to the ECCC hydrometric API'],
      ['EHOSTUNREACH', { code: 'EHOSTUNREACH' }, 'Unable to connect to the ECCC hydrometric API'],
      ['ENETUNREACH', { code: 'ENETUNREACH' }, 'Unable to connect to the ECCC hydrometric API'],
      ['EAI_AGAIN', { code: 'EAI_AGAIN' }, 'Unable to connect to the ECCC hydrometric API'],
      ['unknown code', { code: 'EWHATEVER' }, 'Unknown error occurred while contacting the ECCC hydrometric API']
    ];

    it.each(cases)('maps %s to its fixed text, once, with no URL or coordinate anywhere', async (_label, shape, text) => {
      const secretUrl = 'https://api.weather.gc.ca/collections/hydrometric-stations/items?STATION_NUMBER=02HC003&near=-79.5000,43.7000';
      mockGet.mockImplementation(() =>
        Promise.reject(Object.assign(new Error(`${secretUrl} ${String(shape.message ?? '')}`), shape))
      );
      const error = await new EcccHydrometricService().getStations().then(
        () => null,
        (e: Error) => e
      );
      expect(error?.message).toBe(text);
      expect(mockGet).toHaveBeenCalledTimes(1);

      const logged = JSON.stringify([...errorSpy.mock.calls, ...warnSpy.mock.calls]);
      for (const needle of ['api.weather.gc.ca', 'near=', '43.7', '-79.5', 'Weston']) {
        expect(error?.message).not.toContain(needle);
        expect(logged).not.toContain(needle);
      }
      // The error argument is undefined, so the error-channel allowlist needs no entry.
      expect(errorSpy.mock.calls[0]![1]).toBeUndefined();
    });

    it('maps the spent-budget answer to the timeout text', async () => {
      const { budgetTimeoutError } = await import('../../src/utils/sharedPull.js');
      mockGet.mockImplementation(() => Promise.reject(budgetTimeoutError()));
      await expect(new EcccHydrometricService().getLatestReadings(['A'])).rejects.toThrow(
        'ECCC hydrometric request timed out'
      );
    });
  });

  it('exports a byte bound of at least 8x the measured national list, on a 256 KiB step', () => {
    // 2,627 stations with the four parsed properties: 653,962 bytes (live, 2026-12-03).
    expect(ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES).toBeGreaterThanOrEqual(8 * 653962);
    expect(ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES % (256 * 1024)).toBe(0);
    expect(ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES).toBeLessThan(8 * 653962 + 256 * 1024);
  });
});
