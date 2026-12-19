import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Readable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpsServer } from 'node:https';
import { connect, createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Forces the fault that the CONNECT tunnel's stream wrapper (`TunnelStream`,
 * `src/utils/proxyTunnel.ts`) exists to prevent, through a real tunnel, and locks what the wrapper
 * must keep true over a real connection.
 *
 * The fault (nodejs/node#68144): Node 22.24.0, 24.24.0 and 26.15.0 fail a request whose new socket
 * has unread bytes on its descriptor with `ECONNRESET`. Over the raw proxy socket, the origin's TLS
 * handshake bytes are those bytes. Rows 1 and 2 block the client's thread for 60 ms right after the
 * tunnel hands its socket over, so the origin's first flight is sitting in the kernel buffer when
 * Node looks. They can fail only on Node 22.24.0, 24.24.0, 26.15.0 or later. On a slower or busier
 * machine, or on an earlier Node, they can pass without checking anything; they never fail on good
 * code. Rows 3 to 6 hold on every Node.
 *
 * The origin and the proxies run in this process. The client runs in a child, because it blocks its
 * own event loop. Proxy variables are set only in the child's environment (G119); the cwd is a fresh
 * temp directory; the child trusts the fixture certificate through `NODE_EXTRA_CA_CERTS`. Every
 * target is loopback, and every request in a child is bounded by a ref'd timer (G114, G124).
 */

const TSX_LOADER = import.meta.resolve('tsx');
const AXIOS_URL = import.meta.resolve('axios');
const DEADLINE_MODULE_URL = new URL('../../src/utils/httpDeadline.ts', import.meta.url).href;
const TUNNEL_MODULE_URL = new URL('../../src/utils/proxyTunnel.ts', import.meta.url).href;

const CASE_TIMEOUT_MS = 30_000;
const EXIT_WAIT_MS = 12_000;
const REQUEST_BOUND_MS = 10_000;
const DEADLINE_TIMEOUT_MS = 500;

const TLS_CERT_PATH = fileURLToPath(new URL('../fixtures/tls/localhost.crt', import.meta.url));
const TLS_CERT = readFileSync(TLS_CERT_PATH);
const TLS_KEY = readFileSync(new URL('../fixtures/tls/localhost.key', import.meta.url));

const BIG_BODY = Buffer.alloc(8_000_000, 'abcdefghij');
const BIG_MD5 = createHash('md5').update(BIG_BODY).digest('hex');
const CLOSE_BODY_BYTES = 200_000;
const CUT_AFTER_BYTES = 2_000_000;

type ProxyMode = 'pipe' | 'hold' | 'cut';

interface Proxy {
  readonly server: Server;
  readonly sockets: Set<Socket>;
  connects: number;
  port: number;
}

/**
 * Answers 200 to a CONNECT. 'pipe' then pipes to the loopback origin; 'hold' sends nothing more and
 * never dials; 'cut' pipes, and ends the client's side once the origin has sent 2 MB.
 */
function startProxy(mode: ProxyMode, originPort: number, secure: boolean): Promise<Proxy> {
  const sockets = new Set<Socket>();
  const server = secure ? createTlsServer({ cert: TLS_CERT, key: TLS_KEY }) : createServer();
  const proxy: Proxy = { server, sockets, connects: 0, port: 0 };
  server.on(secure ? 'secureConnection' : 'connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    let buffered = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf('\r\n\r\n');
      if (end === -1) return;
      socket.removeListener('data', onData);
      proxy.connects += 1;
      if (mode === 'hold') {
        socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
        return;
      }
      const upstream = connect({ host: '127.0.0.1', port: originPort }, () => {
        socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
        const rest = buffered.subarray(end + 4);
        if (rest.length > 0) upstream.write(rest);
        socket.pipe(upstream);
        if (mode === 'pipe') {
          upstream.pipe(socket);
          return;
        }
        let seen = 0;
        let cut = false;
        upstream.on('data', (data: Buffer) => {
          if (cut) return;
          socket.write(data);
          seen += data.length;
          if (seen > CUT_AFTER_BYTES) {
            cut = true;
            upstream.pause();
            socket.end();
          }
        });
        upstream.on('end', () => {
          if (!cut) socket.end();
        });
      });
      upstream.on('error', () => socket.destroy());
      // After a normal end the proxy still has to send what it holds; a destroy would drop it.
      upstream.on('close', () => {
        if (!socket.writableEnded) socket.destroy();
      });
      socket.on('close', () => upstream.destroy());
    };
    socket.on('data', onData);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      proxy.port = (server.address() as AddressInfo).port;
      resolve(proxy);
    });
  });
}

