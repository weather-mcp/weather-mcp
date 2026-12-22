/**
 * Query-path LRU eviction in `src/services/blitzortung.ts` (L14):
 *
 *  - only the excess over the cap is evicted, never the count of new geohashes;
 *  - a geohash the current request needs is never a candidate, so the queried area keeps its
 *    first-subscribed stamp (its coverage start);
 *  - the capacity check, eviction and staging are one synchronous run, so two concurrent queries
 *    cannot jointly exceed the cap, and the UNSUBACK is never awaited (G20);
 *  - a synchronous throw from `unsubscribe` is logged with name and code only and the query goes on.
 *
 * Harness copied from `blitzortung-prune.test.ts` (SINGLES, runQuery, fillWithQueries,
 * holdUnsubscribes) and `lightning-prewarm-service.test.ts` (NINE_C, SHARED_OLD); never imported,
 * because importing a test file runs its suites. Fake timers go on before the fresh import (G133);
 * time moves only by `advanceTimersByTimeAsync` (G107).
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { calculateGeohashSubscriptions } from '../../src/utils/geohash.js';
import { createFakeMqttClient } from '../helpers/fakeMqttClient.js';

type FakeClient = ReturnType<typeof createFakeMqttClient>;

async function importFreshModulesKeepingTimers() {
  vi.resetModules();
  const blitzortungModule = await import('../../src/services/blitzortung.js');
  const loggerModule = await import('../../src/utils/logger.js');
  return { ...blitzortungModule, logger: loggerModule.logger };
}

type Fresh = Awaited<ReturnType<typeof importFreshModulesKeepingTimers>>;

function geohashesFor(latitude: number, longitude: number, radiusKm: number): string[] {
  return Array.from(calculateGeohashSubscriptions(latitude, longitude, radiusKm));
}

function topicOf(geohash: string): string {
  return `blitzortung/1.1/${geohash.split('').join('/')}/#`;
}

/**
 * 60 points, each resolving to exactly ONE geohash at radius 50 km, all mutually distinct and
 * disjoint from every nine-tile area below. Used to fill the subscription cap to an exact, known count
 * one geohash at a time. Each is the centre of every fourth precision-3 tile along one row just
 * north of the equator, so the 50 km circle stays well inside its own tile: a tiler that tests the
 * circle and one that tests tile centres give the same set. The guard test below holds that.
 */
const SINGLE_RADIUS_KM = 50;
const SINGLES: Array<{ lat: number; lon: number }> = Array.from({ length: 60 }, (_, i) => ({
  lat: 0.703125,
  lon: -180 + (4 * i + 0.5) * 1.40625
}));

/** Nine geohashes at radius 175 km: 2dn 2dp 2dq 2dr 2dw 2dx 2f0 2f2 2f8. */
const NINE_C = { lat: -31.5234375, lon: -147.1875, radius: 175 };
/** Exactly {'2dq'} at radius 50 km, one of NINE_C's tiles. */
const SHARED_OLD = { lat: -31.640625, lon: -148.359375, radius: 50 };
/** Nine geohashes at radius 175 km; shares six with NINE_C and adds '2dj', '2dm', '2dt'. */
const NINE_C_NORTH = { lat: -31.5234375, lon: -148.59375, radius: 175 };

type Area = { lat: number; lon: number; radius: number };

const SENTINEL = 'SENTINEL-BROKER mqtt://sentinel.invalid:1883';

function sentinelError(): NodeJS.ErrnoException {
  const e: NodeJS.ErrnoException = new Error(SENTINEL);
  e.code = 'ESENTINEL';
  return e;
}

function startQuery(fresh: Fresh, a: Area) {
  return fresh.blitzortungService.getLightningStrikes(a.lat, a.lon, a.radius, 60);
}

async function runQuery(fresh: Fresh, a: Area) {
  const pending = startQuery(fresh, a);
  await vi.advanceTimersByTimeAsync(10_000);
  return pending;
}

const single = (i: number): Area => ({ lat: SINGLES[i].lat, lon: SINGLES[i].lon, radius: SINGLE_RADIUS_KM });

