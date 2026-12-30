/**
 * Past weather for a day that is not over, from the archive: the rows stop at the present hour of the place, the
 * header counts only the rows shown, and the answer says so.
 *
 * Driven through handleGetHistoricalWeather (G45) with only `Date` faked. The built bodies have a value for every
 * hour, as the archive does, with the highest temperature, gust and snow depth after the present hour. The two
 * recorded bodies are the archive's own answers for Anchorage, 2026-12-24 at about 11:55Z. Header blocks are
 * compared whole, as lists of lines (G96).
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Settings } from 'luxon';

const swiss = vi.hoisted(() => ({ finish: vi.fn(async () => ''), abandon: vi.fn() }));
vi.mock('../../src/handlers/meteoSwissSection.js', () => ({ startMeteoSwissSection: vi.fn(() => swiss) }));

import { CallerInputError, DataNotFoundError } from '../../src/errors/ApiError.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { markNoaaProductFailure } from '../../src/utils/noaaProductFailure.js';
import { archiveService } from '../helpers/pastArchive.js';

const PARIS = { latitude: 48.8566, longitude: 2.3522 };
const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
const ANCHORAGE = { latitude: 61.2181, longitude: -149.9003 };
const MEXICO_CITY = { latitude: 19.4326, longitude: -99.1332 };

const COVERAGE_NOTE = '*NOAA does not cover this location; showing Open-Meteo model data instead.*';
const PRODUCT_NOTE = '*NOAA could not provide its observations for this location; showing Open-Meteo model data instead.*';

const OLD_TITLE = '# Historical Weather Observations (Hourly)';
const NEW_TITLE = '# Historical Weather (Hourly)';
const DAILY_TITLE = '# Historical Weather Data (Daily Summaries)';
const OLD_SOURCE = '- **Data source:** Open-Meteo Historical Weather API (Reanalysis)';
const NEW_SOURCE = '- **Data source:** Open-Meteo Historical Weather API (weather model, newest hours not final)';

const hourlyNote = (day: string, time: string, zone: string): string =>
  `*${day} is not over at this location: it is ${time} there (${zone}). Hours still to come are not shown, and the lines above do not count them: the source has only forecast values for them. For the rest of the day, use \`get_forecast\`. The newest hours shown are model values, not measurements, and can still change.*`;
const dailyNote = (day: string, last: string, time: string, zone: string): string =>
  `*${day} is not over at this location: it is ${time} there (${zone}). The days below end with ${last}, and the lines above count no later day, because its values would be partly a forecast. For the hours of ${day} so far, ask for that date alone. For the rest of the day, use \`get_forecast\`.*`;

/** Spaces normalised: ICU can put U+202F before AM and PM (G75). */
const norm = (s: string): string => s.replace(/[\u202F\u00A0]/g, ' ');

