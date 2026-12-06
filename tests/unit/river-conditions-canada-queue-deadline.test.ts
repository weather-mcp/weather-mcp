/**
 * The Canada river arm's queue-aware lookup deadline (canada-arm-queue-deadline T2, row 221).
 *
 * The arm's deadline is `CANADA_ARM_LOOKUP_DEADLINE_MS` (3 s) from the call. When the lookup
 * reports a Nominatim rate-limit queue wait, the deadline moves to 3 s after its own slot, never
 * past `CANADA_ARM_LOOKUP_DEADLINE_CAP_MS` from the call.
 *
 * Cases a-f drive the real handler with a `reverseCountry` fake that takes the observer as its
 * third argument and calls it synchronously, under fake `Date`, `performance`, `setTimeout` and
 * `clearTimeout`, start → advance → await (G133). The handler measures elapsed time with
 * `performance.now` (diff review codex-B1). Cases g-i drive a real `NominatimService` and
 * `RequestSpacer` whose clock is the faked `Date` and whose sleep is the faked `setTimeout` (G155),
 * built before the fake timers are installed (G133).
 *
 * Timeout cases give NWPS one in-radius gauge so its empty branch never looks the country up a
 * second time with no deadline (plan rev 1, codex-R1). Boundary rows b and d use the design's
 * literal 3,000 and 15,000 ms, not the exported constants (G160, diff review codex-M1).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AxiosInstance } from 'axios';

// Pinned before the static imports evaluate (G61, G26).
vi.hoisted(() => {
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import {
  handleGetRiverConditions,
  CANADA_ARM_LOOKUP_DEADLINE_MS,
  CANADA_ARM_LOOKUP_DEADLINE_CAP_MS
} from '../../src/handlers/riverConditionsHandler.js';
import { NominatimService, NOMINATIM_MIN_INTERVAL_MS } from '../../src/services/nominatim.js';
import type { QueueWaitObserver } from '../../src/services/nominatim.js';
import { RequestSpacer } from '../../src/utils/requestSpacer.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NWPSGauge } from '../../src/types/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { EcccHydrometricService } from '../../src/services/ecccHydrometric.js';
import type { LocationStore } from '../../src/services/locationStore.js';

const FROZEN_NOW = new Date('2026-12-03T16:00:00Z');
/** Margin past a deadline for the routed call to finish under fake timers. */
const MARGIN_MS = 50;
const DEADLINE_LOG = 'Canada-arm country lookup exceeded its deadline; routing with no country signal';

const TORONTO = { latitude: 43.65, longitude: -79.38 };
/** Four nearby GTA points at distinct 4 dp keys. */
const GTA_POINTS = [
  { latitude: 43.65, longitude: -79.38 }, // Toronto
  { latitude: 43.589, longitude: -79.6441 }, // Mississauga
  { latitude: 43.7315, longitude: -79.7624 }, // Brampton
  { latitude: 43.8561, longitude: -79.337 } // Markham
];

/** One NWPS gauge inside 50 km of TORONTO, so the NWPS empty branch is never reached (R1). */
const TORONTO_GAUGE: NWPSGauge = {
  lid: 'TORX1',
  name: 'Humber Test Gauge',
  latitude: 43.66,
  longitude: -79.38,
  state: { abbreviation: 'MI', name: 'Michigan' },
  status: {
    observed: { primary: 3.1, secondary: 0, floodCategory: null, validTime: '2026-12-03T15:00:00Z' }
  }
};

// ---------------------------------------------------------------------------
// Fakes (the minimum copied from river-conditions-eccc.test.ts)
// ---------------------------------------------------------------------------

function buildNoaaFake(gauges: NWPSGauge[] = []) {
  return {
    getNWPSGaugesInBoundingBox: vi.fn().mockResolvedValue(gauges),
    getNWPSGauge: vi.fn().mockRejectedValue(new Error('detail unavailable')),
    getNWPSStageFlow: vi.fn().mockRejectedValue(new Error('stageflow unavailable'))
  };
}

