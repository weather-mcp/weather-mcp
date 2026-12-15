import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  classifySourceFailure,
  createCircuitBreaker,
  type CircuitBreaker,
  type Permit,
  type SourceOutcome,
} from '../../src/utils/circuitBreaker.js';

// The numbers below are literals on purpose: a boundary built from a constant moves with it (G160).

const SUCCESS: SourceOutcome = { kind: 'success' };
const NEUTRAL: SourceOutcome = { kind: 'neutral' };
const FAILURE: SourceOutcome = { kind: 'failure', failure: 'transport' };
const WALL_CLOCK = Date.parse('2026-12-15T13:00:00Z');

function setup() {
  const clock = { ms: 1_000 };
  const breaker = createCircuitBreaker(
    { failureThreshold: 3, restMs: 60_000, maxRestMs: 600_000 },
    { now: () => clock.ms }
  );
  return { breaker, clock };
}

function take(breaker: CircuitBreaker): Permit {
  const permit = breaker.acquire();
  if (permit === null) throw new Error('expected a permit');
  return permit;
}

/** One request from start to end. */
function ask(breaker: CircuitBreaker, outcome: SourceOutcome) {
  return breaker.settle(take(breaker), outcome);
}

/** Opens the breaker at the clock's present reading. */
function open(breaker: CircuitBreaker, last: SourceOutcome = FAILURE): void {
  ask(breaker, FAILURE);
  ask(breaker, FAILURE);
  expect(ask(breaker, last)).toBe('opened');
}