async function fillWithQueries(fresh: Fresh, count: number, from = 0): Promise<void> {
  for (let i = from; i < from + count; i++) {
    await runQuery(fresh, single(i));
  }
}

async function setup() {
  const client = createFakeMqttClient();
  vi.doMock('mqtt', () => ({ default: { connect: vi.fn(() => client) } }));
  vi.useFakeTimers();
  const fresh = await importFreshModulesKeepingTimers();
  const spies = {
    debug: vi.spyOn(fresh.logger, 'debug').mockImplementation(() => {}),
    info: vi.spyOn(fresh.logger, 'info').mockImplementation(() => {}),
    warn: vi.spyOn(fresh.logger, 'warn').mockImplementation(() => {}),
    error: vi.spyOn(fresh.logger, 'error').mockImplementation(() => {})
  };
  return { client, fresh, spies };
}

function holdUnsubscribes(client: FakeClient) {
  const held: Array<(error: Error | null) => void> = [];
  client.unsubscribe.mockImplementation((_topics: string[], cb: (error: Error | null) => void) => {
    held.push(cb);
  });
  return held;
}

function unsubscribedTopics(client: FakeClient, fromCall = 0): string[] {
  return client.unsubscribe.mock.calls.slice(fromCall).flatMap(c => c[0] as string[]);
}

/** Topics subscribed minus topics unsubscribed, over the whole call log. */
function liveTopicCount(client: FakeClient): number {
  const subscribed = client.subscribe.mock.calls.reduce((n, c) => n + (c[0] as string[]).length, 0);
  return subscribed - unsubscribedTopics(client).length;
}

/** The same count, sampled after every `subscribe` call, in call order across both mocks. */
function liveCountAtEachSubscribe(client: FakeClient): number[] {
  const events = [
    ...client.subscribe.mock.calls.map((c, i) => ({
      order: client.subscribe.mock.invocationCallOrder[i], delta: (c[0] as string[]).length, sub: true
    })),
    ...client.unsubscribe.mock.calls.map((c, i) => ({
      order: client.unsubscribe.mock.invocationCallOrder[i], delta: -(c[0] as string[]).length, sub: false
    }))
  ].sort((a, b) => a.order - b.order);
  const samples: number[] = [];
  let live = 0;
  for (const e of events) {
    live += e.delta;
    if (e.sub) {
      samples.push(live);
    }
  }
  return samples;
}

function subscribedGeohashes(fresh: Fresh): Map<string, number> {
  return (fresh.blitzortungService as unknown as { subscribedGeohashes: Map<string, number> }).subscribedGeohashes;
}