function buildEcccFake() {
  return {
    getStations: vi.fn().mockResolvedValue({ stations: [], truncated: false }),
    getLatestReadings: vi.fn(async () => new Map())
  };
}

interface Fakes {
  noaa: ReturnType<typeof buildNoaaFake>;
  eccc: ReturnType<typeof buildEcccFake>;
  nominatim?: NominatimService;
}

function buildFakes(gauges: NWPSGauge[] = [TORONTO_GAUGE]): Fakes {
  return { noaa: buildNoaaFake(gauges), eccc: buildEcccFake() };
}

const locationStore = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;

function callRiverConditions(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetRiverConditions(
    args,
    fakes.noaa as unknown as NOAAService,
    locationStore,
    {} as unknown as GeocodingService,
    { getRiverDischarge: vi.fn().mockResolvedValue([]) } as unknown as OpenMeteoService,
    fakes.nominatim,
    {} as unknown as EnvironmentAgencyService,
    fakes.eccc as unknown as EcccHydrometricService
  );
}

/**
 * A `reverseCountry` fake with the three-argument signature. It reports each of `reports`
 * synchronously to the observer, then answers `answer` after `answerAfterMs` (a faked
 * `setTimeout`), or never when `answerAfterMs` is null.
 */
function queuedNominatim(opts: { reports?: number[]; answerAfterMs: number | null; answer?: string }) {
  const observers: QueueWaitObserver[] = [];
  const reverseCountry = vi.fn((_lat: number, _lon: number, onQueueWait?: QueueWaitObserver) => {
    if (onQueueWait) {
      observers.push(onQueueWait);
      for (const w of opts.reports ?? []) onQueueWait(w);
    }
    if (opts.answerAfterMs === null) return new Promise<string | null>(() => undefined);
    const after = opts.answerAfterMs;
    if (after === 0) return Promise.resolve(opts.answer ?? 'ca');
    return new Promise<string | null>(resolve => setTimeout(() => resolve(opts.answer ?? 'ca'), after));
  });
  return { service: { reverseCountry } as unknown as NominatimService, reverseCountry, observers };
}

function startCall(args: Record<string, unknown>, fakes: Fakes) {
  const state = { settled: false };
  const pending = callRiverConditions(args, fakes).finally(() => {
    state.settled = true;
  });
  return { state, pending };
}

function routedEccc(fakes: Fakes): void {
  expect(fakes.eccc.getStations).toHaveBeenCalledTimes(1);
  expect(fakes.noaa.getNWPSGaugesInBoundingBox).not.toHaveBeenCalled();
}

