/**
 * An early-ended retry ladder does not cancel the MET Norway handoff
 * (retry-sleep-tool-budget T2, triage codex-R1).
 *
 * A NOAA or Open-Meteo ladder ends early when the tool budget cannot fit its
 * next backoff (`backoffFitsToolBudget`). On `main` the ladder would still be
 * asleep at the handoff instant (8 s before the budget ends), so the timer
 * starts MET Norway. `runWithMetnoHandoff`'s rejection handler therefore counts
 * the skipped backoff (`skippedBackoffMs`) as waited: when
 * `remaining - skipped <= METNO_BUDGET_RESERVE_MS` it starts MET Norway, as
 * the DR-1 branch does for a rejection at or past the handoff instant.
 *
 * The ladders are real: `NOAAService` and `OpenMeteoService` with `client.get`
 * spied under the ladder (G70), built before the fake clock (G133). Each
 * attempt fails at a scheduled budget-clock instant; `Math.random` is pinned
 * to 0.95, so the backoffs are 975, 1 950 and 3 900 ms:
 *
 *   attempt 1 fails at 20 000 → sleeps 975 (35 000 left)
 *   attempt 2 fails at 40 000 → sleeps 1 950 (15 000 left)
 *   attempt 3 fails at 46 500 → 8 500 left, not > 3 900 + 5 000: skipped
 *
 * 8 500 - 3 900 = 4 600 <= 8 000, so the error is due a handoff. Without the
 * skip-aware condition, 8 500 > 8 000 and the error propagates at once.
 *
 * The budget clock is the faked `Date` (G155); the handoff timer keeps its
 * async context by `AsyncResource.bind` (G201). Start, advance, await (G133).
 *
 * A skip with `remaining - skipped > 8 000` cannot come from the real ladder:
 * a skip means `remaining <= skipped + 5 000`, so `remaining - skipped` is at
 * most 5 000. That control marks a stub's error by hand.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import type { Mock, MockInstance } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { runWithToolBudget, remainingToolBudgetMs, markSkippedBackoff } from '../../src/utils/toolBudget.js';
import { logger } from '../../src/utils/logger.js';
import { CacheConfig } from '../../src/config/cache.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { MetnoDailyAggregate, MetnoDailyForecast } from '../../src/utils/metnoParse.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';

const BUDGET = 55_000;
const METNO_MS = 600;
const ADVANCE_MS = 60_000;
/** The budget-clock instants at which attempts 1, 2 and 3 fail. */
const FAIL_AT = [20_000, 40_000, 46_500];

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const PARIS = { latitude: 48.8566, longitude: 2.3522 };

const NOAA_SLOW_METNO_FALLBACK_NOTE =
  '*NOAA did not answer in time; showing MET Norway model data instead.*';
const METNO_FALLBACK_NOTE =
  '*Open-Meteo is not responding; showing MET Norway model data instead.*';
const METNO_ATTRIBUTION = '*Forecast data by MET Norway (CC BY 4.0)*';
const NOAA_SLOW_WARN = 'NOAA did not answer in time; fell back to MET Norway';
const EARLY_WARN = 'Open-Meteo failed transiently; fell back to MET Norway';

type Client = { get: (...args: unknown[]) => Promise<unknown> };
type AsyncFn = (...args: unknown[]) => Promise<unknown>;
type ForecastResultShape = { content: Array<{ type: string; text: string }> };

