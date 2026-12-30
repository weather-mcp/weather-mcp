/**
 * Past weather on the clock that the place had on that day. The handler and the real archive client, with
 * the transport replaced by one that works out its rows as the archive does (`helpers/pastArchive.ts`):
 * every value names its instant, so a row on the wrong clock has a wrong value.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IANAZone, Settings } from 'luxon';

import { DataNotFoundError, RateLimitError } from '../../src/errors/ApiError.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { answerTo, archiveService, valueAt } from '../helpers/pastArchive.js';

const DENVER = { latitude: 39.7392, longitude: -104.9903 };
const PHOENIX = { latitude: 33.4484, longitude: -112.074 };
const DELHI = { latitude: 28.6139, longitude: 77.209 };
const SYDNEY = { latitude: -33.8688, longitude: 151.2093 };
const ADELAIDE = { latitude: -34.9285, longitude: 138.6007 };
const HAVANA = { latitude: 23.1136, longitude: -82.3666 };
const LORD_HOWE = { latitude: -31.5553, longitude: 159.0821 };
const APIA = { latitude: -13.8333, longitude: -171.7667 };
const SANTIAGO = { latitude: -33.4489, longitude: -70.6693 };
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };

const ST_JOHNS = { latitude: 47.5615, longitude: -52.7126 };
// Places where the zone that this server finds is not that of the place.
const YUMA = { latitude: 32.73, longitude: -114.62 };
const HOPI = { latitude: 35.87, longitude: -110.62 };
const ATIKOKAN = { latitude: 48.76, longitude: -91.62 };
const CEUTA = { latitude: 35.89, longitude: -5.31 };
const JUAREZ = { latitude: 31.69, longitude: -106.42 };
const WINNIPEG = { latitude: 49.8951, longitude: -97.1384 };
const EDMONTON = { latitude: 53.5461, longitude: -113.4938 };
const VANCOUVER = { latitude: 49.2827, longitude: -123.1207 };
const LONDON = { latitude: 51.5074, longitude: -0.1278 };

const DECEMBER = '2026-12-24T18:00:00Z';
const JULY = '2026-07-20T18:00:00Z';
const MST = -25200;
const MDT = -21600;

const HOURLY_TITLE = '# Historical Weather Observations (Hourly)';
const SOURCE = '- **Data source:** Open-Meteo Historical Weather API (Reanalysis)';
const NEW_SOURCE = '- **Data source:** Open-Meteo Historical Weather API (weather model, newest hours not final)';
const NOTE_TAIL = 'The daily values for such a day are for 24 hours, so they miss up to one hour of it or include up to one hour of the day beside it.*';

/** Spaces normalised: ICU can put U+202F before AM and PM (G75). */
const norm = (s: string): string => s.replace(/[\u202F\u00A0]/g, ' ');

type Archive = ReturnType<typeof archiveService>;
async function ask(archive: Archive, now: string, args: Record<string, unknown>, noaa: unknown = {}): Promise<string> {
  vi.setSystemTime(new Date(now));
  const result = await handleGetHistoricalWeather({ units: 'metric', time_format: '12h', ...args }, noaa as never, archive.service, {} as never, {} as never);
  return norm(result.content.map(block => block.text).join('\n'));
}

