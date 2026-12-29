/**
 * A wall-clock deadline for every axios request.
 *
 * Lifecycle contract (design plan `plan-http-request-deadline`):
 * - One absolute deadline bounds the whole request — connect, the proxy CONNECT, TLS, headers and
 *   the body. axios's own `timeout` is a socket-inactivity timer on the follow-redirects transport,
 *   and follow-redirects arms it only on the request's `socket` event, which a CONNECT-tunnel
 *   agent emits only after the proxy answers. Behind a proxy that never answers, or resets, the
 *   request would never settle.
 * - The deadline reports itself in axios's own timeout vocabulary — code `ECONNABORTED`, message
 *   `timeout of <N>ms exceeded`, the request's `config` — so every service's error mapper and
 *   `isTransientFailure` read it as the timeout they already handle, and no mapper changes (G138).
 *   It always emits `ECONNABORTED`: nothing here sets `timeoutErrorMessage` or
 *   `transitional.clarifyTimeoutError`, so neither is honoured.
 * - It races the inner adapter rather than only signalling it (G148): the promise settles at the
 *   deadline whether or not the inner adapter honours the abort, and the abort then releases the
 *   inner request. Whatever the inner adapter does afterwards is ignored (settle-once).
 * - The abort also releases a pending proxy socket. On an `https:` request that `proxy-from-env`
 *   routes through a proxy, the inner adapter receives `proxy: false` and a per-request tunnel
 *   agent (`proxyTunnel.ts`) hooked on **this** signal, so the deadline destroys the CONNECT socket
 *   that axios's bundled https-proxy-agent would hold until the proxy closed it. The hook is the
 *   signal, not the request: Node emits no event on a request destroyed before it has a socket.
 *   `proxy: false` is load-bearing: without it axios's `setProxy` (`lib/adapters/http.js`) swaps
 *   any non-https-proxy-agent `httpsAgent` for its own tunnel. A request with no timeout has no
 *   signal and keeps axios's own tunnel; every client in `src/` sets a timeout.
 * - A non-tunnelled `maxRedirects: 0` request whose caller set no agent for the target's protocol
 *   gets a shared, lazily built keep-alive agent with `timeout: CONNECT_TIMEOUT_MS`. Node's native
 *   `ClientRequest` replaces the agent's socket timeout with axios's `req.setTimeout` once the
 *   socket connects, so the 5 s bounds the connect phase only: a dead host fails at 5 s, a slow but
 *   connected one still gets the request's own timeout. follow-redirects (any other `maxRedirects`)
 *   arms its own socket timer on `socket`, so those requests are left alone. The cut ends as axios's
 *   own `ECONNABORTED`, so no mapper changes (G138). Node 19+'s global agent carries the same 5 s;
 *   pinning it here means a Node default cannot move it. **The cut needs a request timeout.** The
 *   agent's timeout only emits `timeout`; axios installs the listener that destroys the request only
 *   when `config.timeout` is set. A request with no timeout (and no tool budget) returns at the early
 *   path below with no agent, and injecting one there would cut nothing in either phase: measured
 *   2026-11-28 on Node 22, a black-hole connect and a silent connected socket both still pending at
 *   12 s with the agent, against 5.01 s for the same agent with a timeout. Every client in `src/` sets
 *   a timeout, and inside a tool call the budget supplies one, so no request reaches that path.
 * - **One repeat on a new connection.** A server may close a kept connection while the next request is
 *   on its way; that request fails with a reset although the source is up. The seam sends it once
 *   more, at once, when all of these hold: it gave the request its shared agent, the method is GET, the
 *   client did not set `repeatOnReset: false`, the code is `ECONNRESET` or `EPIPE`, the socket was a
 *   reused one, no byte of an answer was read, and neither the deadline nor the caller has ended the
 *   request. The repeat has an agent of its own with no keep-alive, because the pool can hold more
 *   sockets that the same server has closed. The first try's timer, signal and tool budget go on, and
 *   the second result is final and goes on unchanged. The deadline is also read from the clock,
 *   because synchronous work can delay the timer's callback (G293).
 *   "No answer" is `request.res` absent and the socket's `bytesRead` where it was when the request got
 *   the socket. `error.response` cannot tell it: it is absent when a reset cuts a body off, and present
 *   when a plain close does. `bytesRead` also sees a status line or headers that broke off.
 * - **A host that sends the wrong intermediate certificate** (`missingIntermediate.ts`) gets a TLS context
 *   that has the right one: on a shared agent of its own with the same options, on the agent of its repeat,
 *   and on its tunnel agent, there for the origin's TLS only. Every other host gets the agents above,
 *   with the same options.
 * - A caller's own `signal` is chained in, and a caller's cancel stays axios's `ERR_CANCELED`.
 * - The deadline timer is ref'd (G114) and cleared on every settle path, with the caller-signal
 *   listener, so the timer itself holds a process for at most `timeout`.
 * - Inside a tool call the deadline is clamped to the call's remaining budget (`toolBudget.ts`,
 *   design plan `plan-tool-time-budget`): a request gets the smaller of its own `timeout` and the
 *   remainder, a request with no `timeout` of its own is bounded by the remainder, and a request
 *   that starts with the budget spent rejects at once with `timeout of 0ms exceeded`, without
 *   calling the inner adapter. Outside a tool call nothing here changes.
 *
 * This module reads no runtime axios export at module scope or in `withRequestDeadline()` itself
 * (the `proxyTunnel.js` and `toolBudget.js` imports are ours, not axios's):
 * thirteen unit-test mocks of `axios` expose only `create`, and they construct services that call
 * this at construction. Only the returned adapter, when a request runs, reads `axios.*`.
 *
 * Node 18 compatible: no `AbortSignal.any`, no `AbortSignal.timeout`.
 */

