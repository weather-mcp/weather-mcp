/**
 * `BlitzortungService.disconnect()` while the connection is still being made: the real `mqtt` client
 * against a loopback server that accepts the socket and never answers the CONNECT.
 *
 * A plain `end` of the client sends nothing in that state and leaves the socket open: until the
 * client's own 30 s limit when the broker stays silent, and for longer when it accepts. The service
 * reported a disconnect all the same. Only the server can show that the socket closed.
 */

import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { it, expect, afterEach, vi } from 'vitest';
import { BlitzortungService } from '../../src/services/blitzortung.js';

const sockets = new Set<net.Socket>();
let server: net.Server | null = null;

afterEach(async () => {
  sockets.forEach(socket => socket.destroy());
  await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
  server = null;
  vi.unstubAllEnvs();
});

it.each([
  { label: 'the first connect', refusals: 0 },
  { label: 'a reconnect after a refusal', refusals: 1 }
])('closes the socket of $label that the broker has not answered', async ({ refusals }) => {
  let connects = 0;
  let heldConnect: () => void = () => undefined;
  const held = new Promise<void>(resolve => { heldConnect = resolve; });
  let heldClosed = false;
  server = net.createServer(socket => {
    const refuse = connects++ < refusals;
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => {
      sockets.delete(socket);
      heldClosed ||= !refuse;
    });
    // The CONNECT has arrived: refuse it (code 3), or hold it without an answer
    socket.once('data', () => {
      if (refuse) {
        socket.end(Buffer.from([0x20, 0x02, 0x00, 3]));
      } else {
        heldConnect();
      }
    });
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  vi.stubEnv('BLITZORTUNG_MQTT_URL', `mqtt://127.0.0.1:${(server.address() as AddressInfo).port}`);

  const service = new BlitzortungService();
  (service as unknown as { refusedFirstWaitMs: number }).refusedFirstWaitMs = 50;
  void service.prewarmLocation(34.0, -118.0, 100).catch(() => undefined);
  await held;
  expect(sockets.size).toBe(1);

  await service.disconnect();

  // Well under the client's own 30 s limit, which would also close it
  await vi.waitFor(() => expect(heldClosed).toBe(true), { timeout: 10_000, interval: 20 });
  expect(connects).toBe(refusals + 1);
});
