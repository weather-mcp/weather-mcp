/**
 * Unit tests for the pre-warm capacity/coverage contract added in commit 5c3e22f
 * (issue #81, T1): `prewarmLocation` must never evict an existing subscription to make
 * room for itself, must skip a location whole (stamping nothing) when it does not fully
 * fit, must never open a second MQTT client while mqtt.js is already reconnecting one,
 * must be a silent no-op network call when everything it needs is already subscribed,
 * and two concurrent pre-warms must not jointly push the subscription count past the cap.
 * The query path (prewarm undefined) is explicitly NOT changed by that commit, and
 * contract 2 here pins that it still evicts.
 *
 * Mechanism: `vi.doMock('mqtt', ...)` + `vi.resetModules()` + a fresh dynamic
 * `import('../../src/services/blitzortung.js')` per test (the pattern in
 * tests/unit/mqtt-optional.test.ts and tests/unit/lightning-feed-outage.test.ts), so the
 * subscription maps, the mqtt module memo, and the constructor's two setIntervals all
 * start fresh. Nothing here reaches a real broker or the real `mqtt` package.
 *
 * Geometry: the fixtures are points whose tile sets do not depend on how the tiler chooses tiles
 * (a circle test or a tile-centre test give the same sets), so the contracts stay about capacity:
 *   - 60 points (`SINGLES` below) that each resolve to exactly ONE geohash at radius 50 km, all
 *     mutually distinct and none colliding with the reserved areas below — used to fill the
 *     subscription cap to an exact, known count one geohash at a time.
 *   - Two 9-geohash areas at radius 175 km, `NINE_A` and `NINE_B`, each centred on a tile centre,
 *     whose geohash sets are disjoint from each other and from every SINGLES tile — used for the
 *     "whole location" pre-warm contracts and the concurrent-overflow contract.
 *   - A third 9-geohash area, `NINE_C`, one of whose nine tiles ('2dq') is *also* produced, alone,
 *     by `SHARED_OLD` at a much smaller radius (50 km, same geohash string, exact precision match)
 *     — used for contract 3's overlap case.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { calculateGeohashSubscriptions } from '../../src/utils/geohash.js';
import { createFakeMqttClient } from '../helpers/fakeMqttClient.js';

/** A present `mqtt` module stub whose `connect()` returns the given fake client. */
function createPresentMqttModule(client: ReturnType<typeof createFakeMqttClient>) {
  const connect = vi.fn(() => client);
  return { esModule: { default: { connect } }, connect };
}

/**
 * Re-import blitzortung.js (and the logger singleton, for spies to observe the same
 * instance — G21) from a clean module registry. The constructor's two setIntervals
 * are now unref'd, so they no longer hold the event loop open — but a fresh import
 * under vi.resetModules() still arms two live timers per import, so this stays
 * wrapped in fake timers to land them on the fake clock and abandon them there
 * rather than leaking real timers (G21 rule 3); the test body then switches to its
 * own fake timers for the 10s accumulation wait and the LRU-ordering advances.
 */
async function importFreshBlitzortung() {
  vi.useFakeTimers();
  vi.resetModules();
  try {
    const blitzortungModule = await import('../../src/services/blitzortung.js');
    const loggerModule = await import('../../src/utils/logger.js');
    return {
      ...blitzortungModule,
      logger: loggerModule.logger
    };
  } finally {
    vi.useRealTimers();
  }
}

// ---------------------------------------------------------------------------
// Geometry fixtures — see file header. The guard test below checks their tile counts.
// ---------------------------------------------------------------------------

/** Nine geohashes at radius 175km: 2dh 2dj 2dk 2dm 2dn 2dq 2ds 2dt 2dw. */
const NINE_A = { lat: -31.5234375, lon: -150, radius: 175 };
/** Nine geohashes at radius 175km: 2f0 2f1 2f2 2f3 2f4 2f6 2f8 2f9 2fd — disjoint from NINE_A. */
const NINE_B = { lat: -31.5234375, lon: -144.375, radius: 175 };
/** Nine geohashes at radius 175km: 2dn 2dp 2dq 2dr 2dw 2dx 2f0 2f2 2f8 — includes '2dq', shared with SHARED_OLD. */
const NINE_C = { lat: -31.5234375, lon: -147.1875, radius: 175 };
/** Resolves to exactly {'2dq'} at radius 50km, one of NINE_C's tiles. */
const SHARED_OLD = { lat: -31.640625, lon: -148.359375, radius: 50 };

