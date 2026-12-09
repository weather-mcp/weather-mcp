/**
 * The typed-error single-flight joins moved onto `sharedPull` (plan `shared-pull-budget`, T4):
 * AviationWeather `pullFeed`, NOAA `getLatestTextProduct`, Nominatim `reverseCountry`, Open-Meteo
 * `getNormalsTable`.
 *
 * Per site: (1) parity — a caller whose budget is spent at entry gets what the site's own mapper
 * gives for a request timeout (class, message, userMessage, service, causeCode, logger calls), with
 * no request; (2) expired wait — a caller whose budget ends while the shared pull is in flight gets
 * the parity error, and a joiner with time left gets the pull's later answer from the one request.
 *
 * The reference is the real unbudgeted path: the upstream stub rejects with an axios-like timeout
 * and the rejection goes through the service's own response interceptor (`handleError`) and, for
 * Open-Meteo, the pull's own catch.
 *
 * Fake timers (G133): each service is built before `vi.useFakeTimers()`, time moves only through
 * `advanceTimersByTimeAsync`, the budget clock is the faked `Date`, and `performance.now` (read by
 * Nominatim's spacer) follows it (G155).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

// `get` routes a rejection through the client's registered error interceptor, as real axios does.
vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          (mockGet(...args) as Promise<unknown>).catch((error: unknown) => {
            if (errorInterceptor) {
              return errorInterceptor(error);
            }
            throw error;
          }),
        defaults: { headers: { common: {} as Record<string, string> } },
        interceptors: {
          response: {
            use: (_ok: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
            }
          }
        }
      };
    })
  }
}));

import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const clock = { now: () => Date.now() };

const timeoutError = (): Error =>
  Object.assign(new Error('timeout of 30000ms exceeded'), {
    code: 'ECONNABORTED',
    isAxiosError: true,
    config: {}
  });

interface Site<S, T> {
  name: string;
  make: () => S;
  call: (service: S) => Promise<T>;
  /** The body the upstream answers the one request with. */
  body: unknown;
  /** The warn and error lines the spent-budget answer writes, when they differ from the unbudgeted reference's. */
  spentBudgetLogs?: unknown[][];
  /** Placeholder so the generic stays tied to `call`. */
  _t?: T;
}

interface Snapshot {
  name: string;
  message: string;
  userMessage: unknown;
  service: unknown;
  causeCode: unknown;
  logs: unknown[][];
}

function spyLogs(): { calls: () => unknown[][] } {
  const spies = (['debug', 'info', 'warn', 'error'] as const).map(level => ({
    level,
    spy: vi.spyOn(logger, level).mockImplementation(() => undefined)
  }));
  return {
    calls: () =>
      spies
        .filter(({ level }) => level === 'warn' || level === 'error')
        .flatMap(({ level, spy }) => spy.mock.calls.map(c => [level, ...c]))
  };
}

function snapshot(error: unknown, logs: unknown[][]): Snapshot {
  const e = error as ServiceUnavailableError;
  expect(e).toBeInstanceOf(ServiceUnavailableError);
  return {
    name: e.name,
    message: e.message,
    userMessage: e.userMessage,
    service: e.service,
    causeCode: e.causeCode,
    logs
  };
}

const NORMALS_BODY = {
  latitude: 39.1,
  longitude: -94.6,
  elevation: 268,
  timezone: 'UTC',
  timezone_abbreviation: 'UTC',
  generationtime_ms: 0.5,
  utc_offset_seconds: 0,
  daily: { time: [], temperature_2m_max: [], temperature_2m_min: [], precipitation_sum: [] }
};

const NOAA_LIST = { '@graph': [] };

const SITES: Array<Site<unknown, unknown>> = [
  {
    name: 'aviationWeather pullFeed (getSigmets)',
    make: () => new AviationWeatherService(),
    call: s => (s as AviationWeatherService).getSigmets(),
    body: []
  },
  {
    name: 'noaa getLatestTextProduct',
    make: () => new NOAAService(),
    call: s => (s as NOAAService).getLatestTextProduct('AFD', 'BOU'),
    body: NOAA_LIST
  },
  {
    name: 'nominatim reverseCountry',
    make: () => new NominatimService(),
    call: s => (s as NominatimService).reverseCountry(48.1372, 11.5755),
    body: { address: { country_code: 'de' } }
  },
  {
    name: 'openmeteo getNormalsTable',
    make: () => new OpenMeteoService(),
    call: s =>
      (s as unknown as { getNormalsTable(a: number, b: number): Promise<unknown> }).getNormalsTable(39.1, -94.6),
    body: NORMALS_BODY,
    // The spent-budget answer writes an info line only; the pull's own catch writes the error line.
    spentBudgetLogs: []
  }
];

beforeEach(() => {
  mockGet.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(SITES)('$name', site => {
  /** Run the unbudgeted path to a timeout through the service's own mapper. */
  async function reference(): Promise<Snapshot> {
    const logs = spyLogs();
    const service = site.make();
    mockGet.mockReset();
    mockGet.mockRejectedValue(timeoutError());
    const error = await site.call(service).then(
      () => {
        throw new Error('expected a rejection');
      },
      (e: unknown) => e
    );
    expect(mockGet).toHaveBeenCalled();
    const snap = snapshot(error, logs.calls());
    vi.restoreAllMocks();
    mockGet.mockReset();
    return snap;
  }

  it('parity: a spent budget gets the site\'s timeout answer, with no request', async () => {
    const ref = await reference();
    expect(ref.causeCode).toBe('ECONNABORTED');

    const logs = spyLogs();
    const service = site.make();
    mockGet.mockClear();
    const error = await runWithToolBudget(0, () => site.call(service)).then(
      () => {
        throw new Error('expected a rejection');
      },
      (e: unknown) => e
    );
    expect(snapshot(error, logs.calls())).toEqual({ ...ref, logs: site.spentBudgetLogs ?? ref.logs });
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('expired wait: the short caller gets the parity error, the joiner the real answer, one request', async () => {
    const ref = await reference();
    const dateBase = Date.now();
    const perfBase = performance.now();
    const service = site.make();
    const logs = spyLogs();

    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockImplementation(() => perfBase + (Date.now() - dateBase));

    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    mockGet.mockImplementation(async () => {
      await gate;
      return { data: site.body, status: 200 };
    });

    const outcomes: Array<{ short?: unknown; shortErr?: unknown; long?: unknown }> = [{}];
    const out = outcomes[0]!;
    const shortCall = runWithToolBudget(1_000, () => site.call(service), clock).then(
      v => {
        out.short = v;
      },
      (e: unknown) => {
        out.shortErr = e;
      }
    );
    const longCall = runWithToolBudget(55_000, () => site.call(service), clock).then(
      v => {
        out.long = v;
      },
      (e: unknown) => {
        out.long = e;
      }
    );

    await vi.advanceTimersByTimeAsync(1_100);
    await shortCall;
    expect(out.shortErr).toBeDefined();
    const shortSnap = snapshot(out.shortErr, []);
    expect(shortSnap).toEqual({ ...ref, logs: [] });
    // The spent-budget answer's own warn and error lines (none for the normals site: its pull logs its failure).
    expect(logs.calls()).toEqual(site.spentBudgetLogs ?? ref.logs);

    release();
    await vi.advanceTimersByTimeAsync(10);
    await longCall;
    expect(out.long).not.toBeInstanceOf(Error);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
