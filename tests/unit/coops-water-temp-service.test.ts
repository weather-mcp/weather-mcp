import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({ get: (...args: unknown[]) => mockGet(...args) }))
  }
}));

import { CoopsService } from '../../src/services/coops.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/coops-water-temp/${name}`, import.meta.url), 'utf8'));
}
const EXPANDED = fixture('stations-expanded.json');
const PLAIN = fixture('stations-plain.json');
const VIRGINIA_KEY = fixture('latest-8723214.json');
const INDEX_SHAPE = 'CO-OPS station index was not in the expected shape';
const NO_DATA = { error: { message: 'No data was found. This product may not be offered at this station at the requested time.' } };

function axiosErr(code: string | undefined, opts: { status?: number; data?: unknown } = {}) {
  return Object.assign(new Error('https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?station=8723214 axios text'), {
    code,
    response: opts.status === undefined ? undefined : { status: opts.status, data: opts.data }
  });
}

function warnCalls(): unknown[][] {
  return (logger.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
}

const LOGGER_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

function allLoggerCalls(): unknown[][] {
  return LOGGER_LEVELS.flatMap((level) => (logger[level] as unknown as { mock: { calls: unknown[][] } }).mock.calls);
}

function lastCall(): [string, { params: Record<string, string> }] {
  return mockGet.mock.calls[mockGet.mock.calls.length - 1] as [string, { params: Record<string, string> }];
}

function rows(n: number): unknown {
  return {
    stations: Array.from({ length: n }, (_, i) => ({ id: `S${i}`, name: `Station ${i}`, lat: 10, lng: 10 }))
  };
}

beforeEach(() => {
  mockGet.mockReset();
  for (const level of LOGGER_LEVELS) vi.spyOn(logger, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('CoopsService.getWaterTempStations', () => {
  it('requests the expanded watertemp index with exactly two params', async () => {
    mockGet.mockResolvedValue({ status: 200, data: EXPANDED });
    await new CoopsService().getWaterTempStations();
    const [path, cfg] = lastCall();
    expect(path).toBe('/mdapi/prod/webapi/stations.json');
    expect(cfg.params).toEqual({ type: 'watertemp', expand: 'sensors' });
  });

  it('caches whole under coops:stations:watertemp and keeps the sensor state', async () => {
    mockGet.mockResolvedValue({ status: 200, data: EXPANDED });
    const keySpy = vi.spyOn(Cache, 'generateKey');
    const s = new CoopsService();
    const first = await s.getWaterTempStations();
    const second = await s.getWaterTempStations();
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(keySpy).toHaveBeenCalledWith('coops', 'stations', 'watertemp');
    const state = (idv: string) => second.stations.find((r) => r.id === idv)?.waterTempSensor;
    expect(state('8723214')).toBe('active');
    expect(state('9414290')).toBe('none');
    expect(state('9452534')).toBe('none');
    expect(second).toEqual(first);
  });

  it('does not cache a trimmed index and warns with securityEvent', async () => {
    mockGet.mockResolvedValue({ status: 200, data: rows(20001) });
    const s = new CoopsService();
    expect((await s.getWaterTempStations()).trimmed).toBe(true);
    await s.getWaterTempStations();
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(warnCalls().some((c) => c[0] === 'CO-OPS station index trimmed to the row cap' && (c[1] as { securityEvent?: boolean }).securityEvent === true)).toBe(true);
  });

  it('warns once for an all-unknown index and not for a mixed one', async () => {
    mockGet.mockResolvedValue({ status: 200, data: PLAIN });
    const s = new CoopsService();
    await s.getWaterTempStations();
    await s.getWaterTempStations();
    const msg = 'CO-OPS water-temperature index carries no sensor state; using it unfiltered';
    expect(warnCalls().filter((c) => c[0] === msg)).toHaveLength(1);
    expect(warnCalls().find((c) => c[0] === msg)?.[1]).toEqual({ service: 'CO-OPS' });

    warnCalls().length = 0;
    mockGet.mockResolvedValue({ status: 200, data: EXPANDED });
    await new CoopsService().getWaterTempStations();
    expect(warnCalls()).toHaveLength(0);
  });

  it('throws a fixed message for an unusable envelope and does not cache it', async () => {
    mockGet.mockResolvedValue({ status: 200, data: '' });
    const s = new CoopsService();
    await expect(s.getWaterTempStations()).rejects.toThrow(new Error(INDEX_SHAPE));
    await expect(s.getWaterTempStations()).rejects.toThrow(new Error(INDEX_SHAPE));
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  const refused: Array<[string, () => void, string]> = [
    ['a 400 error envelope', () => mockGet.mockRejectedValueOnce(axiosErr(undefined, { status: 400, data: { error: { message: 'station index unavailable' }, stations: [], count: 236 } })), 'error'],
    ['a 200 error envelope', () => mockGet.mockResolvedValueOnce({ status: 200, data: { error: { message: 'station index unavailable' }, stations: [], count: 236 } }), 'error'],
    ['a 200 empty list', () => mockGet.mockResolvedValueOnce({ status: 200, data: { stations: [], count: 0 } }), 'empty'],
    ['a 200 count that differs from the list', () => mockGet.mockResolvedValueOnce({ status: 200, data: { stations: [{ id: '8723214', lat: 25.7314, lng: -80.1618 }], count: 236 } }), 'count'],
  ];
  for (const [label, arrange, reason] of refused) {
    it(`refuses ${label} with fixed text and one warn, uncached, then recovers (B1)`, async () => {
      arrange();
      mockGet.mockResolvedValueOnce({ status: 200, data: EXPANDED });
      const s = new CoopsService();
      await expect(s.getWaterTempStations()).rejects.toThrow(new Error(INDEX_SHAPE));
      const refusals = warnCalls().filter((c) => c[0] === 'CO-OPS water-temperature index refused');
      expect(refusals).toEqual([['CO-OPS water-temperature index refused', { service: 'CO-OPS', reason }]]);
      const logged = JSON.stringify(warnCalls());
      expect(logged).not.toContain('8723214');
      expect(logged).not.toContain('http');
      expect(logged).not.toMatch(/\d{2}\.\d{2,}/);

      const recovered = await s.getWaterTempStations();
      expect(recovered.stations.find((r) => r.id === '8723214')?.waterTempSensor).toBe('active');
      expect(mockGet).toHaveBeenCalledTimes(2);
      await s.getWaterTempStations();
      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  }

  it('requests on every call with the cache disabled and never writes', async () => {
    vi.stubEnv('CACHE_ENABLED', 'false');
    vi.resetModules();
    const { CoopsService: Fresh } = await import('../../src/services/coops.js');
    mockGet.mockResolvedValue({ status: 200, data: EXPANDED });
    const s = new Fresh();
    await s.getWaterTempStations();
    await s.getWaterTempStations();
    expect(mockGet).toHaveBeenCalledTimes(2);
    const c = s as unknown as { waterTempIndexCache: { getStats(): { size: number } } };
    expect(c.waterTempIndexCache.getStats().size).toBe(0);
  });

  it('shares one request between two concurrent cold calls', async () => {
    mockGet.mockResolvedValue({ status: 200, data: EXPANDED });
    const s = new CoopsService();
    await Promise.all([s.getWaterTempStations(), s.getWaterTempStations()]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('rejects with the timeout text before any request under a spent budget', async () => {
    mockGet.mockResolvedValue({ status: 200, data: EXPANDED });
    const s = new CoopsService();
    await expect(runWithToolBudget(0, () => s.getWaterTempStations())).rejects.toThrow('CO-OPS request timed out');
    expect(mockGet).not.toHaveBeenCalled();
  });
});

describe('CoopsService.getLatestWaterTemperature', () => {
  it('sends exactly the seven datagetter params, no datum and no coordinate', async () => {
    mockGet.mockResolvedValue({ status: 200, data: VIRGINIA_KEY });
    const out = await new CoopsService().getLatestWaterTemperature('8723214');
    const [path, cfg] = lastCall();
    expect(path).toBe('/api/prod/datagetter');
    expect(cfg.params).toEqual({
      product: 'water_temperature',
      date: 'latest',
      station: '8723214',
      units: 'metric',
      time_zone: 'gmt',
      format: 'json',
      application: 'weather-mcp'
    });
    expect(out.kind).toBe('data');
    if (out.kind === 'data') expect(out.readings[0]?.celsius).toBe(27.3);
  });

  it('caches data and no-data under coops:wt:<id>', async () => {
    const keySpy = vi.spyOn(Cache, 'generateKey');
    mockGet.mockResolvedValueOnce({ status: 200, data: VIRGINIA_KEY }).mockResolvedValueOnce({ status: 200, data: NO_DATA });
    const s = new CoopsService();
    await s.getLatestWaterTemperature('8723214');
    await s.getLatestWaterTemperature('8723214');
    expect(keySpy).toHaveBeenCalledWith('coops', 'wt', '8723214');
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(await s.getLatestWaterTemperature('9414863')).toEqual({ kind: 'no-data' });
    await s.getLatestWaterTemperature('9414863');
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['an error body', { error: { message: 'Something else broke' } }, 'CO-OPS answered with an error'],
    ['a non-object envelope', 'oops', 'CO-OPS answer was not in the expected shape'],
    ['an empty string body', '', 'CO-OPS answer was not in the expected shape'],
    ['a wrong station', { metadata: { id: '1111111' }, data: [{ t: '2026-12-07 03:36', v: '27.3', f: '0,0,0' }] }, 'CO-OPS answer was not in the expected shape'],
    ['no usable entry', { data: [{ t: 'bad', v: 'x' }] }, 'CO-OPS answer was not in the expected shape']
  ])('throws the fixed text for %s and does not cache it', async (_n, data, text) => {
    mockGet.mockResolvedValue({ status: 200, data });
    const s = new CoopsService();
    await expect(s.getLatestWaterTemperature('8723214')).rejects.toThrow(text);
    await expect(s.getLatestWaterTemperature('8723214')).rejects.toThrow(text);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('warns with maxEntries 2000 and securityEvent for a trimmed array, uncached', async () => {
    const data = { data: Array.from({ length: 2001 }, () => ({ t: '2026-12-07 03:36', v: '27.3', f: '0,0,0' })) };
    mockGet.mockResolvedValue({ status: 200, data });
    const s = new CoopsService();
    await expect(s.getLatestWaterTemperature('8723214')).rejects.toThrow('CO-OPS answer was not in the expected shape');
    await expect(s.getLatestWaterTemperature('8723214')).rejects.toThrow();
    expect(mockGet).toHaveBeenCalledTimes(2);
    const warn = warnCalls().find((c) => c[0] === 'CO-OPS data array exceeds the entry cap');
    expect(warn?.[1]).toMatchObject({ maxEntries: 2000, securityEvent: true });
  });

  it('maps a 403 to throttled even when its body says no data, and does not cache it', async () => {
    mockGet.mockRejectedValue(axiosErr(undefined, { status: 403, data: NO_DATA }));
    const s = new CoopsService();
    await expect(s.getLatestWaterTemperature('8723214')).rejects.toThrow('CO-OPS throttled');
    await expect(s.getLatestWaterTemperature('8723214')).rejects.toThrow('CO-OPS throttled');
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('reads a 400 error envelope saying no data as no-data', async () => {
    mockGet.mockRejectedValue(axiosErr(undefined, { status: 400, data: NO_DATA }));
    expect(await new CoopsService().getLatestWaterTemperature('8723214')).toEqual({ kind: 'no-data' });
  });

  it('refuses an invalid station id before any request', async () => {
    await expect(new CoopsService().getLatestWaterTemperature('../x')).rejects.toThrow('CO-OPS station id is not valid');
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('requests on every call with the cache disabled and never writes', async () => {
    vi.stubEnv('CACHE_ENABLED', 'false');
    vi.resetModules();
    const { CoopsService: Fresh } = await import('../../src/services/coops.js');
    mockGet.mockResolvedValue({ status: 200, data: VIRGINIA_KEY });
    const s = new Fresh();
    await s.getLatestWaterTemperature('8723214');
    await s.getLatestWaterTemperature('8723214');
    expect(mockGet).toHaveBeenCalledTimes(2);
    const c = s as unknown as { waterTempCache: { getStats(): { size: number } } };
    expect(c.waterTempCache.getStats().size).toBe(0);
  });

  it('shares one request between two concurrent cold calls', async () => {
    mockGet.mockResolvedValue({ status: 200, data: VIRGINIA_KEY });
    const s = new CoopsService();
    await Promise.all([s.getLatestWaterTemperature('8723214'), s.getLatestWaterTemperature('8723214')]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('rejects with the timeout text before any request under a spent budget', async () => {
    mockGet.mockResolvedValue({ status: 200, data: VIRGINIA_KEY });
    const s = new CoopsService();
    await expect(runWithToolBudget(0, () => s.getLatestWaterTemperature('8723214'))).rejects.toThrow('CO-OPS request timed out');
    expect(mockGet).not.toHaveBeenCalled();
  });
});

describe('CoopsService water-temperature logging', () => {
  it('puts no station id, URL or request coordinate in any logger argument or thrown message', async () => {
    mockGet.mockRejectedValue(axiosErr('ECONNABORTED'));
    const s = new CoopsService();
    const errors: string[] = [];
    for (const call of [() => s.getWaterTempStations(), () => s.getLatestWaterTemperature('8723214')]) {
      try {
        await call();
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    mockGet.mockResolvedValue({ status: 200, data: { error: { message: 'boom' } } });
    try {
      await new CoopsService().getLatestWaterTemperature('8723214');
    } catch (e) {
      errors.push((e as Error).message);
    }
    // An upstream error carrying the station id and the request URL in its own text and body.
    mockGet.mockRejectedValue(
      axiosErr(undefined, { status: 500, data: { error: { message: 'https://api.tidesandcurrents.noaa.gov station 8723214 at 25.7314,-80.1618' } } })
    );
    for (const call of [() => new CoopsService().getWaterTempStations(), () => new CoopsService().getLatestWaterTemperature('8723214')]) {
      try {
        await call();
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    // Every logger level is captured: the positive control shows the capture sees calls at all.
    const calls = allLoggerCalls();
    expect(calls.length).toBeGreaterThan(0);
    // An Error argument (logger.error's channel) is read for its message and stack, which JSON drops.
    const text = JSON.stringify([calls, errors], (_k, v: unknown) =>
      v instanceof Error ? { message: v.message, stack: v.stack } : v
    );
    expect(errors).toHaveLength(5);
    expect(text).not.toContain('8723214');
    expect(text).not.toContain('http');
    expect(text).not.toMatch(/\d{2}\.\d{2,}/);
  });
});