import http from 'node:http';
import https from 'node:https';
import type { SecureContext } from 'node:tls';
import axios from 'axios';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import type { Socket } from 'node:net';
import { logger } from './logger.js';
import { completedContextFor } from './missingIntermediate.js';
import { createTunnelAgent, tunnelProxyFor } from './proxyTunnel.js';
import { remainingToolBudgetMs } from './toolBudget.js';

declare module 'axios' {
  interface AxiosRequestConfig {
    /**
     * `false` means that the source rations this client's requests, so the deadline seam must not send
     * one a second time when the server had closed the reused connection. Absent means it may.
     */
    repeatOnReset?: boolean;
  }
}

/** axios's `GenericAbortSignal` declares no `reason` and makes the listener methods optional. */
type ReasonedSignal = NonNullable<InternalAxiosRequestConfig['signal']> & {
  readonly reason?: unknown;
};

/** The abort reason that marks our own deadline, as distinct from a caller's cancel. */
const DEADLINE = Symbol('httpDeadline.deadline');

/**
 * How long a native-transport (`maxRedirects: 0`) request may wait for its connection to open.
 * Node 19+'s global-agent value, pinned so a Node default cannot move it. It cuts a connection that
 * has not opened, on the native transport only; once connected, the request's own timeout applies.
 */
export const CONNECT_TIMEOUT_MS = 5000;

/** `bytesRead` of a reused socket when a request got it, so that the bytes of its answer can be told. */
const bytesReadBefore = new WeakMap<object, number>();

/** Make `agent` note a kept socket's `bytesRead` each time it gives the socket to a request. */
function notingReuse<A extends http.Agent>(agent: A): A {
  const reuseSocket = agent.reuseSocket;
  agent.reuseSocket = (socket, request) => {
    bytesReadBefore.set(request, (socket as Socket).bytesRead);
    reuseSocket.call(agent, socket, request);
  };
  return agent;
}

let nativeHttpAgent: http.Agent | undefined;
let nativeHttpsAgent: https.Agent | undefined;

/** The shared agent of each host with a TLS context of its own; a pool key does not name the context. */
const completedHttpsAgents = new WeakMap<SecureContext, https.Agent>();

/** The shared native-transport `https:` agent for `href`, built on first use. */
function nativeHttpsAgentShared(href: string): https.Agent {
  const secureContext = completedContext(href);
  if (secureContext !== undefined) {
    let agent = completedHttpsAgents.get(secureContext);
    if (agent === undefined) {
      agent = notingReuse(
        new https.Agent({ keepAlive: true, timeout: CONNECT_TIMEOUT_MS, secureContext })
      );
      completedHttpsAgents.set(secureContext, agent);
    }
    return agent;
  }
  nativeHttpsAgent ??= notingReuse(
    new https.Agent({ keepAlive: true, timeout: CONNECT_TIMEOUT_MS })
  );
  return nativeHttpsAgent;
}

