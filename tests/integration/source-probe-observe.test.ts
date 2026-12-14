/**
 * The request observer against real HTTP, on loopback only. The proxy rows run in a child process,
 * because a proxy is set through the environment.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import axios from 'axios';
import { spawn } from 'node:child_process';
import { channel, hasSubscribers } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { observeRequests } from '../../scripts/sources/probe/observe.js';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';
import { clearProxyEnv } from '../helpers/sourceProbeEnv.js';

const CHANNELS = ['http.client.request.start', 'http.client.request.error', 'http.client.response.finish'];
const REFUSAL = 'Proxy refused CONNECT';

const client = axios.create({ adapter: withRequestDeadline(), maxRedirects: 0, timeout: 5_000 });
/** For the requests that must time out. */
const SHORT = { timeout: 500 };

let restoreEnv: () => void;
let server: http.Server;
let base: string;
let answer: http.RequestListener;

async function listen(target: net.Server): Promise<number> {
  target.listen(0, '127.0.0.1');
  await once(target, 'listening');
  return (target.address() as AddressInfo).port;
}

const replyWith =
  (status: number, headers: http.OutgoingHttpHeaders = {}): http.RequestListener =>
  (_req, res) => {
    res.writeHead(status, headers).end('{}');
  };

const record = (fields: object): object => ({
  host: '127.0.0.1',
  status: null,
  retryAfter: null,
  errorCode: null,
  tunnelRefused: false,
  ...fields,
});

beforeAll(async () => {
  restoreEnv = clearProxyEnv();
  server = http.createServer((req, res) => answer(req, res));
  base = `http://127.0.0.1:${await listen(server)}`;
});

afterAll(() => {
  restoreEnv();
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  answer = replyWith(200);
});

describe('what one request leaves', () => {
  it.each([
    ['200', 200, {}, null],
    ['302', 302, { location: 'http://127.0.0.1:1/' }, null],
    ['404', 404, {}, null],
    ['429 with digits', 429, { 'retry-after': '7' }, '7'],
    ['429 with a date', 429, { 'retry-after': 'Mon, 14 Dec 2026 12:00:00 GMT' }, 'Mon, 14 Dec 2026 12:00:00 GMT'],
  ])('%s', async (_name, status, headers, retryAfter) => {
    answer = replyWith(status, headers);
    const { requests, ending } = await observeRequests(() => client.get(base));
    expect(requests).toEqual([record({ status, retryAfter })]);
    expect(ending.settled).toBe(status === 200 ? 'answered' : 'threw');
  });

  it('a server that never answers has no status', async () => {
    answer = () => undefined;
    const { requests, ending } = await observeRequests(() => client.get(base, SHORT));
    expect(requests).toEqual([record({ errorCode: 'ERR_CANCELED' })]);
    expect(ending).toMatchObject({ settled: 'threw', error: { code: 'ECONNABORTED' } });
  });

  it('a body that stalls keeps its status', async () => {
    answer = (_req, res) => void res.writeHead(200, { 'content-length': '100' }).write('{');
    const { requests, ending } = await observeRequests(() => client.get(base, SHORT));
    expect(requests).toMatchObject([{ status: 200 }]);
    expect(ending).toMatchObject({ settled: 'threw', error: { code: 'ECONNABORTED' } });
  });

  it('a body that breaks off keeps its status', async () => {
    answer = (_req, res) => {
      res.writeHead(200, { 'content-length': '100' });
      res.write('{', () => res.destroy());
    };
    const { requests, ending } = await observeRequests(() => client.get(base));
    expect(requests).toMatchObject([{ status: 200 }]);
    expect(ending.settled).toBe('threw');
  });

  it('a refused connection is counted, with its code', async () => {
    const closed = net.createServer();
    const port = await listen(closed);
    closed.close();
    await once(closed, 'close');
    const { requests } = await observeRequests(() => client.get(`http://127.0.0.1:${port}`));
    expect(requests).toEqual([record({ errorCode: 'ECONNREFUSED' })]);
  });

  it('an http answer is never a refused tunnel, whatever its status message', async () => {
    answer = (_req, res) => void res.writeHead(429, REFUSAL).end();
    const { requests } = await observeRequests(() => client.get(base));
    expect(requests).toEqual([record({ status: 429 })]);
  });
});

