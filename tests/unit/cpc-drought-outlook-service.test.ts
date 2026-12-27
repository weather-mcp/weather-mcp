/**
 * `CpcDroughtOutlookService`: the two reads, their caches and a breaker for each. `axios` is
 * mocked at `create`, so no socket is opened.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { CacheConfig } from '../../src/config/cache.js';
import { CIRCUIT_BREAKER } from '../../src/config/circuitBreaker.js';
import { CpcDroughtOutlookService } from '../../src/services/cpcDroughtOutlook.js';
import { logger } from '../../src/utils/logger.js';
import { describeGarnishRead, type GarnishRead } from '../helpers/garnishReadContract.js';

const MONTHLY = { outlook: 'Persistence', fcst_date: '11/30/2026', target: 'Dec 2026' };
const SEASONAL = { outlook: 'Worsens', fcst_date: '12/17/2026', target: 'March 31' };
const body = (attributes: Record<string, unknown>) => ({ features: [{ attributes }] });
const ROOT = 'https://mapservices.weather.noaa.gov/vector/rest/services/outlooks/cpc_drought_outlk/MapServer';
const isMonthly = (url: unknown): boolean => String(url).endsWith('/1/query');
const answer = (url: unknown): Promise<unknown> => Promise.resolve({ data: body(isMonthly(url) ? MONTHLY : SEASONAL), status: 200 });
const reset = (): Promise<never> => Promise.reject(Object.assign(new Error('boom'), { code: 'ECONNABORTED' }));

const read = (map: 'monthly' | 'seasonal'): GarnishRead<CpcDroughtOutlookService> => ({
  operation: map === 'monthly' ? 'getMonthly' : 'getSeasonal',
  service: 'CpcDroughtOutlook',
  label: `NOAA ${map} drought outlook`,
  contact: `the NOAA ${map} drought outlook service`,
  make: () => new CpcDroughtOutlookService(),
  call: (service) => (map === 'monthly' ? service.getMonthly(39.7392, -104.9903) : service.getSeasonal(39.7392, -104.9903)),
  body: () => body(map === 'monthly' ? MONTHLY : SEASONAL),
  client: map === 'monthly' ? 0 : 1,
  maxBytes: 65_536,
  timeoutMs: 30_000,
  accept: 'application/json',
  unusable: [
    ['an error body', () => ({ error: { code: 400, message: 'https://x' } })],
    ['an unknown word', () => body({ ...(map === 'monthly' ? MONTHLY : SEASONAL), outlook: 'Abnormal' })],
    ["the other map's answer", () => body(map === 'monthly' ? SEASONAL : MONTHLY)]
  ],
  secrets: ['mapservices', '39.7', '104.9', 'cpc_drought_outlk']
});
describeGarnishRead(mockGet, mockCreate, read('monthly'));
describeGarnishRead(mockGet, mockCreate, read('seasonal'));

describe('CpcDroughtOutlookService', () => {
  const savedBreaker = CIRCUIT_BREAKER.enabled;
  let clock: number;

  beforeEach(() => {
    mockGet.mockReset();
    clock = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    for (const level of ['warn', 'info', 'debug'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
  });
  afterEach(() => {
    CIRCUIT_BREAKER.enabled = savedBreaker;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sends the 2 dp point and three fields to the layer of each map', async () => {
    mockGet.mockImplementation(answer);
    const service = new CpcDroughtOutlookService();
    expect(await service.getMonthly(39.7392, -104.9903)).toMatchObject({ word: 'Persistence', validTo: '2026-12-31' });
    expect(await service.getSeasonal(39.7392, -104.9903)).toMatchObject({ word: 'Worsens', validTo: '2027-03-31' });
    const params = {
      geometry: '-104.99,39.74',
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: 'outlook,fcst_date,target',
      returnGeometry: 'false',
      f: 'json'
    };
    expect(mockGet.mock.calls).toEqual([
      [`${ROOT}/1/query`, { params }],
      [`${ROOT}/4/query`, { params }]
    ]);
  });

  it('keeps the maps apart, and shares one 2 dp cell', async () => {
    mockGet.mockImplementation(answer);
    const service = new CpcDroughtOutlookService();
    await service.getMonthly(39.7392, -104.9903);
    await service.getMonthly(39.7449, -104.9851);
    expect(mockGet).toHaveBeenCalledTimes(1);
    await service.getSeasonal(39.7392, -104.9903);
    await service.getMonthly(39.75, -104.99);
    await service.getMonthly(39.74, -104.98);
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it('caches a gap', async () => {
    mockGet.mockResolvedValue({ data: { features: [] }, status: 200 });
    const service = new CpcDroughtOutlookService();
    expect(await service.getSeasonal(25.76, -80.19)).toEqual({ kind: 'gap' });
    expect(await service.getSeasonal(25.76, -80.19)).toEqual({ kind: 'gap' });
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('gives an old map as it was read: its age is for the caller', async () => {
    mockGet.mockResolvedValue({ data: body({ outlook: 'Removal', fcst_date: '5/31/2019', target: 'June 2019' }), status: 200 });
    expect(await new CpcDroughtOutlookService().getMonthly(39.74, -104.99)).toEqual({
      kind: 'area', word: 'Removal', issued: '2019-05-31', validTo: '2019-06-30', month: 'June', year: 2019
    });
  });

  it('uses an answer for six hours and no longer', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-27T07:00:00Z') });
    mockGet.mockImplementation(answer);
    const service = new CpcDroughtOutlookService();
    expect(CacheConfig.ttl.cpcDroughtOutlook).toBe(21_600_000);
    const step = async (ms: number, requests: number): Promise<void> => {
      clock += ms;
      vi.setSystemTime(Date.now() + ms);
      await service.getMonthly(39.74, -104.99);
      await service.getSeasonal(39.74, -104.99);
      expect(mockGet).toHaveBeenCalledTimes(requests);
    };
    await step(0, 2);
    await step(21_599_000, 2);
    await step(2_000, 4);
  });

  it('when both maps fail in each call, the fourth call sends nothing', async () => {
    mockGet.mockImplementation(reset);
    const service = new CpcDroughtOutlookService();
    const both = () => Promise.allSettled([service.getMonthly(39.74, -104.99), service.getSeasonal(39.74, -104.99)]);
    for (let i = 0; i < 3; i++) await both();
    expect(mockGet).toHaveBeenCalledTimes(6);
    const fourth = await both();
    expect(mockGet).toHaveBeenCalledTimes(6);
    expect(fourth.map((r) => (r.status === 'rejected' ? (r.reason as Error).message : 'answered'))).toEqual([
      'NOAA monthly drought outlook request skipped: the source is resting',
      'NOAA seasonal drought outlook request skipped: the source is resting'
    ]);
  });

  it('a map that fails rests alone: the other one is asked in each call', async () => {
    mockGet.mockImplementation((url: unknown) => (isMonthly(url) ? reset() : answer(url)));
    (CacheConfig as { enabled: boolean }).enabled = false;
    try {
      const service = new CpcDroughtOutlookService();
      for (let i = 0; i < 5; i++) {
        await Promise.allSettled([service.getMonthly(39.74, -104.99), service.getSeasonal(39.74, -104.99)]);
      }
      expect(mockGet.mock.calls.filter(([url]) => isMonthly(url))).toHaveLength(3);
      expect(mockGet.mock.calls.filter(([url]) => !isMonthly(url))).toHaveLength(5);
    } finally {
      (CacheConfig as { enabled: boolean }).enabled = true;
    }
  });

  it('a seasonal answer from the cache does not let monthly failures hide the seasonal map elsewhere', async () => {
    mockGet.mockImplementation((url: unknown) => (isMonthly(url) ? reset() : answer(url)));
    const service = new CpcDroughtOutlookService();
    for (let i = 0; i < 3; i++) {
      await Promise.allSettled([service.getMonthly(39.74, -104.99), service.getSeasonal(39.74, -104.99)]);
    }
    const [monthly, seasonal] = await Promise.allSettled([service.getMonthly(41.88, -87.63), service.getSeasonal(41.88, -87.63)]);
    expect(monthly).toMatchObject({ reason: { message: 'NOAA monthly drought outlook request skipped: the source is resting' } });
    expect(seasonal).toMatchObject({ value: { word: 'Worsens' } });
  });

  it.each([['seasonal', false], ['monthly', true]] as const)('after a rest, a recovered %s map answers while the other one still fails', async (_name, monthlyWorks) => {
    mockGet.mockImplementation(reset);
    const service = new CpcDroughtOutlookService();
    const both = () => Promise.allSettled([service.getMonthly(39.74, -104.99), service.getSeasonal(39.74, -104.99)]);
    for (let i = 0; i < 3; i++) await both();
    mockGet.mockImplementation((url: unknown) => (isMonthly(url) === monthlyWorks ? answer(url) : reset()));
    clock += 60_001;
    expect((await both()).map((r) => r.status)).toEqual(monthlyWorks ? ['fulfilled', 'rejected'] : ['rejected', 'fulfilled']);
  });

  it('with the breaker switch off, every call asks for both', async () => {
    CIRCUIT_BREAKER.enabled = false;
    mockGet.mockImplementation(reset);
    const service = new CpcDroughtOutlookService();
    for (let i = 0; i < 4; i++) {
      await Promise.allSettled([service.getMonthly(39.74, -104.99), service.getSeasonal(39.74, -104.99)]);
    }
    expect(mockGet).toHaveBeenCalledTimes(8);
  });
});
