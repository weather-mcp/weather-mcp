/**
 * The lightning answer claims coverage only for ground that was watched, driven through the real
 * `BlitzortungService` and the real handler.
 *
 * The fake client delivers every message it is given, subscribed or not, so `deliver` stands in
 * for the broker: it encodes the strike to its 12-character topic, as the live feed does, and
 * emits it only when a subscribed filter matches.
 *
 * Fake timers go on before the import (G133); time moves only by `advanceTimersByTimeAsync` (G107).
 * Service and handler come from one module registry (G21).
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { calculateDistance } from '../../src/utils/distance.js';
import { encode } from '../../src/vendor/ngeohash.js';
import { createFakeMqttClient, type FakeMqttClient } from '../helpers/fakeMqttClient.js';
import type { CoverageStartBound } from '../../src/services/blitzortung.js';

const SEATTLE = { lat: 47.6062, lon: -122.3321 };
/** The only tile the old tiler watched for Seattle at 50 km. */
const OLD_SEATTLE_TILE = 'c23';

async function importFresh(client: FakeMqttClient) {
  vi.resetModules();
  vi.doMock('mqtt', () => ({ default: { connect: vi.fn(() => client) } }));
  const { handleGetLightningActivity } = await import('../../src/handlers/lightningHandler.js');
  const { blitzortungService } = await import('../../src/services/blitzortung.js');
  const { logger } = await import('../../src/utils/logger.js');
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
  return { handleGetLightningActivity, service: blitzortungService };
}

type Handler = Awaited<ReturnType<typeof importFresh>>['handleGetLightningActivity'];

