/**
 * NWS answers 200 with a station list that names no station (plan-empty-station-list, T1).
 *
 * The point resolved, so NOAA covers it: on `auto` the answer comes from Open-Meteo with the
 * product-failure note, never the coverage note (G53). `source: "noaa"` stays an error, with a text
 * that names the other sources. The empty list is kept 15 minutes, a full one 24 hours.
 *
 * Only a real empty `features` array says that. Any other 200 that holds no usable station is a
 * damaged list: it falls back the same way, its text gives no reason, and it is not kept. A list
 * with some usable entries answers from those, and is not kept either.
 *
 * The real `NOAAService` (`maxRetries: 0`) runs behind a mocked axios. The helpers are copied from
 * `current-conditions-station-list-failure.test.ts`, not imported, because that file is a lock. Here
 * `route` hands every body over unchanged, `null` and `''` included (G111, G268). A fresh service per
 * test (G166). No test asserts the whole list of requests: a later change may ask NWS for more.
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
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { logger } from '../../src/utils/logger.js';
import { CacheConfig } from '../../src/config/cache.js';
import { DataNotFoundError, ServiceUnavailableError, formatErrorForUser } from '../../src/errors/ApiError.js';
import { isNoaaProductFailure } from '../../src/utils/noaaProductFailure.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoForecastResponse, OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { textOf } from '../helpers/toolResult.js';

const ANCHORAGE = { latitude: 61.2181, longitude: -149.9003 };
/** Inside the US routing box; NOAA's `/points` rejects it. */
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };

const COVERAGE_NOTE = '*NOAA does not cover this location; showing Open-Meteo model data instead.*';
const CURRENT_FAILURE_NOTE =
  '*NOAA could not provide its current observations for this location; showing Open-Meteo model data instead.*';
const OBSERVATIONS_FAILURE_NOTE =
  '*NOAA could not provide its observations for this location; showing Open-Meteo model data instead.*';
const COVERAGE_CONSTRUCT = 'NOAA does not cover this location';
const NOAA_ERROR_TEXT =
  'NOAA API Error: NWS gave no weather station near this location. For model data, use source "openmeteo". ' +
  'For the nearest airport report, call get_current_conditions with source "metar".';

const UNREADABLE_ERROR_TEXT =
  'NOAA API Error: NWS sent a station list that cannot be read. For model data, use source "openmeteo". ' +
  'For the nearest airport report, call get_current_conditions with source "metar".';

const CURRENT_HEADING = '# Current Weather Conditions';
const OPEN_METEO_FOOTER =
  '*Data source: Open-Meteo (Global) — model-interpolated values, not station observations*';

const POINTS = { properties: { gridId: 'AER', gridX: 143, gridY: 236, timeZone: 'America/Anchorage' } };
const STATIONS_URL = '/gridpoints/AER/143,236/stations';
/** What NWS sends: a collection with no member. */
const EMPTY_LIST = { type: 'FeatureCollection', features: [], observationStations: [] };
const FULL_LIST = {
  type: 'FeatureCollection',
  features: [
    {
      geometry: { type: 'Point', coordinates: [-149.85, 61.22] },
      properties: { stationIdentifier: 'PAMR', name: 'Merrill Field', timeZone: 'America/Anchorage' },
    },
  ],
};

/** 200 answers that hold no usable station and are not an empty list. A string is what axios gives for text that is not JSON. */
const DAMAGED_BODIES: Array<[string, unknown]> = [
  ['{}', {}],
  ['null', null],
  ["'' (no body)", ''],
  ['an HTML page', '<html><body>Bad gateway</body></html>'],
  ['cut JSON', '{"type":"FeatureCollection","features":[{"prop'],
  ['an error document', { title: 'Unexpected Problem', status: 500 }],
  ['features null', { features: null }],
  ['features {}', { features: {} }],
  ['features [null]', { features: [null] }],
  ['features [{}]', { features: [{}] }],
  ['a station with no code', { features: [{ properties: { name: 'Nowhere' } }] }],
  ['a station with a blank code', { features: [{ properties: { stationIdentifier: ' ' } }] }],
  ['a station whose code is a number', { features: [{ properties: { stationIdentifier: 7 } }] }],
];

/** Every 200 answer with nothing to read, and the text `source: "noaa"` gives for it. */
const NO_STATION_CASES: Array<[string, unknown, string]> = [
  ['an empty list', EMPTY_LIST, NOAA_ERROR_TEXT],
  ...DAMAGED_BODIES.map(([name, body]): [string, unknown, string] => [name, body, UNREADABLE_ERROR_TEXT]),
];