/** The short name of a zone as this Node has it: for Havana it is `GMT-4` or `CDT`, by the version of its data. */
const shortZone = (instant: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(new Date(instant)).find(p => p.type === 'timeZoneName')?.value ?? '';

const on = (start_date: string, end_date: string = start_date) => ({ start_date, end_date });
const headings = (text: string): string[] => text.split('\n').filter(l => l.startsWith('## ')).map(l => l.slice(3));
const header = (text: string): string[] => text.slice(0, text.indexOf('\n## ')).split('\n');
/** Each heading with the first number under it (`Temperature`, or `High Temperature` for a day). */
const rows = (text: string): Array<[string, number]> =>
  text.split('\n## ').slice(1).map(block => [block.split('\n')[0], Number(/Temperature:\*\* (-?\d+)/.exec(block)?.[1])]);
const line = (text: string, name: string): string | undefined => text.split('\n').find(l => l.startsWith(`- **${name}`));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('by hour', () => {
  it('Denver, 1 July asked in December: the 24 hours of that day', async () => {
    const archive = archiveService(MST);
    const text = await ask(archive, DECEMBER, { ...DENVER, ...on('2026-07-01') });
    expect(archive.request.mock.calls[0][1]).toMatchObject({ timezone: 'GMT', start_date: '2026-07-01', end_date: '2026-07-02' });
    const shown = rows(text);
    expect(shown).toHaveLength(24);
    expect(shown[0]).toEqual(['Jul 1, 2026, 12:00 AM', valueAt('2026-07-01T06:00Z')]);
    expect(shown[16]).toEqual(['Jul 1, 2026, 4:00 PM', valueAt('2026-07-01T22:00Z')]);
    expect(shown[23]).toEqual(['Jul 1, 2026, 11:00 PM', valueAt('2026-07-02T05:00Z')]);
    const high = valueAt('2026-07-02T05:00Z');
    const low = valueAt('2026-07-01T06:00Z');
    expect(header(text)).toEqual([
      HOURLY_TITLE,
      '',
      '- **Period:** 2026-07-01 to 2026-07-01',
      '- **Location:** 1.0000°N, 2.0000°E (1600m elevation)',
      '- **Number of observations:** 24',
      `- **Degree days (base 18°C, from daily high and low):** 0 heating · ${Math.round((high + low) / 2 - 18)} cooling over 1 day`,
      `- **Strongest gust:** ${high} km/h, in the hour to Jul 1, 2026, 11:00 PM (model value for the grid cell, not a measured peak)`,
      expect.stringMatching(/^- \*\*Snow on the ground:\*\* /),
      SOURCE,
      '- **Timezone:** America/Denver',
      '',
      '*For the hour that ends at the time shown: wind gusts.*',
      '',
    ]);
  });

  it('Denver, 1 July asked in July: the request and the text of today', async () => {
    const archive = archiveService(MDT);
    const spy = vi.spyOn(archive.service, 'getHistoricalWeather');
    const text = await ask(archive, JULY, { ...DENVER, ...on('2026-07-01') });
    expect(spy.mock.calls[0]).toHaveLength(6);
    expect(archive.request.mock.calls[0][1]).toMatchObject({ timezone: 'auto', start_date: '2026-07-01', end_date: '2026-07-01' });
    expect(text).not.toContain('Timezone');
    expect(rows(text)[0]).toEqual(['Jul 1, 2026, 12:00 AM', valueAt('2026-07-01T06:00Z')]);
    expect(rows(text)).toHaveLength(24);
  });

  it('gives the same rows for a day in both seasons', async () => {
    const summer = await ask(archiveService(MDT), JULY, { ...DENVER, ...on('2026-07-01') });
    const winter = await ask(archiveService(MST), DECEMBER, { ...DENVER, ...on('2026-07-01') });
    expect(winter.replace('- **Timezone:** America/Denver\n', '')).toBe(summer);
  });

  it.each([
    ['Denver, 5 January', DENVER, '2026-01-05', MDT, 'Jan 5, 2026, 12:00 AM', '2026-01-05T07:00Z'],
    ['Sydney, 5 January', SYDNEY, '2026-01-05', 36000, 'Jan 5, 2026, 12:00 AM', '2026-01-04T13:00Z'],
  ])('%s asked in July', async (_name, place, day, auto, first, instant) => {
    const text = await ask(archiveService(auto), JULY, { ...place, ...on(day) });
    expect(rows(text)).toHaveLength(24);
    expect(rows(text)[0]).toEqual([first, valueAt(instant)]);
  });

  it('London, 5 January asked in July: a day that ends at midnight UTC needs no other date', async () => {
    const archive = archiveService(3600);
    const text = await ask(archive, JULY, { ...LONDON, ...on('2026-01-05') });
    expect(archive.request.mock.calls[0][1]).toMatchObject({ timezone: 'GMT', start_date: '2026-01-05', end_date: '2026-01-05' });
    expect(rows(text)).toHaveLength(24);
  });

  it('1 November: 25 rows, with 1 AM twice and the name of its clock', async () => {
    const text = await ask(archiveService(MST), DECEMBER, { ...DENVER, ...on('2026-11-01') });
    const shown = rows(text);
    expect(shown).toHaveLength(25);
    expect(shown.slice(0, 4)).toEqual([
      ['Nov 1, 2026, 12:00 AM', valueAt('2026-11-01T06:00Z')],
      ['Nov 1, 2026, 1:00 AM MDT', valueAt('2026-11-01T07:00Z')],
      ['Nov 1, 2026, 1:00 AM MST', valueAt('2026-11-01T08:00Z')],
      ['Nov 1, 2026, 2:00 AM', valueAt('2026-11-01T09:00Z')],
    ]);
    expect(line(text, 'Degree days')).toMatch(/ over 1 day$/);
    expect(text).not.toContain('The clocks changed');
  });

  it('8 March: 23 rows with no 2 AM, on the 24-hour clock too', async () => {
    const text = await ask(archiveService(MST), DECEMBER, { ...DENVER, ...on('2026-03-08'), time_format: '24h' });
    expect(rows(text)).toHaveLength(23);
    expect(headings(text).slice(1, 3)).toEqual(['Mar 8, 2026, 01:00', 'Mar 8, 2026, 03:00']);
    expect(line(text, 'Degree days')).toMatch(/ over 1 day$/);
  });

  it('31 dates with the autumn change have 745 rows, and `limit` counts what is left', async () => {
    const range = { ...DENVER, ...on('2026-10-15', '2026-11-14') };
    const archive = archiveService(MST);
    const most = await ask(archive, DECEMBER, { ...range, limit: 744 });
    expect(line(most, 'Number of observations')).toBe('- **Number of observations:** 744 (of 745 available)');
    expect(line(most, 'Rows cover')).toBe('- **Rows cover:** Oct 15, 2026, 12:00 AM to Nov 14, 2026, 10:00 PM');
    expect(line(most, 'Degree days')).toMatch(/ over 31 days$/);
    const few = await ask(archive, DECEMBER, { ...range, limit: 24 });
    expect(line(few, 'Rows cover')).toBe('- **Rows cover:** Oct 15, 2026, 12:00 AM to Oct 15, 2026, 11:00 PM');
    expect(headings(few)).toHaveLength(24);
    expect(archive.request).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Adelaide in winter, asked in December', ADELAIDE, '2026-07-10', 24, 'Jul 10, 2026, 12:30 AM', '2026-07-09T15:00Z'],
    ['Havana, two midnights', HAVANA, '2025-11-02', 25, `Nov 2, 2025, 12:00 AM ${shortZone('2025-11-02T04:00Z', 'America/Havana')}`, '2025-11-02T04:00Z'],
    ['Santiago, no midnight', SANTIAGO, '2026-09-06', 23, 'Sep 6, 2026, 1:00 AM', '2026-09-06T04:00Z'],
    ['Lord Howe, half an hour less', LORD_HOWE, '2026-10-04', 23, 'Oct 4, 2026, 12:30 AM', '2026-10-03T14:00Z'],
  ])('%s', async (_name, place, day, count, first, instant) => {
    const text = await ask(archiveService(0), DECEMBER, { ...place, ...on(day) });
    expect(rows(text)).toHaveLength(count);
    expect(rows(text)[0]).toEqual([first, valueAt(instant)]);
    expect(line(text, 'Degree days')).toMatch(/ over 1 day$/);
  });

  it('counts nothing from the hours just outside the day', async () => {
    const withPeak = async (peak: string): Promise<string> => {
      const archive = archiveService(MST);
      archive.request.mockImplementation(async (_path, params) => {
        const body = answerTo(params) as { hourly: Record<string, unknown[]> };
        const at = body.hourly.time.indexOf(peak);
        for (const [name, high] of [['temperature_2m', 777], ['wind_gusts_10m', 777], ['snow_depth', 7.77]] as const) {
          body.hourly[name] = body.hourly.time.map((_, i) => (i === at ? high : 1));
        }
        return body;
      });
      return ask(archive, DECEMBER, { ...DENVER, ...on('2026-07-01') });
    };
    expect(await withPeak('2026-07-01T05:00')).not.toContain('777');
    expect(await withPeak('2026-07-02T06:00')).not.toContain('777');
    const inside = await withPeak('2026-07-02T05:00');
    expect(line(inside, 'Strongest gust')).toContain('777 km/h, in the hour to Jul 1, 2026, 11:00 PM');
    expect(line(inside, 'Snow on the ground')).toContain('777 cm');
    expect(line(inside, 'Degree days')).toContain('371 cooling');
  });

  it('a series that is damaged is left out, with no error and no empty value', async () => {
    const archive = archiveService(MST);
    archive.request.mockImplementation(async (_path, params) => {
      const body = answerTo(params) as { hourly: Record<string, unknown> };
      const time = body.hourly.time as string[];
      body.hourly.precipitation = time.map(() => '3.5');
      body.hourly.cloud_cover = { 0: 50 };
      body.hourly.wind_speed_10m = time.map(() => 0);
      return body;
    });
    const text = await ask(archive, DECEMBER, { ...DENVER, ...on('2026-07-01') });
    expect(rows(text)).toHaveLength(24);
    // No row has an amount, and the header says that the hours are not known to be dry.
    expect(text).not.toContain('- **Precipitation:**');
    expect(text).toContain('- **Precipitation not known:** no value for 24 of the 24 hours shown.');
    expect(text).not.toContain('Cloud');
    expect(text).not.toMatch(/NaN|undefined|null/);
    expect(text).toContain('- **Wind:** 0 km/h');
  });

  it('an answer for other days is refused', async () => {
    const archive = archiveService(MST);
    archive.request.mockImplementation(async (_path, params) => answerTo({ ...params, start_date: '2026-08-01', end_date: '2026-08-01' }));
    await expect(ask(archive, DECEMBER, { ...DENVER, ...on('2026-07-01') })).rejects.toThrow('Unable to retrieve historical data: The answer of the weather archive does not match the days asked for, so none of it is shown.');
  });
});

describe('up to today, over a change: never an hour that has not passed', () => {
  it('Denver, 25 October to 20 November: the rows end now, and the note has the local clock', async () => {
    // 10:20 AM in Denver.
    const now = '2026-11-20T17:20:00Z';
    const archive = archiveService(MST);
    const text = await ask(archive, now, { ...DENVER, ...on('2026-10-25', '2026-11-20'), limit: 744 }, {
      getHistoricalObservations: vi.fn(),
    });
    expect(archive.request.mock.calls[0][1]).toMatchObject({ timezone: 'GMT', start_date: '2026-10-25', end_date: '2026-11-20' });
    const shown = rows(text);
    expect(shown[0]).toEqual(['Oct 25, 2026, 12:00 AM', valueAt('2026-10-25T06:00Z')]);
    expect(shown.at(-1)).toEqual(['Nov 20, 2026, 10:00 AM', valueAt('2026-11-20T17:00Z')]);
    expect(line(text, 'Rows cover')).toBe('- **Rows cover:** Oct 25, 2026, 12:00 AM to Nov 20, 2026, 10:00 AM');
    expect(line(text, 'Degree days')).toMatch(/ over 26 of 27 days$/);
    expect(text).toContain(`${NEW_SOURCE}\n- **Timezone:** America/Denver\n\n*Nov 20, 2026 is not over at this location: it is 10:20 AM there (America/Denver). Hours still to come are not shown,`);
  });

  it('late in the evening, when the UTC date is one ahead: the present date never counts as a complete day', async () => {
    // 11:20 PM on 20 November in Denver.
    const text = await ask(archiveService(MST), '2026-11-21T06:20:00Z', { ...DENVER, ...on('2026-10-25', '2026-11-20'), limit: 744 });
    expect(rows(text).at(-1)).toEqual(['Nov 20, 2026, 11:00 PM', valueAt('2026-11-21T06:00Z')]);
    expect(line(text, 'Degree days')).toMatch(/ over 26 of 27 days$/);
  });

  it('Adelaide, half an hour off the whole hour', async () => {
    // 3:20 PM: the row of 2:30 PM has passed, that of 3:30 PM has not.
    const text = await ask(archiveService(37800), '2026-10-20T04:50:00Z', { ...ADELAIDE, ...on('2026-10-01', '2026-10-20'), limit: 744 });
    expect(rows(text).at(-1)).toEqual(['Oct 20, 2026, 2:30 PM', valueAt('2026-10-20T04:00Z')]);
  });

  it.each([
    ['in the first 1 AM hour', '2026-11-01T07:20:00Z', ['Nov 1, 2026, 12:00 AM', 'Nov 1, 2026, 1:00 AM MDT']],
    ['in the second', '2026-11-01T08:20:00Z', ['Nov 1, 2026, 12:00 AM', 'Nov 1, 2026, 1:00 AM MDT', 'Nov 1, 2026, 1:00 AM MST']],
  ])('on the day of the change itself, %s', async (_name, now, expected) => {
    // NOAA refuses the point, so the archive answers.
    const noaa = { getHistoricalObservations: vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'no')) };
    const text = await ask(archiveService(MST), now, { ...DENVER, ...on('2026-11-01') }, noaa);
    expect(headings(text)).toEqual(expected);
  });

  it.each([
    ['1 November', '2026-11-01', '2026-11-01T02:40:00Z', 'Nov 1, 2026, 12:10 AM', '2026-11-01T03:00:00Z', 'Nov 1, 2026, 12:30 AM'],
    ['8 March', '2026-03-08', '2026-03-08T03:40:00Z', 'Mar 8, 2026, 12:10 AM', '2026-03-08T04:00:00Z', 'Mar 8, 2026, 12:30 AM'],
  ])("St John's in the first half hour of %s: no value yet, which is no error", async (_name, day, now, clock, later, first) => {
    const archive = archiveService(-9000);
    expect(await ask(archive, now, { ...ST_JOHNS, ...on(day) })).toBe(
      `No hourly values yet for ${day}. That day began less than an hour ago at this location (it is ${clock} there, America/St_Johns), and the weather archive has no value for it yet. Ask again in an hour.`
    );
    expect(headings(await ask(archive, later, { ...ST_JOHNS, ...on(day) }))).toEqual([first]);
  });

  it('by day: today is left out, also when it is the day of the change', async () => {
    const archive = archiveService(MST);
    // 6 PM on 1 November in Denver.
    const text = await ask(archive, '2026-11-02T01:00:00Z', { ...DENVER, ...on('2026-09-15', '2026-11-01') });
    expect(headings(text).at(-1)).toBe('Oct 31, 2026');
    expect(line(text, 'Number of days')).toBe('- **Number of days:** 47');
    expect(text).toContain('*Nov 1, 2026 is not over at this location: it is 6:00 PM there (America/Denver). The days below end with Oct 31, 2026,');
    expect(text).not.toContain('The clocks changed');
    expect(text).not.toContain('Ask again');
  });

  it('by day: a day of 23 hours waits until its 24 hours are over', async () => {
    const range = { ...DENVER, ...on('2026-02-01', '2026-03-08') };
    // 12:30 AM on 9 March, daylight time: the 24 hours of 8 March end at 1 AM.
    // One archive for all three: the stored answer is whole, and each call cuts it by its own clock.
    const archive = archiveService(MDT);
    const early = await ask(archive, '2026-03-09T06:30:00Z', range);
    expect(headings(early).at(-1)).toBe('Mar 7, 2026');
    expect(await ask(archive, '2026-03-09T06:59:00Z', range)).toBe(early);
    expect(early).toContain('*Mar 8, 2026 is not shown: the clocks changed that day, and its daily values are for 24 hours that are not over yet. Ask again in an hour or two.*');
    expect(early).not.toContain('The clocks changed at this location');
    const late = await ask(archive, '2026-03-09T07:00:00Z', range);
    expect(archive.request).toHaveBeenCalledTimes(1);
    expect(rows(late).at(-1)).toEqual(['Mar 8, 2026', valueAt('2026-03-09T06:00Z')]);
    expect(late).not.toContain('is not shown');
  });

  it.each([
    ['Denver', DENVER, '2026-03-09T06:30:00Z', '2026-03-08', '2026-03-09'],
    ['Adelaide', ADELAIDE, '2026-10-04T14:10:00Z', '2026-10-04', '2026-10-04'],
    ['Lord Howe', LORD_HOWE, '2026-10-04T13:20:00Z', '2026-10-04', '2026-10-04'],
  ])('no hour or day of any form is later than now: %s', async (_name, place, now, last, end) => {
    const passed = valueAt(now);
    for (const start of ['2026-02-10', '2026-09-10', last]) {
      if (start > last) continue;
      if (Date.parse(last) - Date.parse(start) > 100 * 86_400_000) continue;
      const text = await ask(archiveService(0), now, { ...place, ...on(start, end), limit: 744 }, {
        getHistoricalObservations: vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'no')),
      });
      expect(rows(text).at(-1)?.[1]).toBeLessThanOrEqual(passed);
      expect(rows(text).length).toBeGreaterThan(0);
    }
  });
});

