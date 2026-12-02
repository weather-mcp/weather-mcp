/**
 * The forecast cascade hands the forecast to MET Norway at the reserve point
 * without cutting the primary (T1 of
 * .devdocs/plan-forecast-metno-hedged-handoff-impl.md; design §2 of
 * .devdocs/plan-forecast-metno-hedged-handoff.md). This file was the reserve's
 * lock (.devdocs/archive/completed/plan-forecast-cascade-budget-reserve-impl.md
 * T2) and is rewritten on purpose (F12): each case's before/after is recorded in
 * the T1 table of the impl plan.
 *
 * On an `auto` request with met.no wired, NOAA and Open-Meteo run on the
 * dispatch's whole budget. One handoff timer fires `METNO_BUDGET_RESERVE_MS`
 * before the budget ends; if the primary's core forecast has not resolved,
 * met.no starts beside it and the first answer wins.
 *
 * Drives the real `handleGetForecast` (and, for G19, the real
 * `handleGetWeatherSummary`) under `runWithToolBudget(55_000, …, { now })` with
 * fake `setTimeout`, `clearTimeout` and `Date` (G155): the budget clock is
 * derived from the faked `Date`, and each fake spends time with a faked
 * `setTimeout` sleep, so the handler's real handoff timer fires at its instant.
 * The fakes model the HTTP seam (`httpDeadline.ts`) by reading
 * `remainingToolBudgetMs()` when they start. Every case starts the call,
 * advances the clock, then awaits (G133). Helpers are copied from
 * `forecast-noaa-reject-metno.test.ts`, not imported, because that file is a
 * lock.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import type { Mock } from 'vitest';
import * as forecastModule from '../../src/handlers/forecastHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { runWithToolBudget, remainingToolBudgetMs } from '../../src/utils/toolBudget.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type {
  AlertCollectionResponse,
  ForecastPeriod,
  ForecastResponse,
  PointsResponse,
} from '../../src/types/noaa.js';
import type { MetnoDailyAggregate, MetnoDailyForecast } from '../../src/utils/metnoParse.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const BUDGET = 55_000;
/** The handoff offset; read through a namespace import so the file loads on any base. */
const RESERVE = (forecastModule as Record<string, unknown>)['METNO_BUDGET_RESERVE_MS'] as number;
/** The handoff instant on a call that starts with the whole budget. */
const HANDOFF_AT = 47_000;

/** Inside the CONUS routing box, so `auto` routes it to NOAA first; NOAA rejects it. */
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
/** Outside the US boxes: Open-Meteo first. */
const PARIS = { latitude: 48.8566, longitude: 2.3522 };
/** A NOAA-served point. */
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };

const NOAA_REJECT_METNO_FALLBACK_NOTE =
  '*NOAA does not cover this location and Open-Meteo is not responding; showing MET Norway model data instead.*';
const METNO_FALLBACK_NOTE =
  '*Open-Meteo is not responding; showing MET Norway model data instead.*';
const NOAA_SLOW_METNO_FALLBACK_NOTE =
  '*NOAA did not answer in time; showing MET Norway model data instead.*';
const METNO_ATTRIBUTION = '*Forecast data by MET Norway (CC BY 4.0)*';
const NOAA_SLOW_WARN = 'NOAA did not answer in time; fell back to MET Norway';

function alertCollection(): AlertCollectionResponse {
  return { type: 'FeatureCollection', features: [] } as unknown as AlertCollectionResponse;
}

function noaaCoverageRejection(): DataNotFoundError {
  return new DataNotFoundError('NOAA', 'Unable to provide data for requested point');
}

/** What a service maps axios's request-deadline abort to (`openmeteo.ts`, `noaa.ts`). */
function deadlineError(service: 'NOAA' | 'OpenMeteo'): ServiceUnavailableError {
  const cause = Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
  return new ServiceUnavailableError(service, cause);
}

function openMeteoOutage(): ServiceUnavailableError {
  return new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable');
}

