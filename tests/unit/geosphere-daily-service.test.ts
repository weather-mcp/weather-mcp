/**
 * The service for GeoSphere Austria's daily station values (`src/services/geosphereDaily.ts`): the two requests, their
 * keys, how long an answer is kept and what is never kept. `axios` is mocked at `create`, so no socket is opened.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { CacheConfig } from '../../src/config/cache.js';
import { GeosphereDailyService } from '../../src/services/geosphereDaily.js';
import { logger } from '../../src/utils/logger.js';
import { geosphereAnswer, madeAnswer, recordedEntries, stationListOf } from '../helpers/geosphereDailyFixture.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const NOW = Date.parse('2026-12-28T13:00:00Z');
const URL_VALUES = 'https://dataset.api.hub.geosphere.at/v1/station/historical/klima-v2-1d';
const URL_LIST = `${URL_VALUES}/metadata`;
const HOUR = 3_600_000;

const JANUARY = [['5925', '105', '5904', '5963'], '2025-01-01', '2025-01-10'] as const;
const COMMON = {
  service: 'GeoSphere',
  contact: 'the Austrian station history service',
  make: () => new GeosphereDailyService(),
  timeoutMs: 30_000,
  accept: 'application/json',
  secrets: ['dataset.api.hub', '48.2', '16.3', 'Hohe Warte', '5904', '2025-01']
};

describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getStations',
  label: 'Austrian daily station list',
  call: (service: GeosphereDailyService) => service.getStations(),
  body: () => stationListOf(recordedEntries()),
  client: 0,
  maxBytes: 4_194_304,
  unusable: [
    ['a web page', () => '<!DOCTYPE html><html></html>'],
    ['half a list', () => stationListOf(recordedEntries(), 499)]
  ]
});

describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getDays',
  label: 'Austrian daily station values',
  call: (service: GeosphereDailyService) => service.getDays(...JANUARY),
  body: () => geosphereAnswer('vienna-2025-01'),
  client: 1,
  maxBytes: 1_048_576,
  unusable: [
    ['a web page', () => '<!DOCTYPE html><html></html>'],
    ['an answer for other days', () => madeAnswer('2025-01-05', 10, {})]
  ]
});

describe('GeosphereDailyService', () => {
  let list: () => unknown;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    list = () => stationListOf(recordedEntries());
    mockCreate.mockClear();
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string, config: { params: { start: string } }) => ({
      status: 200,
      data: url === URL_LIST ? list() : madeAnswer(config.params.start, 1, { 5904: { tlmax: 1, tlmin: 0, rr: -1 } })
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sends one request for both products, with numbers and dates and no coordinate', async () => {
    const service = new GeosphereDailyService();
    await service.getStations();
    const days = await service.getDays(['5925', '5904'], '2025-01-01', '2025-01-01');
    expect([...days.keys()]).toEqual(['5904']);
    expect(mockGet.mock.calls).toEqual([
      [URL_LIST, { params: {} }],
      [
        URL_VALUES,
        {
          params: {
            parameters: 'tlmax,tlmin,rr,tlmax_flag,tlmin_flag,rr_flag',
            station_ids: '5904,5925',
            start: '2025-01-01',
            end: '2025-01-01'
          }
        }
      ]
    ]);
    expect(JSON.stringify(mockGet.mock.calls)).not.toMatch(/48\.|16\.3/);
  });

  it('never lets the transport send a request twice', () => {
    new GeosphereDailyService();
    expect(mockCreate).toHaveBeenCalledTimes(2);
    for (const [config] of mockCreate.mock.calls) expect(config).toMatchObject({ repeatOnReset: false });
  });

  it('keys an answer by its numbers, in any order, and by both dates', async () => {
    const service = new GeosphereDailyService();
    const ask = (ids: string[], from = '2025-01-01', to = '2025-01-01'): Promise<unknown> => service.getDays(ids, from, to);
    await ask(['5904', '5925']);
    await ask(['5925', '5904']);
    expect(mockGet).toHaveBeenCalledTimes(1);
    await ask(['5904']);
    await ask(['5904', '4115']);
    await ask(['5904', '5925'], '2025-01-02', '2025-01-02');
    await ask(['5904', '5925'], '2025-01-01', '2025-01-02');
    expect(mockGet).toHaveBeenCalledTimes(5);
  });

  it.each([
    ['183 days ago', '2026-06-28', 1],
    ['184 days ago', '2026-06-27', 24]
  ])('keeps a range that ended %s (%s) for %i h', async (_name, end, hours) => {
    const service = new GeosphereDailyService();
    const ask = (): Promise<unknown> => service.getDays(['5904'], end, end);
    await ask();
    vi.setSystemTime(NOW + hours * HOUR - 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + hours * HOUR + 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each<[string, (service: GeosphereDailyService) => Promise<unknown>]>([
    ['stationHistoryRecent', (service) => service.getDays(['5904'], '2026-06-28', '2026-06-28')],
    ['stationHistoryClosed', (service) => service.getDays(['5904'], '2026-06-27', '2026-06-27')]
  ])('takes the time that an answer is kept from the config, under %s', async (name, ask) => {
    const ttl = CacheConfig.ttl as unknown as Record<string, number>;
    const saved = ttl[name];
    ttl[name] = 7 * 60_000;
    try {
      const service = new GeosphereDailyService();
      await ask(service);
      vi.setSystemTime(NOW + 7 * 60_000 - 1);
      await ask(service);
      expect(mockGet).toHaveBeenCalledTimes(1);
      vi.setSystemTime(NOW + 7 * 60_000 + 1);
      await ask(service);
      expect(mockGet).toHaveBeenCalledTimes(2);
    } finally {
      ttl[name] = saved;
    }
  });

  it('keeps a short list for 10 minutes and a whole one for 12 hours', async () => {
    const service = new GeosphereDailyService();
    list = () => stationListOf(recordedEntries(), 1_049);
    expect((await service.getStations()).readable).toBe(1_049);
    vi.setSystemTime(NOW + 10 * 60_000 - 1);
    list = () => stationListOf(recordedEntries(), 1_050);
    expect((await service.getStations()).readable).toBe(1_049);
    const later = NOW + 10 * 60_000 + 1;
    vi.setSystemTime(later);
    expect((await service.getStations()).readable).toBe(1_050);
    vi.setSystemTime(later + 12 * HOUR - 1);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(2);
    vi.setSystemTime(later + 12 * HOUR + 1);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('keeps 32 answers at most', async () => {
    const service = new GeosphereDailyService();
    for (let i = 1; i <= 33; i++) await service.getDays([String(i), '5904'], '2025-01-01', '2025-01-01');
    // The newest is still there, and the oldest had to go.
    await service.getDays(['33', '5904'], '2025-01-01', '2025-01-01');
    expect(mockGet).toHaveBeenCalledTimes(33);
    await service.getDays(['1', '5904'], '2025-01-01', '2025-01-01');
    expect(mockGet).toHaveBeenCalledTimes(34);
  });

  it('sends nothing for a request that is not one', async () => {
    const service = new GeosphereDailyService();
    for (const [ids, from, to] of [
      [[], '2025-01-01', '2025-01-01'],
      [['1', '2', '3', '4', '5'], '2025-01-01', '2025-01-01'],
      [['../x'], '2025-01-01', '2025-01-01'],
      [['5904'], '2025-02-30', '2025-03-01'],
      [['5904'], '2025-01-01', 'x:y']
    ] as Array<[string[], string, string]>) {
      await expect(service.getDays(ids, from, to)).rejects.toThrow('Austrian daily station request is not usable');
    }
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('with the cache off, two calls make two requests', async () => {
    const saved = CacheConfig.enabled;
    (CacheConfig as { enabled: boolean }).enabled = false;
    try {
      const service = new GeosphereDailyService();
      for (let i = 0; i < 2; i++) await service.getDays(['5904'], '2025-01-01', '2025-01-01');
      expect(mockGet).toHaveBeenCalledTimes(2);
    } finally {
      (CacheConfig as { enabled: boolean }).enabled = saved;
    }
  });
});
