/**
 * `BlitzortungService.disconnect()` on an accepted connection ends in time, whatever the broker does,
 * and a query that comes during it is answered at once (plan-lightning-disconnect). The real `mqtt`
 * client against a loopback broker, over TCP and over WebSocket. Before, a broker that left a SUBSCRIBE
 * unanswered or kept its half of the connection open held `disconnect()` with no limit.
 */

import { createHash } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { createShutdown } from '../../src/server/shutdown.js';
import { BlitzortungService } from '../../src/services/blitzortung.js';
import type { LightningStrike } from '../../src/types/lightning.js';
import { logger, LogLevel } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const PLACE = [34.05, -118.25] as const;
const OTHER = [44.05, -118.25] as const;
/** Over the 300 ms that a disconnect can take, and far under the 10 s or more of a wait with no limit. */
const SOON_MS = 1000;

const CONNECT = 1;
const SUBSCRIBE = 8;
const DISCONNECT = 14;

const sockets = new Set<Duplex>();
let server: net.Server | http.Server;
/** The type of each MQTT packet that the broker received, over all connections. */
let packets: number[] = [];
/** Whether the broker answers a SUBSCRIBE. */
let answers = true;
/** How long after the client's half the broker closes its own (TCP). `null`: never. */
let closesAfterMs: number | null = 0;
let service: BlitzortungService;
let log: MockInstance<typeof console.error>;
const level = logger.getLevel();

const count = (type: number): number => packets.filter(packet => packet === type).length;
const received = (type: number, times = 1): Promise<void> =>
  vi.waitFor(() => expect(count(type)).toBe(times), { timeout: 10_000, interval: 5 });

/** Answer each whole MQTT packet at the start of `bytes`, and return the rest. */
function answerPackets(bytes: Buffer, send: (packet: number[]) => void): Buffer {
  let at = 0;
  while (at < bytes.length) {
    let length = 0;
    let next = at + 1;
    for (let shift = 0; ; shift += 7) {
      if (next >= bytes.length) return bytes.subarray(at);
      const byte = bytes[next++];
      length += (byte & 0x7f) << shift;
      if (byte < 0x80) break;
    }
    if (next + length > bytes.length) return bytes.subarray(at);
    const type = bytes[at] >> 4;
    const body = bytes.subarray(next, next + length);
    if (type === CONNECT) send([0x20, 2, 0, 0]);
    if (type === SUBSCRIBE && answers) {
      // Accept every topic: two bytes of length, its text and one byte of options.
      const granted: number[] = [];
      for (let i = 2; i < body.length; i += 2 + body.readUInt16BE(i) + 1) granted.push(0);
      send([0x90, 2 + granted.length, body[0], body[1], ...granted]);
    }
    packets.push(type);
    at = next + length;
  }
  return Buffer.alloc(0);
}

function track(socket: Duplex): void {
  sockets.add(socket);
  socket.on('error', () => undefined);
  socket.on('close', () => sockets.delete(socket));
}

function tcpBroker(): net.Server {
  return net.createServer({ allowHalfOpen: true }, socket => {
    track(socket);
    let rest: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      rest = answerPackets(Buffer.concat([rest, chunk]), packet => socket.write(Buffer.from(packet)));
    });
    socket.on('end', () => {
      if (closesAfterMs !== null) setTimeout(() => socket.end(), closesAfterMs);
    });
  });
}

