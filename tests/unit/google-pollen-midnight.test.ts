import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GooglePollenService } from '../../src/services/googlePollen.js';
import type { GooglePollenDailyInfo } from '../../src/types/googlePollen.js';
import { logger } from '../../src/utils/logger.js';

/**
 * Google sends the pollen of one day, and the answer is shown as "for today". So a stored answer ends at local
 * midnight, also when the six hours of its cache entry are not over.
 */

const KANSAS_CITY = [39.1, -94.58] as const;

const day = (value: number): GooglePollenDailyInfo => ({
  pollenTypeInfo: [{ code: 'GRASS', displayName: 'Grass', indexInfo: { value } }]
});

describe('a stored pollen answer and local midnight', () => {
  const get = vi.fn();
  let service: GooglePollenService;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    get.mockReset();
    service = new GooglePollenService({ apiKey: 'test' });
    (service as unknown as { client: { get: typeof get } }).client = { get };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const answerOnce = (value: number): unknown => get.mockResolvedValueOnce({ data: { dailyInfo: [day(value)] } });
  const ask = async (utc: string, [latitude, longitude]: readonly [number, number] = KANSAS_CITY): Promise<number | undefined> => {
    vi.setSystemTime(new Date(utc));
    return (await service.getCurrentPollen(latitude, longitude))?.pollenTypeInfo?.[0]?.indexInfo?.value;
  };

  it('is asked for again on the next local day', async () => {
    answerOnce(5);
    answerOnce(1);
    expect(await ask('2026-08-19T02:30:00Z')).toBe(5); // 9:30 PM on the 18th
    expect(await ask('2026-08-19T04:59:00Z')).toBe(5); // 11:59 PM
    expect(get).toHaveBeenCalledTimes(1);
    expect(await ask('2026-08-19T05:00:00Z')).toBe(1); // midnight
    expect(await ask('2026-08-19T08:00:00Z')).toBe(1); // 3 AM, from the new entry
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('is kept over midnight UTC while the local day goes on', async () => {
    answerOnce(5);
    expect(await ask('2026-08-18T23:30:00Z')).toBe(5);
    expect(await ask('2026-08-19T00:30:00Z')).toBe(5);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('the day is that of the place, east of Greenwich too', async () => {
    answerOnce(5);
    answerOnce(1);
    const tokyo = [35.68, 139.69] as const;
    expect(await ask('2026-08-18T14:00:00Z', tokyo)).toBe(5); // 11 PM
    expect(await ask('2026-08-18T15:30:00Z', tokyo)).toBe(1); // 12:30 AM
  });

  it('an answer that was on its way over midnight is not used again', async () => {
    get.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date('2026-08-19T05:00:02Z'));
      return { data: { dailyInfo: [day(5)] } };
    });
    answerOnce(1);
    await ask('2026-08-19T04:59:58Z');
    expect(await ask('2026-08-19T05:01:00Z')).toBe(1);
  });

  it('a failed second request is a failure and never the old day', async () => {
    answerOnce(5);
    get.mockRejectedValueOnce(new Error('refused'));
    expect(await ask('2026-08-19T02:30:00Z')).toBe(5);
    await expect(ask('2026-08-19T05:10:00Z')).rejects.toThrow();
  });

  it('"no data here" says nothing about a day, so it is kept for the whole six hours', async () => {
    get.mockResolvedValueOnce({ data: { dailyInfo: [] } });
    expect(await ask('2026-08-19T02:30:00Z')).toBeUndefined();
    expect(await ask('2026-08-19T05:10:00Z')).toBeUndefined();
    expect(get).toHaveBeenCalledTimes(1);
  });
});
