/**
 * Unit tests for the rule that a lightning tile counts as watched only while the broker accepts it:
 * the service subscribes again itself after a reconnect, reads one result per tile, and matches
 * each result to the newest request for that tile.
 *
 * Drives the REAL BlitzortungService with `mqtt` replaced by the shared fake client. The service and
 * the logger are imported in one `vi.resetModules()` epoch (G21), under fake timers that stay on, so
 * the 15-minute prune runs on the fake clock. Time moves only by `advanceTimersByTimeAsync` (G133).
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { calculateGeohashSubscriptions } from '../../src/utils/geohash.js';
import { createFakeMqttClient, type FakeMqttClient, type FakeSubscribeCallback } from '../helpers/fakeMqttClient.js';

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
      await query(service, AREA_A);
      const bound: Bound = {};
      expect(start(service, AREA_A, bound)).toBe(acceptedAt);
      expect(bound.boundedBy).toBe('subscription');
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

      client.emit('connect'); // its own answer is held
      expect(held).toHaveLength(2);
      expect(start(service, AREA_A)).toBeUndefined();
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
});