const FIXED_NOW = new Date('2026-12-24T18:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function httpError(status: number): AxiosError {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  // A JSON problem body, as NOAA sends (G111): handleError reads `data.detail`.
  const data = { title: 'Problem title', detail: 'Problem detail' };
  const response = { status, statusText: '', headers: {}, config, data } as AxiosResponse;
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response);
}

/** Route the mocked transport by URL, first match wins. 200 answers `body` exactly as given. */
function route(table: Array<[string, number, unknown?]>): void {
  mockGet.mockImplementation((url: string) => {
    for (const [fragment, status, body] of table) {
      if (url.includes(fragment)) {
        return status === 200 ? Promise.resolve({ data: body }) : Promise.reject(httpError(status));
      }
    }
    return Promise.reject(new Error(`unrouted ${url}`));
  });
}

function routeStations(body: unknown): void {
  route([['/points/', 200, POINTS], [STATIONS_URL, 200, body]]);
}

function stationListRequests(): number {
  return mockGet.mock.calls.filter(c => String(c[0]) === STATIONS_URL).length;
}

function buildOpenMeteoCurrentResponse(): OpenMeteoForecastResponse {
  return {
    latitude: 61.22,
    longitude: -149.9,
    generationtime_ms: 0.1,
    utc_offset_seconds: -32400,
    timezone: 'America/Anchorage',
    timezone_abbreviation: 'AKST',
    elevation: 30,
    current_units: {
      time: 'iso8601',
      interval: 'seconds',
      temperature_2m: '°F',
    },
    current: {
      time: '2026-12-24T09:00',
      interval: 900,
      temperature_2m: 28,
      relative_humidity_2m: 80,
      apparent_temperature: 28,
      dew_point_2m: 24,
      is_day: 1,
      precipitation: 0,
      rain: 0,
      showers: 0,
      snowfall: 0,
      weather_code: 3,
      cloud_cover: 90,
      pressure_msl: 1015,
      wind_speed_10m: 5,
      wind_direction_10m: 200,
      wind_gusts_10m: 5,
    },
    daily: {
      time: ['2026-12-24'],
      temperature_2m_max: [30],
      temperature_2m_min: [20],
    },
  } as unknown as OpenMeteoForecastResponse;
}

function buildHistoricalResponse(): OpenMeteoHistoricalResponse {
  return {
    latitude: 61.22,
    longitude: -149.9,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'Etc/UTC',
    timezone_abbreviation: 'UTC',
    elevation: 30,
    hourly: {
      time: ['2026-12-22T00:00'],
      temperature_2m: [7],
    },
  };
}

interface Fakes {
  noaa: NOAAService;
  openMeteo: {
    getCurrentConditions: ReturnType<typeof vi.fn>;
    getHistoricalWeather: ReturnType<typeof vi.fn>;
    getWeatherDescription: ReturnType<typeof vi.fn>;
    getClimateNormals: ReturnType<typeof vi.fn>;
  };
  ncei: { isAvailable: ReturnType<typeof vi.fn> };
}

/** A fresh real NOAAService (no retries) and fresh fakes, per test (G166). */
function buildFakes(): Fakes {
  return {
    noaa: new NOAAService({ maxRetries: 0 }),
    openMeteo: {
      getCurrentConditions: vi.fn().mockResolvedValue(buildOpenMeteoCurrentResponse()),
      getHistoricalWeather: vi.fn().mockResolvedValue(buildHistoricalResponse()),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
      getClimateNormals: vi.fn().mockResolvedValue({
        tempHigh: 23, tempLow: 11, precipitation: 0.04, source: 'Open-Meteo', month: 12, day: 24,
      }),
    },
    ncei: { isAvailable: vi.fn().mockReturnValue(false) },
  };
}

function callCurrent(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetCurrentConditions(
    args,
    fakes.noaa,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.ncei as unknown as NCEIService,
    {} as unknown as LocationStore, // coordinate-only args: never touched
    {} as unknown as GeocodingService
  );
}