describe('by day', () => {
  it('a year: every date once and in order, each on its own clock, with the note', async () => {
    const archive = archiveService(MST);
    const text = await ask(archive, DECEMBER, { ...DENVER, ...on('2025-11-01', '2026-10-31') });
    expect(archive.request).toHaveBeenCalledTimes(1);
    expect(archive.request.mock.calls[0][1]).toMatchObject({
      timezone: 'GMT-6,GMT-7,GMT-6', start_date: '2025-11-01,2025-11-03,2026-03-09', end_date: '2025-11-02,2026-03-08,2026-10-31',
    });
    const shown = rows(text);
    expect(shown).toHaveLength(365);
    expect(new Set(shown.map(([day]) => day)).size).toBe(365);
    const highOf = new Map(shown);
    // The last of the 24 hours of a day: 11 PM in summer time, then in standard time.
    expect(shown[0]).toEqual(['Nov 1, 2025', valueAt('2025-11-02T05:00Z')]);
    expect(highOf.get('Nov 3, 2025')).toBe(valueAt('2025-11-04T06:00Z'));
    expect(highOf.get('Mar 8, 2026')).toBe(valueAt('2026-03-09T06:00Z'));
    expect(highOf.get('Mar 9, 2026')).toBe(valueAt('2026-03-10T05:00Z'));
    expect(shown.at(-1)).toEqual(['Oct 31, 2026', valueAt('2026-11-01T05:00Z')]);
    expect(line(text, 'Degree days')).toMatch(/ over 365 days$/);
    expect(header(text).slice(-5)).toEqual([
      SOURCE,
      '- **Timezone:** America/Denver',
      '',
      `*The clocks changed at this location on Nov 2, 2025 (25 hours) and Mar 8, 2026 (23 hours). ${NOTE_TAIL}`,
      '',
    ]);
  });

  it('a summer with no change: the zone, and no note', async () => {
    const archive = archiveService(MST);
    const text = await ask(archive, DECEMBER, { ...DENVER, ...on('2026-06-01', '2026-08-31') });
    expect(header(text).slice(-3)).toEqual([SOURCE, '- **Timezone:** America/Denver', '']);
    expect(archive.request.mock.calls[0][1]).toMatchObject({ timezone: 'GMT-6', start_date: '2026-06-01', end_date: '2026-08-31' });
    expect(rows(text)[0]).toEqual(['Jun 1, 2026', valueAt('2026-06-02T05:00Z')]);
  });

  it('Santiago: the note names the day with no midnight, though the offset is that of today', async () => {
    const archive = archiveService(-10800);
    const text = await ask(archive, DECEMBER, { ...SANTIAGO, ...on('2026-09-06', '2026-10-07') });
    expect(archive.request.mock.calls[0][1]).toMatchObject({ timezone: 'GMT-3' });
    expect(text).toContain(`*The clocks changed at this location on Sep 6, 2026 (23 hours). ${NOTE_TAIL}`);
  });

  it('a date that Samoa skipped is in no period', async () => {
    const archive = archiveService(46800);
    const text = await ask(archive, DECEMBER, { ...APIA, ...on('2011-12-20', '2012-01-31') });
    expect(headings(text)).toHaveLength(42);
    expect(headings(text)).not.toContain('Dec 30, 2011');
  });
});

