/**
 * The alert and aviation retry ladders end early when the tool budget cannot fit a backoff
 * (plan retry-sleep-tool-budget, T3): GeoMet, MeteoAlarm, AviationWeather and the National CAP
 * index. The ladder ends with the error it holds, after one request, never as a budget timeout.
 *
 * Seam (G70): the `vi.mock('axios')` template of geomet.test.ts / aviation-weather-service.test.ts —
 * `get` routes a rejection through the service's own registered error interceptor, so the retry
 * decision sees the mapped error. Math.random (or the CAP `backoffJitter`) is pinned to 0, so
 * the first backoff is 500 ms; the budget clock is hand-moved, so only the budget decides.
 * At 5 500 ms the backoff does not fit (5 500 is not > 500 + 5 000); at 5 501 it does.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          mockGet(...args).catch((error: unknown) => {
            if (errorInterceptor) {
              return errorInterceptor(error);
            }
            throw error;
          }),
        defaults: { headers: { common: {} as Record<string, string> } },
        interceptors: {
          response: {
            use: (_onFulfilled: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
            }
          }
        }
      };
    })
  }
}));

import { GeoMetService } from '../../src/services/geomet.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import { NationalCapService } from '../../src/services/nationalCap.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

const BUDGET_NO_ROOM = 5_500;
const BUDGET_ROOM = 5_501;

function status503() {
  return Promise.reject({
    response: { status: 503, data: '<html><body>Service Unavailable</body></html>', headers: { 'content-type': 'text/html' } }
  });
}

function ok(data: unknown) {
  return Promise.resolve({ data, status: 200 });
}

/** Run `fn` inside a tool budget of `budgetMs` on a clock that only moves when the test says so. */
function inBudget<T>(budgetMs: number, fn: () => Promise<T>): Promise<T> {
  return runWithToolBudget(budgetMs, fn, { now: () => 0 });
}

async function settle<T>(promise: Promise<T>, ms: number): Promise<{ value?: T; error?: unknown }> {
  const settled = promise.then(
    value => ({ value }),
    (error: unknown) => ({ error })
  );
  await vi.advanceTimersByTimeAsync(ms);
  return settled;
}

const EMPTY_COLLECTION = { type: 'FeatureCollection', features: [], numberMatched: 0 };
const TAF_ROW = { icaoId: 'KDEN', rawTAF: 'TAF KDEN 281720Z 2818/2924 18010KT P6SM FEW200', fcsts: [] };
const METEOALARM_EMPTY = { warnings: [] };

interface Case {
  name: string;
  make: () => unknown;
  call: (service: never) => Promise<unknown>;
  okBody: () => Promise<unknown>;
  fixedMessage: RegExp;
}

const CASES: Case[] = [
  {
    name: 'GeoMet',
    make: () => new GeoMetService(),
    call: s => (s as GeoMetService).getAlerts(43.6532, -79.3832),
    okBody: () => ok(EMPTY_COLLECTION),
    fixedMessage: /GeoMet API returned status 503/
  },
  {
    name: 'GeoMet marine zones',
    make: () => new GeoMetService(),
    call: s => (s as GeoMetService).getMarineZones(49.2, -123.7),
    okBody: () => ok(EMPTY_COLLECTION),
    fixedMessage: /GeoMet API returned status 503/
  },
  {
    name: 'MeteoAlarm',
    make: () => new MeteoAlarmService(),
    call: s => (s as MeteoAlarmService).getWarnings('gb'),
    okBody: () => ok(METEOALARM_EMPTY),
    fixedMessage: /MeteoAlarm API server error \(status 503\)/
  },
  {
    name: 'AviationWeather',
    make: () => new AviationWeatherService(),
    call: s => (s as AviationWeatherService).getTafByStation('KDEN'),
    okBody: () => ok([TAF_ROW]),
    fixedMessage: /./
  }
];

