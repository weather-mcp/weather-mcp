/**
 * The hourly forecast in zones whose offset has a part hour: it starts with the hour that runs and ends with the last
 * hour of the last day. The source's labels move by whole hours only, so behind UTC the last hour is in its next day.
 * The temperature of a row is the UTC hour that it stands for. Only `Date` is faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { endsBeforeLocalMidnight } from '../../src/utils/answerClock.js';
import { dailyDates, hourlyBlock, type OneOffset } from '../helpers/oneOffsetAnswer.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
type Place = Pick<OneOffset, 'zone' | 'offsetSeconds'> & { latitude: number; longitude: number };
const GANDER: Place = { latitude: 48.9569, longitude: -54.6089, zone: 'America/St_Johns', offsetSeconds: -12600 };
const MARQUESAS: Place = { latitude: -8.9111, longitude: -140.0997, zone: 'Pacific/Marquesas', offsetSeconds: -34200 };
const KATHMANDU: Place = { latitude: 27.7172, longitude: 85.324, zone: 'Asia/Kathmandu', offsetSeconds: 20700 };
const DELHI: Place = { latitude: 28.6139, longitude: 77.209, zone: 'Asia/Kolkata', offsetSeconds: 19800 };
const ADELAIDE: Place = { latitude: -34.9285, longitude: 138.6007, zone: 'Australia/Adelaide', offsetSeconds: 37800 };
const DENVER: Place = { latitude: 39.7392, longitude: -104.9903, zone: 'America/Denver', offsetSeconds: -25200 };

/** The source as it is: it answers with as many days as it is asked for. */
function source(place: Place, from: string) {
  const answer = (days: number, series: string[]) => {
    const range: OneOffset = { ...place, from, days };
    const time = dailyDates(range);
    return {
      elevation: 10, timezone: place.zone, utc_offset_seconds: place.offsetSeconds,
      daily: { time, temperature_2m_max: time.map(() => 50), temperature_2m_min: time.map(() => -20) },
      hourly: hourlyBlock(range, series)
    };
  };
  return {
    getForecast: vi.fn(async (_lat: number, _lon: number, days: number) => answer(days, ['temperature_2m'])),
    getThermalStressHours: vi.fn(async (_lat: number, _lon: number, days: number) => answer(days, [])),
    getWeatherDescription: () => 'Fair'
  };
}

