/** MET Norway's series starts at the running hour: the values of today are those of the hours left, and the day says so. */
import { describe, it, expect, vi } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { aggregateMetnoDaily } from '../../src/utils/metnoParse.js';
import type { MetnoForecastResponse } from '../../src/types/metno.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const TOKYO = { latitude: 35.6762, longitude: 139.6503 };
const HOUR = 3_600_000;

/** Hourly steps from `start`; `leaveOut` drops some. */
function series(start: string, count: number, leaveOut: (iso: string) => boolean = () => false): MetnoForecastResponse {
  const times = Array.from({ length: count }, (_, i) => new Date(Date.parse(start) + i * HOUR).toISOString().replace('.000', ''));
  return {
    properties: {
      timeseries: times.filter(t => !leaveOut(t)).map(time => ({
        time, data: { instant: { details: { air_temperature: 11, wind_speed: 3 } }, next_1_hours: { details: { precipitation_amount: 0 } } }
      }))
    }
  } as unknown as MetnoForecastResponse;
}

/** Steps of six hours from `start`. */
function sixHourly(start: string, count: number): MetnoForecastResponse {
  return {
    properties: {
      timeseries: Array.from({ length: count }, (_, i) => ({
        time: new Date(Date.parse(start) + i * 6 * HOUR).toISOString().replace('.000', ''),
        data: { instant: { details: { air_temperature: 11 } }, next_6_hours: { details: { precipitation_amount: 0, air_temperature_max: 12, air_temperature_min: 9 } } }
      }))
    }
  } as unknown as MetnoForecastResponse;
}

async function days(body: MetnoForecastResponse, zone = 'Asia/Tokyo', args: Record<string, unknown> = {}, place = TOKYO): Promise<string[]> {
  const text = textOf(await handleGetForecast(
    { ...place, days: 3, ...args }, NONE,
    { getForecast: vi.fn().mockRejectedValue(new ServiceUnavailableError('OpenMeteo', new Error('down'))) } as never,
    NONE, NONE, undefined, undefined, undefined,
    { getForecast: vi.fn(async (_lat: number, _lon: number, zoneAsked: string) => {
      expect(zoneAsked).toBe(zone);
      return aggregateMetnoDaily(body, zone);
    }) } as never
  )).replace(/[\u202F\u00A0]/g, ' ');
  return text.split('\n## ').slice(1);
}

describe('a MET Norway day without all its hours', () => {
  it('today says from which hour on, in the clock asked for, and the whole days say nothing', async () => {
    const [today, next] = await days(series('2026-04-10T11:00:00Z', 54));
    expect(today).toMatch(/^Friday, April 10\n\*Only for the hours from 8:00 PM on, not for the whole day\.\*\n/);
    expect(next).toMatch(/^Saturday, April 11\n(- )?\*\*Temperature:/);
    const [clock24] = await days(series('2026-04-10T11:00:00Z', 54), 'Asia/Tokyo', { time_format: '24h' });
    expect(clock24).toContain('*Only for the hours from 20:00 on, not for the whole day.*');
  });

  it('a series from midnight on has no line, and one with a hole says that hours are missing', async () => {
    expect((await days(series('2026-04-09T15:00:00Z', 49))).join()).not.toMatch(/\*Only|\*Some/);
    // A trailing part of a day is dropped, so the hole is in the first of two days. Its last step covers the hole
    // with no value, because the block for one hour does not reach over it.
    const [first] = await days(series('2026-04-09T15:00:00Z', 49, t => t >= '2026-04-10T01:00' && t < '2026-04-10T04:00'));
    expect(first).toContain('*Some hours of this day are missing from these values.*');
  });

  it('a day of 23 hours has them all', async () => {
    const berlin = { latitude: 52.52, longitude: 13.4 };
    const text = (await days(series('2026-03-28T23:00:00Z', 48), 'Europe/Berlin', {}, berlin)).join();
    expect(text).toContain('Sunday, March 29');
    expect(text).not.toMatch(/\*Only|\*Some/);
  });

  describe('a day of 25 hours', () => {
    const berlin = { latitude: 52.52, longitude: 13.4 };
    const sunday = async (body: MetnoForecastResponse) =>
      (await days(body, 'Europe/Berlin', {}, berlin)).find(day => day.startsWith('Sunday, October 25')) ?? '';

    it('says so when it has 24 of them', async () => {
      expect(await sunday(series('2026-10-24T23:00:00Z', 60))).toContain('*Only for the hours from 1:00 AM on, not for the whole day.*');
      for (const hour of [3, 24]) {
        const hole = series('2026-10-24T22:00:00Z', 60);
        delete hole.properties!.timeseries![hour].data!.next_1_hours;
        expect(await sunday(hole)).toContain('*Some hours of this day are missing from these values.*');
      }
    });

    it('says nothing when it has them all, by the hour and in windows of six hours', async () => {
      expect(await sunday(series('2026-10-24T22:00:00Z', 60))).not.toMatch(/\*Only|\*Some/);
      expect(await sunday(sixHourly('2026-10-24T18:00:00Z', 12))).not.toMatch(/\*Only|\*Some/);
    });
  });

  it('windows of six hours: only a day whose beginning is in no window says so', async () => {
    const [today, next] = await days(sixHourly('2026-04-09T18:00:00Z', 13));
    expect(today).toContain('*Only for the hours from 3:00 AM on, not for the whole day.*');
    expect(next).toMatch(/^Saturday, April 11\n/);
    expect(next).not.toMatch(/\*Only|\*Some/);
  });
});