describe('places and ranges that keep the request of today', () => {
  it.each([
    ['Phoenix, a year, in December', PHOENIX, -25200, DECEMBER, '2025-10-01', '2026-09-30'],
    ['Phoenix, a week, in July', PHOENIX, -25200, JULY, '2026-01-01', '2026-01-07'],
    ['Delhi, a week, in July', DELHI, 19800, JULY, '2026-01-01', '2026-01-07'],
    ['Delhi, a year, in December', DELHI, 19800, DECEMBER, '2025-10-01', '2026-09-30'],
    ['Denver, early December', DENVER, MST, DECEMBER, '2026-12-01', '2026-12-05'],
  ])('%s', async (_name, place, auto, now, start, end) => {
    const archive = archiveService(auto);
    const spy = vi.spyOn(archive.service, 'getHistoricalWeather');
    const text = await ask(archive, now, { ...place, ...on(start, end) });
    expect(spy.mock.calls[0]).toHaveLength(6);
    expect(archive.request.mock.calls[0][1]).toMatchObject({ timezone: 'auto', start_date: start, end_date: end });
    expect(text).not.toContain('Timezone');
    expect(text).not.toContain('The clocks changed');
  });
});

describe('offsets with a part hour, in the clock of today', () => {
  // Each value names its instant, so a heading that is not the end of its hour is red.
  it.each([
    ['Delhi', DELHI, 19800, '2026-12-01', '12:30 AM', '11:30 PM', '2026-11-30T19:00Z', 'auto'],
    ['Kathmandu', { latitude: 27.71, longitude: 85.32 }, 20700, '2026-12-01', '12:45 AM', '11:45 PM', '2026-11-30T19:00Z', 'auto'],
    ['Adelaide, summer', ADELAIDE, 37800, '2026-12-01', '12:30 AM', '11:30 PM', '2026-11-30T14:00Z', 'auto'],
    ['Chatham, summer', { latitude: -43.95, longitude: -176.56 }, 49500, '2026-12-01', '12:45 AM', '11:45 PM', '2026-11-30T11:00Z', 'auto'],
    ['St John\'s, winter', ST_JOHNS, -12600, '2026-12-01', '12:30 AM', '11:30 PM', '2026-12-01T04:00Z', 'GMT'],
  ])('%s: 24 rows, each at the end of its hour', async (_name, place, auto, date, first, last, from, asked) => {
    const archive = archiveService(auto);
    const text = await ask(archive, DECEMBER, { ...place, ...on(date) });
    const shown = rows(text);
    expect(archive.request.mock.calls[0][1]).toMatchObject({ timezone: asked });
    expect(shown).toHaveLength(24);
    expect([shown[0], shown[23]]).toEqual([
      [`Dec 1, 2026, ${first}`, valueAt(from)],
      [`Dec 1, 2026, ${last}`, valueAt(from) + 23],
    ]);
    expect(line(text, 'Strongest gust')).toContain(`in the hour to Dec 1, 2026, ${last} (`);
    expect(line(text, 'Degree days')).toContain('over 1 day');
  });

  it('Adelaide over the end of summer time: the instants stay right', async () => {
    const shown = rows(await ask(archiveService(37800), DECEMBER, { ...ADELAIDE, ...on('2026-04-05') }));
    expect(shown).toHaveLength(25);
    expect(shown[0]).toEqual(['Apr 5, 2026, 12:30 AM', valueAt('2026-04-04T14:00Z')]);
    expect(shown[24]).toEqual(['Apr 5, 2026, 11:30 PM', valueAt('2026-04-05T14:00Z')]);
  });

  it('St John\'s, today: the rows stop at the last hour that has ended', async () => {
    const at = async (now: string) => rows(await ask(archiveService(-12600), now, { ...ST_JOHNS, ...on('2026-12-24') }));
    // 14:29 and 14:30 there.
    expect((await at('2026-12-24T17:59:00Z')).at(-1)).toEqual(['Dec 24, 2026, 1:30 PM', valueAt('2026-12-24T17:00Z')]);
    const shown = await at('2026-12-24T18:00:00Z');
    expect([shown.length, shown[0], shown.at(-1)]).toEqual([
      15, ['Dec 24, 2026, 12:30 AM', valueAt('2026-12-24T04:00Z')], ['Dec 24, 2026, 2:30 PM', valueAt('2026-12-24T18:00Z')]
    ]);
    expect(await ask(archiveService(-12600), '2026-12-24T03:45:00Z', { ...ST_JOHNS, ...on('2026-12-24') })).toContain('No hourly values yet for 2026-12-24.');
  });

  it('the stored answer keeps its own labels', async () => {
    const archive = archiveService(19800);
    const first = await ask(archive, DECEMBER, { ...DELHI, ...on('2026-12-01') });
    expect(await ask(archive, DECEMBER, { ...DELHI, ...on('2026-12-01') })).toBe(first);
  });
});

