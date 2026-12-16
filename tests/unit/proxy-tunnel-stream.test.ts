import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import net from 'node:net';
import tls from 'node:tls';
import { Duplex } from 'node:stream';
import { createTunnelAgent } from '../../src/utils/proxyTunnel.js';

/**
 * One test per contract of the stream wrapper that carries the origin's TLS over the proxy socket
 * (`TunnelStream` in src/utils/proxyTunnel.ts, nodejs/node#68144). The wrapper is private, so it is
 * reached the way the code reaches it: `net.connect` is spied to return a fake proxy socket, the
 * CONNECT answer is pushed, and `tls.connect` is spied to capture `options.socket`, which is the
 * wrapper. The fake is a real `Duplex`, so end, close, error and backpressure behave as on a socket.
 * No socket is opened. The real-socket rows are in tests/integration/proxy-tunnel-pending-read.test.ts.
 */

const PROXY_VARS = [
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
  'HTTP_PROXY',
  'http_proxy'
] as const;

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = {};
  for (const name of PROXY_VARS) {
    savedEnv[name] = process.env[name];
    delete process.env[name];
  }
});

afterEach(() => {
  for (const name of PROXY_VARS) {
    const value = savedEnv[name];
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  vi.restoreAllMocks();
});

/** Let pending stream work run: several turns of the event loop, never a fixed sleep. */
async function turns(count = 30): Promise<void> {
  for (let i = 0; i < count; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

interface FakeOptions {
  /** Called on every `_read` of the fake; may push more. */
  onRead?: (fake: FakeProxySocket) => void;
  /** Hold every write's callback after the CONNECT request, to be released by hand. */
  holdWrites?: boolean;
  /** Node's `net.Socket` default is `false`; a plain `Duplex` defaults to `true`. */
  allowHalfOpen?: boolean;
}

/** The proxy socket: a real `Duplex` with the one extra method the agent calls. */
class FakeProxySocket extends Duplex {
  readonly written: Buffer[] = [];
  readonly held: Array<() => void> = [];
  ended = false;
  readonly setKeepAlive = vi.fn();

  constructor(private readonly fakeOptions: FakeOptions) {
    super({ allowHalfOpen: fakeOptions.allowHalfOpen ?? true });
  }

  override _read(): void {
    this.fakeOptions.onRead?.(this);
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.written.push(chunk);
    // The first write is the CONNECT request; only later ones are held.
    if (this.fakeOptions.holdWrites && this.written.length > 1) {
      this.held.push(() => callback());
      return;
    }
    callback();
  }

  override _final(callback: (error?: Error | null) => void): void {
    this.ended = true;
    callback();
  }
}

interface Harness {
  proxy: FakeProxySocket;
  /** `options.socket` of the origin's `tls.connect`: the wrapper under test. */
  stream: Duplex;
}

/** Run `createConnection` to the hand-over, with `rest` arriving in the same chunk as the 200 answer. */
async function handOver(fakeOptions: FakeOptions = {}, rest = ''): Promise<Harness> {
  const proxy = new FakeProxySocket(fakeOptions);
  vi.spyOn(net, 'connect').mockImplementation(() => proxy as unknown as net.Socket);
  let captured: Duplex | undefined;
  vi.spyOn(tls, 'connect').mockImplementation(((options: tls.ConnectionOptions) => {
    captured = options.socket as Duplex;
    return new Duplex({ read() {}, write(_chunk, _encoding, callback) { callback(); } });
  }) as unknown as typeof tls.connect);
  const agent = createTunnelAgent(new URL('http://proxy.invalid:3128'), new AbortController().signal);
  agent.createConnection({ host: 'origin.invalid', port: 443 } as never, () => undefined);
  proxy.emit('connect');
  proxy.push(`HTTP/1.1 200 Connection established\r\n\r\n${rest}`);
  await turns();
  if (captured === undefined) {
    throw new Error('the origin handshake never started: no stream reached tls.connect');
  }
  return { proxy, stream: captured };
}

describe('TunnelStream contracts', () => {
  it('1. bytes that came with the 200 answer arrive first, then later bytes, in order', async () => {
    const { proxy, stream } = await handOver({}, 'early');
    const received: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => received.push(chunk));
    proxy.push('late');
    await turns();
    expect(Buffer.concat(received).toString()).toBe('earlylate');
  });

  it('2. with nobody reading, the proxy socket is not drained', async () => {
    let live = false;
    let pulled = 0;
    const { proxy, stream } = await handOver({
      onRead: (fake) => {
        if (live && pulled < 2000) {
          pulled++;
          setImmediate(() => fake.push(Buffer.alloc(64 * 1024)));
        }
      }
    });
    live = true;
    proxy.push(Buffer.alloc(64 * 1024));
    stream.read(0);
    await turns(50);
    // 0 would prove nothing: the source must have been asked at least once.
    expect(pulled).toBeGreaterThanOrEqual(1);
    expect(pulled).toBeLessThanOrEqual(4);
  });

  it("3. a write's callback waits for the proxy socket's own callback, and write returns false when it stalls", async () => {
    const { proxy, stream } = await handOver({ holdWrites: true });
    let calledBack = 0;
    const ok = stream.write(Buffer.alloc(64 * 1024), () => {
      calledBack++;
    });
    await turns();
    expect(ok).toBe(false);
    expect(proxy.held).toHaveLength(1);
    expect(calledBack).toBe(0);
    proxy.held[0]?.();
    await turns();
    expect(calledBack).toBe(1);
  });

  it("4. the proxy socket's end ends the stream", async () => {
    const { proxy, stream } = await handOver();
    let ended = false;
    stream.on('end', () => {
      ended = true;
    });
    stream.resume();
    proxy.push(null);
    await turns();
    expect(ended).toBe(true);
  });

  it('5. ending the stream ends the proxy socket', async () => {
    const { proxy, stream } = await handOver();
    stream.end();
    await turns();
    expect(proxy.ended).toBe(true);
  });

  it("6. the proxy socket's error reaches the stream as the same object, code included", async () => {
    const { proxy, stream } = await handOver();
    const received: Error[] = [];
    stream.on('error', (err: Error) => received.push(err));
    const failure = Object.assign(new Error('write failed'), { code: 'EPIPE' });
    proxy.destroy(failure);
    await turns();
    expect(received).toHaveLength(1);
    expect(received[0]).toBe(failure);
    expect((received[0] as NodeJS.ErrnoException).code).toBe('EPIPE');
    expect(stream.destroyed).toBe(true);
  });

  it('7. a close with no error closes the stream', async () => {
    const { proxy, stream } = await handOver();
    let closed = false;
    stream.on('close', () => {
      closed = true;
    });
    proxy.destroy();
    await turns();
    expect(closed).toBe(true);
    expect(stream.destroyed).toBe(true);
  });

  it('8. destroying the stream destroys the proxy socket, and a later error on it is not uncaught', async () => {
    const { proxy, stream } = await handOver();
    stream.destroy();
    await turns();
    expect(proxy.destroyed).toBe(true);
    expect(() => proxy.emit('error', new Error('late error'))).not.toThrow();
  });

  it('9. the proxy socket gets setKeepAlive(true, 60000) after the upgrade', async () => {
    const { proxy } = await handOver();
    expect(proxy.setKeepAlive).toHaveBeenCalledTimes(1);
    expect(proxy.setKeepAlive).toHaveBeenCalledWith(true, 60_000);
  });

  it("10. the proxy socket's end does not end or close it: allowHalfOpen is true and it stays writable until the stream is ended", async () => {
    // A net.Socket defaults to allowHalfOpen false, so this fake does too.
    const { proxy, stream } = await handOver({ allowHalfOpen: false });
    expect(proxy.allowHalfOpen).toBe(true);
    stream.resume();
    proxy.push(null);
    await turns();
    expect(proxy.writableEnded).toBe(false);
    expect(proxy.destroyed).toBe(false);
    stream.end();
    await turns();
    expect(proxy.writableEnded).toBe(true);
  });
});
