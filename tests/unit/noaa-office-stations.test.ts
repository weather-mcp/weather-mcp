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
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { logger } from '../../src/utils/logger.js';
import { CacheConfig } from '../../src/config/cache.js';
import { ServiceUnavailableError, formatErrorForUser } from '../../src/errors/ApiError.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { textOf } from '../helpers/toolResult.js';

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

// --- get_current_conditions, get_weather_summary ---------------------------

const NOTE_PAMR_MI =
  '*NWS gives no station list for this point. Showing Anchorage, Merrill Field Airport (PAMR), 1.7 mi from the requested point.*';
const NOTE_PAMR_KM =
  '*NWS gives no station list for this point. Showing Anchorage, Merrill Field Airport (PAMR), 2.7 km from the requested point.*';
const NO_LIST = 'NWS gives no station list for this point';
const MODEL_NOTE =
  '*NOAA could not provide its current observations for this location; showing Open-Meteo model data instead.*';
const SOURCES =
  ' For model data, use source "openmeteo". For the nearest airport report, call get_current_conditions with source "metar".';
const NONE_NEAR = `NOAA API Error: NWS gave no weather station near this location.${SOURCES}`;
const LIST_FAILED =
  `NOAA API Error: NWS gave no station list for this point, and the station list of its forecast office could not be read.${SOURCES}`;
const NO_READING =
  `NOAA API Error: NWS gave no station list for this point, and no station of its forecast office near it gave a recent temperature.${SOURCES}`;

const MODEL = {
  latitude: 61.22, longitude: -149.9, utc_offset_seconds: -32400, timezone: 'America/Anchorage', elevation: 30,
  current_units: { temperature_2m: '°F' },
  current: {
    time: '2026-12-24T09:00', interval: 900, temperature_2m: 28, relative_humidity_2m: 80, weather_code: 3,
    wind_speed_10m: 5, wind_direction_10m: 200, pressure_msl: 1015, cloud_cover: 90, is_day: 1,
  },
  daily: { time: ['2026-12-24'], temperature_2m_max: [30], temperature_2m_min: [20] },
};

const ARCHIVE = {
  latitude: 61.22, longitude: -149.9, utc_offset_seconds: -32400, timezone: 'America/Anchorage', elevation: 30,
  hourly: { time: ['2026-12-22T00:00'], temperature_2m: [7] },
};

/** A report `minutes` old. -4 °C is 25°F, which no other number here is. */
function report(station: string, minutes: number, fields: Record<string, unknown> = {}) {
  return {
    properties: {
      station: `https://api.weather.gov/stations/${station}`,
      timestamp: new Date(FIXED_NOW.getTime() - minutes * 60_000).toISOString(),
      textDescription: 'Cloudy',
      temperature: { unitCode: 'wmoUnit:degC', value: -4 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: -7 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 9 },
      barometricPressure: { unitCode: 'wmoUnit:Pa', value: 100000 },
      ...fields,
    },
  };
}
const NO_TEMPERATURE = { temperature: { unitCode: 'wmoUnit:degC', value: null } };
const NOTHING = {
  temperature: null, dewpoint: null, windSpeed: null, barometricPressure: null,
};

/** The latest report of each station; its recent list holds the same report. A station not named answers 404. */
function reports(table: Record<string, unknown>): Table {
  return Object.entries(table).flatMap(([id, body]): Table => [
    [`/stations/${id}/observations/latest`, { body }],
    [new RegExp(`^/stations/${id}/observations`), { body: { type: 'FeatureCollection', features: [body] } }],
  ]).concat([[/^\/stations\/[A-Z]+\/observations/, { status: 404 }]]);
}

function fakes() {
  return {
    noaa: new NOAAService({ maxRetries: 0 }),
    openMeteo: {
      getCurrentConditions: vi.fn().mockResolvedValue(MODEL),
      getWeatherDescription: vi.fn(() => 'Overcast'),
      getHistoricalWeather: vi.fn().mockResolvedValue(ARCHIVE),
      getMarine: vi.fn().mockRejectedValue(new Error('not asked here')),
    },
  };
}
type Fakes = ReturnType<typeof fakes>;
const none = {} as unknown;