describe('errors', () => {
  it('a date that the place never had is refused, with no request', async () => {
    const archive = archiveService(46800);
    await expect(ask(archive, DECEMBER, { ...APIA, ...on('2011-12-30') })).rejects.toThrow(
      'Unable to retrieve historical data: No historical weather data available for the specified date range (2011-12-30 to 2011-12-30).'
    );
    expect(archive.request).not.toHaveBeenCalled();
  });

  it('a list that is short is an error, never a shorter answer', async () => {
    const archive = archiveService(MST);
    archive.request.mockImplementation(async (_path, params) => (answerTo(params) as unknown[]).slice(0, 2));
    await expect(ask(archive, DECEMBER, { ...DENVER, ...on('2025-11-01', '2026-10-31') })).rejects.toThrow(
      'Unable to retrieve historical data: The answer of the weather archive does not match the days asked for, so none of it is shown.'
    );
  });

  it('the late refusal reads the offset of the answer only in the form of today', async () => {
    // 8 PM on 2 November in Denver is 3 November in UTC. The UTC answer has the offset 0, which says nothing here.
    const noaa = { getHistoricalObservations: vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'no')) };
    const changed = await ask(archiveService(0), '2026-11-02T03:00:00Z', { ...DENVER, ...on('2026-11-01', '2026-11-01') }, noaa);
    expect(headings(changed).at(-1)).toBe('Nov 1, 2026, 8:00 PM');
    // A present offset of -12 hours puts the place on the day before.
    await expect(ask(archiveService(-43200), '2026-12-24T09:00:00Z', { ...DENVER, ...on('2026-12-24') }, noaa)).rejects.toThrow(
      'Start date (2026-12-24) cannot be in the future. The current date at this location is 2026-12-23 (UTC-12:00).'
    );
  });
});

