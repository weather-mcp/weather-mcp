/**
 * The service for CHMI's daily station values (`src/services/chmiDaily.ts`): the six requests, their keys, how long an
 * answer is kept and what is never kept. `axios` is mocked at `create`, so no socket is opened.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { CacheConfig } from '../../src/config/cache.js';
import { ChmiDailyService } from '../../src/services/chmiDaily.js';
import type { ChmiElement } from '../../src/utils/chmiDaily.js';
import { logger } from '../../src/utils/logger.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';
import { CHEB, LIBUS, chmiPlaces, csvOf, libusCsv, libusMonth, monthOf, monthPage, precipitationPage, temperaturePage } from '../helpers/chmiDailyFixture.js';

const NOW = Date.parse('2026-12-28T23:24:00Z');
const BASE = 'https://opendata.chmi.cz/meteorology/climate';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const COMMON = {
  service: 'CHMI',
  contact: 'the Czech station history service',
  make: () => new ChmiDailyService(),
  nowMs: NOW,
  secrets: ['opendata.chmi', '11520', 'Libuš', '50.0', '14.4', '202612', 'TMA']
};
const HTML: [string, () => unknown] = ['a web page', () => '<!DOCTYPE html><html></html>'];
const cut = (page: string): string => page.slice(0, page.indexOf('</pre>'));

describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getPlaces', label: 'Czech daily station places', accept: 'application/json',
  call: (service: ChmiDailyService) => service.getPlaces(),
  body: () => chmiPlaces(), client: 0, maxBytes: 8_388_608, timeoutMs: 6_000,
  unusable: [HTML, ['half a table', () => chmiPlaces(2_799)]]
});
describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getTemperatureStations', label: 'Czech daily temperature file list', accept: 'text/html',
  call: (service: ChmiDailyService) => service.getTemperatureStations(),
  body: () => temperaturePage(), client: 1, maxBytes: 4_194_304, timeoutMs: 6_000,
  unusable: [HTML, ['a cut page', () => cut(temperaturePage())], ['half a page', () => temperaturePage(299)]]
});
describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getPrecipitationStations', label: 'Czech daily precipitation file list', accept: 'text/html',
  call: (service: ChmiDailyService) => service.getPrecipitationStations(),
  body: () => precipitationPage(), client: 2, maxBytes: 4_194_304, timeoutMs: 6_000,
  unusable: [HTML, ['a cut page', () => cut(precipitationPage())], ['half a page', () => precipitationPage(764)]]
});
describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getMonthFiles', label: 'Czech daily month file list', accept: 'text/html',
  call: (service: ChmiDailyService) => service.getMonthFiles(),
  body: () => monthPage(), client: 3, maxBytes: 4_194_304, timeoutMs: 6_000,
  unusable: [HTML, ['a cut page', () => cut(monthPage())]]
});
describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getHistory', label: 'Czech daily history file', accept: 'text/csv',
  call: (service: ChmiDailyService) => service.getHistory(LIBUS, 'TMA'),
  body: () => libusCsv('TMA'), client: 4, maxBytes: 41_943_040, timeoutMs: 10_000,
  unusable: [HTML, ['another station', () => csvOf(CHEB, 'TMA', [['2025-06-01', 1]])], ['another quantity', () => libusCsv('TMI')]]
});

describe('ChmiDailyService', () => {
  let fail: number | undefined;
  let lists: { places: number; temperature: number; precipitation: number };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    fail = undefined;
    lists = { places: 5_200, temperature: 520, precipitation: 1_440 };
    mockCreate.mockClear();
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => {
      if (fail !== undefined) throw { response: { status: fail }, code: 'ERR_BAD_REQUEST' };
      const file = /dly-([0-9-]+)-(TMA|TMI|SRA|\d{6})\.(?:csv|json)$/.exec(url);
      if (file === null) {
        return {
          status: 200,
          data: url.endsWith('meta1.json') ? chmiPlaces(lists.places)
            : url.endsWith('/temperature/') ? temperaturePage(lists.temperature)
              : url.endsWith('/precipitation/') ? precipitationPage(lists.precipitation) : monthPage()
        };
      }
      const [, id, what] = file as unknown as [string, string, string];
      return { status: 200, data: url.endsWith('.csv') ? csvOf(id, what as ChmiElement, [['2025-06-01', 1]]) : monthOf(id, { TMA: [[`${what.slice(0, 4)}-${what.slice(4)}-01`, 1]] }) };
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for these six paths, with no place in any of them', async () => {
    const service = new ChmiDailyService();
    await service.getPlaces();
    await service.getTemperatureStations();
    await service.getPrecipitationStations();
    await service.getMonthFiles();
    await service.getHistory(LIBUS, 'TMI');
    await service.getHistory(LIBUS, 'SRA');
    await service.getMonth(LIBUS, '202612', '');
    await service.getMonth(LIBUS, '202603', '03');
    expect(mockGet.mock.calls).toEqual([
      '/historical/metadata/meta1.json',
      '/historical_csv/data/daily/temperature/',
      '/historical_csv/data/daily/precipitation/',
      '/recent/data/daily/',
      `/historical_csv/data/daily/temperature/dly-${LIBUS}-TMI.csv`,
      `/historical_csv/data/daily/precipitation/dly-${LIBUS}-SRA.csv`,
      `/recent/data/daily/dly-${LIBUS}-202612.json`,
      `/recent/data/daily/03/dly-${LIBUS}-202603.json`
    ].map((path) => [`${BASE}${path}`, { params: {} }]));
  });

  it('reads the recorded month file, with its own reader', async () => {
    mockGet.mockImplementation(async () => ({ status: 200, data: libusMonth() }));
    const file = await new ChmiDailyService().getMonth(LIBUS, '202612', '');
    expect(file.series.TMA?.values.length).toBe(26);
    expect(mockCreate.mock.calls[5]?.[0]).toMatchObject({ timeout: 6_000, maxContentLength: 2_097_152, maxRedirects: 0 });
  });

  it('a 404 of a month file is a file with no days, asked for again and logged each time', async () => {
    const service = new ChmiDailyService();
    fail = 404;
    for (let call = 1; call <= 2; call++) {
      expect(await service.getMonth(LIBUS, '202603', '03')).toEqual({ series: {} });
      expect(mockGet).toHaveBeenCalledTimes(call);
    }
    expect(vi.mocked(logger.warn).mock.calls).toEqual(Array(2).fill(
      ['Czech daily month file request failed', { service: 'CHMI', operation: 'getMonth', status: 404, code: 'ERR_BAD_REQUEST' }]
    ));
    fail = undefined;
    expect((await service.getMonth(LIBUS, '202603', '03')).lastDay).toBeDefined();
  });

  it('404s never rest the source', async () => {
    const service = new ChmiDailyService();
    fail = 404;
    for (let call = 0; call < 12; call++) await service.getMonth(LIBUS, '202603', '03');
    expect(mockGet).toHaveBeenCalledTimes(12);
  });

  it.each([400, 403, 410, 429, 500, 503])('a status %i of a month file is a failure, and so is a refused body', async (status) => {
    const service = new ChmiDailyService();
    fail = status;
    await expect(service.getMonth(LIBUS, '202603', '03')).rejects.toThrow(/^Czech daily month file /);
    mockGet.mockImplementation(async () => ({ status: 200, data: '<html></html>' }));
    await expect(service.getMonth(LIBUS, '202604', '04')).rejects.toThrow('Czech daily month file returned an unusable response');
  });

  it('refuses a file with rows of another month only, and does not keep it', async () => {
    const service = new ChmiDailyService();
    const answer = mockGet.getMockImplementation() as (url: string) => Promise<unknown>;
    mockGet.mockImplementation(async () => ({ status: 200, data: monthOf(LIBUS, { TMA: [['2026-12-01', 1]] }) }));
    await expect(service.getMonth(LIBUS, '202611', '11')).rejects.toThrow('Czech daily month file returned an unusable response');
    mockGet.mockImplementation(answer);
    expect((await service.getMonth(LIBUS, '202611', '11')).series.TMA?.values).toEqual(Float64Array.of(1));
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('a 404 of a CSV file or a list is a failure', async () => {
    const service = new ChmiDailyService();
    fail = 404;
    await expect(service.getHistory(LIBUS, 'TMA')).rejects.toThrow('Czech daily history file returned status 404');
    await expect(service.getPlaces()).rejects.toThrow('returned status 404');
  });

  it.each<[string, (service: ChmiDailyService) => Promise<unknown>]>([
    ['another station number', (service) => service.getHistory('../../x', 'TMA')],
    ['another quantity', (service) => service.getHistory(LIBUS, 'T/../x' as ChmiElement)],
    ['a month that is none', (service) => service.getMonth(LIBUS, '202613', '13')],
    ['a month as a path', (service) => service.getMonth(LIBUS, '2026/1', '')],
    ['the folder of another month', (service) => service.getMonth(LIBUS, '202603', '04')],
    ['a station number with a path', (service) => service.getMonth(`${LIBUS}/`, '202603', '03')]
  ])('sends nothing for %s', async (_name, ask) => {
    await expect(ask(new ChmiDailyService())).rejects.toThrow(/is not usable$/);
    expect(mockGet).not.toHaveBeenCalled();
  });

  /** Asks at the start, just before `keptMs` and just after it. */
  async function expectKept(ask: () => Promise<unknown>, keptMs: number, from = Date.now()): Promise<void> {
    mockGet.mockClear();
    await ask();
    vi.setSystemTime(from + keptMs - 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(from + keptMs + 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(2);
  }

  it.each<[string, Partial<{ places: number; temperature: number; precipitation: number }>, (service: ChmiDailyService) => Promise<unknown>, number]>([
    ['5,200 rows of places', {}, (service) => service.getPlaces(), 12 * HOUR],
    ['5,199 rows of places', { places: 5_199 }, (service) => service.getPlaces(), 10 * MINUTE],
    ['520 temperature stations', {}, (service) => service.getTemperatureStations(), 12 * HOUR],
    ['519 temperature stations', { temperature: 519 }, (service) => service.getTemperatureStations(), 10 * MINUTE],
    ['1,440 precipitation stations', {}, (service) => service.getPrecipitationStations(), 12 * HOUR],
    ['1,439 precipitation stations', { precipitation: 1_439 }, (service) => service.getPrecipitationStations(), 10 * MINUTE],
    ['the page of the month files', {}, (service) => service.getMonthFiles(), 10 * MINUTE],
    ['a CSV file', {}, (service) => service.getHistory(LIBUS, 'TMA'), 24 * HOUR],
    ['the running month', {}, (service) => service.getMonth(LIBUS, '202612', ''), HOUR],
    ['the month before', {}, (service) => service.getMonth(LIBUS, '202611', '11'), HOUR],
    ['the month before that', {}, (service) => service.getMonth(LIBUS, '202610', '10'), 24 * HOUR]
  ])('keeps %s', async (_name, sizes, ask, keptMs) => {
    lists = { ...lists, ...sizes };
    const service = new ChmiDailyService();
    await expectKept(() => ask(service), keptMs);
  });

  it('decides at the write whether a month is still written', async () => {
    // The request starts in January, when CHMI still writes December, and ends in February, when it does not.
    vi.setSystemTime(new Date('2027-01-31T23:59:59Z'));
    const answer = mockGet.getMockImplementation() as (url: string) => Promise<unknown>;
    mockGet.mockImplementation(async (url: string) => {
      const body = await answer(url);
      vi.setSystemTime(new Date('2027-02-01T00:00:01Z'));
      return body;
    });
    const service = new ChmiDailyService();
    await service.getMonth(LIBUS, '202612', '12');
    mockGet.mockImplementation(answer);
    vi.setSystemTime(new Date('2027-02-01T20:00:00Z'));
    await service.getMonth(LIBUS, '202612', '12');
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it.each<[string, (service: ChmiDailyService) => Promise<unknown>]>([
    ['measuredStations', (service) => service.getPlaces()],
    ['measuredReadings', (service) => service.getMonthFiles()],
    ['stationHistoryRecent', (service) => service.getMonth(LIBUS, '202612', '')],
    ['stationHistoryClosed', (service) => service.getMonth(LIBUS, '202601', '01')],
    ['stationHistoryClosed', (service) => service.getHistory(LIBUS, 'SRA')]
  ])('takes the time that an answer is kept from the config, under %s', async (name, ask) => {
    const ttl = CacheConfig.ttl as unknown as Record<string, number>;
    const saved = ttl[name] ?? 0;
    ttl[name] = 7 * MINUTE;
    try {
      const service = new ChmiDailyService();
      await expectKept(() => ask(service), 7 * MINUTE);
    } finally {
      ttl[name] = saved;
    }
  });

  it('a file has a key of its station, quantity, month and folder', async () => {
    const service = new ChmiDailyService();
    const asks: Array<() => Promise<unknown>> = [
      () => service.getHistory(LIBUS, 'TMA'), () => service.getHistory(LIBUS, 'TMI'), () => service.getHistory(CHEB, 'TMA'),
      () => service.getMonth(LIBUS, '202611', ''), () => service.getMonth(LIBUS, '202611', '11'), () => service.getMonth(CHEB, '202611', '11'),
      () => service.getMonth(LIBUS, '202511', '11')
    ];
    for (let round = 0; round < 2; round++) for (const ask of asks) await ask();
    expect(mockGet).toHaveBeenCalledTimes(7);
  });

  it.each<[string, (service: ChmiDailyService, id: string) => Promise<unknown>]>([
    ['CSV files', (service, id) => service.getHistory(id, 'TMA')],
    ['month files', (service, id) => service.getMonth(id, '202612', '')]
  ])('keeps 32 %s at most', async (_name, ask) => {
    const service = new ChmiDailyService();
    const id = (n: number): string => `0-203-0-${10_000 + n}`;
    for (let n = 1; n <= 33; n++) await ask(service, id(n));
    await ask(service, id(33));
    expect(mockGet).toHaveBeenCalledTimes(33);
    await ask(service, id(1));
    expect(mockGet).toHaveBeenCalledTimes(34);
  });

  it('a larger timeout never lifts the caps, and a smaller one holds', () => {
    new ChmiDailyService({ timeout: 120_000 });
    expect(mockCreate.mock.calls.map(([config]) => (config as { timeout: number }).timeout)).toEqual([6_000, 6_000, 6_000, 6_000, 10_000, 6_000]);
    mockCreate.mockClear();
    new ChmiDailyService({ timeout: 5_000 });
    expect(mockCreate.mock.calls.map(([config]) => (config as { timeout: number }).timeout)).toEqual(Array(6).fill(5_000));
  });
});
