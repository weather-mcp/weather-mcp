/**
 * The service for the daily station values of the Japan Meteorological Agency (`src/services/jmaDaily.ts`): the requests,
 * the pause between them, how long a page is kept and what is never sent. `axios` is mocked at `create`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { JmaDailyService } from '../../src/services/jmaDaily.js';
import type { JmaDailyRequest } from '../../src/utils/jmaDaily.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';
import { OSAKA_DECEMBER, jmaPage, madeJmaPage } from '../helpers/jmaDailyFixture.js';

const NOW = Date.parse('2026-12-30T12:30:00Z');
const HOUR = 3_600_000;

describeGarnishRead(mockGet, mockCreate, {
  service: 'JmaDaily', contact: 'the Japanese station history service', label: 'Japanese daily station values', operation: 'getMonth',
  // The contract holds the monotonic clock still, so a pause would never end.
  make: () => new JmaDailyService({ minIntervalMs: 0 }),
  accept: 'text/html', nowMs: NOW, client: 0, maxBytes: 524_288, timeoutMs: 6_000,
  secrets: ['jma.go.jp', '47772', '2026-12', '34.6', '大阪'],
  call: (service: JmaDailyService) => service.getMonth(OSAKA_DECEMBER), body: () => jmaPage('osaka-2026-12'),
  unusable: [['a web page', () => '<html></html>'], ['another month', () => jmaPage('osaka-2026-12').replaceAll('month=12', 'month=11')], ['JSON', () => ({})]]
});

describe('requests, the pause and ages', () => {
  const pageFor = (params: Record<string, string>): string =>
    madeJmaPage({ stationId: params.block_no!, area: params.prec_no!, month: `${params.year}-${params.month!.padStart(2, '0')}` });
  beforeEach(() => {
    mockGet.mockReset();
    mockCreate.mockClear();
    mockGet.mockImplementation(async (_url: string, { params }: { params: Record<string, string> }) => ({ status: 200, data: pageFor(params) }));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends the numbers of a station and a month, and no coordinate', async () => {
    const service = new JmaDailyService({ minIntervalMs: 0 });
    await service.getMonth(OSAKA_DECEMBER);
    await service.getMonth({ stationId: '0390', area: '46', month: '2019-10' });
    expect(mockGet.mock.calls).toEqual([
      ['https://www.data.jma.go.jp/stats/etrn/view/daily_s1.php', { params: { prec_no: '62', block_no: '47772', year: '2026', month: '12', day: '', view: '' } }],
      ['https://www.data.jma.go.jp/stats/etrn/view/daily_a1.php', { params: { prec_no: '46', block_no: '0390', year: '2019', month: '10', day: '', view: '' } }]
    ]);
  });

  it('starts two requests at least a second apart, and the transport never sends one twice', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: NOW });
    const service = new JmaDailyService();
    const both = Promise.all([service.getMonth(OSAKA_DECEMBER), service.getMonth({ ...OSAKA_DECEMBER, month: '2026-11' })]);
    await vi.advanceTimersByTimeAsync(999);
    expect(mockGet).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mockGet).toHaveBeenCalledTimes(2);
    await both;
    expect(mockCreate.mock.calls[0]![0]).toMatchObject({ repeatOnReset: false });
  });

  it.each([['December', '2026-12', HOUR], ['November', '2026-11', HOUR], ['October', '2026-10', 24 * HOUR]])('keeps a page of %s for the right time', async (_name, month, ms) => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    const service = new JmaDailyService({ minIntervalMs: 0 });
    const ask = (): Promise<unknown> => service.getMonth({ ...OSAKA_DECEMBER, month });
    await ask();
    vi.setSystemTime(NOW + ms - 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + ms + 1);
    await ask();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('keeps the pages of two stations and two months apart', async () => {
    const service = new JmaDailyService({ minIntervalMs: 0 });
    const others: Array<Partial<JmaDailyRequest>> = [{}, { stationId: '47773' }, { month: '2026-11' }];
    for (const over of [...others, ...others]) await service.getMonth({ ...OSAKA_DECEMBER, ...over });
    expect(mockGet).toHaveBeenCalledTimes(others.length);
  });

  it('sends nothing for a number or a month that it does not know', async () => {
    const service = new JmaDailyService({ minIntervalMs: 0 });
    for (const over of [{ stationId: '4777&' }, { area: '6' }, { month: '2026-00' }]) {
      await expect(service.getMonth({ ...OSAKA_DECEMBER, ...over })).rejects.toThrow('Japanese daily station request is not usable');
    }
    expect(mockGet).not.toHaveBeenCalled();
  });
});
