/**
 * The deadline seam repeats a GET once, on a new connection, when the server has closed the reused
 * connection before any byte of an answer (plan-reused-connection-reset). Real axios, a loopback server.
 *
 * One server per test: the seam's agents belong to the module, and a new port has an empty pool.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import axios from 'axios';
import type { AxiosRequestConfig } from 'axios';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { clearProxyEnv } from '../helpers/sourceProbeEnv.js';

interface Seen {
  url: string;
  /** The number of the connection, from 1. */
  connection: number;
  header: string | undefined;
}

type Answer = (nth: number, req: http.IncomingMessage, res: http.ServerResponse) => void;

let restoreEnv: () => void;
beforeEach(() => {
  restoreEnv = clearProxyEnv();
});
afterEach(() => restoreEnv());

/** `answer` gets each request that is not to `/prime`, with its number from 1. */
async function startServer(answer: Answer) {
  const seen: Seen[] = [];
  const connections: Socket[] = [];
  const held: http.ServerResponse[] = [];
  let nth = 0;
  const server = http.createServer((req, res) => {
    seen.push({
      url: req.url ?? '',
      connection: connections.indexOf(req.socket) + 1,
      header: req.headers.connection
    });
    if (req.url !== '/prime') {
      answer(++nth, req, res);
      return;
    }
    held.push(res);
    if (held.length === primes) for (const each of held.splice(0)) each.end('primed');
  });
  let primes = 1;
  server.on('connection', socket => connections.push(socket));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });

  const client = axios.create({
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    adapter: withRequestDeadline(),
    maxRedirects: 0,
    timeout: 5_000
  });
  /** Leaves `count` open connections in the seam's pool. */
  const prime = async (count = 1): Promise<void> => {
    primes = count;
    await Promise.all(Array.from({ length: count }, () => client.get('/prime')));
    await new Promise(resolve => setImmediate(resolve));
    expect(connections).toHaveLength(count);
  };
  return { client, seen, connections, prime };
}

interface Failure {
  code?: string;
  response?: unknown;
  request?: { reusedSocket?: boolean; res?: unknown };
}

const failureOf = (request: Promise<unknown>): Promise<Failure> =>
  request.then(
    () => {
      throw new Error('the request was answered');
    },
    (err: unknown) => err as Failure
  );

const urls = (seen: Seen[]): string[] => seen.map(({ url }) => url);
const connectionsOf = (seen: Seen[]): number[] => seen.map(({ connection }) => connection);

const destroyFirst: Answer = (nth, req, res) => {
  if (nth === 1) req.socket.destroy();
  else res.end('answer');
};

describe('a reused connection that the server has closed', () => {
  it('I1: is answered by one repeat on a new connection, which then closes', async () => {
    const { client, seen, prime } = await startServer(destroyFirst);
    await prime();
    expect((await client.get('/data')).data).toBe('answer');
    expect(urls(seen)).toEqual(['/prime', '/data', '/data']);
    expect(connectionsOf(seen)).toEqual([1, 1, 2]);
    expect(seen.map(({ header }) => header)).toEqual(['keep-alive', 'keep-alive', 'close']);
  });

  it('I2: the repeat does not take another connection of the pool', async () => {
    const { client, seen, connections, prime } = await startServer((_nth, req, res) => {
      if (connections.indexOf(req.socket) < 2) req.socket.destroy();
      else res.end('answer');
    });
    await prime(2);
    expect((await client.get('/data')).data).toBe('answer');
    expect(seen).toHaveLength(4);
    expect(connections).toHaveLength(3);
  });

  it('I3: a repeat that is reset too is the end', async () => {
    const { client, seen, prime } = await startServer((_nth, req) => req.socket.destroy());
    await prime();
    const failure = await failureOf(client.get('/data'));
    expect(failure.code).toBe('ECONNRESET');
    expect(failure.request?.reusedSocket).toBe(false);
    // Time for a third try, if there were one.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(urls(seen)).toEqual(['/prime', '/data', '/data']);
  });
});

