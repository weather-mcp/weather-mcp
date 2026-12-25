/**
 * Callers that wait on a first broker connection that fails twice: the real `mqtt` client against an
 * in-process `aedes` broker behind a server that resets the first two connections. (It must be
 * a transport failure: after a refusal in the CONNACK the service waits longer than 5 s.
 * `lightning-refused-connection.test.ts` covers that.)
 *
 * mqtt.js queues a subscribe that is sent while it is offline, and still sends the packet after a
 * later failure has ended its callback. The broker would then feed tiles that the service does not
 * track, which only the real client can show.
 *
 * `BlitzortungService` is a singleton that reads `BLITZORTUNG_MQTT_URL` at import, so this case has
 * its own file and no static import that reaches it. Real timers: two reconnects of 5 s.
 */

import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { Aedes } from 'aedes';
import { it, expect, beforeAll, afterAll, vi } from 'vitest';
import type * as BlitzortungModule from '../../src/services/blitzortung.js';
import { calculateGeohashSubscriptions } from '../../src/utils/geohash.js';

const REFUSED_CONNECTIONS = 2;

type Area = readonly [latitude: number, longitude: number, radiusKm: number];
const FIRST: Area = [47.0, 8.0, 10];
const WAITING_A: Area = [40.0, -74.0, 10];
const WAITING_B: Area = [34.0, -118.0, 10];

function topicsOf(area: Area): string[] {
  return Array.from(
    calculateGeohashSubscriptions(...area),
    tile => `blitzortung/1.1/${tile.split('').join('/')}/#`
  );
}

let broker: Aedes;
let server: net.Server;
let service: typeof BlitzortungModule.blitzortungService;
let connections = 0;
const asked: string[] = [];

beforeAll(async () => {
  broker = await Aedes.createBroker();
  broker.authorizeSubscribe = (_client, sub, callback) => {
    asked.push(sub.topic);
    callback(null, sub);
  };
  server = net.createServer(socket => {
    connections++;
    if (connections <= REFUSED_CONNECTIONS) {
      socket.on('error', () => {});
      socket.once('data', () => socket.resetAndDestroy());
      return;
    }
    broker.handle(socket);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  vi.stubEnv('BLITZORTUNG_MQTT_URL', `mqtt://127.0.0.1:${port}`);
  ({ blitzortungService: service } = await import('../../src/services/blitzortung.js'));
});

afterAll(async () => {
  await service?.disconnect();
  await new Promise<void>(resolve => broker.close(() => resolve()));
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs();
});

it('asks the broker once for each tile, and tracks every tile it asked for', async () => {
  await Promise.all([
    service.prewarmLocation(...FIRST),
    service.prewarmLocation(...WAITING_A),
    service.prewarmLocation(...WAITING_B)
  ]);
  // Time for a packet that nothing waits for any more to reach the broker.
  await vi.waitFor(() => expect(connections).toBe(REFUSED_CONNECTIONS + 1), { timeout: 15_000, interval: 50 });
  await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0), { timeout: 5_000, interval: 50 });

  // The caller that opened the connection failed with it; the two that waited did not.
  expect([...asked].sort()).toEqual([...topicsOf(WAITING_A), ...topicsOf(WAITING_B)].sort());
  expect(service.getCoverageStart(...WAITING_A)).not.toBeNull();
  expect(service.getCoverageStart(...WAITING_B)).not.toBeNull();
  expect(service.getCoverageStart(...FIRST)).toBeNull();
}, 40_000);