describe('the first hour of a day where the zone data of this Node is too old', () => {
  // Vancouver, Edmonton and Winnipeg stayed on summer time in 2026. A Node with old zone data takes the offset in
  // force from `zoneRules.ts`, so the refusal is right on every Node (G259).
  const versions = Object.getOwnPropertyDescriptor(process, 'versions') as PropertyDescriptor;
  const withZoneData = (tz: string): void => {
    Object.defineProperty(process, 'versions', { ...versions, value: { ...process.versions, tz } });
  };
  afterEach(() => {
    Object.defineProperty(process, 'versions', versions);
  });

  // The offsets given here are an hour ahead of the new rules: the refusal does not wait for the archive's.
  it.each([
    ['Winnipeg', WINNIPEG, -14400, '2026-12-24T04:10:00Z', '-05:00'],
    ['Edmonton', EDMONTON, -18000, '2026-12-24T05:10:00Z', '-06:00'],
    ['Vancouver, in the US box', VANCOUVER, -21600, '2026-12-24T06:10:00Z', '-07:00'],
  ])('%s: 50 minutes before the day begins it is refused before any request', async (_name, place, auto, now, offset) => {
    withZoneData('2026a');
    const noaa = { getHistoricalObservations: vi.fn() };
    const archive = archiveService(auto);
    await expect(ask(archive, now, { ...place, ...on('2026-12-24') }, noaa)).rejects.toThrow(
      `Start date (2026-12-24) cannot be in the future. The current date at this location is 2026-12-23 (${offset}).`
    );
    expect(archive.request).not.toHaveBeenCalled();
    expect(archive.zoneRequest).not.toHaveBeenCalled();
    expect(noaa.getHistoricalObservations).not.toHaveBeenCalled();
  });

  it.each([
    ['Winnipeg', WINNIPEG, -18000, '2026-12-24T05:10:00Z'],
    ['Edmonton', EDMONTON, -21600, '2026-12-24T06:10:00Z'],
    ['Vancouver, in the US box', VANCOUVER, -25200, '2026-12-24T07:10:00Z'],
  ])('%s: the first ten minutes of the day are shown up to now', async (_name, place, auto, now) => {
    withZoneData('2026a');
    const noaa = { getHistoricalObservations: vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'no')) };
    const text = await ask(archiveService(auto), now, { ...place, ...on('2026-12-24') }, noaa);
    expect(rows(text)).toEqual([['Dec 24, 2026, 12:00 AM', valueAt(now)]]);
    expect(text).toContain('it is 12:10 AM there');
    // Vancouver is in the US box, so its new day is asked of NOAA first.
    expect(noaa.getHistoricalObservations).toHaveBeenCalledTimes(place === VANCOUVER ? 1 : 0);
  });

  it('is refused when the archive has the day before too', async () => {
    withZoneData('2026a');
    await expect(ask(archiveService(-21600), '2026-12-24T04:10:00Z', { ...WINNIPEG, ...on('2026-12-24') })).rejects.toThrow(
      'Start date (2026-12-24) cannot be in the future. The current date at this location is 2026-12-23 ('
    );
  });

  it('is refused before any request when this Node knows the rules', async () => {
    withZoneData('2026e');
    const archive = archiveService(-14400);
    await expect(ask(archive, '2026-12-24T04:10:00Z', { ...WINNIPEG, ...on('2026-12-24') })).rejects.toThrow('cannot be in the future');
    expect(archive.request).not.toHaveBeenCalled();
  });

  it('reads the version for the zone that the archive names too', async () => {
    for (const [version, timezone] of [['2026a', 'auto'], ['2026e', 'GMT']]) {
      withZoneData(version);
      const archive = archiveService(-25200, 'America/Vancouver');
      await ask(archive, DECEMBER, { ...DENVER, ...on('2026-03-08') });
      expect(archive.zoneRequest).toHaveBeenCalledTimes(1);
      expect(archive.request.mock.calls[0][1].timezone).toBe(timezone);
    }
  });

  it('Ceuta: its own clock, an hour from that of Morocco', async () => {
    // Morocco was on UTC on this day, by old and new zone data.
    withZoneData('2026e');
    const archive = archiveService(7200, 'Africa/Ceuta');
    const text = await ask(archive, JULY, { ...CEUTA, ...on('2026-03-01') });
    expect(line(text, 'Timezone')).toBe('- **Timezone:** Africa/Ceuta');
    expect(rows(text)[0]).toEqual(['Mar 1, 2026, 12:00 AM', valueAt('2026-02-28T23:00Z')]);
  });

  it('a range over a clock change keeps the request of today with old zone data', async () => {
    withZoneData('2026a');
    const archive = archiveService(-18000);
    const text = await ask(archive, DECEMBER, { ...WINNIPEG, ...on('2026-01-05', '2026-03-20') });
    expect(archive.request.mock.calls[0][1]).toMatchObject({ timezone: 'auto', start_date: '2026-01-05', end_date: '2026-03-20' });
    expect(text).not.toContain('Timezone');
    withZoneData('2026e');
    await ask(archive, DECEMBER, { ...WINNIPEG, ...on('2026-01-05', '2026-03-20') });
    expect(archive.request.mock.calls[1][1].timezone).not.toBe('auto');
  });
});

