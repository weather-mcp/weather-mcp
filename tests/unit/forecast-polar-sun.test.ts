/**
 * Days on which the sun does not cross the horizon, and an hourly answer that names no zone.
 *
 * Open-Meteo sends local midnights where there is no sunrise or sunset. The two pairs below are the
 * ones it sent for five polar places on 2026-12-24.
 */
import { describe, it, expect, vi } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { polarSunLine } from '../../src/utils/astronomy.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const TROMSO = { latitude: 69.6492, longitude: 18.9553 };
const DAY = '2026-12-24';
const NEXT = '2026-12-25';
const BELOW = '**Sunrise / Sunset:** none, the sun stays below the horizon all day\n';
const ABOVE = '**Sunrise / Sunset:** none, the sun stays above the horizon all day\n';

type Fields = Record<string, unknown>;

async function render(body: Fields, args: Fields = {}, place = TROMSO): Promise<string> {
  const service = {
    getForecast: vi.fn().mockResolvedValue({ elevation: 10, ...body }),
    getWeatherDescription: () => 'Clear'
  };
  const text = textOf(await handleGetForecast(
    { ...place, source: 'openmeteo', days: 1, ...args },
    NONE, service as never, NONE, NONE, { isAvailable: () => false } as never
  ));
  return text.replace(/[\u202F\u00A0]/g, ' ');
}

const daily = (sun: Fields, timezone: unknown = 'Europe/Oslo'): Fields => ({
  timezone,
  daily: { time: [DAY], temperature_2m_max: [20], temperature_2m_min: [10], daylight_duration: [0], ...sun }
});
const sunLines = (text: string): string[] => text.split('\n').filter(l => /Sunrise|Sunset/.test(l)).map(l => `${l}\n`);

describe('polarSunLine', () => {
  it.each<[string, string, unknown, unknown, string | null]>([
    ['the same midnight twice', DAY, `${DAY}T00:00`, `${DAY}T00:00`, BELOW],
    ['this midnight and the next', DAY, `${DAY}T00:00`, `${NEXT}T00:00`, ABOVE],
    ['over the end of a month', '2026-11-30', '2026-11-30T00:00', '2026-12-01T00:00', ABOVE],
    ['over the end of the year', '2026-12-31', '2026-12-31T00:00', '2027-01-01T00:00', ABOVE],
    ['before a leap day', '2028-02-28', '2028-02-28T00:00', '2028-02-29T00:00', ABOVE],
    ['on a leap day', '2028-02-29', '2028-02-29T00:00', '2028-03-01T00:00', ABOVE],
    ['a leap day left out', '2028-02-28', '2028-02-28T00:00', '2028-03-01T00:00', null],
    ['29 February in a common year', '2026-02-28', '2026-02-28T00:00', '2026-02-29T00:00', null],
    ['30 February, on its own row', '2026-02-30', '2026-02-30T00:00', '2026-02-30T00:00', null],
    ['the same midnight of another row', DAY, `${NEXT}T00:00`, `${NEXT}T00:00`, null],
    ['two midnights of another row', DAY, '2026-02-02T00:00', '2026-02-03T00:00', null],
    ['a row with no date', '', 'T00:00', 'T00:00', null],
    ['two days apart', DAY, `${DAY}T00:00`, '2026-12-26T00:00', null],
    ['the wrong way round', DAY, `${NEXT}T00:00`, `${DAY}T00:00`, null],
    ['a sunrise at midnight and a sunset at noon', DAY, `${DAY}T00:00`, `${DAY}T12:00`, null],
    ['a sunset at midnight', DAY, `${DAY}T03:10`, `${NEXT}T00:00`, null],
    ['a sunset after midnight', DAY, `${DAY}T02:38`, `${NEXT}T01:11`, null],
    ['equal times that are not midnight', DAY, `${DAY}T12:00`, `${DAY}T12:00`, null],
    ['no sunset', DAY, `${DAY}T00:00`, undefined, null],
    ['no sunrise', DAY, null, `${DAY}T00:00`, null],
    ['numbers', DAY, 0, 0, null]
  ])('%s', (_name, date, sunrise, sunset, expected) => {
    expect(polarSunLine(date, sunrise, sunset)).toBe(expected);
  });
});

describe('the sun lines of the daily list', () => {
  it.each([['Europe/Oslo'], ['Not/AZone']])('one line on a day with no crossing, zone %s', async zone => {
    const night = await render(daily({ sunrise: [`${DAY}T00:00`], sunset: [`${DAY}T00:00`] }, zone));
    expect(sunLines(night)).toEqual([BELOW]);
    expect(night).toContain(`${BELOW}**Daylight Duration:** 0h 0m\n`);
    const day = await render(daily({ sunrise: [`${DAY}T00:00`], sunset: [`${NEXT}T00:00`], daylight_duration: [86400] }, zone));
    expect(sunLines(day)).toEqual([ABOVE]);
    expect(day).toContain(`${ABOVE}**Daylight Duration:** 24h 0m\n`);
  });

  it.each<[string, Fields, string[]]>([
    ['a sunrise at midnight and a sunset at noon', { sunrise: [`${DAY}T00:00`], sunset: [`${DAY}T12:00`] }, ['**Sunrise:** 12:00 AM\n', '**Sunset:** 12:00 PM\n']],
    ['a sunset after midnight', { sunrise: [`${DAY}T02:38`], sunset: [`${NEXT}T01:11`] }, ['**Sunrise:** 2:38 AM\n', '**Sunset:** 1:11 AM\n']],
    ['midnights of another row', { sunrise: ['2026-02-02T00:00'], sunset: ['2026-02-03T00:00'] }, ['**Sunrise:** 12:00 AM\n', '**Sunset:** 12:00 AM\n']],
    ['no sunset', { sunrise: [`${DAY}T00:00`] }, ['**Sunrise:** 12:00 AM\n']],
    ['no sunrise', { sunrise: [null], sunset: [`${DAY}T00:00`] }, ['**Sunset:** 12:00 AM\n']]
  ])('%s prints as before', async (_name, sun, expected) => {
    expect(sunLines(await render(daily(sun)))).toEqual(expected);
  });
});

describe('the zone line of the hourly list', () => {
  const REGINA = { latitude: 50.4452, longitude: -104.6189 };
  const hourly = (zone: Fields): Fields => ({
    ...zone, hourly: { time: ['2999-07-01T00:00', '2999-07-01T01:00'], temperature_2m: [61, 62] }
  });
  /** The zone line of an answer that does list its two hours (G323). */
  const zoneLine = async (zone: Fields): Promise<string | undefined> => {
    const text = await render(hourly(zone), { granularity: 'hourly' }, REGINA);
    expect(text.split('\n').filter(l => /^## |^\*\*Temperature:/.test(l))).toEqual([
      '## Jul 1, 2999, 12:00 AM', '**Temperature:** 61°F', '## Jul 1, 2999, 1:00 AM', '**Temperature:** 62°F'
    ]);
    return text.split('\n').find(l => l.startsWith('**Timezone:**'));
  };

  it.each<[string, Fields]>([['absent', {}], ['null', { timezone: null }], ['a number', { timezone: 7 }], ['blank', { timezone: ' ' }]])(
    '%s: the zone of the place', async (_name, zone) => {
      expect(await zoneLine(zone)).toBe('**Timezone:** America/Regina');
    });

  it.each(['Europe/Oslo', 'Not/AZone'])('%s prints as it came', async timezone => {
    expect(await zoneLine({ timezone })).toBe(`**Timezone:** ${timezone}`);
  });
});
