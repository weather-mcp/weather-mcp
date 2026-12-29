/**
 * What fourteen section reads answer when the tool call has no time left (T5 of
 * .devdocs/plan-untested-paths-impl.md; D7 of the design, G249). Each passes its own out-of-time
 * callback to `sharedPull`.
 *
 * Parity, as in `shared-pull-sites-caller-logged.test.ts` case (1): a caller whose budget is spent
 * gets exactly what the site gives when its request times out (class, text, logged mark, logger
 * calls), with no request. The text, the log and the mark are also written as literals, so a wrong
 * pair cannot agree with itself.
 *
 * Expired wait, for the sites with a `reply`: a caller whose budget ends while the request is in
 * flight gets that same answer, and a caller with time left gets the rows of the one request.
 *
 * The CPC outlook has no parity row: on a real timeout it answers with four failed layers, and with
 * the budget spent it rejects. PEGELONLINE uses the shared reader, and its row is in
 * `pegelonline-reader-lock.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockPost } = vi.hoisted(() => ({ mockGet: vi.fn(), mockPost: vi.fn() }));

// ACIS maps its errors in a response interceptor, so a rejection goes through the one registered.
vi.mock('axios', () => ({
  default: {
    create: () => {
      let rejected: ((error: unknown) => unknown) | undefined;
      const through =
        (send: (...args: unknown[]) => unknown) =>
        async (...args: unknown[]) => {
          try {
            return await send(...args);
          } catch (error) {
            if (rejected !== undefined) return rejected(error);
            throw error;
          }
        };
      return {
        get: through(mockGet),
        post: through(mockPost),
        interceptors: {
          response: {
            use: (_ok: unknown, bad: (error: unknown) => unknown) => {
              rejected = bad;
            }
          }
        }
      };
    }
  }
}));

import { ImosService } from '../../src/services/imos.js';
import { EffisService } from '../../src/services/effis.js';
import { EcccAqhiService } from '../../src/services/ecccAqhi.js';
import { EcccHydrometricService } from '../../src/services/ecccHydrometric.js';
import { FoenRiversService } from '../../src/services/foenRivers.js';
import { AcisService } from '../../src/services/acis.js';
import { CpcOutlookService } from '../../src/services/cpcOutlook.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

/** A `call` makes its own service, unless it is given one to share. */
interface Site {
  name: string;
  call: () => Promise<unknown>;
  shared?: () => () => Promise<unknown>;
  /** The live capture that the shared request answers with. */
  reply?: string;
  message: string;
  /** The one log call of the failure; absent where the site logs nothing. */
  log?: { level: 'warn' | 'error'; operation?: string };
  logged: boolean;
}

const AQHI = 'ECCC AQHI request timed out';
const HYDROMETRIC = 'ECCC hydrometric request timed out';
const ACIS = 'ACIS request timed out';