function routedNwps(fakes: Fakes): void {
  expect(fakes.noaa.getNWPSGaugesInBoundingBox).toHaveBeenCalledTimes(1);
  expect(fakes.eccc.getStations).not.toHaveBeenCalled();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the Canada arm deadline runs from the lookup slot (fake reverseCountry)', () => {
  it('the exported deadlines equal the design literals (3 s flat, 15 s cap)', () => {
    expect(CANADA_ARM_LOOKUP_DEADLINE_MS).toBe(3_000);
    expect(CANADA_ARM_LOOKUP_DEADLINE_CAP_MS).toBe(15_000);
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(FROZEN_NOW);
  });

  it('a. a lookup queued 3.5 s that answers ca 0.2 s after its slot routes to ECCC', async () => {
    const fakes = buildFakes();
    const fake = queuedNominatim({ reports: [3_500], answerAfterMs: 3_700 });
    fakes.nominatim = fake.service;

    const { state, pending } = startCall({ ...TORONTO }, fakes);
    await vi.advanceTimersByTimeAsync(3_700 + MARGIN_MS);
    expect(state.settled).toBe(true);
    const result = await pending;

    routedEccc(fakes);
    expect(result.isError).toBeUndefined();
    expect(fake.reverseCountry).toHaveBeenCalledTimes(1);
    expect(fake.reverseCountry.mock.calls[0]).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('b. an unqueued lookup that answers at 3.1 s yields at 3 s and routes to NWPS', async () => {
    const fakes = buildFakes();
    const fake = queuedNominatim({ answerAfterMs: 3_100 });
    fakes.nominatim = fake.service;

    const { state, pending } = startCall({ ...TORONTO }, fakes);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(state.settled).toBe(false);
    expect(fakes.noaa.getNWPSGaugesInBoundingBox).not.toHaveBeenCalled();
    // The deadline tick itself (3,000 ms) starts NWPS and settles the call.
    await vi.advanceTimersByTimeAsync(1);
    expect(state.settled).toBe(true);
    const result = await pending;

    routedNwps(fakes);
    expect(result.isError).toBeUndefined();
    // Drain the fake's own late answer (3.1 s) before counting timers (R1).
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('c. a lookup queued 2 s that never settles yields at slot + 3 s (5 s), not before', async () => {
    const fakes = buildFakes();
    fakes.nominatim = queuedNominatim({ reports: [2_000], answerAfterMs: null }).service;

    const { state, pending } = startCall({ ...TORONTO }, fakes);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(state.settled).toBe(false);
    expect(fakes.noaa.getNWPSGaugesInBoundingBox).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1 + MARGIN_MS);
    expect(state.settled).toBe(true);
    await pending;

    routedNwps(fakes);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('d. a queue wait past the cap yields at exactly the cap, not before', async () => {
    const fakes = buildFakes();
    fakes.nominatim = queuedNominatim({ reports: [20_000], answerAfterMs: null }).service;

    const { state, pending } = startCall({ ...TORONTO }, fakes);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(state.settled).toBe(false);
    expect(fakes.noaa.getNWPSGaugesInBoundingBox).not.toHaveBeenCalled();
    // The cap tick itself (15,000 ms) starts NWPS and settles the call.
    await vi.advanceTimersByTimeAsync(1);
    expect(state.settled).toBe(true);
    await pending;

    routedNwps(fakes);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('e1. a report after the lookup settled re-arms nothing', async () => {
    const fakes = buildFakes();
    const fake = queuedNominatim({ answerAfterMs: 0 });
    fakes.nominatim = fake.service;

    await callRiverConditions({ ...TORONTO }, fakes);
    routedEccc(fakes);
    expect(vi.getTimerCount()).toBe(0);
    expect(fake.observers).toHaveLength(1);
    fake.observers[0](5_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('e2. a queued lookup that settles inside its deadline leaves no timer armed', async () => {
    const fakes = buildFakes();
    fakes.nominatim = queuedNominatim({ reports: [500], answerAfterMs: 200 }).service;

    const { state, pending } = startCall({ ...TORONTO }, fakes);
    await vi.advanceTimersByTimeAsync(200 + MARGIN_MS);
    expect(state.settled).toBe(true);
    await pending;

    routedEccc(fakes);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('e3. a second report does not move the deadline', async () => {
    const fakes = buildFakes();
    fakes.nominatim = queuedNominatim({ reports: [2_000, 8_000], answerAfterMs: null }).service;

    const { state, pending } = startCall({ ...TORONTO }, fakes);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1 + MARGIN_MS);
    expect(state.settled).toBe(true);
    await pending;

    routedNwps(fakes);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('e4. a report that arrives late is measured from the call, not from the report', async () => {
    const fakes = buildFakes();
    const fake = queuedNominatim({ answerAfterMs: null });
    fakes.nominatim = fake.service;

    const { state, pending } = startCall({ ...TORONTO }, fakes);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fake.observers).toHaveLength(1);
    fake.observers[0](2_000);
    // Deadline: 3 s + 2 s from the call (5 s), not 5 s from the report (6 s).
    await vi.advanceTimersByTimeAsync(3_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1 + MARGIN_MS);
    expect(state.settled).toBe(true);
    await pending;

    routedNwps(fakes);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('e5. a civil-clock step between the call and the report does not move the deadline (codex-B1)', async () => {
    const fakes = buildFakes();
    const fake = queuedNominatim({ answerAfterMs: null });
    fakes.nominatim = fake.service;

    const { state, pending } = startCall({ ...TORONTO }, fakes);
    await vi.advanceTimersByTimeAsync(1_000);
    // Civil time jumps 60 s forward; the monotonic clock and the timers do not.
    vi.setSystemTime(Date.now() + 60_000);
    expect(fake.observers).toHaveLength(1);
    fake.observers[0](2_000);
    // Still 5 s from the call by the monotonic clock: not settled at 4,999 ms, settled at 5,000 ms.
    await vi.advanceTimersByTimeAsync(3_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.settled).toBe(true);
    await pending;

    routedNwps(fakes);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('f. the deadline log line: queued carries deadlineMs and queueWaitMs, unqueued exactly { deadlineMs: 3000 }', async () => {
    const info = vi.spyOn(logger, 'info');
    const deadlineFields = () => info.mock.calls.filter(c => c[0] === DEADLINE_LOG).map(c => c[1]);

    const queued = buildFakes();
    queued.nominatim = queuedNominatim({ reports: [2_000.6], answerAfterMs: null }).service;
    const q = startCall({ ...TORONTO }, queued);
    await vi.advanceTimersByTimeAsync(5_001 + MARGIN_MS);
    expect(q.state.settled).toBe(true);
    await q.pending;
    expect(deadlineFields()).toEqual([{ deadlineMs: 5_001, queueWaitMs: 2_001 }]);

    info.mockClear();
    const unqueued = buildFakes();
    unqueued.nominatim = queuedNominatim({ answerAfterMs: null }).service;
    const u = startCall({ ...TORONTO }, unqueued);
    await vi.advanceTimersByTimeAsync(CANADA_ARM_LOOKUP_DEADLINE_MS + MARGIN_MS);
    expect(u.state.settled).toBe(true);
    await u.pending;
    expect(deadlineFields()).toEqual([{ deadlineMs: CANADA_ARM_LOOKUP_DEADLINE_MS }]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('four concurrent cold calls through the real NominatimService and spacer', () => {
  it('g. Toronto, Mississauga, Brampton and Markham all route to ECCC; four requests one interval apart', async () => {
    // Built before the fake timers (G133). The spacer's clock is the faked Date and its sleep
    // the faked setTimeout: one monotonic clock that moves with the faked timers (G155).
    const spacer = new RequestSpacer(NOMINATIM_MIN_INTERVAL_MS, {
      now: () => Date.now(),
      sleep: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
    });
    const nominatim = new NominatimService({ spacer });
    const requestTimes: number[] = [];
    const get = vi
      .spyOn((nominatim as unknown as { client: AxiosInstance }).client, 'get')
      .mockImplementation(() => {
        requestTimes.push(Date.now());
        return new Promise(resolve =>
          setTimeout(() => resolve({ data: { address: { country_code: 'ca' } } }), 200)
        );
      });

    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(FROZEN_NOW);
    const t0 = Date.now();

    const calls = GTA_POINTS.map(point => {
      const fakes: Fakes = { ...buildFakes([]), nominatim };
      return { fakes, ...startCall({ ...point }, fakes) };
    });
    await vi.advanceTimersByTimeAsync(3 * NOMINATIM_MIN_INTERVAL_MS + 200 + MARGIN_MS);
    for (const c of calls) expect(c.state.settled).toBe(true);
    await Promise.all(calls.map(c => c.pending));

    const routes = calls.map(c =>
      c.fakes.eccc.getStations.mock.calls.length === 1 &&
      c.fakes.noaa.getNWPSGaugesInBoundingBox.mock.calls.length === 0
        ? 'eccc'
        : 'nwps'
    );
    expect(routes).toEqual(['eccc', 'eccc', 'eccc', 'eccc']);
    expect(get).toHaveBeenCalledTimes(4);
    expect(requestTimes.map(t => t - t0)).toEqual([0, 1_000, 2_000, 3_000]);
    expect(vi.getTimerCount()).toBe(0);
  });

  /** A real service whose every reverse request fails 200 ms after it starts. */
  function failingNominatim() {
    const spacer = new RequestSpacer(NOMINATIM_MIN_INTERVAL_MS, {
      now: () => Date.now(),
      sleep: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
    });
    const nominatim = new NominatimService({ spacer });
    const requestTimes: number[] = [];
    const get = vi
      .spyOn((nominatim as unknown as { client: AxiosInstance }).client, 'get')
      .mockImplementation(() => {
        requestTimes.push(Date.now());
        return new Promise((_resolve, reject) =>
          setTimeout(() => reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })), 200)
        );
      });
    return { spacer, nominatim, get, requestTimes };
  }

  /**
   * What NWPS renders for an empty list at TORONTO when the country lookup failed: the
   * unconfirmed-coverage disclosure (row 238), never the in-coverage advice, because a
   * failed lookup is an unknown country and the isInUS boxes hold Toronto.
   */
  const TORONTO_EMPTY_FAILED_LOOKUP =
    '# River Conditions Report\n\n' +
    '**Location:** 43.6500, -79.3800\n' +
    '**Search Radius:** 50 km (31.1 miles)\n\n' +
    '**No gauges were returned within 50 km, but this location could not be confirmed as inside NWPS coverage.**\n\n' +
    'The country lookup failed, so the server could not confirm that this point is in the United States or Puerto Rico, ' +
    "where NOAA's National Water Prediction Service gauges rivers. An empty answer here is not an all-clear.\n\n" +
    'If this location is in the United States, no NWPS gauge is within 50 km, and a larger `radius` may find one.\n\n' +
    'Use `source: "openmeteo"` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.\n' +
    '\n---\n' +
    '*Data source: NOAA National Water Prediction Service (NWPS)*\n' +
    '*River conditions are updated hourly. Always consult official sources for critical decisions.*\n';

  it('h. a lookup queued 4 s that fails 0.2 s after its slot, NWPS empty: one reverse request, failed-join text (codex-B2)', async () => {
    const { spacer, nominatim, get, requestTimes } = failingNominatim();

    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(FROZEN_NOW);
    const t0 = Date.now();
    // Four other requests hold the slots at 0, 1, 2 and 3 s, so this lookup is reported a 4 s wait.
    for (let i = 0; i < 4; i++) void spacer.reserve();

    const fakes: Fakes = { ...buildFakes([]), nominatim };
    const { state, pending } = startCall({ ...TORONTO }, fakes);
    await vi.advanceTimersByTimeAsync(4_199);
    expect(state.settled).toBe(false);
    expect(fakes.noaa.getNWPSGaugesInBoundingBox).not.toHaveBeenCalled();
    // The failure at 4.2 s routes to NWPS; its empty list renders with no second lookup.
    await vi.advanceTimersByTimeAsync(1);
    expect(state.settled).toBe(true);
    const result = await pending;
    // Long enough for a second request at the next slot (5 s) to start and fail.
    await vi.advanceTimersByTimeAsync(5_000);

    routedNwps(fakes);
    expect(get).toHaveBeenCalledTimes(1);
    expect(requestTimes.map(t => t - t0)).toEqual([4_000]);
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toBe(TORONTO_EMPTY_FAILED_LOOKUP);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('i. control: an unqueued lookup that fails, NWPS empty, still asks again (request count unchanged)', async () => {
    const { nominatim, get, requestTimes } = failingNominatim();

    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(FROZEN_NOW);
    const t0 = Date.now();

    const fakes: Fakes = { ...buildFakes([]), nominatim };
    const { state, pending } = startCall({ ...TORONTO }, fakes);
    // First request at 0 fails at 0.2 s; the empty branch asks again at the next slot (1 s), which fails at 1.2 s.
    await vi.advanceTimersByTimeAsync(1_200);
    expect(state.settled).toBe(true);
    const result = await pending;

    routedNwps(fakes);
    expect(get).toHaveBeenCalledTimes(2);
    expect(requestTimes.map(t => t - t0)).toEqual([0, 1_000]);
    expect(result.content[0].text).toBe(TORONTO_EMPTY_FAILED_LOOKUP);
    expect(vi.getTimerCount()).toBe(0);
  });
});
