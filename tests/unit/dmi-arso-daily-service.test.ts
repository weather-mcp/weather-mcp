/**
 * The services for the daily station values of DMI (`src/services/dmiDaily.ts`) and ARSO (`src/services/arsoDaily.ts`): the
 * requests, their keys, how long an answer is kept and what is never sent. `axios` is mocked at `create`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { ArsoDailyService } from '../../src/services/arsoDaily.js';
import { DmiDailyService } from '../../src/services/dmiDaily.js';
import type { DmiDailyRequest } from '../../src/utils/dmiDaily.js';
import { arsoAnswer, arsoFixture } from '../helpers/arsoDailyFixture.js';
import { collection, dmiDaily, dmiHourly, dmiStationList } from '../helpers/dmiDailyFixture.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const NOW = Date.parse('2026-12-30T12:30:00Z');
const HOUR = 3_600_000;
const HIGH: DmiDailyRequest = { stationId: '06186', country: 'DNK', element: 'high', startDate: '2026-12-20', endDate: '2026-12-29' };

const DMI = {
  service: 'DMI', contact: 'the Danish station history service', make: () => new DmiDailyService(), accept: 'application/json', nowMs: NOW,
  timeoutMs: 6_000, secrets: ['opendataapi', '06186', '2026-12', '12.5', 'Landbo']
};
describeGarnishRead(mockGet, mockCreate, {
  ...DMI, operation: 'getStations', label: 'Danish daily station list', client: 0, maxBytes: 8_388_608,
  call: (service: DmiDailyService) => service.getStations('2024-05-01', '2025-05-01'), body: () => dmiStationList(),
  unusable: [['a web page', () => '<html></html>'], ['a short list', () => collection(dmiStationList().features.slice(0, 40))]]
});
describeGarnishRead(mockGet, mockCreate, {
  ...DMI, operation: 'getDays', label: 'Danish daily station values', client: 1, maxBytes: 2_097_152,
  call: (service: DmiDailyService) => service.getDays(HIGH), body: () => dmiDaily('high'),
  unusable: [['a web page', () => '<html></html>'], ['another element', () => dmiDaily('low')]]
});
describeGarnishRead(mockGet, mockCreate, {
  ...DMI, operation: 'getHours', label: 'Danish hourly station values', client: 2, maxBytes: 20_971_520,
  call: (service: DmiDailyService) => service.getHours(HIGH), body: () => dmiHourly('high'),
  unusable: [['a web page', () => '<html></html>'], ['another station', () => dmiHourly('nuuk')]]
});

const ARSO = {
  service: 'ARSO', contact: 'the Slovenian station history service', make: () => new ArsoDailyService(), accept: 'text/xml', nowMs: NOW,
  secrets: ['arso.gov.si', '1895', '2026-12', '46.06', 'Ljubljana']
};
describeGarnishRead(mockGet, mockCreate, {
  ...ARSO, operation: 'getStations', label: 'Slovenian daily station list', client: 0, maxBytes: 524_288, timeoutMs: 5_000,
  call: (service: ArsoDailyService) => service.getStations('2026-12-20', '2026-12-29'), body: () => arsoFixture('stations-2026-12'),
  unusable: [['a web page', () => '<html></html>'], ['a cut body', () => arsoFixture('stations-2026-12').slice(0, 9_000)]]
});
describeGarnishRead(mockGet, mockCreate, {
  ...ARSO, operation: 'getDays', label: 'Slovenian daily station values', client: 1, maxBytes: 524_288, timeoutMs: 20_000,
  call: (service: ArsoDailyService) => service.getDays(['1895'], '2025-12-30', '2026-01-03'), body: () => arsoFixture('new-year-2026'),
  unusable: [['a web page', () => '<html></html>'], ['the form for one day', () => arsoFixture('one-day-form')]]
});

describe('requests, keys and ages', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => ({
      status: 200,
      data: url.endsWith('data.xml') ? arsoAnswer({}) : url.endsWith('locations.xml') ? arsoFixture('stations-2026-12') : url.includes('/station/') ? dmiStationList() : collection([])
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('DMI: one address for each kind, dates and a station number, and no coordinate', async () => {
    const service = new DmiDailyService();
    await service.getStations('2026-12-20', '2026-12-29');
    await service.getHours(HIGH);
    await service.getDays(HIGH);
    expect(mockGet.mock.calls).toEqual([
      ['https://opendataapi.dmi.dk/v2/climateData/collections/station/items', { params: { status: 'Active', datetime: '2026-12-20T00:00:00Z/2026-12-29T23:59:59Z', limit: 10_000 } }],
      ['https://opendataapi.dmi.dk/v2/metObs/collections/observation/items', { params: { stationId: '06186', parameterId: 'temp_max_past1h', datetime: '2026-12-20T00:00:00Z/2026-12-29T23:00:00Z', limit: 10_000 } }],
      ['https://opendataapi.dmi.dk/v2/climateData/collections/stationValue/items', { params: { stationId: '06186', parameterId: 'max_temp_w_date', timeResolution: 'day', datetime: '2026-12-19T23:00:00Z/2026-12-29T00:00:00Z', limit: 1_000 } }]
    ]);
  });

  it('DMI: every part of the question is in the key', async () => {
    const service = new DmiDailyService();
    const others: Array<Partial<DmiDailyRequest>> = [{}, { stationId: '06180' }, { element: 'low' }, { country: 'GRL' }, { startDate: '2026-12-19' }, { endDate: '2026-12-28' }];
    for (const over of [...others, ...others]) await service.getHours({ ...HIGH, ...over });
    expect(mockGet).toHaveBeenCalledTimes(others.length);
  });

  it('ARSO: sorted numbers, the day before the range, and every part in the key', async () => {
    const service = new ArsoDailyService();
    await service.getStations('2026-12-20', '2026-12-29');
    await service.getDays(['1895', '1828'], '2026-12-20', '2026-12-29');
    await service.getDays(['1828', '1895'], '2026-12-20', '2026-12-29');
    expect(mockGet.mock.calls).toEqual([
      ['https://meteo.arso.gov.si/webmet/archive/locations.xml', { params: { lang: 'si', d1: '2026-12-20', d2: '2026-12-29', type: '1,2,3,4' } }],
      ['https://meteo.arso.gov.si/webmet/archive/data.xml', { params: { lang: 'si', vars: '36,38,85', group: 'dailyData0', type: 'daily', id: '1828,1895', d1: '2026-12-19', d2: '2026-12-29' } }]
    ]);
    await service.getDays(['1828'], '2026-12-20', '2026-12-29');
    await service.getDays(['1828', '1895'], '2026-12-21', '2026-12-29');
    await service.getDays(['1828', '1895'], '2026-12-20', '2026-12-28');
    expect(mockGet).toHaveBeenCalledTimes(5);
  });

  it.each([['60 days ago', '2026-10-31', 1], ['61 days ago', '2026-10-30', 24]])('keeps values of a range that ended %s for the right time', async (_name, endDate, hours) => {
    const dmi = new DmiDailyService();
    const arso = new ArsoDailyService();
    const ask = async (): Promise<void> => {
      await dmi.getDays({ ...HIGH, startDate: '2026-10-20', endDate });
      await dmi.getHours({ ...HIGH, startDate: '2026-10-20', endDate });
      await arso.getDays(['1895'], '2026-10-20', endDate);
    };
    await ask();
    vi.setSystemTime(NOW + hours * HOUR - 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(3);
    vi.setSystemTime(NOW + hours * HOUR + 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(6);
  });

  type ListCase = [string, () => { getStations(from: string, to: string): Promise<unknown[]> }, () => unknown, () => unknown];
  const DAMAGES: Array<[string, Record<string, unknown>]> = [
    ['no elements', { parameterId: null }],
    ['an element that is no text', { parameterId: [null, 'max_temp_w_date'] }],
    ['a period that ends before it starts', { validTo: '1990-01-01T00:00:00Z' }],
    ['no number', { stationId: null }]
  ];
  it.each<ListCase>([
    ...DAMAGES.map(([damage, over]): ListCase => [`DMI, ${damage}`, () => new DmiDailyService(), () => dmiStationList('2026-12'), () => {
      const body = dmiStationList('2026-12');
      Object.assign(body.features.find(({ properties }) => properties.stationId === '06186')!.properties, over);
      return body;
    }]),
    ['ARSO, no place', () => new ArsoDailyService(), () => arsoFixture('stations-2026-12'), () => arsoFixture('stations-2026-12').replace(/_1895:\{[^}]*\}/, '_1895:{ name:"bad", lat:null}')],
    ['ARSO, an unknown kind', () => new ArsoDailyService(), () => arsoFixture('stations-2026-12'), () => arsoFixture('stations-2026-12').replace(/(_1828:\{[^}]*type:)4/, '$199')]
  ])('%s: keeps a list with a damaged entry for 10 minutes and a whole one for 12 hours', async (_name, make, whole, damaged) => {
    const service = make();
    const ask = () => service.getStations('2026-12-20', '2026-12-29');
    mockGet.mockImplementationOnce(async () => ({ status: 200, data: damaged() })).mockImplementation(async () => ({ status: 200, data: whole() }));
    const { length } = await ask();
    vi.setSystemTime(NOW + HOUR / 6 - 1);
    expect(await ask()).toHaveLength(length);
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + HOUR / 6 + 1);
    expect(await ask()).toHaveLength(length + 1);
    expect(mockGet).toHaveBeenCalledTimes(2);
    vi.setSystemTime(NOW + HOUR / 6 + 12 * HOUR);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(2);
    vi.setSystemTime(NOW + HOUR / 6 + 12 * HOUR + 2);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('sends nothing that is no number or no date', async () => {
    const dmi = new DmiDailyService();
    const arso = new ArsoDailyService();
    const danish = 'Danish daily station request is not usable';
    const slovenian = 'Slovenian daily station request is not usable';
    await expect(dmi.getHours({ ...HIGH, stationId: '1/2' })).rejects.toThrow(danish);
    await expect(dmi.getDays({ ...HIGH, endDate: '2026-02-30' })).rejects.toThrow(danish);
    await expect(dmi.getStations('2026-12-29', '2026-12-20')).rejects.toThrow(danish);
    await expect(arso.getStations('x', '2026-12-20')).rejects.toThrow(slovenian);
    for (const ids of [[], ['1', '2', '3'], ['1,2'], ['1&x']]) await expect(arso.getDays(ids, '2026-12-20', '2026-12-29')).rejects.toThrow(slovenian);
    await expect(arso.getDays(['1'], '2026-12-29', '2026-12-20')).rejects.toThrow(slovenian);
    expect(mockGet).not.toHaveBeenCalled();
  });
});
