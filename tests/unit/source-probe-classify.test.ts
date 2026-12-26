import { describe, it, expect } from 'vitest';
import {
  classifyAsk,
  classifySample,
  failureReason,
  readRetryAfter,
} from '../../scripts/sources/probe/classify.js';
import type { AskFacts, Classification, RequestFacts } from '../../scripts/sources/probe/classify.js';
import {
  ApiError,
  DataNotFoundError,
  InvalidLocationError,
  ServiceUnavailableError,
} from '../../src/errors/ApiError.js';
import { AvalancheForecastError } from '../../src/services/avalancheForecast.js';
import { LandslideWarningsError } from '../../src/services/landslideWarnings.js';

const NOW = Date.UTC(2026, 11, 14, 10, 0, 0);
const HOST = 'source.example';

const request = (facts: Partial<RequestFacts> = {}): RequestFacts => ({
  host: HOST,
  status: 200,
  retryAfter: null,
  tunnelRefused: false,
  ...facts,
});

const USABLE: AskFacts['ending'] = { settled: 'answered', judgement: { usable: true, reason: 'ok', ageMinutes: 8 } };
const TIMED_OUT: AskFacts['ending'] = { settled: 'threw', error: new Error('PEGELONLINE request timed out') };
const BUG: AskFacts['ending'] = { settled: 'threw', error: new TypeError('x is not a function') };

const classify = (ending: AskFacts['ending'], ...requests: RequestFacts[]): Classification =>
  classifyAsk({ requests, registeredHosts: [HOST], ending, nowMs: NOW });

describe('classifyAsk: one case for each rule', () => {
  it.each<[string, AskFacts['ending'], RequestFacts[], Partial<Classification>]>([
    ['a usable answer', USABLE, [request()], { outcome: 'healthy', reason: 'ok', httpStatus: 200, dataAgeMinutes: 8 }],
    ['429', BUG, [request({ status: 429 })], { outcome: 'rate-limited', reason: 'rate-limited', httpStatus: 429 }],
    ['another host', USABLE, [request({ host: 'other.example' })], { outcome: 'failed', reason: 'unexpected-host' }],
    ['302', BUG, [request({ status: 302 })], { outcome: 'failed', reason: 'redirected', httpStatus: 302 }],
    ['399', BUG, [request({ status: 399 })], { reason: 'redirected' }],
    ['400', BUG, [request({ status: 400 })], { outcome: 'failed', reason: 'http-refused', httpStatus: 400 }],
    ['499', BUG, [request({ status: 499 })], { reason: 'http-refused' }],
    ['500', BUG, [request({ status: 500 })], { outcome: 'failed', reason: 'server-error', httpStatus: 500 }],
    ['a hang', TIMED_OUT, [request({ status: null })], { outcome: 'failed', reason: 'timeout', httpStatus: null }],
    ['a stalled body', TIMED_OUT, [request()], { outcome: 'failed', reason: 'timeout', httpStatus: 200 }],
    ['our own fault', BUG, [request()], { outcome: 'failed', reason: 'internal-error', httpStatus: 200 }],
    ['our own fault before any request', BUG, [], { reason: 'internal-error', httpStatus: null }],
  ])('%s', (_name, ending, requests, expected) => {
    expect(classify(ending, ...requests)).toMatchObject(expected);
  });

  it.each(['quiet-index', 'partial-answer'] as const)('keeps the judgement %s', reason => {
    const ending: AskFacts['ending'] = { settled: 'answered', judgement: { usable: true, reason, ageMinutes: null } };
    expect(classify(ending, request())).toMatchObject({ reason, dataAgeMinutes: null });
  });

  it.each(['unusable-body', 'no-usable-reading', 'stale-data'] as const)('keeps the judgement %s', reason => {
    const ending: AskFacts['ending'] = { settled: 'answered', judgement: { usable: false, reason } };
    expect(classify(ending, request())).toMatchObject({ outcome: 'failed', reason, dataAgeMinutes: null });
  });
});

describe('classifyAsk: a proxy that refuses to connect', () => {
  it.each([407, 429, 503])('never reads the proxy status %i as the answer of the source', status => {
    const refused = request({ status, retryAfter: '7', tunnelRefused: true });
    // The service words it as an answer of the source, so its words must not be read.
    const ending: AskFacts['ending'] = { settled: 'threw', error: new Error('NEA Singapore rate limit exceeded') };
    expect(classify(ending, refused)).toEqual({
      outcome: 'failed',
      reason: 'connection-failed',
      httpStatus: null,
      retryAfterSeconds: null,
      dataAgeMinutes: null,
    });
  });

  it('still names a host that the product does not register', () => {
    const refused = request({ host: 'other.example', status: 429, retryAfter: '7', tunnelRefused: true });
    expect(classify(BUG, refused)).toMatchObject({ reason: 'unexpected-host', httpStatus: null, retryAfterSeconds: null });
  });
});