describe('createCircuitBreaker', () => {
  describe('closed', () => {
    it('opens at the third failure in a row and not at the second', () => {
      const { breaker } = setup();
      expect(ask(breaker, FAILURE)).toBeNull();
      expect(ask(breaker, FAILURE)).toBeNull();
      expect(breaker.currentRestMs()).toBe(0);
      expect(ask(breaker, FAILURE)).toBe('opened');
      expect(breaker.currentRestMs()).toBe(60_000);
      expect(breaker.acquire()).toBeNull();
    });

    it('starts the count again after a success', () => {
      const { breaker } = setup();
      ask(breaker, FAILURE);
      ask(breaker, FAILURE);
      expect(ask(breaker, SUCCESS)).toBeNull();
      expect(ask(breaker, FAILURE)).toBeNull();
      expect(ask(breaker, FAILURE)).toBeNull();
      expect(breaker.acquire()).not.toBeNull();
    });

    it('neither adds nor resets on a neutral outcome', () => {
      const { breaker } = setup();
      ask(breaker, FAILURE);
      ask(breaker, NEUTRAL);
      ask(breaker, FAILURE);
      expect(ask(breaker, NEUTRAL)).toBeNull();
      expect(ask(breaker, FAILURE)).toBe('opened');
    });

    it('counts three parallel failures once', () => {
      const { breaker } = setup();
      const permits = [take(breaker), take(breaker), take(breaker)];
      expect(permits.map((permit) => breaker.settle(permit, FAILURE))).toEqual([null, null, null]);
      expect(ask(breaker, FAILURE)).toBeNull();
      expect(ask(breaker, FAILURE)).toBe('opened');
    });

    it('settles a permit once', () => {
      const { breaker } = setup();
      ask(breaker, FAILURE);
      const permit = take(breaker);
      expect(breaker.settle(permit, FAILURE)).toBeNull();
      expect(breaker.settle(permit, FAILURE)).toBeNull();
      expect(breaker.settle(permit, SUCCESS)).toBeNull();
      expect(ask(breaker, FAILURE)).toBe('opened');
      expect(breaker.settle(permit, SUCCESS)).toBeNull();
      expect(breaker.acquire()).toBeNull();
    });
  });

  describe('the rest and the probe', () => {
    it('ends the rest at exactly 60 000 ms', () => {
      const { breaker, clock } = setup();
      open(breaker);
      clock.ms = 1_000 + 59_999;
      expect(breaker.acquire()).toBeNull();
      clock.ms = 1_000 + 60_000;
      expect(breaker.acquire()).not.toBeNull();
    });

    it('gives one probe to parallel callers, and closes when it succeeds', () => {
      const { breaker, clock } = setup();
      open(breaker);
      clock.ms += 60_000;
      const probe = take(breaker);
      expect(breaker.acquire()).toBeNull();
      expect(breaker.acquire()).toBeNull();
      expect(breaker.currentRestMs()).toBe(60_000);
      expect(breaker.settle(probe, SUCCESS)).toBe('recovered');
      expect(breaker.currentRestMs()).toBe(0);
      expect(breaker.acquire()).not.toBeNull();
      expect(breaker.acquire()).not.toBeNull();
    });

    it('needs three new failures after a recovery', () => {
      const { breaker, clock } = setup();
      open(breaker);
      clock.ms += 60_000;
      ask(breaker, SUCCESS);
      open(breaker);
    });

    it('rests again, from the failure, when the probe fails', () => {
      const { breaker, clock } = setup();
      open(breaker);
      clock.ms = 100_000;
      const probe = take(breaker);
      clock.ms = 105_000;
      expect(breaker.settle(probe, FAILURE)).toBe('reopened');
      clock.ms = 164_999;
      expect(breaker.acquire()).toBeNull();
      clock.ms = 165_000;
      expect(ask(breaker, SUCCESS)).toBe('recovered');
    });

    it('gives the turn back, to one caller, when the probe is neutral', () => {
      const { breaker, clock } = setup();
      open(breaker);
      clock.ms += 60_000;
      expect(ask(breaker, NEUTRAL)).toBeNull();
      const next = [breaker.acquire(), breaker.acquire()];
      expect(next.filter((permit) => permit !== null)).toHaveLength(1);
    });
  });

  describe('a result from before the opening', () => {
    it('closes an open breaker when it is a success', () => {
      const { breaker } = setup();
      const late = take(breaker);
      open(breaker);
      expect(breaker.settle(late, SUCCESS)).toBe('recovered');
      expect(breaker.currentRestMs()).toBe(0);
      expect(breaker.acquire()).not.toBeNull();
    });

    it('closes a half-open breaker, and then the probe is an ordinary request', () => {
      const { breaker, clock } = setup();
      const late = take(breaker);
      open(breaker);
      clock.ms += 60_000;
      const probe = take(breaker);
      expect(breaker.settle(late, SUCCESS)).toBe('recovered');
      // The probe's failure counts as the first of three.
      expect(breaker.settle(probe, FAILURE)).toBeNull();
      expect(ask(breaker, FAILURE)).toBeNull();
      expect(ask(breaker, FAILURE)).toBe('opened');
    });

    it('does not extend the rest when it is a failure', () => {
      const { breaker, clock } = setup();
      const late = take(breaker);
      open(breaker);
      clock.ms = 1_000 + 30_000;
      expect(
        breaker.settle(late, { kind: 'failure', failure: 'quota', retryAfterMs: 300_000 })
      ).toBeNull();
      expect(breaker.currentRestMs()).toBe(60_000);
      clock.ms = 1_000 + 60_000;
      expect(breaker.acquire()).not.toBeNull();
    });

    it.each([
      ['failure', FAILURE],
      ['neutral outcome', NEUTRAL],
    ])('leaves the decision to the probe when it is a %s', (_name, outcome) => {
      const { breaker, clock } = setup();
      const late = take(breaker);
      open(breaker);
      clock.ms += 60_000;
      const probe = take(breaker);
      expect(breaker.settle(late, outcome)).toBeNull();
      expect(breaker.acquire()).toBeNull();
      expect(breaker.settle(probe, SUCCESS)).toBe('recovered');
    });

    it('does not count after a recovery when it is a failure', () => {
      const { breaker, clock } = setup();
      const late = take(breaker);
      open(breaker);
      clock.ms += 60_000;
      ask(breaker, SUCCESS);
      expect(breaker.settle(late, FAILURE)).toBeNull();
      expect(ask(breaker, FAILURE)).toBeNull();
      expect(ask(breaker, FAILURE)).toBeNull();
      expect(ask(breaker, FAILURE)).toBe('opened');
    });
  });

  describe('the length of the rest', () => {
    const cases: [string, number | undefined, number][] = [
      ['no wait', undefined, 60_000],
      ['a wait shorter than the rest', 30_000, 60_000],
      ['a wait longer than the rest', 300_000, 300_000],
      ['a wait above the limit', 3_600_000, 600_000],
      ['an endless wait', Infinity, 600_000],
    ];

    it.each(cases)('with %s', (_name, retryAfterMs, expected) => {
      const { breaker, clock } = setup();
      const quota: SourceOutcome = { kind: 'failure', failure: 'quota', retryAfterMs };
      open(breaker, quota);
      expect(breaker.currentRestMs()).toBe(expected);
      clock.ms = 1_000 + expected - 1;
      expect(breaker.acquire()).toBeNull();
      clock.ms = 1_000 + expected;
      expect(ask(breaker, quota)).toBe('reopened');
      expect(breaker.currentRestMs()).toBe(expected);
      clock.ms += expected - 1;
      expect(breaker.acquire()).toBeNull();
      clock.ms += 1;
      expect(breaker.acquire()).not.toBeNull();
    });

    it('does not keep the wait of an earlier failure', () => {
      const { breaker } = setup();
      ask(breaker, { kind: 'failure', failure: 'quota', retryAfterMs: 300_000 });
      ask(breaker, FAILURE);
      expect(ask(breaker, FAILURE)).toBe('opened');
      expect(breaker.currentRestMs()).toBe(60_000);
    });
  });

  describe('the default clock', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('reads performance.now at call time', () => {
      const breaker = createCircuitBreaker({
        failureThreshold: 3,
        restMs: 60_000,
        maxRestMs: 600_000,
      });
      const now = vi.spyOn(performance, 'now').mockReturnValue(5_000);
      open(breaker);
      now.mockReturnValue(64_999);
      expect(breaker.acquire()).toBeNull();
      now.mockReturnValue(65_000);
      expect(breaker.acquire()).not.toBeNull();
    });
  });
});