function callSummary(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetWeatherSummary(
    { ...args, include: ['current'] },
    fakes.noaa,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.ncei as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
}

function callHistorical(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetHistoricalWeather(
    args,
    fakes.noaa,
    fakes.openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
}

/**
 * The line `insertNoteAfterHeading` writes: two lines below the first heading
 * that starts with `heading` (heading, blank, note). Parsed out so the
 * assertion is about the note's own line, not any part of the render (G96).
 */
function lineUnderHeading(text: string, heading: string): string {
  const lines = text.split('\n');
  const idx = lines.findIndex(l => l.startsWith(heading));
  if (idx === -1) throw new Error(`heading ${heading} not found in render`);
  expect(lines[idx + 1]).toBe('');
  return lines[idx + 2] ?? '';
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

beforeEach(() => {
  mockGet.mockReset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FIXED_NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe.each(NO_STATION_CASES)('station list body: %s', (_name, body, errorText) => {
  it('current conditions on auto come from Open-Meteo with the failure note', async () => {
    routeStations(body);
    const fakes = buildFakes();

    const text = textOf(await callCurrent({ ...ANCHORAGE, units: 'imperial' }, fakes));

    expect(text).toContain('**Temperature:** 28°F');
    expect(stationListRequests()).toBe(1);
    expect(fakes.openMeteo.getCurrentConditions).toHaveBeenCalledTimes(1);
    expect(lineUnderHeading(text, CURRENT_HEADING)).toBe(CURRENT_FAILURE_NOTE);
    expect(text).not.toContain(COVERAGE_CONSTRUCT);
    expect(text).toContain(OPEN_METEO_FOOTER);
  });

  it('source "noaa" is an error with the exact text, and Open-Meteo is not asked', async () => {
    routeStations(body);
    const fakes = buildFakes();

    const error = await caught(callCurrent({ ...ANCHORAGE, source: 'noaa' }, fakes));

    expect(error).toBeInstanceOf(DataNotFoundError);
    expect(isNoaaProductFailure(error)).toBe(true);
    expect(formatErrorForUser(error as Error)).toBe(errorText);
    expect(fakes.openMeteo.getCurrentConditions).not.toHaveBeenCalled();
  });

  it('recent past weather comes from the archive with the failure note', async () => {
    routeStations(body);
    const fakes = buildFakes();

    const text = textOf(
      await callHistorical(
        { ...ANCHORAGE, start_date: '2026-12-21', end_date: '2026-12-22', units: 'imperial' }, fakes
      )
    );

    expect(text).toContain('**Number of observations:** 1\n');
    expect(text).toContain('- **Temperature:** 7°F');
    expect(text).toContain('**Data source:** Open-Meteo Historical Weather API (Reanalysis)');
    expect(stationListRequests()).toBe(1);
    expect(fakes.openMeteo.getHistoricalWeather).toHaveBeenCalledOnce();
    expect(lineUnderHeading(text, '# Historical Weather Observations')).toBe(OBSERVATIONS_FAILURE_NOTE);
    expect(text).not.toContain(COVERAGE_CONSTRUCT);
  });
});

describe('how long a list is kept', () => {
  it('an empty list is kept 15 minutes: asked again just after, not just before', async () => {
    routeStations(EMPTY_LIST);
    const { noaa } = buildFakes();

    const first = await noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude);
    expect(first).toEqual(EMPTY_LIST);
    vi.setSystemTime(FIXED_NOW.getTime() + 15 * MINUTE - 1000);
    await noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude);
    expect(stationListRequests()).toBe(1);

    routeStations(FULL_LIST);
    vi.setSystemTime(FIXED_NOW.getTime() + 15 * MINUTE + 1000);
    const repaired = await noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude);
    expect(stationListRequests()).toBe(2);
    expect(repaired.features[0].properties.stationIdentifier).toBe('PAMR');
  });

  it.each(DAMAGED_BODIES)('%s is not kept: the next call asks again and reads the station', async (_name, body) => {
    routeStations(body);
    const { noaa } = buildFakes();
    await caught(noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude));

    routeStations(FULL_LIST);
    const repaired = await noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude);

    expect(stationListRequests()).toBe(2);
    expect(repaired.features[0].properties.stationIdentifier).toBe('PAMR');
  });

  it('a list with some usable entries gives those, and is not kept', async () => {
    routeStations({ ...FULL_LIST, features: [null, {}, ...FULL_LIST.features, 'PANC'] });
    const { noaa } = buildFakes();

    const read = await noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude);
    expect(read.features).toEqual(FULL_LIST.features);

    await noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude);
    expect(stationListRequests()).toBe(2);
  });

  it('a damaged list is logged with counts only', async () => {
    const warn = vi.spyOn(logger, 'warn');
    try {
      routeStations({ features: [null, {}] });
      await caught(buildFakes().noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude));
      expect(warn.mock.calls).toEqual([
        ['NOAA station list has unusable entries; not cached', { service: 'NOAA', entries: 2, unusable: 2 }],
      ]);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the sections around the fallback', () => {
  it('fire weather and climate normals still render', async () => {
    routeStations(EMPTY_LIST);

    const text = textOf(
      await callCurrent(
        { ...ANCHORAGE, include_fire_weather: true, include_normals: true, units: 'imperial' },
        buildFakes()
      )
    );

    expect(text).toContain('## Fire Weather');
    expect(text).toMatch(/Fosberg Fire Weather Index:\*\* \d+ \(/);
    expect(text).toContain('**Normal High:** 23°F');
    expect(text).toContain('**Normal Low:** 11°F');
  });

  it('the summary has a current section, not an unavailable one (G19)', async () => {
    routeStations(EMPTY_LIST);

    const text = textOf(await callSummary({ ...ANCHORAGE, units: 'imperial' }, buildFakes()));

    expect(text).toContain('**Temperature:** 28°F');
    expect(text).not.toContain('current (unavailable)');
    expect(lineUnderHeading(text, CURRENT_HEADING)).toBe(CURRENT_FAILURE_NOTE);
  });
});

describe('controls', () => {
  it('the summary with source "noaa" shows the text in an unavailable current section', async () => {
    routeStations(EMPTY_LIST);

    const text = textOf(await callSummary({ ...ANCHORAGE, source: 'noaa' }, buildFakes()));

    expect(text).toContain('## current (unavailable)');
    expect(text).toContain(NOAA_ERROR_TEXT.replace('NOAA API Error: ', ''));
  });

  it('a full list is kept 24 hours', async () => {
    routeStations(FULL_LIST);
    const { noaa } = buildFakes();

    const first = await noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude);
    expect(first).toEqual(FULL_LIST);
    vi.setSystemTime(FIXED_NOW.getTime() + 24 * HOUR - 1000);
    await noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude);
    expect(stationListRequests()).toBe(1);
    vi.setSystemTime(FIXED_NOW.getTime() + 24 * HOUR + 1000);
    await noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude);
    expect(stationListRequests()).toBe(2);
  });

  it('with the cache off an empty list is not kept (G169)', async () => {
    const config = CacheConfig as { enabled: boolean };
    const enabled = config.enabled;
    config.enabled = false;
    try {
      routeStations(EMPTY_LIST);
      const { noaa } = buildFakes();
      await noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude);
      config.enabled = true;
      await noaa.getStations(ANCHORAGE.latitude, ANCHORAGE.longitude);
      expect(stationListRequests()).toBe(2);
    } finally {
      config.enabled = enabled;
    }
  });

  it('a 503 on the station list still propagates', async () => {
    route([['/points/', 200, POINTS], [STATIONS_URL, 503]]);
    const fakes = buildFakes();

    const error = await caught(callCurrent({ ...ANCHORAGE }, fakes));

    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(fakes.openMeteo.getCurrentConditions).not.toHaveBeenCalled();
  });

  it('a point NOAA does not cover keeps the coverage note', async () => {
    route([['/points/', 404]]);

    const text = textOf(await callCurrent({ ...TORONTO }, buildFakes()));

    expect(lineUnderHeading(text, CURRENT_HEADING)).toBe(COVERAGE_NOTE);
    expect(text).not.toContain(CURRENT_FAILURE_NOTE);
  });
});

