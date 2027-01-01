/**
 * Unit tests for the rule that a lightning tile counts as watched only while the broker accepts it:
 * the service subscribes again itself after a reconnect, reads one result per tile, and matches
 * each result to the newest request for that tile. A query whose area holds a refused or
 * unanswered tile reports a feed failure.
 *
 * Drives the REAL BlitzortungService with `mqtt` replaced by the shared fake client. The service and
 * the logger are imported in one `vi.resetModules()` epoch (G21), under fake timers that stay on, so
 * the 15-minute prune runs on the fake clock. Time moves only by `advanceTimersByTimeAsync` (G133).
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { calculateGeohashSubscriptions } from '../../src/utils/geohash.js';
import { createFakeMqttClient, type FakeMqttClient, type FakeSubscribeCallback } from '../helpers/fakeMqttClient.js';
// Not used here: loads the modules that `importRenders` re-imports in each epoch, so the first test
// that renders does not spend its own time limit on the transform of the whole handler tree.
import '../../src/handlers/lightningHandler.js';
import '../../src/handlers/weatherSummaryHandler.js';

const T0 = Date.parse('2026-03-01T12:00:00.000Z');
const MINUTE = 60_000;

interface Area {
  lat: number;
  lon: number;
  radiusKm: number;
}

/** Tiles dr57 and dr5k. */
const AREA_A: Area = { lat: 40.0, lon: -74.0, radiusKm: 10 };
/** Tiles 9qh0 and 9qh1. */
const AREA_B: Area = { lat: 34.0, lon: -118.0, radiusKm: 10 };
/** The tiles of AREA_A and dr55. */
const AREA_THREE: Area = { lat: 40.0, lon: -74.1, radiusKm: 10 };
/** The tiles of AREA_THREE and dr5h. */
const AREA_FOUR: Area = { lat: 40.0, lon: -74.2, radiusKm: 10 };

/** An area of exactly one tile; different numbers share none. */
function single(i: number): Area {
  return { lat: 0.703125, lon: -180 + (4 * i + 0.5) * 1.40625, radiusKm: 50 };
}

function topic(tile: string): string {
  return `blitzortung/1.1/${tile.split('').join('/')}/#`;
}

function tilesOf(area: Area): string[] {
  return Array.from(calculateGeohashSubscriptions(area.lat, area.lon, area.radiusKm));
}

function topicsOf(area: Area): string[] {
  return tilesOf(area).map(topic);
}

async function setup() {
  /** Topics the broker refuses from now on. */
  const refused = new Set<string>();
  const client = createFakeMqttClient({ grantFor: t => (refused.has(t) ? 128 : 0) });
  const mqttConnect = vi.fn<(url: string, options: Record<string, unknown>) => FakeMqttClient>(() => client);
  vi.doMock('mqtt', () => ({ default: { connect: mqttConnect } }));
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  vi.resetModules();
  const { blitzortungService: service } = await import('../../src/services/blitzortung.js');
  const { logger } = await import('../../src/utils/logger.js');
  vi.spyOn(logger, 'debug').mockImplementation(() => {});
  vi.spyOn(logger, 'info').mockImplementation(() => {});
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
  return { service, client, mqttConnect, refused, warn, error };
}

type Service = Awaited<ReturnType<typeof setup>>['service'];
type Bound = { boundedBy?: 'subscription' | 'connection' | 'buffer' };

function start(service: Service, area: Area, bound?: Bound): number | undefined {
  return service.getCoverageStart(area.lat, area.lon, area.radiusKm, bound)?.getTime();
}

function prewarm(service: Service, area: Area): Promise<void> {
  return service.prewarmLocation(area.lat, area.lon, area.radiusKm);
}

/** One query, through its 10 s collection window. */
async function query(service: Service, area: Area) {
  const pending = service.getLightningStrikes(area.lat, area.lon, area.radiusKm, 60);
  await vi.advanceTimersByTimeAsync(10_000);
  return pending;
}

function subscribeTopics(client: FakeMqttClient, from = 0): string[][] {
  return client.subscribe.mock.calls.slice(from).map(call => call[0]);
}

function unsubscribeTopics(client: FakeMqttClient, from = 0): string[][] {
  return client.unsubscribe.mock.calls.slice(from).map(call => call[0] as string[]);
}

