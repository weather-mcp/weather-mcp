/**
 * Sunrise and sunset of a US day, computed here because NWS sends none. The expected instants are Open-Meteo's own
 * for the same points and days (archive, read 31 December 2026), to the minute.
 */
import { DateTime } from 'luxon';
import { describe, expect, it, vi } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { computeSunDay, formatSunDay } from '../../src/utils/astronomy.js';
import { IMPERIAL_PREFERENCES as US } from '../../src/config/units.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const plain = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');
const UTQIAGVIK = [71.2478, -156.7528, 'America/Anchorage'] as const;
const FAIRBANKS = [64.8506, -147.6796, 'America/Anchorage'] as const;
const DENVER = [39.754, -105.0209, 'America/Denver'] as const;
const HONOLULU = [21.3357, -157.8899, 'Pacific/Honolulu'] as const;
const MIAMI = [25.7645, -80.1961, 'America/New_York'] as const;

const lines = ([latitude, longitude, zone]: readonly [number, number, string], date: string): { sun: string; daylight: string } => {
  const { sun, daylight } = formatSunDay(computeSunDay(latitude, longitude, DateTime.fromISO(`${date}T18:00`, { zone })), date, US);
  return { sun: plain(sun), daylight };
};

describe('computeSunDay', () => {
  it.each([
    ['Utqiagvik in winter', UTQIAGVIK, '2026-02-15', '2026-02-15T19:10Z', '2026-02-16T02:13Z'],
    ['Utqiagvik, a sunset after midnight', UTQIAGVIK, '2026-05-09', '2026-05-09T11:18Z', '2026-05-10T09:44Z'],
    ['Fairbanks at midsummer, a sunset after midnight', FAIRBANKS, '2026-06-21', '2026-06-21T10:57Z', '2026-06-22T08:47Z'],
    ['Fairbanks at midwinter', FAIRBANKS, '2026-12-21', '2026-12-21T19:58Z', '2026-12-21T23:39Z'],
    ['Denver, the day before the clock change', DENVER, '2026-03-07', '2026-03-07T13:23Z', '2026-03-08T00:58Z'],
    ['Denver, the day of the spring change', DENVER, '2026-03-08', '2026-03-08T13:22Z', '2026-03-09T00:59Z'],
    ['Denver, the day of the autumn change', DENVER, '2026-11-01', '2026-11-01T13:28Z', '2026-11-01T23:57Z'],
    ['Honolulu', HONOLULU, '2026-06-21', '2026-06-21T15:50Z', '2026-06-22T05:16Z'],
    ['Miami, the day of the autumn change', MIAMI, '2026-11-01', '2026-11-01T11:29Z', '2026-11-01T22:39Z']
  ] as const)('%s: within a minute of Open-Meteo', (_name, [latitude, longitude, zone], date, rise, set) => {
    const sun = computeSunDay(latitude, longitude, DateTime.fromISO(date, { zone }));
    const minutesOff = (time: DateTime | null, expected: string): number =>
      Math.abs(Math.floor((time?.toMillis() ?? NaN) / 60_000) - Date.parse(expected) / 60_000);
    expect(minutesOff(sun.sunrise, rise)).toBeLessThanOrEqual(1);
    expect(minutesOff(sun.sunset, set)).toBeLessThanOrEqual(1);
  });
});

describe('formatSunDay', () => {
  it('a plain day, and the clock of the day of the change', () => {
    expect(lines(DENVER, '2026-03-07').sun).toMatch(/^\*\*Sunrise:\*\* 6:2\d AM\n\*\*Sunset:\*\* 5:5\d PM\n$/);
    expect(lines(DENVER, '2026-03-08').sun).toMatch(/^\*\*Sunrise:\*\* 7:2\d AM\n\*\*Sunset:\*\* 6:5\d PM\n$/);
    expect(lines(DENVER, '2026-03-08').daylight).toMatch(/^\*\*Daylight Duration:\*\* 11h 3\dm\n$/);
  });

  it('a sunset after midnight has "(next day)"', () => {
    expect(lines(FAIRBANKS, '2026-06-21').sun).toMatch(/\*\*Sunset:\*\* 12:4\d AM \(next day\)\n$/);
  });

  it('a polar night and a polar day have one line each', () => {
    expect(lines(UTQIAGVIK, '2026-01-01')).toEqual({
      sun: '**Sunrise / Sunset:** none, the sun stays below the horizon all day\n', daylight: '**Daylight Duration:** 0h 0m\n'
    });
    expect(lines(UTQIAGVIK, '2026-06-21')).toEqual({
      sun: '**Sunrise / Sunset:** none, the sun stays above the horizon all day\n', daylight: '**Daylight Duration:** 24h 0m\n'
    });
  });

  it('a day with a rise and no set, and the other way, says so and has no length', () => {
    const time = DateTime.fromISO('2026-05-10T03:01', { zone: 'America/Anchorage' });
    const first = formatSunDay({ sunrise: time, sunset: null, isUpAtNoon: true }, '2026-05-10', US);
    expect(plain(first.sun)).toBe('**Sunrise:** 3:01 AM\n**Sunset:** none, the sun stays up into the next day\n');
    expect(first.daylight).toBe('');
    const last = formatSunDay({ sunrise: null, sunset: time, isUpAtNoon: true }, '2026-05-09', US);
    expect(plain(last.sun)).toBe('**Sunrise:** none, the sun is up since the day before\n**Sunset:** 3:01 AM (next day)\n');
  });
});

describe('get_forecast on the NOAA daily path', () => {
  const period = (name: string, startTime: string, isDaytime: boolean) => ({
    name, startTime, isDaytime, endTime: new Date(Date.parse(startTime) + 12 * 3_600_000).toISOString(),
    temperature: 60, temperatureUnit: 'F', windSpeed: '5 mph', windDirection: 'N', shortForecast: 'Sunny', detailedForecast: 'Sunny.'
  });
  const noaa = {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'BOU', gridX: 1, gridY: 1, timeZone: 'America/Denver' } }),
    getForecast: vi.fn().mockResolvedValue({ properties: {
      updateTime: '2026-11-01T00:00:00Z', elevation: { value: 1600 },
      periods: [period('Tonight', '2026-10-31T18:00:00-06:00', false), period('Sunday', '2026-11-01T06:00:00-07:00', true), period('Sunday Night', '2026-11-01T18:00:00-07:00', false)]
    } }),
    getGridpointData: vi.fn().mockRejectedValue(new Error('none')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('none'))
  };
  const ask = async (more: Record<string, unknown>): Promise<string> => plain(textOf(await handleGetForecast(
    { latitude: 39.754, longitude: -105.0209, days: 2, source: 'noaa', ...more }, noaa as never, NONE, NONE, NONE
  )));

  it('has the sun lines once for each date, around the moon and twilight lines', async () => {
    const text = await ask({ include_astronomy: true });
    expect(text.match(/\*\*Sunrise:\*\*/g)).toHaveLength(2);
    expect(text.split('## Sunday')[1]).toMatch(
      /\*\*Sunrise:\*\* 6:2\d AM\n\*\*Sunset:\*\* 4:5\d PM\n\*\*Moon:\*\*.*\n\*\*Twilight:\*\*.*\n\*\*Daylight Duration:\*\* 10h 2\dm\n\n/
    );
  });

  it('has none without include_astronomy', async () => {
    expect(await ask({})).not.toMatch(/Sunrise|Sunset|Daylight/);
  });
});