function buildOpenMeteoForecastResponse(): OpenMeteoForecastResponse {
  return {
    latitude: 48.86,
    longitude: 2.35,
    generationtime_ms: 0.1,
    utc_offset_seconds: 3600,
    timezone: 'Europe/Paris',
    timezone_abbreviation: 'CET',
    elevation: 35,
    daily: {
      time: ['2026-12-02', '2026-12-03'],
      temperature_2m_max: [48, 47],
      temperature_2m_min: [38, 37],
    },
  };
}

function seattlePoints(): PointsResponse {
  return {
    properties: {
      gridId: 'SEW',
      gridX: 124,
      gridY: 67,
      cwa: 'SEW',
      timeZone: 'America/Los_Angeles',
    },
  } as unknown as PointsResponse;
}

function buildNoaaForecastResponse(): ForecastResponse {
  return {
    properties: {
      units: 'us',
      forecastGenerator: 'test',
      generatedAt: '2026-12-02T00:00:00-08:00',
      updateTime: '2026-12-02T00:00:00-08:00',
      validTimes: '2026-12-02T00:00:00-08:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 50 },
      periods: [
        {
          number: 1,
          name: 'Today',
          startTime: '2026-12-02T06:00:00-08:00',
          endTime: '2026-12-02T18:00:00-08:00',
          isDaytime: true,
          temperature: 45,
          temperatureUnit: 'F',
          temperatureTrend: null,
          probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
          windSpeed: '5 mph',
          windDirection: 'N',
          icon: '',
          shortForecast: 'SENTINEL-NOAA-SUNNY',
          detailedForecast: 'Sunny throughout.',
        } as ForecastPeriod,
      ],
    },
  } as unknown as ForecastResponse;
}

function buildMetnoDay(dayOffset: number): MetnoDailyForecast {
  const date = `2026-12-${String(2 + dayOffset).padStart(2, '0')}`;
  return {
    date,
    startsAt: `${date}T00:00:00.000-05:00`,
    hoursCovered: 24,
    complete: true,
    temperatureMaxC: 7,
    temperatureMinC: 1,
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
    timezone: 'America/Toronto',
    elevationM: 76,
    days,
    completeDayCount: days.length,
    entriesSeen: days.length * 4,
    entriesAggregated: days.length * 4,
    entriesTrimmed: false,
  };
}

// ---------------------------------------------------------------------------
// The clock, the recorder and the fakes
// ---------------------------------------------------------------------------

type AsyncFn = (...args: unknown[]) => Promise<unknown>;
type AsyncMock = Mock<AsyncFn>;

function asyncMock(impl: AsyncFn): AsyncMock {
  return vi.fn<AsyncFn>(impl);
}

function rejecting(message: string): AsyncMock {
  return asyncMock(async () => {
    throw new Error(message);
  });
}

/** Spend fake time; resolves when the faked `setTimeout` fires. */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Longer than the budget, so every loser settles before the case ends. */
const ADVANCE_MS = 60_000;

interface Harness {
  /** Budget-clock ms since the harness was built (derived from the faked `Date`). */
  now: () => number;
  /** The remainder each fake read when it started. */
  seen: {
    noaaPoints: Array<number | undefined>;
    noaaForecast: Array<number | undefined>;
    openMeteo: Array<number | undefined>;
    metno: Array<number | undefined>;
    other: Array<number | undefined>;
  };
  noaa: {
    getPointData: AsyncMock;
    getForecast: AsyncMock;
    getHourlyForecast: AsyncMock;
    getGridpointData: AsyncMock;
    getGridpointDataByCoordinates: AsyncMock;
    getAlerts: AsyncMock;
    getLatestTextProduct: AsyncMock;
  };
  openMeteo: {
    getForecast: AsyncMock;
    getModelComparison: AsyncMock;
    getEnsembleSpread: AsyncMock;
    getNowcast: AsyncMock;
    getSeasonalAnomalies: AsyncMock;
    getSolarDaily: AsyncMock;
    getWeatherDescription: ReturnType<typeof vi.fn>;
  };
  ncei: { isAvailable: ReturnType<typeof vi.fn> };
  metno: { getForecast: AsyncMock };
}