const callCurrent = async (args: Record<string, unknown>, f: Fakes): Promise<string> =>
  textOf(await handleGetCurrentConditions(
    args, f.noaa, f.openMeteo as unknown as OpenMeteoService, { isAvailable: () => false } as unknown as NCEIService,
    none as LocationStore, none as GeocodingService
  ));

async function errorText(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    return formatErrorForUser(error as Error);
  }
  throw new Error('expected a rejection');
}

const lines = (text: string): string[] => text.split('\n');
/** All lines that name a station of the walk, a distance or the missing list. */
const stationNotes = (text: string): string[] =>
  lines(text).filter(line => line.includes('from the requested point') || line.includes(NO_LIST));

/** `auto` gives the model with its note; `noaa` gives `expected` and asks no model. */
async function expectNoOfficeReading(table: Table, expected: string, place = ANCHORAGE): Promise<void> {
  route(table);
  const auto = fakes();
  const text = await callCurrent({ ...place, units: 'imperial' }, auto);
  expect(lines(text)[2]).toBe(MODEL_NOTE);
  expect(text).toContain('**Temperature:** 28°F');
  expect(text).not.toContain('**Station:**');
  expect(stationNotes(text)).toEqual([]);

  const forced = fakes();
  expect(await errorText(callCurrent({ ...place, source: 'noaa' }, forced))).toBe(expected);
  expect(forced.openMeteo.getCurrentConditions).not.toHaveBeenCalled();
}