function accept(topics: string[]): { granted: number[] } {
  return { granted: topics.map(() => 0) };
}

/** An error as mqtt.js reports a refusal: it carries every return code. */
function refusal(granted: number[]): Error {
  return Object.assign(new Error('Unspecified error'), { packet: { granted } });
}

/** Hold the answer of each `subscribe` that `matches`; the others are accepted at once. */
function holdSubscribes(client: FakeMqttClient, matches: (topics: string[]) => boolean = () => true) {
  const held: Array<{ topics: string[]; cb: FakeSubscribeCallback }> = [];
  client.subscribe.mockImplementation((topics: string[], cb: FakeSubscribeCallback) => {
    if (matches(topics)) {
      held.push({ topics, cb });
    } else {
      cb(null, [], accept(topics));
    }
  });
  return held;
}

const REFUSED_LINE = 'Lightning tiles refused by the broker after a reconnect';
const UNANSWERED_LINE = 'Lightning tiles not confirmed by the broker after a reconnect';
const UNDO_LINE = 'Failed to unsubscribe from the accepted part of a failed subscribe';

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('mqtt');
  vi.restoreAllMocks();
});

const AREA_FAILED_LINE = 'Lightning area not accepted by the broker during collection';

/** The two renders of a lightning answer, from the same module epoch as the service. No time moves here. */
async function importRenders() {
  const { handleGetLightningActivity } = await import('../../src/handlers/lightningHandler.js');
  const { handleGetWeatherSummary } = await import('../../src/handlers/weatherSummaryHandler.js');
  const textOf = async (pending: Promise<{ content: Array<{ text: string }> }>): Promise<string> =>
    (await pending).content[0].text;
  return {
    tool: (area: Area) =>
      textOf(
        handleGetLightningActivity(
          { latitude: area.lat, longitude: area.lon, radius: area.radiusKm, timeWindow: 60 },
          {} as never,
          {} as never
        )
      ),
    summary: (area: Area) =>
      textOf(
        handleGetWeatherSummary(
          { latitude: area.lat, longitude: area.lon, include: ['lightning'] },
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never
        )
      )
  };
}

/** Let a 10 s collection window finish. */
async function settle<T>(pending: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(10_000);
  return pending;
}

/** Start a query and leave it running. Wrapped, or the caller's `await` would wait for the query. */
async function startQuery(service: Service, area: Area) {
  const pending = service.getLightningStrikes(area.lat, area.lon, area.radiusKm, 60);
  await vi.advanceTimersByTimeAsync(1);
  return { promise: pending };
}

/** `count` one-tile areas in rows south of the equator, none of them a tile of `single()`. */
function manySingles(count: number): Area[] {
  return Array.from({ length: count }, (_, i) => ({
    lat: -(Math.floor(i / 256) + 0.5) * 1.40625,
    lon: -180 + ((i % 256) + 0.5) * 1.40625,
    radiusKm: 50
  }));
}

/** Refuse the first subscribe of each area, with no time passing. */
async function refuseAll(service: Service, refused: Set<string>, areas: Area[]): Promise<void> {
  areas.flatMap(topicsOf).forEach(t => refused.add(t));
  for (const area of areas) {
    await prewarm(service, area);
  }
}

