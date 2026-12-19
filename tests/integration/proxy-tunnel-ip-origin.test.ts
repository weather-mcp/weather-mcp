import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Readable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpsServer } from 'node:https';
import { connect, createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Locks the certificate identity check for an IP-literal origin behind the CONNECT tunnel agent
 * (`src/utils/proxyTunnel.ts`). The tunnel upgrades the proxied socket to TLS with no SNI for an IP
 * origin (Node 26 throws on an IP servername) and with the IP as `host`, so the certificate is still
 * checked against that IP. The fixture certificate (`tests/fixtures/tls/`) does not name `127.0.0.2`
 * or `::1`, so a request to either must fail with `ERR_TLS_CERT_ALTNAME_INVALID` and never reach the
 * origin. A design that only drops the servername resolves 200 on those rows and goes red. The
 * positive control (`127.0.0.1`, in the SAN) shows this harness can succeed.
 *
 * The proxy answers 200 to any CONNECT and pipes to the loopback origin whatever the CONNECT names,
 * so the child never dials the target address itself. Makes no external call: every tunnel ends at
 * the loopback origin. Proxy variables are set only in each child's environment (G119); the cwd is
 * a fresh temp directory.
 *
 * Separate from `http-deadline-proxy.test.ts` because that file is the lock for the deadline
 * contract and stays unedited.
 */

const TSX_LOADER = import.meta.resolve('tsx');
const AXIOS_URL = import.meta.resolve('axios');
const DEADLINE_MODULE_URL = new URL('../../src/utils/httpDeadline.ts', import.meta.url).href;

const CASE_TIMEOUT_MS = 15_000;
const TUNNEL_TIMEOUT_MS = 8_000;

const TLS_CERT_PATH = fileURLToPath(new URL('../fixtures/tls/localhost.crt', import.meta.url));
const TLS_CERT = readFileSync(TLS_CERT_PATH);
const TLS_KEY = readFileSync(new URL('../fixtures/tls/localhost.key', import.meta.url));

interface Proxy {
  readonly server: Server;
  readonly sockets: Set<Socket>;
  connects: number;
  port: number;
}

/** Answers 200 to any CONNECT and pipes to the loopback origin at `originPort`. */
function startProxy(originPort: number): Promise<Proxy> {
  const sockets = new Set<Socket>();
  const proxy: Proxy = { server: createServer(), sockets, connects: 0, port: 0 };
  proxy.server.on('connection', (socket: Socket) => {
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
      const upstream = connect({ host: '127.0.0.1', port: originPort }, () => {
        socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
        const rest = buffered.subarray(end + 4);
        if (rest.length > 0) upstream.write(rest);
        socket.pipe(upstream);
        upstream.pipe(socket);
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
    proxy.server.listen(0, '127.0.0.1', () => {
      proxy.port = (proxy.server.address() as AddressInfo).port;
      resolve(proxy);
    });
  });
}

interface Origin {
  readonly server: ReturnType<typeof createHttpsServer>;
  requests: number;
  port: number;
}

/** A loopback TLS origin that answers every request 200 with a small JSON body. */
function startOrigin(): Promise<Origin> {
  const origin: Origin = {
    server: createHttpsServer({ cert: TLS_CERT, key: TLS_KEY }, (_req, res) => {
      origin.requests += 1;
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

function buildScript(target: string): string {
  return [
    `import axios from ${JSON.stringify(AXIOS_URL)};`,
    `import { withRequestDeadline } from ${JSON.stringify(DEADLINE_MODULE_URL)};`,
    `const client = axios.create({ timeout: ${TUNNEL_TIMEOUT_MS}, maxRedirects: 0, adapter: withRequestDeadline() });`,
    'const start = performance.now();',
    'const report = (code, message, status) => {',
    '  process.stdout.write(JSON.stringify({ code, message, status, ms: performance.now() - start }) + "\\n");',
    '};',
    `client.get(${JSON.stringify(target)}).then(`,
    '  (res) => report("RESOLVED", "", res.status),',
    '  (err) => report(err && err.code, err && err.message, err && err.response && err.response.status)',
    ');'
  ].join('\n');
}

interface RunningChild {
  readonly stdout: () => string;
  readonly stderr: () => string;
  readonly exited: Promise<number | null>;
}

const tempDirs: string[] = [];
const liveChildren = new Set<ChildProcessByStdio<null, Readable, Readable>>();

async function run(proxy: Proxy, script: string): Promise<RunningChild> {
  const cwd = await mkdtemp(join(tmpdir(), 'proxy-ip-origin-'));
  tempDirs.push(cwd);
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_EXTRA_CA_CERTS: TLS_CERT_PATH };
  const url = `http://127.0.0.1:${proxy.port}`;
  env.HTTPS_PROXY = url;
  env.https_proxy = url;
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
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => {
      liveChildren.delete(child);
      resolve(code);
    });
  });
  return {
    stdout: () => Buffer.concat(chunks).toString('utf8'),
    stderr: () => Buffer.concat(errChunks).toString('utf8'),
    exited
  };
}

interface Outcome {
  code: unknown;
  message: unknown;
  status?: number;
  ms: number;
}

function parseOutcome(stdout: string): Outcome {
  const lines = stdout.split('\n').filter((l) => l.trim() !== '');
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] as string) as Outcome;
}

let origin: Origin;
let tunnel: Proxy;

beforeAll(async () => {
  origin = await startOrigin();
  tunnel = await startProxy(origin.port);
});

afterAll(async () => {
  for (const child of liveChildren) child.kill('SIGKILL');
  liveChildren.clear();
  for (const socket of tunnel.sockets) socket.destroy();
  await new Promise<void>((resolve) => tunnel.server.close(() => resolve()));
  origin.server.closeAllConnections();
  await new Promise<void>((resolve) => origin.server.close(() => resolve()));
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

afterEach(() => {
  for (const child of liveChildren) child.kill('SIGKILL');
  liveChildren.clear();
  tunnel.connects = 0;
  origin.requests = 0;
});

describe('CONNECT tunnel to an IP-literal origin keeps the certificate identity check', () => {
  it(
    'rejects an IPv4 origin that the certificate does not name',
    async () => {
      const running = await run(tunnel, buildScript(`https://127.0.0.2:${origin.port}/`));
      const code = await running.exited;
      expect(code, running.stderr()).toBe(0);
      expect(parseOutcome(running.stdout()).code).toBe('ERR_TLS_CERT_ALTNAME_INVALID');
      expect(tunnel.connects).toBe(1);
      expect(origin.requests).toBe(0);
    },
    CASE_TIMEOUT_MS
  );

  it(
    'rejects a bracketed IPv6 origin that the certificate does not name',
    async () => {
      const running = await run(tunnel, buildScript(`https://[::1]:${origin.port}/`));
      const code = await running.exited;
      expect(code, running.stderr()).toBe(0);
      expect(parseOutcome(running.stdout()).code).toBe('ERR_TLS_CERT_ALTNAME_INVALID');
      expect(tunnel.connects).toBe(1);
      expect(origin.requests).toBe(0);
    },
    CASE_TIMEOUT_MS
  );

  it(
    'positive control: an IPv4 origin the certificate names resolves 200',
    async () => {
      const running = await run(tunnel, buildScript(`https://127.0.0.1:${origin.port}/`));
      const code = await running.exited;
      expect(code, running.stderr()).toBe(0);
      const outcome = parseOutcome(running.stdout());
      expect(outcome.code).toBe('RESOLVED');
      expect(outcome.status).toBe(200);
      expect(origin.requests).toBe(1);
    },
    CASE_TIMEOUT_MS
  );
});
