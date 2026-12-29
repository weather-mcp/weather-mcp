/**
 * The service for DWD's daily station values (`src/services/dwdDaily.ts`): the four reads, their paths and keys, how long
 * each is kept and what is never kept. `axios` is mocked at `create`, so no socket is opened.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { CacheConfig } from '../../src/config/cache.js';
import { DwdDailyService } from '../../src/services/dwdDaily.js';
import { logger } from '../../src/utils/logger.js';
import { isoDayNumber } from '../../src/utils/stationHistoryTable.js';
import { dwdIndexPage, dwdStationList, eachDay, madeZip, recordedZip } from '../helpers/dwdDailyFixture.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const NOW = Date.parse('2026-12-28T20:00:00Z');
const HOUR = 3_600_000;
const ROOT = 'https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/daily/kl';
const LIST = `${ROOT}/recent/KL_Tageswerte_Beschreibung_Stationen.txt`;
const INDEX = `${ROOT}/historical/`;
const RECENT = `${ROOT}/recent/tageswerte_KL_00433_akt.zip`;
const HISTORICAL = `${ROOT}/historical/tageswerte_KL_00433_19480101_20251231_hist.zip`;
const FILE = { stationId: '00433', firstDay: isoDayNumber('1948-01-01') ?? 0, lastDay: isoDayNumber('2025-12-31') ?? 0 };

const COMMON = {
  service: 'DWD',
  contact: 'the German station history service',
  make: () => new DwdDailyService(),
  timeoutMs: 6_000,
  secrets: ['opendata.dwd', 'Tempelhof', '00433', '52.4', '19480101']
};
const WEB_PAGE: [string, () => unknown] = ['a web page', () => Buffer.from('<!DOCTYPE html><html></html>')];

describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getStations',
  label: 'German daily station list',
  call: (service: DwdDailyService) => service.getStations(),
  body: () => dwdStationList(),
  client: 0,
  maxBytes: 16_777_216,
  accept: 'text/plain',
  unusable: [WEB_PAGE, ['half a list', () => dwdStationList(699)]]
});

describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getIndex',
  label: 'German daily file index',
  call: (service: DwdDailyService) => service.getIndex(),
  body: () => dwdIndexPage(),
  client: 1,
  maxBytes: 2_097_152,
  accept: 'text/html',
  unusable: [WEB_PAGE, ['half an index', () => dwdIndexPage(599)], ['a cut page', () => dwdIndexPage().subarray(0, 150_000)]]
});

describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getRecent',
  label: 'German daily station file (recent)',
  call: (service: DwdDailyService) => service.getRecent('00433'),
  body: () => recordedZip('recent-00433'),
  client: 2,
  maxBytes: 16_777_216,
  accept: 'application/zip',
  unusable: [WEB_PAGE, ['a cut zip', () => recordedZip('recent-00433').subarray(0, 9_000)], ['the file of another station', () => recordedZip('historical-00435')]]
});

describeGarnishRead(mockGet, mockCreate, {
  ...COMMON,
  operation: 'getHistorical',
  label: 'German daily station file (historical)',
  call: (service: DwdDailyService) => service.getHistorical(FILE),
  body: () => recordedZip('historical-00433'),
  client: 3,
  maxBytes: 16_777_216,
  accept: 'application/zip',
  unusable: [WEB_PAGE]
});

describe('DwdDailyService', () => {
  let bodies: Record<string, () => unknown>;
  const urls = (): string[] => mockGet.mock.calls.map(([url]) => String(url));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    bodies = {
      [LIST]: () => dwdStationList(),
      [INDEX]: () => dwdIndexPage(),
      [RECENT]: () => recordedZip('recent-00433'),
      [HISTORICAL]: () => recordedZip('historical-00433')
    };
    mockCreate.mockClear();
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => {
      const body = bodies[url];
      if (body === undefined) throw Object.assign(new Error('not found'), { isAxiosError: true, response: { status: 404 } });
      return { status: 200, data: body() };
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for the four paths, as bytes and with no parameter', async () => {
    const service = new DwdDailyService();
    await service.getStations();
    await service.getIndex();
    await service.getRecent('00433');
    await service.getHistorical(FILE);
    expect(mockGet.mock.calls).toEqual(
      [LIST, INDEX, RECENT, HISTORICAL].map((url) => [url, { params: {}, responseType: 'arraybuffer' }])
    );
  });

  it.each<[string, number, (service: DwdDailyService) => Promise<unknown>]>([
    ['the station list', 12, (service) => service.getStations()],
    ['the index', 12, (service) => service.getIndex()],
    ['a recent file', 1, (service) => service.getRecent('00433')],
    ['a historical file', 24, (service) => service.getHistorical(FILE)]
  ])('keeps %s for %i h', async (_name, hours, call) => {
    const service = new DwdDailyService();
    await call(service);
    vi.setSystemTime(NOW + hours * HOUR - 1);
    await call(service);
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + hours * HOUR + 1);
    await call(service);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each<[string, string, (service: DwdDailyService) => Promise<{ readable: number }>, (size: number) => Buffer, number]>([
    ['station list', LIST, (service) => service.getStations(), dwdStationList, 1_300],
    ['index', INDEX, (service) => service.getIndex(), dwdIndexPage, 1_200]
  ])('keeps a short %s for 10 minutes and a whole one for 12 hours', async (_name, url, call, make, whole) => {
    const service = new DwdDailyService();
    bodies[url] = () => make(whole - 1);
    expect((await call(service)).readable).toBe(whole - 1);
    bodies[url] = () => make(whole);
    vi.setSystemTime(NOW + 10 * 60_000 - 1);
    expect((await call(service)).readable).toBe(whole - 1);
    const later = NOW + 10 * 60_000 + 1;
    vi.setSystemTime(later);
    expect((await call(service)).readable).toBe(whole);
    vi.setSystemTime(later + 12 * HOUR - 1);
    await call(service);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('keeps 32 files of a period at most', async () => {
    const service = new DwdDailyService();
    // The same station under other names: only the days in the name differ.
    const file = (i: number) => ({ ...FILE, firstDay: FILE.firstDay + i });
    const read = async (i: number): Promise<void> => {
      await service.getHistorical(file(i));
    };
    mockGet.mockImplementation(async () => ({ status: 200, data: recordedZip('historical-00433') }));
    for (let i = 0; i <= 32; i++) await read(i);
    await read(32);
    expect(mockGet).toHaveBeenCalledTimes(33);
    await read(0);
    expect(mockGet).toHaveBeenCalledTimes(34);
  });

  it.each<[string, (service: DwdDailyService) => Promise<unknown>]>([
    ['stationHistoryRecent', (service) => service.getRecent('00433')],
    ['stationHistoryClosed', (service) => service.getHistorical(FILE)]
  ])('takes the time that a file is kept from the config, under %s', async (name, ask) => {
    const ttl = CacheConfig.ttl as unknown as Record<string, number>;
    const saved = ttl[name];
    ttl[name] = 7 * 60_000;
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: recordedZip(url.endsWith('_akt.zip') ? 'recent-00433' : 'historical-00433') }));
    try {
      const service = new DwdDailyService();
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

  it('keeps 32 recent files at most', async () => {
    const service = new DwdDailyService();
    const id = (i: number): string => String(i + 1).padStart(5, '0');
    const file = { period: 'recent' as const, days: eachDay('2026-12-01', '2026-12-10', { high: 5, low: 1, rain: 1 }), places: [{ lat: 50, lon: 10, height: 100 }] };
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: madeZip({ ...file, id: /KL_(\d{5})_akt/.exec(url)?.[1] ?? '' }) }));
    const read = async (i: number): Promise<void> => {
      // A file of another number is refused, so every one is made for its own.
      await service.getRecent(id(i));
    };
    for (let i = 0; i <= 32; i++) await read(i);
    await read(32);
    expect(mockGet).toHaveBeenCalledTimes(33);
    await read(0);
    expect(mockGet).toHaveBeenCalledTimes(34);
  });

  it('a file that is not there never rests the source: each of ten is asked for, and then one that is there', async () => {
    const service = new DwdDailyService();
    for (let i = 1; i <= 10; i++) {
      await expect(service.getRecent(`0000${i % 10}`)).rejects.toThrow('German daily station file (recent) returned status 404');
    }
    expect((await service.getRecent('00433')).days.length).toBeGreaterThan(50);
    expect(mockGet).toHaveBeenCalledTimes(11);
  });

  it('a number or a day that is not one never reaches a URL', async () => {
    const service = new DwdDailyService();
    for (const id of ['433', '../00', '004333', '']) {
      await expect(service.getRecent(id)).rejects.toThrow('German station number is not usable');
      await expect(service.getHistorical({ ...FILE, stationId: id })).rejects.toThrow('German station file is not usable');
    }
    await expect(service.getHistorical({ ...FILE, lastDay: Infinity })).rejects.toThrow('German station file is not usable');
    expect(urls()).toEqual([]);
  });

  it('with the cache off, two calls make two requests', async () => {
    const saved = CacheConfig.enabled;
    (CacheConfig as { enabled: boolean }).enabled = false;
    try {
      const service = new DwdDailyService();
      for (let i = 0; i < 2; i++) await service.getRecent('00433');
      expect(mockGet).toHaveBeenCalledTimes(2);
    } finally {
      (CacheConfig as { enabled: boolean }).enabled = saved;
    }
  });
});
