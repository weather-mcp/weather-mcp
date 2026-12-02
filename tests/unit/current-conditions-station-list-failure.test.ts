/**
 * The product-failure note in the current-conditions fallback arm (T2 of
 * .devdocs/plan-noaa-station-list-failure-impl.md).
 *
 * A point whose NOAA `/points` request resolves is covered by NOAA. When the
 * station list after it fails with a 404 or other 4xx, `get_current_conditions`
 * still falls back to Open-Meteo on `auto`, but the note now says NOAA could not
 * provide its current observations, never that NOAA does not cover the point
 * (G53). A `/points` rejection keeps the coverage note.
 *
 * Cases 1-8 run the real `NOAAService` (`maxRetries: 0`) behind a mocked axios
 * seam (G70): the response interceptor is captured, so the real `handleError`
 * builds the error classes and the real `productRequest` sets the mark. A fake
 * `getStations` could never carry the mark. Case 9 marks its error by hand on
 * purpose: it proves the mark cannot change the two F1 callers' output.
 * Open-Meteo and NCEI are plain fakes; the helpers are copied from
 * `tests/unit/current-conditions-global.test.ts` and
 * `tests/unit/noaa-product-failure-routing.test.ts`, not imported, because
 * those files are locks. A fresh service per test (G166).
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
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { logger } from '../../src/utils/logger.js';
import { isNoaaProductFailure, markNoaaProductFailure } from '../../src/utils/noaaProductFailure.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type {
  OpenMeteoForecastResponse,
  OpenMeteoHistoricalResponse,
  OpenMeteoMarineResponse,
} from '../../src/types/openmeteo.js';
import type { GridpointResponse } from '../../src/types/noaa.js';
import {
  DataNotFoundError,
  RateLimitError,
  ServiceUnavailableError,
} from '../../src/errors/ApiError.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Seattle — NOAA covers it; `/points` resolves. */
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
/** Toronto — inside the CONUS routing box; NOAA's `/points` rejects it. */
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };

const NOAA_FALLBACK_NOTE =
  '*NOAA does not cover this location; showing Open-Meteo model data instead.*';
const NOAA_CURRENT_FAILURE_NOTE =
  '*NOAA could not provide its current observations for this location; showing Open-Meteo model data instead.*';
const NOAA_OBSERVATIONS_FAILURE_NOTE =
  '*NOAA could not provide its observations for this location; showing Open-Meteo model data instead.*';
/** The full coverage-note construct (G62), not the bare word "cover". */
const COVERAGE_CONSTRUCT = 'NOAA does not cover this location';

const CURRENT_WARN = 'NOAA rejected auto-routed location; falling back to Open-Meteo';
const HISTORICAL_WARN = 'NOAA rejected recent-date historical location; falling back to Open-Meteo';

const CURRENT_HEADING = '# Current Weather Conditions';
const OPEN_METEO_FOOTER =
  '*Data source: Open-Meteo (Global) — model-interpolated values, not station observations*';

const SEATTLE_POINTS = {
  properties: { gridId: 'SEW', gridX: 124, gridY: 67, timeZone: 'America/Los_Angeles' },
};

/** A fixed clock (Date only), so the historical window and the marine interval never drift. */
const FIXED_NOW = new Date('2026-12-02T18:00:00Z');

function httpError(status: number): AxiosError {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  // A JSON problem body, as NOAA sends (G111): handleError reads `data.detail`.
  const data = { title: 'Problem title', detail: 'Problem detail' };
  const response = { status, statusText: '', headers: {}, config, data } as AxiosResponse;
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response);
}

/**
 * Route the mocked transport by URL. First match wins. 200 answers `body`;
 * anything unrouted rejects loudly.
 */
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

function urlsCalled(): string[] {
  return mockGet.mock.calls.map(c => String(c[0]));
}

