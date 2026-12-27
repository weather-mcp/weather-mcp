/**
 * Unit tests for `SmhiHydroService` (`src/services/smhiHydro.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened. The body is cut from SMHI's file as
 * recorded on 2026-12-27. The clock is fake for `Date` only, so the service and its cache move together (G306).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return {
    mockGet,
    mockCreate: vi.fn((config: unknown) => ({
      config,
      get: (...args: unknown[]) => mockGet(...args)
    }))
  };
});

vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { SmhiHydroService } from '../../src/services/smhiHydro.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { parseSmhiFlow } from '../../src/utils/smhiFlow.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const NOW = Date.parse('2026-12-27T17:45:00Z');
const BODY: unknown = JSON.parse(readFileSync(new URL('../fixtures/smhi-flow/latest-hour-cut.json', import.meta.url), 'utf8'));
const URL_SENT =
  'https://opendata-download-hydroobs.smhi.se/api/version/latest/parameter/2/station-set/all/period/latest-hour/data.json';
const TIMED_OUT = 'SMHI river flow request timed out';
const SKIPPED = 'SMHI river flow request skipped: the source is resting';

const ok = (data: unknown) => Promise.resolve({ data, status: 200 });
const axiosErr = (props: { code?: string; message?: string; status?: number }) =>
  Object.assign(new Error(props.message ?? `boom ${URL_SENT} TORSEBRO 56.1109 HELGE`), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
const down = () => Promise.reject(axiosErr({ code: 'ECONNABORTED' }));
const text = (call: Promise<unknown>): Promise<string> => call.then(() => 'an answer', (e: Error) => e.message);

describe('SmhiHydroService', () => {
  let warn: MockInstance;
  let info: MockInstance;
  let error: MockInstance;
  let debug: MockInstance;
  let set: MockInstance;
  const savedEnabled = CacheConfig.enabled;
  const enable = (on: boolean): void => {
    (CacheConfig as { enabled: boolean }).enabled = on;
  };

  beforeEach(() => {
    mockGet.mockReset();
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    debug = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    set = vi.spyOn(Cache.prototype, 'set');
    enable(true);
  });

  afterEach(() => {
    enable(savedEnabled);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('builds one client: 1 MiB, 6 s, no redirect', () => {
    mockCreate.mockClear();
    new SmhiHydroService();
    const configs = mockCreate.mock.calls.map(call => call[0] as Record<string, unknown>);
    expect(configs.map(c => [c.maxContentLength, c.maxBodyLength, c.maxRedirects, c.timeout])).toEqual([
      [1_048_576, 1_048_576, 0, 6_000]
    ]);
  });

  it('asks for the national file by a fixed address, and keeps the parsed facts under one key for 10 minutes', async () => {
    mockGet.mockImplementation(() => ok(BODY));
    const service = new SmhiHydroService();
    const first = await service.getLatestFlow();
    expect(first).toEqual(parseSmhiFlow(BODY));
    expect(mockGet.mock.calls).toEqual([[URL_SENT, { params: {} }]]);
    expect(set.mock.calls).toEqual([['smhi-hydro:flow', first, 600_000]]);
    // Raw facts only: no age, no choice.
    expect(Object.keys(first[0]!).sort()).toEqual(
      ['basin', 'basinKm2', 'id', 'latitude', 'longitude', 'name', 'rows', 'timeUnreadable']
    );

    vi.setSystemTime(NOW + 599_999);
    expect(await service.getLatestFlow()).toBe(first);
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + 600_001);
    await service.getLatestFlow();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => Promise<unknown>, string, number | undefined, string | undefined]>([
    ['429', () => Promise.reject(axiosErr({ status: 429 })), 'SMHI river flow returned status 429', 429, undefined],
    ['500', () => Promise.reject(axiosErr({ status: 500 })), 'SMHI river flow returned status 500', 500, undefined],
    ['a timeout', down, TIMED_OUT, undefined, 'ECONNABORTED'],
    ['oversize', () => Promise.reject(axiosErr({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1 exceeded' })), 'SMHI river flow response too large', undefined, 'ERR_BAD_RESPONSE'],
    ['refused', () => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })), 'Unable to connect to the SMHI river flow service', undefined, 'ECONNREFUSED'],
    ['unknown', () => Promise.reject(axiosErr({ code: 'EWHATEVER' })), 'Unknown error occurred while contacting the SMHI river flow service', undefined, 'EWHATEVER'],
    ['an empty body', () => ok(''), 'SMHI returned an unusable river flow response', 200, 'UNUSABLE_BODY'],
    ['no stations', () => ok({ ...(BODY as object), station: [] }), 'SMHI returned an unusable river flow response', 200, 'UNUSABLE_BODY']
  ])('%s: fixed text, one warn, nothing cached, asked again next time', async (_name, answer, message, status, code) => {
    mockGet.mockImplementation(answer);
    const service = new SmhiHydroService();
    const thrown = await service.getLatestFlow().catch((e: unknown) => e);
    expect((thrown as Error).message).toBe(message);
    expect(wasLogged(thrown)).toBe(true);
    expect(warn.mock.calls).toEqual([
      ['SMHI river flow request failed', { service: 'SmhiHydro', operation: 'getLatestFlow', status, code }]
    ]);
    expect(set).not.toHaveBeenCalled();
    expect(mockGet).toHaveBeenCalledTimes(1);

    mockGet.mockImplementation(() => ok(BODY));
    await service.getLatestFlow();
    expect(mockGet).toHaveBeenCalledTimes(2);
    // No address, host, coordinate, station or basin in a message or a log line.
    const logs = [warn, info, error, debug].map(spy => spy.mock.calls);
    const said = JSON.stringify([(thrown as Error).message, logs]).toLowerCase();
    for (const needle of ['http', 'smhi.se', '56.1', '14.1', 'torsebro', 'helge']) {
      expect(said).not.toContain(needle);
    }
  });

  it('two calls at once send one request', async () => {
    let release: (v: unknown) => void = () => undefined;
    mockGet.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const service = new SmhiHydroService();
    const both = Promise.all([service.getLatestFlow(), service.getLatestFlow()]);
    release({ data: BODY, status: 200 });
    const [a, b] = await both;
    expect(a).toBe(b);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('CACHE_ENABLED=false keeps nothing and reads nothing that is held (G169)', async () => {
    mockGet.mockImplementation(() => ok(BODY));
    const service = new SmhiHydroService();
    await service.getLatestFlow();
    set.mockClear();
    enable(false);
    await service.getLatestFlow();
    await service.getLatestFlow();
    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(set).not.toHaveBeenCalled();
  });

  it('a spent tool budget is the timeout text, with no request (G249)', async () => {
    const thrown = await runWithToolBudget(0, () => new SmhiHydroService().getLatestFlow()).catch((e: unknown) => e);
    expect((thrown as Error).message).toBe(TIMED_OUT);
    expect(wasLogged(thrown)).toBe(true);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('three failures in a row rest the source for 60 s; then one request asks again', async () => {
    let clock = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    mockGet.mockImplementation(down);
    const service = new SmhiHydroService();
    for (let i = 0; i < 3; i++) expect(await text(service.getLatestFlow())).toBe(TIMED_OUT);
    const skipped = await service.getLatestFlow().catch((e: unknown) => e);
    expect((skipped as Error).message).toBe(SKIPPED);
    expect(wasLogged(skipped)).toBe(true);
    expect(mockGet).toHaveBeenCalledTimes(3);
    // Three failures and the one line about the rest.
    expect(warn).toHaveBeenCalledTimes(4);

    mockGet.mockImplementation(() => ok(BODY));
    clock += 59_999;
    expect(await text(service.getLatestFlow())).toBe(SKIPPED);
    clock += 1;
    expect(await text(service.getLatestFlow())).toBe('an answer');
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it('a kept file is given while the source rests', async () => {
    mockGet.mockImplementation(() => ok(BODY));
    const service = new SmhiHydroService();
    const kept = await service.getLatestFlow();
    // One national key: the source can only be asked again beside a kept file while the cache is off.
    enable(false);
    mockGet.mockImplementation(down);
    for (let i = 0; i < 3; i++) await text(service.getLatestFlow());
    expect(await text(service.getLatestFlow())).toBe(SKIPPED);
    enable(true);
    expect(await service.getLatestFlow()).toBe(kept);
    expect(mockGet).toHaveBeenCalledTimes(4);
  });
});