describe('classifySourceFailure', () => {
  const classify = (error: unknown) => classifySourceFailure(error, WALL_CLOCK);
  const TRANSPORT = { kind: 'failure', failure: 'transport' };
  const QUOTA = { kind: 'failure', failure: 'quota' };
  const PAYLOAD = { kind: 'failure', failure: 'payload' };

  it.each([
    ['a timeout', { code: 'ECONNABORTED' }],
    ['a socket timeout', { code: 'ETIMEDOUT' }],
    ['a refused connection', { code: 'ECONNREFUSED' }],
    ['an unreachable host', { code: 'EHOSTUNREACH' }],
    ['a failed name lookup', { code: 'ENOTFOUND' }],
    ['a 500', { code: 'ERR_BAD_RESPONSE', response: { status: 500, headers: {} } }],
    ['a 503 with no Retry-After', { response: { status: 503, headers: {} } }],
    ['a 599', { response: { status: 599, headers: {} } }],
    ['a 302', { response: { status: 302, headers: {} } }],
    ['a 200 whose socket was reset', { code: 'ECONNRESET', response: { status: 200, headers: {} } }],
    [
      'a 200 whose body was aborted',
      {
        code: 'ERR_BAD_RESPONSE',
        message: 'stream has been aborted',
        response: { status: 200, headers: {} },
      },
    ],
  ])('reads %s as a transport failure', (_name, error) => {
    expect(classify(error)).toEqual(TRANSPORT);
  });

  it.each([
    ['no response', undefined],
    ['a 200', { status: 200, headers: {} }],
  ])('reads an oversize body with %s as a payload failure', (_name, response) => {
    const message = 'maxContentLength size of 100 exceeded';
    expect(classify({ code: 'ERR_BAD_RESPONSE', message, response })).toEqual(PAYLOAD);
  });

  it.each([
    ['a 400', { code: 'ERR_BAD_REQUEST', response: { status: 400, headers: {} } }],
    ['a 404', { response: { status: 404, headers: {} } }],
    ['a 407 from the source', { response: { status: 407, headers: {} } }],
    ['a 404 with a Retry-After', { response: { status: 404, headers: { 'retry-after': '300' } } }],
    ['our own cancel', { code: 'ERR_CANCELED' }],
    ['an unknown code', { code: 'ERR_INVALID_URL' }],
    ['undefined', undefined],
    ['null', null],
    ['a string', 'ECONNREFUSED'],
    ['a TypeError', new TypeError('x is not a function')],
    ['an empty response', { response: {} }],
  ])('reads %s as neutral', (_name, error) => {
    expect(classify(error)).toEqual(NEUTRAL);
  });

  it('accepts a response with no headers', () => {
    expect(classify({ response: { status: 429 } })).toEqual(QUOTA);
    expect(classify({ response: { status: 503 } })).toEqual(TRANSPORT);
  });

  describe('a proxy that refuses the tunnel', () => {
    const refusal = (status: number) => ({
      status,
      statusText: 'Proxy refused CONNECT',
      headers: { 'retry-after': '300' },
      request: { protocol: 'https:', socket: {} as { encrypted?: boolean } },
    });

    it.each([407, 429, 503])('reads its %i as neutral', (status) => {
      expect(classify({ response: refusal(status) })).toEqual(NEUTRAL);
      const { request, ...rest } = refusal(status);
      const noSocket = { ...rest, request: { protocol: request.protocol, socket: null } };
      expect(classify({ response: noSocket })).toEqual(NEUTRAL);
    });

    it.each([429, 503])('does not take the source\'s own %i for one', (status) => {
      const quota = { ...QUOTA, retryAfterMs: 300_000 };
      const base = refusal(status);
      const encrypted = { protocol: 'https:', socket: { encrypted: true } };
      expect(classify({ response: { ...base, request: encrypted } })).toEqual(quota);
      expect(classify({ response: { ...base, statusText: 'Busy' } })).toEqual(quota);
      const plain = { protocol: 'http:', socket: {} };
      expect(classify({ response: { ...base, request: plain } })).toEqual(quota);
    });
  });

  describe('Retry-After', () => {
    const cases: [string, unknown, number | undefined, number][] = [
      ['30', '30', 30_000, 60_000],
      ['300', '300', 300_000, 300_000],
      ['3600', '3600', 3_600_000, 600_000],
      ['400 digits', '9'.repeat(400), Infinity, 600_000],
      ['0', '0', undefined, 60_000],
      ['-5', '-5', undefined, 60_000],
      ['1.5', '1.5', undefined, 60_000],
      ['an empty value', '', undefined, 60_000],
      ['an array', ['300'], undefined, 60_000],
      ['a date 5 minutes ahead', 'Tue, 15 Dec 2026 13:05:00 GMT', 300_000, 300_000],
      ['a date in the past', 'Tue, 15 Dec 2026 12:55:00 GMT', undefined, 60_000],
      ['a date in another form', '2026-12-15T13:05:00Z', undefined, 60_000],
      ['a date with no such time', 'Tue, 15 Dec 2026 99:99:99 GMT', undefined, 60_000],
      ['a date with no such day', 'Wed, 31 Feb 2027 13:00:00 GMT', undefined, 60_000],
      ['a date at hour 24', 'Tue, 15 Dec 2026 24:00:00 GMT', undefined, 60_000],
      ['a leap day', 'Tue, 29 Feb 2028 13:00:00 GMT', 38_102_400_000, 600_000]
    ];

    it.each(cases)('%s', (_name, header, retryAfterMs, restMs) => {
      const expected = retryAfterMs === undefined ? QUOTA : { ...QUOTA, retryAfterMs };
      for (const status of [429, 503]) {
        const outcome = classify({ response: { status, headers: { 'retry-after': header } } });
        // Strict: an unreadable value leaves the key out.
        expect(outcome).toStrictEqual(expected);

        const { breaker, clock } = setup();
        open(breaker, outcome);
        expect(breaker.currentRestMs()).toBe(restMs);
        clock.ms += restMs;
        expect(ask(breaker, outcome)).toBe('reopened');
        expect(breaker.currentRestMs()).toBe(restMs);
      }
    });
  });
});