const SITES: Site[] = [
  {
    name: 'imos getRecentWaves',
    call: () => new ImosService().getRecentWaves(Date.UTC(2026, 11, 12, 12)),
    shared: () => {
      const service = new ImosService();
      return () => service.getRecentWaves(Date.UTC(2026, 11, 12, 12));
    },
    reply: 'imos/recent-waves.json',
    message: 'IMOS wave buoy request timed out',
    log: { level: 'warn', operation: 'getRecentWaves' },
    logged: true
  },
  {
    name: 'effis getFireDanger',
    call: () => new EffisService().getFireDanger(37.3891, -5.9845, '2026-12-12'),
    shared: () => {
      const service = new EffisService();
      return () => service.getFireDanger(37.3891, -5.9845, '2026-12-12');
    },
    reply: 'effis/seville.html',
    message: 'EFFIS request timed out',
    log: { level: 'warn', operation: 'getFireDanger' },
    logged: true
  },
  {
    name: 'ecccAqhi getStations',
    call: () => new EcccAqhiService().getStations(),
    shared: () => {
      const service = new EcccAqhiService();
      return () => service.getStations();
    },
    reply: 'eccc-aqhi-stations.json',
    message: AQHI,
    log: { level: 'warn', operation: 'getStations' },
    logged: true
  },
  {
    name: 'ecccAqhi getLatestObservation',
    call: () => new EcccAqhiService().getLatestObservation('FAFFD'),
    shared: () => {
      const service = new EcccAqhiService();
      return () => service.getLatestObservation('FAFFD');
    },
    reply: 'eccc-aqhi-observation-FAFFD.json',
    message: AQHI,
    log: { level: 'warn', operation: 'getLatestObservation' },
    logged: true
  },
  {
    name: 'ecccAqhi getLatestPeriodForecast',
    call: () => new EcccAqhiService().getLatestPeriodForecast('FAFFD'),
    shared: () => {
      const service = new EcccAqhiService();
      return () => service.getLatestPeriodForecast('FAFFD');
    },
    reply: 'eccc-aqhi-forecast-FAFFD.json',
    message: AQHI,
    log: { level: 'warn', operation: 'getLatestPeriodForecast' },
    logged: true
  },
  // The hydrometric service logs at `error` and does not mark its error as logged, unlike its
  // siblings. These two rows record what it does today.
  {
    name: 'ecccHydrometric getStations',
    call: () => new EcccHydrometricService().getStations(),
    shared: () => {
      const service = new EcccHydrometricService();
      return () => service.getStations();
    },
    reply: 'eccc-stations-toronto.json',
    message: HYDROMETRIC,
    log: { level: 'error', operation: 'getStations' },
    logged: false
  },
  {
    name: 'ecccHydrometric getLatestReadings',
    call: () => new EcccHydrometricService().getLatestReadings(['02HC003']),
    shared: () => {
      const service = new EcccHydrometricService();
      return () => service.getLatestReadings(['02HC003']);
    },
    reply: 'eccc-realtime-02HC003.json',
    message: HYDROMETRIC,
    log: { level: 'error', operation: 'getLatestReadings' },
    logged: false
  },
  {
    name: 'acis findNormalsStations',
    call: () => new AcisService().findNormalsStations(37.3891, -5.9845),
    message: ACIS,
    logged: false
  },
  {
    name: 'acis findObservedStations',
    call: () => new AcisService().findObservedStations(37.3891, -5.9845, '2026-12-01', '2026-12-05'),
    message: ACIS,
    logged: false
  },
  {
    name: 'acis getNormalsTable',
    call: () => new AcisService().getNormalsTable('USW00023174'),
    message: ACIS,
    logged: false
  },
  {
    name: 'acis getObservedDays',
    call: () => new AcisService().getObservedDays('USW00023174', '2026-12-01', '2026-12-05'),
    message: ACIS,
    logged: false
  },
  // A POST: its caller whose budget ends in flight is in `foen-rivers-service.test.ts`.
  {
    name: 'foenRivers getStations',
    call: () => new FoenRiversService().getStations(),
    message: 'Swiss river station list request timed out',
    log: { level: 'warn', operation: 'getStations' },
    logged: true
  },
  {
    name: 'foenRivers getReadings',
    call: () => new FoenRiversService().getReadings(['2135']),
    message: 'Swiss river readings request timed out',
    log: { level: 'warn', operation: 'getReadings' },
    logged: true
  }
];

function replyOf(file: string): { data: unknown; status: number } {
  const text = readFileSync(new URL(`../fixtures/${file}`, import.meta.url), 'utf8');
  return { data: file.endsWith('.json') ? JSON.parse(text) : text, status: 200 };
}

function timeoutRejection(): Error {
  return Object.assign(new Error('timeout of 30000ms exceeded'), {
    code: 'ECONNABORTED',
    isAxiosError: true
  });
}

interface Outcome {
  ctor: unknown;
  message: string;
  logged: boolean;
  warn: unknown[][];
  error: unknown[][];
}