interface Origin {
  readonly server: ReturnType<typeof createHttpsServer>;
  requests: number;
  port: number;
}

/** `/small` a few bytes; `/big` 8 MB; `/close` 200 KB with `Connection: close`. */
function startOrigin(): Promise<Origin> {
  const origin: Origin = {
    server: createHttpsServer({ cert: TLS_CERT, key: TLS_KEY }, (req, res) => {
      origin.requests += 1;
      if (req.url === '/big') {
        res.writeHead(200, { 'content-length': BIG_BODY.length });
        res.end(BIG_BODY);
        return;
      }
      if (req.url === '/close') {
        res.writeHead(200, { 'content-length': CLOSE_BODY_BYTES, connection: 'close' });
        res.end(Buffer.alloc(CLOSE_BODY_BYTES, 'x'));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    }),
    requests: 0,
    port: 0
  };
  return new Promise((resolve) => {
    origin.server.listen(0, '127.0.0.1', () => {
      origin.port = (origin.server.address() as AddressInfo).port;
      resolve(origin);
    });
  });
}

/** Imports shared by every child script, and a `finish` that prints one JSON line and exits. */
function preamble(proxyUrl: string): string {
  return [
    `import https from 'node:https';`,
    `import { createHash } from 'node:crypto';`,
    `import axios from ${JSON.stringify(AXIOS_URL)};`,
    `import { withRequestDeadline } from ${JSON.stringify(DEADLINE_MODULE_URL)};`,
    `import { createTunnelAgent } from ${JSON.stringify(TUNNEL_MODULE_URL)};`,
    `const PROXY = new URL(${JSON.stringify(proxyUrl)});`,
    `const finish = (value) => process.stdout.write(JSON.stringify(value) + '\\n', () => process.exit(0));`
  ].join('\n');
}

/** Rows 1 and 2: five requests in turn, the thread blocked 60 ms after each hand-over. */
function forcedScript(proxyUrl: string, originPort: number): string {
  return [
    preamble(proxyUrl),
    `const outcomes = [];`,
    `for (let i = 0; i < 5; i++) {`,
    `  outcomes.push(await new Promise((done) => {`,
    `    const agent = createTunnelAgent(PROXY, new AbortController().signal);`,
    `    const create = agent.createConnection;`,
    `    agent.createConnection = function (options, callback) {`,
    `      return create.call(this, options, (err, stream) => {`,
    `        callback(err, stream);`,
    `        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60);`,
    `      });`,
    `    };`,
    `    let settled = false;`,
    `    const settle = (value) => { if (!settled) { settled = true; clearTimeout(bound); done(value); } };`,
    `    const bound = setTimeout(() => { req.destroy(); settle('TIMEOUT'); }, ${REQUEST_BOUND_MS});`,
    `    const req = https.get({ host: 'localhost', port: ${originPort}, path: '/small', agent }, (res) => {`,
    `      res.on('error', (e) => settle('res ' + e.code));`,
    `      res.on('end', () => settle(res.statusCode === 200 ? 'ok' : 'status ' + res.statusCode));`,
    `      res.resume();`,
    `    });`,
    `    req.on('error', (e) => settle('req ' + e.code));`,
    `  }));`,
    `}`,
    `finish({ outcomes });`
  ].join('\n');
}

/** Row 3: an axios client with the request deadline, against a proxy that answers 200 and goes silent. */
function deadlineScript(proxyUrl: string, originPort: number): string {
  return [
    preamble(proxyUrl),
    `const client = axios.create({ timeout: ${DEADLINE_TIMEOUT_MS}, maxRedirects: 0, adapter: withRequestDeadline() });`,
    // No `process.exit`: the child must end by itself, which it cannot while a proxy socket is open.
    `const report = (value) => process.stdout.write(JSON.stringify(value) + '\\n');`,
    `client.get('https://localhost:${originPort}/small').then(`,
    `  (res) => report({ code: 'RESOLVED', status: res.status }),`,
    `  (err) => report({ code: err && err.code, message: err && err.message })`,
    `);`
  ].join('\n');
}

/** Row 4: an 8 MB body, hashed as it arrives. */
function bigBodyScript(proxyUrl: string, originPort: number): string {
  return [
    preamble(proxyUrl),
    `const agent = createTunnelAgent(PROXY, new AbortController().signal);`,
    `const bound = setTimeout(() => finish({ outcome: 'TIMEOUT' }), ${REQUEST_BOUND_MS});`,
    `const req = https.get({ host: 'localhost', port: ${originPort}, path: '/big', agent }, (res) => {`,
    `  const hash = createHash('md5');`,
    `  let bytes = 0;`,
    `  res.on('data', (c) => { hash.update(c); bytes += c.length; });`,
    `  res.on('end', () => { clearTimeout(bound); finish({ outcome: 'end', status: res.statusCode, bytes, md5: hash.digest('hex') }); });`,
    `  res.on('error', (e) => finish({ outcome: 'res ' + e.code, bytes }));`,
    `});`,
    `req.on('error', (e) => finish({ outcome: 'req ' + e.code }));`
  ].join('\n');
}

/** Row 5: every error and end that fires, collected for a short grace period after the first. */
function midBodyScript(proxyUrl: string, originPort: number): string {
  return [
    preamble(proxyUrl),
    `const agent = createTunnelAgent(PROXY, new AbortController().signal);`,
    `const events = [];`,
    `let bytes = 0;`,
    `let reported = false;`,
    `const report = () => { if (!reported) { reported = true; finish({ events, bytes }); } };`,
    `const note = (name) => { events.push(name); setTimeout(report, 400); };`,
    `setTimeout(() => { events.push('TIMEOUT'); report(); }, ${REQUEST_BOUND_MS});`,
    `const req = https.get({ host: 'localhost', port: ${originPort}, path: '/big', agent }, (res) => {`,
    `  res.on('data', (c) => { bytes += c.length; });`,
    `  res.on('end', () => note('res end'));`,
    `  res.on('error', (e) => note('res error ' + e.code));`,
    `});`,
    `req.on('error', (e) => note('req error ' + e.code));`
  ].join('\n');
}

/** Row 6: the body is read 300 ms after the headers, from an origin that closes the connection. */
function lateReaderScript(proxyUrl: string, originPort: number): string {
  return [
    preamble(proxyUrl),
    `const agent = createTunnelAgent(PROXY, new AbortController().signal);`,
    `const bound = setTimeout(() => finish({ outcome: 'TIMEOUT' }), ${REQUEST_BOUND_MS});`,
    `const req = https.get({ host: 'localhost', port: ${originPort}, path: '/close', agent }, (res) => {`,
    `  let bytes = 0;`,
    `  res.on('error', (e) => finish({ outcome: 'res ' + e.code, bytes }));`,
    `  res.on('end', () => { clearTimeout(bound); finish({ outcome: 'end', status: res.statusCode, bytes }); });`,
    `  setTimeout(() => res.on('data', (c) => { bytes += c.length; }), 300);`,
    `});`,
    `req.on('error', (e) => finish({ outcome: 'req ' + e.code }));`
  ].join('\n');
}

interface RunningChild {
  readonly stdout: () => string;
  readonly stderr: () => string;
  /** The exit code, or `'still running'` once `EXIT_WAIT_MS` has passed. */
  readonly exited: () => Promise<number | null | 'still running'>;
}

const tempDirs: string[] = [];
const liveChildren = new Set<ChildProcessByStdio<null, Readable, Readable>>();

async function run(proxyUrl: string, script: string): Promise<RunningChild> {
  const cwd = await mkdtemp(join(tmpdir(), 'proxy-pending-read-'));
  tempDirs.push(cwd);
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_EXTRA_CA_CERTS: TLS_CERT_PATH };
  env.HTTPS_PROXY = proxyUrl;
  env.https_proxy = proxyUrl;
  for (const key of ['NO_PROXY', 'no_proxy', 'HTTP_PROXY', 'http_proxy', 'NODE_USE_ENV_PROXY']) {
    delete env[key];
  }
  const child = spawn(process.execPath, ['--import', TSX_LOADER, '--input-type=module', '-e', script], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  liveChildren.add(child);
  const chunks: Buffer[] = [];
  child.stdout.on('data', (c: Buffer) => chunks.push(c));
  const errChunks: Buffer[] = [];
  child.stderr.on('data', (c: Buffer) => errChunks.push(c));
  const exit = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => {
      liveChildren.delete(child);
      resolve(code);
    });
  });
  return {
    stdout: () => Buffer.concat(chunks).toString('utf8'),
    stderr: () => Buffer.concat(errChunks).toString('utf8'),
    exited: () =>
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve('still running'), EXIT_WAIT_MS);
        void exit.then((code) => {
          clearTimeout(timer);
          resolve(code);
        });
      })
  };
}

