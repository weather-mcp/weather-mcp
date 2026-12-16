/**
 * A circuit breaker for one optional weather product, and the classifier that feeds it.
 *
 * A failed optional section is never cached, so a source that hangs is asked again, and waited for
 * again, by every answer. The breaker remembers the failures: after a few in a row the source rests,
 * and callers are told at once not to ask. After the rest one request probes the source.
 *
 * One object holds the state of one product. It is not for a host, because a host can serve several
 * products that fail apart. It is not for a source whose failure the user must see, such as alerts.
 *
 * `acquire` and `settle` are synchronous, and each reads and writes the state in one run. Keep them
 * so: an `await` inside would let two callers take the one probe (G20). The rest is a clock
 * comparison, not a timer, so nothing here holds the process open.
 *
 * Pure and I/O-free apart from the injected clock. It logs nothing: the caller logs a state change.
 */

import { isConnectionFailureCode } from './connectionFailure.js';
import { isAxiosLikeError, type AxiosLikeError } from './fixedTextErrorMapper.js';

export type SourceFailureKind = 'transport' | 'quota' | 'payload';

/** What one request showed about the source. `neutral` says nothing about its health. */
export type SourceOutcome =
  | { kind: 'success' }
  | { kind: 'failure'; failure: SourceFailureKind; retryAfterMs?: number }
  | { kind: 'neutral' };

/** The right to send one request. Only the breaker that gave it reads or writes its fields. */
export interface Permit {
  readonly order: number;
  settled: boolean;
}

export type CircuitTransition = 'opened' | 'reopened' | 'recovered';

export interface CircuitBreaker {
  /** A permit to send one request, or null when the source is resting. Synchronous (G20). */
  acquire(): Permit | null;
  /** Report what the request showed. A permit settles once. Returns the state change, if any. */
  settle(permit: Permit, outcome: SourceOutcome): CircuitTransition | null;
  /** The length of the rest in force, in ms. It is 0 when the breaker is closed. */
  currentRestMs(): number;
}

export interface CircuitBreakerOptions {
  /** Failures in a row that open the breaker. */
  failureThreshold: number;
  /** The shortest rest. */
  restMs: number;
  /** The longest rest, whatever the source asks for. */
  maxRestMs: number;
}

export interface CircuitBreakerDeps {
  /**
   * Clock in ms. Defaults to `performance.now`, a monotonic clock, looked up at call time: a
   * system-clock correction cannot stretch or shrink a rest.
   */
  now?: () => number;
}

export function createCircuitBreaker(
  options: CircuitBreakerOptions,
  deps: CircuitBreakerDeps = {}
): CircuitBreaker {
  const { failureThreshold, restMs, maxRestMs } = options;
  const now = deps.now ?? ((): number => performance.now());

  /**
   * Numbers the permits and the counted failures in one sequence. The clock cannot order them,
   * because two events can share one reading.
   */
  let sequence = 0;
  /** Kept when the breaker closes, so a request from before an outage never counts after it. */
  let lastCountedFailure = 0;
  let failuresInARow = 0;
  /** The clock reading at which the rest ends, or null when the breaker is closed. */
  let restUntil: number | null = null;
  let restLengthMs = 0;
  let probe: Permit | null = null;

  const rest = (retryAfterMs = 0): void => {
    restLengthMs = Math.min(Math.max(restMs, retryAfterMs), maxRestMs);
    restUntil = now() + restLengthMs;
    probe = null;
  };

  const succeed = (): CircuitTransition | null => {
    const wasClosed = restUntil === null;
    failuresInARow = 0;
    restUntil = null;
    restLengthMs = 0;
    probe = null;
    return wasClosed ? null : 'recovered';
  };

  return {
    acquire(): Permit | null {
      if (restUntil !== null && (now() < restUntil || probe !== null)) return null;
      const permit: Permit = { order: ++sequence, settled: false };
      if (restUntil !== null) probe = permit;
      return permit;
    },

    settle(permit: Permit, outcome: SourceOutcome): CircuitTransition | null {
      if (permit.settled) return null;
      permit.settled = true;

      // Any success closes, a late one too: it is newer evidence than the failures.
      if (outcome.kind === 'success') return succeed();

      if (permit === probe) {
        if (outcome.kind === 'neutral') {
          probe = null;
          return null;
        }
        rest(outcome.retryAfterMs);
        return 'reopened';
      }

      // A late failure neither extends the rest nor fails a probe that is not its own.
      if (outcome.kind === 'neutral' || restUntil !== null) return null;
      // Parallel requests that hit one fault are one failure, not several.
      if (permit.order < lastCountedFailure) return null;

      lastCountedFailure = ++sequence;
      failuresInARow += 1;
      if (failuresInARow < failureThreshold) return null;
      rest(outcome.retryAfterMs);
      return 'opened';
    },

    currentRestMs(): number {
      return restLengthMs;
    },
  };
}

