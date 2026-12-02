/**
 * A NOAA-rejected `auto` forecast reaches the MET Norway fallback when
 * Open-Meteo is not responding (T1 of
 * .devdocs/plan-noaa-reject-metno-route-impl.md).
 *
 * Toronto sits inside the CONUS routing box, so `auto` routes it to NOAA. NOAA
 * rejects it (`getPointData` rejects with `DataNotFoundError` or
 * `InvalidLocationError`), and the handler falls back to Open-Meteo. These
 * tests drive that NOAA-reject arm through a transient Open-Meteo failure and
 * pin that it now shares the Open-Meteo arm's guarded met.no fallback.
 *
 * Exercises the real `handleGetForecast` (and, for G19, the real
 * `handleGetWeatherSummary`) with plain fake services: no HTTP, no live
 * network, no mocked axios. The helpers are copied from
 * `tests/unit/forecast-metno-fallback.test.ts` and
 * `tests/unit/weather-summary-metno.test.ts`, not imported, because those files
 * are locks.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { criticalAlertBannerFromError } from '../../src/handlers/criticalAlertBanner.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { AlertCollectionResponse } from '../../src/types/noaa.js';
import type { MetnoDailyAggregate, MetnoDailyForecast } from '../../src/utils/metnoParse.js';
import {
  ApiError,
  DataNotFoundError,
  InvalidLocationError,
  ServiceUnavailableError,
} from '../../src/errors/ApiError.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Toronto — inside the CONUS routing box, so `auto` routes it to NOAA first. */
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };

const NOAA_FALLBACK_NOTE =
  '*NOAA does not cover this location; showing Open-Meteo model data instead.*';
const METNO_FALLBACK_NOTE =
  '*Open-Meteo is not responding; showing MET Norway model data instead.*';
const NOAA_REJECT_METNO_FALLBACK_NOTE =
  '*NOAA does not cover this location and Open-Meteo is not responding; showing MET Norway model data instead.*';
const METNO_ATTRIBUTION = '*Forecast data by MET Norway (CC BY 4.0)*';

const NOAA_REJECT_WARN = 'NOAA rejected auto-routed location; falling back to Open-Meteo';
const METNO_WARN = 'Open-Meteo failed transiently; fell back to MET Norway';

const BANNER_FIRST_LINE = '🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**';

const TORNADO_WARNING = {
  event: 'Tornado Warning',
  severity: 'Extreme',
  urgency: 'Immediate',
  certainty: 'Observed',
  response: 'Shelter',
  senderName: 'NWS Buffalo NY',
  expires: '2026-09-03T16:15:00-04:00',
};

function alertCollection(...features: Array<Record<string, unknown>>): AlertCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: features.map(properties => ({ properties })) as unknown as AlertCollectionResponse['features'],
  };
}

function noaaCoverageRejection(): DataNotFoundError {
  return new DataNotFoundError('NOAA', 'Unable to provide data for requested point');
}

function openMeteoOutage(): ServiceUnavailableError {
  return new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable');
}

function buildOpenMeteoForecastResponse(): OpenMeteoForecastResponse {
  return {
    latitude: 43.65,
    longitude: -79.38,
    generationtime_ms: 0.1,
    utc_offset_seconds: -14400,
    timezone: 'America/Toronto',
    timezone_abbreviation: 'EDT',
    elevation: 76,
    daily: {
      time: ['2026-09-11', '2026-09-12'],
      temperature_2m_max: [72, 70],
      temperature_2m_min: [55, 53],
    },
  };
}

/** NOAA fake whose `getPointData` rejects: the NOAA coverage rejection. */
function buildNoaaFake(rejection: Error = noaaCoverageRejection()) {
  return {
    getPointData: vi.fn().mockRejectedValue(rejection),
    getForecast: vi.fn().mockRejectedValue(new Error('not needed for this fixture')),
    getHourlyForecast: vi.fn(),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed for this fixture')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed for this fixture')),
    getAlerts: vi.fn().mockResolvedValue(alertCollection()),
  };
}

/** Open-Meteo fake whose forecast rejects with a transient outage by default. */
function buildOpenMeteoFake() {
  return {
    getForecast: vi.fn().mockRejectedValue(openMeteoOutage()),
    getModelComparison: vi.fn().mockRejectedValue(new Error('not exercised in this file')),
    getEnsembleSpread: vi.fn().mockRejectedValue(new Error('not exercised in this file')),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
  };
}

