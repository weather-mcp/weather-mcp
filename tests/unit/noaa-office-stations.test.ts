/**
 * An empty NWS station list is answered from the forecast office's own stations
 * (plan-empty-station-list, T4 to T6).
 *
 * The real `NOAAService` (`maxRetries: 0`) runs behind a mocked axios. The two office answers are the
 * recorded ones of the Anchorage office; every report is built here, on a fixed clock. A fresh
 * service per test (G166). `noaa-empty-station-list.test.ts` holds the answers when the office gives
 * nothing, and is not changed by this file.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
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
import { logger } from '../../src/utils/logger.js';
import { CacheConfig } from '../../src/config/cache.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/nws-office/${name}`, import.meta.url), 'utf8'));
const OFFICE = fixture('afc-office.json') as { approvedObservationStations: string[] };
const STATIONS = fixture('afc-stations.json') as {
  features: Array<{ geometry: unknown; properties: { stationIdentifier: string } }>;
};

const ANCHORAGE = { latitude: 61.2181, longitude: -149.9003 };
const KODIAK = { latitude: 57.79, longitude: -152.4072 };
/** 25.3 km from its nearest office station. */
const GIRDWOOD = { latitude: 60.9425, longitude: -149.1663 };

const POINTS = {
  properties: { cwa: 'AFC', gridId: 'AER', gridX: 143, gridY: 236, timeZone: 'America/Anchorage' },
};
const GRID_LIST_URL = '/gridpoints/AER/143,236/stations';
const EMPTY_LIST = { type: 'FeatureCollection', features: [], observationStations: [] };

const FIXED_NOW = new Date('2026-12-24T18:00:00Z');
const HOUR = 3_600_000;

function httpError(status: number): AxiosError {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  const data = { title: 'Problem title', detail: 'Problem detail for AFC' };
  const response = { status, statusText: '', headers: {}, config, data } as AxiosResponse;
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response);
}

/** What a URL answers: a body, a status, or an error to throw. */
type Answer = { body: unknown } | { status: number } | { error: Error };
type Table = Array<[string | RegExp, Answer]>;

/** Route the mocked transport by URL, first match wins. */
function route(table: Table): void {
  mockGet.mockImplementation((url: string) => {
    for (const [pattern, answer] of table) {
      if (typeof pattern === 'string' ? url === pattern : pattern.test(url)) {
        if ('body' in answer) return Promise.resolve({ data: answer.body });
        return Promise.reject('error' in answer ? answer.error : httpError(answer.status));
      }
    }
    return Promise.reject(new Error(`unrouted ${url}`));
  });
}

