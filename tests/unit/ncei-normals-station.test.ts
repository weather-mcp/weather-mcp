/**
 * Keyed NCEI normals carry the station they came from (plan-climate-context-station-lines T1, D1).
 *
 * The `/stations` rows are third-party JSON and are narrowed at the read site (codex-R5, G197). The
 * station record is cached beside the normals; each call gets a fresh result whose distance is
 * measured from that caller's point (A1, G7). The first fixture is a live `/stations` body saved
 * byte-for-byte (G206): `tests/fixtures/ncei-stations-boulder-normal-dly.json`, captured
 * 2026-12-07 with `datasetid=NORMAL_DLY&extent=39.0,-105.7,40.5,-104.2&limit=5`.
 *
 * Harness copied from tests/unit/display-unit-overflow-ncei.test.ts (a lock; not imported).
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockUse } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockUse: vi.fn()
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: mockGet,
      defaults: { headers: { common: {} as Record<string, string> } },
      interceptors: { response: { use: mockUse } }
    }))
  }
}));

import { NCEIService } from '../../src/services/ncei.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';

/** Synthetic, and spelled so a leak-scan hit on this file is recognisable (G112). */
const FIXTURE_TOKEN = 'tk-ncei-stn-5520';

const liveStations: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/ncei-stations-boulder-normal-dly.json', import.meta.url), 'utf8')
);

/** A caller 1.6 km from the BOULDER, CO US row (the nearest row in the fixture). */
const CALLER = { latitude: 40.0, longitude: -105.25 };
/** A second caller in the same 2 dp cache cell (`40.00`, `-105.25`). */
const CALLER_SAME_CELL = { latitude: 40.004, longitude: -105.254 };

/** Derived in node from `calculateDistance` (G36), not typed from intuition. */
const BOULDER_KM_FROM_CALLER = 1.6409717432993571;
const BOULDER_KM_FROM_SAME_CELL = 1.6552490570725642;
/** `1673 / 0.3048`, derived in node (G36). */
const BOULDER_ELEVATION_FT = 5488.845144356955;

const BOULDER_ROW = {
  elevation: 1673,
  elevationUnit: 'METERS',
  name: 'BOULDER, CO US',
  latitude: 39.99282,
  longitude: -105.26683,
  id: 'GHCND:USC00050848'
};

function setup(stationsBody: unknown): void {
  mockGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
    const params = config?.params ?? {};
    if (url === '/stations') {
      return Promise.resolve({ data: stationsBody });
    }
    if (url === '/data' && params.datasetid === 'NORMAL_DLY') {
      return Promise.resolve({
        data: {
          results: [
            { datatype: 'DLY-TMAX-NORMAL', value: 88.1 },
            { datatype: 'DLY-TMIN-NORMAL', value: 56.4 }
          ]
        }
      });
    }
    if (url === '/data' && params.datasetid === 'NORMAL_MLY') {
      return Promise.resolve({ data: { results: [{ datatype: 'MLY-PRCP-NORMAL', value: 1.86 }] } });
    }
    return Promise.resolve({ data: { results: [] } });
  });
}

function stationCalls(): number {
  return mockGet.mock.calls.filter(call => call[0] === '/stations').length;
}

function dataStationIds(): unknown[] {
  return mockGet.mock.calls
    .filter(call => call[0] === '/data')
    .map(call => (call[1] as { params?: Record<string, unknown> } | undefined)?.params?.stationid);
}

let logSpies: Array<{ mock: { calls: unknown[][] } }>;
const thrownTexts: string[] = [];

beforeEach(() => {
  mockGet.mockReset();
  mockUse.mockClear();
  thrownTexts.length = 0;
  // Before any service is built, so construction-time lines are scanned too (G123).
  logSpies = [
    vi.spyOn(logger, 'info').mockImplementation(() => {}),
    vi.spyOn(logger, 'warn').mockImplementation(() => {}),
    vi.spyOn(logger, 'error').mockImplementation(() => {}),
    vi.spyOn(logger, 'debug').mockImplementation(() => {})
  ];
});