describe('the zone that the archive names decides', () => {
  const enabled = CacheConfig.enabled;
  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = enabled;
  });

  /** The keys and values that the service stores. */
  function stores(archive: Archive): Array<[string, unknown]> {
    const cache = (archive.service as unknown as { cache: { set: (key: string, value: unknown, ttl: number) => void } }).cache;
    const seen: Array<[string, unknown]> = [];
    const set = cache.set.bind(cache);
    cache.set = (key, value, ttl) => {
      seen.push([key, value]);
      set(key, value, ttl);
    };
    return seen;
  }

  it.each([
    ['Yuma, July in December', YUMA, 'America/Phoenix', -25200, DECEMBER, '2026-07-01', '2026-07-01', '2026-07-01T07:00Z'],
    ['Hopi lands, July in December', HOPI, 'America/Phoenix', -25200, DECEMBER, '2026-07-01', '2026-07-01', '2026-07-01T07:00Z'],
    ['Hopi lands, 40 days', HOPI, 'America/Phoenix', -25200, DECEMBER, '2026-06-01', '2026-07-10', '2026-06-02T06:00Z'],
    ['Atikokan, January in July', ATIKOKAN, 'America/Atikokan', -18000, JULY, '2026-01-10', '2026-01-10', '2026-01-10T05:00Z'],
    ['Ceuta, July in July', CEUTA, 'Africa/Ceuta', 7200, '2027-07-20T18:00:00Z', '2026-07-01', '2026-07-01', '2026-06-30T22:00Z'],
  ])('%s: the request, the key and the text of today', async (_name, place, zone, auto, now, start, end, first) => {
    const archive = archiveService(auto, zone);
    const seen = stores(archive);
    const spy = vi.spyOn(archive.service, 'getHistoricalWeather');
    const text = await ask(archive, now, { ...place, ...on(start, end) });
    expect(spy.mock.calls[0]).toHaveLength(6);
    expect(archive.request.mock.calls).toHaveLength(1);
    expect(archive.request.mock.calls[0][1]).toMatchObject({ ...place, timezone: 'auto', start_date: start, end_date: end });
    expect(seen.at(-1)?.[0]).toBe(
      `openmeteo-historical:${place.latitude}:${place.longitude}:${start}:${end}:${start === end ? 'hourly' : 'daily'}-snow-depth:C-kmh-mm`
    );
    expect(text).not.toContain('Timezone');
    expect(text).not.toContain('The clocks changed');
    expect(rows(text)[0][1]).toBe(valueAt(first));
  });

  it.each([
    ['July in December', DECEMBER, -25200, '2026-07-01', '2026-07-01T06:00Z', '2026-07-01', '2026-07-02'],
    ['January in July', JULY, -21600, '2026-01-05', '2026-01-05T07:00Z', '2026-01-05', '2026-01-06'],
  ])('Ciudad Juárez, %s: its own clock and its own name', async (_name, now, auto, day, first, from, to) => {
    const archive = archiveService(auto, 'America/Ciudad_Juarez');
    const text = await ask(archive, now, { ...JUAREZ, ...on(day) });
    expect(archive.request.mock.calls[0][1]).toMatchObject({ timezone: 'GMT', start_date: from, end_date: to });
    expect(line(text, 'Timezone')).toBe('- **Timezone:** America/Ciudad_Juarez');
    expect(rows(text)).toHaveLength(24);
    expect(rows(text)[0]).toEqual([expect.stringContaining(', 12:00 AM'), valueAt(first)]);
    expect(line(text, 'Degree days')).toMatch(/ over 1 day$/);
  });

  it('Ciudad Juárez, a long range: periods, name and note are those of its zone', async () => {
    const archive = archiveService(-25200, 'America/Ciudad_Juarez');
    const text = await ask(archive, DECEMBER, { ...JUAREZ, ...on('2026-02-15', '2026-04-15') });
    expect(archive.request.mock.calls[0][1]).toMatchObject({ timezone: 'GMT-7,GMT-6' });
    expect(line(text, 'Timezone')).toBe('- **Timezone:** America/Ciudad_Juarez');
    expect(text).toContain('on Mar 8, 2026 (23 hours)');
  });

  it('Denver: one small request for the point, and none for a second range', async () => {
    const archive = archiveService(MST);
    const seen = stores(archive);
    await ask(archive, DECEMBER, { ...DENVER, ...on('2026-07-01') });
    await ask(archive, DECEMBER, { ...DENVER, ...on('2026-05-01', '2026-06-20') });
    expect(archive.zoneRequest.mock.calls).toEqual([
      ['/archive', { ...DENVER, start_date: '2026-07-01', end_date: '2026-07-01', daily: 'temperature_2m_max', timezone: 'auto' }],
    ]);
    expect(seen[0]).toEqual(['openmeteo-archive-zone:39.7392:-104.9903', 'America/Denver']);
    expect(archive.request).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date('2026-12-25T18:00:01Z'));
    await ask(archive, '2026-12-25T18:00:01Z', { ...DENVER, ...on('2026-07-02') });
    expect(archive.zoneRequest).toHaveBeenCalledTimes(2);
  });

  it('with the cache off each call asks, and nothing is stored', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    const archive = archiveService(MST);
    const seen = stores(archive);
    const first = await ask(archive, DECEMBER, { ...DENVER, ...on('2026-07-01') });
    expect(await ask(archive, DECEMBER, { ...DENVER, ...on('2026-07-01') })).toBe(first);
    expect(archive.zoneRequest).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([]);
  });

  it('is not asked when our own zone gives the request of today', async () => {
    const archive = archiveService(MST);
    await ask(archive, DECEMBER, { ...DENVER, ...on('2026-12-01', '2026-12-05') });
    expect(archive.zoneRequest).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ['no name', {}],
    ['null', { timezone: null }],
    ['a number', { timezone: 5 }],
    ['a list', { timezone: ['America/Denver'] }],
    ['an empty name', { timezone: '' }],
    ['a name that this Node does not know', { timezone: 'Mars/Olympus' }],
    ["`local`, which Luxon reads as this computer's zone", { timezone: 'local' }],
    ['no body', null],
  ])('%s: the labels of the archive stay, and the next call asks again', async (_name, body) => {
    const archive = archiveService(MST);
    const seen = stores(archive);
    archive.zoneRequest.mockResolvedValueOnce(body);
    const text = await ask(archive, DECEMBER, { ...DENVER, ...on('2026-07-01') });
    expect(archive.request.mock.calls[0][1]).toMatchObject({ timezone: 'auto', start_date: '2026-07-01', end_date: '2026-07-01' });
    expect(text).not.toContain('Timezone');
    expect(rows(text)[0]).toEqual(['Jul 1, 2026, 12:00 AM', valueAt('2026-07-01T07:00Z')]);
    expect(seen.map(([key]) => key)).toEqual(['openmeteo-historical:39.7392:-104.9903:2026-07-01:2026-07-01:hourly-snow-depth:C-kmh-mm']);
    expect(line(await ask(archive, DECEMBER, { ...DENVER, ...on('2026-07-01') }), 'Timezone')).toBe('- **Timezone:** America/Denver');
  });

  it.each([
    ['a rate limit', new RateLimitError('OpenMeteo'), 'Rate limit exceeded for Open-Meteo'],
    ['a time-out', new Error('The archive did not answer in time.'), 'Unable to retrieve historical data: The archive did not answer in time.'],
  ])('%s is the error of the call, with no guess and nothing stored', async (_name, error, shown) => {
    const archive = archiveService(MST);
    const seen = stores(archive);
    archive.zoneRequest.mockRejectedValueOnce(error);
    await expect(ask(archive, DECEMBER, { ...DENVER, ...on('2026-07-01') })).rejects.toThrow(shown);
    expect(archive.request).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
    expect(rows(await ask(archive, DECEMBER, { ...DENVER, ...on('2026-07-01') }))).toHaveLength(24);
  });

  it('a day of the change that has not begun by the zone of the archive is refused, not asked for', async () => {
    // 12:10 AM on 1 November in Denver, 11:10 PM on 31 October in Los Angeles.
    const archive = archiveService(-25200, 'America/Los_Angeles');
    const noaa = { getHistoricalObservations: vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'no')) };
    await expect(ask(archive, '2026-11-01T06:10:00Z', { ...DENVER, ...on('2026-11-01') }, noaa)).rejects.toThrow(
      'Start date (2026-11-01) cannot be in the future. The current date at this location is 2026-10-31 (America/Los_Angeles).'
    );
    expect(archive.request).not.toHaveBeenCalled();
  });
});

