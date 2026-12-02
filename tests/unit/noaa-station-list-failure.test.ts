/**
 * NOAA station-list failure mark (plan-noaa-station-list-failure T1). The real NOAAService runs
 * behind a mocked axios seam (G70): the response interceptor is captured, so the real handleError
 * builds the error classes the caller sees. Every 4xx carries a JSON problem body (G111).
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
import { isNoaaProductFailure } from '../../src/utils/noaaProductFailure.js';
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
});

describe('station-list failure after the point resolved', () => {
  for (const enabled of [true, false]) {
    describe(`cache enabled = ${enabled}`, () => {
      it('404 rejects DataNotFoundError, marked', async () => {
        (CacheConfig as { enabled: boolean }).enabled = enabled;
        const svc = new NOAAService({ maxRetries: 0 });
        route([['/points/', 200, POINTS], ['/stations', 404]]);
        const err = await caught(svc.getStations(33.45, -112.07));
        expect(err).toBeInstanceOf(DataNotFoundError);
        expect(isNoaaProductFailure(err)).toBe(true);
      });

      it('403 rejects InvalidLocationError, marked', async () => {
        (CacheConfig as { enabled: boolean }).enabled = enabled;
        const svc = new NOAAService({ maxRetries: 0 });
        route([['/points/', 200, POINTS], ['/stations', 403]]);
        const err = await caught(svc.getStations(33.45, -112.07));
        expect(err).toBeInstanceOf(InvalidLocationError);
        expect(isNoaaProductFailure(err)).toBe(true);
      });
    });
  }

  it('a /points 404 rejects DataNotFoundError, unmarked (control)', async () => {
    const svc = new NOAAService({ maxRetries: 0 });
    route([['/points/', 404]]);
    const err = await caught(svc.getStations(33.45, -112.07));
    expect(err).toBeInstanceOf(DataNotFoundError);
    expect(isNoaaProductFailure(err)).toBe(false);
  });

  it('getStations(…, 0) on a default-retry service makes one station-list request on a 503', async () => {
    vi.useFakeTimers();
    const svc = new NOAAService();
    route([['/points/', 200, POINTS], ['/stations', 503]]);
    const pending = caught(svc.getStations(33.45, -112.07, 0));
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;
    const stationCalls = mockGet.mock.calls.filter(([u]) => String(u).includes('/stations'));
    expect(stationCalls).toHaveLength(1);
  });

  it('getStations without maxRetries on a default-retry service retries the station list on a 503', async () => {
    vi.useFakeTimers();
    const svc = new NOAAService();
    route([['/points/', 200, POINTS], ['/stations', 503]]);
    const pending = caught(svc.getStations(33.45, -112.07));
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;
    const stationCalls = mockGet.mock.calls.filter(([u]) => String(u).includes('/stations'));
    // The service's own count (3 retries) reaches the station list: 1 + 3 requests.
    expect(stationCalls).toHaveLength(4);
  });

  it('getHistoricalObservations: station-list 404 is marked and no observations request is made', async () => {
    const svc = new NOAAService({ maxRetries: 0 });
    route([['/points/', 200, POINTS], ['/stations', 404]]);
    const start = new Date(Date.now() - 2 * 86_400_000);
    const end = new Date(Date.now() - 86_400_000);
    const err = await caught(svc.getHistoricalObservations(33.45, -112.07, start, end));
    expect(err).toBeInstanceOf(DataNotFoundError);
    expect(isNoaaProductFailure(err)).toBe(true);
    expect(mockGet.mock.calls.some(([u]) => String(u).includes('/observations'))).toBe(false);
  });

  it('a station-list 404 is not cached: a second call after the route turns to 200 succeeds', async () => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    const svc = new NOAAService({ maxRetries: 0 });
    route([['/points/', 200, POINTS], ['/stations', 404]]);
    await caught(svc.getStations(33.45, -112.07));
    route([['/points/', 200, POINTS], ['/stations', 200, STATIONS]]);
    await expect(svc.getStations(33.45, -112.07)).resolves.toEqual(STATIONS);
  });
});