/**
 * Default behaviour is case 1: NOAA rejects the point at 40 s, Open-Meteo hangs
 * until its request deadline (the smaller of 30 s and the remainder), met.no
 * answers in 600 ms unless the budget is spent when it starts. Outside a budget
 * run (case 10) no fake spends time.
 */
function buildHarness(): Harness {
  const base = Date.now();
  const seen: Harness['seen'] = { noaaPoints: [], noaaForecast: [], openMeteo: [], metno: [], other: [] };
  const recordOther = (value: unknown): AsyncMock =>
    asyncMock(async () => {
      seen.other.push(remainingToolBudgetMs());
      throw value;
    });
  return {
    now: () => Date.now() - base,
    seen,
    noaa: {
      getPointData: asyncMock(async () => {
        const r = remainingToolBudgetMs();
        seen.noaaPoints.push(r);
        if (r !== undefined) await sleep(40_000);
        throw noaaCoverageRejection();
      }),
      getForecast: rejecting('not needed for this fixture'),
      getHourlyForecast: rejecting('not needed for this fixture'),
      getGridpointData: rejecting('not needed for this fixture'),
      getGridpointDataByCoordinates: rejecting('not needed for this fixture'),
      getAlerts: asyncMock(async () => alertCollection()),
      getLatestTextProduct: rejecting('not needed for this fixture'),
    },
    openMeteo: {
      getForecast: asyncMock(async () => {
        const r = remainingToolBudgetMs();
        seen.openMeteo.push(r);
        if (r !== undefined) await sleep(Math.min(30_000, r));
        throw deadlineError('OpenMeteo');
      }),
      getModelComparison: recordOther(new Error('comparison not exercised')),
      getEnsembleSpread: recordOther(new Error('spread not exercised')),
      getNowcast: recordOther(new Error('nowcast not exercised')),
      getSeasonalAnomalies: recordOther(new Error('seasonal not exercised')),
      getSolarDaily: recordOther(new Error('solar not exercised')),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
    },
    ncei: { isAvailable: vi.fn().mockReturnValue(false) },
    metno: {
      getForecast: asyncMock(async () => {
        const r = remainingToolBudgetMs();
        seen.metno.push(r);
        // The seam rejects a request that starts with the budget spent.
        if (r === 0) throw new Error('MET Norway forecast request timed out');
        if (r !== undefined) await sleep(600);
        return buildMetnoAggregate();
      }),
    },
  };
}

type ForecastResultShape = { content: Array<{ type: string; text: string }> };

function callForecast(
  h: Harness,
  args: Record<string, unknown>,
  options: { metno?: boolean } = {}
): Promise<ForecastResultShape> {
  const { metno = true } = options;
  return handleGetForecast(
    args,
    h.noaa as unknown as NOAAService,
    h.openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    h.ncei as unknown as NCEIService,
    undefined, // acisService
    undefined, // criticalAlertBanner
    metno ? (h.metno as unknown as MetnoService) : undefined
  );
}

function underBudget<T>(h: Harness, fn: () => Promise<T>): Promise<T> {
  return runWithToolBudget(BUDGET, fn, { now: h.now });
}

interface Settled<T> {
  value?: T;
  error?: unknown;
  /** Budget-clock instant the call settled at. */
  at: number;
}

/** Start, advance, await (G133). Never leaves a rejection unhandled. */
async function drive<T>(h: Harness, start: () => Promise<T>): Promise<Settled<T>> {
  let at = -1;
  const settled = start().then(
    value => {
      at = h.now();
      return { value, at: 0 } as Settled<T>;
    },
    (error: unknown) => {
      at = h.now();
      return { error, at: 0 } as Settled<T>;
    }
  );
  await vi.advanceTimersByTimeAsync(ADVANCE_MS);
  const result = await settled;
  result.at = at;
  return result;
}

