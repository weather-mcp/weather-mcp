/**
 * The forecast cascade keeps the tool budget's last slice for MET Norway (T2 of
 * .devdocs/plan-forecast-cascade-budget-reserve-impl.md).
 *
 * On an `auto` request with met.no wired, the NOAA attempt and the Open-Meteo
 * attempt each run under `runWithToolBudgetReserve(METNO_BUDGET_RESERVE_MS, …)`,
 * so met.no starts with the reserve left. A NOAA forecast the reserve cuts is
 * answered by met.no with its own note (triage codex-R2).
 *
 * Drives the real `handleGetForecast` (and, for G19, the real
 * `handleGetWeatherSummary`) under `runWithToolBudget(55_000, …, { now })` with a
 * hand-moved clock. No fake timers (G155 does not apply). The fakes model the
 * HTTP seam (`httpDeadline.ts`) by reading `remainingToolBudgetMs()` and spending
 * clock time. Helpers are copied from `forecast-noaa-reject-metno.test.ts`, not
 * imported, because that file is a lock.
 *
 * Base-runnable: only symbols that exist on `main` are imported by name. The new
 * constant is read through a namespace import, so on `main` this file loads and
 * fails by assertion, not by a link error.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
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
import type { AlertCollectionResponse, PointsResponse } from '../../src/types/noaa.js';
import type { MetnoDailyAggregate, MetnoDailyForecast } from '../../src/utils/metnoParse.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const BUDGET = 55_000;
/** `undefined` on `main`, so every arithmetic assertion on it fails there. */
const RESERVE = (forecastModule as Record<string, unknown>)['METNO_BUDGET_RESERVE_MS'] as number;
/** Slack on the reserve-cut test (triage codex-DR-2); `undefined` before that fix. */
const SLACK = (forecastModule as Record<string, unknown>)['METNO_RESERVE_CUT_SLACK_MS'] as number;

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