/** Wait, without moving the fake clock, until the query has subscribed. `setImmediate` is not faked. */
async function untilSubscribed(client: FakeMqttClient): Promise<void> {
  for (let i = 0; i < 200 && client.subscribe.mock.calls.length === 0; i++) {
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  expect(client.subscribe).toHaveBeenCalled();
}

/** The topic filters the client holds now: subscribed, and not unsubscribed since. */
function activeFilters(client: FakeMqttClient): Set<string> {
  const changes = [
    ...client.subscribe.mock.calls.map((call, i) => ({
      order: client.subscribe.mock.invocationCallOrder[i], topics: call[0], add: true
    })),
    ...client.unsubscribe.mock.calls.map((call, i) => ({
      order: client.unsubscribe.mock.invocationCallOrder[i], topics: call[0], add: false
    }))
  ].sort((a, b) => a.order - b.order);
  const filters = new Set<string>();
  for (const { topics, add } of changes) {
    for (const topic of topics) {
      if (add) {
        filters.add(topic);
      } else {
        filters.delete(topic);
      }
    }
  }
  return filters;
}

/** Publish a strike as the broker would. Returns whether a subscribed filter matched it. */
function deliver(client: FakeMqttClient, strike: { lat: number; lon: number; time: number }): boolean {
  const topic = `blitzortung/1.1/${encode(strike.lat, strike.lon, 12).split('').join('/')}`;
  const matched = [...activeFilters(client)].some(filter => {
    expect(filter.endsWith('/#')).toBe(true);
    return topic.startsWith(filter.slice(0, -1));
  });
  if (matched) {
    client.emit('message', topic, Buffer.from(JSON.stringify(strike)));
  }
  return matched;
}

function startReport(handler: Handler, area: { lat: number; lon: number }, radius: number) {
  return handler(
    { latitude: area.lat, longitude: area.lon, radius, timeWindow: 60 }, {} as never, {} as never
  );
}

async function textOf(report: ReturnType<typeof startReport>): Promise<string> {
  await vi.advanceTimersByTimeAsync(11_000);
  return (await report).content.map(c => c.text).join('\n');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(new Date('2026-06-15T18:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('mqtt');
  vi.restoreAllMocks();
});

describe('Lightning coverage claim: the whole search circle is watched', () => {
  it('reports a strike 2.4 km from Seattle in a tile whose centre is outside the circle', async () => {
    const client = createFakeMqttClient();
    const { handleGetLightningActivity } = await importFresh(client);
    const strike = { lat: SEATTLE.lat, lon: -122.3641, time: Date.now() };
    expect(calculateDistance(SEATTLE.lat, SEATTLE.lon, strike.lat, strike.lon)).toBeCloseTo(2.4, 1);
    expect(encode(strike.lat, strike.lon, 3)).toBe('c22');
    expect(encode(strike.lat, strike.lon, 3)).not.toBe(OLD_SEATTLE_TILE);

    const report = startReport(handleGetLightningActivity, SEATTLE, 50);
    await untilSubscribed(client);
    expect([...activeFilters(client)].sort()).toEqual([
      'blitzortung/1.1/c/2/2/#', 'blitzortung/1.1/c/2/3/#',
      'blitzortung/1.1/c/2/8/#', 'blitzortung/1.1/c/2/9/#'
    ]);

    // Control: the broker does not send a strike from ground nobody asked for
    expect(deliver(client, { lat: 40.7128, lon: -74.006, time: Date.now() })).toBe(false);
    expect(deliver(client, strike)).toBe(true);

    const text = await textOf(report);
    expect(text).toContain('**Total Strikes:** 1\n');
    expect(text).toContain('**Nearest Strike:** 2.4 km away');
    expect(text).toContain('EXTREME DANGER: Lightning strike within 2.4 km.');
    expect(text).not.toContain('SAFE');
  });
});

const NEW_YORK = { lat: 40.7128, lon: -74.006 };
const MINUTE = 60_000;

/**
 * Fill the buffer past its limit of 10000: the oldest 1000 are removed. The strikes are in New York,
 * so a Seattle report stays SAFE. They go straight to the client, past the subscription filter.
 */
function overflow(client: FakeMqttClient, time: number): void {
  for (let i = 0; i <= 10000; i++) {
    const strike = { lat: NEW_YORK.lat, lon: NEW_YORK.lon + i * 1e-6, time };
    client.emit('message', 'topic', Buffer.from(JSON.stringify(strike)));
  }
}

describe('Lightning coverage claim: a full buffer shortens the watched time', () => {
  /** Connect and subscribe Seattle at the start time, and let that first report finish. */
  async function watchSeattle() {
    const client = createFakeMqttClient();
    const { handleGetLightningActivity, service } = await importFresh(client);
    const subscribedAt = Date.now();
    const first = startReport(handleGetLightningActivity, SEATTLE, 50);
    await untilSubscribed(client);
    await textOf(first);
    const coverage = (area = SEATTLE) => {
      const bound: CoverageStartBound = {};
      const start = service.getCoverageStart(area.lat, area.lon, 50, bound);
      return { start: start?.getTime(), boundedBy: bound.boundedBy };
    };
    return { client, handleGetLightningActivity, service, subscribedAt, coverage };
  }

  it('starts one millisecond after the newest dropped strike', async () => {
    const { client, subscribedAt, coverage } = await watchSeattle();
    expect(coverage()).toEqual({ start: subscribedAt, boundedBy: 'subscription' });

    vi.setSystemTime(subscribedAt + 20 * MINUTE);
    const droppedAt = Date.now() - MINUTE;
    overflow(client, droppedAt);

    expect(coverage()).toEqual({ start: droppedAt + 1, boundedBy: 'buffer' });
  });

  it.each([
    { after: 60 * MINUTE, limited: true },
    { after: 60 * MINUTE + 1, limited: false }
  ])('reports limited data = $limited at $after ms after the dropped strike', async ({ after, limited }) => {
    const { client, handleGetLightningActivity, subscribedAt } = await watchSeattle();
    vi.setSystemTime(subscribedAt + 20 * MINUTE);
    const droppedAt = Date.now();
    overflow(client, droppedAt);

    // The handler reads the clock after the 10 s collection wait
    vi.setSystemTime(droppedAt + after - 10_000);
    const report = startReport(handleGetLightningActivity, SEATTLE, 50);
    await vi.advanceTimersByTimeAsync(10_000);
    const text = (await report).content.map(c => c.text).join('\n');

    expect(Date.now()).toBe(droppedAt + after);
    expect(text).toContain('SAFE');
    expect(text.includes('(LIMITED DATA)')).toBe(limited);
  });

  it('limits a drop dated 4 minutes ahead to now', async () => {
    const { client, subscribedAt, coverage } = await watchSeattle();
    vi.setSystemTime(subscribedAt + 20 * MINUTE);
    overflow(client, Date.now() + 4 * MINUTE);

    expect(coverage()).toEqual({ start: Date.now(), boundedBy: 'buffer' });
  });

  it('gives the connection when a reconnect is later than the drop', async () => {
    const { client, subscribedAt, coverage } = await watchSeattle();
    vi.setSystemTime(subscribedAt + 20 * MINUTE);
    overflow(client, Date.now());

    vi.setSystemTime(subscribedAt + 30 * MINUTE);
    client.emit('close');
    client.emit('connect');

    expect(coverage()).toEqual({ start: subscribedAt + 30 * MINUTE, boundedBy: 'connection' });
  });

  it('gives the subscription when an area was subscribed after the drop', async () => {
    const { client, handleGetLightningActivity, subscribedAt, coverage } = await watchSeattle();
    vi.setSystemTime(subscribedAt + 20 * MINUTE);
    overflow(client, Date.now());

    vi.setSystemTime(subscribedAt + 30 * MINUTE);
    await textOf(startReport(handleGetLightningActivity, { lat: -31.5234375, lon: -150 }, 50));

    expect(coverage({ lat: -31.5234375, lon: -150 })).toEqual({
      start: subscribedAt + 30 * MINUTE, boundedBy: 'subscription'
    });
  });

  it('does not name the buffer when the drop ties with the subscription', async () => {
    const { client, handleGetLightningActivity, subscribedAt, coverage } = await watchSeattle();
    // Subscribed later than the connect, so only the stamp ties with the drop
    const area = { lat: -31.5234375, lon: -150 };
    const laterStamp = subscribedAt + 20 * MINUTE;
    vi.setSystemTime(laterStamp);
    const report = startReport(handleGetLightningActivity, area, 50);
    await textOf(report);
    overflow(client, laterStamp);

    expect(coverage(area)).toEqual({ start: laterStamp + 1, boundedBy: 'subscription' });
  });

  it('does not name the buffer when the drop ties with the connect', async () => {
    const { client, subscribedAt, coverage } = await watchSeattle();
    const reconnectedAt = subscribedAt + 20 * MINUTE;
    vi.setSystemTime(reconnectedAt);
    client.emit('close');
    client.emit('connect');
    overflow(client, reconnectedAt);
    vi.setSystemTime(reconnectedAt + MINUTE);

    expect(coverage()).toEqual({ start: reconnectedAt + 1, boundedBy: 'connection' });
  });
});