it('Toronto after a NOAA 404, just after the change: title, note, list with the zone, rows', async () => {
  const noaa = { getHistoricalObservations: vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'no')) };
  const text = await ask(archiveService(-18000), '2026-11-03T18:00:00Z', { ...TORONTO, ...on('2026-10-31') }, noaa);
  const lines = header(text);
  expect(lines.slice(0, 5)).toEqual([
    HOURLY_TITLE, '', '*NOAA does not cover this location; showing Open-Meteo model data instead.*', '', '- **Period:** 2026-10-31 to 2026-10-31',
  ]);
  expect(lines.slice(-5)).toEqual([SOURCE, '- **Timezone:** America/Toronto', '', '*For the hour that ends at the time shown: wind gusts.*', '']);
  expect(rows(text)[0]).toEqual(['Oct 31, 2026, 12:00 AM', valueAt('2026-10-31T04:00Z')]);
});

describe('asked in October and again in November', () => {
  it('makes one more request, and both answers are right', async () => {
    const archive = archiveService(MDT);
    const day = { ...DENVER, ...on('2026-10-10') };
    const october = await ask(archive, '2026-10-20T18:00:00Z', day);
    expect(await ask(archive, '2026-10-21T18:00:00Z', day)).toBe(october);
    const november = await ask(archive, '2026-11-20T18:00:00Z', day);
    expect(await ask(archive, '2026-11-21T18:00:00Z', day)).toBe(november);
    expect(line(october, 'Timezone')).toBeUndefined();
    expect(line(november, 'Timezone')).toBe('- **Timezone:** America/Denver');
    expect(rows(november)[0]).toEqual(['Oct 10, 2026, 12:00 AM', valueAt('2026-10-10T06:00Z')]);
    expect(archive.request).toHaveBeenCalledTimes(2);
    expect(rows(november)).toEqual(rows(october));
  });
});

describe('the zone of this computer', () => {
  const before = process.env.TZ;
  const reset = (): void => {
    Settings.resetCaches();
    IANAZone.resetCache();
  };
  afterEach(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
    reset();
  });

  it('changes nothing', async () => {
    const seen: Array<{ host: number; texts: string[] }> = [];
    for (const tz of ['UTC', 'Pacific/Auckland']) {
      process.env.TZ = tz;
      reset();
      seen.push({
        host: new Date('2026-07-01T18:00Z').getDate(),
        texts: [
          await ask(archiveService(MST), DECEMBER, { ...DENVER, ...on('2026-11-01') }),
          await ask(archiveService(MST), DECEMBER, { ...DENVER, ...on('2025-11-01', '2026-10-31') }),
        ],
      });
    }
    expect(seen.map(s => s.host)).toEqual([1, 2]);
    expect(seen[1].texts).toEqual(seen[0].texts);
  });
});