/** The parts of an axios failure that only the classifier reads. */
type SourceError = AxiosLikeError & {
  response?: { statusText?: unknown; headers?: unknown; request?: unknown };
};

/** The fields of an untrusted value, or none when it is not an object. */
function fieldsOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * Our tunnel agent (`proxyTunnel.ts`) hands a proxy's refusal to the request as if the source had
 * answered it. A real answer to an https request always comes over an encrypted socket (G266).
 */
export function isRefusedTunnel(response: NonNullable<SourceError['response']>): boolean {
  const request = fieldsOf(response.request);
  return (
    response.statusText === 'Proxy refused CONNECT' &&
    request.protocol === 'https:' &&
    fieldsOf(request.socket).encrypted !== true
  );
}

/** The one date form that HTTP servers send, such as `Tue, 15 Dec 2026 13:00:00 GMT`. */
const HTTP_DATE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/** The wait that a `Retry-After` value asks for, or undefined when it asks for none we can read. */
function retryAfterMsOf(value: unknown, nowMs: number): number | undefined {
  if (typeof value !== 'string') return undefined;
  let waitMs: number;
  if (/^\d+$/.test(value)) {
    waitMs = Number(value) * 1000;
  } else if (HTTP_DATE.test(value)) {
    // The form is tested first, because `Date.parse` accepts text such as `-5`. The second test is
    // for a date that does not exist: `Date.parse` reads 31 February as a day in March.
    const at = new Date(value);
    if (Number.isNaN(at.getTime()) || at.toUTCString() !== value) return undefined;
    waitMs = at.getTime() - nowMs;
  } else {
    return undefined;
  }
  return waitMs > 0 ? waitMs : undefined;
}

function quotaFailure(retryAfter: unknown, nowMs: number): SourceOutcome {
  const retryAfterMs = retryAfterMsOf(retryAfter, nowMs);
  return retryAfterMs === undefined
    ? { kind: 'failure', failure: 'quota' }
    : { kind: 'failure', failure: 'quota', retryAfterMs };
}

/**
 * What a failed request says about the source. `nowMs` is the wall clock, which an HTTP date needs.
 *
 * Neutral is the default: a refusal can be about one point, and an unknown error can be our own
 * defect. Neither may rest a healthy source. A body that the product's parser refuses is not a
 * request failure, so the caller reports that one as `payload` itself.
 */
export function classifySourceFailure(error: unknown, nowMs: number): SourceOutcome {
  if (!isAxiosLikeError(error)) return { kind: 'neutral' };
  const { code, message, response }: SourceError = error;

  // Before `response`, as in `mapRequestFailure`.
  if (code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(message ?? '')) {
    return { kind: 'failure', failure: 'payload' };
  }
  if (response) {
    if (isRefusedTunnel(response)) return { kind: 'neutral' };
    const { status } = response;
    const retryAfter = fieldsOf(response.headers)['retry-after'];
    if (status === 429 || (status === 503 && retryAfter !== undefined)) {
      return quotaFailure(retryAfter, nowMs);
    }
    // A 2xx that still failed is a body that broke off.
    const isTransport = (status >= 200 && status < 400) || (status >= 500 && status < 600);
    return isTransport ? { kind: 'failure', failure: 'transport' } : { kind: 'neutral' };
  }
  // The shared connection set excludes the timeouts (G138). `ERR_CANCELED` is our own cancel.
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || isConnectionFailureCode(code)) {
    return { kind: 'failure', failure: 'transport' };
  }
  return { kind: 'neutral' };
}
