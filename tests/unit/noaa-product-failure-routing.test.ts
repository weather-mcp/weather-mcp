/**
 * The product-failure note in the forecast and historical fallback arms (T2 of
 * .devdocs/plan-noaa-product-failure-note-impl.md).
 *
 * A point whose NOAA `/points` request resolves is covered by NOAA. When the
 * forecast (or the historical observations) request after it fails with a 404
 * or other 4xx, the handlers still fall back to Open-Meteo (or MET Norway), but
 * the note now says NOAA could not provide its product, never that NOAA does
 * not cover the point (G53). A `/points` rejection keeps the coverage note.
 *
 * The real `NOAAService` runs behind a mocked axios seam (G70): the response
 * interceptor is captured, so the real `handleError` builds the error classes
 * and the real `productRequest` sets the mark. A fake `getForecast` could never
 * carry the mark. The service is built with `maxRetries: 0` (triage codex-R1),
 * so a 503 or 429 does not run the real retry ladder against the unit timeout.
 * Open-Meteo and MET Norway are plain fakes; their helpers are copied from
 * `tests/unit/forecast-noaa-reject-metno.test.ts` and
 * `tests/unit/historical-routing.test.ts`, not imported, because those files
 * are locks. A fresh service per test (G166).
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
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { logger } from '../../src/utils/logger.js';
import { isNoaaProductFailure } from '../../src/utils/noaaProductFailure.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { OpenMeteoForecastResponse, OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import type { MetnoDailyAggregate, MetnoDailyForecast } from '../../src/utils/metnoParse.js';
import {
  DataNotFoundError,
  formatErrorForUser,
  RateLimitError,
  ServiceUnavailableError,
} from '../../src/errors/ApiError.js';
import { textOf } from '../helpers/toolResult.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Seattle — NOAA covers it; `/points` resolves. */
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
/** Toronto — inside the CONUS routing box; NOAA's `/points` rejects it. */
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };

const NOAA_FALLBACK_NOTE =
  '*NOAA does not cover this location; showing Open-Meteo model data instead.*';
const NOAA_REJECT_METNO_FALLBACK_NOTE =
  '*NOAA does not cover this location and Open-Meteo is not responding; showing MET Norway model data instead.*';
const METNO_FALLBACK_NOTE =
  '*Open-Meteo is not responding; showing MET Norway model data instead.*';
const NOAA_PRODUCT_FAILURE_NOTE =
  '*NOAA could not provide its forecast for this location; showing Open-Meteo model data instead.*';
const NOAA_PRODUCT_FAILURE_METNO_NOTE =
  '*NOAA could not provide its forecast for this location and Open-Meteo is not responding; showing MET Norway model data instead.*';
const NOAA_OBSERVATIONS_FAILURE_NOTE =
  '*NOAA could not provide its observations for this location; showing Open-Meteo model data instead.*';
const NO_FORECAST_TEXT =
  'NWS knows this location but gave no forecast for it. It has none for points at sea or on the Great Lakes. For model data, use source "openmeteo".';
const METNO_ATTRIBUTION = '*Forecast data by MET Norway (CC BY 4.0)*';

const FORECAST_WARN = 'NOAA rejected auto-routed location; falling back to Open-Meteo';
const HISTORICAL_WARN = 'NOAA rejected recent-date historical location; falling back to Open-Meteo';

const SEATTLE_POINTS = {
  properties: { gridId: 'SEW', gridX: 124, gridY: 67, timeZone: 'America/Los_Angeles' },
};
const SEATTLE_STATIONS = { features: [{ properties: { stationIdentifier: 'KSEA' } }] };

/** A fixed clock for the historical window, so its dates never drift (Date only). */
const FIXED_NOW = new Date('2026-12-02T18:00:00Z');

function httpError(status: number): AxiosError {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  // A JSON problem body, as NOAA sends (G111): handleError reads `data.detail`.
  const data = { title: 'Problem title', detail: 'Problem detail' };
  const response = { status, statusText: '', headers: {}, config, data } as AxiosResponse;
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response);
}