describe('current conditions from the nearest office station', () => {
  const GOOD: Table = [...EMPTY_GRID, ...OFFICE_OK, ...reports({ PAMR: report('PAMR', 20), PALH: report('PALH', 5) })];

  it.each([
    ['auto', 'imperial', NOTE_PAMR_MI, '25°F'],
    ['noaa', 'imperial', NOTE_PAMR_MI, '25°F'],
    ['auto', 'metric', NOTE_PAMR_KM, '-4°C'],
    ['noaa', 'metric', NOTE_PAMR_KM, '-4°C'],
  ])('source %s, %s: the station, its time and age, and its distance', async (source, units, note, temperature) => {
    route(GOOD);
    const f = fakes();

    const text = await callCurrent({ ...ANCHORAGE, source, units }, f);

    expect(lines(text).slice(0, 7)).toEqual([
      '# Current Weather Conditions',
      '',
      '**Station:** https://api.weather.gov/stations/PAMR',
      expect.stringMatching(/^\*\*Time:\*\* Dec 24, 2026,? (8:40 AM|08:40) AKST \(20 minutes ago\)$/),
      '',
      note,
      '',
    ]);
    expect(text).toContain(`**Temperature:** ${temperature}`);
    expect(text).not.toContain('Open-Meteo');
    expect(f.openMeteo.getCurrentConditions).not.toHaveBeenCalled();
  });

  it.each([
    ['stale', report('PAMR', 361), /^\*Nearest station \(PAMR\) has not reported since .*; showing Anchorage.* \(PALH\), 3\.\d mi from the requested point, instead\.\*$/],
    ['without a temperature', report('PAMR', 5, NO_TEMPERATURE), /^\*Nearest station \(PAMR\) gave no temperature; showing .* \(PALH\), 3\.\d mi/],
    ['without any reading', report('PAMR', 5, NOTHING), /^\*Nearest station \(PAMR\) gave no temperature, dew point, wind speed or pressure; showing .* \(PALH\), 3\.\d mi/],
    ['without a time', report('PAMR', 5, { timestamp: null }), /^\*Nearest station \(PAMR\) gave no readable observation time; showing .* \(PALH\), 3\.\d mi/],
    ['a failed request', null, /^\*No report could be read from the nearest station \(PAMR\); showing .* \(PALH\), 3\.\d mi/],
  ])('nearest report %s: the next station, with one note that has its distance', async (_name, pamr, note) => {
    const table: Record<string, unknown> = { PALH: report('PALH', 5, { temperature: { unitCode: 'wmoUnit:degC', value: -9 } }) };
    route([...EMPTY_GRID, ...OFFICE_OK, ...reports(pamr === null ? table : { PAMR: pamr, ...table })]);

    const text = await callCurrent({ ...ANCHORAGE, units: 'imperial' }, fakes());

    expect(text).toContain('**Station:** https://api.weather.gov/stations/PALH');
    expect(text).toContain('**Temperature:** 16°F');
    expect(stationNotes(text)).toHaveLength(1);
    expect(stationNotes(text)[0]).toMatch(note);
  });

  it.each([
    ['too old', (id: string) => report(id, 361)],
    ['without a temperature', (id: string) => report(id, 5, NO_TEMPERATURE)],
    ['without any reading', (id: string) => report(id, 5, NOTHING)],
    ['without a time', (id: string) => report(id, 5, { timestamp: null })],
  ])('every near station %s: no station is shown', async (_name, make) => {
    await expectNoOfficeReading(
      [...EMPTY_GRID, ...OFFICE_OK, ...reports({ PAMR: make('PAMR'), PALH: make('PALH'), PANC: make('PANC') })],
      NO_READING
    );
  });

  it('every near station fails: no station is shown', async () => {
    await expectNoOfficeReading([...EMPTY_GRID, ...OFFICE_OK, ...reports({})], NO_READING);
  });

  it('nothing within 25 km: no station is asked', async () => {
    await expectNoOfficeReading([...EMPTY_GRID, ...OFFICE_OK, ...reports({ PATO: report('PATO', 5) })], NONE_NEAR, GIRDWOOD);
    expect(urls().filter(url => url.includes('/observations'))).toEqual([]);
  });

  it.each(FAILURES)('%s: a failure, never "no station"', async (_name, table) => {
    await expectNoOfficeReading([...EMPTY_GRID, ...table, ...GOOD], LIST_FAILED);
  });

  it('the summary has the report with its note, and no unavailable section', async () => {
    route(GOOD);
    const f = fakes();
    const text = textOf(await handleGetWeatherSummary(
      { ...ANCHORAGE, include: ['current'], units: 'imperial' }, f.noaa, f.openMeteo as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService, none as LocationStore, none as GeocodingService
    ));
    expect(lines(text)).toContain(NOTE_PAMR_MI);
    expect(text).toContain('**Temperature:** 25°F');
    expect(text).not.toContain('(unavailable)');
  });
});