/** Merrill Field again, 2.7 km from the point, and a farther station. */
const PAMR = FULL_LIST.features[0];
const PAFA = {
  geometry: { type: 'Point', coordinates: [-147.86, 64.8] },
  properties: { stationIdentifier: 'PAFA', name: 'Fairbanks', timeZone: 'America/Anchorage' },
};

function observation(station: string) {
  return {
    properties: {
      station: `https://api.weather.gov/stations/${station}`,
      timestamp: '2026-12-24T17:40:00+00:00',
      textDescription: 'Cloudy',
      temperature: { unitCode: 'wmoUnit:degC', value: -5 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: -7 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 9 },
      barometricPressure: { unitCode: 'wmoUnit:Pa', value: 100000 },
    },
  };
}

const WARNING = {
  type: 'FeatureCollection',
  updated: '2026-12-24T16:00:00Z',
  features: [
    {
      properties: {
        id: 'urn:test:1', event: 'Winter Storm Warning', severity: 'Severe', urgency: 'Expected', certainty: 'Likely',
        response: 'Prepare', senderName: 'NWS Anchorage AK', areaDesc: 'Anchorage', headline: 'Winter Storm Warning issued',
        effective: '2026-12-24T16:00:00Z', expires: '2026-12-25T06:00:00Z',
      },
    },
  ],
};

