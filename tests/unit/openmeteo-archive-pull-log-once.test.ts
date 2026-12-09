import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

/**
 * Each archive pull writes one `Failed to …` line for an error the service did
 * not log itself, and none for one it did (`wasLogged`). The real client runs
 * through its adapter, so `handleError` marks for real (G45). Lines are counted
 * by exact message (G62).
 *
 * Normals row 1 retries a minute-limit 429 once; here the retry is skipped by
 * running the pull under a 5 s budget, which cannot fit the 2 s backoff plus the
 * 5 s attempt floor, so exactly one 429 warn is expected.
 */

type Client = { defaults: { adapter?: unknown } };
const client = (s: OpenMeteoService): Client => (s as unknown as { client: Client }).client;

type Step = { status: number; data?: unknown; code?: string };

function answerWith(service: OpenMeteoService, step: Step): InternalAxiosRequestConfig[] {
  const calls: InternalAxiosRequestConfig[] = [];
  client(service).defaults.adapter = (config: InternalAxiosRequestConfig) => {
    calls.push(config);
    if (step.code) {
      return Promise.reject(new AxiosError('connection reset', step.code, config));
    }
    const response: AxiosResponse = {
      data: step.data ?? {},
      status: step.status,
      statusText: String(step.status),
      headers: {},
      config,
    };
    const ok = config.validateStatus ? config.validateStatus(step.status) : step.status >= 200 && step.status < 300;
    if (ok) return Promise.resolve(response);
    return Promise.reject(
      new AxiosError(`Request failed with status code ${step.status}`, AxiosError.ERR_BAD_REQUEST, config, {}, response)
    );
  };
  return calls;
}

const LAT = 40.71;
const LON = -74.01;
const DAILY_BODY = { error: true, reason: 'Daily API request limit exceeded. Please try again tomorrow.' };

const PULLS = [
  {
    name: 'climate trend',
    failed: 'Failed to fetch climate trend table',
    // The spent-budget answer throws without logging: the pull may outlive the caller
    // and logs its own failure once (plan-review codex R2).
    spentBudgetLines: 0,
    run: (s: OpenMeteoService): Promise<unknown> => s.getClimateTrendTable(LAT, LON, 2025),
  },
  {
    name: 'normals',
    failed: 'Failed to compute climate normals table',
    // The spent-budget answer logs no error, only an info line: the pull may outlive the
    // caller and logs its own failure once.
    spentBudgetLines: 0,
    run: (s: OpenMeteoService): Promise<unknown> => s.getClimateNormals(LAT, LON, 1, 15),
  },
];

describe.each(PULLS)('archive pull log-once: $name', ({ name, failed, spentBudgetLines, run }) => {
  const originalEnabled = CacheConfig.enabled;
  let service: OpenMeteoService;
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    service = new OpenMeteoService();
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
  });

  const count = (spy: ReturnType<typeof vi.spyOn>, msg: string): number =>
    spy.mock.calls.filter((c: unknown[]) => c[0] === msg).length;

  it('429 with an empty body: the service warns, no Failed line', async () => {
    answerWith(service, { status: 429, data: '' });
    // Under a 5 s budget the normals retry is skipped, so one attempt and one warn.
    await runWithToolBudget(5_000, () => run(service)).catch(() => undefined);
    expect(count(warn, 'Rate limit exceeded')).toBe(1);
    expect(count(warn, 'Climate normals archive pull rate-limited, retrying once')).toBe(0);
    expect(count(error, failed)).toBe(0);
  });

  it('429 with the daily-limit body: one warn, no Failed line', async () => {
    answerWith(service, { status: 429, data: DAILY_BODY });
    await run(service).catch(() => undefined);
    expect(count(warn, 'Rate limit exceeded')).toBe(1);
    expect(count(error, failed)).toBe(0);
  });

  it('400 with an empty body: one Invalid request warn, no Failed line', async () => {
    answerWith(service, { status: 400, data: '' });
    await run(service).catch(() => undefined);
    expect(count(warn, 'Invalid request parameters')).toBe(1);
    expect(count(error, failed)).toBe(0);
  });

  it('503: exactly one Failed line', async () => {
    answerWith(service, { status: 503 });
    await run(service).catch(() => undefined);
    expect(count(error, failed)).toBe(1);
  });

  it('transport failure (ECONNRESET): exactly one Failed line', async () => {
    answerWith(service, { status: 0, code: 'ECONNRESET' });
    await run(service).catch(() => undefined);
    expect(count(error, failed)).toBe(1);
  });

  it(`spent budget (${name}): ${spentBudgetLines} Failed line(s)`, async () => {
    answerWith(service, { status: 200, data: {} });
    await runWithToolBudget(5, async () => {
      await new Promise(r => setTimeout(r, 20));
      return run(service);
    }).catch(() => undefined);
    expect(count(error, failed)).toBe(spentBudgetLines);
  });
});

describe('archive pull log-once: climate trend unparsable body', () => {
  const originalEnabled = CacheConfig.enabled;
  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
  });
  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
  });

  it('an unparsable 200 body writes one Failed line', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const service = new OpenMeteoService();
    answerWith(service, { status: 200, data: { nope: true } });
    await service.getClimateTrendTable(LAT, LON, 2025).catch(() => undefined);
    expect(error.mock.calls.filter(c => c[0] === 'Failed to fetch climate trend table')).toHaveLength(1);
  });
});
