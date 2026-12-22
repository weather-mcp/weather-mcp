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

const SEATTLE = { lat: 47.6062, lon: -122.3321 };
/** The only tile the old tiler watched for Seattle at 50 km. */
const OLD_SEATTLE_TILE = 'c23';

async function importFresh(client: FakeMqttClient) {
  vi.resetModules();
  vi.doMock('mqtt', () => ({ default: { connect: vi.fn(() => client) } }));
  const { handleGetLightningActivity } = await import('../../src/handlers/lightningHandler.js');
  const { logger } = await import('../../src/utils/logger.js');
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
  return { handleGetLightningActivity };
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
