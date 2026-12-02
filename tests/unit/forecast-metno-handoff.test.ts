/**
 * The outcome rule of the MET Norway handoff (T2 of
 * .devdocs/plan-forecast-metno-hedged-handoff-impl.md; design §2 of
 * .devdocs/plan-forecast-metno-hedged-handoff.md).
 *
 * On an `auto` forecast inside a tool budget with met.no wired, one timer fires
 * `METNO_BUDGET_RESERVE_MS` before the budget ends. If the primary's core
 * forecast has not resolved by then, met.no starts beside the primary and the
 * first answer wins, by this rule:
 *
 * 1. The primary resolves first: it is served; a pending met.no is ignored.
 * 2. A timer-started met.no answers while the core is pending: met.no is served.
 * 3. The primary rejects after a timer start: met.no's answer, or the primary's error.
 * 4. A timer-started met.no fails: the primary decides.
 * 5. The core resolved before met.no answered: the primary is served.
 *
 * This file pins that rule through the real `handleGetForecast` (and
 * `handleGetWeatherSummary` for G19). `forecast-cascade-budget.test.ts` is the
 * routing lock and is not imported: its harness shape is copied (G155, G133):
 * fake `setTimeout`, `clearTimeout` and `Date`, the budget clock derived from
 * the faked `Date`, every fake spends time with a faked `setTimeout` sleep and
 * records the remainder it started with, and every case starts the call,
 * advances the clock, then awaits.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import type { Mock } from 'vitest';
import { handleGetForecast, METNO_BUDGET_RESERVE_MS } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { DISCUSSION_OFFICE_UNAVAILABLE_LINE } from '../../src/handlers/forecastDiscussion.js';
import { runWithToolBudget, remainingToolBudgetMs } from '../../src/utils/toolBudget.js';
import { markNoaaProductFailure } from '../../src/utils/noaaProductFailure.js';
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
import { DataNotFoundError, InvalidLocationError, ServiceUnavailableError } from '../../src/errors/ApiError.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const BUDGET = 55_000;
const RESERVE = 8_000;
/** The handoff instant on a call that starts with the whole budget. */
const HANDOFF_AT = BUDGET - RESERVE;
/** met.no's default answer time in the harness. */
const METNO_MS = 600;

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
const PARIS = { latitude: 48.8566, longitude: 2.3522 };

const NOAA_SLOW_METNO_FALLBACK_NOTE =
  '*NOAA did not answer in time; showing MET Norway model data instead.*';
const NOAA_REJECT_METNO_FALLBACK_NOTE =
  '*NOAA does not cover this location and Open-Meteo is not responding; showing MET Norway model data instead.*';
const NOAA_PRODUCT_FAILURE_METNO_NOTE =
  '*NOAA could not provide its forecast for this location and Open-Meteo is not responding; showing MET Norway model data instead.*';
const METNO_FALLBACK_NOTE =
  '*Open-Meteo is not responding; showing MET Norway model data instead.*';
const METNO_ATTRIBUTION = '*Forecast data by MET Norway (CC BY 4.0)*';
const NOAA_SLOW_WARN = 'NOAA did not answer in time; fell back to MET Norway';
const OPENMETEO_SLOW_WARN = 'Open-Meteo did not answer in time; fell back to MET Norway';
const NOAA_REJECT_WARN = 'NOAA rejected auto-routed location; falling back to Open-Meteo';
const EARLY_WARN = 'Open-Meteo failed transiently; fell back to MET Norway';
const NOAA_SENTINEL = 'SENTINEL-NOAA-SUNNY';

function alertCollection(): AlertCollectionResponse {
  return { type: 'FeatureCollection', features: [] } as unknown as AlertCollectionResponse;
}

function noaaCoverageRejection(): DataNotFoundError {
  return new DataNotFoundError('NOAA', 'Unable to provide data for requested point');
}

function deadlineError(service: 'NOAA' | 'OpenMeteo'): ServiceUnavailableError {
  const cause = Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
  return new ServiceUnavailableError(service, cause);
}

function openMeteoOutage(): ServiceUnavailableError {
  return new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable');
}

