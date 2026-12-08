import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';

/**
 * The climate-trend archive request may wait for the remaining tool budget (archive-pulls T2).
 * The adapter records the merged config before the deadline seam's clamp; the `get` spy records the
 * per-request config object. No fake timers in the config tests (G201): the budget uses the real clock.
 */

type Client = {
  defaults: { adapter?: unknown; timeout?: number };
  get: (url: string, config?: Record<string, unknown>) => Promise<unknown>;
};

function client(service: OpenMeteoService): Client {
  return (service as unknown as { client: Client }).client;
}

function record(service: OpenMeteoService): {
  adapterConfigs: InternalAxiosRequestConfig[];
  getConfigs: Record<string, unknown>[];
} {
  const adapterConfigs: InternalAxiosRequestConfig[] = [];
  const getConfigs: Record<string, unknown>[] = [];
  const c = client(service);
  c.defaults.adapter = (config: InternalAxiosRequestConfig) => {
    adapterConfigs.push(config);
    const response: AxiosResponse = { data: {}, status: 200, statusText: 'OK', headers: {}, config };
    return Promise.resolve(response);
  };
  const original = c.get.bind(c);
  vi.spyOn(c, 'get').mockImplementation((url: string, config?: Record<string, unknown>) => {
    getConfigs.push(config ?? {});
    return original(url, config);
  });
  return { adapterConfigs, getConfigs };
}

const LAT = 40.7128;
const LON = -74.006;
const LAST_YEAR = 2025;

async function trend(service: OpenMeteoService): Promise<void> {
  await service.getClimateTrendTable(LAT, LON, LAST_YEAR).catch(() => undefined);
}

describe('climate-trend archive request timeout', () => {
  const originalEnabled = CacheConfig.enabled;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('inside a 55 s budget the request carries a timeout above the client timeout, within the budget', async () => {
    const service = new OpenMeteoService({ timeout: 30_000 });
    const { adapterConfigs, getConfigs } = record(service);
    await runWithToolBudget(55_000, () => trend(service));
    expect(adapterConfigs).toHaveLength(1);
    const t = adapterConfigs[0].timeout as number;
    expect(t).toBeGreaterThan(30_000);
    expect(t).toBeLessThanOrEqual(55_000);
    expect(Object.keys(getConfigs[0]).sort()).toEqual(['params', 'timeout']);
  });

  it('outside a budget the request carries no timeout key and the client timeout', async () => {
    const service = new OpenMeteoService({ timeout: 30_000 });
    const { adapterConfigs, getConfigs } = record(service);
    await trend(service);
    expect(Object.keys(getConfigs[0])).toEqual(['params']);
    expect(adapterConfigs[0].timeout).toBe(30_000);
  });

  it('with a remainder not above the client timeout the request carries no timeout key', async () => {
    const service = new OpenMeteoService({ timeout: 30_000 });
    const { getConfigs } = record(service);
    await runWithToolBudget(20_000, () => trend(service));
    expect(Object.keys(getConfigs[0])).toEqual(['params']);
  });

  it('normals inside a 55 s budget keep the client timeout', async () => {
    const service = new OpenMeteoService({ timeout: 30_000 });
    const { getConfigs } = record(service);
    await runWithToolBudget(55_000, () => service.getClimateNormals(LAT, LON, 1, 15).catch(() => undefined));
    expect(getConfigs.length).toBeGreaterThan(0);
    for (const c of getConfigs) expect(Object.keys(c)).toEqual(['params']);
  });

  it('getHistoricalWeather inside a 55 s budget keeps the client timeout', async () => {
    const service = new OpenMeteoService({ timeout: 30_000 });
    const { getConfigs } = record(service);
    await runWithToolBudget(55_000, () =>
      service.getHistoricalWeather(LAT, LON, '2020-01-01', '2020-01-02').catch(() => undefined)
    );
    expect(getConfigs.length).toBeGreaterThan(0);
    for (const c of getConfigs) expect(Object.keys(c)).toEqual(['params']);
  });

  it('a service built with a 60 s client timeout compares against it: no timeout key in a 55 s budget', async () => {
    const service = new OpenMeteoService({ timeout: 60_000 });
    const { getConfigs } = record(service);
    await runWithToolBudget(55_000, () => trend(service));
    expect(Object.keys(getConfigs[0])).toEqual(['params']);
  });

  it('a late joiner whose budget runs out adds no log line: one Failed to fetch line in total (codex-R2)', async () => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    const service = new OpenMeteoService({ timeout: 30_000 });
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const getSpy = vi.spyOn(client(service), 'get').mockImplementation(
      () =>
        new Promise((_, reject) => {
          setTimeout(() => reject(new ServiceUnavailableError('OpenMeteo', 'archive unavailable')), 8_000);
        })
    );
    vi.useFakeTimers();
    const base = Date.now();
    const now = (): number => Date.now() - base;
    // Leader: a full budget. Joiner: ~5 s of budget left, so it gives up before the pull answers.
    const leader = runWithToolBudget(55_000, () => service.getClimateTrendTable(LAT, LON, LAST_YEAR), { now }).then(
      () => undefined,
      (e: unknown) => e
    );
    const joiner = runWithToolBudget(5_000, () => service.getClimateTrendTable(LAT, LON, LAST_YEAR), { now }).then(
      () => undefined,
      (e: unknown) => e
    );
    // At ~6 s the joiner's 5 s budget is spent; the leader's pull (503 at 8 s) is still pending.
    let leaderSettled = false;
    void leader.then(() => {
      leaderSettled = true;
    });
    await vi.advanceTimersByTimeAsync(6_000);
    const joinerError = await joiner;
    expect(leaderSettled).toBe(false);
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(joinerError).toBeInstanceOf(ServiceUnavailableError);
    expect((joinerError as ServiceUnavailableError).causeCode).toBe('ECONNABORTED');
    await vi.advanceTimersByTimeAsync(3_000);
    const leaderError = await leader;
    expect(leaderError).toBeInstanceOf(ServiceUnavailableError);
    expect((leaderError as ServiceUnavailableError).causeCode).toBeUndefined();
    const lines = errorSpy.mock.calls.filter(c => c[0] === 'Failed to fetch climate trend table');
    expect(lines).toHaveLength(1);
  });
});