interface Harness {
  clock: { t: number };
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
 * answers in 600 ms unless the budget is spent when it starts.
 */
function buildHarness(): Harness {
  const clock = { t: 0 };
  const seen: Harness['seen'] = { noaaPoints: [], noaaForecast: [], openMeteo: [], metno: [], other: [] };
  const recordOther = (value: unknown): AsyncMock =>
    asyncMock(async () => {
      seen.other.push(remainingToolBudgetMs());
      throw value;
    });
  return {
    clock,
    now: () => clock.t,
    seen,
    noaa: {
      getPointData: asyncMock(async () => {
        seen.noaaPoints.push(remainingToolBudgetMs());
        clock.t += 40_000;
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
        if (r !== undefined) clock.t += Math.min(30_000, r);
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
        if (r !== undefined) clock.t += 600;
        return buildMetnoAggregate();
      }),
    },
  };
}

function callForecast(
  h: Harness,
  args: Record<string, unknown>,
  options: { metno?: boolean } = {}
): Promise<{ content: Array<{ type: string; text: string }> }> {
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

function forecastUnderBudget(
  h: Harness,
  args: Record<string, unknown>,
  options: { metno?: boolean } = {}
): Promise<{ content: Array<{ type: string; text: string }> }> {
  return underBudget(h, () => callForecast(h, args, options));
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Cases 1-3: met.no starts with the reserve
// ---------------------------------------------------------------------------

describe('forecast cascade — MET Norway keeps the last slice of the budget', () => {
  it('case 1: US cascade — NOAA rejects at 40 s, Open-Meteo hangs, met.no starts with the reserve', async () => {
    const h = buildHarness();

    const text = textOf(await forecastUnderBudget(h, { ...TORONTO }));

    expect(RESERVE).toBeGreaterThan(0);
    expect(h.seen.noaaPoints).toEqual([BUDGET - RESERVE]);
    expect(h.seen.openMeteo).toEqual([15_000 - RESERVE]);
    expect(h.seen.metno).toEqual([RESERVE]);
    expect(text).toContain(NOAA_REJECT_METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
  });

  it('case 2: international — Open-Meteo spends its whole remainder, met.no starts with the reserve', async () => {
    const h = buildHarness();
    h.openMeteo.getForecast.mockImplementation(async () => {
      const r = remainingToolBudgetMs();
      h.seen.openMeteo.push(r);
      if (r !== undefined) h.clock.t += r;
      throw openMeteoOutage();
    });

    const text = textOf(await forecastUnderBudget(h, { ...PARIS }));

    expect(h.seen.openMeteo).toEqual([BUDGET - RESERVE]);
    expect(h.seen.metno).toEqual([RESERVE]);
    expect(text).toContain(METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(h.noaa.getPointData).not.toHaveBeenCalled();
  });

  it('case 3: a 4 s backoff tail past the nested deadline still leaves met.no time', async () => {
    const h = buildHarness();
    h.openMeteo.getForecast.mockImplementation(async () => {
      const r = remainingToolBudgetMs();
      h.seen.openMeteo.push(r);
      if (r !== undefined) h.clock.t += r + 4_000;
      throw openMeteoOutage();
    });

    const text = textOf(await forecastUnderBudget(h, { ...PARIS }));

    expect(h.seen.metno).toEqual([RESERVE - 4_000]);
    expect(RESERVE - 4_000).toBeGreaterThan(0);
    expect(text).toContain(METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
  });
});

// ---------------------------------------------------------------------------
// Cases 4-5: no met.no step, no reserve (locks)
// ---------------------------------------------------------------------------

describe('forecast cascade — no met.no step keeps the full budget (locks)', () => {
  it('case 4: forced source "openmeteo" — the full budget, met.no never called, the Open-Meteo error propagates', async () => {
    const h = buildHarness();

    const error: unknown = await forecastUnderBudget(h, { ...PARIS, source: 'openmeteo' }).catch((e: unknown) => e);

    expect(h.seen.openMeteo).toEqual([BUDGET]);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as ServiceUnavailableError).service).toBe('OpenMeteo');
  });

  it('case 5a: no metnoService, Paris — Open-Meteo starts with the full budget and its error propagates', async () => {
    const h = buildHarness();

    const error: unknown = await forecastUnderBudget(h, { ...PARIS }, { metno: false }).catch((e: unknown) => e);

    expect(h.seen.openMeteo).toEqual([BUDGET]);
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
  });

  it('case 5b: no metnoService, Toronto — NOAA and Open-Meteo start with the full remainder', async () => {
    const h = buildHarness();

    const error: unknown = await forecastUnderBudget(h, { ...TORONTO }, { metno: false }).catch((e: unknown) => e);

    expect(h.seen.noaaPoints).toEqual([BUDGET]);
    expect(h.seen.openMeteo).toEqual([BUDGET - 40_000]);
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Cases 6-8: which steps run under the reserve
// ---------------------------------------------------------------------------

describe('forecast cascade — the reserve covers the cascade attempts only', () => {
  function seattleNoaaRecordsAndRejects(h: Harness): void {
    h.noaa.getPointData.mockImplementation(async () => {
      h.seen.noaaPoints.push(remainingToolBudgetMs());
      throw noaaCoverageRejection();
    });
    h.openMeteo.getForecast.mockResolvedValue(buildOpenMeteoForecastResponse());
  }

  it('case 6a: the NOAA attempt runs under the reserve with met.no wired', async () => {
    const h = buildHarness();
    seattleNoaaRecordsAndRejects(h);

    await forecastUnderBudget(h, { ...SEATTLE });

    expect(h.seen.noaaPoints).toEqual([BUDGET - RESERVE]);
  });

  it('case 6b: source "noaa" — the NOAA attempt keeps the full budget', async () => {
    const h = buildHarness();
    seattleNoaaRecordsAndRejects(h);

    await forecastUnderBudget(h, { ...SEATTLE, source: 'noaa' }).catch(() => undefined);

    expect(h.seen.noaaPoints).toEqual([BUDGET]);
  });

  it('case 7: the solar garnish starts outside the reserve; the Open-Meteo attempt inside it', async () => {
    const h = buildHarness();
    h.openMeteo.getForecast.mockImplementation(async () => {
      h.seen.openMeteo.push(remainingToolBudgetMs());
      return buildOpenMeteoForecastResponse();
    });

    await forecastUnderBudget(h, { ...PARIS, include_solar: true });

    expect(h.openMeteo.getSolarDaily).toHaveBeenCalledTimes(1);
    expect(h.seen.other).toEqual([BUDGET]);
    expect(h.seen.openMeteo).toEqual([BUDGET - RESERVE]);
  });

  it.each([
    ['granularity "minutely"', { granularity: 'minutely' }, 'getNowcast'],
    ['granularity "seasonal"', { granularity: 'seasonal' }, 'getSeasonalAnomalies'],
    ['compare_models', { compare_models: true }, 'getModelComparison'],
    ['ensemble_spread', { ensemble_spread: true }, 'getEnsembleSpread'],
  ] as const)('case 8: %s keeps the full budget', async (_label, extra, method) => {
    const h = buildHarness();

    await forecastUnderBudget(h, { ...PARIS, ...extra }).catch(() => undefined);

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

    const result = await underBudget(h, () =>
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
    );
    const text = textOf(result);

    expect(h.seen.metno).toEqual([RESERVE]);
    expect(text).toContain(NOAA_REJECT_METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(text).not.toContain('## forecast (unavailable)');
  });
});

// ---------------------------------------------------------------------------
// Case 10: outside a run the reserve is a no-op
// ---------------------------------------------------------------------------

describe('forecast cascade — outside a budget run', () => {
  it('case 10: every fake sees no budget and met.no still serves', async () => {
    const h = buildHarness();

    const text = textOf(await callForecast(h, { ...TORONTO }));

    expect(h.seen.noaaPoints).toEqual([undefined]);
    expect(h.seen.openMeteo).toEqual([undefined]);
    expect(h.seen.metno).toEqual([undefined]);
    expect(text).toContain(NOAA_REJECT_METNO_FALLBACK_NOTE);
  });
});

// ---------------------------------------------------------------------------
// Cases 11-12: a NOAA forecast the reserve cuts (triage codex-R2)
// ---------------------------------------------------------------------------

describe('forecast cascade — a NOAA forecast cut by the reserve', () => {
  function slowNoaa(
    h: Harness,
    pointsMs: number,
    forecastMs: (r: number | undefined) => number,
    noaaError: ServiceUnavailableError = deadlineError('NOAA')
  ): ServiceUnavailableError {
    h.noaa.getPointData.mockImplementation(async () => {
      h.seen.noaaPoints.push(remainingToolBudgetMs());
      h.clock.t += pointsMs;
      return seattlePoints();
    });
    h.noaa.getForecast.mockImplementation(async () => {
      const r = remainingToolBudgetMs();
      h.seen.noaaForecast.push(r);
      h.clock.t += forecastMs(r);
      throw noaaError;
    });
    return noaaError;
  }

  it('case 11a: cold /points 25 s + grid cut at the reserve → met.no serves with the slow-NOAA note', async () => {
    const h = buildHarness();
    slowNoaa(h, 25_000, r => r ?? 0);
    const warnSpy = vi.spyOn(logger, 'warn');

    const text = textOf(await forecastUnderBudget(h, { ...SEATTLE }));

    expect(h.seen.noaaForecast).toEqual([BUDGET - RESERVE - 25_000]);
    expect(h.seen.metno).toEqual([RESERVE]);
    expect(h.openMeteo.getForecast).not.toHaveBeenCalled();
    expect(text.startsWith('# Weather Forecast')).toBe(true);
    expect(text.indexOf(NOAA_SLOW_METNO_FALLBACK_NOTE)).toBe(text.indexOf('\n') + 2);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(text).not.toContain('does not cover');

    const calls = warnSpy.mock.calls as Array<[string, Record<string, unknown> | undefined]>;
    const slow = calls.filter(([message]) => message === NOAA_SLOW_WARN);
    expect(slow).toHaveLength(1);
    expect(slow[0]?.[1]).toEqual({ lat: 47.61, lon: -122.33, fallback: true });
  });

  it('case 11b: met.no fails too → the NOAA error propagates unchanged', async () => {
    const h = buildHarness();
    const noaaError = slowNoaa(h, 25_000, r => r ?? 0);
    h.metno.getForecast.mockImplementation(async () => {
      h.seen.metno.push(remainingToolBudgetMs());
      throw new Error('MET Norway forecast is not available');
    });

    const error: unknown = await forecastUnderBudget(h, { ...SEATTLE }).catch((e: unknown) => e);

    expect(h.seen.metno).toEqual([RESERVE]);
    expect(error).toBe(noaaError);
  });

  it('case 12: an early NOAA timeout (remainder far above the reserve) propagates; met.no never called', async () => {
    const h = buildHarness();
    const noaaError = slowNoaa(h, 0, () => 5_000);

    const error: unknown = await forecastUnderBudget(h, { ...SEATTLE }).catch((e: unknown) => e);

    expect(error).toBe(noaaError);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
    expect(h.openMeteo.getForecast).not.toHaveBeenCalled();
  });

  it('case 12b: a deadline timer that fires 0.5 ms early (remainder = reserve + 0.5 ms) → met.no serves (codex-DR-2)', async () => {
    const h = buildHarness();
    slowNoaa(h, 25_000, r => (r ?? 0) - 0.5);
    let atCatch: number | undefined;
    h.metno.getForecast.mockImplementation(async () => {
      atCatch = remainingToolBudgetMs();
      h.seen.metno.push(atCatch);
      return buildMetnoAggregate();
    });

    const text = textOf(await forecastUnderBudget(h, { ...SEATTLE }));

    expect(atCatch).toBe(RESERVE + 0.5);
    expect(h.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(text).toContain(NOAA_SLOW_METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
  });

  it('case 12c: a deadline abort with reserve + slack + 1 ms left is an early timeout → the NOAA error propagates (codex-DR-2)', async () => {
    const h = buildHarness();
    expect(SLACK).toBeGreaterThan(0);
    const noaaError = slowNoaa(h, 25_000, r => (r ?? 0) - SLACK - 1);

    const error: unknown = await forecastUnderBudget(h, { ...SEATTLE }).catch((e: unknown) => e);

    expect(h.seen.noaaForecast).toEqual([BUDGET - RESERVE - 25_000]);
    expect(error).toBe(noaaError);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
    expect(h.openMeteo.getForecast).not.toHaveBeenCalled();
  });

  it('case 12d: a late NOAA 503 (not a deadline) at the reserve point propagates; met.no never called (codex-DR-3)', async () => {
    const h = buildHarness();
    const cause = Object.assign(new Error('Request failed with status code 503'), { code: 'ERR_BAD_RESPONSE' });
    const noaaError = slowNoaa(h, 25_000, r => r ?? 0, new ServiceUnavailableError('NOAA', cause));

    const error: unknown = await forecastUnderBudget(h, { ...SEATTLE }).catch((e: unknown) => e);

    expect(h.seen.noaaForecast).toEqual([BUDGET - RESERVE - 25_000]);
    expect((error as ServiceUnavailableError).causeCode).not.toBe('ECONNABORTED');
    expect(error).toBe(noaaError);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
    expect(h.openMeteo.getForecast).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// R1: the shared /points request with include_discussion runs under the reserve
// ---------------------------------------------------------------------------

describe('forecast cascade — include_discussion (triage codex-R1)', () => {
  it('Toronto with include_discussion: the shared /points request runs under the reserve, met.no keeps the slice', async () => {
    const h = buildHarness();

    const text = textOf(await forecastUnderBudget(h, { ...TORONTO, include_discussion: true }));

    expect(h.noaa.getPointData).toHaveBeenCalledTimes(1);
    expect(h.seen.noaaPoints).toEqual([BUDGET - RESERVE]);
    expect(h.seen.openMeteo).toEqual([15_000 - RESERVE]);
    expect(h.seen.metno).toEqual([RESERVE]);
    expect(text).toContain(NOAA_REJECT_METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(text).toContain('Forecast discussion');
  });
});
