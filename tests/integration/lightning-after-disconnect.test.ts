/**
 * `BlitzortungService.disconnect()` and the work that is under way when it is called
 * (plan-small-faults-1225b D5, D6): the real `mqtt` client against a loopback server that holds the
 * CONNECT, so the first connect never ends by itself. Before, work that still loaded the `mqtt` package
 * opened a connection after the disconnect, and callers of a first connect waited for its 30 s limit.
 */

import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { setImmediate as eventLoopTurn, setTimeout as delay } from 'node:timers/promises';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BlitzortungService } from '../../src/services/blitzortung.js';
import type { LightningStrike } from '../../src/types/lightning.js';
import { logger, LogLevel } from '../../src/utils/logger.js';

const PLACE = [34.05, -118.25] as const;
/** Far under the 30 s of a connect, and far over what a settled caller needs. */
const SOON_MS = 3000;

const sockets = new Set<net.Socket>();
let server: net.Server;
let connects = 0;
/** The answer to the CONNECT; none holds it. */
let connack: Buffer | undefined;
let service: BlitzortungService;

beforeEach(async () => {
  connects = 0;
  connack = undefined;
  server = net.createServer(socket => {
    connects++;
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    socket.once('data', () => {
      if (connack) socket.write(connack);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  vi.stubEnv('BLITZORTUNG_MQTT_URL', `mqtt://127.0.0.1:${(server.address() as AddressInfo).port}`);
  service = new BlitzortungService();
});

afterEach(async () => {
  await service.disconnect();
  sockets.forEach(socket => socket.destroy());
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Pre-warm logs its own failure and never rejects. */
const prewarm = (): Promise<unknown> => service.prewarmLocation(...PLACE, 100);
const query = (): Promise<LightningStrike[]> => service.getLightningStrikes(...PLACE, 100, 60);
const reasonOf = (strikes: LightningStrike[]): string | undefined => service.getFeedFailure(strikes)?.reason;
const connected = (count: number): Promise<void> =>
  vi.waitFor(() => expect(connects).toBe(count), { timeout: 10_000, interval: 10 });

/** The outcome of `work`, or a failed test when it is not there soon. */
async function soon<T>(work: Promise<T>): Promise<T> {
  const LATE = Symbol('late');
  const outcome = await Promise.race([work, delay(SOON_MS, LATE)]);
  if (outcome === LATE) throw new Error(`still waiting after ${SOON_MS} ms`);
  return outcome as T;
}

describe('a call that began before a disconnect with no client yet', () => {
  it('pre-warm opens no connection', async () => {
    const warm = prewarm();
    await service.disconnect();
    await soon(warm);
    await delay(300);
    expect(connects).toBe(0);
  });

  it('a query opens none either, and answers with the feed marked as failed', async () => {
    const strikes = query();
    await service.disconnect();
    expect(reasonOf(await soon(strikes))).toBe('connection_error');
    await delay(300);
    expect(connects).toBe(0);
  });
});

describe('a disconnect during the first connect', () => {
  it('ends it and the query beside it at once, and a later call connects again', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const cleared = vi.spyOn(globalThis, 'clearTimeout');
    const first = prewarm();
    await connected(1);
    const beside = query();
    await eventLoopTurn();

    await service.disconnect();
    await soon(first);
    expect(reasonOf(await soon(beside))).toBe('connection_error');
    expect(connects).toBe(1);
    // The connect's own limit, and the one of the `mqtt` client: neither holds the process.
    const limits = timers.mock.calls.flatMap(([, ms], i) => (ms === 30_000 ? [timers.mock.results[i].value as unknown] : []));
    expect(limits.length).toBeGreaterThan(0);
    const clearedTimers = cleared.mock.calls.map(([timer]) => timer as unknown);
    expect(limits.filter(timer => !clearedTimers.includes(timer))).toEqual([]);

    const again = prewarm();
    await connected(2);
    await service.disconnect();
    await soon(again);
  });

  it('a query that waited does not go over to the next connection', async () => {
    const first = prewarm();
    await connected(1);
    const old = query();
    await eventLoopTurn();

    await service.disconnect();
    // Before the old query looks at the connection again (it does so every 100 ms).
    let nextSettled = false;
    const next = prewarm().finally(() => { nextSettled = true; });
    expect(reasonOf(await soon(old))).toBe('connection_error');
    await connected(2);
    expect(nextSettled).toBe(false);

    await service.disconnect();
    await soon(Promise.all([first, next]));
  });

  it.each([
    ['closes', undefined],
    ['reports an error', new Error('store close failed')],
  ])('a query that comes while the client closes ends when it %s', async (_label, failure) => {
    const first = prewarm();
    await connected(1);
    // The real close is too quick to come in between, so its callback is held here.
    const client = (service as unknown as {
      client: { end: (force: boolean, options: object, done: (error?: Error) => void) => unknown };
    }).client;
    const end = client.end.bind(client);
    let release: () => void = () => undefined;
    client.end = (force, options, done) =>
      end(force, options, () => { release = () => done(failure); });

    const closing = service.disconnect().then(() => undefined, (error: unknown) => error);
    await soon(first);
    let ended = false;
    const during = query().finally(() => { ended = true; });
    await delay(300);
    expect(ended).toBe(false);
    release();
    expect(await soon(closing)).toBe(failure);
    expect(reasonOf(await soon(during))).toBe('connection_error');
    expect(connects).toBe(1);
  });
});

it('a disconnect at the moment the broker accepts: the query subscribes to nothing', async () => {
  connack = Buffer.from([0x20, 0x02, 0x00, 0x00]);
  const strikes = query();
  await vi.waitFor(() => expect((service as unknown as { client: unknown }).client).not.toBeNull(), { interval: 1 });
  let closed: Promise<void> | undefined;
  (service as unknown as { client: net.Socket }).client.once('connect', () => { closed = service.disconnect(); });
  expect(reasonOf(await soon(strikes))).toBe('connection_error');
  expect(closed).toBeDefined();
  await closed;
});

it('no line of the disconnect names the broker, the place or the text of an error', async () => {
  const level = logger.getLevel();
  logger.setLevel(LogLevel.DEBUG);
  const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const quiet = new BlitzortungService();
    const strikes = quiet.getLightningStrikes(...PLACE, 100, 60);
    await connected(1);
    await quiet.disconnect();
    await soon(strikes);
    const lines = spy.mock.calls.map(([line]) => JSON.parse(String(line)) as { message: string; metadata?: object });
    const port = String((server.address() as AddressInfo).port);
    expect(lines.filter(line => JSON.stringify(line.metadata ?? {}).includes(port)).map(line => line.message)).toEqual([
      'SECURITY: Using plaintext MQTT connection (unencrypted)',
      'Connecting to Blitzortung MQTT broker',
    ]);
    const from = lines.findIndex(line => line.message.startsWith('Disconnecting'));
    const after = lines.slice(from).map(({ message, metadata }) => [message, metadata]);
    expect(after).toContainEqual(['Failed to fetch lightning data', { reason: 'connection_error', name: 'Error' }]);
    expect(JSON.stringify(after)).not.toMatch(/127\.0\.0\.1|34\.|118\.|client disconnected/);
  } finally {
    logger.setLevel(level);
  }
});