/** Never answers a close frame, and never closes the connection. */
function webSocketBroker(): http.Server {
  const broker = http.createServer();
  broker.on('upgrade', (request, socket) => {
    track(socket);
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: mqtt\r\n\r\n`
    );
    let frames: Buffer = Buffer.alloc(0);
    let rest: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      frames = Buffer.concat([frames, chunk]);
      // A client frame: opcode, length (in two more bytes when it says 126), four bytes of mask, payload.
      while (frames.length >= 6) {
        const long = (frames[1] & 0x7f) === 126;
        const start = long ? 8 : 6;
        if (frames.length < start) return;
        const length = long ? frames.readUInt16BE(2) : frames[1] & 0x7f;
        if (frames.length < start + length) return;
        const mask = frames.subarray(start - 4, start);
        const payload = Buffer.from(frames.subarray(start, start + length).map((byte, i) => byte ^ mask[i % 4]));
        if ((frames[0] & 0x0f) === 2) {
          rest = answerPackets(Buffer.concat([rest, payload]), packet =>
            socket.write(Buffer.from([0x82, packet.length, ...packet])));
        }
        frames = frames.subarray(start + length);
      }
    });
  });
  return broker;
}

async function start(scheme: 'mqtt' | 'ws', broker: net.Server | http.Server): Promise<void> {
  server = broker;
  await new Promise<void>(resolve => broker.listen(0, '127.0.0.1', () => resolve()));
  vi.stubEnv('BLITZORTUNG_MQTT_URL', `${scheme}://127.0.0.1:${(broker.address() as AddressInfo).port}`);
  service = new BlitzortungService();
}

beforeEach(() => {
  packets = [];
  answers = true;
  closesAfterMs = 0;
  log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(async () => {
  logger.setLevel(level);
  const closing = service.disconnect().catch(() => undefined);
  sockets.forEach(socket => socket.destroy());
  await Promise.race([closing, delay(2000)]);
  sockets.forEach(socket => socket.destroy());
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const prewarm = (): Promise<unknown> => service.prewarmLocation(...PLACE, 100);
const query = (place: readonly [number, number] = PLACE): Promise<LightningStrike[]> =>
  service.getLightningStrikes(...place, 100, 60);
const reasonOf = (strikes: LightningStrike[]): string | undefined => service.getFeedFailure(strikes)?.reason;
const coverageStart = (): Date | null => service.getCoverageStart(...PLACE, 100);

/** The outcome of `work`, or a failed test when it is not there in time. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  const LATE = Symbol('late');
  const outcome = await Promise.race([work, delay(ms, LATE)]);
  if (outcome === LATE) throw new Error(`still waiting after ${ms} ms`);
  return outcome as T;
}

const lines = (): { message: string; metadata?: object }[] =>
  log.mock.calls.map(([line]) => JSON.parse(String(line)) as { message: string; metadata?: object });
/** What each `Disconnected` line carries. */
const disconnectedLines = (): (object | undefined)[] =>
  lines().filter(({ message }) => message.startsWith('Disconnected from')).map(({ metadata }) => metadata);

/** From the disconnect on, at DEBUG level too, no line names the broker or the place. */
function expectPrivateLines(): void {
  const all = lines();
  const from = all.findIndex(({ message }) => message.startsWith('Disconnecting'));
  expect(from).toBeGreaterThanOrEqual(0);
  const text = JSON.stringify(all.slice(from).map(({ message, metadata }) => [message, metadata]));
  expect(text).not.toMatch(/127\.0\.0\.1|34\.|118\./);
  expect(text).not.toContain(String((server.address() as AddressInfo).port));
}

/** Nothing of the old client touches the next connection. */
async function expectNewConnectionWorks(): Promise<void> {
  answers = true;
  closesAfterMs = 0;
  const before = count(CONNECT);
  await within(10_000, prewarm());
  await delay(50);
  expect(count(CONNECT)).toBe(before + 1);
  expect(coverageStart()).not.toBeNull();
}

describe('over TCP', () => {
  beforeEach(() => start('mqtt', tcpBroker()));

  it('a query that comes while the connection closes is answered at once', async () => {
    closesAfterMs = null;
    await prewarm();
    expect(coverageStart()).not.toBeNull();

    let closed = false;
    const closing = service.disconnect().finally(() => { closed = true; });
    const queries = Promise.all([query(PLACE), query(OTHER)]);
    const startDuring = coverageStart();
    expect((await within(3000, queries)).map(reasonOf)).toEqual(['connection_error', 'connection_error']);
    // Refused at once, not at the end of the close.
    expect(closed).toBe(false);
    await within(3000, closing);
    // The connection still counted as accepted, and was watched no more.
    expect(startDuring).toBeNull();
    expect([count(CONNECT), count(SUBSCRIBE)]).toEqual([1, 1]);
  });

  it('a SUBSCRIBE with no answer does not hold it, nor its query', async () => {
    answers = false;
    const strikes = query();
    await received(SUBSCRIBE);

    await within(SOON_MS, service.disconnect());
    expect(reasonOf(await within(SOON_MS, strikes))).toBe('subscribe_failed');
    await vi.waitFor(() => expect(sockets.size).toBe(0), { timeout: 5000, interval: 10 });
    expect(disconnectedLines()).toEqual([{ forced: true }]);
    await expectNewConnectionWorks();
  });

  it('a broker that keeps its half open does not hold it', async () => {
    logger.setLevel(LogLevel.DEBUG);
    closesAfterMs = null;
    await prewarm();
    const { stream } = (service as unknown as { client: { stream: Duplex } }).client;

    const closing = service.disconnect();
    await within(SOON_MS, closing);
    expect(stream.destroyed).toBe(true);
    // The late callback of `end` comes after the forced close.
    await delay(50);
    expect(disconnectedLines()).toEqual([{ forced: true }]);
    expectPrivateLines();
    await expectNewConnectionWorks();
  });

  it('a query whose time ends before the forced close is marked as failed', async () => {
    closesAfterMs = null;
    await prewarm();
    const strikes = runWithToolBudget(100, () => query());
    // Its area is accepted already, so it only collects once its promises have run. No timer can
    // fire before this tick.
    await new Promise<void>(resolve => process.nextTick(resolve));
    let closed = false;
    const closing = service.disconnect().finally(() => { closed = true; });
    expect(reasonOf(await within(SOON_MS, strikes))).toBe('connection_error');
    expect(closed).toBe(false);
    await closing;
  });

  it('calls that overlap share one close, and leave the next connection alone', async () => {
    closesAfterMs = null;
    await prewarm();
    const first = service.disconnect();
    await within(SOON_MS, service.disconnect());
    expect(disconnectedLines()).toEqual([{ forced: true }]);

    await expectNewConnectionWorks();
    await first;
    expect(coverageStart()).not.toBeNull();
    // The service still holds the second connection, so it opens no third.
    await prewarm();
    expect(count(CONNECT)).toBe(2);
  });

  it('a broker that closes with the SUBSCRIBE open does not hold it', async () => {
    answers = false;
    const strikes = query();
    await received(SUBSCRIBE);

    const closing = service.disconnect();
    sockets.forEach(socket => socket.destroy());
    await within(SOON_MS, closing);
    await within(SOON_MS, strikes);
    await expectNewConnectionWorks();
  });

  it('a normal close sends a DISCONNECT and is not forced', async () => {
    logger.setLevel(LogLevel.DEBUG);
    closesAfterMs = 20;
    await prewarm();
    await within(SOON_MS, service.disconnect());
    await received(DISCONNECT);
    expect(disconnectedLines()).toEqual([undefined]);
    expectPrivateLines();
  });

  it('a shutdown goes on to its next step and exits 0', async () => {
    answers = false;
    const strikes = query();
    await received(SUBSCRIBE);
    const ran: string[] = [];
    const exit = vi.fn();
    const shutdown = createShutdown({
      deadlineMs: 1500,
      exit,
      steps: [
        { name: 'mqtt', run: async () => { await service.disconnect(); ran.push('mqtt'); } },
        { name: 'server', run: () => { ran.push('server'); } },
      ],
    });
    await within(3000, shutdown('test'));
    expect(ran).toEqual(['mqtt', 'server']);
    expect(exit.mock.calls).toEqual([[0]]);
    await strikes;
  });
});

describe('over WebSocket', () => {
  beforeEach(() => start('ws', webSocketBroker()));

  it('a SUBSCRIBE with no answer does not hold it', async () => {
    answers = false;
    const strikes = query();
    await received(SUBSCRIBE);
    await within(SOON_MS, service.disconnect());
    await within(SOON_MS, strikes);
    // This broker keeps its own half open, so it sees only the end of the client's.
    const [socket] = sockets;
    await vi.waitFor(() => expect(socket.readableEnded).toBe(true), { timeout: 5000, interval: 10 });
  });

  it('a connection that failed on a bad frame does not hold it, and its late end touches nothing', async () => {
    await prewarm();
    const [old] = sockets;
    const { stream } = (service as unknown as { client: { stream: Duplex } }).client;
    const strikes = runWithToolBudget(1500, () => query());
    // A reserved opcode. The `ws` stream is destroyed, and its `close` waits for the broker's.
    old.write(Buffer.from([0x83, 0]));
    await vi.waitFor(() => expect(stream.destroyed).toBe(true), { timeout: 5000, interval: 5 });

    await within(SOON_MS, service.disconnect());
    expect(disconnectedLines()).toEqual([{ forced: true }]);
    await expectNewConnectionWorks();
    // The new connection does not hide from the older query that its own was lost.
    expect(reasonOf(await within(5000, strikes))).toBe('connection_error');

    const healthy = runWithToolBudget(500, () => query());
    await new Promise<void>(resolve => process.nextTick(resolve));
    const closed = new Promise(resolve => stream.once('close', resolve));
    old.destroy();
    await within(5000, closed);
    expect(coverageStart()).not.toBeNull();
    expect(reasonOf(await within(5000, healthy))).toBeUndefined();
  });
});