afterEach(() => {
  vi.doUnmock('mqtt');
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Query-path eviction', () => {
  it('guard: the fixture points resolve to the tile counts the tests rely on', () => {
    const singleTiles = SINGLES.map(p => Array.from(calculateGeohashSubscriptions(p.lat, p.lon, SINGLE_RADIUS_KM)));
    expect(SINGLES).toHaveLength(60);
    for (const tiles of singleTiles) {
      expect(tiles).toHaveLength(1);
    }
    expect(new Set(singleTiles.flat()).size).toBe(60);
    for (const area of [NINE_C, NINE_C_NORTH]) {
      expect(geohashesFor(area.lat, area.lon, area.radius)).toHaveLength(9);
    }
  });

  it("never evicts the request's own geohashes, and keeps their coverage start", async () => {
    const { client, fresh } = await setup();
    await runQuery(fresh, SHARED_OLD); // '2dq' is now the oldest subscription
    const stamp = fresh.blitzortungService.getCoverageStart(SHARED_OLD.lat, SHARED_OLD.lon, SHARED_OLD.radius);
    expect(stamp).not.toBeNull();
    await fillWithQueries(fresh, 49);
    expect(liveTopicCount(client)).toBe(50);

    await runQuery(fresh, NINE_C); // 8 new: '2dq' is already subscribed

    const evicted = unsubscribedTopics(client);
    expect(evicted).toHaveLength(8);
    expect(evicted).not.toContain(topicOf('2dq'));
    expect(evicted).toEqual(Array.from({ length: 8 }, (_, i) => topicOf(geohashesFor(SINGLES[i].lat, SINGLES[i].lon, SINGLE_RADIUS_KM)[0])));
    expect(fresh.blitzortungService.getCoverageStart(SHARED_OLD.lat, SHARED_OLD.lon, SHARED_OLD.radius))
      .toEqual(stamp);
    expect(liveTopicCount(client)).toBe(50);
  });

  it('evicts exactly the excess over the cap, oldest first', async () => {
    const { client, fresh } = await setup();
    await fillWithQueries(fresh, 45);

    await runQuery(fresh, NINE_C); // 45 + 9 = 54: an excess of 4

    expect(unsubscribedTopics(client)).toEqual(
      [0, 1, 2, 3].map(i => topicOf(geohashesFor(SINGLES[i].lat, SINGLES[i].lon, SINGLE_RADIUS_KM)[0]))
    );
    expect(liveTopicCount(client)).toBe(50);
  });

  it('evicts nothing when the request fits under the cap', async () => {
    const { client, fresh } = await setup();
    await fillWithQueries(fresh, 41);

    await runQuery(fresh, NINE_C); // 41 + 9 = 50

    expect(client.unsubscribe).not.toHaveBeenCalled();
    expect(liveTopicCount(client)).toBe(50);
  });

  it('two overlapping concurrent queries at a full cap never exceed it together', async () => {
    const { client, fresh } = await setup();
    await fillWithQueries(fresh, 50);
    const subscribeCallsBefore = client.subscribe.mock.calls.length;
    const unsubscribeCallsBefore = client.unsubscribe.mock.calls.length;

    const a = startQuery(fresh, NINE_C);
    const b = startQuery(fresh, NINE_C_NORTH);
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([a, b]);

    for (const live of liveCountAtEachSubscribe(client)) {
      expect(live).toBeLessThanOrEqual(50);
    }
    expect(liveTopicCount(client)).toBe(50);

    const concurrentSubscribed = new Set(client.subscribe.mock.calls.slice(subscribeCallsBefore).flatMap(c => c[0] as string[]));
    const concurrentUnsubscribed = unsubscribedTopics(client, unsubscribeCallsBefore);
    expect(concurrentUnsubscribed.length).toBeGreaterThan(0);
    for (const topic of concurrentUnsubscribed) {
      expect(concurrentSubscribed.has(topic)).toBe(false);
    }
  });

  it('does not wait on the UNSUBACK before subscribing the new area', async () => {
    const { client, fresh } = await setup();
    await fillWithQueries(fresh, 50);
    holdUnsubscribes(client); // never released
    const subscribeCallsBefore = client.subscribe.mock.calls.length;

    const pending = startQuery(fresh, NINE_C);
    await vi.advanceTimersByTimeAsync(100);

    const staged = client.subscribe.mock.calls.slice(subscribeCallsBefore).flatMap(c => c[0] as string[]);
    expect(staged.sort()).toEqual(geohashesFor(NINE_C.lat, NINE_C.lon, NINE_C.radius).map(topicOf).sort());

    await vi.advanceTimersByTimeAsync(10_000);
    await pending;
  });

  it('a synchronous unsubscribe throw is logged with name and code, and the query continues', async () => {
    const { client, fresh, spies } = await setup();
    await fillWithQueries(fresh, 50);
    client.unsubscribe.mockImplementation(() => {
      throw sentinelError();
    });

    const strikes = await runQuery(fresh, NINE_C);

    expect(Array.isArray(strikes)).toBe(true);
    const failures = spies.warn.mock.calls.filter(c => c[0] === 'Failed to unsubscribe from topics');
    expect(failures).toHaveLength(1);
    expect(failures[0][1]).toMatchObject({ name: 'Error', code: 'ESENTINEL' });
    expect(JSON.stringify(failures)).not.toContain('SENTINEL-BROKER');

    const tracked = subscribedGeohashes(fresh);
    for (let i = 0; i < 9; i++) {
      expect(tracked.has(geohashesFor(SINGLES[i].lat, SINGLES[i].lon, SINGLE_RADIUS_KM)[0])).toBe(false);
    }
    expect(tracked.size).toBe(50);
  });
});
