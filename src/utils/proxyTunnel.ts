/**
 * A per-request CONNECT tunnel agent that the request deadline can cancel.
 *
 * Lifecycle contract (design plan `plan-proxy-socket-release`):
 * - The cancel hook is the deadline's own `AbortSignal`, handed to an agent built for that one
 *   request — not the request. Node emits no event (`close`, `error`, `abort`, `socket`) on an
 *   `http.ClientRequest` destroyed before it is assigned a socket, so an agent that listens to
 *   the request never learns that the CONNECT it is waiting on is no longer wanted. Measured: that
 *   agent, axios's bundled https-proxy-agent 5, https-proxy-agent 9 and Node's native env proxy
 *   all leave the proxy socket open behind a proxy that never answers.
 * - `createConnection` settles through its callback (the agent-base 7 shape): Node's
 *   `Agent.createSocket` accepts a returned socket or the callback, so its request bookkeeping is
 *   unchanged. Every path settles the callback exactly once.
 * - A 200 answer is upgraded to TLS to the origin, as https-proxy-agent 5 does
 *   (`dist/agent.js:118-128`). An IP origin is upgraded with no SNI and with the IP as `host`, so
 *   the certificate identity is still checked against the IP. A synchronous throw from the upgrade
 *   settles the request with a fixed message and the thrown code; it never escapes the socket
 *   handler. No other answer is replayed: the CONNECT leg is not authenticated,
 *   and hpa 5's replay (`agent.js:130-152`) hands the proxy's bytes to the request as the origin's
 *   HTTPS response, so a `203` with a body would be an accepted answer that no TLS ever covered.
 *   A 4xx or 5xx reaches the request as a response built here from the status code alone, so a 407
 *   still reaches every service's error mapper as `response.status` 407. Any other status is
 *   `ECONNRESET`. No origin request byte reaches the proxy on either path. A proxy that closes
 *   before answering is `ECONNRESET`; a socket error keeps its own code (G138) under a fixed
 *   message, because Node's names the proxy endpoint.
 * - The origin's TLS runs over a stream wrapper (`TunnelStream`), never over the proxy socket itself.
 *   Node 22.24.0, 24.24.0 and 26.15.0 fail a request whose new socket has unread bytes on its
 *   descriptor (nodejs/node#68144). Over a live TCP socket the origin's handshake bytes are those
 *   bytes; a wrapped socket has no descriptor to look at. Waiting for `secureConnect` before the
 *   hand-over is worse, not better: a session ticket sent in a separate read then fails the request.
 * - No pooling: `keepAlive: false`. The tunnel it replaces sent `Connection: close` too.
 * - It logs nothing and never stringifies the proxy URL, which can carry credentials. No error it
 *   produces names the proxy host, port or userinfo.
 *
 * Node 18 compatible: no `AbortSignal.any`, no `AbortSignal.timeout`.
 */

import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import type { ClientRequest } from 'node:http';
import { Duplex } from 'node:stream';
import { getProxyForUrl } from 'proxy-from-env';

/** A CONNECT answer whose header block has not ended by this many bytes is treated as a reset. */
const MAX_CONNECT_RESPONSE_BYTES = 64 * 1024;

const HEADER_TERMINATOR = '\r\n\r\n';

type ConnectionCallback = (err: Error | null, stream: Duplex) => void;

/**
 * The proxy axios would use for `url`, from the same `proxy-from-env` function axios calls
 * (`HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`, either case). `undefined` for no proxy, or for a proxy
 * value that is not a URL.
 */
