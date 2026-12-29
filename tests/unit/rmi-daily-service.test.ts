/**
 * The service for RMI's daily station values (`src/services/rmiDaily.ts`): the two requests, their keys, how long an
 * answer is kept and what is never kept. `axios` is mocked at `create`, so no socket is opened.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { CacheConfig } from '../../src/config/cache.js';
import { RmiDailyService } from '../../src/services/rmiDaily.js';
import { logger } from '../../src/utils/logger.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';
import { addDays, rmiAnswerOf, rmiCutAnswer, rmiDecember, rmiListOf, rmiRow, rmiStationList } from '../helpers/rmiDailyFixture.js';

const NOW = Date.parse('2026-12-28T23:24:00Z');
const URL_RMI = 'https://opendata.meteo.be/service/aws/ows';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const COMMON = {
  service: 'RMI',
  contact: 'the Belgian station history service',
  make: () => new RmiDailyService(),
  accept: 'application/json',
  nowMs: NOW,
  secrets: ['opendata.meteo', '50.797', '4.358', 'UCCLE', '6447', '2026-12', '2027-01']
};

describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getStations',
  label: 'Belgian daily station list',
  call: (service: RmiDailyService) => service.getStations(),
  body: () => rmiStationList(),
  client: 0,
  maxBytes: 131_072,
  timeoutMs: 6_000,
  unusable: [
    ['a web page', () => '<!DOCTYPE html><html></html>'],
    ['a list of 9', () => rmiListOf(9)]
  ]
});

describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getDays',
  label: 'Belgian daily station values',
  call: (service: RmiDailyService) => service.getDays('2026-12-22', '2026-12-27'),
  body: () => rmiDecember(),
  client: 1,
  maxBytes: 33_554_432,
  timeoutMs: 10_000,
  unusable: [
    ['a web page', () => '<!DOCTYPE html><html></html>'],
    ['a cut answer', () => rmiCutAnswer()],
    ['an answer with no row', () => rmiAnswerOf([])]
  ]
});

describe('RmiDailyService', () => {
  let list: () => unknown;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    list = () => rmiStationList();
    mockCreate.mockClear();
    mockGet.mockReset();
    mockGet.mockImplementation(async (_url: string, { params }: { params: { typeNames: string } }) => ({
      status: 200,
      data: params.typeNames === 'aws:aws_station'
        ? list()
        : rmiAnswerOf(['2026-12-26', '2026-12-27', '2026-12-28'].map((date) => rmiRow({ code: 6447, date })))
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sends two dates and nothing about the place or a station', async () => {
    const service = new RmiDailyService();
    await service.getStations();
    const days = await service.getDays('2026-12-22', '2026-12-27');
    expect([...days.keys()]).toEqual(['6447']);
    const common = { service: 'WFS', version: '2.0.0', request: 'GetFeature', outputFormat: 'application/json' };
    expect(mockGet.mock.calls).toEqual([
      [URL_RMI, { params: { ...common, typeNames: 'aws:aws_station' } }],
      [
        URL_RMI,
        {
          params: {
            ...common,
            typeNames: 'aws:aws_1day',
            count: 7_000,
            propertyName: 'code,timestamp,temp_max,temp_min,precip_quantity,qc_flags',
            cql_filter: "timestamp >= '2026-12-08T00:00:00Z' AND timestamp < '2027-01-11T00:00:00Z'"
          }
        }
      ]
    ]);
    expect(JSON.stringify(mockGet.mock.calls)).not.toMatch(/6447|50\.79|4\.35/);
  });

  it('keys an answer by both dates', async () => {
    const service = new RmiDailyService();
    await service.getDays('2026-12-22', '2026-12-27');
    await service.getDays('2026-12-22', '2026-12-27');
    expect(mockGet).toHaveBeenCalledTimes(1);
    await service.getDays('2026-12-21', '2026-12-27');
    await service.getDays('2026-12-22', '2026-12-26');
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('a body received at 00:30Z has no row for yesterday, and is not kept past 01:00Z', async () => {
    const service = new RmiDailyService();
    const lastOf = async (time: string): Promise<string | undefined> => {
      vi.setSystemTime(new Date(time));
      return (await service.getDays('2026-12-22', '2026-12-28')).get('6447')?.at(-1)?.date;
    };
    expect(await lastOf('2026-12-29T00:30:00Z')).toBe('2026-12-27');
    expect(await lastOf('2026-12-29T00:59:00Z')).toBe('2026-12-27');
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(await lastOf('2026-12-29T01:10:00Z')).toBe('2026-12-28');
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['60 days ago', '2026-10-29', 1],
    ['61 days ago', '2026-10-28', 24]
  ])('keeps a range that ended %s (%s) for %i h, also with the days that are added', async (_name, end, hours) => {
    const service = new RmiDailyService();
    const ask = (): Promise<unknown> => service.getDays(addDays(end, -9), end);
    await ask();
    vi.setSystemTime(NOW + hours * HOUR - 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + hours * HOUR + 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('an answer of the first hour of the UTC day, which lacks yesterday, ends when yesterday is due', async () => {
    const service = new RmiDailyService();
    const askAt = async (time: string): Promise<number> => {
      vi.setSystemTime(new Date(time));
      await service.getDays('2026-12-25', '2026-12-28');
      return mockGet.mock.calls.length;
    };
    expect(await askAt('2026-12-29T00:20:00Z')).toBe(1);
    expect(await askAt('2026-12-29T00:59:59.999Z')).toBe(1);
    expect(await askAt('2026-12-29T01:00:00.001Z')).toBe(2);
    // From then on the usual hour
    expect(await askAt('2026-12-29T02:00:00Z')).toBe(2);
    expect(await askAt('2026-12-29T02:00:00.002Z')).toBe(3);
  });

  it.each<[string, () => unknown, (service: RmiDailyService) => Promise<unknown>]>([
    ['stationHistoryRecent', rmiStationList, (service) => service.getDays('2026-10-29', '2026-10-29')],
    ['stationHistoryClosed', rmiStationList, (service) => service.getDays('2026-10-28', '2026-10-28')],
    ['measuredStations', () => rmiListOf(13), (service) => service.getStations()],
    ['measuredReadings', () => rmiListOf(12), (service) => service.getStations()]
  ])('takes the time that an answer is kept from the config, under %s', async (name, body, ask) => {
    list = body;
    const ttl = CacheConfig.ttl as unknown as Record<string, number>;
    const saved = ttl[name] ?? 0;
    ttl[name] = 7 * MINUTE;
    try {
      const service = new RmiDailyService();
      await ask(service);
      vi.setSystemTime(NOW + 7 * MINUTE - 1);
      await ask(service);
      expect(mockGet).toHaveBeenCalledTimes(1);
      vi.setSystemTime(NOW + 7 * MINUTE + 1);
      await ask(service);
      expect(mockGet).toHaveBeenCalledTimes(2);
    } finally {
      ttl[name] = saved;
    }
  });

  it('keeps a list of 12 for 10 minutes and one of 13 for 12 hours', async () => {
    const service = new RmiDailyService();
    list = () => rmiListOf(12);
    expect(await service.getStations()).toHaveLength(12);
    vi.setSystemTime(NOW + 10 * MINUTE - 1);
    list = () => rmiListOf(13);
    expect(await service.getStations()).toHaveLength(12);
    const later = NOW + 10 * MINUTE + 1;
    vi.setSystemTime(later);
    expect(await service.getStations()).toHaveLength(13);
    vi.setSystemTime(later + 12 * HOUR - 1);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(2);
    vi.setSystemTime(later + 12 * HOUR + 1);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('keeps 32 answers at most', async () => {
    const service = new RmiDailyService();
    const ask = (day: number): Promise<unknown> => service.getDays('2026-01-01', addDays('2026-01-01', day));
    for (let day = 1; day <= 33; day++) await ask(day);
    // The newest is still there, and the oldest had to go.
    await ask(33);
    expect(mockGet).toHaveBeenCalledTimes(33);
    await ask(1);
    expect(mockGet).toHaveBeenCalledTimes(34);
  });

  it('sends nothing for dates that are none', async () => {
    const service = new RmiDailyService();
    for (const [from, to] of [['2026-02-30', '2026-03-01'], ['2026-03-01', "x' OR 1=1"], ['2026-03-02', '2026-03-01']] as const) {
      await expect(service.getDays(from, to)).rejects.toThrow('Belgian daily station request is not usable');
    }
    expect(mockGet).not.toHaveBeenCalled();
  });
});