describe('what never asks the office', () => {
  const FULL = (ids: string[]): Table => [
    [/^\/points\//, { body: POINTS }],
    [GRID_LIST_URL, {
      body: { features: STATIONS.features.filter(f => ids.includes(f.properties.stationIdentifier)) },
    }],
  ];

  it('a full station list, which keeps its last resorts and its old error', async () => {
    route([...FULL(['PAMR']), ...OFFICE_OK, ...reports({ PAMR: report('PAMR', 500, NO_TEMPERATURE) })]);
    const old = await callCurrent({ ...ANCHORAGE }, fakes());
    expect(old).toContain('stations/PAMR');
    expect(old).toContain('⚠️ **This observation is');
    expect(stationNotes(old)).toEqual([]);

    route([...FULL(['PAMR']), ...OFFICE_OK, ...reports({ PAMR: report('PAMR', 5, NO_TEMPERATURE) })]);
    const cold = await callCurrent({ ...ANCHORAGE }, fakes());
    expect(cold).toContain('stations/PAMR');
    expect(cold).not.toContain('**Temperature:**');

    // A next station with a temperature does not replace it
    route([
      ...FULL(['PAMR', 'PALH']), ...OFFICE_OK,
      ...reports({ PALH: report('PALH', 5, NO_TEMPERATURE), PAMR: report('PAMR', 5) }),
    ]);
    const nearest = await callCurrent({ ...ANCHORAGE }, fakes());
    expect(nearest).toContain('stations/PALH');
    expect(nearest).not.toContain('PAMR');
    expect(stationNotes(nearest)).toEqual([]);

    route([...FULL(['PAMR']), ...OFFICE_OK, ...reports({})]);
    await expect(callCurrent({ ...ANCHORAGE }, fakes()))
      .rejects.toThrow('Unable to retrieve current conditions from nearby stations.');
    expect(officeRequests()).toEqual([]);
  });

  it.each([
    ['a 503', { status: 503 }],
    ['a 404', { status: 404 }],
    ['a damaged list', { body: { features: [null] } }],
    ['no list', { body: {} }],
  ] as Array<[string, Answer]>)('a grid list that failed with %s', async (_name, answer) => {
    route([[GRID_LIST_URL, answer], ...EMPTY_GRID, ...OFFICE_OK, ...reports({ PAMR: report('PAMR', 5) })]);
    const text = await callCurrent({ ...ANCHORAGE }, fakes()).catch((error: Error) => error.message);
    expect(text).not.toContain('PAMR');
    expect(officeRequests()).toEqual([]);
  });

  it('get_alerts and get_marine_conditions with an empty list', async () => {
    route([...EMPTY_GRID, ...OFFICE_OK, [/^\/alerts/, { body: { type: 'FeatureCollection', features: [] } }]]);
    const f = fakes();
    await handleGetAlerts({ ...ANCHORAGE }, f.noaa, none as LocationStore, none as GeocodingService);
    await handleGetMarineConditions(
      { ...ANCHORAGE }, f.noaa, f.openMeteo as unknown as OpenMeteoService, none as LocationStore, none as GeocodingService
    ).catch(() => undefined);
    expect(urls()).toContain(GRID_LIST_URL);
    expect(officeRequests()).toEqual([]);
  });
});

// --- get_historical_weather --------------------------------------------------

describe('recent past weather from the nearest office station', () => {
  const ARCHIVE_NOTE =
    '*NOAA could not provide its observations for this location; showing Open-Meteo model data instead.*';
  const RANGE = { start_date: '2026-12-23', end_date: '2026-12-23' };
  const DAY = 24 * 60;
  const ROWS = (...rows: unknown[]) => ({ type: 'FeatureCollection', features: rows });
  const TWO = ROWS(report('PAMR', DAY), report('PAMR', DAY + 60, NO_TEMPERATURE));
  const observed = (answer: Answer, id = 'PAMR'): Table => [[new RegExp(`^/stations/${id}/observations\\?`), answer]];

  const callPast = async (f: Fakes, args: Record<string, unknown> = {}): Promise<string> =>
    textOf(await handleGetHistoricalWeather(
      { ...ANCHORAGE, ...RANGE, ...args }, f.noaa, f.openMeteo as unknown as OpenMeteoService,
      none as LocationStore, none as GeocodingService
    ));

  it.each([
    ['imperial', NOTE_PAMR_MI, '25°F'],
    ['metric', NOTE_PAMR_KM, '-4°C'],
  ])('%s: the rows, and the station with its distance under the heading', async (units, note, temperature) => {
    route([...EMPTY_GRID, ...OFFICE_OK, ...observed({ body: TWO })]);
    const f = fakes();

    for (const text of [await callPast(f, { units }), await callPast(f, { units })]) {
      expect(lines(text).slice(0, 5)).toEqual([
        '# Historical Weather Observations', '', note, '', '- **Period:** 2026-12-23 to 2026-12-23',
      ]);
      expect(text.split(NO_LIST)).toHaveLength(2);
      expect(text).toContain('- **Number of observations:** 2\n');
      expect(text).toContain(`- **Temperature:** ${temperature}`);
    }
    expect(f.openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
    expect(urls().filter(url => url.includes('/observations'))).toHaveLength(1);
  });

  it('the kept rows do not say how a point came to them (G7)', async () => {
    const noaa = fakes().noaa;
    route([...EMPTY_GRID, ...OFFICE_OK, ...observed({ body: TWO })]);
    const from = new Date('2026-12-23T09:00:00Z');
    const to = new Date('2026-12-24T08:59:59.999Z');
    const first = await noaa.getHistoricalObservations(ANCHORAGE.latitude, ANCHORAGE.longitude, from, to, 168);
    expect(first.officeStation).toMatchObject({ stationIdentifier: 'PAMR' });
    expect(first.officeStation?.distanceKm).toBeCloseTo(2.69, 1);
    expect(await noaa.getObservations('PAMR', from, to, 168)).not.toHaveProperty('officeStation');
    expect(TWO).not.toHaveProperty('officeStation');
    expect(urls().filter(url => url.includes('/observations'))).toHaveLength(1);
  });

  it('a full station list gives no note, and the office is not asked', async () => {
    route([
      [/^\/points\//, { body: POINTS }], [GRID_LIST_URL, { body: STATIONS }], ...OFFICE_OK,
      ...observed({ body: ROWS(report('PAAK', DAY)) }, 'PAAK'),
    ]);
    const text = await callPast(fakes());
    expect(text).toContain('**Data source:** NOAA Real-time API');
    expect(stationNotes(text)).toEqual([]);
    expect(officeRequests()).toEqual([]);
  });

  it.each([
    ['the rows answer 404', [...OFFICE_OK, ...observed({ status: 404 })], ANCHORAGE],
    ['the rows answer 429', [...OFFICE_OK, ...observed({ status: 429 })], ANCHORAGE],
    ['the rows answer 503', [...OFFICE_OK, ...observed({ status: 503 })], ANCHORAGE],
    ['the rows time out', [...OFFICE_OK, ...observed({ error: timeout() })], ANCHORAGE],
    ['there is no row', [...OFFICE_OK, ...observed({ body: ROWS() })], ANCHORAGE],
    ['the rows have no list', [...OFFICE_OK, ...observed({ body: {} })], ANCHORAGE],
    ['no row has a temperature', [...OFFICE_OK, ...observed({ body: ROWS(report('PAMR', DAY, NO_TEMPERATURE)) })], ANCHORAGE],
    [
      'the only temperature has no unit',
      [...OFFICE_OK, ...observed({ body: ROWS(report('PAMR', DAY, { temperature: { value: -4 } })) })], ANCHORAGE,
    ],
    ['nothing within 25 km', [...OFFICE_OK, ...observed({ body: TWO }, 'PATO')], GIRDWOOD],
    ...FAILURES.map(([name, table]) => [name, [...table, ...OFFICE_OK, ...observed({ body: TWO })], ANCHORAGE]),
  ] as Array<[string, Table, typeof ANCHORAGE]>)('%s: the archive with its note', async (_name, table, place) => {
    route([...EMPTY_GRID, ...table]);
    const f = fakes();
    const text = await callPast(f, { ...place, units: 'imperial' });
    expect(f.openMeteo.getHistoricalWeather).toHaveBeenCalledOnce();
    expect(lines(text)[2]).toBe(ARCHIVE_NOTE);
    expect(text).toContain('- **Temperature:** 7°F');
    expect(stationNotes(text)).toEqual([]);
  });

  it('when the archive fails too, its error is shown', async () => {
    route([...EMPTY_GRID, ...OFFICE_OK, ...observed({ status: 503 })]);
    const f = fakes();
    f.openMeteo.getHistoricalWeather.mockRejectedValue(new ServiceUnavailableError('OpenMeteo'));
    expect(await errorText(callPast(f))).toContain('Open-Meteo API Error');
  });

  it('a full station list keeps its answers: no row says so, and a 429 or a 503 is an error', async () => {
    const full = (answer: Answer): Table => [
      [/^\/points\//, { body: POINTS }], [GRID_LIST_URL, { body: STATIONS }], ...observed(answer, 'PAAK'),
    ];
    const f = fakes();
    route(full({ body: ROWS() }));
    expect(await callPast(f)).toContain('No historical observations found');
    for (const status of [429, 503]) {
      route(full({ status }));
      f.noaa = fakes().noaa;
      await expect(callPast(f)).rejects.toThrow();
    }
    expect(f.openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
  });
});