function buildNceiFake() {
  return { isAvailable: vi.fn().mockReturnValue(false) };
}

function buildMetnoDay(dayOffset: number, overrides: Partial<MetnoDailyForecast> = {}): MetnoDailyForecast {
  const date = `2026-09-${String(11 + dayOffset).padStart(2, '0')}`;
  return {
    date,
    startsAt: `${date}T00:00:00.000-04:00`,
    hoursCovered: 24,
    complete: true,
    temperatureMaxC: 17,
    temperatureMinC: 10,
    temperatureBasis: 'window',
    precipitationMm: 0,
    precipitationProbabilityMaxPct: 10,
    windSpeedMaxMps: 4,
    windFromDirectionDeg: 180,
    symbolCode: 'partlycloudy_day',
    ...overrides,
  };
}

function buildMetnoAggregate(dayCount = 9): MetnoDailyAggregate {
  const days = Array.from({ length: dayCount }, (_, i) => buildMetnoDay(i));
  return {
    timezone: 'America/Toronto',
    elevationM: 76,
    days,
    completeDayCount: days.length,
    entriesSeen: days.length * 4,
    entriesAggregated: days.length * 4,
    entriesTrimmed: false,
  };
}

function buildMetnoFake() {
  return { getForecast: vi.fn().mockResolvedValue(buildMetnoAggregate()) };
}

interface Fakes {
  noaa: ReturnType<typeof buildNoaaFake>;
  openMeteo: ReturnType<typeof buildOpenMeteoFake>;
  ncei: ReturnType<typeof buildNceiFake>;
  metno: ReturnType<typeof buildMetnoFake>;
  locationStore: Record<string, never>;
  geocoding: Record<string, never>;
}

function buildFakes(noaaRejection?: Error): Fakes {
  return {
    noaa: buildNoaaFake(noaaRejection),
    openMeteo: buildOpenMeteoFake(),
    ncei: buildNceiFake(),
    metno: buildMetnoFake(),
    // Coordinate-only args mean resolveLocationAsync never touches these.
    locationStore: {},
    geocoding: {},
  };
}

function callForecast(
  args: Record<string, unknown>,
  fakes: Fakes,
  options: { metno?: boolean; banner?: boolean } = {}
) {
  const { metno = true, banner } = options;
  return handleGetForecast(
    args,
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.locationStore as unknown as LocationStore,
    fakes.geocoding as unknown as GeocodingService,
    fakes.ncei as unknown as NCEIService,
    undefined, // acisService
    banner,
    metno ? (fakes.metno as unknown as MetnoService) : undefined
  );
}

