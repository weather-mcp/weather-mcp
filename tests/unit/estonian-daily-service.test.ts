/**
 * The service for the daily station values of the Estonian Environment Agency (`src/services/estonianDaily.ts`): the requests,
 * their keys, how long an answer is kept and what is never sent. `axios` is mocked at `create`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { EstonianDailyService } from '../../src/services/estonianDaily.js';
import { estonianDailyParams, type EstonianDailyRequest } from '../../src/utils/estonianDaily.js';
import { estonianFixture, estonianRow, type EstonianRow } from '../helpers/estonianDailyFixture.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const NOW = Date.parse('2026-12-30T12:30:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const RAIN: EstonianDailyRequest = { stationId: 'AJVORU01', product: 'precip', startDate: '2026-11-01', endDate: '2026-11-30' };

const COMMON = {
  service: 'Keskkonnaagentuur', contact: 'the Estonian station history service', make: () => new EstonianDailyService(),
  accept: 'application/json', nowMs: NOW, secrets: ['envir.ee', 'AJVORU01', '2026-11', '57.8', 'Võru']
};
describeGarnishRead(mockGet, mockCreate, {
  ...COMMON, operation: 'getStations', label: 'Estonian daily station list', client: 0, maxBytes: 524_288, timeoutMs: 6_000,
  call: (service: EstonianDailyService) => service.getStations(), body: () => estonianFixture('stations'),
  unusable: [['a web page', () => '<html></html>'], ['a short list', () => estonianFixture('stations').slice(0, 9)]]
});
describeGarnishRead(mockGet, mockCreate, {
  ...COMMON, operation: 'getDays', label: 'Estonian daily station values', client: 1, maxBytes: 2_097_152, timeoutMs: 10_000,
  call: (service: EstonianDailyService) => service.getDays(RAIN), body: () => estonianFixture('voru-precip-2026-11-to-12').filter(({ kuu }) => kuu === 11),
  unusable: [['a web page', () => '<html></html>'], ['another product', () => [estonianRow('AJVORU01', '2026-11-01', 'DTAX', 1)]]]
});

describe('requests, keys and ages', () => {
  let values: EstonianRow[];
  let stations: EstonianRow[];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    values = [];
    stations = estonianFixture('stations');
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('f_kliima_paev') ? values : stations }));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('one address for each kind, a station code and months, and no coordinate', async () => {
    const service = new EstonianDailyService();
    await service.getStations();
    await service.getDays(RAIN);
    expect(mockGet.mock.calls).toEqual([
      ['https://keskkonnaandmed.envir.ee/f_kliima_jaam_vaatlus', {
        params: {
          select: 'jaam_kood,jaam_nimi,jaam_periood_algus,jaam_periood_lopp,laiuskraad,pikkuskraad,korgus_merepinnast_m',
          element_kood: 'in.(DTAX,DTAN,DPREC)', order: 'jaam_periood_algus', limit: 20_000
        }
      }],
      ['https://keskkonnaandmed.envir.ee/f_kliima_paev', { params: estonianDailyParams(RAIN) }]
    ]);
  });

  it('refuses a part of the rows, and keeps nothing of it', async () => {
    const service = new EstonianDailyService();
    const reads: Array<[() => Promise<unknown>, string]> = [
      [() => service.getStations(), 'Estonian daily station list returned an unusable response'],
      [() => service.getDays(RAIN), 'Estonian daily station values returned an unusable response']
    ];
    for (const [read, message] of reads) {
      mockGet.mockImplementationOnce(async (url: string) => ({ status: 206, data: url.endsWith('f_kliima_paev') ? values : stations }));
      await expect(read()).rejects.toThrow(message);
      await read();
    }
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it('every part of the question is in the key', async () => {
    const service = new EstonianDailyService();
    const others: Array<Partial<EstonianDailyRequest>> = [{}, { stationId: 'AJTART01' }, { product: 'temperature' }, { startDate: '2026-11-02' }, { endDate: '2026-11-29' }];
    for (const over of [...others, ...others]) await service.getDays({ ...RAIN, ...over });
    expect(mockGet).toHaveBeenCalledTimes(others.length);
  });

  it.each([['60 days ago', '2026-10-31', HOUR], ['61 days ago', '2026-10-30', 24 * HOUR], ['with no row', '2026-10-30', 10 * MINUTE]])(
    'keeps values of a range that ended %s for the right time', async (name, endDate, ms) => {
      const service = new EstonianDailyService();
      const ask = (): Promise<unknown> => service.getDays({ ...RAIN, startDate: '2026-10-20', endDate });
      values = name === 'with no row' ? [] : [estonianRow('AJVORU01', '2026-10-25', 'DPREC', 1)];
      await ask();
      vi.setSystemTime(NOW + ms - 1);
      await ask();
      expect(mockGet).toHaveBeenCalledTimes(1);
      vi.setSystemTime(NOW + ms + 1);
      await ask();
      expect(mockGet).toHaveBeenCalledTimes(2);
    }
  );

  it.each([['a whole list', false, 12 * HOUR], ['a list with a damaged row', true, 10 * MINUTE]])('keeps %s for the right time', async (_name, isDamaged, ms) => {
    if (isDamaged) stations[0] = { ...stations[0], laiuskraad: null };
    const service = new EstonianDailyService();
    await service.getStations();
    vi.setSystemTime(NOW + ms - 1);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + ms + 1);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('sends nothing for a code or a range that it does not know', async () => {
    const service = new EstonianDailyService();
    for (const over of [{ stationId: 'AJ),X' }, { startDate: '2026-11-31' }, { startDate: '2026-12-01' }, { endDate: 'today' }]) {
      await expect(service.getDays({ ...RAIN, ...over })).rejects.toThrow('Estonian daily station request is not usable');
    }
    expect(mockGet).not.toHaveBeenCalled();
  });
});