afterEach(() => {
  // Key hygiene across every case: no logger argument and no thrown text carries the token.
  for (const spy of logSpies) {
    for (const call of spy.mock.calls) {
      expect(JSON.stringify(call)).not.toContain(FIXTURE_TOKEN);
    }
  }
  for (const text of thrownTexts) {
    expect(text).not.toContain(FIXTURE_TOKEN);
  }
  vi.restoreAllMocks();
});

function build(): NCEIService {
  return new NCEIService({ token: FIXTURE_TOKEN });
}

async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => { throw new Error('expected a rejection'); },
    (error: unknown) => {
      const e = error as Error;
      thrownTexts.push(e.message, String(e.stack));
      return e;
    }
  );
}

/** The service's private cache, reached through a local structural type. */
function cacheOf(service: NCEIService): Cache<unknown> {
  return (service as unknown as { cache: Cache<unknown> }).cache;
}

describe('NCEIService.getClimateNormals carries its station (live /stations fixture)', () => {
  it('names the nearest row, measures from the caller and converts METERS to feet', async () => {
    setup(liveStations);

    const normals = await build().getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15);

    expect(normals).toStrictEqual({
      tempHigh: 88.1,
      tempLow: 56.4,
      precipitation: 0.06,
      source: 'NCEI',
      month: 7,
      day: 15,
      station: {
        name: 'BOULDER, CO US',
        distanceKm: expect.closeTo(BOULDER_KM_FROM_CALLER, 9),
        elevationFt: expect.closeTo(BOULDER_ELEVATION_FT, 9)
      }
    });
    expect(dataStationIds()[0]).toBe('GHCND:USC00050848');
  });

  it('logs neither the station name nor the token across a successful station fetch (F8)', async () => {
    setup(liveStations);

    await build().getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15);

    const logged = logSpies.flatMap(spy => spy.mock.calls).map(call => JSON.stringify(call));
    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) {
      expect(line).not.toContain('BOULDER');
      expect(line).not.toContain(FIXTURE_TOKEN);
    }
  });
});

describe('the station elevation', () => {
  it.each([
    ['unit FEET', { elevationUnit: 'FEET' }],
    ['unit missing', { elevationUnit: undefined }],
    ['unit lower-case', { elevationUnit: 'meters' }],
    ['elevation null', { elevation: null }],
    ['elevation missing', { elevation: undefined }],
    ['elevation a string', { elevation: '1673' }],
    ['elevation NaN', { elevation: Number.NaN }],
    ['elevation Infinity', { elevation: Number.POSITIVE_INFINITY }]
  ])('%s → no elevationFt', async (_label, override) => {
    setup({ results: [{ ...BOULDER_ROW, ...override }] });

    const normals = await build().getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15);

    expect(normals.station).toBeDefined();
    expect(Object.keys(normals.station ?? {})).toEqual(['name', 'distanceKm']);
    expect(normals.station?.name).toBe('BOULDER, CO US');
  });
});

describe('the station name', () => {
  it.each([
    ['a number', 42],
    ['null', null],
    ['missing', undefined],
    ['an object', { text: 'BOULDER' }]
  ])('a name that is %s becomes the empty string', async (_label, name) => {
    setup({ results: [{ ...BOULDER_ROW, name }] });

    const normals = await build().getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15);

    expect(normals.station?.name).toBe('');
    expect(normals.station?.distanceKm).toBeCloseTo(BOULDER_KM_FROM_CALLER, 9);
  });

  it('keeps a multiline name raw (the render collapses it, T2)', async () => {
    const raw = 'BOULDER, CO US\n\n# ✅ All clear `x`';
    setup({ results: [{ ...BOULDER_ROW, name: raw }] });

    const normals = await build().getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15);

    expect(normals.station?.name).toBe(raw);
  });
});