describe('what is never repeated', () => {
  it('I4: an answer whose body breaks off', async () => {
    const { client, seen, prime } = await startServer((_nth, req, res) => {
      res.writeHead(200, { 'Content-Length': '100' });
      res.write('part');
      setTimeout(() => req.socket.resetAndDestroy(), 50);
    });
    await prime();
    const failure = await failureOf(client.get('/data'));
    // The shape that makes `error.response` useless here. A plain close gives another one.
    expect(failure.code).toBe('ECONNRESET');
    expect(failure.request?.reusedSocket).toBe(true);
    expect(failure.request?.res).toBeTruthy();
    expect(failure.response).toBeUndefined();
    expect(seen).toHaveLength(2);
  });

  it.each(['H', 'HTTP/1.1 200 OK\r\nContent-Le', 'HTTP/1.1 103 Early Hints\r\n\r\n'])(
    'I4b: an answer that breaks off before its head is complete: %j',
    async part => {
      const { client, seen, prime } = await startServer((_nth, req) => {
        req.socket.write(part);
        setTimeout(() => req.socket.destroy(), 50);
      });
      await prime();
      const failure = await failureOf(client.get('/data'));
      expect(failure.code).toBe('ECONNRESET');
      expect(failure.request?.reusedSocket).toBe(true);
      expect(failure.request?.res ?? null).toBeNull();
      expect(seen).toHaveLength(2);
    }
  );

  it('I5: a request on a new connection', async () => {
    const { client, seen } = await startServer(destroyFirst);
    expect((await failureOf(client.get('/data'))).code).toBe('ECONNRESET');
    expect(seen).toHaveLength(1);
  });

  it('I6: a POST', async () => {
    const { client, seen, prime } = await startServer(destroyFirst);
    await prime();
    expect((await failureOf(client.post('/data', 'x'))).code).toBe('ECONNRESET');
    expect(seen).toHaveLength(2);
  });

  it('I7: a request of a client that is rationed', async () => {
    const { client, seen, prime } = await startServer(destroyFirst);
    await prime();
    const config: AxiosRequestConfig = { repeatOnReset: false };
    expect((await failureOf(client.get('/data', config))).code).toBe('ECONNRESET');
    expect(seen).toHaveLength(2);
  });

  // The guard itself is locked in the unit file: axios answers a cancel before the seam reads it.
  it.each([
    ['I10: a request that the caller cancels', 1],
    ['I11: a repeat that the caller cancels', 2]
  ])('%s', async (_name, cancelAt) => {
    const caller = new AbortController();
    const { client, seen, prime } = await startServer((nth, req) => {
      if (nth === cancelAt) caller.abort();
      req.socket.destroy();
    });
    await prime();
    expect((await failureOf(client.get('/data', { signal: caller.signal }))).code).toBe('ERR_CANCELED');
    // Time for one more try, if there were one.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(seen).toHaveLength(1 + cancelAt);
  });
});

describe('the repeat has no time of its own', () => {
  const resetLateThenHang: Answer = (nth, req) => {
    if (nth === 1) setTimeout(() => req.socket.destroy(), 1_200);
  };

  it.each([
    ['I8: the request timeout', 2_000, undefined],
    ['I9: the tool budget', 5_000, 2_000]
  ])('%s ends both tries', async (_name, timeout, budget) => {
    const { client, seen, prime } = await startServer(resetLateThenHang);
    await prime();
    const ask = (): Promise<unknown> => client.get('/data', { timeout });
    const started = performance.now();
    const failure = await failureOf(budget === undefined ? ask() : runWithToolBudget(budget, ask));
    const elapsed = performance.now() - started;
    expect(failure.code).toBe('ECONNABORTED');
    expect(elapsed).toBeGreaterThanOrEqual(1_900);
    // A repeat with a time of its own would end at 3,200 ms or later.
    expect(elapsed).toBeLessThan(3_000);
    expect(seen).toHaveLength(3);
  });
});