/** The shared native-transport `http:` agent, built on first use. */
function nativeHttpAgentShared(): http.Agent {
  nativeHttpAgent ??= notingReuse(new http.Agent({ keepAlive: true, timeout: CONNECT_TIMEOUT_MS }));
  return nativeHttpAgent;
}

/** The request's resolved URL, or undefined when it does not parse. */
function resolvedHref(config: InternalAxiosRequestConfig): string | undefined {
  try {
    return new URL(config.url ?? '', config.baseURL).href;
  } catch {
    return undefined;
  }
}

/** The TLS context of a host whose server sends the wrong intermediate, else undefined. */
function completedContext(href: string | undefined): SecureContext | undefined {
  return href === undefined ? undefined : completedContextFor(new URL(href).hostname);
}

/**
 * The proxy to tunnel `config` through: an `https:` target, no caller `proxy`, and a proxy that
 * `proxy-from-env` selects. Anything else, including a URL that does not parse, is no tunnel.
 */
function tunnelProxy(config: InternalAxiosRequestConfig): URL | undefined {
  if (config.proxy !== undefined) {
    return undefined;
  }
  const href = resolvedHref(config);
  return href !== undefined && href.startsWith('https:') ? tunnelProxyFor(href) : undefined;
}

type NativeAgent = { httpAgent: http.Agent } | { httpsAgent: https.Agent };

/**
 * The agent key and agent to inject for a non-tunnelled native-transport request, or undefined:
 * only `maxRedirects === 0`, no caller `proxy` (`false` is direct and counts as none), an
 * `http:`/`https:` target, and no caller agent for that protocol.
 */
function nativeAgentInjection(
  config: InternalAxiosRequestConfig
): NativeAgent | undefined {
  if (config.maxRedirects !== 0) {
    return undefined;
  }
  if (config.proxy !== undefined && config.proxy !== false) {
    // A caller-chosen proxy is tunnelled by axios with its own agent; never second-guess it.
    return undefined;
  }
  const href = resolvedHref(config);
  if (href === undefined) {
    return undefined;
  }
  if (href.startsWith('https:')) {
    return config.httpsAgent == null ? { httpsAgent: nativeHttpsAgentShared(href) } : undefined;
  }
  if (href.startsWith('http:')) {
    return config.httpAgent == null ? { httpAgent: nativeHttpAgentShared() } : undefined;
  }
  return undefined;
}

/** An agent for one repeat: a new connection, closed after the answer, with the same connect limit. */
function newConnectionAgent(first: NativeAgent, config: InternalAxiosRequestConfig): NativeAgent {
  const options = { keepAlive: false, timeout: CONNECT_TIMEOUT_MS };
  if ('httpAgent' in first) {
    return { httpAgent: new http.Agent(options) };
  }
  const secureContext = completedContext(resolvedHref(config));
  return { httpsAgent: new https.Agent(secureContext ? { ...options, secureContext } : options) };
}

/**
 * The code of a request that a reused connection lost before any byte of an answer, else undefined.
 * An adapter can reject with any value, so nothing here trusts the shape. Unknown is "do not repeat".
 */
function lostOnReusedConnection(err: unknown): string | undefined {
  const { code, request } = (err ?? {}) as { code?: unknown; request?: unknown };
  if ((code !== 'ECONNRESET' && code !== 'EPIPE') || typeof request !== 'object' || request === null) {
    return undefined;
  }
  const { reusedSocket, res, socket } = request as {
    reusedSocket?: unknown;
    res?: unknown;
    socket?: { bytesRead?: unknown } | null;
  };
  if (reusedSocket !== true || res != null) {
    return undefined;
  }
  return socket?.bytesRead === (bytesReadBefore.get(request) ?? 0) ? code : undefined;
}

function deadlineError(timeout: number, config: InternalAxiosRequestConfig, request?: unknown) {
  return new axios.AxiosError(
    'timeout of ' + timeout + 'ms exceeded',
    'ECONNABORTED',
    config,
    request
  );
}