/**
 * Route the mocked transport by URL. First match wins, so list the narrower
 * fragment first (`/forecast/hourly` before `/forecast`, `/observations` before
 * `/stations`). 200 answers `body`; anything unrouted rejects loudly.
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

function buildOpenMeteoForecastResponse(): OpenMeteoForecastResponse {
  return {
    latitude: 47.61,
    longitude: -122.33,
    generationtime_ms: 0.1,
    utc_offset_seconds: -28800,
    timezone: 'America/Los_Angeles',
    timezone_abbreviation: 'PST',
    elevation: 56,
    daily: {
      time: ['2026-12-02', '2026-12-03'],
      temperature_2m_max: [48, 47],
      temperature_2m_min: [39, 38],
    },
    // Distinct from the daily block, so an hourly request that is answered daily cannot pass.
    hourly: {
      time: ['2026-12-02T00:00', '2026-12-02T01:00'],
      temperature_2m: [41, 40],
    },
  };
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

function buildMetnoDay(dayOffset: number): MetnoDailyForecast {
  const date = `2026-12-${String(2 + dayOffset).padStart(2, '0')}`;
  return {
    date,
    startsAt: `${date}T00:00:00.000-08:00`,
    hoursCovered: 24,
    complete: true,
    temperatureMaxC: 9,
    temperatureMinC: 4,
    temperatureBasis: 'window',
    precipitationMm: 0,
    precipitationProbabilityMaxPct: 10,
    windSpeedMaxMps: 4,
    windFromDirectionDeg: 180,
    symbolCode: 'partlycloudy_day',
  };
}

function buildMetnoAggregate(dayCount = 9): MetnoDailyAggregate {
  const days = Array.from({ length: dayCount }, (_, i) => buildMetnoDay(i));
  return {
    timezone: 'America/Los_Angeles',
    elevationM: 56,
    days,
    completeDayCount: days.length,
    entriesSeen: days.length * 4,
    entriesAggregated: days.length * 4,
    entriesTrimmed: false,
  };
}

interface Fakes {
  noaa: NOAAService;
  openMeteo: {
    getForecast: ReturnType<typeof vi.fn>;
    getModelComparison: ReturnType<typeof vi.fn>;
    getEnsembleSpread: ReturnType<typeof vi.fn>;
    getHistoricalWeather: ReturnType<typeof vi.fn>;
    getWeatherDescription: ReturnType<typeof vi.fn>;
  };
  ncei: { isAvailable: ReturnType<typeof vi.fn> };
  metno: { getForecast: ReturnType<typeof vi.fn> };
}

/** A fresh real NOAAService (no retries) and fresh fakes, per test (G166). */
function buildFakes(): Fakes {
  return {
    noaa: new NOAAService({ maxRetries: 0 }),
    openMeteo: {
      getForecast: vi.fn().mockResolvedValue(buildOpenMeteoForecastResponse()),
      getModelComparison: vi.fn().mockRejectedValue(new Error('not exercised in this file')),
      getEnsembleSpread: vi.fn().mockRejectedValue(new Error('not exercised in this file')),
      getHistoricalWeather: vi.fn().mockResolvedValue(buildHistoricalResponse()),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
    },
    ncei: { isAvailable: vi.fn().mockReturnValue(false) },
    metno: { getForecast: vi.fn().mockResolvedValue(buildMetnoAggregate()) },
  };
}

function callForecast(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetForecast(
    args,
    fakes.noaa,
    fakes.openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore, // coordinate-only args: never touched
    {} as unknown as GeocodingService,
    fakes.ncei as unknown as NCEIService,
    undefined, // acisService
    undefined, // criticalAlertBanner
    fakes.metno as unknown as MetnoService
  );
}

