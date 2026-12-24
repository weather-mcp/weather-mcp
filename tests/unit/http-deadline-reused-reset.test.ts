/**
 * When the deadline seam sends a request a second time (plan-reused-connection-reset). The inner
 * adapter is injected, so nothing connects; the real sockets are in the integration file of this name.
 */
import http from 'node:http';
import https from 'node:https';
import { AxiosError, AxiosHeaders } from 'axios';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';
import { logger } from '../../src/utils/logger.js';
import { clearProxyEnv } from '../helpers/sourceProbeEnv.js';

let restoreEnv: () => void;
let debug: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  restoreEnv = clearProxyEnv();
  vi.useFakeTimers();
  debug = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  restoreEnv();
});

function makeConfig(extra: Partial<InternalAxiosRequestConfig> = {}): InternalAxiosRequestConfig {
  return {
    url: 'https://upstream.example/path',
    method: 'get',
    timeout: 3000,
    maxRedirects: 0,
    headers: new AxiosHeaders(),
    ...extra
  };
}

/** What Node leaves on a request that a kept connection lost before any answer. */
const lostRequest = (): Record<string, unknown> => ({ reusedSocket: true, res: null, socket: { bytesRead: 0 } });

const reset = (code = 'ECONNRESET', request: unknown = lostRequest()): AxiosError =>
  new AxiosError('socket hang up', code, undefined, request);

const ANSWER = { status: 200, data: 'answer' } as AxiosResponse;

/** An inner adapter that takes one step per call, and answers when there are none left. */
function scripted(...steps: Array<(config: InternalAxiosRequestConfig) => Promise<AxiosResponse>>) {
  const calls: InternalAxiosRequestConfig[] = [];
  const adapter: AxiosAdapter = config => {
    calls.push(config);
    const step = steps[calls.length - 1];
    return step === undefined ? Promise.resolve(ANSWER) : step(config);
  };
  return { calls, adapter };
}

const rejecting = (error: unknown) => (): Promise<AxiosResponse> => Promise.reject(error);

const outcomeOf = (pending: Promise<unknown>): Promise<unknown> => pending.then(value => value, (err: unknown) => err);

describe('one repeat', () => {
  it.each(['ECONNRESET', 'EPIPE'])('%s is repeated', async code => {
    const { calls, adapter } = scripted(rejecting(reset(code)));
    expect(await withRequestDeadline(adapter)(makeConfig())).toBe(ANSWER);
    expect(calls).toHaveLength(2);
  });

  it('is asked for by a method in capitals too', async () => {
    const { calls, adapter } = scripted(rejecting(reset()));
    await withRequestDeadline(adapter)(makeConfig({ method: 'GET' }));
    expect(calls).toHaveLength(2);
  });

  it.each([
    ['https:', 'httpsAgent', https.Agent],
    ['http:', 'httpAgent', http.Agent]
  ] as const)('%s keeps the signal and gets an agent of its own', async (protocol, key, Agent) => {
    const { calls, adapter } = scripted(rejecting(reset()));
    await withRequestDeadline(adapter)(makeConfig({ url: `${protocol}//upstream.example/path` }));
    const [first, second] = calls;
    expect(second.signal).toBe(first.signal);
    const agent = second[key] as http.Agent & { options: http.AgentOptions };
    expect(agent).toBeInstanceOf(Agent);
    expect(agent).not.toBe(first[key]);
    expect(agent.options.keepAlive).toBe(false);
    expect(agent.options.timeout).toBe(5000);
  });

  it('is final: its own error goes on unchanged', async () => {
    const second = reset();
    const { calls, adapter } = scripted(rejecting(reset()), rejecting(second));
    expect(await outcomeOf(withRequestDeadline(adapter)(makeConfig()))).toBe(second);
    expect(calls).toHaveLength(2);
  });

  it('that throws at once is a rejection with that error', async () => {
    const thrown = new Error('thrown');
    const { adapter } = scripted(rejecting(reset()), () => {
      throw thrown;
    });
    expect(await outcomeOf(withRequestDeadline(adapter)(makeConfig()))).toBe(thrown);
  });

  it('ends at the first deadline', async () => {
    const { calls, adapter } = scripted(
      () => new Promise((_resolve, reject) => setTimeout(() => reject(reset()), 2000)),
      () => new Promise(() => undefined)
    );
    const outcome = outcomeOf(withRequestDeadline(adapter)(makeConfig()));
    let done = false;
    void outcome.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2999);
    expect(calls).toHaveLength(2);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({ code: 'ECONNABORTED', message: 'timeout of 3000ms exceeded' });
    expect(calls[1].signal?.aborted).toBe(true);
  });
});

