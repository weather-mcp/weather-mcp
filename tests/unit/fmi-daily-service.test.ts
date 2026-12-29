/**
 * The service for FMI's daily station values (`src/services/fmiDaily.ts`): the two requests, their keys, how long an
 * answer is kept and what is never kept. `axios` is mocked at `create`, so no socket is opened. What the server
 * receives as a raw URL is in `tests/integration/reused-reset-services.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { CacheConfig } from '../../src/config/cache.js';
import { FmiDailyService } from '../../src/services/fmiDaily.js';
import { logger } from '../../src/utils/logger.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';
import {
  NO_STATION,
  exceptionReport,
  fmiAnswerOf,
  helsinkiJune1995,
  nationalDay,
  secondsOf
} from '../helpers/fmiDailyFixture.js';

const NOW = Date.parse('2026-12-29T12:30:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const JUNE = ['100968', '100971', '100976', '101004'];

const COMMON = {
  service: 'FMI',
  contact: 'the Finnish station history service',
  make: () => new FmiDailyService(),
  accept: 'text/xml',
  nowMs: NOW,
  secrets: ['opendata.fmi', '60.32', '24.9', 'Vantaa', '100968', '1995-06', '2026-12']
};

describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getStations',
  label: 'Finnish daily station list',
  call: (service: FmiDailyService) => service.getStations('2026-12-26'),
  body: () => nationalDay(),
  client: 0,
  maxBytes: 4_194_304,
  timeoutMs: 10_000,
  unusable: [
    ['a web page', () => '<!DOCTYPE html><html></html>'],
    ['no station at all', () => NO_STATION],
    ['a cut body', () => nationalDay().slice(0, 50_000)]
  ]
});

describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getDays',
  label: 'Finnish daily station values',
  call: (service: FmiDailyService) => service.getDays(JUNE, '1995-06-01', '1995-06-10'),
  body: () => helsinkiJune1995(),
  client: 1,
  maxBytes: 2_097_152,
  timeoutMs: 6_000,
  unusable: [
    ['a web page', () => '<!DOCTYPE html><html></html>'],
    ['an exception report', () => exceptionReport()],
    ['a cut body', () => helsinkiJune1995().slice(0, 9_000)]
  ]
});

describe('FmiDailyService', () => {
  /** A MADE national day; `without` of its stations have no amount. */
  const madeDay = (date: string, count: number, without = 0): string => {
    const indexes = Array.from({ length: count }, (_, index) => index);
    const at = (index: number): string => `${(60 + index / 100).toFixed(2)} 25.0`;
    return fmiAnswerOf({
      points: indexes.map((index) => ({ id: String(1000 + index), at: at(index) })),
      rows: indexes.map((index) => ({ at: at(index), time: secondsOf(date), values: ['3.0', '1.0', index < without ? 'NaN' : '2.0', '9.0'] }))
    });
  };
  let list: (date: string) => string;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    list = (date) => madeDay(date, 160);
    mockCreate.mockClear();
    mockGet.mockReset();
    mockGet.mockImplementation(async (_url: string, { params }: { params: { bbox?: string; starttime: string } }) => ({
      status: 200,
      data: params.bbox === undefined ? NO_STATION : list(params.starttime.slice(0, 10))
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sends dates, sorted station numbers and the box of the country, and nothing about the place', async () => {
    const service = new FmiDailyService();
    await service.getStations('2026-12-27');
    await service.getDays(['101004', '100968'], '2026-12-19', '2026-12-27');
    const common = {
      service: 'WFS', version: '2.0.0', request: 'getFeature',
      storedquery_id: 'fmi::observations::weather::daily::multipointcoverage',
      parameters: 'tmax,tmin,rrday,elevation'
    };
    expect(mockGet.mock.calls).toEqual([
      ['https://opendata.fmi.fi/wfs', { params: { ...common, starttime: '2026-12-27T00:00:00Z', endtime: '2026-12-27T00:00:00Z', bbox: '19,59,32,71' } }],
      ['https://opendata.fmi.fi/wfs?fmisid=100968&fmisid=101004', { params: { ...common, starttime: '2026-12-19T00:00:00Z', endtime: '2026-12-27T00:00:00Z' } }]
    ]);
  });

  it('keys an answer by the stations in any order and by both dates', async () => {
    const service = new FmiDailyService();
    await service.getDays(['1001', '1002'], '2026-12-19', '2026-12-27');
    await service.getDays(['1002', '1001'], '2026-12-19', '2026-12-27');
    expect(mockGet).toHaveBeenCalledTimes(1);
    await service.getDays(['1001'], '2026-12-19', '2026-12-27');
    await service.getDays(['1001', '1002'], '2026-12-18', '2026-12-27');
    await service.getDays(['1001', '1002'], '2026-12-19', '2026-12-26');
    expect(mockGet).toHaveBeenCalledTimes(4);
    await service.getStations('2026-12-27');
    await service.getStations('2026-12-27');
    await service.getStations('2026-12-26');
    expect(mockGet).toHaveBeenCalledTimes(6);
  });

  it.each([
    ['60 days ago', '2026-10-30', 1],
    ['61 days ago', '2026-10-29', 24]
  ])('keeps values of a range that ended %s (%s) for %i h', async (_name, end, hours) => {
    const service = new FmiDailyService();
    const ask = (): Promise<unknown> => service.getDays(['1001'], '2026-10-20', end);
    await ask();
    vi.setSystemTime(NOW + hours * HOUR - 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + hours * HOUR + 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a whole one of yesterday', '2026-12-28', 25, 12 * 60],
    ['one of yesterday with 134 amounts', '2026-12-28', 26, 10],
    ['one of three days ago with 134 amounts', '2026-12-26', 26, 10],
    ['one of four days ago with 134 amounts', '2026-12-25', 26, 12 * 60]
  ])('keeps %s (%s) for the right time', async (_name, date, without, minutes) => {
    list = (day) => madeDay(day, 160, without);
    const service = new FmiDailyService();
    await service.getStations(date);
    vi.setSystemTime(NOW + minutes * MINUTE - 1);
    await service.getStations(date);
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + minutes * MINUTE + 1);
    await service.getStations(date);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('asks again after 10 minutes for an old day with a station number that cannot be read', async () => {
    list = (day) => madeDay(day, 160, 0).replaceAll('point-1001"', 'point-1x01"');
    const service = new FmiDailyService();
    await service.getStations('1995-06-01');
    list = (day) => madeDay(day, 160, 0);
    vi.setSystemTime(NOW + 10 * MINUTE - 1);
    const damaged = await service.getStations('1995-06-01');
    vi.setSystemTime(NOW + 10 * MINUTE + 1);
    const whole = await service.getStations('1995-06-01');
    expect(whole.stations.length - damaged.stations.length).toBe(1);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('tests how recent a national day is at the write, not when it was asked for', async () => {
    // Asked for on the third day after it, received on the fourth.
    vi.setSystemTime(new Date('2026-12-29T23:59:59Z'));
    mockGet.mockImplementation(async () => {
      vi.setSystemTime(new Date('2026-12-30T00:00:01Z'));
      return { status: 200, data: madeDay('2026-12-26', 160, 26) };
    });
    const service = new FmiDailyService();
    await service.getStations('2026-12-26');
    vi.setSystemTime(new Date('2026-12-30T00:30:00Z'));
    await service.getStations('2026-12-26');
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it.each<[string, (service: FmiDailyService) => Promise<unknown>, number]>([
    ['stationHistoryRecent', (service) => service.getDays(['1001'], '2026-12-20', '2026-12-27'), 0],
    ['stationHistoryClosed', (service) => service.getDays(['1001'], '1961-02-01', '1961-02-28'), 0],
    ['measuredStations', (service) => service.getStations('2026-12-28'), 0],
    ['measuredReadings', (service) => service.getStations('2026-12-28'), 60]
  ])('takes the time that an answer is kept from the config, under %s', async (name, ask, without) => {
    list = (date) => madeDay(date, 160, without);
    const ttl = CacheConfig.ttl as unknown as Record<string, number>;
    const saved = ttl[name] ?? 0;
    ttl[name] = 7 * MINUTE;
    try {
      const service = new FmiDailyService();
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

  it('keeps 32 answers of each kind at most', async () => {
    const service = new FmiDailyService();
    const date = (index: number): string => new Date(Date.UTC(2026, 0, index)).toISOString().slice(0, 10);
    for (const ask of [
      (index: number) => service.getDays(['1001'], '2026-01-01', date(index)),
      (index: number) => service.getStations(date(index))
    ]) {
      mockGet.mockClear();
      for (let index = 1; index <= 33; index++) await ask(index);
      // The newest is still there, and the oldest had to go.
      await ask(33);
      expect(mockGet).toHaveBeenCalledTimes(33);
      await ask(1);
      expect(mockGet).toHaveBeenCalledTimes(34);
    }
  });

  it('sends nothing for a number or a date that is none', async () => {
    const service = new FmiDailyService();
    const nine = Array.from({ length: 9 }, (_, index) => String(1001 + index));
    for (const [ids, from, to] of [
      [[], '2026-12-01', '2026-12-02'],
      [nine, '2026-12-01', '2026-12-02'],
      [['12a4'], '2026-12-01', '2026-12-02'],
      [['1001&bbox=1'], '2026-12-01', '2026-12-02'],
      [['1001'], '2026-02-30', '2026-03-02'],
      [['1001'], '2026-03-01', '2026-02-30'],
      [['1001'], '2026-03-02', '2026-03-01']
    ] as Array<[string[], string, string]>) {
      await expect(service.getDays(ids, from, to)).rejects.toThrow('Finnish daily station request is not usable');
    }
    await expect(service.getStations('2026-02-30')).rejects.toThrow('Finnish daily station request is not usable');
    expect(mockGet).not.toHaveBeenCalled();
    await service.getDays(nine.slice(0, 8), '2026-12-01', '2026-12-02');
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