/**
 * 60 points, each resolving to exactly ONE geohash at radius 50 km, all mutually distinct and
 * disjoint from every nine-tile area. Used to fill the subscription cap to an exact, known count
 * one geohash at a time. Each is the centre of every fourth precision-3 tile along one row just
 * north of the equator, so the 50 km circle stays well inside its own tile: a tiler that tests the
 * circle and one that tests tile centres give the same set. The guard test below holds that.
 */
const SINGLE_RADIUS_KM = 50;
const SINGLES: Array<{ lat: number; lon: number }> = Array.from({ length: 60 }, (_, i) => ({
  lat: 0.703125,
  lon: -180 + (4 * i + 0.5) * 1.40625
}));

type Outcome = { status?: 'subscribed' | 'refreshed' | 'skipped-capacity' | 'skipped-reconnecting' };

/**
 * Sequential QUERY fill: each call fully completes (including its 10s accumulation wait)
 * before the next starts, so each point's subscription timestamp is strictly later than
 * the previous one's — required for the LRU-ordering proof in contract 3.
 */
async function fillWithQueries(
  service: { getLightningStrikes: (lat: number, lon: number, radiusKm: number, timeWindow: number) => Promise<unknown> },
  points: Array<{ lat: number; lon: number }>,
  count: number
): Promise<void> {
  for (let i = 0; i < count; i++) {
    const { lat, lon } = points[i];
    const pending = service.getLightningStrikes(lat, lon, SINGLE_RADIUS_KM, 60);
    await vi.advanceTimersByTimeAsync(10000);
    await pending;
  }
}

/** Sequential PRE-WARM fill: no 10s accumulation wait, so this is much cheaper than a query fill. */
async function fillWithPrewarm(
  service: { prewarmLocation: (lat: number, lon: number, radiusKm: number) => Promise<void> },
  points: Array<{ lat: number; lon: number }>,
  count: number
): Promise<void> {
  for (let i = 0; i < count; i++) {
    const { lat, lon } = points[i];
    await service.prewarmLocation(lat, lon, SINGLE_RADIUS_KM);
    await vi.advanceTimersByTimeAsync(1000); // strictly increasing timestamps between fills
  }
}

afterEach(() => {
  vi.doUnmock('mqtt');
  vi.restoreAllMocks();
});