function buildMetnoDay(dayOffset: number): MetnoDailyForecast {
  const date = `2026-12-${String(2 + dayOffset).padStart(2, '0')}`;
  return {
    date,
    startsAt: `${date}T00:00:00.000-08:00`,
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

function buildMetnoAggregate(): MetnoDailyAggregate {
  const days = Array.from({ length: 9 }, (_, i) => buildMetnoDay(i));
  return {
    timezone: 'America/Los_Angeles',
    elevationM: 50,
    days,
    completeDayCount: days.length,
    entriesSeen: days.length * 4,
    entriesAggregated: days.length * 4,
    entriesTrimmed: false,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

let base = 0;
const clock = (): number => Date.now() - base;

/** Each call fails with a fresh 503-class error at the next scheduled instant. */
function failOnSchedule(client: Client, service: 'NOAA' | 'OpenMeteo'): { spy: Mock; errors: Error[] } {
  const errors: Error[] = [];
  const spy = vi.spyOn(client, 'get').mockImplementation(async () => {
    const at = FAIL_AT[Math.min(errors.length, FAIL_AT.length - 1)];
    await sleep(Math.max(0, at - clock()));
    const cause = Object.assign(new Error('Request failed with status code 503'), { code: 'ERR_BAD_RESPONSE' });
    const error = new ServiceUnavailableError(service, cause);
    errors.push(error);
    throw error;
  });
  return { spy: spy as unknown as Mock, errors };
}

interface MetnoFake {
  getForecast: Mock<AsyncFn>;
  seen: Array<number | undefined>;
}

function metnoFake(fails = false): MetnoFake {
  const seen: Array<number | undefined> = [];
  return {
    seen,
    getForecast: vi.fn<AsyncFn>(async () => {
      seen.push(remainingToolBudgetMs());
      await sleep(METNO_MS);
      if (fails) throw new Error('MET Norway forecast is not available');
      return buildMetnoAggregate();
    }),
  };
}

/** Never reached on the failure paths these cases drive. */
function rejectingStub(): Record<string | symbol, unknown> {
  return new Proxy({} as Record<string | symbol, unknown>, {
    get: (target: Record<string | symbol, unknown>, prop) =>
      prop in target
        ? target[prop]
        : prop === 'then'
        ? undefined
        : vi.fn(async () => {
            throw new Error(`stub ${String(prop)} not needed`);
          }),
  });
}

interface Settled {
  value?: ForecastResultShape;
  error?: unknown;
}

async function forecast(
  args: Record<string, unknown>,
  noaa: unknown,
  openMeteo: unknown,
  metno: MetnoFake
): Promise<Settled> {
  base = Date.now();
  const settled = runWithToolBudget(
    BUDGET,
    () =>
      handleGetForecast(
        args,
        noaa as NOAAService,
        openMeteo as OpenMeteoService,
        {} as unknown as LocationStore,
        {} as unknown as GeocodingService,
        { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
        undefined,
        undefined,
        metno as unknown as MetnoService
      ),
    { now: clock }
  ).then(
    value => ({ value }) as Settled,
    (error: unknown) => ({ error }) as Settled
  );
  await vi.advanceTimersByTimeAsync(ADVANCE_MS);
  return settled;
}

function textOf(s: Settled): string {
  if (s.error !== undefined) throw s.error;
  return (s.value as ForecastResultShape).content.map(b => b.text).join('\n');
}

function expectNoteUnderHeading(text: string, note: string): void {
  expect(text.startsWith('# Weather Forecast')).toBe(true);
  expect(text.indexOf(note)).toBe(text.indexOf('\n') + 2);
}

function warns(spy: { mock: { calls: unknown[][] } }, fragment: string): unknown[][] {
  return spy.mock.calls.filter(c => typeof c[0] === 'string' && c[0].includes(fragment));
}

const originalEnabled = CacheConfig.enabled;
let noaa: NOAAService;
let openMeteo: OpenMeteoService;
let warnSpy: MockInstance<typeof logger.warn>;

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = false;
  // Construct before the fake clock: the cache-cleanup interval stays real (G133).
  noaa = new NOAAService();
  openMeteo = new OpenMeteoService();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.spyOn(Math, 'random').mockReturnValue(0.95);
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  vi.spyOn(logger, 'info').mockImplementation(() => {});
  vi.spyOn(logger, 'error').mockImplementation(() => {});
  vi.spyOn(logger, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('forecast handoff — the NOAA ladder ends early on a backoff it cannot fit', () => {
  function noaaClient(): Client {
    return (noaa as unknown as { client: Client }).client;
  }

  it('auto: the third backoff is skipped with 8.5 s left → MET Norway serves; no fourth NOAA attempt; one handoff warn', async () => {
    const { spy } = failOnSchedule(noaaClient(), 'NOAA');
    const metno = metnoFake();

    const text = textOf(await forecast({ ...SEATTLE }, noaa, rejectingStub(), metno));

    expect(metno.seen).toEqual([8_500]);
    expect(spy).toHaveBeenCalledTimes(3);
    expectNoteUnderHeading(text, NOAA_SLOW_METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    const slow = warns(warnSpy, NOAA_SLOW_WARN);
    expect(slow).toHaveLength(1);
    expect(slow[0]?.[1]).toEqual({ lat: 47.61, lon: -122.33, fallback: true, handoff: true });
    expect(warns(warnSpy, 'fell back to MET Norway')).toHaveLength(1);
  });

  it('auto: MET Norway failing → the original NOAA error instance propagates', async () => {
    const { spy, errors } = failOnSchedule(noaaClient(), 'NOAA');
    const metno = metnoFake(true);

    const settled = await forecast({ ...SEATTLE }, noaa, rejectingStub(), metno);

    expect(errors).toHaveLength(3);
    expect(settled.error).toBe(errors[2]);
    expect(metno.getForecast).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('control: forced source "noaa" → the NOAA error propagates; MET Norway is never called', async () => {
    const { spy, errors } = failOnSchedule(noaaClient(), 'NOAA');
    const metno = metnoFake();

    const settled = await forecast({ ...SEATTLE, source: 'noaa' }, noaa, rejectingStub(), metno);

    expect(settled.error).toBe(errors[2]);
    expect(metno.getForecast).not.toHaveBeenCalled();
    expect(spy).toHaveBeenCalledTimes(3);
  });
});

describe('forecast handoff — the skipped wait must reach the handoff instant', () => {
  /** A stub NOAA whose `/points` rejects at `BUDGET - left` with an error marked as skipping `skipped` ms. */
  function noaaStubRejecting(left: number, skipped: number): { stub: unknown; error: Error } {
    const cause = Object.assign(new Error('Request failed with status code 503'), { code: 'ERR_BAD_RESPONSE' });
    const error = new ServiceUnavailableError('NOAA', cause);
    markSkippedBackoff(error, skipped);
    const stub = rejectingStub();
    stub.getPointData = vi.fn(async () => {
      await sleep(BUDGET - left - clock());
      throw error;
    });
    return { stub, error };
  }

  it.each([
    [10_001, false],
    [10_000, true],
  ] as const)('a 2 000 ms skip with %i ms left → handed off: %s', async (left, handedOff) => {
    const { stub, error } = noaaStubRejecting(left, 2_000);
    const metno = metnoFake();

    const settled = await forecast({ ...SEATTLE }, stub, rejectingStub(), metno);

    if (handedOff) {
      expect(metno.seen).toEqual([left]);
      expectNoteUnderHeading(textOf(settled), NOAA_SLOW_METNO_FALLBACK_NOTE);
    } else {
      expect(settled.error).toBe(error);
      expect(metno.getForecast).not.toHaveBeenCalled();
    }
  });
});

describe('forecast handoff — the Open-Meteo ladder ends early on a backoff it cannot fit', () => {
  function forecastClient(): Client {
    return (openMeteo as unknown as { forecastClient: Client }).forecastClient;
  }

  it('auto (Paris): the third backoff is skipped with 8.5 s left → MET Norway serves; no fourth Open-Meteo attempt', async () => {
    const { spy } = failOnSchedule(forecastClient(), 'OpenMeteo');
    const metno = metnoFake();

    const text = textOf(await forecast({ ...PARIS }, rejectingStub(), openMeteo, metno));

    expect(metno.seen).toEqual([8_500]);
    expect(spy).toHaveBeenCalledTimes(3);
    expectNoteUnderHeading(text, METNO_FALLBACK_NOTE);
    expect(text).toContain(METNO_ATTRIBUTION);
    // The transient error reaches the early fallback before the chain rejects:
    // one warn, the early path's.
    expect(warns(warnSpy, EARLY_WARN)).toHaveLength(1);
    expect(warns(warnSpy, 'fell back to MET Norway')).toHaveLength(1);
  });

  it('auto (Paris): MET Norway failing → the original Open-Meteo error instance propagates', async () => {
    const { spy, errors } = failOnSchedule(forecastClient(), 'OpenMeteo');
    const metno = metnoFake(true);

    const settled = await forecast({ ...PARIS }, rejectingStub(), openMeteo, metno);

    expect(errors).toHaveLength(3);
    expect(settled.error).toBe(errors[2]);
    expect(metno.getForecast).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledTimes(3);
  });
});
