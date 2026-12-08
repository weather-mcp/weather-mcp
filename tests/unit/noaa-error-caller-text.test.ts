/**
 * NWS's own error text (`detail`, `title`) never reaches a caller: a NOAA 404 and any other 4xx throw
 * fixed text, the same as a body with no `detail`. The text reaches the log only under `LOG_PII`.
 * Every row drives a real NOAAService through a stub adapter, so the real response interceptor runs.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosInstance } from 'axios';
import { NOAAService, NwsAlertsPointOutOfBoundsError } from '../../src/services/noaa.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { DataNotFoundError, InvalidLocationError, formatErrorForUser } from '../../src/errors/ApiError.js';
import { stubAdapter } from '../helpers/stubAdapter.js';

const S = 'zq-nws-detail-5517';
const T = 'zq-nws-title-5517';
const POINT = { lat: 39.7392, lon: -104.9903 };
const NOT_FOUND = "Location not found\n\nThis location may be outside NOAA's coverage area (US only).";
const NOT_FOUND_USER = "NOAA API Error: Location not found\n\nThis location may be outside NOAA's coverage area (US only).";

const clientOf = (svc: NOAAService): AxiosInstance => (svc as unknown as { client: AxiosInstance }).client;

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

const BODIES: Array<[string, unknown]> = [
  ['detail', { detail: S }],
  ['title', { title: T }],
  ['detail and title', { detail: S, title: T }],
  ['an empty-string body (G111)', ''],
  ['an empty object', {}]
];

let spies: Record<'warn' | 'info' | 'error' | 'debug', MockInstance>;
const cacheWas = CacheConfig.enabled;

function everyLogged(): string {
  return JSON.stringify(Object.values(spies).flatMap((s) => s.mock.calls));
}

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = false;
  vi.stubEnv('LOG_PII', '');
  spies = {
    warn: vi.spyOn(logger, 'warn').mockImplementation(() => undefined),
    info: vi.spyOn(logger, 'info').mockImplementation(() => undefined),
    error: vi.spyOn(logger, 'error').mockImplementation(() => undefined),
    debug: vi.spyOn(logger, 'debug').mockImplementation(() => undefined)
  };
});

afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('NOAA 404 carries fixed text', () => {
  it.each(BODIES)('404 with %s', async (_l, data) => {
    const svc = new NOAAService();
    const requests = stubAdapter(clientOf(svc), { status: 404, data });
    const e = await caught(svc.getPointData(POINT.lat, POINT.lon));
    expect(requests).toHaveLength(1);
    expect(e).toBeInstanceOf(DataNotFoundError);
    const err = e as DataNotFoundError;
    expect(err.message).toBe(NOT_FOUND);
    expect(err.userMessage).toBe(NOT_FOUND);
    expect(formatErrorForUser(err)).toBe(NOT_FOUND_USER);
    for (const text of [err.message, err.userMessage, formatErrorForUser(err)]) {
      expect(text).not.toContain('zq-nws-detail-5517');
      expect(text).not.toContain('zq-nws-title-5517');
    }
  });
});

describe('NOAA other 4xx carries fixed text', () => {
  const rows = [400, 403, 422].flatMap((status) => BODIES.map(([l, d]) => [status, l, d] as const));
  it.each(rows)('%i with %s', async (status, _l, data) => {
    const svc = new NOAAService();
    const requests = stubAdapter(clientOf(svc), { status, data });
    const e = await caught(svc.getPointData(POINT.lat, POINT.lon));
    expect(requests).toHaveLength(1);
    expect(e).toBeInstanceOf(InvalidLocationError);
    const err = e as InvalidLocationError;
    expect(err.message).toBe('Invalid request');
    expect(err.userMessage).toBe('Invalid request');
    expect(formatErrorForUser(err)).toBe('NOAA API Error: Invalid request');
    expect(formatErrorForUser(err)).not.toContain('zq-nws-');
  });
});

describe('log gate', () => {
  it('LOG_PII unset: no logger call on any level carries either sentinel; no 404 info line', async () => {
    for (const status of [404, 400]) {
      const svc = new NOAAService();
      stubAdapter(clientOf(svc), { status, data: { detail: S, title: T } });
      await caught(svc.getPointData(POINT.lat, POINT.lon));
    }
    const all = everyLogged();
    expect(all).not.toContain('zq-nws-detail-5517');
    expect(all).not.toContain('zq-nws-title-5517');
    expect(spies.info).not.toHaveBeenCalledWith('NOAA answered not found', expect.anything());
  });

  it('LOG_PII=true: the 404 writes one info line with the detail', async () => {
    vi.stubEnv('LOG_PII', 'true');
    const svc = new NOAAService();
    stubAdapter(clientOf(svc), { status: 404, data: { detail: S } });
    await caught(svc.getPointData(POINT.lat, POINT.lon));
    const calls = spies.info.mock.calls.filter((c) => c[0] === 'NOAA answered not found');
    expect(calls).toEqual([['NOAA answered not found', { service: 'NOAA', status: 404, detail: 'zq-nws-detail-5517' }]]);
  });

  it('LOG_PII=true: the 400 warn carries the detail', async () => {
    vi.stubEnv('LOG_PII', 'true');
    const svc = new NOAAService();
    stubAdapter(clientOf(svc), { status: 400, data: { detail: S } });
    await caught(svc.getPointData(POINT.lat, POINT.lon));
    expect(spies.warn).toHaveBeenCalledWith('Invalid request parameters', {
      service: 'NOAA',
      status: 400,
      detail: 'zq-nws-detail-5517',
      securityEvent: true
    });
  });

  it('LOG_PII=true: a 404 with no text writes no info line', async () => {
    vi.stubEnv('LOG_PII', 'true');
    const svc = new NOAAService();
    stubAdapter(clientOf(svc), { status: 404, data: {} });
    await caught(svc.getPointData(POINT.lat, POINT.lon));
    expect(spies.info).not.toHaveBeenCalled();
  });

  it.each(['', 'true'])('a 404 is not marked as logged (LOG_PII=%s)', async (pii) => {
    vi.stubEnv('LOG_PII', pii);
    const svc = new NOAAService();
    stubAdapter(clientOf(svc), { status: 404, data: { detail: S } });
    const e = await caught(svc.getPointData(POINT.lat, POINT.lon));
    expect(wasLogged(e)).toBe(false);
  });
});

describe('positive control', () => {
  it('the alerts refusal fixture on an /alerts URL still classifies', async () => {
    const body: unknown = JSON.parse(
      readFileSync(new URL('../fixtures/nws-alerts-out-of-bounds-400.json', import.meta.url), 'utf8')
    );
    const svc = new NOAAService();
    stubAdapter(clientOf(svc), { status: 400, data: body });
    const e = await caught(svc.getAlerts(28.2072, -177.3735));
    expect(e).toBeInstanceOf(NwsAlertsPointOutOfBoundsError);
  });
});