describe('lightning pre-warm capacity & coverage contracts (blitzortung.ts)', () => {
  it('guard: the fixture points resolve to the tile counts the contracts rely on', () => {
    const singleTiles = SINGLES.map(p => Array.from(calculateGeohashSubscriptions(p.lat, p.lon, SINGLE_RADIUS_KM)));
    expect(SINGLES).toHaveLength(60);
    for (const tiles of singleTiles) {
      expect(tiles).toHaveLength(1);
    }
    expect(new Set(singleTiles.flat()).size).toBe(60);
    for (const area of [NINE_A, NINE_B, NINE_C]) {
      expect(calculateGeohashSubscriptions(area.lat, area.lon, area.radius).size).toBe(9);
    }
  });

  it('contract 1: prewarm never evicts to make room — it skips the whole location and leaves earlier coverage untouched', async () => {
    const client = createFakeMqttClient();
    vi.doMock('mqtt', () => createPresentMqttModule(client).esModule);
    const { blitzortungService } = await importFreshBlitzortung();

    vi.useFakeTimers();
    try {
      await fillWithQueries(blitzortungService, SINGLES, 50);
      expect(client.subscribe).toHaveBeenCalledTimes(50);
      expect(client.unsubscribe).not.toHaveBeenCalled();

      const coverageBefore = blitzortungService.getCoverageStart(SINGLES[0].lat, SINGLES[0].lon, SINGLE_RADIUS_KM);
      expect(coverageBefore).not.toBeNull();

      const outcome: Outcome = {};
      await blitzortungService.prewarmLocation(NINE_A.lat, NINE_A.lon, NINE_A.radius, outcome);

      expect(outcome.status).toBe('skipped-capacity');
      // Never evicts: no new subscribe call, and never touches unsubscribe at all.
      expect(client.subscribe).toHaveBeenCalledTimes(50);
      expect(client.unsubscribe).not.toHaveBeenCalled();
      // Nothing of NINE_A got stamped.
      expect(blitzortungService.getCoverageStart(NINE_A.lat, NINE_A.lon, NINE_A.radius)).toBeNull();

      const coverageAfter = blitzortungService.getCoverageStart(SINGLES[0].lat, SINGLES[0].lon, SINGLE_RADIUS_KM);
      expect(coverageAfter).not.toBeNull();
      expect(coverageAfter!.getTime()).toBe(coverageBefore!.getTime());
    } finally {
      vi.useRealTimers();
    }
  });

  it("contract 2: a query at a new point still evicts (today's behaviour, pinned)", async () => {
    const client = createFakeMqttClient();
    vi.doMock('mqtt', () => createPresentMqttModule(client).esModule);
    const { blitzortungService } = await importFreshBlitzortung();

    vi.useFakeTimers();
    try {
      await fillWithQueries(blitzortungService, SINGLES, 50);
      expect(client.unsubscribe).not.toHaveBeenCalled();

      const newPoint = SINGLES[50]; // distinct from the 50 fillers above
      const pending = blitzortungService.getLightningStrikes(newPoint.lat, newPoint.lon, SINGLE_RADIUS_KM, 60);
      await vi.advanceTimersByTimeAsync(10000);
      await pending;

      expect(client.unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('contract 3: a partial-fit prewarm stamps none of its geohashes, including one shared with an existing subscription — the shared one stays LRU-oldest', async () => {
    const client = createFakeMqttClient();
    vi.doMock('mqtt', () => createPresentMqttModule(client).esModule);
    const { blitzortungService } = await importFreshBlitzortung();

    vi.useFakeTimers();
    try {
      // The OLD subscription: resolves to exactly geohash '2dq', one of NINE_C's nine tiles,
      // and is the very first thing subscribed — so it is the oldest by construction.
      const oldPending = blitzortungService.getLightningStrikes(SHARED_OLD.lat, SHARED_OLD.lon, SHARED_OLD.radius, 60);
      await vi.advanceTimersByTimeAsync(10000);
      await oldPending;

      // 49 fillers, each strictly newer than '2dq' and than each other (fillWithQueries
      // serializes with a 10s gap per call).
      await fillWithQueries(blitzortungService, SINGLES, 49);

      expect(client.subscribe).toHaveBeenCalledTimes(50); // 1 old + 49 fillers
      expect(client.unsubscribe).not.toHaveBeenCalled();

      // NINE_C needs 8 NEW geohashes ('2dq' is already subscribed): 50 + 8 = 58 > 50 cap.
      const outcome: Outcome = {};
      await blitzortungService.prewarmLocation(NINE_C.lat, NINE_C.lon, NINE_C.radius, outcome);
      expect(outcome.status).toBe('skipped-capacity');
      expect(client.subscribe).toHaveBeenCalledTimes(50); // no new subscribe call at all

      // A subsequent query-driven eviction must still pick '2dq' first. If the skipped
      // prewarm had restamped '2dq' (even though it changed nothing else), '2dq' would no
      // longer be the oldest and this would evict a filler instead.
      const newPoint = SINGLES[49]; // unused by the 49-filler fill above
      const evictPending = blitzortungService.getLightningStrikes(newPoint.lat, newPoint.lon, SINGLE_RADIUS_KM, 60);
      await vi.advanceTimersByTimeAsync(10000);
      await evictPending;

      expect(client.unsubscribe).toHaveBeenCalledTimes(1);
      const evictedTopics = client.unsubscribe.mock.calls[0][0] as string[];
      expect(evictedTopics).toEqual(['blitzortung/1.1/2/d/q/#']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('contract 4: a second prewarm at the same location is a silent, network-free refresh', async () => {
    const client = createFakeMqttClient();
    vi.doMock('mqtt', () => createPresentMqttModule(client).esModule);
    const { blitzortungService, logger } = await importFreshBlitzortung();
    const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => {});

    vi.useFakeTimers();
    try {
      const first: Outcome = {};
      await blitzortungService.prewarmLocation(NINE_A.lat, NINE_A.lon, NINE_A.radius, first);
      expect(first.status).toBe('subscribed');
      expect(client.subscribe).toHaveBeenCalledTimes(1);
      expect(infoSpy).toHaveBeenCalled();

      const coverageBefore = blitzortungService.getCoverageStart(NINE_A.lat, NINE_A.lon, NINE_A.radius);
      expect(coverageBefore).not.toBeNull();

      infoSpy.mockClear();
      const second: Outcome = {};
      await blitzortungService.prewarmLocation(NINE_A.lat, NINE_A.lon, NINE_A.radius, second);

      expect(second.status).toBe('refreshed');
      expect(client.subscribe).toHaveBeenCalledTimes(1); // no new network call
      expect(infoSpy).not.toHaveBeenCalled(); // silent

      const coverageAfter = blitzortungService.getCoverageStart(NINE_A.lat, NINE_A.lon, NINE_A.radius);
      expect(coverageAfter).not.toBeNull();
      expect(coverageAfter!.getTime()).toBe(coverageBefore!.getTime());
    } finally {
      vi.useRealTimers();
    }
  });

  it('contract 5: while mqtt.js is reconnecting, neither prewarm nor a query opens a second client', async () => {
    const client = createFakeMqttClient();
    const { esModule, connect } = createPresentMqttModule(client);
    vi.doMock('mqtt', () => esModule);
    const { blitzortungService } = await importFreshBlitzortung();

    vi.useFakeTimers();
    try {
      // Establish a connection.
      await blitzortungService.prewarmLocation(SINGLES[0].lat, SINGLES[0].lon, SINGLE_RADIUS_KM);
      expect(connect).toHaveBeenCalledTimes(1);

      // The broker drops: isConnected -> false, but `client` remains (mqtt.js reconnects it).
      client.emit('close');

      const outcome: Outcome = {};
      await blitzortungService.prewarmLocation(SINGLES[1].lat, SINGLES[1].lon, SINGLE_RADIUS_KM, outcome);
      expect(outcome.status).toBe('skipped-reconnecting');
      expect(connect).toHaveBeenCalledTimes(1); // no second client opened

      // A query in the same state waits on the SAME client for its next connect (RF-24); it
      // never opens a second one. This fake never reconnects, so the wait runs out at the
      // connect timeout (30 s) and the query degrades as `connect_timeout`.
      const pending = blitzortungService.getLightningStrikes(SINGLES[2].lat, SINGLES[2].lon, SINGLE_RADIUS_KM, 60);
      await vi.advanceTimersByTimeAsync(30000);
      const result = await pending;
      expect(connect).toHaveBeenCalledTimes(1);
      expect(blitzortungService.getFeedFailure(result)?.reason).toBe('connect_timeout');
    } finally {
      vi.useRealTimers();
    }
  });

  it('contract 6: two concurrent prewarms for disjoint 9-geohash areas cannot jointly overflow the cap', async () => {
    const client = createFakeMqttClient();
    vi.doMock('mqtt', () => createPresentMqttModule(client).esModule);
    const { blitzortungService } = await importFreshBlitzortung();

    vi.useFakeTimers();
    try {
      // Baseline: 41 distinct single-geohash subscriptions. Cap is 50, so there is room for
      // exactly one more 9-geohash area (41 + 9 = 50) but not two (41 + 18 = 59). Built with
      // prewarm rather than queries: only the eventual concurrency matters here, and prewarm
      // skips the 10s accumulation wait.
      await fillWithPrewarm(blitzortungService, SINGLES, 41);
      expect(client.subscribe).toHaveBeenCalledTimes(41);

      const outcomeA: Outcome = {};
      const outcomeB: Outcome = {};
      await Promise.all([
        blitzortungService.prewarmLocation(NINE_A.lat, NINE_A.lon, NINE_A.radius, outcomeA),
        blitzortungService.prewarmLocation(NINE_B.lat, NINE_B.lon, NINE_B.radius, outcomeB)
      ]);

      const statuses = [outcomeA.status, outcomeB.status].sort();
      expect(statuses).toEqual(['skipped-capacity', 'subscribed']);

      // Total topics ever subscribed minus ever unsubscribed must never exceed the cap —
      // computed from the mock's own call log, not from a private field.
      const subscribedTopics = client.subscribe.mock.calls.reduce(
        (total, call) => total + (call[0] as string[]).length,
        0
      );
      const unsubscribedTopics = client.unsubscribe.mock.calls.reduce(
        (total, call) => total + (call[0] as string[]).length,
        0
      );
      expect(subscribedTopics - unsubscribedTopics).toBeLessThanOrEqual(50);
      expect(subscribedTopics - unsubscribedTopics).toBe(50); // exactly: 41 baseline + one 9-tile area
    } finally {
      vi.useRealTimers();
    }
  });

  it('contract 7: the refresh interval derives from, and stays below, the idle threshold', async () => {
    // No mqtt mock needed — the constructor never touches mqtt, and this test never calls a
    // method that would.
    const { PREWARM_REFRESH_INTERVAL_MS, SUBSCRIPTION_IDLE_THRESHOLD_MS } = await importFreshBlitzortung();

    expect(PREWARM_REFRESH_INTERVAL_MS).toBeLessThan(SUBSCRIPTION_IDLE_THRESHOLD_MS);
    expect(PREWARM_REFRESH_INTERVAL_MS).toBe(SUBSCRIPTION_IDLE_THRESHOLD_MS / 2);
  });
});