function noaa503(): ServiceUnavailableError {
  const cause = Object.assign(new Error('Request failed with status code 503'), { code: 'ERR_BAD_RESPONSE' });
  return new ServiceUnavailableError('NOAA', cause);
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
          shortForecast: NOAA_SENTINEL,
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

/** A request that never answers and arms no timer. */
function hang(): Promise<never> {
  return new Promise<never>(() => undefined);
}

/** Longer than the budget, so every loser settles before the case ends. */
const ADVANCE_MS = 60_000;

interface Harness {
  now: () => number;
  seen: {
    noaaPoints: Array<number | undefined>;
    noaaForecast: Array<number | undefined>;
    openMeteo: Array<number | undefined>;
    metno: Array<number | undefined>;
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
 * Every fake starts as "not needed": a case sets the ones it drives. met.no
 * answers in 600 ms unless the budget is spent when it starts.
 */
function buildHarness(): Harness {
  const base = Date.now();
  const seen: Harness['seen'] = { noaaPoints: [], noaaForecast: [], openMeteo: [], metno: [] };
  return {
    now: () => Date.now() - base,
    seen,
    noaa: {
      getPointData: rejecting('not needed for this fixture'),
      getForecast: rejecting('not needed for this fixture'),
      getHourlyForecast: rejecting('not needed for this fixture'),
      getGridpointData: rejecting('not needed for this fixture'),
      getGridpointDataByCoordinates: rejecting('not needed for this fixture'),
      getAlerts: asyncMock(async () => alertCollection()),
      getLatestTextProduct: rejecting('not needed for this fixture'),
    },
    openMeteo: {
      getForecast: rejecting('not needed for this fixture'),
      getModelComparison: rejecting('comparison not exercised'),
      getEnsembleSpread: rejecting('spread not exercised'),
      getNowcast: rejecting('nowcast not exercised'),
      getSeasonalAnomalies: rejecting('seasonal not exercised'),
      getSolarDaily: rejecting('solar not exercised'),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
    },
    ncei: { isAvailable: vi.fn().mockReturnValue(false) },
    metno: {
      getForecast: asyncMock(async () => {
        const r = remainingToolBudgetMs();
        seen.metno.push(r);
        if (r === 0) throw new Error('MET Norway forecast request timed out');
        if (r !== undefined) await sleep(METNO_MS);
        return buildMetnoAggregate();
      }),
    },
  };
}

/** NOAA `/points` answers after `ms` with the Seattle grid. */
function noaaPointsAfter(h: Harness, ms: number): void {
  h.noaa.getPointData.mockImplementation(async () => {
    h.seen.noaaPoints.push(remainingToolBudgetMs());
    await sleep(ms);
    return seattlePoints();
  });
}

/** NOAA `/points` rejects the point as uncovered after `ms` (the Toronto case). */
function noaaPointsRejectAfter(h: Harness, ms: number): void {
  h.noaa.getPointData.mockImplementation(async () => {
    h.seen.noaaPoints.push(remainingToolBudgetMs());
    await sleep(ms);
    throw noaaCoverageRejection();
  });
}

/** NOAA's forecast request answers (or rejects with `error`) after `ms`. */
function noaaForecastAfter(h: Harness, ms: number, error?: Error): void {
  h.noaa.getForecast.mockImplementation(async () => {
    h.seen.noaaForecast.push(remainingToolBudgetMs());
    await sleep(ms);
    if (error) throw error;
    return buildNoaaForecastResponse();
  });
}

/** NOAA's forecast request never answers inside the budget: it rejects at the budget's end. */
function noaaForecastStalls(h: Harness): void {
  h.noaa.getForecast.mockImplementation(async () => {
    const r = remainingToolBudgetMs() ?? 0;
    h.seen.noaaForecast.push(r);
    await sleep(r);
    throw deadlineError('NOAA');
  });
}

/** The gridpoint garnish the NOAA render awaits after the core: answers (rejects) after `ms`. */
function noaaGridpointAfter(h: Harness, ms: number): void {
  h.noaa.getGridpointData.mockImplementation(async () => {
    await sleep(ms);
    throw new Error('gridpoint not needed for this fixture');
  });
}

/** Open-Meteo answers after `ms`. */
function openMeteoAnswersAfter(h: Harness, ms: number): void {
  h.openMeteo.getForecast.mockImplementation(async () => {
    h.seen.openMeteo.push(remainingToolBudgetMs());
    await sleep(ms);
    return buildOpenMeteoForecastResponse();
  });
}

/** Open-Meteo runs on whatever budget is left and fails with an outage at its end. */
function openMeteoStalls(h: Harness): void {
  h.openMeteo.getForecast.mockImplementation(async () => {
    const r = remainingToolBudgetMs() ?? 0;
    h.seen.openMeteo.push(r);
    await sleep(r);
    throw openMeteoOutage();
  });
}

/** Open-Meteo fails with an outage after `ms`. */
function openMeteoFailsAfter(h: Harness, ms: number): void {
  h.openMeteo.getForecast.mockImplementation(async () => {
    h.seen.openMeteo.push(remainingToolBudgetMs());
    await sleep(ms);
    throw openMeteoOutage();
  });
}

/** met.no answers after `ms`. */
function metnoAnswersAfter(h: Harness, ms: number): void {
  h.metno.getForecast.mockImplementation(async () => {
    h.seen.metno.push(remainingToolBudgetMs());
    await sleep(ms);
    return buildMetnoAggregate();
  });
}

/** met.no rejects after `ms`. */
function metnoFailsAfter(h: Harness, ms: number): void {
  h.metno.getForecast.mockImplementation(async () => {
    h.seen.metno.push(remainingToolBudgetMs());
    await sleep(ms);
    throw new Error('MET Norway forecast is not available');
  });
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

function forecast(
  h: Harness,
  args: Record<string, unknown>,
  options: { metno?: boolean } = {}
): Promise<Settled<ForecastResultShape>> {
  return drive(h, () => underBudget(h, () => callForecast(h, args, options)));
}

function textOf(settled: Settled<ForecastResultShape>): string {
  if (settled.error !== undefined) throw settled.error;
  return (settled.value as ForecastResultShape).content.map(b => b.text).join('\n');
}

/** G96: the note is the line directly under the heading, not a word somewhere in the text. */
function expectNoteUnderHeading(text: string, note: string): void {
  expect(text.startsWith('# Weather Forecast')).toBe(true);
  expect(text.indexOf(note)).toBe(text.indexOf('\n') + 2);
}

type WarnCall = [string, Record<string, unknown> | undefined];

function warnsWith(spy: { mock: { calls: unknown[][] } }, fragment: string): WarnCall[] {
  return (spy.mock.calls as WarnCall[]).filter(([message]) => message.includes(fragment));
}

/** Let real I/O callbacks (and Node's unhandled-rejection pass) run. */
function realTurn(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => {
  unhandled.push(reason);
};

beforeEach(() => {
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await realTurn();
  process.off('unhandledRejection', onUnhandled);
  expect(unhandled).toEqual([]);
});

// ---------------------------------------------------------------------------
// Case 1: the primary resolves first (rule 1)
// ---------------------------------------------------------------------------

describe('handoff outcome — the primary resolves after the handoff point', () => {
  it('case 1: Open-Meteo answers at 50 s while met.no fails → the Open-Meteo forecast, no met.no note, no warn (DR-1)', async () => {
    const h = buildHarness();
    openMeteoAnswersAfter(h, 50_000);
    metnoFailsAfter(h, 300);
    const warnSpy = vi.spyOn(logger, 'warn');

    const settled = await forecast(h, { ...PARIS });
    const text = textOf(settled);

    expect(settled.at).toBe(50_000);
    expect(h.seen.metno).toEqual([RESERVE]);
    expect(text.startsWith('# Weather Forecast')).toBe(true);
    expect(text).toContain('**Timezone:** Europe/Paris');
    expect(text).not.toContain('MET Norway');
    expect(warnsWith(warnSpy, 'fell back to MET Norway')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Cases 2-5: met.no is served, with the note of the stage the chain reached
// ---------------------------------------------------------------------------

describe('handoff outcome — a timer-started met.no is served', () => {
  it('case 2: NOAA core pending → met.no starts at [8 000] and serves under the slow-NOAA note; one exact warn', async () => {
    const h = buildHarness();
    noaaPointsAfter(h, 20_000);
    noaaForecastStalls(h);
    const warnSpy = vi.spyOn(logger, 'warn');

    const settled = await forecast(h, { ...SEATTLE });
    const text = textOf(settled);

    expect(h.seen.metno).toEqual([RESERVE]);
    expect(settled.at).toBe(HANDOFF_AT + METNO_MS);
    expectNoteUnderHeading(text, NOAA_SLOW_METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(text).not.toContain(NOAA_SENTINEL);
    const slow = warnsWith(warnSpy, 'fell back to MET Norway');
    expect(slow).toHaveLength(1);
    expect(slow[0]?.[0]).toBe(NOAA_SLOW_WARN);
    expect(slow[0]?.[1]).toEqual({ lat: 47.61, lon: -122.33, fallback: true, handoff: true });
  });

  it('case 3: Toronto — NOAA rejects at 10 s, Open-Meteo pending past 47 s → met.no under the reject note; each warn once', async () => {
    const h = buildHarness();
    noaaPointsRejectAfter(h, 10_000);
    openMeteoStalls(h);
    const warnSpy = vi.spyOn(logger, 'warn');

    const settled = await forecast(h, { ...TORONTO });
    const text = textOf(settled);

    expect(h.seen.noaaPoints).toEqual([BUDGET]);
    expect(h.seen.openMeteo).toEqual([BUDGET - 10_000]);
    expect(h.seen.metno).toEqual([RESERVE]);
    expectNoteUnderHeading(text, NOAA_REJECT_METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);

    const reject = warnsWith(warnSpy, NOAA_REJECT_WARN);
    expect(reject).toHaveLength(1);
    expect(reject[0]?.[1]).toEqual({ lat: 43.65, lon: -79.38, fallback: true });
    const handoff = warnsWith(warnSpy, 'fell back to MET Norway');
    expect(handoff).toHaveLength(1);
    expect(handoff[0]?.[0]).toBe(OPENMETEO_SLOW_WARN);
    expect(handoff[0]?.[1]).toEqual({ lat: 43.65, lon: -79.38, fallback: true, handoff: true });
  });

  it('case 4: NOAA product failure at 10 s, Open-Meteo pending → met.no under the product-failure note', async () => {
    const h = buildHarness();
    noaaPointsAfter(h, 0);
    const productFailure = new DataNotFoundError('NOAA', 'Forecast product not found');
    markNoaaProductFailure(productFailure);
    noaaForecastAfter(h, 10_000, productFailure);
    openMeteoStalls(h);
    const warnSpy = vi.spyOn(logger, 'warn');

    const settled = await forecast(h, { ...SEATTLE });
    const text = textOf(settled);

    expect(h.seen.metno).toEqual([RESERVE]);
    expectNoteUnderHeading(text, NOAA_PRODUCT_FAILURE_METNO_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    const reject = warnsWith(warnSpy, NOAA_REJECT_WARN);
    expect(reject).toHaveLength(1);
    expect(reject[0]?.[1]).toEqual({ lat: 47.61, lon: -122.33, fallback: true, noaaStage: 'product' });
    expect(warnsWith(warnSpy, 'fell back to MET Norway')).toHaveLength(1);
  });

  it('case 5: international, Open-Meteo pending → met.no under the Open-Meteo note; the handoff warn names Open-Meteo', async () => {
    const h = buildHarness();
    openMeteoStalls(h);
    const warnSpy = vi.spyOn(logger, 'warn');

    const settled = await forecast(h, { ...PARIS });
    const text = textOf(settled);

    expect(h.seen.openMeteo).toEqual([BUDGET]);
    expect(h.seen.metno).toEqual([RESERVE]);
    expectNoteUnderHeading(text, METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(h.noaa.getPointData).not.toHaveBeenCalled();
    const warns = warnsWith(warnSpy, 'fell back to MET Norway');
    expect(warns).toHaveLength(1);
    expect(warns[0]?.[0]).toBe(OPENMETEO_SLOW_WARN);
    expect(warns[0]?.[1]).toEqual({ lat: 48.86, lon: 2.35, fallback: true, handoff: true });
  });
});

// ---------------------------------------------------------------------------
// Case 6: the core commits the race to the primary (rule 5)
// ---------------------------------------------------------------------------

describe('handoff outcome — the core forecast commits the race', () => {
  it('case 6: NOAA core at 46 s, a garnish pending until 52 s → the NOAA forecast is served and met.no is never called', async () => {
    const h = buildHarness();
    noaaPointsAfter(h, 0);
    noaaForecastAfter(h, 46_000);
    noaaGridpointAfter(h, 6_000);
    const warnSpy = vi.spyOn(logger, 'warn');

    const settled = await forecast(h, { ...SEATTLE });
    const text = textOf(settled);

    expect(settled.at).toBe(52_000);
    expect(h.noaa.getGridpointData).toHaveBeenCalled();
    expect(text).toContain(NOAA_SENTINEL);
    expect(text).not.toContain('MET Norway');
    expect(h.metno.getForecast).not.toHaveBeenCalled();
    expect(warnsWith(warnSpy, 'fell back to MET Norway')).toHaveLength(0);
  });

  it('case 6 variant: NOAA core at 47.5 s, met.no started at 47 s answers at 48 s → NOAA is still served', async () => {
    const h = buildHarness();
    noaaPointsAfter(h, 0);
    noaaForecastAfter(h, 47_500);
    noaaGridpointAfter(h, 4_500);
    metnoAnswersAfter(h, 1_000);
    const warnSpy = vi.spyOn(logger, 'warn');

    const settled = await forecast(h, { ...SEATTLE });
    const text = textOf(settled);

    expect(h.seen.metno).toEqual([RESERVE]);
    expect(settled.at).toBe(52_000);
    expect(text).toContain(NOAA_SENTINEL);
    expect(text).not.toContain('MET Norway');
    expect(warnsWith(warnSpy, 'fell back to MET Norway')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Case 7: the timer reads the budget, not the retry ladder
// ---------------------------------------------------------------------------

describe('handoff outcome — the handoff instant', () => {
  it('case 7: a retry tail that straddles 47 s does not delay met.no', async () => {
    const h = buildHarness();
    let backingOff = false;
    let metnoStartedDuringBackoff = false;
    h.openMeteo.getForecast.mockImplementation(async () => {
      h.seen.openMeteo.push(remainingToolBudgetMs());
      await sleep(40_000); // attempt 1 fails at 40 s
      backingOff = true;
      await sleep(10_000); // a backoff the budget does not read: 40 s → 50 s
      backingOff = false;
      await sleep(5_000); // attempt 2 until the budget ends
      throw openMeteoOutage();
    });
    const metnoDefault = h.metno.getForecast.getMockImplementation();
    h.metno.getForecast.mockImplementation(async (...args: unknown[]) => {
      metnoStartedDuringBackoff = backingOff;
      return metnoDefault?.(...args);
    });

    const settled = await forecast(h, { ...PARIS });
    const text = textOf(settled);

    expect(metnoStartedDuringBackoff).toBe(true);
    expect(h.seen.metno).toEqual([RESERVE]);
    expect(settled.at).toBe(HANDOFF_AT + METNO_MS);
    expectNoteUnderHeading(text, METNO_FALLBACK_NOTE);
  });
});

// ---------------------------------------------------------------------------
// Case 8: exactly one met.no request
// ---------------------------------------------------------------------------

describe('handoff outcome — exactly one met.no request', () => {
  it('case 8a: Open-Meteo fails at 10 s (early path), met.no answers past 47 s → one request, the early warn only', async () => {
    const h = buildHarness();
    openMeteoFailsAfter(h, 10_000);
    metnoAnswersAfter(h, 45_000);
    const warnSpy = vi.spyOn(logger, 'warn');

    const settled = await forecast(h, { ...PARIS });
    const text = textOf(settled);

    expect(h.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(settled.at).toBe(55_000);
    expectNoteUnderHeading(text, METNO_FALLBACK_NOTE);
    const warns = warnsWith(warnSpy, 'fell back to MET Norway');
    expect(warns).toHaveLength(1);
    expect(warns[0]?.[0]).toBe(EARLY_WARN);
    expect(warns[0]?.[1]).toEqual({ lat: 48.86, lon: 2.35, fallback: true });
  });

  it('case 8b: the timer starts met.no, then Open-Meteo fails transiently → one request, one handoff warn', async () => {
    const h = buildHarness();
    openMeteoFailsAfter(h, 48_000);
    metnoAnswersAfter(h, 2_000);
    const warnSpy = vi.spyOn(logger, 'warn');

    const settled = await forecast(h, { ...PARIS });
    const text = textOf(settled);

    expect(h.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(h.seen.metno).toEqual([RESERVE]);
    expect(settled.at).toBe(HANDOFF_AT + 2_000);
    expectNoteUnderHeading(text, METNO_FALLBACK_NOTE);
    const warns = warnsWith(warnSpy, 'fell back to MET Norway');
    expect(warns).toHaveLength(1);
    expect(warns[0]?.[0]).toBe(OPENMETEO_SLOW_WARN);
    expect(warns[0]?.[1]).toEqual({ lat: 48.86, lon: 2.35, fallback: true, handoff: true });
  });
});

// ---------------------------------------------------------------------------
// Case 9: the summary is a second public path (G19)
// ---------------------------------------------------------------------------

describe('handoff outcome — get_weather_summary (G19)', () => {
  it('case 9: NOAA core pending → the forecast section carries the slow-NOAA note, not "## forecast (unavailable)"', async () => {
    const h = buildHarness();
    noaaPointsAfter(h, 20_000);
    noaaForecastStalls(h);

    const settled = await drive(h, () =>
      underBudget(h, () =>
        handleGetWeatherSummary(
          { ...SEATTLE, include: ['forecast'] },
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
    const text = (settled.value as ForecastResultShape).content.map(b => b.text).join('\n');

    expect(h.seen.metno).toEqual([RESERVE]);
    expect(text).toContain(NOAA_SLOW_METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    expect(text).not.toContain('## forecast (unavailable)');
  });
});

// ---------------------------------------------------------------------------
// Case 10: no timer unless the gate holds
// ---------------------------------------------------------------------------

describe('handoff outcome — no timer is armed unless the gate holds', () => {
  /** Every fake hangs without arming a timer, so the timer count is the handler's alone. */
  function hangingHarness(): Harness {
    const h = buildHarness();
    const all: AsyncMock[] = [
      ...Object.values(h.noaa),
      h.openMeteo.getForecast,
      h.openMeteo.getModelComparison,
      h.openMeteo.getEnsembleSpread,
      h.openMeteo.getNowcast,
      h.openMeteo.getSeasonalAnomalies,
      h.openMeteo.getSolarDaily,
      h.metno.getForecast,
    ];
    for (const fake of all) fake.mockImplementation(() => hang());
    return h;
  }

  /** Start the call, let its first run reach the gate, return the timers it armed. */
  async function timersArmedBy(start: () => Promise<unknown>): Promise<number> {
    const before = vi.getTimerCount();
    void start().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    return vi.getTimerCount() - before;
  }

  const ungated: Array<{
    label: string;
    args: Record<string, unknown>;
    options?: { metno?: boolean };
    inBudget?: boolean;
    reached: (h: Harness) => AsyncMock;
  }> = [
    { label: 'forced source "noaa"', args: { ...SEATTLE, source: 'noaa' }, reached: h => h.noaa.getPointData },
    { label: 'forced source "openmeteo"', args: { ...PARIS, source: 'openmeteo' }, reached: h => h.openMeteo.getForecast },
    { label: 'no metnoService', args: { ...PARIS }, options: { metno: false }, reached: h => h.openMeteo.getForecast },
    { label: 'granularity "seasonal"', args: { ...PARIS, granularity: 'seasonal' }, reached: h => h.openMeteo.getSeasonalAnomalies },
    { label: 'granularity "minutely"', args: { ...PARIS, granularity: 'minutely' }, reached: h => h.openMeteo.getNowcast },
    { label: 'compare_models', args: { ...PARIS, compare_models: true }, reached: h => h.openMeteo.getModelComparison },
    { label: 'ensemble_spread', args: { ...PARIS, ensemble_spread: true }, reached: h => h.openMeteo.getEnsembleSpread },
    { label: 'a call outside any budget run', args: { ...PARIS }, inBudget: false, reached: h => h.openMeteo.getForecast },
  ];

  it.each(ungated)('case 10: $label arms no timer', async ({ args, options, inBudget = true, reached }) => {
    const h = hangingHarness();

    const armed = await timersArmedBy(() =>
      inBudget ? underBudget(h, () => callForecast(h, args, options)) : callForecast(h, args, options)
    );

    expect(reached(h)).toHaveBeenCalled();
    expect(armed).toBe(0);
  });

  it('case 10: the gated call (auto, met.no wired, inside a budget run) arms exactly one', async () => {
    const h = hangingHarness();

    const armed = await timersArmedBy(() => underBudget(h, () => callForecast(h, { ...PARIS })));

    expect(h.openMeteo.getForecast).toHaveBeenCalled();
    expect(armed).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Case 11: the timer is cleared on every exit
// ---------------------------------------------------------------------------

describe('handoff outcome — the timer is cleared on every exit', () => {
  /**
   * Advance in small steps until the call settles, then read the timer count at
   * once: a case that ends before 47 s must not leave the handoff timer pending.
   */
  async function timersLeftWhenSettled(
    h: Harness,
    start: () => Promise<unknown>
  ): Promise<{ left: number; at: number; threw: boolean }> {
    const before = vi.getTimerCount();
    let done = false;
    let at = -1;
    let threw = false;
    void start().then(
      () => {
        done = true;
        at = h.now();
      },
      () => {
        done = true;
        at = h.now();
        threw = true;
      }
    );
    for (let i = 0; i < 700 && !done; i++) {
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(done).toBe(true);
    return { left: vi.getTimerCount() - before, at, threw };
  }

  it('case 11a: a primary win leaves no timer', async () => {
    const h = buildHarness();
    openMeteoAnswersAfter(h, 10_000);

    const { left, at, threw } = await timersLeftWhenSettled(h, () => underBudget(h, () => callForecast(h, { ...PARIS })));

    expect(threw).toBe(false);
    expect(at).toBeLessThan(HANDOFF_AT);
    expect(left).toBe(0);
  });

  it('case 11b: a met.no win leaves no timer', async () => {
    const h = buildHarness();
    openMeteoStalls(h);
    // The losing primary's own request deadline is not this call's timer.
    h.openMeteo.getForecast.mockImplementation(() => hang());

    const { left, threw } = await timersLeftWhenSettled(h, () => underBudget(h, () => callForecast(h, { ...PARIS })));

    expect(threw).toBe(false);
    expect(h.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(left).toBe(0);
  });

  it('case 11c: an early NOAA 503 (an error before the handoff) leaves no timer', async () => {
    const h = buildHarness();
    noaaPointsAfter(h, 0);
    noaaForecastAfter(h, 10_000, noaa503());

    const { left, at, threw } = await timersLeftWhenSettled(h, () => underBudget(h, () => callForecast(h, { ...SEATTLE })));

    expect(threw).toBe(true);
    expect(at).toBeLessThan(HANDOFF_AT);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
    expect(left).toBe(0);
  });

  it('case 11d: both sources failing (Open-Meteo at 10 s, met.no at 10.5 s) leaves no timer', async () => {
    const h = buildHarness();
    openMeteoFailsAfter(h, 10_000);
    metnoFailsAfter(h, 500);

    const { left, at, threw } = await timersLeftWhenSettled(h, () => underBudget(h, () => callForecast(h, { ...PARIS })));

    expect(threw).toBe(true);
    expect(at).toBeLessThan(HANDOFF_AT);
    expect(h.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(left).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Case 12: the budget is at or under the reserve at the start
// ---------------------------------------------------------------------------

describe('handoff outcome — a remainder at or under the reserve at the start', () => {
  it('case 12a: 6 s left → met.no starts at once beside the primary and the faster answer wins', async () => {
    const h = buildHarness();
    openMeteoStalls(h);

    const settled = await drive(h, () =>
      underBudget(h, async () => {
        await sleep(49_000);
        return callForecast(h, { ...PARIS });
      })
    );
    const text = textOf(settled);

    expect(h.seen.openMeteo).toEqual([6_000]);
    // A 0 ms timer fires on the next 1 ms tick of the faked clock.
    expect(h.seen.metno).toHaveLength(1);
    expect(h.seen.metno[0]).toBeGreaterThan(5_990);
    expect(h.seen.metno[0]).toBeLessThanOrEqual(6_000);
    expect(settled.at).toBeGreaterThanOrEqual(49_000 + METNO_MS);
    expect(settled.at).toBeLessThan(49_000 + METNO_MS + 10);
    expectNoteUnderHeading(text, METNO_FALLBACK_NOTE);
  });

  it('case 12b: 6 s left and the primary is faster → the primary is served', async () => {
    const h = buildHarness();
    openMeteoAnswersAfter(h, 200);

    const settled = await drive(h, () =>
      underBudget(h, async () => {
        await sleep(49_000);
        return callForecast(h, { ...PARIS });
      })
    );
    const text = textOf(settled);

    expect(h.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(settled.at).toBe(49_200);
    expect(text).toContain('**Timezone:** Europe/Paris');
    expect(text).not.toContain('MET Norway');
  });
});

// ---------------------------------------------------------------------------
// Case 13: a loser that rejects after the race settled is never unhandled
// ---------------------------------------------------------------------------

describe('handoff outcome — a losing request that rejects late is not an unhandled rejection', () => {
  it('case 13a: the NOAA forecast rejects at the budget end, after met.no was served', async () => {
    const h = buildHarness();
    noaaPointsAfter(h, 20_000);
    noaaForecastStalls(h);

    const settled = await forecast(h, { ...SEATTLE });
    await realTurn();

    expect(textOf(settled)).toContain(NOAA_SLOW_METNO_FALLBACK_NOTE);
    expect(h.noaa.getForecast).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  });

  it('case 13b: met.no rejects at 48 s, after the NOAA core resolved at 47.5 s', async () => {
    const h = buildHarness();
    noaaPointsAfter(h, 0);
    noaaForecastAfter(h, 47_500);
    noaaGridpointAfter(h, 4_500);
    metnoFailsAfter(h, 1_000);

    const settled = await forecast(h, { ...SEATTLE });
    await realTurn();

    expect(textOf(settled)).toContain(NOAA_SENTINEL);
    expect(h.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  });

  it('case 13c: met.no is started early, the primary core then answers, and met.no rejects after', async () => {
    const h = buildHarness();
    openMeteoStalls(h);
    h.openMeteo.getForecast.mockImplementation(async () => {
      h.seen.openMeteo.push(remainingToolBudgetMs());
      await sleep(10_000);
      throw openMeteoOutage();
    });
    metnoFailsAfter(h, 1_000);

    const settled = await forecast(h, { ...PARIS });
    await realTurn();

    expect(settled.error).toBeInstanceOf(ServiceUnavailableError);
    expect(h.metno.getForecast).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Case 14: the discussion does not hold a handoff answer (triage codex-R2)
// ---------------------------------------------------------------------------

describe('handoff outcome — include_discussion', () => {
  it('case 14: NOAA /points pending past 47 s → met.no serves at 47.6 s with the office-unavailable line', async () => {
    const h = buildHarness();
    noaaPointsAfter(h, 60_000);
    noaaForecastStalls(h);

    const settled = await forecast(h, { ...SEATTLE, include_discussion: true });
    const text = textOf(settled);

    expect(settled.at).toBe(HANDOFF_AT + METNO_MS);
    expect(h.noaa.getPointData).toHaveBeenCalledTimes(1);
    expectNoteUnderHeading(text, NOAA_SLOW_METNO_FALLBACK_NOTE);
    expect(text).toContain('## Forecast discussion (NWS)');
    expect(text).toContain(DISCUSSION_OFFICE_UNAVAILABLE_LINE);
  });
});

// ---------------------------------------------------------------------------
// Case 15: a primary failure at or under the reserve waits on met.no (diff-review codex-DR-1)
// ---------------------------------------------------------------------------

describe('handoff outcome — a primary failure at or under the reserve (diff-review codex-DR-1)', () => {
  /** A permanent (non-retryable) Open-Meteo error: the early path never answers it. */
  function openMeteoPermanent(): InvalidLocationError {
    return new InvalidLocationError('OpenMeteo', 'Open-Meteo rejected the request');
  }

  /** NOAA `/points` answers at once and the forecast request rejects at once, with no timer. */
  function noaaRejectsAtOnce(h: Harness, error: Error): void {
    h.noaa.getPointData.mockImplementation(async () => {
      h.seen.noaaPoints.push(remainingToolBudgetMs());
      return seattlePoints();
    });
    h.noaa.getForecast.mockImplementation(async () => {
      h.seen.noaaForecast.push(remainingToolBudgetMs());
      throw error;
    });
  }

  /** Open-Meteo rejects at once, with no timer. */
  function openMeteoRejectsAtOnce(h: Harness, error: Error): void {
    h.openMeteo.getForecast.mockImplementation(async () => {
      h.seen.openMeteo.push(remainingToolBudgetMs());
      throw error;
    });
  }

  /**
   * The call with the budget clock frozen at `left` ms remaining (the review's
   * probe shape). The budget measures from its own start, so the clock reads 0
   * when the run opens, then jumps and holds. The primary's rejection is a
   * microtask, so it lands before any timer callback, 0 ms included.
   */
  function forecastWithLeft(
    h: Harness,
    left: number,
    args: Record<string, unknown>
  ): Promise<Settled<ForecastResultShape>> {
    let t = 0;
    return drive(h, () =>
      runWithToolBudget(
        BUDGET,
        () => {
          t = BUDGET - left;
          return callForecast(h, args);
        },
        { now: () => t }
      )
    );
  }

  it('case 15a: an immediate NOAA 503 with 6 s left → met.no serves under the slow-NOAA note; one handoff warn', async () => {
    const h = buildHarness();
    noaaRejectsAtOnce(h, noaa503());
    const warnSpy = vi.spyOn(logger, 'warn');

    const text = textOf(await forecastWithLeft(h, 6_000, { ...SEATTLE }));

    expect(h.seen.metno).toEqual([6_000]);
    expectNoteUnderHeading(text, NOAA_SLOW_METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    const slow = warnsWith(warnSpy, NOAA_SLOW_WARN);
    expect(slow).toHaveLength(1);
    expect(slow[0]?.[1]).toEqual({ lat: 47.61, lon: -122.33, fallback: true, handoff: true });
    expect(warnsWith(warnSpy, 'fell back to MET Norway')).toHaveLength(1);
  });

  it('case 15b: an immediate NOAA 503 with 6 s left and met.no failing → the NOAA error propagates', async () => {
    const h = buildHarness();
    const noaaError = noaa503();
    noaaRejectsAtOnce(h, noaaError);
    metnoFailsAfter(h, 100);

    const settled = await forecastWithLeft(h, 6_000, { ...SEATTLE });

    expect(settled.error).toBe(noaaError);
    expect(h.metno.getForecast).toHaveBeenCalledTimes(1);
  });

  it('case 15c: an immediate permanent Open-Meteo error with 6 s left → met.no serves under the Open-Meteo note; one handoff warn', async () => {
    const h = buildHarness();
    openMeteoRejectsAtOnce(h, openMeteoPermanent());
    const warnSpy = vi.spyOn(logger, 'warn');

    const text = textOf(await forecastWithLeft(h, 6_000, { ...PARIS }));

    expect(h.seen.metno).toEqual([6_000]);
    expectNoteUnderHeading(text, METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    const slow = warnsWith(warnSpy, OPENMETEO_SLOW_WARN);
    expect(slow).toHaveLength(1);
    expect(slow[0]?.[1]).toEqual({ lat: 48.86, lon: 2.35, fallback: true, handoff: true });
    expect(warnsWith(warnSpy, 'fell back to MET Norway')).toHaveLength(1);
  });

  it('case 15d: an immediate permanent Open-Meteo error with 6 s left and met.no failing → the Open-Meteo error propagates', async () => {
    const h = buildHarness();
    const omError = openMeteoPermanent();
    openMeteoRejectsAtOnce(h, omError);
    metnoFailsAfter(h, 100);

    const settled = await forecastWithLeft(h, 6_000, { ...PARIS });

    expect(settled.error).toBe(omError);
    expect(h.metno.getForecast).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['NOAA 503', SEATTLE, (h: Harness, e: Error) => noaaRejectsAtOnce(h, e), noaa503],
    ['permanent Open-Meteo error', PARIS, (h: Harness, e: Error) => openMeteoRejectsAtOnce(h, e), openMeteoPermanent],
  ] as const)('case 15e: control — an immediate %s with 8,001 ms left propagates; met.no never called', async (_label, point, arrange, makeError) => {
    const h = buildHarness();
    const error = makeError();
    arrange(h, error);

    const settled = await forecastWithLeft(h, 8_001, { ...point });

    expect(settled.error).toBe(error);
    expect(h.metno.getForecast).not.toHaveBeenCalled();
  });

  it.each([
    [8_002, false],
    [8_001, false],
    [8_000, true],
    [7_999, true],
    [7_998, true],
  ] as const)('case 15f: frozen clock, %i ms left, immediate NOAA 503 → handed off: %s', async (left, handedOff) => {
    const h = buildHarness();
    const noaaError = noaa503();
    noaaRejectsAtOnce(h, noaaError);

    const settled = await forecastWithLeft(h, left, { ...SEATTLE });

    if (handedOff) {
      expect(h.seen.metno).toEqual([left]);
      expectNoteUnderHeading(textOf(settled), NOAA_SLOW_METNO_FALLBACK_NOTE);
    } else {
      expect(settled.error).toBe(noaaError);
      expect(h.metno.getForecast).not.toHaveBeenCalled();
    }
  });
});

// ---------------------------------------------------------------------------
// Case 16: Open-Meteo's core forecast commits the race too (diff-review codex-DR-2)
// ---------------------------------------------------------------------------

describe('handoff outcome — the Open-Meteo core forecast commits the race (diff-review codex-DR-2)', () => {
  /** Open-Meteo's climate normals (the `include_normals` garnish) answer (reject) after `ms`. */
  function openMeteoNormalsAfter(h: Harness, ms: number): AsyncMock {
    const normals = asyncMock(async () => {
      await sleep(ms);
      throw new Error('normals not configured for this fixture');
    });
    (h.openMeteo as unknown as { getClimateNormals: AsyncMock }).getClimateNormals = normals;
    return normals;
  }

  it('case 16: Paris — Open-Meteo core at 46 s, normals pending until 52 s → the Open-Meteo forecast is served and met.no is never called', async () => {
    const h = buildHarness();
    openMeteoAnswersAfter(h, 46_000);
    const normals = openMeteoNormalsAfter(h, 6_000);

    const settled = await forecast(h, { ...PARIS, include_normals: true });
    const text = textOf(settled);

    expect(normals).toHaveBeenCalledTimes(1);
    expect(settled.at).toBe(52_000);
    expect(text).toContain('**Timezone:** Europe/Paris');
    expect(text).toContain('*Data source: Open-Meteo');
    expect(text).not.toContain('MET Norway');
    expect(h.metno.getForecast).not.toHaveBeenCalled();
  });

  it('case 16 variant: Open-Meteo core at 47.5 s, met.no started at 47 s answers at 47.6 s → Open-Meteo is still served', async () => {
    const h = buildHarness();
    openMeteoAnswersAfter(h, 47_500);
    openMeteoNormalsAfter(h, 4_500);

    const settled = await forecast(h, { ...PARIS, include_normals: true });
    const text = textOf(settled);

    expect(h.seen.metno).toEqual([RESERVE]);
    expect(settled.at).toBe(52_000);
    expect(text).toContain('**Timezone:** Europe/Paris');
    expect(text).not.toContain('MET Norway');
  });
});

// The reserve the tests assume is the one the handler exports.
describe('handoff outcome — the exported reserve', () => {
  it('is the 8 s the cases above are timed against', () => {
    expect(METNO_BUDGET_RESERVE_MS).toBe(RESERVE);
  });
});