describe('lightning tiles count as watched only while the broker accepts them', () => {
  it('guard: the fixture areas have the tiles the tests rely on', () => {
    expect(tilesOf(AREA_A)).toEqual(['dr57', 'dr5k']);
    expect(tilesOf(AREA_B)).toEqual(['9qh0', '9qh1']);
    expect(tilesOf(AREA_THREE)).toEqual(['dr55', 'dr57', 'dr5k']);
    expect(tilesOf(AREA_FOUR)).toEqual(['dr55', 'dr57', 'dr5h', 'dr5k']);
    const singles = Array.from({ length: 52 }, (_, i) => tilesOf(single(i)));
    expect(singles.every(tiles => tiles.length === 1)).toBe(true);
    expect(new Set(singles.flat()).size).toBe(52);
  });

  describe('after a reconnect', () => {
    it('a refused tile leaves its area without coverage, at once and an hour later, and no other area', async () => {
      const { service, client, refused } = await setup();
      await prewarm(service, AREA_A);
      await prewarm(service, AREA_B);
      await vi.advanceTimersByTimeAsync(5 * MINUTE);

      refused.add(topic('dr5k'));
      client.emit('close');
      const reconnectAt = Date.now();
      client.emit('connect');

      expect(start(service, AREA_A)).toBeUndefined();
      expect(start(service, AREA_B)).toBe(reconnectAt);

      await vi.advanceTimersByTimeAsync(30 * MINUTE);
      await prewarm(service, AREA_B); // keeps B from the idle prune
      await vi.advanceTimersByTimeAsync(31 * MINUTE);
      expect(start(service, AREA_A)).toBeUndefined();
      expect(start(service, AREA_B)).toBe(reconnectAt);
    });

    it('the next pre-warm and the next query ask for the refused tile again, and coverage starts when it is accepted', async () => {
      const { service, client, refused } = await setup();
      await prewarm(service, AREA_A);
      refused.add(topic('dr5k'));
      client.emit('close');
      client.emit('connect');
      const before = client.subscribe.mock.calls.length;

      await prewarm(service, AREA_A);
      expect(subscribeTopics(client, before)).toEqual([[topic('dr5k')]]);
      expect(start(service, AREA_A)).toBeUndefined();

      const result = await query(service, AREA_A);
      expect(subscribeTopics(client, before)).toEqual([[topic('dr5k')], [topic('dr5k')]]);
      expect(service.getFeedFailure(result)?.reason).toBe('subscribe_failed');
      expect(start(service, AREA_A)).toBeUndefined();

      refused.clear();
      await vi.advanceTimersByTimeAsync(7 * MINUTE);
      const acceptedAt = Date.now();
      const accepted = await query(service, AREA_A);
      expect(service.getFeedFailure(accepted)).toBeNull();
      const bound: Bound = {};
      expect(start(service, AREA_A, bound)).toBe(acceptedAt);
      // The tile was accepted before the connection was lost
      expect(bound.boundedBy).toBe('connection');
    });

    it('coverage starts when the broker accepts the tiles again, not at the connect', async () => {
      const { service, client } = await setup();
      await prewarm(service, AREA_A);
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      const held = holdSubscribes(client);

      client.emit('close');
      const connectAt = Date.now();
      client.emit('connect');
      expect(start(service, AREA_A)).toBeUndefined();

      await vi.advanceTimersByTimeAsync(3_000);
      expect(held).toHaveLength(1);
      held[0].cb(null, [], accept(held[0].topics));

      const bound: Bound = {};
      expect(start(service, AREA_A, bound)).toBe(connectAt + 3_000);
      expect(bound.boundedBy).toBe('connection');
    });

    it('a first and a repeated acceptance in the same millisecond read as a first one', async () => {
      const { service, client } = await setup();
      await prewarm(service, AREA_A);
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      client.emit('close');
      const reconnectAt = Date.now();
      client.emit('connect');
      await prewarm(service, AREA_THREE);

      const boundA: Bound = {};
      expect(start(service, AREA_A, boundA)).toBe(reconnectAt);
      expect(boundA.boundedBy).toBe('connection');
      const boundThree: Bound = {};
      expect(start(service, AREA_THREE, boundThree)).toBe(reconnectAt);
      expect(boundThree.boundedBy).toBe('subscription');
    });

    it('sends one subscribe with every tracked tile, and no evicted or pruned one', async () => {
      const { service, client } = await setup();
      await prewarm(service, single(0));
      await vi.advanceTimersByTimeAsync(20 * MINUTE);
      for (let i = 1; i < 50; i++) {
        await prewarm(service, single(i));
        await vi.advanceTimersByTimeAsync(1);
      }
      await vi.advanceTimersByTimeAsync(55 * MINUTE); // the 75-minute prune drops single(0) alone
      expect(unsubscribeTopics(client)).toEqual([topicsOf(single(0))]);
      await prewarm(service, single(50));
      await query(service, single(51)); // at the limit: evicts single(1)
      expect(unsubscribeTopics(client, 1)).toEqual([topicsOf(single(1))]);
      const before = client.subscribe.mock.calls.length;

      client.emit('close');
      client.emit('connect');

      const calls = subscribeTopics(client, before);
      expect(calls).toHaveLength(1);
      const expected = Array.from({ length: 50 }, (_, i) => topicsOf(single(i + 2))[0]);
      expect([...calls[0]].sort()).toEqual([...expected].sort());
    });

    it('a first connect sends only the subscribe of the query, and the client does not subscribe again itself', async () => {
      const { service, client, mqttConnect } = await setup();
      await prewarm(service, AREA_A);

      expect(subscribeTopics(client)).toEqual([topicsOf(AREA_A)]);
      expect(mqttConnect).toHaveBeenCalledTimes(1);
      expect(mqttConnect.mock.calls[0][1]).toMatchObject({ resubscribe: false });
    });

    it.each<{ label: string; answer: (cb: FakeSubscribeCallback) => void; name?: string; code?: string }>([
      { label: 'no packet', answer: cb => cb(null) },
      { label: 'a short list', answer: cb => cb(null, [], { granted: [0] }) },
      {
        label: 'a list member that is not a number',
        answer: cb => cb(null, [], { granted: [0, '0'] as unknown as number[] })
      },
      {
        label: 'an error with no packet',
        answer: cb => cb(Object.assign(new Error('mqtt://broker.invalid'), { code: 'ESENTINEL' })),
        name: 'Error',
        code: 'ESENTINEL'
      },
      {
        label: 'a subscribe that throws',
        answer: () => {
          throw Object.assign(new Error('mqtt://broker.invalid'), { code: 'ESENTINEL' });
        },
        name: 'Error',
        code: 'ESENTINEL'
      }
    ])('$label: nothing is accepted, the tiles stay tracked, and the next connect asks again', async ({ answer, name, code }) => {
      const { service, client, warn } = await setup();
      await prewarm(service, AREA_A);
      client.emit('close');
      client.subscribe.mockImplementationOnce((_topics: string[], cb: FakeSubscribeCallback) => answer(cb));
      client.emit('connect');

      expect(start(service, AREA_A)).toBeUndefined();
      expect(warn.mock.calls.filter(call => call[0] === UNANSWERED_LINE)).toEqual([
        [UNANSWERED_LINE, { count: 2, name, code }]
      ]);
      const before = client.subscribe.mock.calls.length;
      await prewarm(service, AREA_A);
      expect(client.subscribe.mock.calls.length).toBe(before); // still tracked

      await vi.advanceTimersByTimeAsync(MINUTE);
      client.emit('close');
      const secondConnectAt = Date.now();
      client.emit('connect');
      expect(subscribeTopics(client, before)).toEqual([topicsOf(AREA_A)]);
      expect(start(service, AREA_A)).toBe(secondConnectAt);
    });

    it('logs one warn for the refused tiles, with the count only', async () => {
      const { service, client, refused, warn } = await setup();
      await prewarm(service, AREA_A);
      await prewarm(service, AREA_B);
      refused.add(topic('dr57')).add(topic('9qh1'));
      warn.mockClear();
      client.emit('close');
      client.emit('connect');

      expect(warn.mock.calls).toEqual([
        ['MQTT connection closed'],
        [REFUSED_LINE, { count: 2 }]
      ]);
    });
  });

  describe('results are matched to their request', () => {
    it('an acceptance for a tile that was evicted and asked for again does not count; the later one does', async () => {
      const { service, client } = await setup();
      const [tileTopic] = topicsOf(single(0));
      const held = holdSubscribes(client, topics => topics.includes(tileTopic));
      const first = prewarm(service, single(0));
      await vi.advanceTimersByTimeAsync(1);
      for (let i = 1; i < 50; i++) {
        await prewarm(service, single(i));
        await vi.advanceTimersByTimeAsync(1);
      }
      await query(service, single(50));
      expect(unsubscribeTopics(client)).toEqual([[tileTopic]]);
      const second = service.getLightningStrikes(single(0).lat, single(0).lon, single(0).radiusKm, 60);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(held).toHaveLength(2);

      held[0].cb(null, [], accept(held[0].topics));
      expect(start(service, single(0))).toBeUndefined();

      await vi.advanceTimersByTimeAsync(2_000);
      const acceptedAt = Date.now();
      held[1].cb(null, [], accept(held[1].topics));
      expect(start(service, single(0))).toBe(acceptedAt);
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.all([first, second]);
    });

    it('an acceptance released after a close does not count before the next connect', async () => {
      const { service, client } = await setup();
      const held = holdSubscribes(client);
      const pending = prewarm(service, AREA_A);
      await vi.advanceTimersByTimeAsync(1);
      client.emit('close');
      held[0].cb(null, [], accept(held[0].topics));
      await pending;
      expect(start(service, AREA_A)).toBeUndefined();
      type Internals = { geohashFirstSubscribed: Map<string, number> };
      expect((service as unknown as Internals).geohashFirstSubscribed.size).toBe(0);

      client.emit('connect'); // its own answer is held
      expect(held).toHaveLength(2);
      expect(start(service, AREA_A)).toBeUndefined();

      await vi.advanceTimersByTimeAsync(2_000);
      const acceptedAt = Date.now();
      held[1].cb(null, [], accept(held[1].topics));
      const bound: Bound = {};
      expect(start(service, AREA_A, bound)).toBe(acceptedAt);
      // The first acceptance that counts, so not a repeated one.
      expect(bound.boundedBy).toBe('subscription');
    });

    it('an acceptance released after a close and a reconnect does not count; the repeat one does', async () => {
      const { service, client } = await setup();
      const held = holdSubscribes(client);
      const pending = prewarm(service, AREA_A);
      await vi.advanceTimersByTimeAsync(1);
      client.emit('close');
      client.emit('connect');
      expect(held).toHaveLength(2);

      held[0].cb(null, [], accept(held[0].topics));
      await pending;
      expect(start(service, AREA_A)).toBeUndefined();

      await vi.advanceTimersByTimeAsync(500);
      const acceptedAt = Date.now();
      held[1].cb(null, [], accept(held[1].topics));
      expect(start(service, AREA_A)).toBe(acceptedAt);
    });

    it('a waiting first subscribe has no coverage, and its acceptance starts it', async () => {
      const { service, client } = await setup();
      const held = holdSubscribes(client);
      const pending = prewarm(service, AREA_A);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(start(service, AREA_A)).toBeUndefined();

      held[0].cb(null, [], accept(held[0].topics));
      await pending;
      const bound: Bound = {};
      expect(start(service, AREA_A, bound)).toBe(T0 + 4_000);
      expect(bound.boundedBy).toBe('subscription');
    });
  });

  describe('a failed first subscribe', () => {
    it('unsubscribes the accepted part, and leaves nothing tracked', async () => {
      const { service, client, refused } = await setup();
      refused.add(topic('dr57'));

      const result = await query(service, AREA_THREE);

      expect(service.getFeedFailure(result)?.reason).toBe('subscribe_failed');
      expect(unsubscribeTopics(client)).toEqual([[topic('dr55'), topic('dr5k')]]);
      const before = client.subscribe.mock.calls.length;
      await prewarm(service, AREA_THREE);
      expect(subscribeTopics(client, before)).toEqual([topicsOf(AREA_THREE)]);
    });

    it('does not touch a tile that was tracked before the call', async () => {
      const { service, client, refused } = await setup();
      await prewarm(service, AREA_A);
      refused.add(topic('dr5h'));

      await query(service, AREA_FOUR);

      expect(unsubscribeTopics(client)).toEqual([[topic('dr55')]]);
      expect(start(service, AREA_A)).toBe(T0);
    });

    it('does not touch a tile that a later call asked for', async () => {
      const { service, client } = await setup();
      // West of AREA_THREE: shares dr55 with it, and none of AREA_A's tiles.
      const west: Area = { lat: 40.0, lon: -74.35, radiusKm: 10 };
      expect(tilesOf(west)).toContain('dr55');
      expect(tilesOf(west).filter(tile => tilesOf(AREA_A).includes(tile))).toEqual([]);

      const held = holdSubscribes(client, topics => topics.length === 3);
      const first = prewarm(service, AREA_THREE);
      await vi.advanceTimersByTimeAsync(30 * MINUTE);
      await prewarm(service, west); // keeps dr55 from the idle prune
      await vi.advanceTimersByTimeAsync(45 * MINUTE); // the prune drops dr57 and dr5k
      expect(unsubscribeTopics(client)).toEqual([topicsOf(AREA_A)]);
      const acceptedAt = Date.now();
      await prewarm(service, AREA_A);
      expect(start(service, AREA_A)).toBe(acceptedAt);

      expect(held).toHaveLength(1);
      held[0].cb(refusal([0, 0, 128]));
      await first;

      expect(unsubscribeTopics(client, 1)).toEqual([[topic('dr55')]]);
      expect(start(service, AREA_A)).toBe(acceptedAt);
    });

    it('still reports the subscribe error when the unsubscribe throws', async () => {
      const { service, client, refused, warn, error } = await setup();
      refused.add(topic('dr57'));
      client.unsubscribe.mockImplementationOnce(() => {
        throw Object.assign(new Error('mqtt://broker.invalid'), { code: 'EUNSUB' });
      });

      const result = await query(service, AREA_THREE);

      expect(service.getFeedFailure(result)?.reason).toBe('subscribe_failed');
      expect(warn.mock.calls.filter(call => call[0] === UNDO_LINE)).toEqual([
        [UNDO_LINE, { name: 'Error', code: 'EUNSUB' }]
      ]);
      expect(error.mock.calls.filter(call => call[0] === 'Failed to fetch lightning data')).toEqual([
        ['Failed to fetch lightning data', undefined, { reason: 'subscribe_failed', name: 'Error', code: undefined }]
      ]);
    });

    it('logs one warn when the unsubscribe is answered with an error', async () => {
      const { service, client, refused, warn } = await setup();
      refused.add(topic('dr57'));
      client.unsubscribe.mockImplementationOnce((_topics: string[], cb: (error: Error | null) => void) =>
        cb(Object.assign(new Error('mqtt://broker.invalid'), { code: 'EUNSUB' }))
      );

      await query(service, AREA_THREE);

      expect(warn.mock.calls.filter(call => call[0] === UNDO_LINE)).toEqual([
        [UNDO_LINE, { name: 'Error', code: 'EUNSUB' }]
      ]);
    });

    // Answered after `subscribe` has returned, as mqtt.js does: an exception in the callback is then
    // not caught by the service's own `try` around the call.
    it.each<{ label: string; answer: (cb: FakeSubscribeCallback) => void }>([
      { label: 'no packet', answer: cb => cb(null) },
      { label: 'a short list', answer: cb => cb(null, [], { granted: [0] }) }
    ])('a late success with $label is a failure that leaves nothing tracked', async ({ answer }) => {
      const { service, client } = await setup();
      const held = holdSubscribes(client);
      const pending = service.getLightningStrikes(AREA_A.lat, AREA_A.lon, AREA_A.radiusKm, 60);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(held).toHaveLength(1);

      expect(() => answer(held[0].cb)).not.toThrow();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(service.getFeedFailure(await pending)?.reason).toBe('subscribe_failed');
      expect(start(service, AREA_A)).toBeUndefined();

      const retry = prewarm(service, AREA_A);
      await vi.advanceTimersByTimeAsync(1);
      expect(held).toHaveLength(2);
      const acceptedAt = Date.now();
      held[1].cb(null, [], accept(held[1].topics));
      await retry;
      expect(start(service, AREA_A)).toBe(acceptedAt);
    });

    it.each<{ label: string; answer: (cb: FakeSubscribeCallback) => void }>([
      { label: 'a success with no packet', answer: cb => cb(null) },
      { label: 'a success with a short list', answer: cb => cb(null, [], { granted: [0] }) },
      { label: 'a success that holds a refusal', answer: cb => cb(null, [], { granted: [0, 128] }) },
      {
        label: 'a subscribe that throws',
        answer: () => {
          throw new Error('mqtt://broker.invalid');
        }
      }
    ])('$label is a failure that leaves nothing tracked', async ({ answer }) => {
      const { service, client } = await setup();
      client.subscribe.mockImplementationOnce((_topics: string[], cb: FakeSubscribeCallback) => answer(cb));

      const result = await query(service, AREA_A);

      expect(service.getFeedFailure(result)?.reason).toBe('subscribe_failed');
      expect(start(service, AREA_A)).toBeUndefined();
      const acceptedAt = Date.now();
      await query(service, AREA_A);
      expect(subscribeTopics(client)).toEqual([topicsOf(AREA_A), topicsOf(AREA_A)]);
      expect(start(service, AREA_A)).toBe(acceptedAt);
    });

    it('that ends after a close sends no unsubscribe, and the next connect asks for nothing', async () => {
      const { service, client } = await setup();
      const held = holdSubscribes(client);
      const pending = prewarm(service, AREA_A);
      await vi.advanceTimersByTimeAsync(1);
      client.emit('close');
      held[0].cb(refusal([0, 128]));
      await pending;

      expect(client.unsubscribe).not.toHaveBeenCalled();
      client.emit('connect');
      expect(client.subscribe).toHaveBeenCalledTimes(1);
    });
  });

  describe('a query whose area holds a refused or unanswered tile', () => {
    it.each([
      { label: 'refused', granted: [0, 128] },
      { label: 'accepted', granted: [0, 0] }
    ])('a second query during a waiting first subscribe: $label', async ({ label, granted }) => {
      const { service, client, warn } = await setup();
      const held = holdSubscribes(client);
      const first = prewarm(service, AREA_A);
      await vi.advanceTimersByTimeAsync(1);
      const second = await startQuery(service, AREA_A);
      expect(client.subscribe).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(2_000);
      const answeredAt = Date.now();
      held[0].cb(label === 'refused' ? refusal(granted) : null, [], { granted });
      await first;
      await vi.advanceTimersByTimeAsync(10_000);
      const result = await second.promise;

      if (label === 'refused') {
        expect(service.getFeedFailure(result)?.reason).toBe('subscribe_failed');
        expect(warn.mock.calls.filter(call => call[0] === AREA_FAILED_LINE)).toEqual([
          [AREA_FAILED_LINE, { reason: 'subscribe_failed' }]
        ]);
      } else {
        expect(service.getFeedFailure(result)).toBeNull();
        expect(start(service, AREA_A)).toBe(answeredAt);
      }
    });

    it('a query that waits through the reconnect fails when the repeat subscribe is never answered', async () => {
      const { service, client } = await setup();
      await prewarm(service, AREA_A);
      client.emit('close');
      holdSubscribes(client);
      const waiting = await startQuery(service, AREA_A);
      await vi.advanceTimersByTimeAsync(3_000);
      client.emit('connect');
      await vi.advanceTimersByTimeAsync(10_000);

      expect(service.getFeedFailure(await waiting.promise)?.reason).toBe('subscribe_failed');
    });

    it('a query that waits through the reconnect fails when the repeat subscribe refuses its tile', async () => {
      const { service, client } = await setup();
      await prewarm(service, AREA_A);
      client.emit('close');
      const held = holdSubscribes(client);
      const waiting = await startQuery(service, AREA_A);
      client.emit('connect');
      await vi.advanceTimersByTimeAsync(3_000);
      held[0].cb(refusal([0, 128]));
      await vi.advanceTimersByTimeAsync(10_000);

      expect(client.subscribe).toHaveBeenCalledTimes(2); // the query sent none of its own
      expect(service.getFeedFailure(await waiting.promise)?.reason).toBe('subscribe_failed');
    });

    it('a loss inside the collection window still reads connection_error', async () => {
      const { service, client } = await setup();
      const running = await startQuery(service, AREA_A);
      holdSubscribes(client);
      client.emit('close');
      client.emit('connect'); // connected again, and the repeat subscribe is not answered
      await vi.advanceTimersByTimeAsync(10_000);

      expect(service.getFeedFailure(await running.promise)?.reason).toBe('connection_error');
    });

    it('a refusal elsewhere does not affect it', async () => {
      const { service, client, refused } = await setup();
      await prewarm(service, AREA_A);
      await prewarm(service, AREA_B);
      refused.add(topic('9qh1')).add(topic('u092'));
      client.emit('close');
      client.emit('connect'); // refuses a tile of AREA_B
      const running = await startQuery(service, AREA_A);
      await prewarm(service, { lat: 48.0, lon: 2.0, radiusKm: 10 }); // refused as a first subscribe
      await vi.advanceTimersByTimeAsync(10_000);

      expect(service.getFeedFailure(await running.promise)).toBeNull();
    });

    describe('rendered', () => {
      const AREA: Area = { lat: 40.7128, lon: -74.006, radiusKm: 100 };

      it('refused by the repeat subscribe and again by the query: UNKNOWN, in both tools', async () => {
        const { service, client, refused } = await setup();
        const { tool, summary } = await importRenders();
        await prewarm(service, AREA);
        refused.add(topicsOf(AREA)[0]);
        client.emit('close');
        client.emit('connect');

        const result = await query(service, AREA);
        expect(service.getFeedFailure(result)?.reason).toBe('subscribe_failed');
        expect(await settle(tool(AREA))).toContain('UNKNOWN (LIVE FEED UNAVAILABLE)');
        expect(await settle(summary(AREA))).toContain('UNKNOWN (LIVE FEED UNAVAILABLE)');
      });

      it('never answered: UNKNOWN, in both tools', async () => {
        const { service, client } = await setup();
        const { tool, summary } = await importRenders();
        await prewarm(service, AREA);
        holdSubscribes(client);
        client.emit('close');
        client.emit('connect');

        expect(await settle(tool(AREA))).toContain('UNKNOWN (LIVE FEED UNAVAILABLE)');
        expect(await settle(summary(AREA))).toContain('UNKNOWN (LIVE FEED UNAVAILABLE)');
      });
    });

    it.each([
      { label: 'on a fresh connection', trimmedBefore: false },
      { label: 'after a reconnect that followed more than 1,000 refusals', trimmedBefore: true }
    ])('a tile that another query evicts is not a feed failure, $label', async ({ trimmedBefore }) => {
      const { service, client, refused } = await setup();
      const { tool } = await importRenders();
      if (trimmedBefore) {
        await refuseAll(service, refused, manySingles(1_001));
        client.emit('close');
        client.emit('connect');
      }
      await prewarm(service, single(0)); // connects, so neither call below parks in the connect poll
      const text = tool(single(0));
      const running = service.getLightningStrikes(single(0).lat, single(0).lon, single(0).radiusKm, 60);
      await vi.advanceTimersByTimeAsync(0);
      // Fill the limit behind single(0), then one more query evicts it, all inside the window.
      for (let i = 1; i < 50; i++) {
        vi.setSystemTime(Date.now() + 1);
        await prewarm(service, single(i));
      }
      const evicting = service.getLightningStrikes(single(50).lat, single(50).lon, single(50).radiusKm, 60);
      await vi.advanceTimersByTimeAsync(0);
      expect(unsubscribeTopics(client)).toEqual([topicsOf(single(0))]);

      await vi.advanceTimersByTimeAsync(10_000);
      expect(service.getFeedFailure(await running)).toBeNull();
      expect(service.getFeedFailure(await evicting)).toBeNull();
      expect(await text).toContain('UNKNOWN (JUST STARTED WATCHING)');
      expect(await text).toContain('only begins buffering');
    });

    it('remembers at most 1,000 failed tiles, the newest ones', async () => {
      const { service, refused } = await setup();
      const areas = manySingles(1_001);
      expect(new Set(areas.flatMap(tilesOf)).size).toBe(1_001);
      const { failedGeohashes: failed } = service as unknown as { failedGeohashes: Set<string> };

      await refuseAll(service, refused, areas.slice(0, 1_000));
      expect(failed.size).toBe(1_000);
      expect(failed.has(tilesOf(areas[0])[0])).toBe(true);

      await refuseAll(service, refused, areas.slice(1_000));
      expect(failed.size).toBe(1_000);
      expect(failed.has(tilesOf(areas[0])[0])).toBe(false);
      expect(failed.has(tilesOf(areas[1_000])[0])).toBe(true);
    });

    it('still reads subscribe_failed when more than 1,000 later refusals push its tile out', async () => {
      const { service, client, refused } = await setup();
      const held = holdSubscribes(client, topics => topics.includes(topic('dr57')));
      const first = prewarm(service, AREA_A);
      await vi.advanceTimersByTimeAsync(1);
      const second = await startQuery(service, AREA_A);
      held[0].cb(refusal([128, 128]));
      await first;

      client.subscribe.mockImplementation((topics: string[], cb: FakeSubscribeCallback) =>
        cb(refusal(topics.map(() => 128)))
      );
      await refuseAll(service, refused, manySingles(1_001));
      const { failedGeohashes: failed } = service as unknown as { failedGeohashes: Set<string> };
      expect(failed.has('dr57') || failed.has('dr5k')).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);

      expect(service.getFeedFailure(await second.promise)?.reason).toBe('subscribe_failed');
    });
  });
});
