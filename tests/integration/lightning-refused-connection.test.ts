/**
 * A broker that refuses the connection itself: the real `mqtt` client against a loopback server that
 * answers the CONNECT with a refusing CONNACK, and passes later connections to an `aedes` broker.
 *
 * This is the guard for what only the real client can show: that it tries again after a refusal,
 * and that it reads the wait which the service sets in its `error` handler for that same try. The
 * unit tests check the values of the waits; here two private fields shorten them.
 *
 * Each case builds its own `BlitzortungService`, which reads `BLITZORTUNG_MQTT_URL` when it is
 * constructed. Real timers: about 10 s of waits, one reconnect of 5 s and one collection window of
 * 10 s. A timer can be late and is never early, so each wait has a lower limit only.
 */

import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { Aedes } from 'aedes';
import { it, expect, afterEach, beforeAll, vi } from 'vitest';
import type * as BlitzortungModule from '../../src/services/blitzortung.js';

type Service = InstanceType<typeof BlitzortungModule.BlitzortungService>;

const TIMEOUT_MS = 40_000;
/** Tiles 9mg, 9mu, 9q5 and 9qh. */
const PLACE = [34.0, -118.0, 100] as const;
const PLACE_TOPICS = [
  'blitzortung/1.1/9/m/g/#', 'blitzortung/1.1/9/m/u/#', 'blitzortung/1.1/9/q/5/#', 'blitzortung/1.1/9/q/h/#'
];

let BlitzortungService: typeof BlitzortungModule.BlitzortungService;
let cleanUp: Array<() => Promise<unknown>> = [];

beforeAll(async () => {
  ({ BlitzortungService } = await import('../../src/services/blitzortung.js'));
});

afterEach(async () => {
  for (const step of cleanUp) {
    await step();
  }
  cleanUp = [];
  vi.unstubAllEnvs();
});

/** A server that refuses the first connections with these return codes, and a service that uses it. */
async function setup(codes: number[], firstWaitMs: number, longestWaitMs: number) {
  const broker = await Aedes.createBroker();
  const asked: string[] = [];
  broker.authorizeSubscribe = (_client, sub, callback) => {
    asked.push(sub.topic);
    callback(null, sub);
  };
  /** When each connection came, on the monotonic clock. */
  const connects: number[] = [];
  const open = new Set<net.Socket>();
  let mostOpen = 0;
  const server = net.createServer(socket => {
    const code = codes[connects.length];
    connects.push(performance.now());
    open.add(socket);
    mostOpen = Math.max(mostOpen, open.size);
    socket.on('close', () => open.delete(socket));
    socket.on('error', () => undefined);
    if (code === undefined) {
      broker.handle(socket);
    } else {
      socket.once('data', () => socket.end(Buffer.from([0x20, 0x02, 0x00, code])));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  vi.stubEnv('BLITZORTUNG_MQTT_URL', `mqtt://127.0.0.1:${(server.address() as AddressInfo).port}`);

  const service: Service = new BlitzortungService();
  const waits = service as unknown as { refusedFirstWaitMs: number; refusedLongestWaitMs: number };
  waits.refusedFirstWaitMs = firstWaitMs;
  waits.refusedLongestWaitMs = longestWaitMs;

  cleanUp.push(
    () => service.disconnect(),
    () => new Promise<void>(resolve => broker.close(() => resolve())),
    () => new Promise<void>(resolve => server.close(() => resolve()))
  );
  const gaps = (): number[] => connects.slice(1).map((time, i) => time - connects[i]);
  return { service, asked, connects, open, gaps, mostOpen: () => mostOpen };
}

async function until(what: string, deadlineMs: number, done: () => boolean): Promise<void> {
  const deadline = performance.now() + deadlineMs;
  while (!done()) {
    if (performance.now() >= deadline) {
      throw new Error(`gave up after ${deadlineMs} ms waiting for ${what}`);
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

it('tries again with doubling waits while the server is unavailable, and recovers by itself', async () => {
  const { service, asked, connects, open, gaps, mostOpen } = await setup([3, 3, 3, 3], 200, 600_000);

  const first = await service.getLightningStrikes(47.0, 8.0, 100, 60);
  expect(service.getFeedFailure(first)?.reason).toBe('connection_error');
  // A second area waits on the same client
  const waiting = service.getLightningStrikes(...PLACE, 60);
  await until('the accepted connection', 15_000, () => connects.length === 5);
  const acceptedFrom = Date.now() - 100;
  await until('coverage of the waiting area', 5_000, () => service.getCoverageStart(...PLACE) !== null);

  const [a, b, c, d] = gaps();
  expect(a).toBeGreaterThanOrEqual(180);
  expect(b).toBeGreaterThanOrEqual(360);
  expect(c).toBeGreaterThanOrEqual(720);
  expect(d).toBeGreaterThanOrEqual(1_440);
  expect([b > a, c > b, d > c]).toEqual([true, true, true]);
  expect([...asked].sort()).toEqual(PLACE_TOPICS);
  expect(service.getCoverageStart(...PLACE)?.getTime()).toBeGreaterThanOrEqual(acceptedFrom);
  expect(service.getFeedFailure(await waiting)).toBeNull();

  // The accepted connection drops: the wait is the usual 5 s again, not the 1.6 s that was last
  const droppedAt = performance.now();
  open.forEach(socket => socket.destroy());
  await until('the reconnect', 15_000, () => connects.length === 6);
  expect(connects[5] - droppedAt).toBeGreaterThanOrEqual(4_500);
  expect(mostOpen()).toBe(1);
}, TIMEOUT_MS);

// Longer than the usual 5 s, so a client that read the old value is seen
it('waits the longest time at once after a refused login (code 5)', async () => {
  const { service, connects, gaps, mostOpen } = await setup([5], 200, 7_000);

  await service.getLightningStrikes(...PLACE, 60);
  await until('the second connection', 15_000, () => connects.length === 2);

  expect(gaps()[0]).toBeGreaterThanOrEqual(6_300);
  expect(mostOpen()).toBe(1);
}, TIMEOUT_MS);
