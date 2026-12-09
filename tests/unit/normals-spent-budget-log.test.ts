import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

/**
 * A normals caller that stops waiting writes one info line and no error line; the pull that runs on
 * writes its own failure once. The real client runs through a gated adapter; lines are counted by
 * exact message (G62). Real timers with a short caller budget (no fake clock, so no G133/G155 trap).
 */

const LAT = 40.71234;
const LON = -74.00567;
const INFO = "Climate normals caller's time budget ran out before the table was ready";
const FAILED = 'Failed to compute climate normals table';

const BODY = {
  latitude: 40.7,
  longitude: -74,
  elevation: 10,
  timezone: 'UTC',
  timezone_abbreviation: 'UTC',
  generationtime_ms: 0.5,
  utc_offset_seconds: 0,
  daily: { time: [], temperature_2m_max: [], temperature_2m_min: [], precipitation_sum: [] }
};

type Client = { defaults: { adapter?: unknown } };

function gated(service: OpenMeteoService, outcome: { status: number; data?: unknown }) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const calls: InternalAxiosRequestConfig[] = [];
  (service as unknown as { client: Client }).client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    calls.push(config);
    await gate;
    const response: AxiosResponse = {
      data: outcome.data ?? {},
      status: outcome.status,
      statusText: String(outcome.status),
      headers: {},
      config
    };
    if (outcome.status >= 200 && outcome.status < 300) return response;
    throw new AxiosError(`Request failed with status code ${outcome.status}`, AxiosError.ERR_BAD_RESPONSE, config, {}, response);
  };
  return { release, calls };
}

describe('normals spent-budget log', () => {
  const originalEnabled = CacheConfig.enabled;
  let service: OpenMeteoService;
  let info: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  const count = (spy: ReturnType<typeof vi.spyOn>, msg: string): number =>
    spy.mock.calls.filter((c: unknown[]) => c[0] === msg).length;
  const tick = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
  const run = (): Promise<unknown> => service.getClimateNormals(LAT, LON, 1, 15);

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    service = new OpenMeteoService();
    info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
  });

  it('spent at entry: one info line with 2 dp coordinates, no error line, no request', async () => {
    const { calls } = gated(service, { status: 200, data: BODY });
    await expect(runWithToolBudget(0, run)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(count(info, INFO)).toBe(1);
    const line = info.mock.calls.find((c: unknown[]) => c[0] === INFO)!;
    expect(line[1]).toEqual({ lat: 40.71, lon: -74.01 });
    expect(count(error, FAILED)).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('wait expires, then the pull fails: one info line, then one Failed line', async () => {
    const { release, calls } = gated(service, { status: 503 });
    await expect(runWithToolBudget(50, run)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(calls).toHaveLength(1);
    expect(count(info, INFO)).toBe(1);
    expect(count(error, FAILED)).toBe(0);
    release();
    await tick(50);
    expect(count(error, FAILED)).toBe(1);
    expect(count(info, INFO)).toBe(1);
  });

  it('wait expires, then the pull succeeds: one info line, no error line', async () => {
    const { release, calls } = gated(service, { status: 200, data: BODY });
    await expect(runWithToolBudget(50, run)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(count(info, INFO)).toBe(1);
    release();
    await tick(50);
    expect(calls).toHaveLength(1);
    expect(count(info, 'Climate normals table computed successfully')).toBe(1);
    expect(count(error, FAILED)).toBe(0);
    expect(count(info, INFO)).toBe(1);
  });

  it('the info line carries no coordinate finer than 2 dp and no error text', async () => {
    gated(service, { status: 200, data: BODY });
    await runWithToolBudget(0, run).catch(() => undefined);
    const line = info.mock.calls.find((c: unknown[]) => c[0] === INFO)!;
    const meta = line[1] as Record<string, unknown>;
    expect(Object.keys(meta).sort()).toEqual(['lat', 'lon']);
    for (const v of Object.values(meta)) {
      expect(String(v)).toMatch(/^-?\d+(\.\d{1,2})?$/);
    }
  });
});