describe('what one observation holds', () => {
  it('two requests give two records in order, and the value comes back', async () => {
    const { requests, ending } = await observeRequests(async () => {
      await client.get(base);
      answer = replyWith(404);
      await client.get(base).catch(() => undefined);
      return 'done';
    });
    expect(requests).toEqual([record({ status: 200 }), record({ status: 404 })]);
    expect(ending).toEqual({ settled: 'answered', value: 'done' });
  });

  it('a request that fails after its observation ended does not enter the next one', async () => {
    let late: Promise<unknown> = Promise.resolve();
    const first = await observeRequests(async () => {
      const arrived = new Promise<void>(resolve => {
        answer = () => resolve();
      });
      late = client.get(base, SHORT).catch((error: unknown) => error);
      await arrived;
    });
    const second = await observeRequests(() => late);
    expect(first.requests).toEqual([record({})]);
    expect(second.ending).toMatchObject({ settled: 'answered', value: { code: 'ECONNABORTED' } });
    expect(second.requests).toEqual([]);
  });

  it('leaves no subscriber, also when the work throws', async () => {
    const subscribed = (): boolean[] => CHANNELS.map(name => hasSubscribers(name));
    const before = subscribed();
    let during: boolean[] = [];
    await observeRequests(async () => {
      during = subscribed();
    });
    expect(during).toEqual([true, true, true]);
    expect(before).toEqual([false, false, false]);
    expect(subscribed()).toEqual(before);

    const boom = new Error('boom');
    const { ending } = await observeRequests(() => {
      throw boom;
    });
    expect(ending).toEqual({ settled: 'threw', error: boom });
    expect(subscribed()).toEqual(before);
  });

  it('survives messages of any shape', async () => {
    // A subscriber that throws becomes an uncaught exception, which fails the run.
    const { requests } = await observeRequests(async () => {
      for (const name of CHANNELS) {
        for (const message of [undefined, null, 'text', {}, { request: null }, { request: {}, response: null }]) {
          channel(name).publish(message);
        }
      }
    });
    expect(requests).toEqual(CHANNELS.map(() => record({ host: '' })));
  });

  it('an https answer on a plain socket is a refused tunnel only with the fixed message', async () => {
    const { requests } = await observeRequests(async () => {
      for (const statusMessage of [REFUSAL, 'Too Many Requests']) {
        channel('http.client.response.finish').publish({
          request: { host: 'a.invalid', protocol: 'https:', socket: {} },
          response: { statusCode: 429, statusMessage, headers: {} },
        });
      }
    });
    expect(requests.map(request => request.tunnelRefused)).toEqual([true, false]);
  });
});

describe('through a proxy', () => {
  const certPath = fileURLToPath(new URL('../fixtures/tls/localhost.crt', import.meta.url));
  const keyPath = fileURLToPath(new URL('../fixtures/tls/localhost.key', import.meta.url));
  const childPath = fileURLToPath(new URL('../helpers/sourceProbeTunnelChild.ts', import.meta.url));

  /** Starts a proxy that handles CONNECT with `onConnect`, and returns what the child observed. */
  async function observeInChild(
    onConnect: (socket: net.Socket) => void,
    url: string,
    timeoutMs: number
  ): Promise<{ records: unknown; connects: number }> {
    const sockets = new Set<net.Socket>();
    let connects = 0;
    const proxy = http.createServer();
    proxy.on('connect', (_req, socket: net.Socket) => {
      connects++;
      sockets.add(socket);
      socket.on('error', () => undefined);
      onConnect(socket);
    });
    const port = await listen(proxy);
    const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), childPath, url, String(timeoutMs)], {
      env: {
        ...process.env,
        HTTPS_PROXY: `http://127.0.0.1:${port}`,
        NODE_EXTRA_CA_CERTS: certPath,
        NODE_USE_ENV_PROXY: undefined,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      return { records: JSON.parse(await text(child.stdout)), connects };
    } finally {
      child.kill('SIGKILL');
      for (const socket of sockets) socket.destroy();
      proxy.close();
    }
  }

  it.each([407, 429])('a proxy that refuses with %i is a refused tunnel', async status => {
    const { records, connects } = await observeInChild(
      socket => socket.end(`HTTP/1.1 ${status} No\r\nRetry-After: 9\r\nContent-Length: 0\r\n\r\n`),
      'https://source.invalid/',
      5_000
    );
    expect(records).toEqual([record({ host: 'source.invalid', status, tunnelRefused: true })]);
    expect(connects).toBe(1);
  }, 15_000);

  it('a proxy that never answers still leaves one record', async () => {
    const { records, connects } = await observeInChild(() => undefined, 'https://source.invalid/', 300);
    expect(records).toMatchObject([{ host: 'source.invalid', status: null, tunnelRefused: false }]);
    expect(connects).toBe(1);
  }, 15_000);

  it("an origin's own answer through a tunnel is not a refusal, even with the same message", async () => {
    const origin = https.createServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, (_req, res) => {
      res.writeHead(429, REFUSAL, { 'retry-after': '9' }).end();
    });
    const port = await listen(origin);
    try {
      const { records, connects } = await observeInChild(
        socket => {
          const upstream = net.connect(port, '127.0.0.1', () => {
            socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
            socket.pipe(upstream).pipe(socket);
          });
          upstream.on('error', () => socket.destroy());
        },
        `https://127.0.0.1:${port}/`,
        5_000
      );
      expect(records).toEqual([record({ status: 429, retryAfter: '9' })]);
      expect(connects).toBe(1);
    } finally {
      origin.closeAllConnections();
      origin.close();
    }
  }, 15_000);
});
