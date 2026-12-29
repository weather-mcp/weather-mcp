/**
 * A listed host that sends the wrong intermediate certificate is read, and nothing else is trusted for it
 * (`src/utils/missingIntermediate.ts`).
 *
 * The chain is made at run time: a root, the right intermediate, the one before it ("old"), and a server
 * certificate. The child trusts the root through `NODE_EXTRA_CA_CERTS` only, so every answer below also
 * proves that a user's own trust setting still counts. Requests run in a child, because Node reads that
 * variable once, at its start. The child gives the listed host the test's intermediate, and its lookup
 * sends every name to loopback. The servers and the proxy live here.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import type { TLSSocket } from 'node:tls';
import { makeCertificate, type TestCertificate } from '../helpers/testCertificates.js';

const TSX_LOADER = import.meta.resolve('tsx');
const SEAM = new URL('../../src/utils/httpDeadline.ts', import.meta.url).href;
const LIST = new URL('../../src/utils/missingIntermediate.ts', import.meta.url).href;

const LISTED = 'src.panahon.gov.ph';
const NOT_LISTED = 'other.panahon.gov.ph';

interface TestServer {
  readonly server: Server;
  port: number;
  /** One entry for each answered or cut request: its path and the number of its connection, from 1. */
  seen: string[];
  connections: Socket[];
}

interface Step {
  host: string;
  port: number;
  path?: string;
}

interface Answer {
  status?: number;
  data?: string;
  code?: string;
  message?: string;
}

const dir = mkdtempSync(join(tmpdir(), 'missing-intermediate-'));
const servers: Server[] = [];