/** The real summary, forecast section only, with `metnoService` as its 14th argument. */
function callSummary(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetWeatherSummary(
    { ...args, include: ['forecast'] },
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.ncei as unknown as NCEIService,
    fakes.locationStore as unknown as LocationStore,
    fakes.geocoding as unknown as GeocodingService,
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

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

/** The met.no render with the combined note directly under the top heading. */
function expectCombinedNoteRender(text: string): void {
  expect(text.startsWith('# Weather Forecast')).toBe(true);
  const headingEnd = text.indexOf('\n');
  expect(text.indexOf(NOAA_REJECT_METNO_FALLBACK_NOTE)).toBe(headingEnd + 2);
  expect(text.split(NOAA_REJECT_METNO_FALLBACK_NOTE).length - 1).toBe(1);
  expect(text).toContain(METNO_ATTRIBUTION);
  expect(text).not.toContain(NOAA_FALLBACK_NOTE);
  expect(text).not.toContain(METNO_FALLBACK_NOTE);
}

// ---------------------------------------------------------------------------
// Cases 1-3: NOAA rejects, Open-Meteo fails transiently, met.no serves
// ---------------------------------------------------------------------------

describe('handleGetForecast — NOAA-rejected auto point reaches met.no on a transient Open-Meteo failure', () => {
  it('case 1: NOAA DataNotFoundError, Open-Meteo ServiceUnavailableError → met.no with one combined note', async () => {
    const fakes = buildFakes(noaaCoverageRejection());

    const text = textOf(await callForecast({ ...TORONTO, days: 5 }, fakes));

    expect(fakes.noaa.getPointData).toHaveBeenCalled();
    expect(fakes.openMeteo.getForecast).toHaveBeenCalledTimes(1);
    expect(fakes.metno.getForecast).toHaveBeenCalledTimes(1);
    expectCombinedNoteRender(text);
  });

  it('case 2: NOAA InvalidLocationError → met.no with one combined note', async () => {
    const fakes = buildFakes(new InvalidLocationError('NOAA', 'Invalid point'));

    const text = textOf(await callForecast({ ...TORONTO, days: 5 }, fakes));

    expect(fakes.metno.getForecast).toHaveBeenCalledTimes(1);
    expectCombinedNoteRender(text);
  });

  it('case 3: a plain retryable ApiError from Open-Meteo (the unclassified-network case) also reaches met.no', async () => {
    const fakes = buildFakes();
    fakes.openMeteo.getForecast.mockRejectedValue(
      new ApiError('OpenMeteo network failure', 500, 'OpenMeteo', 'OpenMeteo is not responding right now', [], true)
    );

    const text = textOf(await callForecast({ ...TORONTO, days: 5 }, fakes));

    expect(fakes.metno.getForecast).toHaveBeenCalledTimes(1);
    expectCombinedNoteRender(text);
  });
});

// ---------------------------------------------------------------------------
// Cases 4-7: the error contract is unchanged
// ---------------------------------------------------------------------------

describe('handleGetForecast — NOAA-rejected auto point, errors', () => {
  it('case 4: met.no fails too → the original Open-Meteo error, no met.no text', async () => {
    const fakes = buildFakes();
    const openMeteoError = openMeteoOutage();
    fakes.openMeteo.getForecast.mockRejectedValue(openMeteoError);
    fakes.metno.getForecast.mockRejectedValue(new Error('MET Norway forecast is not available'));

    const error: unknown = await callForecast({ ...TORONTO }, fakes).catch((e: unknown) => e);

    expect(fakes.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(error).toBe(openMeteoError);
    expect((error as Error).message).not.toContain('MET Norway');
    expect((error as Error).message).not.toContain('not available');
  });

  it('case 5: a non-retryable Open-Meteo InvalidLocationError propagates and met.no is never called', async () => {
    const fakes = buildFakes();
    const openMeteoError = new InvalidLocationError('OpenMeteo', 'Coordinates outside coverage');
    fakes.openMeteo.getForecast.mockRejectedValue(openMeteoError);

    const error: unknown = await callForecast({ ...TORONTO }, fakes).catch((e: unknown) => e);

    expect(error).toBe(openMeteoError);
    expect(fakes.metno.getForecast).not.toHaveBeenCalled();
  });

  it('case 6: no metnoService injected → the Open-Meteo error propagates', async () => {
    const fakes = buildFakes();
    const openMeteoError = openMeteoOutage();
    fakes.openMeteo.getForecast.mockRejectedValue(openMeteoError);

    const error: unknown = await callForecast({ ...TORONTO }, fakes, { metno: false }).catch((e: unknown) => e);

    expect(error).toBe(openMeteoError);
  });

  it('case 7: source "noaa" keeps the NOAA error; neither Open-Meteo nor met.no is called', async () => {
    const noaaError = noaaCoverageRejection();
    const fakes = buildFakes(noaaError);

    const error: unknown = await callForecast({ ...TORONTO, source: 'noaa' }, fakes).catch((e: unknown) => e);

    expect(error).toBe(noaaError);
    expect(fakes.openMeteo.getForecast).not.toHaveBeenCalled();
    expect(fakes.metno.getForecast).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Case 8: control — Open-Meteo answers, today's note, met.no untouched
// ---------------------------------------------------------------------------

describe('handleGetForecast — NOAA-rejected auto point, Open-Meteo answers (control)', () => {
  it('case 8: NOAA_FALLBACK_NOTE, not the combined note, and met.no is never called', async () => {
    const fakes = buildFakes();
    fakes.openMeteo.getForecast.mockResolvedValue(buildOpenMeteoForecastResponse());

    const text = textOf(await callForecast({ ...TORONTO }, fakes));

    expect(text).toContain(NOAA_FALLBACK_NOTE);
    expect(text).not.toContain(NOAA_REJECT_METNO_FALLBACK_NOTE);
    expect(text).not.toContain(METNO_FALLBACK_NOTE);
    expect(fakes.metno.getForecast).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Case 9: the critical-alert banner
// ---------------------------------------------------------------------------

describe('handleGetForecast — NOAA-rejected auto point, met.no fallback and the banner', () => {
  it('case 9a: the banner sits above the met.no output on success', async () => {
    const fakes = buildFakes();
    fakes.noaa.getAlerts.mockResolvedValue(alertCollection(TORNADO_WARNING));

    const text = textOf(await callForecast({ ...TORONTO }, fakes, { banner: true }));

    expect(fakes.metno.getForecast).toHaveBeenCalledTimes(1);
    const bannerIdx = text.indexOf(BANNER_FIRST_LINE);
    const headingIdx = text.indexOf('# Weather Forecast');
    const noteIdx = text.indexOf(NOAA_REJECT_METNO_FALLBACK_NOTE);
    const footerIdx = text.indexOf(METNO_ATTRIBUTION);
    expect(bannerIdx).toBeGreaterThanOrEqual(0);
    expect(headingIdx).toBeGreaterThan(bannerIdx);
    expect(noteIdx).toBeGreaterThan(headingIdx);
    expect(footerIdx).toBeGreaterThan(noteIdx);
  });

  it('case 9b: when met.no fails too, the banner rides on the Open-Meteo error', async () => {
    const fakes = buildFakes();
    fakes.noaa.getAlerts.mockResolvedValue(alertCollection(TORNADO_WARNING));
    const openMeteoError = openMeteoOutage();
    fakes.openMeteo.getForecast.mockRejectedValue(openMeteoError);
    fakes.metno.getForecast.mockRejectedValue(new Error('MET Norway forecast is not available'));

    const error: unknown = await callForecast({ ...TORONTO }, fakes, { banner: true }).catch((e: unknown) => e);

    expect(fakes.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(error).toBe(openMeteoError);
    expect(criticalAlertBannerFromError(error)).toContain(BANNER_FIRST_LINE);
  });
});

// ---------------------------------------------------------------------------
// Case 10: logs — two warns, in order, coordinates at 2 dp
// ---------------------------------------------------------------------------

describe('handleGetForecast — NOAA-rejected auto point, met.no fallback logs', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubEnv('LOG_PII', '');
    warnSpy = vi.spyOn(logger, 'warn');
  });

  afterEach(() => {
    warnSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it('case 10: the NOAA-reject warn precedes the met.no warn; both carry fallback: true and 2 dp coordinates', async () => {
    const fakes = buildFakes();

    await callForecast({ ...TORONTO }, fakes);

    const calls = warnSpy.mock.calls as Array<[string, Record<string, unknown> | undefined]>;
    const messages = calls.map(([message]) => message);
    const noaaIdx = messages.indexOf(NOAA_REJECT_WARN);
    const metnoIdx = messages.indexOf(METNO_WARN);
    expect(noaaIdx).toBeGreaterThanOrEqual(0);
    expect(metnoIdx).toBeGreaterThan(noaaIdx);
    expect(messages.filter(m => m === NOAA_REJECT_WARN)).toHaveLength(1);
    expect(messages.filter(m => m === METNO_WARN)).toHaveLength(1);

    for (const idx of [noaaIdx, metnoIdx]) {
      const metadata = calls[idx]?.[1];
      expect(metadata).toEqual({ lat: 43.65, lon: -79.38, fallback: true });
      const serialized = JSON.stringify(metadata);
      expect(serialized).not.toContain('43.6532');
      expect(serialized).not.toContain('79.3832');
    }
  });
});

// ---------------------------------------------------------------------------
// Case 11: the summary is a second public path (G19)
// ---------------------------------------------------------------------------

describe('handleGetWeatherSummary — NOAA-rejected point reaches met.no (G19)', () => {
  it('case 11: renders the met.no forecast and the combined note, not "## forecast (unavailable)"', async () => {
    const fakes = buildFakes();

    const text = textOf(await callSummary({ ...TORONTO }, fakes));

    expect(fakes.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(text.split(NOAA_REJECT_METNO_FALLBACK_NOTE).length - 1).toBe(1);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(text).not.toContain('## forecast (unavailable)');
    expect(text).not.toContain(NOAA_FALLBACK_NOTE);
  });
});