async function ask(place: Place, service: unknown, args: Record<string, unknown>, thermal?: boolean): Promise<string> {
  const { latitude, longitude } = place;
  return textOf(await handleGetForecast(
    { latitude, longitude, granularity: 'hourly', source: 'openmeteo', detail: 'full', ...args }, NONE, service as never, NONE, NONE,
    undefined, undefined, undefined, undefined, undefined, thermal
  )).replace(/[\u202F\u00A0]/g, ' ');
}
const rows = (text: string): string[] => [...text.matchAll(/^## (.*)\n\*\*Temperature:\*\* (\d+)/gm)].map(m => `${m[1]} | ${m[2]}`);
const ends = (text: string): (string | undefined)[] => [rows(text)[0], rows(text).at(-1)];

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('both ends of the list', () => {
  it.each<[string, Place, string, number, number, string, string]>([
    ['Gander', GANDER, '2027-01-10T17:40Z', 1, 2, 'Jan 10, 2027, 1:30 PM | 17', 'Jan 10, 2027, 11:30 PM | 3'],
    ['Gander, 15 days', GANDER, '2027-01-10T17:40Z', 15, 16, 'Jan 10, 2027, 1:30 PM | 17', 'Jan 24, 2027, 11:30 PM | 3'],
    ['Gander in the last hour', GANDER, '2027-01-11T03:10Z', 1, 2, 'Jan 10, 2027, 11:30 PM | 3', 'Jan 10, 2027, 11:30 PM | 3'],
    ['the Marquesas', MARQUESAS, '2027-01-10T17:40Z', 2, 3, 'Jan 10, 2027, 7:30 AM | 17', 'Jan 11, 2027, 11:30 PM | 9'],
    ['Kathmandu', KATHMANDU, '2027-01-09T22:21Z', 1, 1, 'Jan 10, 2027, 3:45 AM | 22', 'Jan 10, 2027, 11:45 PM | 18'],
    // The row of 11:30 PM belongs to the day before, which is no day of the list.
    ['Delhi just after midnight', DELHI, '2027-01-09T18:40Z', 1, 1, 'Jan 10, 2027, 12:30 AM | 19', 'Jan 10, 2027, 11:30 PM | 18'],
    ['Delhi at the half hour', DELHI, '2027-01-10T05:00Z', 1, 1, 'Jan 10, 2027, 10:30 AM | 5', 'Jan 10, 2027, 11:30 PM | 18']
  ])('%s', async (_name, place, now, days, asked, first, last) => {
    vi.setSystemTime(Date.parse(now));
    const service = source(place, '2027-01-10');
    const text = await ask(place, service, { days });
    expect(ends(text)).toEqual([first, last]);
    expect(service.getForecast.mock.calls.map(call => call[2])).toEqual([asked]);
    expect(text).toContain(`**Forecast Days:** ${days}\n`);
    expect(text).not.toMatch(/Hours are missing|is left out|are left out/);
  });

  it('16 days, the most that the source has: a line says that the last hour is not there', async () => {
    vi.setSystemTime(Date.parse('2027-01-10T17:40Z'));
    const service = source(GANDER, '2027-01-10');
    const text = await ask(GANDER, service, { days: 16 });
    expect(service.getForecast.mock.calls[0][2]).toBe(16);
    expect(rows(text).at(-1)).toBe('Jan 25, 2027, 10:30 PM | 2');
    expect(text).toContain('for the last hour, so it is left out.*');
  });

  it('Adelaide over the end of summer time asks for the day more', async () => {
    vi.setSystemTime(Date.parse('2027-04-02T17:40Z'));
    const text = await ask(ADELAIDE, source(ADELAIDE, '2027-04-03'), { days: 3 });
    expect(rows(text).at(-1)).toBe('Apr 5, 2027, 11:30 PM | 14');
    expect(rows(text)).toHaveLength(21 + 25 + 24);
  });

  it('the hours for the heat and cold lines are asked for the same days', async () => {
    vi.setSystemTime(Date.parse('2027-01-10T17:40Z'));
    const service = source(GANDER, '2027-01-10');
    await ask(GANDER, service, { days: 3, granularity: 'daily' }, true);
    expect(service.getForecast.mock.calls[0][2]).toBe(3);
    expect(service.getThermalStressHours.mock.calls[0][2]).toBe(4);
  });
});

describe('a zone of whole hours', () => {
  it('is asked for the days of the call and starts at its running hour', async () => {
    vi.setSystemTime(Date.parse('2027-01-10T17:40Z'));
    const service = source(DENVER, '2027-01-10');
    expect(ends(await ask(DENVER, service, { days: 2 }, true))).toEqual(['Jan 10, 2027, 10:00 AM | 17', 'Jan 11, 2027, 11:00 PM | 6']);
    expect(service.getForecast.mock.calls[0][2]).toBe(2);
    expect(service.getThermalStressHours.mock.calls[0][2]).toBe(2);
  });

  it.each([['America/Denver', '2026-11-02T12:00Z'], ['Europe/London', '2026-10-26T12:00Z'], ['Asia/Kolkata', '2026-10-24T12:00Z'], ['Not/AZone', '2026-10-24T12:00Z'], [undefined, '2026-10-24T12:00Z']])(
    '%s never needs a day more', (zone, now) => {
      for (let days = 1; days <= 16; days++) expect(endsBeforeLocalMidnight(zone, Date.parse(now), days, process.versions.tz)).toBe(false);
    }
  );
});