describe('classifyAsk: each rule wins over the next', () => {
  it.each<[string, AskFacts['ending'], RequestFacts[], string]>([
    [
      'a refused tunnel, then 429',
      BUG,
      [request({ status: 429 }), request({ status: 407, tunnelRefused: true })],
      'connection-failed',
    ],
    ['429, then another host', BUG, [request({ host: 'other.example' }), request({ status: 429 })], 'rate-limited'],
    ['another host, then its status', BUG, [request({ host: 'other.example', status: 500 })], 'unexpected-host'],
    ['the status, then the failure', TIMED_OUT, [request({ status: 404 })], 'http-refused'],
    ['the status, then the judgement', USABLE, [request({ status: 302 })], 'redirected'],
  ])('%s', (_name, ending, requests, reason) => {
    expect(classify(ending, ...requests).reason).toBe(reason);
  });

  it('reports the first 429, else the first status that is not a success, else the last', () => {
    const limited = classify(
      BUG,
      request({ status: 500 }),
      request({ status: 429, retryAfter: '7' }),
      request({ status: 429, retryAfter: '9' })
    );
    expect(limited).toMatchObject({ httpStatus: 429, retryAfterSeconds: 7 });
    expect(classify(BUG, request(), request({ status: 404 }), request({ status: 500 })).httpStatus).toBe(404);
    expect(classify(USABLE, request({ status: 200 }), request({ status: 206 })).httpStatus).toBe(206);
  });

  it('reads Retry-After on 429 and 503 only', () => {
    const delay = (status: number): number | null =>
      classify(BUG, request({ status, retryAfter: '7' })).retryAfterSeconds;
    expect([429, 503, 500, 404, 302, 200].map(delay)).toEqual([7, 7, null, null, null, null]);
  });
});

describe('failureReason', () => {
  const services: [string, string, string][] = [
    ['ECCC station readings', 'ECCC station readings API', 'ECCC station readings returned an unusable response'],
    ['NEA Singapore', 'NEA Singapore service', 'NEA Singapore returned an unusable response'],
    ['PEGELONLINE', 'PEGELONLINE service', 'PEGELONLINE returned an unusable response'],
    [
      'SMN Argentina alert feed',
      'SMN Argentina alert feed',
      'SMN Argentina alert feed index has an unexpected shape',
    ],
    [
      'TCI Emergency Alerts service alert feed',
      'TCI Emergency Alerts service alert feed',
      'TCI Emergency Alerts service alert feed index has an unexpected shape',
    ],
  ];

  it.each(services)('reads each fixed sentence of %s', (name, target, unusable) => {
    const reason = (message: string, status = 200): string => failureReason(new Error(message), status);
    expect(reason(`${name} request timed out`)).toBe('timeout');
    expect(reason(`Unable to connect to the ${target}`)).toBe('connection-failed');
    expect(reason(`Unknown error occurred while contacting the ${target}`)).toBe('connection-failed');
    expect(reason(`${name} returned status 200`)).toBe('connection-failed');
    expect(reason(`${name} returned status 206`, 206)).toBe('connection-failed');
    expect(reason(`${name} returned status 200`, 206)).toBe('internal-error');
    expect(reason(`${name} response too large`)).toBe('too-large');
    expect(reason(unusable)).toBe('unusable-body');
  });

  const coded = (code?: string): ServiceUnavailableError =>
    new ServiceUnavailableError('OpenMeteo', Object.assign(new Error('x'), { code }));
  const openMeteo = (message: string): ApiError => new ApiError(message, 500, 'OpenMeteo', 'x');

  it.each<[string, unknown, string]>([
    ['ECONNABORTED', coded('ECONNABORTED'), 'timeout'],
    ['ETIMEDOUT', coded('ETIMEDOUT'), 'timeout'],
    ['ECONNREFUSED', coded('ECONNREFUSED'), 'connection-failed'],
    ['ENOTFOUND', coded('ENOTFOUND'), 'connection-failed'],
    ['an unknown code', coded('EWHAT'), 'internal-error'],
    ['no code', coded(), 'internal-error'],
    ['another socket error', openMeteo('Open-Meteo API request failed'), 'connection-failed'],
    ['a body that breaks off', openMeteo('Open-Meteo API error (200)'), 'connection-failed'],
    ['an oversize body', openMeteo('Open-Meteo response too large'), 'too-large'],
    ['a body with no daily data', new DataNotFoundError('OpenMeteo', 'No daily data'), 'unusable-body'],
    ['a refused argument', new InvalidLocationError('OpenMeteo', 'Forecast days'), 'internal-error'],
  ])('reads Open-Meteo: %s', (_name, error, reason) => {
    expect(failureReason(error, 200)).toBe(reason);
  });

  it.each<[AvalancheForecastError['reason'], number | null, string]>([
    ['timed out', null, 'timeout'],
    ['could not connect', null, 'connection-failed'],
    ['too large', 200, 'too-large'],
    ['unreadable answer', 200, 'unusable-body'],
    // A body that breaks off.
    ['not available', 206, 'connection-failed'],
    ['not available', 500, 'internal-error'],
    ['not available', null, 'internal-error'],
  ])("reads NVE's %s after status %s as %s", (reason, status, expected) => {
    expect(failureReason(new AvalancheForecastError(reason), status)).toBe(expected);
    expect(failureReason(new LandslideWarningsError(reason), status)).toBe(expected);
  });

  it.each<[string, unknown]>([
    ['a longer sentence', new Error('PEGELONLINE request timed out.')],
    ['part of a sentence', new Error('request timed out')],
    ['another status', new Error('PEGELONLINE returned status 2000')],
    ['an error status', new Error('PEGELONLINE returned status 404')],
    ['a runtime error', new TypeError('x is not a function')],
    ['a plain string', 'PEGELONLINE request timed out'],
    ['undefined', undefined],
  ])('gives internal-error for %s', (_name, error) => {
    expect(failureReason(error, 200)).toBe('internal-error');
  });
});

