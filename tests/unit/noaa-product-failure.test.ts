/**
 * NOAA product-failure mark (plan-noaa-product-failure-note T1). The real NOAAService runs behind a
 * mocked axios seam (G70): the response interceptor is captured, so the real handleError builds the
 * error classes the caller sees.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      create: vi.fn(() => {
        let rejected: ((e: unknown) => unknown) | undefined;
        return {
          get: async (...args: unknown[]) => {
            try {
              return await mockGet(...args);
            } catch (e) {
              if (rejected !== undefined) return rejected(e);
              throw e;
            }
          },
          interceptors: {
            response: {
              use: (_ok: unknown, bad: (e: unknown) => unknown) => {
                rejected = bad;
              }
            }
          }
        };
      })
    }
  };
});

import { NOAAService } from '../../src/services/noaa.js';
import { CacheConfig } from '../../src/config/cache.js';
import { DataNotFoundError, InvalidLocationError } from '../../src/errors/ApiError.js';
import { markNoaaProductFailure, isNoaaProductFailure, isNoaaEmptyForecast } from '../../src/utils/noaaProductFailure.js';
import { logger } from '../../src/utils/logger.js';

function httpError(status: number): AxiosError {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  const data = { title: 'Problem title', detail: 'Problem detail' };
  const response = { status, statusText: '', headers: {}, config, data } as AxiosResponse;
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response);
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

const POINTS = { properties: { gridId: 'PSR', gridX: 1, gridY: 2 } };
const STATIONS = { features: [{ properties: { stationIdentifier: 'KPHX' } }] };

/** Route the mocked transport by URL: each entry maps a path fragment to a status (200 answers `body`). */
function route(table: Array<[string, number, unknown?]>): void {
  mockGet.mockImplementation((url: string) => {
    for (const [fragment, status, body] of table) {
      if (url.includes(fragment)) {
        return status === 200 ? Promise.resolve({ data: body ?? {} }) : Promise.reject(httpError(status));
      }
    }
    return Promise.reject(new Error(`unrouted ${url}`));
  });
}

const cacheWas = CacheConfig.enabled;

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
});

describe('noaaProductFailure module', () => {
  it('ignores non-objects and never throws', () => {
    for (const v of ['x', 7, null, undefined, true]) {
      expect(() => markNoaaProductFailure(v)).not.toThrow();
      expect(isNoaaProductFailure(v)).toBe(false);
    }
  });

  it('an Error is unmarked until marked, and marking twice is idempotent', () => {
    const e = new Error('x');
    expect(isNoaaProductFailure(e)).toBe(false);
    markNoaaProductFailure(e);
    markNoaaProductFailure(e);
    expect(isNoaaProductFailure(e)).toBe(true);
  });

  it('marking leaves the error object unchanged: own keys and JSON serialization (triage codex-DR2)', () => {
    const e = new DataNotFoundError('NOAA', 'Fixture detail');
    const keysBefore = Reflect.ownKeys(e);
    const enumerableBefore = Object.keys(e);
    const jsonBefore = JSON.stringify(e);
    markNoaaProductFailure(e);
    expect(isNoaaProductFailure(e)).toBe(true);
    expect(Reflect.ownKeys(e)).toEqual(keysBefore);
    expect(Object.keys(e)).toEqual(enumerableBefore);
    expect(JSON.stringify(e)).toBe(jsonBefore);
  });

  it('marks a plain object and a function', () => {
    const o = {};
    const f = (): void => undefined;
    markNoaaProductFailure(o);
    markNoaaProductFailure(f);
    expect(isNoaaProductFailure(o)).toBe(true);
    expect(isNoaaProductFailure(f)).toBe(true);
  });
});