async function captureFailure(run: () => Promise<unknown>): Promise<Outcome> {
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
  const caught = await run().then(
    () => undefined,
    (e: unknown) => e
  );
  expect(caught).toBeInstanceOf(Error);
  const err = caught as Error;
  return {
    ctor: err.constructor,
    message: err.message,
    logged: wasLogged(err),
    warn: vi.mocked(logger.warn).mock.calls.map(c => [...c]),
    error: vi.mocked(logger.error).mock.calls.map(c => [...c])
  };
}

const requests = (): number => mockGet.mock.calls.length + mockPost.mock.calls.length;

/** The fields of a log call are its last argument: `warn(text, fields)`, `error(text, undefined, fields)`. */
const fieldsOf = (call: unknown[]): unknown => call[call.length - 1];

beforeEach(() => {
  mockGet.mockReset().mockRejectedValue(timeoutRejection());
  mockPost.mockReset().mockRejectedValue(timeoutRejection());
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(SITES)('$name', site => {
  it('answers a spent budget as it answers a request timeout, with no request', async () => {
    const reference = await captureFailure(site.call);
    expect(requests()).toBe(1);

    mockGet.mockClear();
    mockPost.mockClear();
    const subject = await captureFailure(() => runWithToolBudget(0, site.call));

    expect(requests()).toBe(0);
    expect(subject).toEqual(reference);
    expect(subject.message).toBe(site.message);
    expect(subject.logged).toBe(site.logged);
    expect(subject.warn).toHaveLength(site.log?.level === 'warn' ? 1 : 0);
    expect(subject.error).toHaveLength(site.log?.level === 'error' ? 1 : 0);
    if (site.log !== undefined) {
      expect(fieldsOf(subject[site.log.level][0])).toMatchObject({
        operation: site.log.operation,
        code: 'ECONNABORTED'
      });
    }
  });
});

const SHARED = SITES.flatMap(({ name, message, shared, reply }) =>
  shared !== undefined && reply !== undefined ? [{ name, message, shared, reply }] : []
);

describe.each(SHARED)('$name, a budget that ends in flight', ({ message, shared, reply }) => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives that caller the timeout answer, and the other caller the rows', async () => {
    const reference = await captureFailure(shared());
    mockGet.mockReset().mockResolvedValue(replyOf(reply));
    const expected = await shared()();

    let release: (value: unknown) => void = () => undefined;
    mockGet.mockReset().mockReturnValue(new Promise(resolve => { release = resolve; }));
    const call = shared(); // before fake timers (G133)
    vi.useFakeTimers();
    const clock = { now: () => Date.now() };

    let secondSettled = false;
    let second: Promise<unknown> = Promise.resolve();
    const subject = await captureFailure(async () => {
      const first = runWithToolBudget(1_000, call, clock);
      first.catch(() => undefined);
      second = runWithToolBudget(55_000, call, clock);
      second.then(() => { secondSettled = true; }, () => { secondSettled = true; });
      let firstSettled = false;
      first.then(() => { firstSettled = true; }, () => { firstSettled = true; });
      await vi.advanceTimersByTimeAsync(1_000);
      if (!firstSettled) return 'still waiting';
      return first;
    });
    expect(subject).toEqual(reference);
    expect(subject.message).toBe(message);
    expect(secondSettled).toBe(false);

    release(replyOf(reply));
    await expect(second).resolves.toEqual(expected);
    expect(requests()).toBe(1);
  });
});

describe('cpcOutlook getOutlook', () => {
  it('rejects a spent budget once, logged, with no request', async () => {
    const subject = await captureFailure(() =>
      runWithToolBudget(0, () => new CpcOutlookService().getOutlook(37.3891, -5.9845))
    );

    expect(requests()).toBe(0);
    expect(subject.message).toBe('CPC outlook request timed out');
    expect(subject.logged).toBe(true);
    expect(subject.error).toHaveLength(0);
    expect(subject.warn).toHaveLength(1);
    expect(fieldsOf(subject.warn[0])).toMatchObject({ service: 'CPC', code: 'ECONNABORTED' });
  });
});