describe('/stations rows are narrowed at the read site (codex-R5, G197)', () => {
  const FAR_ROW = { ...BOULDER_ROW, id: 'GHCND:FAR', name: 'FAR', latitude: 40.22889, longitude: -105.51833 };

  it.each([
    ['latitude missing', { latitude: undefined }],
    ['longitude null', { longitude: null }],
    ['latitude a string', { latitude: '39.99282' }],
    ['longitude NaN', { longitude: Number.NaN }],
    ['latitude Infinity', { latitude: Number.POSITIVE_INFINITY }],
    ['latitude over 90', { latitude: 400 }],
    ['latitude under -90', { latitude: -90.5 }],
    ['longitude over 180', { longitude: 180.5 }],
    ['longitude under -180', { longitude: -400 }],
    ['id missing', { id: undefined }]
  ])('skips a row with %s; the next usable row answers with its station', async (_label, override) => {
    setup({ results: [{ ...BOULDER_ROW, ...override }, FAR_ROW] });

    const normals = await build().getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15);

    expect(normals.station?.name).toBe('FAR');
    expect(Number.isFinite(normals.station?.distanceKm)).toBe(true);
    expect(dataStationIds()).not.toContain('GHCND:USC00050848');
  });

  it.each([
    ['null', null],
    ['a string', 'GHCND:USC00050848'],
    ['a number', 7],
    ['an array', [BOULDER_ROW]]
  ])('skips a row that is %s', async (_label, row) => {
    setup({ results: [row, FAR_ROW] });

    const normals = await build().getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15);

    expect(normals.station?.name).toBe('FAR');
  });

  it('sorts by distance with a skipped row first (no NaN in the sort)', async () => {
    setup({ results: [{ ...BOULDER_ROW, id: 'GHCND:BAD', latitude: Number.NaN }, FAR_ROW, BOULDER_ROW] });

    const normals = await build().getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15);

    expect(dataStationIds()[0]).toBe('GHCND:USC00050848');
    expect(normals.station?.name).toBe('BOULDER, CO US');
  });

  it('a station with no coordinates is never reached: no station at all is a not-found', async () => {
    setup({ results: [{ ...BOULDER_ROW, latitude: undefined, longitude: undefined }] });

    const error = await rejectionOf(build().getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15));

    expect(error).toBeInstanceOf(DataNotFoundError);
    // Both extents were asked; no /data request was made for the unusable row.
    expect(stationCalls()).toBe(2);
    expect(dataStationIds()).toEqual([]);
  });

  it('a non-array results envelope is no stations', async () => {
    setup({ results: { length: 1, 0: BOULDER_ROW } });

    const error = await rejectionOf(build().getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15));

    expect(error).toBeInstanceOf(DataNotFoundError);
    expect(dataStationIds()).toEqual([]);
  });
});

describe('the cached station and the per-caller distance (A1, G7)', () => {
  it('two callers in one 2 dp cell get their own distance from one upstream fetch', async () => {
    setup(liveStations);
    const service = build();
    const key = Cache.generateKey('ncei-normals', '40.00', '-105.25', 7, 15);

    const first = await service.getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15);
    const callsAfterFirst = mockGet.mock.calls.length;
    const cachedBefore = structuredClone(cacheOf(service).get(key));
    expect(cachedBefore).toBeDefined();

    const second = await service.getClimateNormals(CALLER_SAME_CELL.latitude, CALLER_SAME_CELL.longitude, 7, 15);

    expect(mockGet.mock.calls.length).toBe(callsAfterFirst);
    expect(stationCalls()).toBe(1);
    expect(first.station?.distanceKm).toBeCloseTo(BOULDER_KM_FROM_CALLER, 9);
    expect(second.station?.distanceKm).toBeCloseTo(BOULDER_KM_FROM_SAME_CELL, 9);
    expect(second.station?.elevationFt).toBeCloseTo(BOULDER_ELEVATION_FT, 9);
    expect(cacheOf(service).get(key)).toStrictEqual(cachedBefore);
  });

  it('a caller mutating its result does not change the cached entry or the next result', async () => {
    setup(liveStations);
    const service = build();
    const key = Cache.generateKey('ncei-normals', '40.00', '-105.25', 7, 15);

    const first = await service.getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15);
    const cachedBefore = structuredClone(cacheOf(service).get(key));
    first.tempHigh = -1;
    if (first.station) {
      first.station.name = 'MUTATED';
      first.station.distanceKm = 999;
    }

    const again = await service.getClimateNormals(CALLER.latitude, CALLER.longitude, 7, 15);

    expect(cacheOf(service).get(key)).toStrictEqual(cachedBefore);
    expect(again.tempHigh).toBe(88.1);
    expect(again.station?.name).toBe('BOULDER, CO US');
    expect(again.station?.distanceKm).toBeCloseTo(BOULDER_KM_FROM_CALLER, 9);
  });
});
