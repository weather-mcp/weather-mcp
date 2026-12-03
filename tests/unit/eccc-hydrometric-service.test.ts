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
import { ecccBoundingBoxes, readingAgeMinutes } from '../../src/utils/ecccGauges.js';

function loadFixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
}

const TORONTO = loadFixture('eccc-stations-toronto.json') as { features: unknown[] };
const READING_02HC003 = loadFixture('eccc-realtime-02HC003.json');

// Humber River at Weston is at 43.699 N, 79.520 W.
const LAT = 43.7;
const LON = -79.5;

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

  describe('getStationsNear', () => {
    it('sends the documented request: box at 4 dp, Active, REAL_TIME 1, limit 100', async () => {
      mockGet.mockImplementation(() => ok(TORONTO));
      await new EcccHydrometricService().getStationsNear(LAT, LON, 25);

      expect(mockGet).toHaveBeenCalledTimes(1);
      const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
      expect(url).toBe('https://api.weather.gc.ca/collections/hydrometric-stations/items');
      expect(config.params).toEqual({
        f: 'json',
        bbox: ecccBoundingBoxes(LAT, LON, 25)[0],
        STATUS_EN: 'Active',
        REAL_TIME: 1,
        limit: 100
      });
      expect(String(config.params.bbox)).toMatch(/^-?\d+\.\d{4},-?\d+\.\d{4},-?\d+\.\d{4},-?\d+\.\d{4}$/);
    });

    it('parses the live Toronto capture (numeric REAL_TIME) and finds the Humber River gauge (positive control, G47)', async () => {
      mockGet.mockImplementation(() => ok(TORONTO));
      const result = await new EcccHydrometricService().getStationsNear(LAT, LON, 25);
      expect(result.stations).toHaveLength(20);
      expect(result.truncated).toBe(false);
      const humber = result.stations.find((s) => s.stationNumber === '02HC003');
      expect(humber?.name).toBe('HUMBER RIVER AT WESTON');
      expect(humber?.latitude).toBeCloseTo(43.699, 2);
    });

    it('caches the unfiltered page under the box key and serves the second call from it (G6)', async () => {
      mockGet.mockImplementation(() => ok(TORONTO));
      const service = new EcccHydrometricService();
      await service.getStationsNear(LAT, LON, 25);
      const key = Cache.generateKey('eccc', 'stations', ecccBoundingBoxes(LAT, LON, 25)[0]!);
      const entry = cacheOf(service).get(key) as { stations: unknown[] };
      expect(entry.stations).toHaveLength(20);

      // A smaller radius in the same box is a different key; the same radius is a hit.
      mockGet.mockClear();
      await service.getStationsNear(LAT, LON, 25);
      expect(mockGet).not.toHaveBeenCalled();
    });

    it('warns with securityEvent when a page is trimmed, and reports truncated', async () => {
      mockGet.mockImplementation(() => ok(stationPage(['02AA001'], { numberMatched: 130 })));
      const result = await new EcccHydrometricService().getStationsNear(LAT, LON, 25);
      expect(result.truncated).toBe(true);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const meta = warnSpy.mock.calls[0]![1] as Record<string, unknown>;
      expect(meta).toMatchObject({ service: 'EcccHydrometric', count: 1, limit: 100, securityEvent: true });
    });

    it('queries each slice across the antimeridian, merges by station number and ORs the trim flags (R1)', async () => {
      const boxes = ecccBoundingBoxes(65, 179.9, 50);
      expect(boxes).toHaveLength(2);
      mockGet.mockImplementation((_url: string, config: { params: { bbox: string } }) =>
        config.params.bbox === boxes[0]
          ? ok(stationPage(['10AA001', '10AA002']))
          : ok(stationPage(['10AA002', '10AA003'], { numberMatched: 500 }))
      );
      const result = await new EcccHydrometricService().getStationsNear(65, 179.9, 50);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(result.stations.map((s) => s.stationNumber).sort()).toEqual(['10AA001', '10AA002', '10AA003']);
      expect(result.truncated).toBe(true);
    });

    it('reports truncated when only the first slice is trimmed (R1)', async () => {
      const boxes = ecccBoundingBoxes(65, 179.9, 50);
      mockGet.mockImplementation((_url: string, config: { params: { bbox: string } }) =>
        config.params.bbox === boxes[0]
          ? ok(stationPage(['10AA001'], { numberMatched: 500 }))
          : ok(stationPage(['10AA003']))
      );
      const result = await new EcccHydrometricService().getStationsNear(65, 179.9, 50);
      expect(result.truncated).toBe(true);
    });

    it('writes the station page on the ecccStations TTL and a reading on the ecccReading TTL', async () => {
      const setSpy = vi.spyOn(Cache.prototype, 'set');
      mockGet.mockImplementation((url: string) => ok(url.includes('stations') ? TORONTO : READING_02HC003));
      const service = new EcccHydrometricService();
      await service.getStationsNear(LAT, LON, 25);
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
      await expect(new EcccHydrometricService().getStationsNear(LAT, LON, 25)).rejects.toThrow(
        'ECCC hydrometric station list was in an unexpected format'
      );
    });

    it('does not cache a thrown parse, so the next call asks again', async () => {
      mockGet.mockImplementationOnce(() => ok({ error: 'x' }));
      mockGet.mockImplementationOnce(() => ok(TORONTO));
      const service = new EcccHydrometricService();
      await expect(service.getStationsNear(LAT, LON, 25)).rejects.toThrow();
      const result = await service.getStationsNear(LAT, LON, 25);
      expect(result.stations).toHaveLength(20);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('makes one request for two concurrent cold calls (G185)', async () => {
      mockGet.mockImplementation(() => ok(TORONTO));
      const service = new EcccHydrometricService();
      await Promise.all([service.getStationsNear(LAT, LON, 25), service.getStationsNear(LAT, LON, 25)]);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('makes two requests for two calls and caches nothing when CACHE_ENABLED is false (G169)', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockImplementation(() => ok(TORONTO));
      const service = new EcccHydrometricService();
      await service.getStationsNear(LAT, LON, 25);
      await service.getStationsNear(LAT, LON, 25);
      expect(mockGet).toHaveBeenCalledTimes(2);
      const key = Cache.generateKey('eccc', 'stations', ecccBoundingBoxes(LAT, LON, 25)[0]!);
      expect(cacheOf(service).get(key)).toBeUndefined();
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
      expect(readingAgeMinutes(reading!.observedAt, new Date())).toBe(1);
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
      const reading = (await new EcccHydrometricService().getLatestReadings(['A']))!.get('A');
      expect(reading?.level).toBeNull();
      expect(reading?.discharge).toBe(0);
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

    it('rejects the whole request when one reading call rejects', async () => {
      mockGet.mockImplementation((_url: string, config: { params: { STATION_NUMBER: string } }) =>
        config.params.STATION_NUMBER === 'B'
          ? Promise.reject(Object.assign(new Error('x'), { response: { status: 503 } }))
          : readingFor(config)
      );
      await expect(new EcccHydrometricService().getLatestReadings(['A', 'B', 'C'])).rejects.toThrow(
        'ECCC hydrometric server error (status 503)'
      );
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
      ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1835008 exceeded' }, 'ECCC hydrometric response too large'],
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
      const secretUrl = 'https://api.weather.gc.ca/collections/hydrometric-stations/items?bbox=-79.5000,43.7000';
      mockGet.mockImplementation(() =>
        Promise.reject(Object.assign(new Error(`${secretUrl} ${String(shape.message ?? '')}`), shape))
      );
      const error = await new EcccHydrometricService().getStationsNear(LAT, LON, 25).then(
        () => null,
        (e: Error) => e
      );
      expect(error?.message).toBe(text);
      expect(mockGet).toHaveBeenCalledTimes(1);

      const logged = JSON.stringify([...errorSpy.mock.calls, ...warnSpy.mock.calls]);
      for (const needle of ['api.weather.gc.ca', 'bbox', '43.7', '-79.5', 'Weston']) {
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

  it('exports a byte bound of at least 8x the largest measured page, on a 256 KiB step', () => {
    expect(ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES).toBeGreaterThanOrEqual(8 * 220164);
    expect(ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES % (256 * 1024)).toBe(0);
    expect(ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES).toBeLessThan(8 * 220164 + 256 * 1024);
  });
});
