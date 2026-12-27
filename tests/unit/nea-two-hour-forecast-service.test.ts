/**
 * Unit tests for `NeaTwoHourForecastService` (`src/services/neaTwoHourForecast.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened. The body is the recorded v1 answer. The
 * clock is fake for `Date` only, so the service and its cache move together (G306).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return {
    mockGet,
    mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]) => mockGet(...args) }))
  };
});

vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { NeaSingaporeService } from '../../src/services/neaSingapore.js';
import { NeaTwoHourForecastService } from '../../src/services/neaTwoHourForecast.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const NOW = Date.parse('2026-12-27T15:50:00Z');
const URL_V1 = 'https://api.data.gov.sg/v1/environment/2-hour-weather-forecast';
const capture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/nea-singapore/${name}.json`, import.meta.url), 'utf8'));
const BODY = capture('two-hour-forecast') as { area_metadata: Array<{ name: unknown }> };

const ok = (data: unknown, status = 200) => Promise.resolve({ data, status });
const axiosErr = (props: { code?: string; message?: string; status?: number }) =>
  Object.assign(new Error(props.message ?? `boom ${URL_V1} Bedok`), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
const textOf = (call: Promise<unknown>): Promise<string> => call.then(() => 'an answer', (e: Error) => e.message);

describe('NeaTwoHourForecastService', () => {
  let warn: MockInstance;
  let error: MockInstance;
  let set: MockInstance;
  const savedEnabled = CacheConfig.enabled;
  const enable = (on: boolean): void => {
    (CacheConfig as { enabled: boolean }).enabled = on;
  };

  beforeEach(() => {
    mockGet.mockReset();
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    set = vi.spyOn(Cache.prototype, 'set');
    enable(true);
  });

  afterEach(() => {
    enable(savedEnabled);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('builds one client: 64 KiB both ways, no redirect, 20 s', () => {
    mockCreate.mockClear();
    new NeaTwoHourForecastService();
    const configs = mockCreate.mock.calls.map((call) => call[0] as Record<string, unknown>);
    expect(configs.map((c) => [c.maxContentLength, c.maxBodyLength, c.maxRedirects, c.timeout])).toEqual([
      [65_536, 65_536, 0, 20_000]
    ]);
  });

  it('asks the v1 address with no parameter, and keeps the file 5 minutes under one literal key', async () => {
    mockGet.mockImplementation(() => ok(BODY));
    const service = new NeaTwoHourForecastService();
    const first = await service.getForecast();
    expect(first.areas).toHaveLength(47);
    expect(await service.getForecast()).toBe(first);
    expect(mockGet.mock.calls).toEqual([[URL_V1, { params: {} }]]);
    expect(set.mock.calls).toEqual([['nea-two-hour:forecast', first, 300_000]]);

    vi.setSystemTime(NOW + 300_001);
    await service.getForecast();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  const damaged = {
    ...BODY,
    area_metadata: BODY.area_metadata.map((area) => (area.name === 'Bedok' ? { ...area, name: null } : area))
  };
  it.each<[string, () => Promise<unknown>, string, number | undefined, string | undefined]>([
    ['429', () => Promise.reject(axiosErr({ status: 429 })), 'NEA two-hour forecast rate limit exceeded', 429, undefined],
    ['503', () => Promise.reject(axiosErr({ status: 503 })), 'NEA two-hour forecast server error (status 503)', 503, undefined],
    ['404', () => Promise.reject(axiosErr({ status: 404 })), 'NEA two-hour forecast returned status 404', 404, undefined],
    ['a timeout', () => Promise.reject(axiosErr({ code: 'ECONNABORTED' })), 'NEA two-hour forecast request timed out', undefined, 'ECONNABORTED'],
    ['oversize', () => Promise.reject(axiosErr({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1 exceeded' })), 'NEA two-hour forecast response too large', undefined, 'ERR_BAD_RESPONSE'],
    ['refused', () => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })), 'Unable to connect to the NEA two-hour forecast service', undefined, 'ECONNREFUSED'],
    ['unknown', () => Promise.reject(axiosErr({ code: 'EWHATEVER' })), 'Unknown error occurred while contacting the NEA two-hour forecast service', undefined, 'EWHATEVER'],
    ['an empty body', () => ok(''), 'NEA two-hour forecast returned an unusable response', 200, 'UNUSABLE_BODY'],
    ['an empty object', () => ok({}), 'NEA two-hour forecast returned an unusable response', 200, 'UNUSABLE_BODY'],
    ['one damaged area', () => ok(damaged), 'NEA two-hour forecast returned an unusable response', 200, 'UNUSABLE_BODY']
  ])('%s: one request, fixed text, one warning, nothing cached, asked again next time', async (_name, answer, text, status, code) => {
    mockGet.mockImplementation(answer);
    const service = new NeaTwoHourForecastService();
    const thrown = await service.getForecast().catch((e: unknown) => e);
    expect((thrown as Error).message).toBe(text);
    expect(wasLogged(thrown)).toBe(true);
    expect(warn.mock.calls).toEqual([
      ['NEA two-hour forecast request failed', { service: 'NeaTwoHour', operation: 'getForecast', status, code }]
    ]);
    expect(set).not.toHaveBeenCalled();
    expect(mockGet).toHaveBeenCalledTimes(1);
    const said = JSON.stringify([(thrown as Error).message, warn.mock.calls, error.mock.calls]);
    for (const needle of ['http', 'data.gov', 'Bedok']) expect(said).not.toContain(needle);

    mockGet.mockImplementation(() => ok(BODY));
    await service.getForecast();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('two calls at once send one request', async () => {
    let release: (v: unknown) => void = () => undefined;
    mockGet.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    const service = new NeaTwoHourForecastService();
    const both = Promise.all([service.getForecast(), service.getForecast()]);
    release({ data: BODY, status: 200 });
    const [a, b] = await both;
    expect(a).toBe(b);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('CACHE_ENABLED=false keeps nothing and reads nothing that is held (G169)', async () => {
    mockGet.mockImplementation(() => ok(BODY));
    const service = new NeaTwoHourForecastService();
    await service.getForecast();
    set.mockClear();
    enable(false);
    await service.getForecast();
    await service.getForecast();
    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(set).not.toHaveBeenCalled();
  });

  it('a spent tool budget is the timeout text, with no request (G249)', async () => {
    const thrown = await runWithToolBudget(0, () => new NeaTwoHourForecastService().getForecast()).catch((e: unknown) => e);
    expect((thrown as Error).message).toBe('NEA two-hour forecast request timed out');
    expect(wasLogged(thrown)).toBe(true);
    expect(mockGet).not.toHaveBeenCalled();
  });

  describe('the breaker is its own', () => {
    let clock: number;
    beforeEach(() => {
      clock = 1_000;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
    });

    it('three failures in a row, a 429 among them, rest this file and none of the measured ones', async () => {
      const service = new NeaTwoHourForecastService();
      const measured = new NeaSingaporeService();
      for (const failure of [{ status: 503 }, { status: 429 }, { code: 'ECONNABORTED' }]) {
        mockGet.mockImplementationOnce(() => Promise.reject(axiosErr(failure)));
        await textOf(service.getForecast());
      }
      const skipped = await service.getForecast().catch((e: unknown) => e);
      expect((skipped as Error).message).toBe('NEA two-hour forecast request skipped: the source is resting');
      expect(wasLogged(skipped)).toBe(true);
      expect(mockGet).toHaveBeenCalledTimes(3);

      const files: Record<string, unknown> = {
        weather: capture('wbgt'), rainfall: capture('rainfall'),
        'air-temperature': capture('temperature'), 'relative-humidity': capture('humidity')
      };
      mockGet.mockImplementation((url: string) => ok(files[url.slice(url.lastIndexOf('/') + 1)] ?? BODY));
      await Promise.all([measured.getWbgt(), measured.getRainfall(), measured.getTemperature(), measured.getHumidity()]);
      expect(mockGet).toHaveBeenCalledTimes(7);

      clock += 59_999;
      expect(await textOf(service.getForecast())).toContain('resting');
      clock += 1;
      expect(await textOf(service.getForecast())).toBe('an answer');
      expect(mockGet).toHaveBeenCalledTimes(8);
    });

    it('404s do not open it', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ status: 404 })));
      const service = new NeaTwoHourForecastService();
      for (let i = 0; i < 4; i++) expect(await textOf(service.getForecast())).toBe('NEA two-hour forecast returned status 404');
      expect(mockGet).toHaveBeenCalledTimes(4);
    });
  });
});