function callSummary(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetWeatherSummary(
    { ...args, include: ['forecast'] },
    fakes.noaa,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.ncei as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined, // meteoAlarmService
    undefined, // geoMetService
    undefined, // nominatimService
    undefined, // googleWeatherService
    undefined, // nationalCapService
    undefined, // jmaService
    undefined, // criticalAlertBanner
    fakes.metno as unknown as MetnoService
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
 * The line `insertNoteAfterHeading` writes: two lines below the first `# `
 * heading (heading, blank, note). Parsed out so the assertion is about the
 * note's own line, not any part of the whole render (G96).
 */
function lineUnderHeading(text: string, heading: string): string {
  const lines = text.split('\n');
  const idx = lines.findIndex(l => l.startsWith(heading));
  if (idx === -1) throw new Error(`heading ${heading} not found in render`);
  expect(lines[idx + 1]).toBe('');
  return lines[idx + 2] ?? '';
}

/** No full coverage-note sentence anywhere (G62: the construct, not the word "cover"). */
function expectNoCoverageNote(text: string): void {
  expect(text).not.toContain(NOAA_FALLBACK_NOTE);
  expect(text).not.toContain(NOAA_REJECT_METNO_FALLBACK_NOTE);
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
});

// ---------------------------------------------------------------------------
// Cases 1-4: a product failure after `/points` resolved → the product note
// ---------------------------------------------------------------------------

describe('handleGetForecast — NOAA product failure after the point resolved', () => {
  it('case 1: daily forecast 404 → Open-Meteo with NOAA_PRODUCT_FAILURE_NOTE under the heading', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 404]]);
    const fakes = buildFakes();

    const text = textOf(await callForecast({ ...SEATTLE, days: 2 }, fakes));

    expect(urlsCalled().some(u => u.includes('/gridpoints/SEW/124,67/forecast'))).toBe(true);
    expect(fakes.openMeteo.getForecast).toHaveBeenCalled();
    expect(lineUnderHeading(text, '# Weather Forecast')).toBe(NOAA_PRODUCT_FAILURE_NOTE);
    expect(text.split(NOAA_PRODUCT_FAILURE_NOTE).length - 1).toBe(1);
    expectNoCoverageNote(text);
  });

  it('case 2: daily forecast 403 (InvalidLocationError) → the product note', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 403]]);
    const fakes = buildFakes();

    const text = textOf(await callForecast({ ...SEATTLE, days: 2 }, fakes));

    expect(lineUnderHeading(text, '# Weather Forecast')).toBe(NOAA_PRODUCT_FAILURE_NOTE);
    expectNoCoverageNote(text);
  });

  it('case 3: granularity "hourly", hourly forecast 404 → the product note', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast/hourly', 404]]);
    const fakes = buildFakes();

    const text = textOf(await callForecast({ ...SEATTLE, granularity: 'hourly' }, fakes));

    expect(urlsCalled().some(u => u.includes('/forecast/hourly'))).toBe(true);
    // Fourth argument of OpenMeteoService.getForecast is `hourly: boolean` (triage codex-DR1).
    expect(fakes.openMeteo.getForecast).toHaveBeenCalledTimes(1);
    expect(fakes.openMeteo.getForecast.mock.calls[0]?.[3]).toBe(true);
    expect(lineUnderHeading(text, '# Weather Forecast (Hourly)')).toBe(NOAA_PRODUCT_FAILURE_NOTE);
    expect(text).not.toContain('# Weather Forecast (Daily)');
    expectNoCoverageNote(text);
  });

  it('case 4: forecast 404 and Open-Meteo transient → met.no with NOAA_PRODUCT_FAILURE_METNO_NOTE', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 404]]);
    const fakes = buildFakes();
    fakes.openMeteo.getForecast.mockRejectedValue(
      new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable')
    );

    const text = textOf(await callForecast({ ...SEATTLE, days: 5 }, fakes));

    expect(fakes.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(lineUnderHeading(text, '# Weather Forecast')).toBe(NOAA_PRODUCT_FAILURE_METNO_NOTE);
    expect(text.split(NOAA_PRODUCT_FAILURE_METNO_NOTE).length - 1).toBe(1);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(text).not.toContain(NOAA_PRODUCT_FAILURE_NOTE);
    expect(text).not.toContain(METNO_FALLBACK_NOTE);
    expectNoCoverageNote(text);
  });
});

// ---------------------------------------------------------------------------
// Cases 5-7: coverage control and unchanged routing
// ---------------------------------------------------------------------------