async function listen(server: Server): Promise<number> {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

/** An HTTPS server that sends `leaf` and then `sent`. `/cut-once` cuts its first request with no answer. */
async function startServer(leaf: TestCertificate, sent: readonly TestCertificate[]): Promise<TestServer> {
  const seen: string[] = [];
  const connections: Socket[] = [];
  let cut = false;
  const server = https.createServer(
    { key: leaf.key, cert: [leaf, ...sent].map(({ certificate }) => certificate).join('') },
    (req, res) => {
      seen.push(`${req.url} ${connections.indexOf(req.socket) + 1}`);
      if (req.url === '/cut-once' && !cut) {
        cut = true;
        req.socket.destroy();
        return;
      }
      res.end('warnings');
    }
  );
  server.on('secureConnection', (socket: TLSSocket) => connections.push(socket));
  server.on('tlsClientError', () => undefined);
  return { server, port: await listen(server), seen, connections };
}

/** A CONNECT proxy that takes every name to loopback, at the port that was asked for. */
function connectTo(this: void, req: http.IncomingMessage, client: Socket): void {
  const port = Number(req.url?.split(':')[1]);
  const origin = net.connect(port, '127.0.0.1', () => {
    client.write('HTTP/1.1 200 OK\r\n\r\n');
    origin.pipe(client);
    client.pipe(origin);
  });
  origin.on('error', () => client.destroy());
  client.on('error', () => origin.destroy());
}

let root: TestCertificate;
let right: TestCertificate;
let old: TestCertificate;
let rogueRight: TestCertificate;

let wrongChain: TestServer;
let rightChain: TestServer;
let otherIssuer: TestServer;
let otherName: TestServer;
let rogue: TestServer;
let proxyPort: number;
let badProxyPort: number;
let proxied: string[] = [];

beforeAll(async () => {
  root = makeCertificate(dir, 'root');
  right = makeCertificate(dir, 'right', root);
  old = makeCertificate(dir, 'old', root);
  const leaf = makeCertificate(dir, 'leaf', right, [LISTED, NOT_LISTED]);
  const rogueRoot = makeCertificate(dir, 'rogue-root');
  rogueRight = makeCertificate(dir, 'rogue-right', rogueRoot);

  wrongChain = await startServer(leaf, [old]);
  rightChain = await startServer(leaf, [right]);
  otherIssuer = await startServer(makeCertificate(dir, 'leaf-old', old, [LISTED]), [old]);
  otherName = await startServer(makeCertificate(dir, 'leaf-name', right, ['example.org']), [old]);
  rogue = await startServer(makeCertificate(dir, 'leaf-rogue', rogueRight, [LISTED]), [old]);

  const proxy = http.createServer();
  proxy.on('connect', (req, socket) => {
    proxied.push(req.url ?? '');
    connectTo(req, socket as Socket);
  });
  proxyPort = await listen(proxy);

  const proxyLeaf = makeCertificate(dir, 'leaf-proxy', right, ['localhost']);
  const badProxy = tls.createServer({ key: proxyLeaf.key, cert: proxyLeaf.certificate + old.certificate });
  badProxy.on('tlsClientError', () => undefined);
  badProxyPort = await listen(badProxy);
}, 60_000);

afterAll(() => {
  // A failed setup leaves some of these undefined; what did start is still closed.
  const started: Array<TestServer | undefined> = [wrongChain, rightChain, otherIssuer, otherName, rogue];
  try {
    for (const server of started) {
      for (const socket of server?.connections ?? []) socket.destroy();
    }
    for (const server of servers) server.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

beforeEach(() => {
  proxied = [];
  for (const server of [wrongChain, rightChain, otherIssuer, otherName, rogue]) {
    server.seen.length = 0;
    server.connections.length = 0;
  }
});

interface ChildOptions {
  /** The PEM that the listed host gets; the right intermediate when absent, `null` for an empty list. */
  readonly pem?: string | null;
  readonly trustRoot?: boolean;
  readonly proxy?: string;
  /** The child's clock, for the dates of the extra certificate only. */
  readonly now?: number;
}

/** Runs the steps in order in one child and gives an answer for each, and the child's log. */
async function run(steps: readonly Step[], options: ChildOptions = {}): Promise<{ answers: Answer[]; log: string }> {
  const { pem = right.certificate, trustRoot = true, proxy, now } = options;
  const script = `
    import axios from 'axios';
    const { withRequestDeadline } = await import(${JSON.stringify(SEAM)});
    const { MISSING_INTERMEDIATES } = await import(${JSON.stringify(LIST)});
    const pem = ${JSON.stringify(pem)};
    MISSING_INTERMEDIATES.clear();
    if (pem !== null) MISSING_INTERMEDIATES.set(${JSON.stringify(LISTED)}, pem);
    ${now === undefined ? '' : `Date.now = () => ${now};`}
    const client = axios.create({
      adapter: withRequestDeadline(),
      maxRedirects: 0,
      timeout: 8000,
      lookup: (_host, _options, done) => done(null, '127.0.0.1', 4)
    });
    const answers = [];
    for (const { host, port, path = '/' } of ${JSON.stringify(steps)}) {
      try {
        const { status, data } = await client.get('https://' + host + ':' + port + path);
        answers.push({ status, data });
      } catch (error) {
        answers.push({ code: error.code, message: error.message });
      }
      await new Promise(resolve => setImmediate(resolve));
    }
    process.stdout.write(JSON.stringify(answers), () => process.exit(0));
  `;
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of [
    'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy',
    'NODE_USE_ENV_PROXY', 'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED'
  ]) {
    delete env[name];
  }
  if (trustRoot) env.NODE_EXTRA_CA_CERTS = root.path;
  if (proxy !== undefined) env.HTTPS_PROXY = proxy;
  // The child runs in the repository: `axios` in an inline script resolves from there.
  const child = spawn(process.execPath, ['--import', TSX_LOADER, '--input-type=module', '-e', script], {
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  let log = '';
  child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (log += chunk.toString()));
  await once(child, 'close');
  if (out === '') throw new Error(`the child gave no answer: ${log}`);
  return { answers: JSON.parse(out) as Answer[], log };
}

const READ: Answer = { status: 200, data: 'warnings' };
const NO_CHAIN = { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' };
const at = ({ port }: TestServer, host = LISTED, path?: string): Step => ({ host, port, path });

describe('a listed host that sends the wrong intermediate certificate', { timeout: 30_000 }, () => {
  it('M1: cannot be read without the list (the fault itself)', async () => {
    const { answers } = await run([at(wrongChain)], { pem: null });
    expect(answers).toEqual([expect.objectContaining(NO_CHAIN)]);
  });

  it('M2: is read, and another host fails as before, also after it in the same process', async () => {
    const { answers, log } = await run([
      at(wrongChain, NOT_LISTED),
      at(wrongChain),
      at(wrongChain, NOT_LISTED),
      at(wrongChain)
    ]);
    expect(answers).toEqual([expect.objectContaining(NO_CHAIN), READ, expect.objectContaining(NO_CHAIN), READ]);
    expect(log).not.toContain('not usable');
  });

  it('M3: keeps its connection, and a kept connection that the server cut gives one repeat', async () => {
    const { answers } = await run([
      at(wrongChain),
      at(wrongChain),
      at(wrongChain, LISTED, '/cut-once'),
      at(wrongChain)
    ]);
    expect(answers).toEqual([READ, READ, READ, READ]);
    expect(wrongChain.seen).toEqual(['/ 1', '/ 1', '/cut-once 1', '/cut-once 2', '/ 3']);
  });

  it('M4: is still refused for a root that is not trusted, for another issuer and for another name', async () => {
    const untrusted = await run([at(wrongChain), at(rightChain)], { trustRoot: false });
    for (const answer of untrusted.answers) {
      expect(answer.status).toBeUndefined();
      expect(answer.code).toMatch(/ISSUER_CERT|LEAF_SIGNATURE|SELF_SIGNED/);
    }

    const { answers } = await run([at(rogue), at(otherName)]);
    expect(answers).toEqual([
      expect.objectContaining(NO_CHAIN),
      expect.objectContaining({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' })
    ]);
  });

  it('M5: an intermediate in the list is not a root: its own chain must end at a trusted one', async () => {
    const { answers } = await run([at(rogue)], { pem: rogueRight.certificate });
    expect(answers[0]?.status).toBeUndefined();
    expect(answers[0]?.code).toMatch(/UNABLE_TO_GET_ISSUER_CERT/);
  });

  it('M6: is read after a repair, with the right chain or with another issuer', async () => {
    const { answers } = await run([at(rightChain), at(otherIssuer)]);
    expect(answers).toEqual([READ, READ]);
  });

  it.each([
    ['damaged', { pem: '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n' }, 1],
    ['not a certificate', { pem: 'x' }, 1],
    ['past its dates', { now: Date.UTC(2090, 0) }, 1],
    ['before its dates', { now: Date.UTC(2020, 0) }, 1]
  ])('M7: an extra certificate that is %s changes nothing', async (_name, options, warnings) => {
    const { answers, log } = await run([at(wrongChain), at(wrongChain), at(rightChain)], options);
    expect(answers).toEqual([expect.objectContaining(NO_CHAIN), expect.objectContaining(NO_CHAIN), READ]);
    expect(log.split('not usable').length - 1).toBe(warnings);
  });
});

describe('the same host behind an https proxy setting', { timeout: 30_000 }, () => {
  it('M8: is read through the tunnel, and every other check holds there too', async () => {
    const { answers } = await run(
      [at(wrongChain), at(wrongChain, NOT_LISTED), at(rogue), at(otherName), at(rightChain)],
      { proxy: `http://127.0.0.1:${proxyPort}` }
    );
    expect(answers).toEqual([
      READ,
      expect.objectContaining(NO_CHAIN),
      expect.objectContaining(NO_CHAIN),
      expect.objectContaining({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }),
      READ
    ]);
    expect(proxied).toHaveLength(5);
    expect(proxied[0]).toBe(`${LISTED}:${wrongChain.port}`);
  });

  it("M9: the extra certificate is not used for the proxy's own TLS", async () => {
    const { answers } = await run([at(wrongChain)], { proxy: `https://localhost:${badProxyPort}` });
    expect(answers).toEqual([expect.objectContaining(NO_CHAIN)]);
    expect(wrongChain.seen).toEqual([]);
  });
});
