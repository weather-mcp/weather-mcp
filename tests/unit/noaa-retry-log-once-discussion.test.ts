/**
 * One log line on the forecast-shared /points route (plan-noaa-retry-log-once T2, G190). The
 * forecast's own getPointData promise (default retries) is the discussion's sixth argument, so the
 * ladder's lines and the discussion's own catch are counted together (G123). The real handleError
 * runs through the captured interceptor (G70); the service is built before fake timers (G133).
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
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

import { NOAAService } from '../../src/services/noaa.js';
import { resolveForecastDiscussion } from '../../src/handlers/forecastDiscussion.js';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import type { ResolvedLocation } from '../../src/utils/locationResolver.js';

const DENVER = { latitude: 39.7392, longitude: -104.9903 };
const DENVER_RESOLVED: ResolvedLocation = { ...DENVER, source: 'coordinates' };
const POINTS = { properties: { cwa: 'BOU', timeZone: 'America/Denver' } };
const PRODUCTS_EMPTY = JSON.parse(
  readFileSync(fileURLToPath(new URL('../fixtures/nws-products-HWO-BOU-empty.json', import.meta.url)), 'utf8')
);

function httpError(status: number): AxiosError {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  const response = { status, statusText: '', headers: {}, config, data: { detail: 'detail text' } } as AxiosResponse;
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response);
}

let warnSpy: MockInstance<typeof logger.warn>;
let errorSpy: MockInstance<typeof logger.error>;
const cacheWas = CacheConfig.enabled;

beforeEach(() => {
  route.fn = () => undefined;
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  vi.spyOn(Math, 'random').mockReturnValue(0);
  (CacheConfig as { enabled: boolean }).enabled = false;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
});

function lines(): unknown[][] {
  return [...warnSpy.mock.calls, ...errorSpy.mock.calls];
}

/** The forecast handler's shared request (forecastHandler.ts:385), fed to the discussion; clock walked. */
async function discussionOver(noaa: NOAAService): Promise<string> {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  const shared = noaa.getPointData(DENVER.latitude, DENVER.longitude);
  const rendered = resolveForecastDiscussion(
    noaa, DENVER_RESOLVED, DENVER.latitude, DENVER.longitude, IMPERIAL_PREFERENCES, shared
  );
  await vi.advanceTimersByTimeAsync(10_000);
  return rendered;
}

function productRoutes(url: string): unknown {
  if (url.startsWith('/products/types/')) return PRODUCTS_EMPTY;
  throw new Error(`unrouted ${url}`);
}

describe('forecast-shared /points route: one line per rate-limited request', () => {
  it('1: 429 on every attempt writes one line and no discussion line, and renders as for a plain error', async () => {
    const noaa = new NOAAService();
    route.fn = (url) => {
      if (url.startsWith('/points/')) throw httpError(429);
      return productRoutes(url);
    };
    const rendered = await discussionOver(noaa);

    expect(lines()).toHaveLength(1);
    expect(warnSpy.mock.calls[0][0]).toBe('Rate limit exceeded');
    expect(warnSpy.mock.calls[0][1]).toEqual({ service: 'NOAA', securityEvent: true, attempts: 4 });
    expect(warnSpy.mock.calls.some((c) => String(c[0]).startsWith('Forecast discussion lookup failed'))).toBe(false);

    // Render unchanged: the same call over a plain, unlogged rejection.
    const plain = {
      getPointData: async () => { throw new Error('plain'); },
      getLatestTextProduct: async () => { throw new Error('unused'); }
    } as unknown as NOAAService;
    const plainRendered = await resolveForecastDiscussion(
      plain, DENVER_RESOLVED, DENVER.latitude, DENVER.longitude, IMPERIAL_PREFERENCES,
      Promise.reject(new Error('plain'))
    );
    expect(rendered).toBe(plainRendered);
  });

  it('2: 429, 429, then the Denver /points answer writes one recovered line and the discussion proceeds', async () => {
    const noaa = new NOAAService();
    let pointsCalls = 0;
    route.fn = (url) => {
      if (url.startsWith('/points/')) {
        pointsCalls += 1;
        if (pointsCalls <= 2) throw httpError(429);
        return POINTS;
      }
      return productRoutes(url);
    };
    const rendered = await discussionOver(noaa);

    expect(pointsCalls).toBe(3);
    expect(lines()).toHaveLength(1);
    expect(warnSpy.mock.calls[0][0]).toBe('Rate limit exceeded');
    expect(warnSpy.mock.calls[0][1]).toEqual({ service: 'NOAA', securityEvent: true, attempts: 3, recovered: true });
    expect(rendered).toContain('## Forecast discussion (NWS BOU)');
  });
});
