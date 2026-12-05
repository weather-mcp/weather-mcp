/**
 * NWS's out-of-bounds refusal on an alerts request (plan-nws-out-of-bounds-alerts T2). Every row
 * drives a real NOAAService through a stub adapter, so `config.url` is axios's own and the real
 * response interceptor (`handleError`) and retry ladder run (G70). The 400 body is the captured
 * Midway answer (T1 fixture).
 *
 * The refusal rejects with `NwsAlertsPointOutOfBoundsError`, once, unretried, logged at info with
 * no coordinate, URL or upstream text, marked, and cached as a verdict on the `alerts` TTL.
 *
 * **Today's path contract:** the fail-closed rows below (no `type`, another `detail`, an empty
 * body, the refusal body on a non-alerts request), together with the untouched locks
 * (`single-failure-log.test.ts`, `noaa-retry-log-once.test.ts`, `core-error-mapper-hygiene.test.ts`,
 * `logged-failure-services.test.ts`), pin that every other NOAA 400 keeps its
 * `InvalidLocationError` and its one `Invalid request parameters` securityEvent warn.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosInstance } from 'axios';
import { NOAAService, NwsAlertsPointOutOfBoundsError } from '../../src/services/noaa.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { InvalidLocationError } from '../../src/errors/ApiError.js';
import { stubAdapter, type Answer, type RecordedRequest } from '../helpers/stubAdapter.js';
// axios's own unsafe subpath export, as in the stub adapter helper
import settle from 'axios/unsafe/core/settle.js';

const refusalBody: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/nws-alerts-out-of-bounds-400.json', import.meta.url), 'utf8')
);
const REFUSAL: Answer = { status: 400, data: refusalBody };
const MIDWAY = { lat: 28.2072, lon: -177.3735 };
const EMPTY_COLLECTION = { type: 'FeatureCollection', features: [], updated: '2026-12-05T00:00:00Z' };

const clientOf = (svc: NOAAService): AxiosInstance =>
  (svc as unknown as { client: AxiosInstance }).client;

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

let infoSpy: MockInstance<typeof logger.info>;
let warnSpy: MockInstance<typeof logger.warn>;
let errorSpy: MockInstance<typeof logger.error>;
const cacheWas = CacheConfig.enabled;

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = true;
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function serve(svc: NOAAService, answer: Answer): RecordedRequest[] {
  return stubAdapter(clientOf(svc), answer);
}

function expectOneQuietInfo(): void {
  expect(infoSpy).toHaveBeenCalledTimes(1);
  expect(infoSpy).toHaveBeenCalledWith('NWS alerts: point is outside the NWS alert area', {
    service: 'NOAA',
    status: 400
  });
  const meta = JSON.stringify(infoSpy.mock.calls[0]?.[1]);
  for (const leak of ['28.2', '-177', 'point', 'out of bounds', 'alerts/']) {
    expect(meta).not.toContain(leak);
  }
  expect(warnSpy).not.toHaveBeenCalled();
  expect(errorSpy).not.toHaveBeenCalled();
}

describe('NOAAService.getAlerts at a point NWS refuses as out of bounds', () => {
  it.each([
    ['default retries', undefined],
    ['maxRetries 0 (the banner)', 0]
  ])('rejects with the named error, unretried, logged once at info and marked (%s)', async (_l, retries) => {
    const svc = new NOAAService();
    const requests = serve(svc, REFUSAL);
    const e = await caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon, true, retries));
    expect(e).toBeInstanceOf(NwsAlertsPointOutOfBoundsError);
    expect((e as Error).message).toBe('NWS answered that this point is outside its alert area.');
    expect((e as Error).name).toBe('NwsAlertsPointOutOfBoundsError');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('/alerts/active?point=28.2072,-177.3735');
    expect(wasLogged(e)).toBe(true);
    expectOneQuietInfo();
  });

  it('the /alerts?point= (all) path is classified the same way', async () => {
    const svc = new NOAAService();
    const requests = serve(svc, REFUSAL);
    const e = await caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon, false));
    expect(e).toBeInstanceOf(NwsAlertsPointOutOfBoundsError);
    expect(requests[0]?.url).toBe('/alerts?point=28.2072,-177.3735');
    expectOneQuietInfo();
  });

  it('a second call within the TTL throws a fresh, marked error with no request and no log line', async () => {
    const svc = new NOAAService();
    const requests = serve(svc, REFUSAL);
    const first = await caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon));
    infoSpy.mockClear();
    const second = await caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon));
    expect(second).toBeInstanceOf(NwsAlertsPointOutOfBoundsError);
    expect(second).not.toBe(first);
    expect(wasLogged(second)).toBe(true);
    expect(requests).toHaveLength(1);
    expect(infoSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('an "all" request after an "active" verdict makes its own request (separate key)', async () => {
    const svc = new NOAAService();
    const requests = serve(svc, REFUSAL);
    await caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon, true));
    await caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon, false));
    expect(requests.map((r) => r.url)).toEqual([
      '/alerts/active?point=28.2072,-177.3735',
      '/alerts?point=28.2072,-177.3735'
    ]);
  });

  it('requests again once CacheConfig.ttl.alerts has passed, and a 200 then is a normal collection', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
    const svc = new NOAAService();
    const refused = serve(svc, REFUSAL);
    await caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon));
    expect(refused).toHaveLength(1);

    vi.setSystemTime(Date.now() + CacheConfig.ttl.alerts - 1);
    await caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon));
    expect(refused).toHaveLength(1);

    vi.setSystemTime(Date.now() + 2);
    const served = serve(svc, { status: 200, data: EMPTY_COLLECTION });
    const result = await svc.getAlerts(MIDWAY.lat, MIDWAY.lon);
    expect(served).toHaveLength(1);
    expect(result).toEqual(EMPTY_COLLECTION);
  });

  it('with the cache off, every call requests, logs once at info and is marked (G169)', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    const svc = new NOAAService();
    const requests = serve(svc, REFUSAL);
    for (let i = 1; i <= 2; i++) {
      const e = await caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon));
      expect(e).toBeInstanceOf(NwsAlertsPointOutOfBoundsError);
      expect(wasLogged(e)).toBe(true);
      expect(requests).toHaveLength(i);
      expect(infoSpy).toHaveBeenCalledTimes(i);
    }
    expect(warnSpy).not.toHaveBeenCalled();
    expect(svc.getCacheStats().size).toBe(0);
  });

  it('a late refusal does not replace a collection an overlapping request cached (codex-R1)', async () => {
    const svc = new NOAAService();
    const warning = {
      type: 'FeatureCollection',
      updated: '2026-12-05T12:00:00Z',
      features: [
        {
          properties: {
            event: 'Tornado Warning',
            headline: 'Take shelter',
            severity: 'Extreme',
            urgency: 'Immediate',
            certainty: 'Observed',
            effective: '2026-12-05T12:00:00Z',
            expires: '2099-12-06T18:00:00Z'
          }
        }
      ]
    };
    let count = 0;
    let releaseFirst: (() => void) | undefined;
    let firstStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    clientOf(svc).defaults.adapter = (config) =>
      new Promise((resolve, reject) => {
        const answer = (status: number, data: unknown): void => {
          settle(resolve, reject, { status, statusText: '', headers: {}, data, config, request: {} });
        };
        if (++count === 1) {
          releaseFirst = () => answer(400, refusalBody);
          firstStarted();
        } else {
          answer(200, warning);
        }
      });

    const first = caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon));
    await started;
    expect(await svc.getAlerts(MIDWAY.lat, MIDWAY.lon)).toEqual(warning);
    releaseFirst?.();
    expect(await first).toBeInstanceOf(NwsAlertsPointOutOfBoundsError);

    expect(await svc.getAlerts(MIDWAY.lat, MIDWAY.lon)).toEqual(warning);
    expect(count).toBe(2);
  });
});

describe('fail-closed: every other 400 keeps today\'s path', () => {
  const todayWarn = (): void => {
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith('Invalid request parameters', {
      service: 'NOAA',
      status: 400,
      securityEvent: true
    });
    expect(infoSpy).not.toHaveBeenCalled();
  };

  it.each([
    ['no type', { detail: 'Parameter "point" is invalid: out of bounds' }, 'Parameter "point" is invalid: out of bounds'],
    [
      'InvalidParameter with another detail',
      { type: 'https://api.weather.gov/problems/InvalidParameter', detail: 'Parameter "point" is invalid' },
      'Parameter "point" is invalid'
    ],
    ['an empty body (G111)', '', 'Invalid request']
  ])('alerts 400 with %s → InvalidLocationError, one securityEvent warn, marked', async (_l, data, message) => {
    const svc = new NOAAService();
    const requests = serve(svc, { status: 400, data });
    const e = await caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon));
    expect(e).toBeInstanceOf(InvalidLocationError);
    expect(e).not.toBeInstanceOf(NwsAlertsPointOutOfBoundsError);
    expect((e as Error).message).toBe(message);
    expect(requests).toHaveLength(1);
    expect(wasLogged(e)).toBe(true);
    todayWarn();
  });

  it('the refusal body on a non-alerts request (getPointData, /points/…) keeps today\'s path', async () => {
    const svc = new NOAAService();
    const requests = serve(svc, REFUSAL);
    const e = await caught(svc.getPointData(MIDWAY.lat, MIDWAY.lon));
    expect(e).toBeInstanceOf(InvalidLocationError);
    expect(e).not.toBeInstanceOf(NwsAlertsPointOutOfBoundsError);
    expect((e as Error).message).toBe('Parameter "point" is invalid: out of bounds');
    expect(requests[0]?.url).toMatch(/^\/points\//);
    expect(wasLogged(e)).toBe(true);
    todayWarn();
  });

  it('a fail-closed alerts 400 caches nothing: the next call requests again', async () => {
    const svc = new NOAAService();
    const requests = serve(svc, { status: 400, data: { detail: 'Parameter "point" is invalid: out of bounds' } });
    await caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon));
    await caught(svc.getAlerts(MIDWAY.lat, MIDWAY.lon));
    expect(requests).toHaveLength(2);
  });
});