/** Every date from `start` to `end`, both included. */
function datesFrom(start: string, end: string): string[] {
  const out: string[] = [];
  for (let ms = Date.parse(`${start}T00:00Z`); ms <= Date.parse(`${end}T00:00Z`); ms += 86_400_000) {
    out.push(new Date(ms).toISOString().slice(0, 10));
  }
  return out;
}
const hoursOf = (dates: string[]): string[] =>
  dates.flatMap(date => Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, '0')}:00`));

interface Zone { timezone?: unknown; utc_offset_seconds?: unknown }
const IN_PARIS: Zone = { timezone: 'Europe/Paris', utc_offset_seconds: 3600 };
const IN_TORONTO: Zone = { timezone: 'America/Toronto', utc_offset_seconds: -18000 };
const IN_MEXICO_CITY: Zone = { timezone: 'America/Mexico_City', utc_offset_seconds: -21600 };

const PLACE = { latitude: 48.8928, longitude: 2.292, elevation: 36 };
/** Temperature, gust and snow depth that are the highest of the range, on an hour or a day still to come. */
const PEAK = { temperature: 33, gust: 99, snowMetres: 0.77 };

/** 7 degrees, gust 20 (32 at `gustAt`), no snow; the peaks at `peakAt`. */
function hourlyBody(zone: Zone, dates: string[], peakAt: string, gustAt = '') {
  const time = hoursOf(dates);
  expect(time).toContain(peakAt);
  return {
    ...PLACE,
    ...zone,
    hourly_units: { snow_depth: 'm' },
    hourly: {
      time,
      temperature_2m: time.map(t => (t === peakAt ? PEAK.temperature : 7)),
      wind_speed_10m: time.map(() => 10),
      wind_gusts_10m: time.map(t => (t === peakAt ? PEAK.gust : t === gustAt ? 32 : 20)),
      snow_depth: time.map(t => (t === peakAt ? PEAK.snowMetres : 0)),
    },
  };
}

/** High 9 and low 5 on every day, gust 20; the last date has the peaks. */
function dailyBody(zone: Zone, dates: string[]) {
  const last = dates.length - 1;
  return {
    ...PLACE,
    ...zone,
    daily_units: { snow_depth_max: 'm' },
    daily: {
      time: dates,
      temperature_2m_max: dates.map((_, i) => (i === last ? PEAK.temperature : 9)),
      temperature_2m_min: dates.map(() => 5),
      wind_gusts_10m_max: dates.map((_, i) => (i === last ? PEAK.gust : 20)),
      snow_depth_max: dates.map((_, i) => (i === last ? PEAK.snowMetres : 0)),
    },
  };
}

type Archive = { getHistoricalWeather: Mock<(...args: unknown[]) => Promise<unknown>>; getWeatherDescription: () => string };
const archiveOf = (body: unknown): Archive => ({
  getHistoricalWeather: vi.fn(async () => body),
  getWeatherDescription: () => 'Clear sky',
});

const METRIC = { units: 'metric', time_format: '24h' };
const days = (start_date: string, end_date: string = start_date) => ({ start_date, end_date });

/** One call at `clock`. NOAA refuses with `noaaError`; the Swiss section is the fake handle above. */
async function ask(archive: unknown, clock: string, args: Record<string, unknown>, noaaError?: Error): Promise<string> {
  vi.setSystemTime(new Date(clock));
  const noaa = { getHistoricalObservations: vi.fn(async () => { throw noaaError ?? new Error('NOAA is not asked here'); }) };
  const result = await handleGetHistoricalWeather(
    args, noaa as never, archive as never, {} as never, {} as never,
    undefined, undefined, undefined, undefined, {} as never
  );
  return norm(result.content.map(block => block.text).join('\n'));
}

/** The lines above the first row. */
const headerOf = (text: string): string[] => text.slice(0, text.indexOf('\n\n## ')).split('\n');
const rowsOf = (text: string): string[] => text.split('\n').filter(line => line.startsWith('## ')).map(line => line.slice(3));

/** The rows print gusts, and those are for the hour before their time. */
const GUST_HOUR = '*For the hour that ends at the time shown: wind gusts.*';

function expectNoPeak(text: string): void {
  expect(text).not.toMatch(/\b33°/);
  expect(text).not.toMatch(/\b99 /);
  expect(text).not.toMatch(/\b77\b/);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  swiss.finish.mockClear();
  swiss.abandon.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('hourly rows of a day that is not over', () => {
  const body = () => hourlyBody(IN_PARIS, ['2026-12-23', '2026-12-24'], '2026-12-24T16:00', '2026-12-23T15:00');
  const TWO_DAYS = { ...PARIS, ...days('2026-12-23', '2026-12-24') };

  it('Paris at 12:58, 24h and metric: the whole header, and the last row is the running hour', async () => {
    const text = await ask(archiveOf(body()), '2026-12-24T11:58:00Z', { ...TWO_DAYS, ...METRIC });
    expect(headerOf(text)).toEqual([
      NEW_TITLE,
      '',
      '- **Period:** 2026-12-23 to 2026-12-24',
      '- **Location:** 48.8928°N, 2.2920°E (36m elevation)',
      '- **Number of hours:** 37',
      '- **Rows cover:** Dec 23, 2026, 00:00 to Dec 24, 2026, 12:00',
      '- **Degree days (base 18°C, from daily high and low):** 11 heating · 0 cooling over 1 of 2 days',
      '- **Strongest gust:** 32 km/h, in the hour to Dec 23, 2026, 15:00 (model value for the grid cell, not a measured peak)',
      '- **Snow on the ground:** none (model value for the grid cell)',
      NEW_SOURCE,
      '',
      hourlyNote('Dec 24, 2026', '12:58', 'Europe/Paris'),
      '',
      GUST_HOUR,
    ]);
    expect(rowsOf(text)).toHaveLength(37);
    expect(rowsOf(text)[36]).toBe('Dec 24, 2026, 12:00');
    expect(text).not.toMatch(/observation/i);
    expectNoPeak(text);
  });

  it('Paris at 12:58 PM, 12h and imperial', async () => {
    const text = await ask(archiveOf(body()), '2026-12-24T11:58:00Z', TWO_DAYS);
    expect(headerOf(text)).toEqual([
      NEW_TITLE,
      '',
      '- **Period:** 2026-12-23 to 2026-12-24',
      '- **Location:** 48.8928°N, 2.2920°E (118ft elevation)',
      '- **Number of hours:** 37',
      '- **Rows cover:** Dec 23, 2026, 12:00 AM to Dec 24, 2026, 12:00 PM',
      '- **Degree days (base 65°F, from daily high and low):** 58 heating · 0 cooling over 1 of 2 days',
      '- **Strongest gust:** 32 mph, in the hour to Dec 23, 2026, 3:00 PM (model value for the grid cell, not a measured peak)',
      '- **Snow on the ground:** none (model value for the grid cell)',
      NEW_SOURCE,
      '',
      hourlyNote('Dec 24, 2026', '12:58 PM', 'Europe/Paris'),
      '',
      GUST_HOUR,
    ]);
    expect(text).not.toMatch(/observation/i);
    expectNoPeak(text);
  });

  it('control: when the day is over, the same answer has the old header, every row and the three highest values', async () => {
    const text = await ask(archiveOf(body()), '2026-12-24T23:00:00Z', { ...TWO_DAYS, ...METRIC });
    expect(headerOf(text)).toEqual([
      OLD_TITLE,
      '',
      '- **Period:** 2026-12-23 to 2026-12-24',
      '- **Location:** 48.8928°N, 2.2920°E (36m elevation)',
      '- **Number of observations:** 48',
      '- **Degree days (base 18°C, from daily high and low):** 11 heating · 2 cooling over 2 days',
      '- **Strongest gust:** 99 km/h, in the hour to Dec 24, 2026, 16:00 (model value for the grid cell, not a measured peak)',
      '- **Snow on the ground:** 0 to 77 cm (model value for the grid cell, not a measured depth)',
      OLD_SOURCE,
      '',
      GUST_HOUR,
    ]);
    expect(rowsOf(text)).toHaveLength(48);
    expect(text).toContain('- **Temperature:** 33°C');
  });

  it('today alone has no degree-day line, and is the hours so far', async () => {
    const today = hourlyBody(IN_PARIS, ['2026-12-24'], '2026-12-24T16:00');
    const text = await ask(archiveOf(today), '2026-12-24T11:58:00Z', { ...PARIS, ...days('2026-12-24'), ...METRIC });
    expect(text).not.toContain('Degree days');
    expect(rowsOf(text)).toHaveLength(13);
  });

  // From 11 PM on every hour of the day has begun, so nothing is cut, and the day is still not over.
  it('at 23:30 every row is there, with the note, and the day still counts for no degree days', async () => {
    const late = '2026-12-24T22:30:00Z';
    const note = hourlyNote('Dec 24, 2026', '23:30', 'Europe/Paris');
    const today = hourlyBody(IN_PARIS, ['2026-12-24'], '2026-12-24T16:00');
    const alone = await ask(archiveOf(today), late, { ...PARIS, ...days('2026-12-24'), ...METRIC });
    expect(rowsOf(alone)).toHaveLength(24);
    expect(headerOf(alone)[0]).toBe(NEW_TITLE);
    expect(headerOf(alone)).toContain(note);
    expect(alone).not.toContain('Degree days');
    const both = await ask(archiveOf(body()), late, { ...TWO_DAYS, ...METRIC });
    expect(headerOf(both)).toContain('- **Degree days (base 18°C, from daily high and low):** 11 heating · 0 cooling over 1 of 2 days');
    expect(headerOf(both)).toContain('- **Number of hours:** 48');
    // The highest gust and depth are of an hour that has passed now, so they count.
    expect(both).toContain('**Strongest gust:** 99 km/h');
  });

  it('`limit` counts after the cut', async () => {
    const text = await ask(archiveOf(body()), '2026-12-24T11:58:00Z', { ...TWO_DAYS, ...METRIC, limit: 24 });
    const rows = rowsOf(text);
    expect(rows).toHaveLength(24);
    expect(headerOf(text).slice(4, 6)).toEqual([
      '- **Number of hours:** 24 (of 37 available)',
      `- **Rows cover:** ${rows[0]} to ${rows[23]}`,
    ]);
    expect(rows[23]).toBe('Dec 23, 2026, 23:00');
  });

  it.each([
    ['Toronto, which NOAA does not cover', TORONTO, IN_TORONTO, false, COVERAGE_NOTE, 'America/Toronto', '12:30'],
    ['a point where NOAA fails', TORONTO, IN_TORONTO, true, PRODUCT_NOTE, 'America/Toronto', '12:30'],
  ])('the fallback note stays under the title, and the new note under the list: %s', async (_name, place, zone, product, note, name, time) => {
    const error = new DataNotFoundError('NOAA', 'no');
    if (product) markNoaaProductFailure(error);
    const answer = hourlyBody(zone, ['2026-12-23', '2026-12-24'], '2026-12-24T16:00');
    const text = await ask(archiveOf(answer), '2026-12-24T17:30:00Z', { ...place, ...days('2026-12-23', '2026-12-24'), ...METRIC }, error);
    const lines = text.split('\n');
    expect(lines.slice(0, 5)).toEqual([NEW_TITLE, '', note, '', '- **Period:** 2026-12-23 to 2026-12-24']);
    const source = lines.indexOf(NEW_SOURCE);
    expect(lines.slice(5, source).every(line => line.startsWith('- **'))).toBe(true);
    expect(lines.slice(source, source + 7)).toEqual([
      NEW_SOURCE, '', hourlyNote('Dec 24, 2026', time, name), '', GUST_HOUR, '', '## Dec 23, 2026, 00:00',
    ]);
    expectNoPeak(text);
  });
});

describe('daily rows', () => {
  it('32 dates to today: 31 days, and nothing of today', async () => {
    const archive = archiveOf(dailyBody(IN_PARIS, datesFrom('2026-11-23', '2026-12-24')));
    const text = await ask(archive, '2026-12-24T11:58:00Z', { ...PARIS, ...days('2026-11-23', '2026-12-24'), ...METRIC });
    expect(archive.getHistoricalWeather.mock.calls[0].slice(2, 5)).toEqual(['2026-11-23', '2026-12-24', false]);
    expect(headerOf(text)).toEqual([
      DAILY_TITLE,
      '',
      '- **Period:** 2026-11-23 to 2026-12-24',
      '- **Location:** 48.8928°N, 2.2920°E (36m elevation)',
      '- **Number of days:** 31',
      '- **Degree days (base 18°C, from daily high and low):** 341 heating · 0 cooling over 31 days',
      '- **Strongest gust:** 20 km/h, Nov 23, 2026 (model value for the grid cell, not a measured peak)',
      '- **Snow on the ground:** none (model value for the grid cell)',
      OLD_SOURCE,
      '',
      dailyNote('Dec 24, 2026', 'Dec 23, 2026', '12:58', 'Europe/Paris'),
    ]);
    const rows = rowsOf(text);
    expect([rows.length, rows[0], rows[30]]).toEqual([31, 'Nov 23, 2026', 'Dec 23, 2026']);
    expectNoPeak(text);
  });

  it('a last date that has not begun goes with the present one: Mexico City at 22:00 on the 23rd', async () => {
    const archive = archiveOf(dailyBody(IN_MEXICO_CITY, datesFrom('2026-11-23', '2026-12-24')));
    const text = await ask(archive, '2026-12-24T04:00:00Z', { ...MEXICO_CITY, ...days('2026-11-23', '2026-12-24'), ...METRIC });
    expect(rowsOf(text)).toHaveLength(30);
    expect(headerOf(text)).toContain(dailyNote('Dec 23, 2026', 'Dec 22, 2026', '22:00', 'America/Mexico_City'));
  });

  it('control: when the last day is over, all 32 days and no note', async () => {
    const archive = archiveOf(dailyBody(IN_PARIS, datesFrom('2026-11-23', '2026-12-24')));
    const text = await ask(archive, '2026-12-24T23:00:00Z', { ...PARIS, ...days('2026-11-23', '2026-12-24'), ...METRIC });
    expect(rowsOf(text)).toHaveLength(32);
    expect(text).not.toContain('is not over');
    expect(text).toContain('**Strongest gust:** 99 km/h, Dec 24, 2026');
  });
});

describe('recorded answers of the archive, Anchorage on 2026-12-24 at 2:55 AM', () => {
  const recorded = (name: string): unknown =>
    JSON.parse(readFileSync(new URL(`../fixtures/archive-unfinished-day/anchorage-${name}-20261224T1155Z.json`, import.meta.url), 'utf8'));

  it('hourly: 48 hours came, 27 are shown', async () => {
    const body = recorded('hourly') as { hourly: { time: string[]; temperature_2m: (number | null)[] } };
    expect(body.hourly.temperature_2m.filter(value => value !== null)).toHaveLength(48);
    const error = new DataNotFoundError('NOAA', 'no');
    markNoaaProductFailure(error);
    const text = await ask(archiveOf(body), '2026-12-24T11:55:00Z', { ...ANCHORAGE, ...days('2026-12-23', '2026-12-24') }, error);
    const rows = rowsOf(text);
    expect([rows.length, rows[26]]).toEqual([27, 'Dec 24, 2026, 2:00 AM']);
    expect(headerOf(text)).toContain(hourlyNote('Dec 24, 2026', '2:55 AM', 'America/Anchorage'));
  });

  it('daily: 35 days came, 34 are shown', async () => {
    const text = await ask(archiveOf(recorded('daily')), '2026-12-24T11:55:00Z', { ...ANCHORAGE, ...days('2026-11-20', '2026-12-24') });
    const rows = rowsOf(text);
    expect([rows.length, rows[33]]).toEqual([34, 'Dec 23, 2026']);
    // The recorded values are metric and the labels here are imperial: this holds the count and the labels, not a conversion.
    expect(headerOf(text)).toEqual([
      DAILY_TITLE,
      '',
      '- **Period:** 2026-11-20 to 2026-12-24',
      '- **Location:** 61.2654°N, 149.9273°W (112ft elevation)',
      '- **Number of days:** 34',
      '- **Degree days (base 65°F, from daily high and low):** 2473 heating · 0 cooling over 34 days',
      '- **Strongest gust:** 49 mph, Nov 20, 2026 (model value for the grid cell, not a measured peak)',
      '- **Snow on the ground:** 4 to 15 in (model value for the grid cell, not a measured depth)',
      OLD_SOURCE,
      '',
      dailyNote('Dec 24, 2026', 'Dec 23, 2026', '2:55 AM', 'America/Anchorage'),
    ]);
  });

  it('daily, with the last day in the place of the second: an error, not one day under a note on the forecast', async () => {
    const body = recorded('daily') as { daily: { time: string[] } };
    const { time } = body.daily;
    [time[1], time[34]] = [time[34], time[1]];
    await expect(ask(archiveOf(body), '2026-12-24T11:55:00Z', { ...ANCHORAGE, ...days('2026-11-20', '2026-12-24') })).rejects.toThrow(
      'Unable to retrieve historical data: The times in the answer of the weather archive could not be read, so none of it is shown.'
    );
  });
});

describe('the clock of the answer', () => {
  it('a start that has not begun by the offset of the answer is refused, and the Swiss section is abandoned', async () => {
    const body = hourlyBody({ utc_offset_seconds: -18000 }, ['2026-12-24'], '2026-12-24T16:00');
    const error: unknown = await ask(archiveOf(body), '2026-12-24T04:00:00Z', { ...LONDON, ...days('2026-12-24') }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CallerInputError);
    expect((error as Error).message).toBe(
      'Start date (2026-12-24) cannot be in the future. The current date at this location is 2026-12-23 (UTC-05:00).'
    );
    expect(swiss.abandon).toHaveBeenCalledTimes(1);
    expect(swiss.finish).not.toHaveBeenCalled();
  });

  it('control: an accepted call finishes the Swiss section with the elevation of the answer', async () => {
    const body = hourlyBody({ utc_offset_seconds: 0, timezone: 'Europe/London' }, ['2026-12-24'], '2026-12-24T16:00');
    await ask(archiveOf(body), '2026-12-24T04:00:00Z', { ...LONDON, ...days('2026-12-24') });
    expect(swiss.finish).toHaveBeenCalledExactlyOnceWith(36);
    expect(swiss.abandon).not.toHaveBeenCalled();
  });

  it('is read once, before the archive is asked', async () => {
    const body = hourlyBody(IN_PARIS, ['2026-12-24'], '2026-12-24T16:00');
    const archive = archiveOf(body);
    archive.getHistoricalWeather.mockImplementation(async () => {
      vi.setSystemTime(new Date('2026-12-24T12:00:01Z'));
      return body;
    });
    const text = await ask(archive, '2026-12-24T11:59:59Z', { ...PARIS, ...days('2026-12-24'), ...METRIC });
    expect(rowsOf(text)[rowsOf(text).length - 1]).toBe('Dec 24, 2026, 12:00');
    expect(text).toContain('it is 12:59 there');
  });

  it.each([
    ['no offset', undefined],
    ['an offset that is a string', '32400'],
  ])('%s: the cut follows our own zone', async (_name, utc_offset_seconds) => {
    const body = hourlyBody({ timezone: 'Asia/Tokyo', utc_offset_seconds }, ['2026-12-24'], '2026-12-24T16:00');
    const text = await ask(archiveOf(body), '2026-12-24T11:58:00Z', { ...PARIS, ...days('2026-12-24'), ...METRIC });
    expect(rowsOf(text)).toHaveLength(13);
    expect(headerOf(text)).toContain(hourlyNote('Dec 24, 2026', '12:58', 'Europe/Paris'));
  });
});

describe('a place ahead of UTC by a part hour', () => {
  const DELHI = { latitude: 28.6139, longitude: 77.209 };
  const recorded = (): unknown =>
    JSON.parse(readFileSync(new URL('../fixtures/archive-unfinished-day/delhi-hourly-20261224T1156Z.json', import.meta.url), 'utf8'));
  const TODAY = { ...DELHI, ...days('2026-12-24'), ...METRIC };

  // The recorded row 17:00 holds the value of 12:00Z, and is shown as 17:30, the time there.
  it.each([
    ['2026-12-24T11:59:00Z', '17:29', 17, 'Dec 24, 2026, 16:30'],
    ['2026-12-24T12:00:00Z', '17:30', 18, 'Dec 24, 2026, 17:30'],
  ])('at %s, %s there', async (clock, there, count, last) => {
    const text = await ask(archiveOf(recorded()), clock, TODAY);
    const rows = rowsOf(text);
    expect([rows.length, rows[rows.length - 1]]).toEqual([count, last]);
    expect(headerOf(text)).toContain(hourlyNote('Dec 24, 2026', there, 'Asia/Kolkata'));
  });

  // In the first half hour of the day its first row is still ahead. Until UTC reaches the date, at 05:30 there, the
  // hours come in UTC, so that part has the fake archive: the recorded body is in local time.
  it('today alone: refused before local midnight, then a sentence, then a row for each hour that has passed', async () => {
    await expect(ask(archiveOf(recorded()), '2026-12-23T18:29:59Z', TODAY)).rejects.toThrow(
      'Start date (2026-12-24) cannot be in the future. The current date at this location is 2026-12-23 (Asia/Kolkata).'
    );
    expect(await ask(archiveService(19800).service, '2026-12-23T18:45:00Z', TODAY)).toBe(
      'No hourly values yet for 2026-12-24. That day began less than an hour ago at this location (it is Dec 24, 2026, 00:15 there, Asia/Kolkata), and the weather archive has no value for it yet. Ask again in an hour.'
    );
    expect(rowsOf(await ask(archiveService(19800).service, '2026-12-23T19:05:00Z', TODAY))).toEqual(['Dec 24, 2026, 00:30']);
    const rows = rowsOf(await ask(archiveOf(recorded()), '2026-12-24T00:00:00Z', TODAY));
    expect([rows.length, rows[5]]).toEqual([6, 'Dec 24, 2026, 05:30']);
  });
});

describe('a damaged time list', () => {
  const UNREADABLE =
    'Unable to retrieve historical data: The times in the answer of the weather archive could not be read, so none of it is shown.';

  it.each([null, ''])('is an error, not an answer with rows missing: %j first', async bad => {
    const hourly = hourlyBody(IN_PARIS, ['2026-12-24'], '2026-12-24T16:00');
    (hourly.hourly.time as unknown[])[0] = bad;
    await expect(ask(archiveOf(hourly), '2026-12-24T11:58:00Z', { ...PARIS, ...days('2026-12-24') })).rejects.toThrow(UNREADABLE);
    const daily = dailyBody(IN_PARIS, datesFrom('2026-11-23', '2026-12-24'));
    (daily.daily.time as unknown[])[0] = bad;
    await expect(ask(archiveOf(daily), '2026-12-24T11:58:00Z', { ...PARIS, ...days('2026-11-23', '2026-12-24') })).rejects.toThrow(UNREADABLE);
  });

  it('a bad time in the middle is the same error', async () => {
    const body = hourlyBody(IN_PARIS, ['2026-12-24'], '2026-12-24T16:00');
    body.hourly.time[5] = '';
    await expect(ask(archiveOf(body), '2026-12-24T11:58:00Z', { ...PARIS, ...days('2026-12-24') })).rejects.toThrow(UNREADABLE);
  });

  it('an answer for later dates only has no row, and is an error', async () => {
    const body = hourlyBody(IN_PARIS, ['2026-12-25'], '2026-12-25T16:00');
    await expect(ask(archiveOf(body), '2026-12-24T11:58:00Z', { ...PARIS, ...days('2026-12-24') })).rejects.toThrow(
      'Unable to retrieve historical data: No weather data available in response'
    );
  });
});

describe('a range that is over', () => {
  it('is as before: title, labels, source and no note', async () => {
    const body = hourlyBody(IN_PARIS, datesFrom('2026-12-20', '2026-12-23'), '2026-12-23T16:00');
    const text = await ask(archiveOf(body), '2026-12-24T11:58:00Z', { ...PARIS, ...days('2026-12-20', '2026-12-23'), ...METRIC });
    const header = headerOf(text);
    expect([header[0], header[4], header[header.length - 3], header[header.length - 1]]).toEqual([OLD_TITLE, '- **Number of observations:** 96', OLD_SOURCE, GUST_HOUR]);
    expect(text).not.toContain('Rows cover');
    expect(text).not.toContain('is not over');
  });
});

describe('the stored answer', () => {
  it('stays whole: 5 minutes later one more hour is shown, from the same request', async () => {
    const service = new OpenMeteoService();
    service.clearCache();
    const body = hourlyBody(IN_PARIS, ['2026-12-23', '2026-12-24'], '2026-12-24T16:00');
    const before = structuredClone(body);
    const makeRequest = vi
      .spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest')
      .mockResolvedValue(body);
    const args = { ...PARIS, ...days('2026-12-23', '2026-12-24'), ...METRIC };
    const first = rowsOf(await ask(service, '2026-12-24T11:58:00Z', args));
    const second = rowsOf(await ask(service, '2026-12-24T12:03:00Z', args));
    expect(makeRequest).toHaveBeenCalledTimes(1);
    expect([first.length, second.length, second[37]]).toEqual([37, 38, 'Dec 24, 2026, 13:00']);
    expect(body).toEqual(before);
  });
});

describe('the zone of this computer', () => {
  const original = process.env.TZ;
  const setZone = (zone: string | undefined): void => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
    Settings.resetCaches(); // Luxon keeps the first host zone that it saw (G303)
  };
  afterEach(() => setZone(original));

  it('changes nothing', async () => {
    const run = async (zone: string) => {
      setZone(zone);
      const hostDay = new Date('2026-12-24T12:00:00Z').getDate();
      const hourly = hourlyBody({}, ['2026-12-23', '2026-12-24'], '2026-12-24T16:00');
      const daily = dailyBody(IN_PARIS, datesFrom('2026-11-23', '2026-12-24'));
      return {
        hostDay,
        texts: [
          await ask(archiveOf(hourly), '2026-12-24T11:58:00Z', { ...PARIS, ...days('2026-12-23', '2026-12-24') }),
          await ask(archiveOf(daily), '2026-12-24T11:58:00Z', { ...PARIS, ...days('2026-11-23', '2026-12-24') }),
        ],
      };
    };
    const utc = await run('UTC');
    const auckland = await run('Pacific/Auckland');
    expect([utc.hostDay, auckland.hostDay]).toEqual([24, 25]); // the switch worked
    expect(auckland.texts).toEqual(utc.texts);
  });
});