/**
 * Wrap an axios adapter with a wall-clock deadline of the merged config's `timeout`. With no
 * `inner`, the adapter resolves axios's default on the first request and memoises it.
 */
export function withRequestDeadline(inner?: AxiosAdapter): AxiosAdapter {
  let resolved: AxiosAdapter | undefined = inner;

  return (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    if (resolved === undefined) {
      resolved = axios.getAdapter(axios.defaults.adapter);
    }
    const adapter = resolved;

    const own = config.timeout;
    const ownBounded = own !== undefined && Number.isFinite(own) && own > 0;
    const remaining = remainingToolBudgetMs();
    let timeout: number;
    if (remaining === undefined) {
      if (!ownBounded) {
        // axios semantics: no timeout means no deadline. Same config object, no new signal.
        return adapter(config);
      }
      timeout = own;
    } else {
      if (remaining <= 0) {
        // The tool call's budget is spent: fail before any socket, in the vocabulary every mapper reads.
        return Promise.reject(deadlineError(0, config));
      }
      // The clamp feeds this wrapper's timer and message only; `config.timeout` is never rewritten.
      timeout = ownBounded ? Math.min(own, Math.ceil(remaining)) : Math.ceil(remaining);
    }

    const controller = new AbortController();
    const callerSignal = config.signal as ReasonedSignal | undefined;
    const onCallerAbort = (): void => {
      controller.abort(callerSignal?.reason);
    };
    if (callerSignal?.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal?.addEventListener?.('abort', onCallerAbort, { once: true });
    }

    return new Promise<AxiosResponse>((resolve, reject) => {
      let settled = false;

      const cleanup = (): void => {
        clearTimeout(timer);
        callerSignal?.removeEventListener?.('abort', onCallerAbort);
      };

      const endsAt = performance.now() + timeout;
      // Ref'd on purpose, G114: on a reset CONNECT nothing else holds the loop.
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(deadlineError(timeout, config));
        controller.abort(DEADLINE);
      }, timeout);

      const send = (extra: Partial<InternalAxiosRequestConfig> | undefined): Promise<AxiosResponse> =>
        adapter({ ...config, signal: controller.signal, ...extra });

      const succeed = (response: AxiosResponse): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(response);
      };

      const fail = (err: unknown): void => {
        if (settled) return;
        settled = true;
        cleanup();
        // Unreachable while the race above settles first; kept so a future reordering cannot
        // leak axios's ERR_CANCELED for our own deadline.
        if (axios.isCancel(err) && controller.signal.reason === DEADLINE) {
          const request = (err as { request?: unknown }).request;
          reject(deadlineError(timeout, config, request));
          return;
        }
        reject(err);
      };

      // The agent that the seam gave the first try; undefined means that it gave none.
      let injected: NativeAgent | undefined;

      // Synchronous from the tests to the second adapter call (G20). Before the first result only the
      // timer can settle the race, and it aborts the signal in the same run, so `aborted` covers both.
      const repeatOrFail = (err: unknown): void => {
        const code = lostOnReusedConnection(err);
        if (
          code === undefined ||
          injected === undefined ||
          config.method?.toLowerCase() !== 'get' ||
          config.repeatOnReset === false ||
          controller.signal.aborted ||
          performance.now() >= endsAt
        ) {
          fail(err);
          return;
        }
        logger.debug('Repeating a request on a new connection', {
          host: new URL(config.url ?? '', config.baseURL).hostname,
          code
        });
        let repeated: Promise<AxiosResponse>;
        try {
          repeated = send(newConnectionAgent(injected, config));
        } catch (thrown) {
          repeated = Promise.reject(thrown);
        }
        repeated.then(succeed, fail);
      };

      let pending: Promise<AxiosResponse>;
      try {
        const proxy = tunnelProxy(config);
        if (proxy === undefined) {
          injected = nativeAgentInjection(config);
          pending = send(injected);
        } else {
          pending = send({
            proxy: false,
            httpsAgent: createTunnelAgent(proxy, controller.signal, completedContext(resolvedHref(config)))
          });
        }
      } catch (err) {
        pending = Promise.reject(err);
      }

      pending.then(succeed, repeatOrFail);
    });
  };
}