/** Waits for the child to exit by itself, then returns its one JSON line. */
async function result<T>(running: RunningChild): Promise<T> {
  const code = await running.exited();
  expect(code, running.stderr()).toBe(0);
  const lines = running.stdout().split('\n').filter((l) => l.trim() !== '');
  expect(lines, running.stderr()).toHaveLength(1);
  return JSON.parse(lines[0] as string) as T;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let origin: Origin;
let plain: Proxy;
let secure: Proxy;
let hold: Proxy;
let cut: Proxy;
const proxies = (): Proxy[] => [plain, secure, hold, cut];

beforeAll(async () => {
  origin = await startOrigin();
  plain = await startProxy('pipe', origin.port, false);
  secure = await startProxy('pipe', origin.port, true);
  hold = await startProxy('hold', origin.port, false);
  cut = await startProxy('cut', origin.port, false);
});

afterAll(async () => {
  for (const child of liveChildren) child.kill('SIGKILL');
  liveChildren.clear();
  for (const proxy of proxies()) {
    for (const socket of proxy.sockets) socket.destroy();
    await new Promise<void>((resolve) => proxy.server.close(() => resolve()));
  }
  origin.server.closeAllConnections();
  await new Promise<void>((resolve) => origin.server.close(() => resolve()));
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

afterEach(() => {
  for (const child of liveChildren) child.kill('SIGKILL');
  liveChildren.clear();
  for (const proxy of proxies()) proxy.connects = 0;
  origin.requests = 0;
});

describe('forced pending read: the origin flight is in the kernel buffer when the socket changes hands', () => {
  it(
    'plain proxy: five requests in turn all answer 200',
    async () => {
      const out = await result<{ outcomes: string[] }>(
        await run(`http://127.0.0.1:${plain.port}`, forcedScript(`http://127.0.0.1:${plain.port}`, origin.port))
      );
      expect(out.outcomes).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
      expect(origin.requests).toBe(5);
    },
    CASE_TIMEOUT_MS
  );

  it(
    'https: proxy: five requests in turn all answer 200',
    async () => {
      const url = `https://127.0.0.1:${secure.port}`;
      const out = await result<{ outcomes: string[] }>(await run(url, forcedScript(url, origin.port)));
      expect(out.outcomes).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
      expect(origin.requests).toBe(5);
    },
    CASE_TIMEOUT_MS
  );
});

describe('the deadline after the hand-over', () => {
  it(
    'a proxy that answers 200 and goes silent: the client times out, exits by itself, and the proxy socket closes',
    async () => {
      const url = `http://127.0.0.1:${hold.port}`;
      const running = await run(url, deadlineScript(url, origin.port));
      const out = await result<{ code: string; message: string }>(running);
      expect(out.code).toBe('ECONNABORTED');
      expect(out.message).toBe(`timeout of ${DEADLINE_TIMEOUT_MS}ms exceeded`);
      expect(hold.connects).toBe(1);
      // The wrapper's `_destroy` destroys the proxy socket; the proxy sees it close, not an open leak.
      const until = Date.now() + 5_000;
      while (hold.sockets.size > 0 && Date.now() < until) await sleep(25);
      expect(hold.sockets.size).toBe(0);
    },
    CASE_TIMEOUT_MS
  );
});

describe('bodies through the wrapper', () => {
  it(
    'an 8 MB body arrives whole, with the same hash',
    async () => {
      const url = `http://127.0.0.1:${plain.port}`;
      const out = await result<{ outcome: string; status: number; bytes: number; md5: string }>(
        await run(url, bigBodyScript(url, origin.port))
      );
      expect(out.outcome).toBe('end');
      expect(out.status).toBe(200);
      expect(out.bytes).toBe(BIG_BODY.length);
      expect(out.md5).toBe(BIG_MD5);
    },
    CASE_TIMEOUT_MS
  );

  it(
    'a proxy that ends the connection mid-body: the response fails with ECONNRESET, never ABORT_ERR',
    async () => {
      const url = `http://127.0.0.1:${cut.port}`;
      const out = await result<{ events: string[]; bytes: number }>(
        await run(url, midBodyScript(url, origin.port))
      );
      expect(out.events).toContain('res error ECONNRESET');
      expect(out.events.join(' | ')).not.toContain('ABORT_ERR');
      expect(out.events).not.toContain('res end');
      expect(out.events).not.toContain('TIMEOUT');
      expect(out.bytes).toBeLessThan(BIG_BODY.length);
    },
    CASE_TIMEOUT_MS
  );

  it(
    'a late reader and an origin that closes: the whole body arrives with no error',
    async () => {
      const url = `http://127.0.0.1:${plain.port}`;
      const out = await result<{ outcome: string; status: number; bytes: number }>(
        await run(url, lateReaderScript(url, origin.port))
      );
      expect(out).toEqual({ outcome: 'end', status: 200, bytes: CLOSE_BODY_BYTES });
    },
    CASE_TIMEOUT_MS
  );
});
