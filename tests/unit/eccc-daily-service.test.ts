/**
 * The service for the Canadian daily station values (`src/services/ecccDaily.ts`): the requests, their keys, how long an
 * answer is kept and what is never sent. `axios` is mocked at `create`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { EcccDailyService } from '../../src/services/ecccDaily.js';
import type { EcccDailyRequest } from '../../src/utils/ecccDaily.js';
import { ecccDays, ecccStationList, madeStation, wholeBody } from '../helpers/ecccDailyFixture.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const NOW = Date.parse('2026-12-30T19:00:00Z');
const HOUR = 3_600_000;
const NOVEMBER: EcccDailyRequest = { stationId: '6158355', startDate: '2026-11-01', endDate: '2026-11-30' };

const ECCC = {
  service: 'EcccDaily', contact: 'the Canadian station history service', make: () => new EcccDailyService(), accept: 'application/json', nowMs: NOW,
  timeoutMs: 10_000, secrets: ['weather.gc.ca', '6158355', '2026-11', '43.6', 'TORONTO']
};
describeGarnishRead(mockGet, mockCreate, {
  ...ECCC, operation: 'getStations', label: 'Canadian daily station list', client: 0, maxBytes: 25_165_824,
  call: (service: EcccDailyService) => service.getStations(), body: () => ecccStationList(),
  unusable: [['a web page', () => '<html></html>'], ['a cut list', () => ({ ...ecccStationList(), numberMatched: 8_424 })]]
});
describeGarnishRead(mockGet, mockCreate, {
  ...ECCC, operation: 'getDays', label: 'Canadian daily station values', client: 1, maxBytes: 2_097_152,
  call: (service: EcccDailyService) => service.getDays(NOVEMBER), body: () => ecccDays('toronto-2026-11'),
  unusable: [['a web page', () => '<html></html>'], ['another station', () => ecccDays('halifax-1960-01')]]
});

describe('requests, keys and ages', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.includes('climate-stations') ? ecccStationList() : wholeBody([]) }));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends a station number and dates, and no coordinate', async () => {
    const service = new EcccDailyService();
    await service.getStations();
    await service.getDays(NOVEMBER);
    expect(mockGet.mock.calls).toEqual([
      ['https://api.weather.gc.ca/collections/climate-stations/items', { params: {
        f: 'json', limit: 10_000, properties: 'STATION_NAME,CLIMATE_IDENTIFIER,STATION_TYPE,ELEVATION,DLY_FIRST_DATE,DLY_LAST_DATE,HLY_FIRST_DATE,HLY_LAST_DATE'
      } }],
      ['https://api.weather.gc.ca/collections/climate-daily/items', { params: {
        f: 'json', CLIMATE_IDENTIFIER: '6158355', datetime: '2026-11-01/2026-11-30', limit: 31, skipGeometry: true,
        properties: 'CLIMATE_IDENTIFIER,LOCAL_DATE,MAX_TEMPERATURE,MAX_TEMPERATURE_FLAG,MIN_TEMPERATURE,MIN_TEMPERATURE_FLAG,TOTAL_PRECIPITATION,TOTAL_PRECIPITATION_FLAG'
      } }]
    ]);
  });

  it('every part of the question is in the key', async () => {
    const service = new EcccDailyService();
    const others: Array<Partial<EcccDailyRequest>> = [{}, { stationId: '6158731' }, { startDate: '2026-11-02' }, { endDate: '2026-11-29' }];
    for (const over of [...others, ...others]) await service.getDays({ ...NOVEMBER, ...over });
    expect(mockGet).toHaveBeenCalledTimes(others.length);
  });

  it.each([['60 days ago', '2026-10-31', 1], ['61 days ago', '2026-10-30', 24]])('keeps values of a range that ended %s for the right time', async (_name, endDate, hours) => {
    const service = new EcccDailyService();
    const ask = () => service.getDays({ ...NOVEMBER, startDate: '2026-10-20', endDate });
    await ask();
    vi.setSystemTime(NOW + hours * HOUR - 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + hours * HOUR + 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('keeps a list with a damaged entry for 10 minutes and a whole one for 12 hours', async () => {
    const service = new EcccDailyService();
    mockGet.mockImplementationOnce(async () => ({ status: 200, data: ecccStationList([madeStation('1000001', 50, -100, { STATION_TYPE: null })]) }));
    expect(await service.getStations()).toHaveLength(5_000);
    vi.setSystemTime(NOW + HOUR / 6 - 1);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + HOUR / 6 + 1);
    expect(await service.getStations()).toHaveLength(5_021);
    vi.setSystemTime(NOW + HOUR / 6 + 12 * HOUR);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(2);
    vi.setSystemTime(NOW + HOUR / 6 + 12 * HOUR + 2);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('refuses a part of an answer (206), and asks again', async () => {
    const service = new EcccDailyService();
    mockGet.mockImplementationOnce(async () => ({ status: 206, data: ecccStationList() }));
    await expect(service.getStations()).rejects.toThrow();
    await expect(service.getStations()).resolves.not.toHaveLength(0);
    mockGet.mockImplementationOnce(async () => ({ status: 206, data: ecccDays('toronto-2026-11') }));
    await expect(service.getDays(NOVEMBER)).rejects.toThrow();
    mockGet.mockImplementationOnce(async () => ({ status: 200, data: ecccDays('toronto-2026-11') }));
    await expect(service.getDays(NOVEMBER)).resolves.toHaveLength(30);
  });

  it('sends nothing that is no station number or no date', async () => {
    const service = new EcccDailyService();
    for (const over of [{ stationId: '61/8355' }, { stationId: '6158355&x=1' }, { endDate: '2026-02-30' }, { endDate: '2026-10-01' }]) {
      await expect(service.getDays({ ...NOVEMBER, ...over })).rejects.toThrow('Canadian daily station request is not usable');
    }
    expect(mockGet).not.toHaveBeenCalled();
  });
});