describe.each([true, false])('NOAAService product requests, cache enabled = %s', (enabled) => {
  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = enabled;
  });

  const methods: Array<[string, (s: NOAAService) => Promise<unknown>, string]> = [
    ['getForecast', (s) => s.getForecast('PSR', 1, 2), '/forecast?'],
    ['getHourlyForecast', (s) => s.getHourlyForecast('PSR', 1, 2), '/forecast/hourly'],
    ['getObservations', (s) => s.getObservations('KPHX'), '/observations']
  ];

  it.each(methods)('%s: a 404 rejects with a marked DataNotFoundError', async (_n, call, fragment) => {
    const svc = new NOAAService({ maxRetries: 0 });
    route([[fragment, 404]]);
    const err = await caught(call(svc));
    expect(err).toBeInstanceOf(DataNotFoundError);
    expect(isNoaaProductFailure(err)).toBe(true);
  });

  const NO_FORECAST =
    'NWS knows this location but gave no forecast for it. It has none for points at sea or on the Great Lakes. For model data, use source "openmeteo".';
  const OUTSIDE = "Location not found\n\nThis location may be outside NOAA's coverage area (US only).";

  it.each(methods.slice(0, 2))('%s: a 404 says that NWS has no forecast here, not that the place is outside', async (_n, call, fragment) => {
    const svc = new NOAAService({ maxRetries: 0 });
    route([[fragment, 404]]);
    for (const asked of [1, 2]) {
      const err = await caught(call(svc));
      expect((err as DataNotFoundError).userMessage).toBe(NO_FORECAST);
      expect((err as Error).message).toBe(NO_FORECAST);
      expect(NO_FORECAST).not.toMatch(/coverage/i);
      expect(isNoaaProductFailure(err)).toBe(true);
      expect(isNoaaEmptyForecast(err)).toBe(false);
      expect(mockGet).toHaveBeenCalledTimes(asked); // never cached
    }
  });

  it.each(methods.slice(0, 2))('%s: a 200 with no periods is still the empty forecast', async (_n, call, fragment) => {
    const svc = new NOAAService({ maxRetries: 0 });
    route([[fragment, 200, { properties: { periods: [] } }]]);
    const err = await caught(call(svc));
    expect(isNoaaEmptyForecast(err)).toBe(true);
    expect((err as Error).message).toMatch(/^NOAA returned no forecast periods/);
  });

  it('a 404 of the point lookup or of the observations keeps its text', async () => {
    const svc = new NOAAService({ maxRetries: 0 });
    route([['/points/', 404], ['/observations', 404]]);
    expect(((await caught(svc.getPointData(43.65, -79.38))) as DataNotFoundError).userMessage).toBe(OUTSIDE);
    expect(((await caught(svc.getObservations('KPHX'))) as DataNotFoundError).userMessage).toBe(OUTSIDE);
  });

  it.each(methods)('%s: a 403 rejects with a marked InvalidLocationError', async (_n, call, fragment) => {
    const svc = new NOAAService({ maxRetries: 0 });
    route([[fragment, 403]]);
    const err = await caught(call(svc));
    expect(err).toBeInstanceOf(InvalidLocationError);
    expect(isNoaaProductFailure(err)).toBe(true);
  });

  it('getPointData 404 rejects unmarked', async () => {
    const svc = new NOAAService({ maxRetries: 0 });
    route([['/points/', 404]]);
    const err = await caught(svc.getPointData(33.45, -112.07));
    expect(err).toBeInstanceOf(DataNotFoundError);
    expect(isNoaaProductFailure(err)).toBe(false);
  });

  it('getStations 404 at the /points step rejects unmarked', async () => {
    const atPoints = new NOAAService({ maxRetries: 0 });
    route([['/points/', 404]]);
    const e1 = await caught(atPoints.getStations(33.45, -112.07));
    expect(e1).toBeInstanceOf(DataNotFoundError);
    expect(isNoaaProductFailure(e1)).toBe(false);
  });

  it('getStations 404 at the station-list step rejects marked (the point resolved)', async () => {
    const atList = new NOAAService({ maxRetries: 0 });
    route([['/points/', 200, POINTS], ['/stations', 404]]);
    const e2 = await caught(atList.getStations(33.45, -112.07));
    expect(e2).toBeInstanceOf(DataNotFoundError);
    expect(isNoaaProductFailure(e2)).toBe(true);
  });

  it('getHistoricalObservations: observations 404 is marked; /points 404 is not', async () => {
    const start = new Date(Date.now() - 2 * 86_400_000);
    const end = new Date(Date.now() - 86_400_000);

    const product = new NOAAService({ maxRetries: 0 });
    route([['/points/', 200, POINTS], ['/gridpoints/PSR/1,2/stations', 200, STATIONS], ['/observations', 404]]);
    const e1 = await caught(product.getHistoricalObservations(33.45, -112.07, start, end));
    expect(e1).toBeInstanceOf(DataNotFoundError);
    expect(isNoaaProductFailure(e1)).toBe(true);

    const coverage = new NOAAService({ maxRetries: 0 });
    route([['/points/', 404]]);
    const e2 = await caught(coverage.getHistoricalObservations(43.65, -79.38, start, end));
    expect(e2).toBeInstanceOf(DataNotFoundError);
    expect(isNoaaProductFailure(e2)).toBe(false);
  });
});
