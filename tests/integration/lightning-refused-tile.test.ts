/**
 * A refused lightning tile, end to end: the real `mqtt` client against an in-process `aedes`
 * broker that refuses one topic, across a dropped connection.
 *
 * This is the guard for how the client reports a refusal and for its `resubscribe` option, which
 * the unit tests replace with a fake.
 *
 * `BlitzortungService` reads `BLITZORTUNG_MQTT_URL` once, and the module exports a singleton built
 * at import. So the broker starts and the variable is set before the first import of anything that
 * reaches src/services/blitzortung.ts, and this file has no static import of such a module.
 *
 * Real timers: one reconnect (5 s) and one collection window (10 s). A loopback `mqtt://` URL makes
 * the service log its plaintext-broker SECURITY warning, which is expected here.
 */

import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { Aedes } from 'aedes';
import type { Client } from 'aedes';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type * as LightningHandlerModule from '../../src/handlers/lightningHandler.js';
import type * as BlitzortungModule from '../../src/services/blitzortung.js';
import { calculateGeohashSubscriptions } from '../../src/utils/geohash.js';

interface Area {
  latitude: number;
  longitude: number;
  radius: number;
}

/** Seven tiles and four, and none in common. */
const AREA_A: Area = { latitude: 40.0, longitude: -74.0, radius: 100 };
const AREA_B: Area = { latitude: 34.0, longitude: -118.0, radius: 100 };

function topicsOf(area: Area): string[] {
  return Array.from(
    calculateGeohashSubscriptions(area.latitude, area.longitude, area.radius),
    tile => `blitzortung/1.1/${tile.split('').join('/')}/#`
  );
}

let broker: Aedes;
let server: net.Server;
let handler: typeof LightningHandlerModule;
let service: typeof BlitzortungModule;

const sockets = new Set<net.Socket>();
const refused = new Set<string>();
/** Every topic asked for, one list per connection, in the order the connections first subscribed. */
const asked = new Map<Client, string[]>();

function askedOn(connection: number): string[] {
  return Array.from(asked.values())[connection] ?? [];
}

function coverageStart(area: Area): number | undefined {
  return service.blitzortungService.getCoverageStart(area.latitude, area.longitude, area.radius)?.getTime();
}

function prewarm(area: Area): Promise<void> {
  return service.blitzortungService.prewarmLocation(area.latitude, area.longitude, area.radius);
}

async function pollUntil(what: () => string, deadlineMs: number, done: () => boolean): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  while (!done()) {
    if (Date.now() >= deadline) {
      throw new Error(`gave up after ${deadlineMs} ms waiting for ${what()}`);
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

beforeAll(async () => {
  broker = await Aedes.createBroker();
  broker.authorizeSubscribe = (client, sub, callback) => {
    if (client) {
      asked.set(client, [...(asked.get(client) ?? []), sub.topic]);
    }
    callback(null, refused.has(sub.topic) ? null : sub);
  };
  server = net.createServer(broker.handle);
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  vi.stubEnv('BLITZORTUNG_MQTT_URL', `mqtt://127.0.0.1:${port}`);
  handler = await import('../../src/handlers/lightningHandler.js');
  service = await import('../../src/services/blitzortung.js');
});

afterAll(async () => {
  await service?.blitzortungService.disconnect();
  await new Promise<void>(resolve => broker.close(() => resolve()));
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs();
});

describe('a lightning tile the broker refuses after a reconnect', () => {
  it('leaves its own area unknown until the broker accepts it again', async () => {
    const topicsA = topicsOf(AREA_A);
    const topicsB = topicsOf(AREA_B);
    expect(topicsA.length).toBeGreaterThan(1);
    expect(topicsA.filter(topic => topicsB.includes(topic))).toEqual([]);
    const refusedTopic = topicsA[0]!;

    await prewarm(AREA_A);
    await prewarm(AREA_B);
    expect(coverageStart(AREA_A)).toBeDefined();
    expect(coverageStart(AREA_B)).toBeDefined();

    refused.add(refusedTopic);
    const droppedAt = Date.now();
    expect(sockets.size).toBe(1);
    for (const socket of sockets) {
      socket.destroy();
    }

    // Both areas go out in one SUBSCRIBE, so area B's coverage shows that the answer was read.
    await pollUntil(
      () =>
        `the second connection's subscribe (${askedOn(1).length} topics asked) ` +
        `and coverage of area B after the drop (${coverageStart(AREA_B) ?? 'none'})`,
      15_000,
      () => askedOn(1).length > 0 && (coverageStart(AREA_B) ?? 0) > droppedAt
    );

    expect([...askedOn(1)].sort()).toEqual([...topicsA, ...topicsB].sort());
    expect(coverageStart(AREA_A)).toBeUndefined();
    expect(coverageStart(AREA_B)).toBeGreaterThan(droppedAt);

    const whileRefused = await handler.getLightningActivity({ ...AREA_A, timeWindow: 60 });
    expect(askedOn(1).filter(topic => topic === refusedTopic)).toHaveLength(2);
    expect(whileRefused.coverage.feedUnavailable).toBe(true);
    expect(handler.formatLightningActivityResponse(whileRefused)).toContain('UNKNOWN (LIVE FEED UNAVAILABLE)');

    refused.delete(refusedTopic);
    const acceptedFrom = Date.now();
    const afterAccept = await handler.getLightningActivity({ ...AREA_A, timeWindow: 60 });
    expect(afterAccept.coverage.feedUnavailable).toBe(false);
    expect(handler.formatLightningActivityResponse(afterAccept)).not.toContain('LIVE FEED UNAVAILABLE');
    expect(coverageStart(AREA_A)).toBeGreaterThanOrEqual(acceptedFrom);
  }, 40_000);
});