const OFFICE_URL = '/offices/AFC';
const LIST_URL = /^\/stations\?id=/;
const OFFICE_OK: Table = [[OFFICE_URL, { body: OFFICE }], [LIST_URL, { body: STATIONS }]];
const EMPTY_GRID: Table = [[/^\/points\//, { body: POINTS }], [GRID_LIST_URL, { body: EMPTY_LIST }]];

const urls = (): string[] => mockGet.mock.calls.map(call => String(call[0]));
const officeRequests = (): string[] => urls().filter(url => url.startsWith('/offices/') || LIST_URL.test(url));

function timeout(): AxiosError {
  return new AxiosError('timeout of 6000ms exceeded', 'ECONNABORTED', {
    headers: new AxiosHeaders(),
  } as InternalAxiosRequestConfig);
}

const TOO_MANY = {
  approvedObservationStations: Array.from({ length: 201 }, (_, i) => `https://api.weather.gov/stations/K${1000 + i}`),
};

/** Every way in which the office step can fail, as routes put in front of the good ones. */
const FAILURES: Array<[string, Table]> = [
  ['the office answers 404', [[OFFICE_URL, { status: 404 }]]],
  ['the office answers 429', [[OFFICE_URL, { status: 429 }]]],
  ['the office answers 503', [[OFFICE_URL, { status: 503 }]]],
  ['the office times out', [[OFFICE_URL, { error: timeout() }]]],
  ['the office page has no list', [[OFFICE_URL, { body: { id: 'AFC' } }]]],
  ['the office page is empty text', [[OFFICE_URL, { body: '' }]]],
  ['the office names 201 stations', [[OFFICE_URL, { body: TOO_MANY }]]],
  ['the stations answer 404', [[LIST_URL, { status: 404 }]]],
  ['the stations answer 429', [[LIST_URL, { status: 429 }]]],
  ['the stations answer 503', [[LIST_URL, { status: 503 }]]],
  ['the stations time out', [[LIST_URL, { error: timeout() }]]],
  ['the stations have no list', [[LIST_URL, { body: {} }]]],
  ['the stations are an empty list', [[LIST_URL, { body: EMPTY_LIST }]]],
  [
    'the near stations have no position',
    [[LIST_URL, {
      body: {
        features: STATIONS.features.map(f =>
          ['PAMR', 'PALH', 'PANC'].includes(f.properties.stationIdentifier) ? { ...f, geometry: null } : f),
      },
    }]],
  ],
];

beforeEach(() => {
  mockGet.mockReset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FIXED_NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('NOAAService.getOfficeStations', () => {
  const service = (): NOAAService => new NOAAService({ maxRetries: 0 });
  const near = async (noaa: NOAAService, place: typeof ANCHORAGE) => {
    const answer = await noaa.getOfficeStations(place.latitude, place.longitude);
    return { ids: answer.stations.map(s => s.properties.stationIdentifier), failed: answer.failed };
  };

  it('asks the office once in 24 hours, for two points, and gives each its own order', async () => {
    route([...EMPTY_GRID, ...OFFICE_OK]);
    const noaa = service();

    expect(await near(noaa, ANCHORAGE)).toEqual({ ids: ['PAMR', 'PALH', 'PANC'], failed: false });
    expect(await near(noaa, KODIAK)).toEqual({ ids: ['PADQ'], failed: false });
    expect(await near(noaa, GIRDWOOD)).toEqual({ ids: [], failed: false });
    vi.setSystemTime(FIXED_NOW.getTime() + 24 * HOUR - 1000);
    expect(await near(noaa, ANCHORAGE)).toEqual({ ids: ['PAMR', 'PALH', 'PANC'], failed: false });
    expect(officeRequests()).toEqual([
      '/offices/AFC',
      `/stations?id=${OFFICE.approvedObservationStations.map(u => u.split('/').pop()).join(',')}`,
    ]);

    vi.setSystemTime(FIXED_NOW.getTime() + 24 * HOUR + 1000);
    await near(noaa, ANCHORAGE);
    expect(officeRequests()).toHaveLength(4);
  });

  it.each(FAILURES)('%s: failed, one log line with no place in it, and asked again', async (_name, table) => {
    const lines = [vi.spyOn(logger, 'info'), vi.spyOn(logger, 'warn'), vi.spyOn(logger, 'error')];
    route([...EMPTY_GRID, ...table, ...OFFICE_OK]);
    const noaa = service();

    expect(await near(noaa, ANCHORAGE)).toEqual({ ids: [], failed: true });

    const written = lines.flatMap(spy => spy.mock.calls as unknown[]);
    expect(written).toHaveLength(1);
    expect(JSON.stringify(written)).not.toMatch(/AFC|AER|PA[A-Z]{2}|61\.2|149\.9|Problem/);

    route([...EMPTY_GRID, ...OFFICE_OK]);
    expect(await near(noaa, ANCHORAGE)).toEqual({ ids: ['PAMR', 'PALH', 'PANC'], failed: false });
  });

  it.each([['no office code', undefined], ['a lower-case code', 'afc'], ['a path', 'AFC/x'], ['a number', 7]])(
    '%s in the point answer: no office is asked, and no list failed', async (_name, cwa) => {
      route([[/^\/points\//, { body: { properties: { ...POINTS.properties, cwa } } }], ...OFFICE_OK]);
      expect(await near(service(), ANCHORAGE)).toEqual({ ids: [], failed: false });
      expect(officeRequests()).toEqual([]);
    }
  );

  it('a list with one damaged member gives the others, and is not kept', async () => {
    const damaged = {
      features: STATIONS.features.map(f => (f.properties.stationIdentifier === 'PAMR' ? null : f)),
    };
    route([...EMPTY_GRID, [OFFICE_URL, { body: OFFICE }], [LIST_URL, { body: damaged }]]);
    const noaa = service();

    expect(await near(noaa, ANCHORAGE)).toEqual({ ids: ['PALH', 'PANC'], failed: false });
    // PAMR could be the station near this point: "none near" is not known
    expect(await near(noaa, GIRDWOOD)).toEqual({ ids: [], failed: true });
    expect(officeRequests()).toHaveLength(4);
  });

  it('an office page with one damaged entry is not kept either', async () => {
    const page = { approvedObservationStations: [null, ...OFFICE.approvedObservationStations] };
    route([...EMPTY_GRID, [OFFICE_URL, { body: page }], [LIST_URL, { body: STATIONS }]]);
    const noaa = service();

    expect((await near(noaa, ANCHORAGE)).failed).toBe(false);
    expect((await near(noaa, GIRDWOOD)).failed).toBe(true);
    expect(officeRequests()).toHaveLength(4);
  });

  it('with the cache off nothing is kept (G169)', async () => {
    const config = CacheConfig as { enabled: boolean };
    const enabled = config.enabled;
    config.enabled = false;
    try {
      route([...EMPTY_GRID, ...OFFICE_OK]);
      const noaa = service();
      await near(noaa, ANCHORAGE);
      config.enabled = true;
      await near(noaa, ANCHORAGE);
      expect(officeRequests()).toHaveLength(4);
    } finally {
      config.enabled = enabled;
    }
  });

  it('never retries, whatever the retry count of the service', async () => {
    route([[/^\/points\//, { status: 503 }]]);
    const noaa = new NOAAService({ maxRetries: 3 });
    expect((await near(noaa, ANCHORAGE)).failed).toBe(true);
    route([...EMPTY_GRID, [OFFICE_URL, { status: 503 }]]);
    expect((await near(noaa, ANCHORAGE)).failed).toBe(true);
    expect(urls()).toHaveLength(3);
  });
});