describe('no repeat', () => {
  const ownAgent = new https.Agent();

  it.each<[string, Partial<InternalAxiosRequestConfig>]>([
    ['maxRedirects is absent', { maxRedirects: undefined }],
    ['the caller has its own agent', { httpsAgent: ownAgent }],
    ['the request has no timeout and no budget', { timeout: 0 }],
    ['the method is POST', { method: 'post' }],
    ['the method is HEAD', { method: 'head' }],
    ['the client is rationed', { repeatOnReset: false }]
  ])('when %s', async (_name, extra) => {
    const error = reset();
    const { calls, adapter } = scripted(rejecting(error));
    expect(await outcomeOf(withRequestDeadline(adapter)(makeConfig(extra)))).toBe(error);
    expect(calls).toHaveLength(1);
    expect(debug).not.toHaveBeenCalled();
  });

  it('when the request is tunnelled', async () => {
    process.env.HTTPS_PROXY = 'http://127.0.0.1:3128';
    const error = reset();
    const { calls, adapter } = scripted(rejecting(error));
    expect(await outcomeOf(withRequestDeadline(adapter)(makeConfig()))).toBe(error);
    expect(calls).toHaveLength(1);
    expect(calls[0].proxy).toBe(false);
    expect(debug).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ['ETIMEDOUT', reset('ETIMEDOUT')],
    ['ECONNREFUSED', reset('ECONNREFUSED')],
    ['ERR_BAD_RESPONSE', reset('ERR_BAD_RESPONSE')],
    ['a new connection', reset('ECONNRESET', { ...lostRequest(), reusedSocket: false })],
    ['an answer that began', reset('ECONNRESET', { ...lostRequest(), res: {} })],
    ['answer bytes', reset('ECONNRESET', { ...lostRequest(), socket: { bytesRead: 1 } })],
    ['a socket that is not known', reset('ECONNRESET', { reusedSocket: true })],
    ['no request', reset('ECONNRESET', null)],
    ['undefined', undefined],
    ['null', null],
    ['a string', 'ECONNRESET']
  ])('after %s', async (_name, error) => {
    const { calls, adapter } = scripted(rejecting(error));
    expect(await outcomeOf(withRequestDeadline(adapter)(makeConfig()))).toBe(error);
    expect(calls).toHaveLength(1);
  });

  /** A first try that the test ends itself. */
  function held() {
    let fail: (err: unknown) => void = () => undefined;
    const script = scripted(() => new Promise((_resolve, reject) => (fail = reject)));
    return { ...script, fail: (err: unknown) => fail(err) };
  }

  it('after the caller has cancelled: the first error goes on unchanged', async () => {
    const { calls, adapter, fail } = held();
    const caller = new AbortController();
    const outcome = outcomeOf(withRequestDeadline(adapter)(makeConfig({ signal: caller.signal })));
    const error = reset();
    caller.abort();
    fail(error);
    expect(await outcome).toBe(error);
    expect(calls).toHaveLength(1);
  });

  it('after the deadline', async () => {
    const { calls, adapter, fail } = held();
    const outcome = outcomeOf(withRequestDeadline(adapter)(makeConfig()));
    await vi.advanceTimersByTimeAsync(3000);
    fail(reset());
    expect(await outcome).toMatchObject({ code: 'ECONNABORTED' });
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(1);
  });

  it('when the time has passed and the timer has not run yet', async () => {
    const { calls, adapter, fail } = held();
    const outcome = outcomeOf(withRequestDeadline(adapter)(makeConfig()));
    const late = performance.now() + 3000;
    vi.spyOn(performance, 'now').mockReturnValue(late);
    const error = reset();
    fail(error);
    expect(await outcome).toBe(error);
    expect(calls).toHaveLength(1);
    expect(debug).not.toHaveBeenCalled();
  });
});

describe('the log', () => {
  it('has one line per repeat, with the host and the code only', async () => {
    const spies = [debug, ...(['info', 'warn', 'error'] as const).map(level => vi.spyOn(logger, level))];
    const { adapter } = scripted(rejecting(reset()));
    await withRequestDeadline(adapter)(
      makeConfig({
        baseURL: 'https://user-SENTINEL:pass-SENTINEL@upstream.example/base-SENTINEL',
        url: '/path-SENTINEL?key=SENTINEL',
        params: { latitude: 'SENTINEL' }
      })
    );
    expect(debug.mock.calls).toEqual([
      ['Repeating a request on a new connection', { host: 'upstream.example', code: 'ECONNRESET' }]
    ]);
    expect(JSON.stringify(spies.map(spy => spy.mock.calls))).not.toContain('SENTINEL');
  });
});
