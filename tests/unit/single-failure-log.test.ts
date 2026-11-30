/**
 * One log line per upstream failure, proved through the REAL NOAAService and SpcService under an
 * axios double, with the real handler functions on top (G123). Every `logger.warn` and
 * `logger.error` call is counted, not a chosen message: the duplicate lives in the line nobody was
 * looking at. Each row also compares the render with the one a fake service rejecting with a plain
 * `Error` produces, so the mark is shown not to change what the caller sees.
 *
 * The axios double routes `get` rejections through the captured response-interceptor rejected
 * handler, so the real NOAA `handleError` builds (and marks) the error the handler receives.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AxiosError, AxiosHeaders } from 'axios';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

const { route } = vi.hoisted(() => ({
  route: { fn: (() => undefined) as (url: string) => unknown }
}));

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      create: vi.fn(() => {
        let rejected: ((e: unknown) => unknown) | undefined;
        return {
          get: async (url: string) => {
            try {
              return { data: await Promise.resolve(route.fn(url)) };
            } catch (e) {
              if (rejected !== undefined) return rejected(e);
              throw e;
            }
          },
          interceptors: {
            response: {
              use: (_ok: unknown, bad: (e: unknown) => unknown) => {
                rejected = bad;
              }
            }
          }
        };
      })
    }
  };
});

import { NOAAService, NWS_PRODUCT_NOT_PUBLISHED } from '../../src/services/noaa.js';
import { SpcService } from '../../src/services/spc.js';
import { resolveCriticalAlertBanner } from '../../src/handlers/criticalAlertBanner.js';
import { resolveSpcOutlookLines } from '../../src/handlers/spcOutlookLine.js';
import { resolveForecastDiscussion } from '../../src/handlers/forecastDiscussion.js';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import { logger } from '../../src/utils/logger.js';
import type { ResolvedLocation } from '../../src/utils/locationResolver.js';

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8'));
}

const US_POINT: ResolvedLocation = { latitude: 42.9634, longitude: -85.6681, source: 'coordinates' };
const DENVER = { latitude: 39.7392, longitude: -104.9903 };
const DENVER_RESOLVED: ResolvedLocation = { ...DENVER, source: 'coordinates' };
const NOW = Date.UTC(2026, 3, 28, 14, 0);
const EMPTY_DAY = { type: 'FeatureCollection', features: [] };

function httpError(status: number, data: unknown = { detail: 'detail text' }): AxiosError {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  const response = { status, statusText: '', headers: {}, config, data } as AxiosResponse;
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response);
}
function codeError(code: string): AxiosError {
  return new AxiosError('boom', code, { headers: new AxiosHeaders() } as InternalAxiosRequestConfig);
}
function spcAxiosError(status: number): Error {
  return Object.assign(new Error('x'), { code: 'ERR_BAD_RESPONSE', response: { status } });
}

function allLines(): Array<{ level: 'warn' | 'error'; message: string; meta: Record<string, unknown> | undefined }> {
  const out: Array<{ level: 'warn' | 'error'; message: string; meta: Record<string, unknown> | undefined }> = [];
  for (const c of (logger.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls) {
    out.push({ level: 'warn', message: String(c[0]), meta: c[1] as Record<string, unknown> | undefined });
  }
  for (const c of (logger.error as unknown as { mock: { calls: unknown[][] } }).mock.calls) {
    out.push({ level: 'error', message: String(c[0]), meta: c[2] as Record<string, unknown> | undefined });
  }
  return out;
}

beforeEach(() => {
  route.fn = () => undefined;
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('critical-alert banner: one line per failure', () => {
  const plainFake = { getAlerts: async () => { throw new Error('plain'); } } as unknown as NOAAService;

  it.each([
    ['429', httpError(429), 'Rate limit exceeded'],
    ['400 out of bounds', httpError(400, { detail: 'Parameter "point" is invalid: out of bounds' }), 'Invalid request parameters'],
    ['503', httpError(503), 'Critical-alert banner lookup failed; omitting the banner'],
    ['ECONNREFUSED', codeError('ECONNREFUSED'), 'Critical-alert banner lookup failed; omitting the banner'],
    ['404', httpError(404), 'Critical-alert banner lookup failed; omitting the banner']
  ])('%s writes exactly one line', async (_n, upstream, expected) => {
    route.fn = () => { throw upstream; };
    const rendered = await resolveCriticalAlertBanner(new NOAAService(), US_POINT, 'America/Detroit');
    const lines = allLines();
    expect(lines).toHaveLength(1);
    expect(lines[0].message).toBe(expected);
    if (expected.startsWith('Critical-alert')) {
      expect(lines[0].meta?.securityEvent).toBe(true);
    }
    vi.mocked(logger.warn).mockClear();
    expect(rendered).toBe(await resolveCriticalAlertBanner(plainFake, US_POINT, 'America/Detroit'));
  });
});

describe('SPC outlook line: one line per failure', () => {
  async function run(spc: SpcService): Promise<string> {
    return resolveSpcOutlookLines(spc, DENVER.latitude, DENVER.longitude, 'America/Denver', '12h', NOW, NOW + 3 * 86400000);
  }
  const plainFake = {
    getDayOutlook: async (day: number) => {
      if (day === 1) throw new Error('plain');
      return { features: [] };
    }
  } as unknown as SpcService;

  it('a day-1 503 is logged once, by the SPC client at error level', async () => {
    route.fn = (url) => {
      if (url.includes('day1')) throw spcAxiosError(503);
      return EMPTY_DAY;
    };
    const rendered = await run(new SpcService());
    const lines = allLines();
    expect(lines).toHaveLength(1);
    expect(lines[0].level).toBe('error');
    expect(lines[0].message).toBe('SPC outlook request failed');
    vi.mocked(logger.warn).mockClear();
    expect(rendered).toBe(await run(plainFake));
  });

  it('a day-1 body the parser refuses is logged once, by the handler warn', async () => {
    route.fn = (url) => (url.includes('day1') ? { type: 'Nope' } : EMPTY_DAY);
    const rendered = await run(new SpcService());
    const lines = allLines();
    expect(lines).toHaveLength(1);
    expect(lines[0].level).toBe('warn');
    expect(lines[0].message).toBe('SPC outlook lookup failed; omitting the line');
    expect(lines[0].meta?.securityEvent).toBe(true);
    vi.mocked(logger.warn).mockClear();
    expect(rendered).toBe(await run(plainFake));
  });
});

describe('forecast discussion: one line per failure', () => {
  const POINTS = { properties: { cwa: 'BOU', timeZone: 'America/Denver' } };
  const HWO_EMPTY = fixture('nws-products-HWO-BOU-empty.json');

  function discussionRoute(afd: () => unknown): void {
    route.fn = (url) => {
      if (url.startsWith('/points/')) return POINTS;
      if (url.startsWith('/products/types/AFD/')) return afd();
      if (url.startsWith('/products/types/HWO/')) return HWO_EMPTY;
      throw new Error(`unrouted ${url}`);
    };
  }
  const plainAfdFake = {
    getPointData: async () => POINTS,
    getLatestTextProduct: async (type: string) => {
      if (type === 'AFD') throw new Error('plain');
      return NWS_PRODUCT_NOT_PUBLISHED;
    }
  } as unknown as NOAAService;
  const plainPointsFake = {
    getPointData: async () => { throw new Error('plain'); },
    getLatestTextProduct: async () => NWS_PRODUCT_NOT_PUBLISHED
  } as unknown as NOAAService;

  const run = (noaa: NOAAService) =>
    resolveForecastDiscussion(noaa, DENVER_RESOLVED, DENVER.latitude, DENVER.longitude, IMPERIAL_PREFERENCES);

  it.each([
    ['AFD list 429', httpError(429), 'Rate limit exceeded'],
    ['AFD list 400', httpError(400), 'Invalid request parameters'],
    ['AFD list 503', httpError(503), 'Forecast discussion lookup failed; rendering a note']
  ])('%s writes exactly one line', async (_n, upstream, expected) => {
    discussionRoute(() => { throw upstream; });
    const rendered = await run(new NOAAService());
    const lines = allLines();
    expect(lines).toHaveLength(1);
    expect(lines[0].message).toBe(expected);
    vi.mocked(logger.warn).mockClear();
    expect(rendered).toBe(await run(plainAfdFake));
  });

  it('/points 400 writes exactly one line', async () => {
    route.fn = (url) => {
      if (url.startsWith('/points/')) throw httpError(400);
      throw new Error(`unrouted ${url}`);
    };
    const rendered = await run(new NOAAService());
    const lines = allLines();
    expect(lines).toHaveLength(1);
    expect(lines[0].message).toBe('Invalid request parameters');
    vi.mocked(logger.warn).mockClear();
    expect(rendered).toBe(await run(plainPointsFake));
  });
});