function buildOpenMeteoCurrentResponse(): OpenMeteoForecastResponse {
  return {
    latitude: 47.61,
    longitude: -122.33,
    generationtime_ms: 0.1,
    utc_offset_seconds: -28800,
    timezone: 'America/Los_Angeles',
    timezone_abbreviation: 'PST',
    elevation: 56,
    current_units: {
      time: 'iso8601',
      interval: 'seconds',
      temperature_2m: '°F',
    },
    current: {
      time: '2026-12-02T10:00',
      interval: 900,
      temperature_2m: 48,
      relative_humidity_2m: 80,
      apparent_temperature: 48,
      dew_point_2m: 42,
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
      time: ['2026-12-02'],
      temperature_2m_max: [50],
      temperature_2m_min: [40],
    },
  } as unknown as OpenMeteoForecastResponse;
}

function buildHistoricalResponse(): OpenMeteoHistoricalResponse {
  return {
    latitude: 47.61,
    longitude: -122.33,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'Etc/UTC',
    timezone_abbreviation: 'UTC',
    elevation: 56,
    hourly: {
      time: ['2026-11-30T00:00'],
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

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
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

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mockGet.mockReset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FIXED_NOW);
  vi.stubEnv('LOG_PII', '');
  warnSpy = vi.spyOn(logger, 'warn');
});

afterEach(() => {
  warnSpy.mockRestore();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function warnsWith(message: string): Array<Record<string, unknown> | undefined> {
  const calls = warnSpy.mock.calls as Array<[string, Record<string, unknown> | undefined]>;
  return calls.filter(([m]) => m === message).map(([, metadata]) => metadata);
}

// ---------------------------------------------------------------------------
// Cases 1-3: the note under the heading
// ---------------------------------------------------------------------------

describe('handleGetCurrentConditions — station-list failure after the point resolved', () => {
  it('case 1: station list 404 → Open-Meteo with NOAA_CURRENT_FAILURE_NOTE under the heading', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/stations', 404]]);
    const fakes = buildFakes();

    const text = textOf(await callCurrent({ ...SEATTLE }, fakes));

    expect(urlsCalled().some(u => u.includes('/gridpoints/SEW/124,67/stations'))).toBe(true);
    expect(fakes.openMeteo.getCurrentConditions).toHaveBeenCalledTimes(1);
    expect(lineUnderHeading(text, CURRENT_HEADING)).toBe(NOAA_CURRENT_FAILURE_NOTE);
    expect(text.split(NOAA_CURRENT_FAILURE_NOTE).length - 1).toBe(1);
    expect(text).not.toContain(COVERAGE_CONSTRUCT);
    expect(text).toContain(OPEN_METEO_FOOTER);
  });

  it('case 2: station list 403 (InvalidLocationError) → the same note', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/stations', 403]]);
    const fakes = buildFakes();

    const text = textOf(await callCurrent({ ...SEATTLE }, fakes));

    expect(fakes.openMeteo.getCurrentConditions).toHaveBeenCalledTimes(1);
    expect(lineUnderHeading(text, CURRENT_HEADING)).toBe(NOAA_CURRENT_FAILURE_NOTE);
    expect(text).not.toContain(COVERAGE_CONSTRUCT);
  });

  it('case 3: control, `/points` 404 for Toronto → NOAA_FALLBACK_NOTE, as today', async () => {
    route([['/points/', 404]]);
    const fakes = buildFakes();

    const text = textOf(await callCurrent({ ...TORONTO }, fakes));

    expect(fakes.openMeteo.getCurrentConditions).toHaveBeenCalledTimes(1);
    expect(lineUnderHeading(text, CURRENT_HEADING)).toBe(NOAA_FALLBACK_NOTE);
    expect(text).not.toContain(NOAA_CURRENT_FAILURE_NOTE);
  });
});

// ---------------------------------------------------------------------------
// Cases 4-5: routing is unchanged
// ---------------------------------------------------------------------------