async function forecastValue(
  h: Harness,
  args: Record<string, unknown>,
  options: { metno?: boolean } = {}
): Promise<string> {
  const settled = await drive(h, () => underBudget(h, () => callForecast(h, args, options)));
  if (settled.error !== undefined) throw settled.error;
  return textOf(settled.value as ForecastResultShape);
}

async function forecastError(
  h: Harness,
  args: Record<string, unknown>,
  options: { metno?: boolean } = {}
): Promise<Settled<ForecastResultShape>> {
  return drive(h, () => underBudget(h, () => callForecast(h, args, options)));
}

function textOf(result: ForecastResultShape): string {
  return result.content.map(b => b.text).join('\n');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Cases 1-3: met.no is handed the forecast at the reserve point
// ---------------------------------------------------------------------------

describe('forecast cascade — MET Norway starts at the handoff point beside the primary', () => {
  it('case 1: US cascade — NOAA rejects at 40 s, Open-Meteo hangs on the full budget, met.no starts at 47 s', async () => {
    const h = buildHarness();

    const text = await forecastValue(h, { ...TORONTO });

    expect(RESERVE).toBe(BUDGET - HANDOFF_AT);
    expect(h.seen.noaaPoints).toEqual([BUDGET]);
    expect(h.seen.openMeteo).toEqual([15_000]);
    expect(h.seen.metno).toEqual([RESERVE]);
    expect(text).toContain(NOAA_REJECT_METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
  });

  it('case 2: international — Open-Meteo runs on the whole budget, met.no starts at 47 s and wins', async () => {
    const h = buildHarness();
    h.openMeteo.getForecast.mockImplementation(async () => {
      const r = remainingToolBudgetMs();
      h.seen.openMeteo.push(r);
      if (r !== undefined) await sleep(r);
      throw openMeteoOutage();
    });

    const text = await forecastValue(h, { ...PARIS });

    expect(h.seen.openMeteo).toEqual([BUDGET]);
    expect(h.seen.metno).toEqual([RESERVE]);
    expect(text).toContain(METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(h.noaa.getPointData).not.toHaveBeenCalled();
  });

  it('case 3: a backoff pause that straddles 47 s does not delay met.no (DR-4)', async () => {
    const h = buildHarness();
    let pausing = false;
    let metnoStartedDuringPause = false;
    h.openMeteo.getForecast.mockImplementation(async () => {
      h.seen.openMeteo.push(remainingToolBudgetMs());
      await sleep(30_000); // attempt 1: its own 30 s deadline
      await sleep(14_000); // attempt 2: a 503 at 44 s
      pausing = true;
      await sleep(4_000); // a backoff sleep that reads no budget: 44 s → 48 s
      pausing = false;
      await sleep(7_000); // attempt 3 until the budget ends
      throw openMeteoOutage();
    });
    const metnoDefault = h.metno.getForecast.getMockImplementation();
    h.metno.getForecast.mockImplementation(async (...args: unknown[]) => {
      metnoStartedDuringPause = pausing;
      return metnoDefault?.(...args);
    });

    const text = await forecastValue(h, { ...PARIS });

    expect(h.seen.metno).toEqual([RESERVE]);
    expect(metnoStartedDuringPause).toBe(true);
    expect(text).toContain(METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
  });
});

// ---------------------------------------------------------------------------
// Cases 4-5: no met.no step, no timer (locks)
// ---------------------------------------------------------------------------

describe('forecast cascade — no met.no step keeps the full budget (locks)', () => {
  it('case 4: forced source "openmeteo" — the full budget, met.no never called, the Open-Meteo error propagates', async () => {
    const h = buildHarness();

    const { error } = await forecastError(h, { ...PARIS, source: 'openmeteo' });

    expect(h.seen.openMeteo).toEqual([BUDGET]);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as ServiceUnavailableError).service).toBe('OpenMeteo');
  });

  it('case 5a: no metnoService, Paris — Open-Meteo starts with the full budget and its error propagates', async () => {
    const h = buildHarness();

    const { error } = await forecastError(h, { ...PARIS }, { metno: false });

    expect(h.seen.openMeteo).toEqual([BUDGET]);
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
  });

  it('case 5b: no metnoService, Toronto — NOAA and Open-Meteo start with the full remainder', async () => {
    const h = buildHarness();

    const { error } = await forecastError(h, { ...TORONTO }, { metno: false });

    expect(h.seen.noaaPoints).toEqual([BUDGET]);
    expect(h.seen.openMeteo).toEqual([BUDGET - 40_000]);
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Cases 6-8: every attempt runs on the dispatch's budget
// ---------------------------------------------------------------------------

describe('forecast cascade — no attempt is cut short', () => {
  function seattleNoaaRecordsAndRejects(h: Harness): void {
    h.noaa.getPointData.mockImplementation(async () => {
      h.seen.noaaPoints.push(remainingToolBudgetMs());
      throw noaaCoverageRejection();
    });
    h.openMeteo.getForecast.mockResolvedValue(buildOpenMeteoForecastResponse());
  }

  it('case 6a: the NOAA attempt runs on the full budget with met.no wired', async () => {
    const h = buildHarness();
    seattleNoaaRecordsAndRejects(h);

    await forecastValue(h, { ...SEATTLE });

    expect(h.seen.noaaPoints).toEqual([BUDGET]);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
  });

  it('case 6b: source "noaa" — the NOAA attempt keeps the full budget', async () => {
    const h = buildHarness();
    seattleNoaaRecordsAndRejects(h);

    await forecastError(h, { ...SEATTLE, source: 'noaa' });

    expect(h.seen.noaaPoints).toEqual([BUDGET]);
  });

  it('case 7: the solar garnish and the Open-Meteo attempt both start with the full budget', async () => {
    const h = buildHarness();
    h.openMeteo.getForecast.mockImplementation(async () => {
      h.seen.openMeteo.push(remainingToolBudgetMs());
      return buildOpenMeteoForecastResponse();
    });

    await forecastValue(h, { ...PARIS, include_solar: true });

    expect(h.openMeteo.getSolarDaily).toHaveBeenCalledTimes(1);
    expect(h.seen.other).toEqual([BUDGET]);
    expect(h.seen.openMeteo).toEqual([BUDGET]);
  });

  it.each([
    ['granularity "minutely"', { granularity: 'minutely' }, 'getNowcast'],
    ['granularity "seasonal"', { granularity: 'seasonal' }, 'getSeasonalAnomalies'],
    ['compare_models', { compare_models: true }, 'getModelComparison'],
    ['ensemble_spread', { ensemble_spread: true }, 'getEnsembleSpread'],
  ] as const)('case 8: %s keeps the full budget', async (_label, extra, method) => {
    const h = buildHarness();

    await forecastError(h, { ...PARIS, ...extra });

    expect(h.openMeteo[method]).toHaveBeenCalledTimes(1);
    expect(h.seen.other).toEqual([BUDGET]);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Case 9: the summary is a second public path (G19)
// ---------------------------------------------------------------------------

describe('forecast cascade — get_weather_summary (G19)', () => {
  it('case 9: the forecast section is the met.no render, not "## forecast (unavailable)"', async () => {
    const h = buildHarness();

    const settled = await drive(h, () =>
      underBudget(h, () =>
        handleGetWeatherSummary(
          { ...TORONTO, include: ['forecast'] },
          h.noaa as unknown as NOAAService,
          h.openMeteo as unknown as OpenMeteoService,
          h.ncei as unknown as NCEIService,
          {} as unknown as LocationStore,
          {} as unknown as GeocodingService,
          undefined, // meteoAlarmService
          undefined, // geoMetService
          undefined, // nominatimService
          undefined, // googleWeatherService
          undefined, // nationalCapService
          undefined, // jmaService
          undefined, // criticalAlertBanner
          h.metno as unknown as MetnoService
        )
      )
    );
    expect(settled.error).toBeUndefined();
    const text = textOf(settled.value as ForecastResultShape);

    expect(h.seen.metno).toEqual([RESERVE]);
    expect(text).toContain(NOAA_REJECT_METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(text).not.toContain('## forecast (unavailable)');
  });
});

// ---------------------------------------------------------------------------
// Case 10: outside a run no timer is armed
// ---------------------------------------------------------------------------

describe('forecast cascade — outside a budget run', () => {
  it('case 10: every fake sees no budget and met.no still serves (the early path)', async () => {
    const h = buildHarness();

    const settled = await drive(h, () => callForecast(h, { ...TORONTO }));
    expect(settled.error).toBeUndefined();
    const text = textOf(settled.value as ForecastResultShape);

    expect(h.seen.noaaPoints).toEqual([undefined]);
    expect(h.seen.openMeteo).toEqual([undefined]);
    expect(h.seen.metno).toEqual([undefined]);
    expect(text).toContain(NOAA_REJECT_METNO_FALLBACK_NOTE);
  });
});

// ---------------------------------------------------------------------------
// Cases 11-12: a slow NOAA forecast and the handoff
// ---------------------------------------------------------------------------

describe('forecast cascade — a slow NOAA forecast', () => {
  /**
   * `/points` answers after `pointsMs`; the forecast request then takes
   * `forecastMs` and either answers (`noaaError` absent) or rejects with
   * `noaaError`. A request that needs longer than its seam deadline (the
   * smaller of 30 s and the remainder it started with) rejects at that
   * deadline with a request-deadline error instead.
   */
  function slowNoaa(
    h: Harness,
    pointsMs: number,
    forecastMs: number,
    noaaError?: ServiceUnavailableError
  ): ServiceUnavailableError {
    const deadline = deadlineError('NOAA');
    h.noaa.getPointData.mockImplementation(async () => {
      h.seen.noaaPoints.push(remainingToolBudgetMs());
      await sleep(pointsMs);
      return seattlePoints();
    });
    h.noaa.getForecast.mockImplementation(async () => {
      const r = remainingToolBudgetMs();
      h.seen.noaaForecast.push(r);
      const limit = Math.min(30_000, r ?? 30_000);
      if (forecastMs > limit) {
        await sleep(limit);
        throw deadline;
      }
      await sleep(forecastMs);
      if (noaaError) throw noaaError;
      return buildNoaaForecastResponse();
    });
    return noaaError ?? deadline;
  }

  it('case 11a: cold /points 25 s + a grid request still loading at 47 s → met.no serves with the slow-NOAA note', async () => {
    const h = buildHarness();
    slowNoaa(h, 25_000, 60_000);
    const warnSpy = vi.spyOn(logger, 'warn');

    const text = await forecastValue(h, { ...SEATTLE });

    expect(h.seen.noaaForecast).toEqual([30_000]);
    expect(h.seen.metno).toEqual([RESERVE]);
    expect(h.openMeteo.getForecast).not.toHaveBeenCalled();
    expect(text.startsWith('# Weather Forecast')).toBe(true);
    expect(text.indexOf(NOAA_SLOW_METNO_FALLBACK_NOTE)).toBe(text.indexOf('\n') + 2);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(text).not.toContain('does not cover');

    const calls = warnSpy.mock.calls as Array<[string, Record<string, unknown> | undefined]>;
    const slow = calls.filter(([message]) => message === NOAA_SLOW_WARN);
    expect(slow).toHaveLength(1);
    expect(slow[0]?.[1]).toEqual({ lat: 47.61, lon: -122.33, fallback: true, handoff: true });
    expect(calls.filter(([message]) => message.includes('fell back to MET Norway'))).toHaveLength(1);
  });

  it('case 11b: met.no fails too → the NOAA error propagates at the NOAA request deadline', async () => {
    const h = buildHarness();
    const noaaError = slowNoaa(h, 25_000, 60_000);
    h.metno.getForecast.mockImplementation(async () => {
      h.seen.metno.push(remainingToolBudgetMs());
      throw new Error('MET Norway forecast is not available');
    });

    const { error, at } = await forecastError(h, { ...SEATTLE });

    expect(h.seen.metno).toEqual([RESERVE]);
    expect(error).toBe(noaaError);
    expect(at).toBe(BUDGET);
  });

  it('case 12: an early NOAA timeout propagates; met.no never called', async () => {
    const h = buildHarness();
    const noaaError = new ServiceUnavailableError(
      'NOAA',
      Object.assign(new Error('timeout of 5000ms exceeded'), { code: 'ECONNABORTED' })
    );
    slowNoaa(h, 0, 5_000, noaaError);

    const { error, at } = await forecastError(h, { ...SEATTLE });

    expect(error).toBe(noaaError);
    expect(at).toBe(5_000);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
    expect(h.openMeteo.getForecast).not.toHaveBeenCalled();
  });

  it('case 12e: a NOAA forecast that answers at 50 s is served when met.no fails (DR-1; red on the reserve)', async () => {
    const h = buildHarness();
    slowNoaa(h, 25_000, 25_000);
    h.metno.getForecast.mockImplementation(async () => {
      h.seen.metno.push(remainingToolBudgetMs());
      throw new Error('MET Norway forecast is not available');
    });
    const warnSpy = vi.spyOn(logger, 'warn');

    const settled = await forecastError(h, { ...SEATTLE });

    expect(settled.error).toBeUndefined();
    const text = textOf(settled.value as ForecastResultShape);
    expect(settled.at).toBe(50_000);
    expect(h.seen.noaaForecast).toEqual([30_000]);
    expect(text).toContain('SENTINEL-NOAA-SUNNY');
    expect(text).not.toContain('MET Norway');
    const calls = warnSpy.mock.calls as Array<[string, Record<string, unknown> | undefined]>;
    expect(calls.filter(([message]) => message.includes('fell back to MET Norway'))).toHaveLength(0);
  });

  it('case 12d: a NOAA 503 at 47.2 s, while met.no is in flight → met.no serves with the slow-NOAA note (design §2 widening)', async () => {
    const h = buildHarness();
    const cause = Object.assign(new Error('Request failed with status code 503'), { code: 'ERR_BAD_RESPONSE' });
    const noaaError = slowNoaa(h, 25_000, 22_200, new ServiceUnavailableError('NOAA', cause));

    const settled = await forecastError(h, { ...SEATTLE });

    expect(settled.error).toBeUndefined();
    const text = textOf(settled.value as ForecastResultShape);
    expect(noaaError.causeCode).not.toBe('ECONNABORTED');
    expect(h.seen.noaaForecast).toEqual([30_000]);
    expect(h.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(settled.at).toBe(HANDOFF_AT + 600);
    expect(text.indexOf(NOAA_SLOW_METNO_FALLBACK_NOTE)).toBe(text.indexOf('\n') + 2);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(h.openMeteo.getForecast).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The shared /points request with include_discussion runs on the full budget
// ---------------------------------------------------------------------------

describe('forecast cascade — include_discussion', () => {
  it('Toronto with include_discussion: the shared /points request has the full budget, met.no starts at 47 s', async () => {
    const h = buildHarness();

    const text = await forecastValue(h, { ...TORONTO, include_discussion: true });

    expect(h.noaa.getPointData).toHaveBeenCalledTimes(1);
    expect(h.seen.noaaPoints).toEqual([BUDGET]);
    expect(h.seen.openMeteo).toEqual([15_000]);
    expect(h.seen.metno).toEqual([RESERVE]);
    expect(text).toContain(NOAA_REJECT_METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(text).toContain('Forecast discussion');
  });
});