describe('handleGetForecast — coverage rejection and routing are unchanged', () => {
  it('case 5a: control, `/points` 404 for Toronto → NOAA_FALLBACK_NOTE, as today', async () => {
    route([['/points/', 404]]);
    const fakes = buildFakes();

    const text = textOf(await callForecast({ ...TORONTO, days: 2 }, fakes));

    expect(lineUnderHeading(text, '# Weather Forecast')).toBe(NOAA_FALLBACK_NOTE);
    expect(text).not.toContain(NOAA_PRODUCT_FAILURE_NOTE);
  });

  it('case 5b: control, `/points` 404 and Open-Meteo transient → NOAA_REJECT_METNO_FALLBACK_NOTE', async () => {
    route([['/points/', 404]]);
    const fakes = buildFakes();
    fakes.openMeteo.getForecast.mockRejectedValue(
      new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable')
    );

    const text = textOf(await callForecast({ ...TORONTO, days: 5 }, fakes));

    expect(fakes.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(lineUnderHeading(text, '# Weather Forecast')).toBe(NOAA_REJECT_METNO_FALLBACK_NOTE);
    expect(text).not.toContain(NOAA_PRODUCT_FAILURE_METNO_NOTE);
  });

  it('case 6: source "noaa", forecast 404 → the marked DataNotFoundError propagates; Open-Meteo untouched', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 404]]);
    const fakes = buildFakes();

    const error = await caught(callForecast({ ...SEATTLE, source: 'noaa' }, fakes));

    expect(error).toBeInstanceOf(DataNotFoundError);
    expect(isNoaaProductFailure(error)).toBe(true);
    expect(fakes.openMeteo.getForecast).not.toHaveBeenCalled();
    expect(fakes.metno.getForecast).not.toHaveBeenCalled();
  });

  it.each(['daily', 'hourly'])('case 6b: source "noaa", %s forecast 404 → the user reads that NWS has none here', async (granularity) => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast/hourly', 404], ['/forecast', 404]]);
    const fakes = buildFakes();

    const error = await caught(callForecast({ ...SEATTLE, source: 'noaa', granularity }, fakes));

    expect(formatErrorForUser(error as Error)).toBe(`NOAA API Error: ${NO_FORECAST_TEXT}`);
    expect(urlsCalled().some(u => u.includes('/forecast/hourly'))).toBe(granularity === 'hourly');
    expect(fakes.openMeteo.getForecast).not.toHaveBeenCalled();
    expect(fakes.metno.getForecast).not.toHaveBeenCalled();
  });

  it('case 6c: source "noaa", `/points` 404 → the text about NOAA\'s coverage, as today', async () => {
    route([['/points/', 404]]);
    const error = await caught(callForecast({ ...TORONTO, source: 'noaa' }, buildFakes()));
    expect(formatErrorForUser(error as Error)).toBe(
      "NOAA API Error: Location not found\n\nThis location may be outside NOAA's coverage area (US only)."
    );
  });

  it('case 7a: forecast 503 after `/points` 200 → ServiceUnavailableError propagates; Open-Meteo untouched', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 503]]);
    const fakes = buildFakes();

    const error = await caught(callForecast({ ...SEATTLE }, fakes));

    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(fakes.openMeteo.getForecast).not.toHaveBeenCalled();
    expect(fakes.metno.getForecast).not.toHaveBeenCalled();
  });

  it('case 7b: forecast 429 after `/points` 200 → RateLimitError propagates; Open-Meteo untouched', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 429]]);
    const fakes = buildFakes();

    const error = await caught(callForecast({ ...SEATTLE }, fakes));

    expect(error).toBeInstanceOf(RateLimitError);
    expect(fakes.openMeteo.getForecast).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Case 8: the log field
// ---------------------------------------------------------------------------

describe('handleGetForecast — the warn gains noaaStage only on a product failure', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubEnv('LOG_PII', '');
    warnSpy = vi.spyOn(logger, 'warn');
  });

  afterEach(() => {
    warnSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  function forecastWarns(): Array<Record<string, unknown> | undefined> {
    const calls = warnSpy.mock.calls as Array<[string, Record<string, unknown> | undefined]>;
    return calls.filter(([message]) => message === FORECAST_WARN).map(([, metadata]) => metadata);
  }

  it('case 8a: product failure → same message, metadata with noaaStage: "product"', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 404]]);

    await callForecast({ ...SEATTLE, days: 2 }, buildFakes());

    const warns = forecastWarns();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toEqual({ lat: 47.61, lon: -122.33, fallback: true, noaaStage: 'product' });
  });

  it('case 8b: coverage rejection → today\'s metadata exactly, no noaaStage key', async () => {
    route([['/points/', 404]]);

    await callForecast({ ...TORONTO, days: 2 }, buildFakes());

    const warns = forecastWarns();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toEqual({ lat: 43.65, lon: -79.38, fallback: true });
    expect(Object.prototype.hasOwnProperty.call(warns[0], 'noaaStage')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Case 9: the summary is a second public path (G19)
// ---------------------------------------------------------------------------

describe('handleGetWeatherSummary — NOAA product failure (G19)', () => {
  it('case 9: the forecast section carries NOAA_PRODUCT_FAILURE_NOTE, not "## forecast (unavailable)"', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 404], ['/alerts', 200, { features: [] }]]);
    const fakes = buildFakes();

    const text = textOf(await callSummary({ ...SEATTLE }, fakes));

    expect(text).not.toContain('## forecast (unavailable)');
    expect(text.split(NOAA_PRODUCT_FAILURE_NOTE).length - 1).toBe(1);
    // The note sits directly under the forecast section's own heading, not elsewhere in the
    // composite (G96, triage codex-DR3).
    expect(lineUnderHeading(text, '# Weather Forecast')).toBe(NOAA_PRODUCT_FAILURE_NOTE);
    expectNoCoverageNote(text);
  });
});