export function tunnelProxyFor(url: string): URL | undefined {
  const raw = getProxyForUrl(url);
  if (!raw) {
    return undefined;
  }
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

/** Percent-decode URL userinfo; a malformed escape (`%ZZ`) goes out literally instead of throwing. */
function decodeUserinfo(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The CONNECT request for `host:port`, with `Proxy-Authorization` when the proxy URL has userinfo. */
export function buildConnectRequest(host: string, port: number, proxy: URL): string {
  const authority = `${net.isIPv6(host) ? `[${host}]` : host}:${port}`;
  let request = `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nConnection: close\r\n`;
  if (proxy.username || proxy.password) {
    const credentials = `${decodeUserinfo(proxy.username)}:${decodeUserinfo(proxy.password)}`;
    request += `Proxy-Authorization: Basic ${Buffer.from(credentials).toString('base64')}\r\n`;
  }
  return request + '\r\n';
}

/**
 * The proxy's answer, once its header block is complete: the status code and the byte offset just
 * past the blank line. `undefined` while incomplete. A first line that is not `HTTP/`, or a header
 * block past 64 KiB, is `statusCode: 0` — the caller treats it as a reset.
 */
export function parseConnectResponse(
  buffered: Buffer
): { statusCode: number; headerEnd: number } | undefined {
  const end = buffered.indexOf(HEADER_TERMINATOR);
  if (end === -1) {
    if (buffered.length > MAX_CONNECT_RESPONSE_BYTES) {
      return { statusCode: 0, headerEnd: buffered.length };
    }
    return undefined;
  }
  const headerEnd = end + HEADER_TERMINATOR.length;
  const firstLine = buffered.subarray(0, buffered.indexOf('\r\n')).toString('latin1');
  const match = /^HTTP\/1\.[01] (\d{3})(?: |$)/.exec(firstLine);
  return { statusCode: match ? Number(match[1]) : 0, headerEnd };
}

/**
 * The whole response a refused CONNECT hands to the request: the proxy's status code under a fixed
 * reason, with no header and no body. Nothing the proxy wrote is copied.
 */
export function buildRefusalResponse(statusCode: number): Buffer {
  return Buffer.from(
    `HTTP/1.1 ${statusCode} Proxy refused CONNECT\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
    'latin1'
  );
}

function abortError(): Error {
  return Object.assign(new Error('proxy CONNECT aborted'), { code: 'ECONNABORTED' });
}

function resetError(message: string): Error {
  return Object.assign(new Error(message), { code: 'ECONNRESET' });
}

/**
 * The connected proxy socket as a plain stream, so that the TLS over it has no descriptor. Bytes
 * pass both ways with backpressure, and each side's end, error and close reaches the other.
 */
class TunnelStream extends Duplex {
  /** True from `_read` until `push` says the buffer is full. */
  private wanted = false;

  constructor(private readonly socket: net.Socket) {
    super();
    // The origin's end must not make the proxy socket end and close itself: the close would reach TLS
    // before a slow reader has the last of the body, and cut the response short. TLS ends it instead.
    socket.allowHalfOpen = true;
    socket.on('readable', () => this.pull());
    socket.on('end', () => this.push(null));
    // Never removed: a late error from the socket must not become an uncaught exception. The same
    // error object goes on, so its code survives (G138).
    socket.on('error', (err) => this.destroy(err));
    socket.on('close', () => this.destroy());
  }

  private pull(): void {
    let chunk: Buffer | null;
    while (
      this.wanted &&
      !this.destroyed &&
      (chunk = this.socket.read() as Buffer | null) !== null
    ) {
      this.wanted = this.push(chunk);
    }
  }

  override _read(): void {
    this.wanted = true;
    this.pull();
  }

  override _write(
    chunk: Buffer,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void
  ): void {
    this.socket.write(chunk, encoding, callback);
  }

  override _final(callback: (error?: Error | null) => void): void {
    this.socket.end(callback);
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.socket.destroy();
    callback(error);
  }
}

/** Node's `Agent.prototype.addRequest`, which `@types/node` does not declare. */
type AddRequest = (this: https.Agent, req: ClientRequest, ...rest: unknown[]) => void;

class TunnelAgent extends https.Agent {
  private request: ClientRequest | undefined;

  constructor(
    private readonly proxy: URL,
    private readonly signal: AbortSignal,
    secureContext?: tls.SecureContext
  ) {
    // Node merges the agent's options into those of `createConnection`, so the origin's upgrade gets it.
    super({ keepAlive: false, maxSockets: Infinity, ...(secureContext ? { secureContext } : {}) });
  }

  /** Stash the request: a refusal's status is delivered onto it, and `createConnection` never sees it. */
  addRequest(req: ClientRequest, ...rest: unknown[]): void {
    this.request = req;
    (https.Agent.prototype as unknown as { addRequest: AddRequest }).addRequest.call(
      this,
      req,
      ...rest
    );
  }

  createConnection(options: https.RequestOptions, callback?: ConnectionCallback): undefined {
    // Node's callback reads the stream only when `err` is null.
    const settle = (err: Error | null, stream?: Duplex): void => {
      callback?.(err, stream as Duplex);
    };
    const { proxy, signal } = this;
    const req = this.request;
    const originHost = options.host ?? 'localhost';
    const originPort = Number(options.port ?? 443);

    if (signal.aborted) {
      settle(abortError());
      return undefined;
    }

    // URL.hostname keeps IPv6 brackets (G109); a socket dial needs the bare address.
    const proxyHost = proxy.hostname.replace(/^\[|\]$/g, '');
    const proxyPort = Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80));
    const secureProxy = proxy.protocol === 'https:';
    const socket: net.Socket = secureProxy
      ? tls.connect({
          host: proxyHost,
          port: proxyPort,
          servername: net.isIP(proxyHost) ? undefined : proxyHost
        })
      : net.connect({ host: proxyHost, port: proxyPort });

    let done = false;
    let buffered = Buffer.alloc(0);

    const detach = (): void => {
      signal.removeEventListener('abort', onAbort);
      socket.removeListener('readable', onReadable);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      socket.removeListener('end', onClose);
      socket.removeListener(secureProxy ? 'secureConnect' : 'connect', onConnect);
    };

    const fail = (err: Error): void => {
      if (done) return;
      done = true;
      detach();
      // A late error from the destroyed socket must not become an uncaught exception.
      socket.on('error', () => undefined);
      socket.destroy();
      settle(err);
    };

    // Attached in the same synchronous run as the dial (G20): an abort during connect setup lands.
    function onAbort(): void {
      fail(abortError());
    }

    // Node's dial error names the proxy host and port: keep its code (G138), never its message.
    function onError(err: Error): void {
      fail(Object.assign(new Error('proxy connection failed'), { code: (err as NodeJS.ErrnoException).code }));
    }

    function onClose(): void {
      fail(resetError('proxy closed before answering CONNECT'));
    }

    function onConnect(): void {
      socket.write(buildConnectRequest(originHost, originPort, proxy));
    }

    function onReadable(): void {
      let chunk: Buffer | null;
      while ((chunk = socket.read() as Buffer | null) !== null) {
        buffered = Buffer.concat([buffered, chunk]);
      }
      const answer = parseConnectResponse(buffered);
      if (answer === undefined || done) {
        return;
      }
      if (answer.statusCode === 0) {
        fail(resetError('proxy sent an unreadable CONNECT answer'));
        return;
      }
      done = true;
      detach();

      if (answer.statusCode === 200) {
        // The request owns the socket from here, and axios's own abort path destroys it.
        const rest = buffered.subarray(answer.headerEnd);
        if (rest.length > 0) {
          socket.unshift(rest);
        }
        const tunnel = new TunnelStream(socket);
        // Every caller TLS option rides through; the origin's address is the tunnel, not a dial.
        const tlsOptions: Record<string, unknown> = { ...options };
        for (const key of ['host', 'hostname', 'path', 'port']) {
          delete tlsOptions[key];
        }
        // Truthy fallback, as hpa 5 (`agent.js:124`): Node sets servername '' for an IP origin.
        // An IP is never sent as SNI: RFC 6066 forbids it, Node 22 warns (DEP0123) and Node 26
        // throws. Omitting servername alone would skip the certificate identity check (measured),
        // so an IP goes in `host`, which names the identity to check and dials nothing over a
        // supplied socket. A hostname is sent as today.
        const chosen = (options as { servername?: string }).servername || originHost;
        let upgradeOptions: tls.ConnectionOptions;
        if (net.isIP(chosen) !== 0) {
          delete tlsOptions.servername;
          upgradeOptions = { ...(tlsOptions as tls.ConnectionOptions), socket: tunnel, host: originHost };
        } else {
          upgradeOptions = { ...(tlsOptions as tls.ConnectionOptions), socket: tunnel, servername: chosen };
        }
        let upgraded: tls.TLSSocket;
        try {
          upgraded = tls.connect(upgradeOptions);
        } catch (thrown) {
          // A synchronous throw here would escape the socket handler as an uncaught exception.
          // Keep a string code (G138), never the message: Node's names the origin.
          const code = (thrown as { code?: unknown } | null)?.code;
          tunnel.destroy();
          socket.destroy();
          settle(
            Object.assign(
              new Error('TLS upgrade to the origin failed'),
              typeof code === 'string' ? { code } : {}
            )
          );
          return;
        }
        // axios sets keep-alive on the outer socket, and over a stream that never reaches TCP.
        socket.setKeepAlive?.(true, 60_000);
        settle(null, upgraded);
        return;
      }

      // Any other answer: destroy the proxy socket before a request byte is written.
      socket.on('error', () => undefined);
      socket.destroy();
      if (req === undefined) {
        settle(resetError('proxy refused CONNECT'));
        return;
      }
      // Only a 4xx or 5xx is a refusal. A 1xx, another 2xx or a 3xx delivered to the request would
      // be read as the origin's own answer (a success, or a redirect to follow) with no TLS.
      if (answer.statusCode < 400 || answer.statusCode > 599) {
        settle(resetError('proxy sent an unexpected CONNECT status'));
        return;
      }
      // The status reaches axios; the proxy's headers and body do not.
      const response = buildRefusalResponse(answer.statusCode);
      const fake = new net.Socket({ writable: false });
      fake.readable = true;
      req.once('socket', (s: net.Socket) => {
        s.push(response);
        s.push(null);
      });
      settle(null, fake);
    }

    signal.addEventListener('abort', onAbort, { once: true });
    socket.on('error', onError);
    socket.on('close', onClose);
    socket.on('end', onClose);
    socket.on(secureProxy ? 'secureConnect' : 'connect', onConnect);
    socket.on('readable', onReadable);
    return undefined;
  }
}

/**
 * An agent for one request that tunnels through `proxy`, and destroys its pending proxy socket
 * when `signal` aborts. `secureContext` is for the origin's TLS only, never for the proxy's.
 */
export function createTunnelAgent(
  proxy: URL,
  signal: AbortSignal,
  secureContext?: tls.SecureContext
): https.Agent {
  return new TunnelAgent(proxy, signal, secureContext);
}