describe('readRetryAfter', () => {
  it.each<[string | null, number | null]>([
    ['0', 0],
    ['7', 7],
    ['86400', 86_400],
    ['86401', 86_400],
    ['999999', 86_400],
    ['9'.repeat(400), 86_400],
    ['Mon, 14 Dec 2026 10:02:00 GMT', 120],
    ['Wed, 16 Dec 2026 10:00:00 GMT', 86_400],
    ['Mon, 14 Dec 2026 09:00:00 GMT', 0],
    ['-1', null],
    ['1.5', null],
    ['', null],
    ['soon', null],
    ['2026-12-14T10:02:00Z', null],
    [null, null],
  ])('reads %j as %j', (value, seconds) => {
    expect(readRetryAfter(value, NOW)).toBe(seconds);
  });

  it('rounds part of a second up', () => {
    expect(readRetryAfter('Mon, 14 Dec 2026 10:00:02 GMT', NOW + 1)).toBe(2);
    expect(readRetryAfter('Mon, 14 Dec 2026 10:00:02 GMT', NOW + 999)).toBe(2);
  });
});

describe('classifySample', () => {
  const good = (ageMinutes: number): Classification =>
    classify({ settled: 'answered', judgement: { usable: true, reason: 'ok', ageMinutes } }, request());
  const none = (reason: 'no-usable-reading' | 'stale-data'): Classification =>
    classify({ settled: 'answered', judgement: { usable: false, reason } }, request());
  const hung = classify(TIMED_OUT, request({ status: null }));
  const down = classify(BUG, request({ status: 503, retryAfter: '7' }));
  const limited = classify(BUG, request({ status: 429, retryAfter: '9' }));
  const elsewhere = classify(USABLE, request({ host: 'other.example' }));

  it('is healthy with one usable place when the others answered with nothing to show', () => {
    expect(classifySample([none('no-usable-reading'), good(68), none('stale-data')])).toEqual({
      outcome: 'healthy',
      reason: 'ok',
      httpStatus: 200,
      retryAfterSeconds: null,
      dataAgeMinutes: 68,
      sample: { asked: 3, usable: 1 },
    });
  });

  it('gives the age of the freshest place', () => {
    expect(classifySample([good(68), good(8), good(9)])).toMatchObject({ dataAgeMinutes: 8 });
  });

  it('is degraded when one place is usable and one failed', () => {
    expect(classifySample([good(8), hung])).toMatchObject({
      outcome: 'degraded',
      reason: 'partial-answer',
      httpStatus: 200,
      sample: { asked: 2, usable: 1 },
    });
    expect(classifySample([good(8), down, good(9)])).toMatchObject({
      reason: 'partial-answer',
      httpStatus: 503,
      retryAfterSeconds: 7,
    });
  });

  it('takes the first failure when no place is usable', () => {
    expect(classifySample([none('no-usable-reading'), hung, down])).toMatchObject({
      outcome: 'failed',
      reason: 'timeout',
      httpStatus: null,
      sample: { asked: 3, usable: 0 },
    });
  });

  it('takes the first judgement when no place is usable and none failed', () => {
    expect(classifySample([none('stale-data'), none('no-usable-reading')]).reason).toBe('stale-data');
    expect(classifySample([none('no-usable-reading'), none('stale-data')]).reason).toBe('no-usable-reading');
  });

  it('lets a 429 and an unexpected host stand over a usable place, the 429 first', () => {
    expect(classifySample([good(8), limited])).toMatchObject({ reason: 'rate-limited', retryAfterSeconds: 9 });
    expect(classifySample([good(8), elsewhere])).toMatchObject({ outcome: 'failed', reason: 'unexpected-host' });
    expect(classifySample([elsewhere, limited]).reason).toBe('rate-limited');
  });
});