describe('handleGetWeatherSummary with source "noaa" — forecast 404', () => {
  it('case 9b: the unavailable block has the text, once, and Open-Meteo is not asked', async () => {
    route([['/points/', 200, SEATTLE_POINTS], ['/forecast', 404], ['/alerts', 200, { features: [] }]]);
    const fakes = buildFakes();

    const text = textOf(await callSummary({ ...SEATTLE, source: 'noaa' }, fakes));

    const lines = text.split('\n');
    const at = lines.indexOf('## forecast (unavailable)');
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 2]).toContain(NO_FORECAST_TEXT);
    expect(text.split(NO_FORECAST_TEXT).length - 1).toBe(1);
    expect(text).not.toContain('coverage area');
    expect(fakes.openMeteo.getForecast).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Cases 10-11: get_historical_weather's recent-date NOAA arm
// ---------------------------------------------------------------------------

describe('handleGetHistoricalWeather — NOAA observations failure after the point resolved', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // Date only: the window is inside the last 7 days of a fixed now, so useNOAA
    // is true and the dates never drift. No timer is faked.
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

  function historicalWarns(): Array<Record<string, unknown> | undefined> {
    const calls = warnSpy.mock.calls as Array<[string, Record<string, unknown> | undefined]>;
    return calls.filter(([message]) => message === HISTORICAL_WARN).map(([, metadata]) => metadata);
  }

  const RECENT = { start_date: '2026-11-29', end_date: '2026-11-30' };

  it('case 10: observations 404 → the archive with NOAA_OBSERVATIONS_FAILURE_NOTE; warn with noaaStage', async () => {
    route([
      ['/points/', 200, SEATTLE_POINTS],
      ['/observations', 404],
      ['/stations', 200, SEATTLE_STATIONS],
    ]);
    const fakes = buildFakes();

    const text = textOf(await callHistorical({ ...SEATTLE, ...RECENT }, fakes));

    expect(urlsCalled().some(u => u.includes('/stations/KSEA/observations'))).toBe(true);
    expect(fakes.openMeteo.getHistoricalWeather).toHaveBeenCalledOnce();
    expect(lineUnderHeading(text, '# Historical Weather Observations')).toBe(NOAA_OBSERVATIONS_FAILURE_NOTE);
    expect(text).not.toContain(NOAA_FALLBACK_NOTE);
    const warns = historicalWarns();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toEqual({ lat: 47.61, lon: -122.33, fallback: true, noaaStage: 'product' });
  });

  it('case 11: control, `/points` 404 for Toronto → NOAA_FALLBACK_NOTE; warn with no noaaStage', async () => {
    route([['/points/', 404]]);
    const fakes = buildFakes();

    const text = textOf(await callHistorical({ ...TORONTO, ...RECENT }, fakes));

    expect(lineUnderHeading(text, '# Historical Weather Observations')).toBe(NOAA_FALLBACK_NOTE);
    expect(text).not.toContain(NOAA_OBSERVATIONS_FAILURE_NOTE);
    const warns = historicalWarns();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toEqual({ lat: 43.65, lon: -79.38, fallback: true });
    expect(Object.prototype.hasOwnProperty.call(warns[0], 'noaaStage')).toBe(false);
  });
});