/** The list, the warning, and a fresh report from both stations. */
function routeList(features: unknown[]): void {
  route([
    ['/points/', 200, POINTS],
    [STATIONS_URL, 200, { type: 'FeatureCollection', features }],
    ['/alerts', 200, WARNING],
    ['/stations/PAMR/observations/latest', 200, observation('PAMR')],
    ['/stations/PAFA/observations/latest', 200, observation('PAFA')],
    ['/stations/PAFA/observations', 200, { type: 'FeatureCollection', features: [observation('PAFA')] }],
    ['/stations/PAMR/observations', 200, { type: 'FeatureCollection', features: [observation('PAMR')] }],
  ]);
}

function badZone(station: typeof PAFA) {
  return { ...station, properties: { ...station.properties, timeZone: 'Bad/Zone' } };
}

describe.each([
  ['the only station', [badZone(PAMR)]],
  ['a station behind a damaged entry', [null, badZone(PAMR)]],
])('a time zone that is not a zone, on %s', (_name, features) => {
  it('get_alerts still shows the warning, in the zone of the point', async () => {
    routeList(features);

    const text = textOf(
      await handleGetAlerts(
        { ...ANCHORAGE },
        buildFakes().noaa,
        {} as unknown as LocationStore,
        {} as unknown as GeocodingService
      )
    );

    expect(text).toContain('Winter Storm Warning');
    expect(text).toMatch(/Dec 24, 2026,? 7:00 AM/);
  });

  it('current conditions and the summary show the report, in the zone of the point', async () => {
    routeList(features);

    for (const text of [
      textOf(await callCurrent({ ...ANCHORAGE, source: 'noaa' }, buildFakes())),
      textOf(await callSummary({ ...ANCHORAGE }, buildFakes())),
    ]) {
      expect(text).toContain('**Station:** Merrill Field (PAMR), ');
      expect(text).toMatch(/\*\*Time:\*\* Dec 24, 2026,? 8:40 AM AKST/);
    }
  });
});

describe('a damaged first entry is still the nearest station', () => {
  const NOTE = /^\*No report could be read from the nearest station \(no identifier\); showing Fairbanks \(PAFA\), 25\d\.\d mi from the requested point, instead\.\*$/m;

  it.each([
    ['null', null],
    ['no station code', { properties: { name: 'Nowhere' } }],
  ])('%s: current conditions say that a farther station is shown', async (_name, first) => {
    routeList([first, PAFA]);

    const text = textOf(await callCurrent({ ...ANCHORAGE, units: 'imperial' }, buildFakes()));

    expect(text).toContain('**Station:** Fairbanks (PAFA), ');
    expect(text).toMatch(NOTE);
    expect(text.split('requested point').length - 1).toBe(1);
  });

  it.each([
    ['null', null],
    ['no station code', { properties: { name: 'Nowhere' } }],
  ])('%s: past weather comes from the archive with its note', async (_name, first) => {
    routeList([first, PAFA]);
    const fakes = buildFakes();

    const text = textOf(
      await callHistorical({ ...ANCHORAGE, start_date: '2026-12-21', end_date: '2026-12-22' }, fakes)
    );

    expect(fakes.openMeteo.getHistoricalWeather).toHaveBeenCalledOnce();
    expect(lineUnderHeading(text, '# Historical Weather Observations')).toBe(OBSERVATIONS_FAILURE_NOTE);
  });

  it('a damaged later entry adds no note, and past weather stays with NOAA', async () => {
    routeList([PAMR, null, PAFA]);
    const fakes = buildFakes();

    const current = textOf(await callCurrent({ ...ANCHORAGE }, fakes));
    const past = textOf(
      await callHistorical({ ...ANCHORAGE, start_date: '2026-12-23', end_date: '2026-12-24' }, fakes)
    );

    expect(current).toContain('**Station:** Merrill Field (PAMR), ');
    expect(current).not.toContain('nearest station');
    expect(past).toContain('**Data source:** NOAA Real-time API');
    expect(fakes.openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
  });
});
