import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { GooglePollenService } from '../../src/services/googlePollen.js';
import type { GooglePollenDailyInfo } from '../../src/types/googlePollen.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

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
    return (await service.getCurrentPollen(latitude, longitude))?.daily.pollenTypeInfo?.[0]?.indexInfo?.value;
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
    answerOnce(1);
    expect(await ask('2026-08-19T02:30:00.000Z')).toBeUndefined();
    expect(await ask('2026-08-19T08:29:59.999Z')).toBeUndefined();
    expect(get).toHaveBeenCalledTimes(1);
    expect(await ask('2026-08-19T08:30:00.001Z')).toBe(1);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['an empty answer', []],
    ['an answer with a value', [day(5)]],
  ])('%s from before midnight that comes late does not replace the one of the new day', async (_name, dailyInfo) => {
    let release: (answer: unknown) => void = () => undefined;
    get.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    answerOnce(1);
    const late = ask('2026-08-19T04:59:59Z');
    expect(await ask('2026-08-19T05:00:01Z')).toBe(1);
    release({ data: { dailyInfo } });
    expect(await late).toBe(dailyInfo.length > 0 ? 5 : undefined);
    expect(await ask('2026-08-19T05:00:02Z')).toBe(1);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('an empty answer that crossed midnight is not kept', async () => {
    get.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date('2026-08-19T05:00:01Z'));
      return { data: { dailyInfo: [] } };
    });
    answerOnce(1);
    expect(await ask('2026-08-19T04:59:59Z')).toBeUndefined();
    expect(await ask('2026-08-19T05:00:02Z')).toBe(1);
  });

  describe('in the report', () => {
    const report = async (
      utc: string,
      timezone: string | undefined,
      [latitude, longitude]: readonly [number, number] = KANSAS_CITY,
      smoke?: Promise<null>
    ): Promise<string> => {
      vi.setSystemTime(new Date(utc));
      const air = { timezone, elevation: 0, current: { time: '2026-08-18T20:00', us_aqi: 35 } };
      return textOf(await handleGetAirQuality(
        { latitude, longitude },
        { getAirQuality: async () => air } as never,
        {} as never,
        {} as never,
        service,
        undefined, undefined, undefined, undefined, undefined,
        smoke && ({ getForecast: () => smoke } as never)
      ));
    };

    // The coordinates give Europe/Stockholm, an hour behind: midnight there is 22:00Z.
    const KILPISJARVI = [69.05, 20.79] as const;

    it('the day ends at midnight in the time zone that the report names', async () => {
      answerOnce(5);
      answerOnce(1);
      expect(await report('2026-08-18T20:59:59Z', 'Europe/Helsinki', KILPISJARVI)).toContain('**Grass:** 5');
      const next = await report('2026-08-18T21:00:00Z', 'Europe/Helsinki', KILPISJARVI);
      expect(next).toContain('Europe/Helsinki');
      expect(next).toContain('**Grass:** 1');
    });

    it.each([undefined, 'Not/AZone'])('with the zone %s it is that of the coordinates', async zone => {
      answerOnce(5);
      answerOnce(1);
      await report('2026-08-18T20:59:59Z', zone, KILPISJARVI);
      expect(await report('2026-08-18T21:59:59Z', zone, KILPISJARVI)).toContain('**Grass:** 5');
      expect(await report('2026-08-18T22:00:00Z', zone, KILPISJARVI)).toContain('**Grass:** 1');
    });

    it.each([
      ['2026-08-19T04:59:59.999Z', true],
      ['2026-08-19T05:00:00.000Z', false],
    ])('a stored day in a report that waits for another section until %s: shown is %s', async (end, shown) => {
      answerOnce(5);
      await report('2026-08-19T04:55:00Z', 'America/Chicago');

      let release: (answer: null) => void = () => undefined;
      const held = report('2026-08-19T04:59:59Z', 'America/Chicago', KANSAS_CITY, new Promise(resolve => { release = resolve; }));
      await new Promise(setImmediate);
      vi.setSystemTime(new Date(end));
      release(null);

      const text = await held;
      expect(text.includes('**Grass:** 5')).toBe(shown);
      expect(text.includes('for today')).toBe(shown);
      expect(text).toContain('America/Chicago');
      expect(get).toHaveBeenCalledTimes(1);
    });
  });
});