describe('retry ladders end early when the tool budget cannot fit the backoff', () => {
  beforeEach(() => {
    mockGet.mockReset();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe.each(CASES)('$name', ({ make, call, okBody, fixedMessage }) => {
    it('ends with the error it holds after one request when the backoff does not fit', async () => {
      mockGet.mockImplementation(() => status503());
      const service = make();
      vi.useFakeTimers();
      const { error } = await settle(
        inBudget(BUDGET_NO_ROOM, () => call(service as never)),
        30_000
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(fixedMessage);
      expect((error as Error).message).not.toMatch(/timeout|timed out|ECONNABORTED/i);
      expect((error as { code?: string }).code).not.toBe('ECONNABORTED');
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('retries as today when the backoff fits', async () => {
      let n = 0;
      mockGet.mockImplementation(() => {
        n += 1;
        return n === 1 ? status503() : okBody();
      });
      const service = make();
      vi.useFakeTimers();
      const { error } = await settle(
        inBudget(BUDGET_ROOM, () => call(service as never)),
        1_000
      );
      expect(error).toBeUndefined();
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('outside a tool call, the ladder is unchanged (four requests)', async () => {
      mockGet.mockImplementation(() => status503());
      const service = make();
      vi.useFakeTimers();
      const { error } = await settle(call(service as never), 30_000);
      expect(error).toBeInstanceOf(Error);
      expect(mockGet).toHaveBeenCalledTimes(4);
    });
  });
});

const TEST_FEED: NationalCapFeed = {
  name: 'Philippines',
  indexUrl: 'https://publicalert.pagasa.dost.gov.ph/feeds/',
  indexKind: 'atom',
  polygonSource: 'inline',
  preferLanguage: 'en',
  publisher: 'PAGASA-DOST',
  attribution: 'PAGASA-DOST, via its public CAP feed (CC BY 4.0)',
  allowedHosts: ['publicalert.pagasa.dost.gov.ph'],
  allowedPathPrefixes: ['/output/', '/feeds/']
};

const EMPTY_ATOM = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>t</title></feed>';

describe('National CAP index ladder', () => {
  beforeEach(() => {
    mockGet.mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-23T00:00:00Z'));
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeService(): NationalCapService {
    return new NationalCapService({ feeds: { ph: TEST_FEED }, now: () => new Date(), backoffJitter: () => 0 });
  }

  /** Capture what `toFeedError` returns: it makes a new object from the axios rejection. */
  function captureMapped(service: NationalCapService): Error[] {
    const mappedErrors: Error[] = [];
    const target = service as unknown as { toFeedError: (e: unknown, f: NationalCapFeed) => Error };
    const original = target.toFeedError.bind(service);
    vi.spyOn(target, 'toFeedError').mockImplementation((e, f) => {
      const mapped = original(e, f);
      mappedErrors.push(mapped);
      return mapped;
    });
    return mappedErrors;
  }

  it('ends with the mapped error after one request when the backoff does not fit', async () => {
    mockGet.mockImplementation(() => status503());
    const service = makeService();
    const mapped = captureMapped(service);
    const { error } = await settle(
      inBudget(BUDGET_NO_ROOM, () => service.getWarnings('ph')),
      30_000
    );
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mapped).toHaveLength(1);
    expect(error).toBe(mapped[0]);
    expect((error as Error).message).toBe('PAGASA-DOST alert feed server error (status 503)');
  });

  it('retries as today when the backoff fits', async () => {
    let n = 0;
    mockGet.mockImplementation(() => {
      n += 1;
      return n === 1 ? status503() : ok(EMPTY_ATOM);
    });
    const service = makeService();
    const { error, value } = await settle(
      inBudget(BUDGET_ROOM, () => service.getWarnings('ph')),
      1_000
    );
    expect(error).toBeUndefined();
    expect(value).toBeDefined();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('R2: a late index 503 inside the refresh deadline ends as the feed error, not the 40 s refresh timeout', async () => {
    // Attempt 1 fails at once (its 750 ms backoff fits), attempt 2 fails at t = 39.7 s: its next
    // backoff (1 500 ms) fits the 55 s tool budget but not the 300 ms left of the refresh.
    let n = 0;
    mockGet.mockImplementation(() => {
      n += 1;
      if (n === 1) return status503();
      return new Promise((_resolve, reject) => {
        setTimeout(() => reject({ response: { status: 503, data: '' } }), 38_950);
      });
    });
    const service = makeService();
    const mapped = captureMapped(service);
    const { error } = await settle(
      inBudget(55_000, () => service.getWarnings('ph')),
      39_800
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('PAGASA-DOST alert feed server error (status 503)');
    expect(error).toBe(mapped[mapped.length - 1]);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});

describe('get_weather_summary: an alert ladder that ends early is unavailable, never an all-clear (R4)', () => {
  beforeEach(() => {
    mockGet.mockReset();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders ## alerts (unavailable) with the feed error and no all-clear', async () => {
    mockGet.mockImplementation(() => status503());
    const geoMet = new GeoMetService();
    // The marine read is its own GET on the same mock; an empty list keeps `mockGet` at the alert read alone.
    vi.spyOn(geoMet, 'getMarineZones').mockResolvedValue([]);
    const nominatim = { reverseCountry: vi.fn(async () => 'ca') } as unknown as NominatimService;
    vi.useFakeTimers();
    const summary = inBudget(BUDGET_NO_ROOM, () =>
      handleGetWeatherSummary(
        { latitude: 43.6532, longitude: -79.3832, include: ['alerts'] },
        {} as unknown as NOAAService,
        {} as unknown as OpenMeteoService,
        {} as unknown as NCEIService,
        { get: vi.fn(() => undefined) } as unknown as LocationStore,
        { search: vi.fn(async () => []) } as unknown as GeocodingService,
        undefined,
        geoMet,
        nominatim
      )
    );
    const { value, error } = await settle(summary, 30_000);
    expect(error).toBeUndefined();
    const text = (value as { content: Array<{ text: string }> }).content[0].text;
    expect(text).toContain('## alerts (unavailable)');
    expect(text).toContain('GeoMet API returned status 503');
    expect(text).not.toMatch(/no active|✅|all clear|no alerts/i);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