describe('handleGetCurrentConditions — routing is unchanged', () => {
  it('case 4: source "noaa", station list 404 → the marked DataNotFoundError propagates; Open-Meteo untouched', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/stations', 404]]);
    const fakes = buildFakes();

    const error = await caught(callCurrent({ ...SEATTLE, source: 'noaa' }, fakes));

    expect(error).toBeInstanceOf(DataNotFoundError);
    expect(isNoaaProductFailure(error)).toBe(true);
    expect(fakes.openMeteo.getCurrentConditions).not.toHaveBeenCalled();
  });

  it('case 5a: station list 503 after `/points` 200 → ServiceUnavailableError propagates; Open-Meteo untouched', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/stations', 503]]);
    const fakes = buildFakes();

    const error = await caught(callCurrent({ ...SEATTLE }, fakes));

    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(fakes.openMeteo.getCurrentConditions).not.toHaveBeenCalled();
  });

  it('case 5b: station list 429 after `/points` 200 → RateLimitError propagates; Open-Meteo untouched', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/stations', 429]]);
    const fakes = buildFakes();

    const error = await caught(callCurrent({ ...SEATTLE }, fakes));

    expect(error).toBeInstanceOf(RateLimitError);
    expect(fakes.openMeteo.getCurrentConditions).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Case 6: the log field
// ---------------------------------------------------------------------------

describe('handleGetCurrentConditions — the warn gains noaaStage only on a product failure', () => {
  it('case 6a: station-list failure → same message, metadata with noaaStage: "product"', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/stations', 404]]);

    await callCurrent({ ...SEATTLE }, buildFakes());

    const warns = warnsWith(CURRENT_WARN);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toEqual({ lat: 47.61, lon: -122.33, fallback: true, noaaStage: 'product' });
  });

  it('case 6b: coverage rejection → today\'s metadata exactly, no noaaStage key', async () => {
    route([['/points/', 404]]);

    await callCurrent({ ...TORONTO }, buildFakes());

    const warns = warnsWith(CURRENT_WARN);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toEqual({ lat: 43.65, lon: -79.38, fallback: true });
    expect(Object.prototype.hasOwnProperty.call(warns[0], 'noaaStage')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Case 7: the summary is a second public path (G19)
// ---------------------------------------------------------------------------

describe('handleGetWeatherSummary — station-list failure (G19)', () => {
  it('case 7: the current section carries NOAA_CURRENT_FAILURE_NOTE, not "## current (unavailable)"', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/stations', 404]]);
    const fakes = buildFakes();

    const text = textOf(await callSummary({ ...SEATTLE }, fakes));

    expect(text).not.toContain('## current (unavailable)');
    expect(fakes.openMeteo.getCurrentConditions).toHaveBeenCalledTimes(1);
    expect(text.split(NOAA_CURRENT_FAILURE_NOTE).length - 1).toBe(1);
    // The note sits directly under the current section's own heading (G96).
    expect(lineUnderHeading(text, CURRENT_HEADING)).toBe(NOAA_CURRENT_FAILURE_NOTE);
    expect(text).not.toContain(COVERAGE_CONSTRUCT);
  });
});

// ---------------------------------------------------------------------------
// Case 8: get_historical_weather's recent-date arm, handler unchanged
// ---------------------------------------------------------------------------

describe('handleGetHistoricalWeather — station-list failure after the point resolved', () => {
  const RECENT = { start_date: '2026-11-29', end_date: '2026-11-30' };

  it('case 8: station list 404 → the archive with NOAA_OBSERVATIONS_FAILURE_NOTE; warn with noaaStage', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/stations', 404]]);
    const fakes = buildFakes();

    const text = textOf(await callHistorical({ ...SEATTLE, ...RECENT }, fakes));

    expect(urlsCalled().some(u => u.includes('/gridpoints/SEW/124,67/stations'))).toBe(true);
    expect(urlsCalled().some(u => u.includes('/observations'))).toBe(false);
    expect(fakes.openMeteo.getHistoricalWeather).toHaveBeenCalledOnce();
    expect(lineUnderHeading(text, '# Historical Weather Observations')).toBe(NOAA_OBSERVATIONS_FAILURE_NOTE);
    expect(text).not.toContain(COVERAGE_CONSTRUCT);
    const warns = warnsWith(HISTORICAL_WARN);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toEqual({ lat: 47.61, lon: -122.33, fallback: true, noaaStage: 'product' });
  });
});

// ---------------------------------------------------------------------------
// Case 9: the F1 callers cannot see the mark, by construction
// ---------------------------------------------------------------------------

function stationListError(marked: boolean): DataNotFoundError {
  const error = new DataNotFoundError('NOAA', 'Problem detail');
  if (marked) markNoaaProductFailure(error);
  return error;
}

/** A Puget Sound gridpoint with a wave height in the interval containing FIXED_NOW. */
function buildMarineGridpoint(): GridpointResponse {
  const start = new Date(FIXED_NOW.getTime() - 60 * 60 * 1000).toISOString();
  return {
    properties: {
      updateTime: '2026-12-02T16:00:00Z',
      validTimes: '2026-12-02T12:00:00Z/P7D',
      gridId: 'SEW',
      gridX: 124,
      gridY: 67,
      waveHeight: { uom: 'wmoUnit:m', values: [{ validTime: `${start}/PT6H`, value: 0.6 }] },
      wavePeriod: { uom: 'nwsUnit:s', values: [{ validTime: `${start}/PT6H`, value: 4 }] },
    },
  } as unknown as GridpointResponse;
}

function buildOpenMeteoMarine(): OpenMeteoMarineResponse {
  return {
    latitude: 47.61,
    longitude: -122.33,
    generationtime_ms: 0.5,
    utc_offset_seconds: 0,
    timezone: 'GMT',
    timezone_abbreviation: 'GMT',
    elevation: 0,
    current: { time: '2026-12-02T18:00', interval: 3600, wave_height: 0.6, wave_direction: 200, wave_period: 4 },
  } as OpenMeteoMarineResponse;
}

describe('F1 callers — the mark cannot change get_alerts or get_marine_conditions', () => {
  async function alertsText(marked: boolean): Promise<string> {
    const noaa = {
      getStations: vi.fn().mockRejectedValue(stationListError(marked)),
      getAlerts: vi.fn().mockResolvedValue({
        updated: '2026-12-02T16:00:00Z',
        features: [
          {
            properties: {
              event: 'Wind Advisory',
              severity: 'Moderate',
              urgency: 'Expected',
              certainty: 'Likely',
              response: 'Prepare',
              senderName: 'NWS Seattle WA',
              areaDesc: 'Seattle',
              headline: 'Wind Advisory issued',
              effective: '2026-12-02T16:00:00Z',
              expires: '2026-12-03T06:00:00Z',
            },
          },
        ],
      }),
    };
    const result = await handleGetAlerts(
      { ...SEATTLE },
      noaa as unknown as NOAAService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    );
    expect(noaa.getStations).toHaveBeenCalledTimes(1);
    expect(noaa.getAlerts).toHaveBeenCalledTimes(1);
    return textOf(result);
  }

  async function marineText(marked: boolean): Promise<string> {
    const noaa = {
      getStations: vi.fn().mockRejectedValue(stationListError(marked)),
      getGridpointDataByCoordinates: vi.fn().mockResolvedValue(buildMarineGridpoint()),
    };
    const openMeteo = { getMarine: vi.fn().mockResolvedValue(buildOpenMeteoMarine()) };
    const result = await handleGetMarineConditions(
      { ...SEATTLE },
      noaa as unknown as NOAAService,
      openMeteo as unknown as OpenMeteoService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    );
    expect(noaa.getStations).toHaveBeenCalledTimes(1);
    return textOf(result);
  }

  it('case 9a: get_alerts renders the same text with an unmarked and a marked station-list error', async () => {
    const unmarked = await alertsText(false);
    const marked = await alertsText(true);
    expect(unmarked).toContain('Wind Advisory');
    expect(marked).toBe(unmarked);
  });

  it('case 9b: get_marine_conditions renders the same text with an unmarked and a marked station-list error', async () => {
    const unmarked = await marineText(false);
    const marked = await marineText(true);
    // The NOAA marine path, the one that renders the station-derived time zone.
    expect(unmarked).toContain('# Marine Conditions Report - Puget Sound');
    expect(marked).toBe(unmarked);
  });
});
