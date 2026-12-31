/**
 * The header of get_historical_weather, and the length of range that still gets hourly rows.
 *
 * Driven through handleGetHistoricalWeather with fake services and only `Date` faked. Every date and
 * every limit is a literal, never read from the constant that it tests (G160). The constant itself
 * has a line of its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiConstants } from '../../src/config/displayThresholds.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { textOf } from '../helpers/toolResult.js';

const LONDON = { latitude: 51.5074, longitude: -0.1278 };

type Body = Record<string, unknown>;

const PLACE = { latitude: 51.5, longitude: -0.13, elevation: 11, timezone: 'Europe/London' };

/** `count` dates from `start`, as the archive names them. */
function datesFrom(start: string, count: number): string[] {
  const first = Date.parse(`${start}T00:00:00Z`);
  return Array.from({ length: count }, (_, d) => new Date(first + d * 86_400_000).toISOString().slice(0, 10));
}

function hourlyBody(start: string, count: number, extra: (time: string[]) => Body = () => ({})): Body {
  const time = datesFrom(start, count).flatMap(date =>
    Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, '0')}:00`)
  );
  return { ...PLACE, hourly_units: { snow_depth: 'm' }, hourly: { time, wind_speed_10m: time.map(() => 10), ...extra(time) } };
}

function dailyBody(start: string, count: number, extra: (time: string[]) => Body = () => ({})): Body {
  const time = datesFrom(start, count);
  return { ...PLACE, daily_units: { snow_depth_max: 'm' }, daily: { time, wind_speed_10m_max: time.map(() => 10), ...extra(time) } };
}

/** An archive that answers by hour or by day, as it is asked. */
function archive(hourly: Body, daily: Body) {
  return {
    getHistoricalWeather: vi.fn(async (...asked: unknown[]) => (asked[4] === true ? hourly : daily)),
    getWeatherDescription: () => 'Clear sky',
  };
}

interface Services {
  noaa?: unknown;
  openMeteo?: unknown;
  store?: unknown;
}

/** Spaces normalised: ICU can put U+202F before AM and PM (G75). */
async function ask(args: Body, { noaa = {}, openMeteo = {}, store = {} }: Services): Promise<string> {
  const result = await handleGetHistoricalWeather(args, noaa as never, openMeteo as never, store as never, {} as never);
  return textOf(result).replace(/[\u202F\u00A0]/g, ' ');
}

const headings = (text: string): string[] => text.split('\n').filter(line => line.startsWith('## '));

// In winter, as the London dates asked for. The US block below has its own clock.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-02-15T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('hourly rows for up to 31 dates, both included', () => {
  it('the limit is 31 dates', () => {
    expect(ApiConstants.maxHourlyHistoricalDays).toBe(31);
  });

  it.each([
    ['31 dates to the end of a year', '2025-12-01', '2025-12-31', true],
    ['32 dates into the next year', '2025-12-01', '2026-01-01', false],
    ['31 dates across a leap day', '2024-02-01', '2024-03-02', true],
    ['32 dates across a leap day', '2024-02-01', '2024-03-03', false],
    ['one date', '2025-01-05', '2025-01-05', true],
  ])('%s', async (_name, start_date, end_date, hourly) => {
    const openMeteo = archive(hourlyBody(start_date, 1), dailyBody(start_date, 1));
    await ask({ ...LONDON, start_date, end_date }, { openMeteo });
    expect(openMeteo.getHistoricalWeather.mock.calls.map(call => call.slice(2, 5))).toEqual([[start_date, end_date, hourly]]);
  });

  it('32 dates give a summary for each day, whatever `limit` is', async () => {
    const openMeteo = archive(hourlyBody('2025-12-01', 32), dailyBody('2025-12-01', 32));
    const text = await ask({ ...LONDON, start_date: '2025-12-01', end_date: '2026-01-01', limit: 10 }, { openMeteo });
    expect(text.split('\n')[0]).toBe('# Historical Weather Data (Daily Summaries)');
    expect(headings(text)).toHaveLength(32);
    expect(headings(text).at(-1)).toBe('## Jan 1, 2026');
  });
});

/** Everything above the first `## `, as lines. */
function headerLines(text: string): string[] {
  const end = text.indexOf('\n## ');
  expect(end).toBeGreaterThan(-1);
  return text.slice(0, end).split('\n');
}

const JANUARY_WEEK = { ...LONDON, start_date: '2025-01-05', end_date: '2025-01-11', units: 'imperial' };
const LONG_RANGE = { ...LONDON, start_date: '2025-01-01', end_date: '2025-02-15', units: 'imperial' };

/** Every day of the week has a high of 50 and a low of 30; the gust of 45 is the hour 6 January, 3 PM. */
const weekHourly = hourlyBody('2025-01-05', 7, time => ({
  temperature_2m: time.map(t => (t.endsWith('T00:00') ? 30 : t.endsWith('T12:00') ? 50 : 40)),
  wind_gusts_10m: time.map(t => (t === '2025-01-06T15:00' ? 45 : 20)),
  snow_depth: time.map(() => 0),
}));
const longDaily = dailyBody('2025-01-01', 46, time => ({
  temperature_2m_max: time.map(() => 50),
  temperature_2m_min: time.map(() => 30),
  wind_gusts_10m_max: time.map(t => (t === '2025-01-06' ? 45 : 20)),
  snow_depth_max: time.map(() => 0),
}));

const HOURLY_TITLE = '# Historical Weather Observations (Hourly)';
const DAILY_TITLE = '# Historical Weather Data (Daily Summaries)';
const LOCATION = '- **Location:** 51.5000°N, 0.1300°W (36ft elevation)';
const DEGREE_DAYS = '- **Degree days (base 65°F, from daily high and low):** 175 heating · 0 cooling over 7 days';
const GUST = '- **Strongest gust:** 45 mph, in the hour to Jan 6, 2025, 3:00 PM (model value for the grid cell, not a measured peak)';
const SNOW = '- **Snow on the ground:** none (model value for the grid cell)';
const ARCHIVE_SOURCE = '- **Data source:** Open-Meteo Historical Weather API (Reanalysis)';

describe('the archive header is a list', () => {
  const week = (args: Body = {}): Promise<string> => ask({ ...JANUARY_WEEK, ...args }, { openMeteo: archive(weekHourly, longDaily) });

  it('by hour, every hour shown', async () => {
    expect(headerLines(await week())).toEqual([
      HOURLY_TITLE,
      '',
      '- **Period:** 2025-01-05 to 2025-01-11',
      LOCATION,
      '- **Number of observations:** 168',
      DEGREE_DAYS,
      GUST,
      SNOW,
      ARCHIVE_SOURCE,
      '',
      '*For the hour that ends at the time shown: wind gusts.*',
      '',
    ]);
  });

  it('by hour, cut by `limit`: the rows shown are named after the count', async () => {
    const text = await week({ limit: 24 });
    expect(headerLines(text)).toEqual([
      HOURLY_TITLE,
      '',
      '- **Period:** 2025-01-05 to 2025-01-11',
      LOCATION,
      '- **Number of observations:** 24 (of 168 available)',
      '- **Rows cover:** Jan 5, 2025, 12:00 AM to Jan 5, 2025, 11:00 PM',
      DEGREE_DAYS,
      GUST,
      SNOW,
      ARCHIVE_SOURCE,
      '',
      '*For the hour that ends at the time shown: wind gusts.*',
      '',
    ]);
    expect([headings(text)[0], headings(text).at(-1)]).toEqual(['## Jan 5, 2025, 12:00 AM', '## Jan 5, 2025, 11:00 PM']);
  });

  it.each([
    ['24-hour clock', { limit: 24, time_format: '24h' }, ['- **Rows cover:** Jan 5, 2025, 00:00 to Jan 5, 2025, 23:00']],
    ['all hours but the last', { limit: 167 }, ['- **Rows cover:** Jan 5, 2025, 12:00 AM to Jan 11, 2025, 10:00 PM']],
    ['one hour', { limit: 1 }, ['- **Rows cover:** Jan 5, 2025, 12:00 AM to Jan 5, 2025, 12:00 AM']],
    ['a limit equal to the number of hours', { limit: 168 }, []],
  ])('the hours shown: %s', async (_name, args, expected) => {
    expect(headerLines(await week(args)).filter(line => line.includes('Rows cover'))).toEqual(expected);
  });

  it('the hours shown are read from the answer, so a missing hour does not move the end', async () => {
    const time = ['2025-01-05T01:00', '2025-01-05T03:00', '2025-01-05T04:00'];
    const gap = { ...PLACE, hourly_units: {}, hourly: { time, wind_speed_10m: [10, 10, 10] } };
    const args = { ...LONDON, start_date: '2025-01-05', end_date: '2025-01-05', limit: 2, units: 'imperial' };
    const text = await ask(args, { openMeteo: archive(gap, longDaily) });
    expect(headings(text)).toEqual(['## Jan 5, 2025, 1:00 AM', '## Jan 5, 2025, 3:00 AM']);
    expect(headerLines(text)).toContain('- **Rows cover:** Jan 5, 2025, 1:00 AM to Jan 5, 2025, 3:00 AM');
  });

  it.each([
    ['the default limit of 168', '2025-01-30', 30, {}, '168 (of 720 available)', 'Jan 7, 2025, 11:00 PM', 168],
    ['743 of 744', '2025-01-31', 31, { limit: 743 }, '743 (of 744 available)', 'Jan 31, 2025, 10:00 PM', 743],
  ])('a long hourly answer, cut by %s', async (_name, end_date, days, args, count, last, rows) => {
    const range = { ...LONDON, start_date: '2025-01-01', end_date, units: 'imperial', ...args };
    const text = await ask(range, { openMeteo: archive(hourlyBody('2025-01-01', days), longDaily) });
    const lines = headerLines(text);
    const at = lines.indexOf(`- **Number of observations:** ${count}`);
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toBe(`- **Rows cover:** Jan 1, 2025, 12:00 AM to ${last}`);
    expect(headings(text)).toHaveLength(rows);
    expect(headings(text).at(-1)).toBe(`## ${last}`);
  });

  it.each([
    ['no limit', {}],
    ['a limit below the number of days', { limit: 10 }],
  ])('by day, %s: every day is shown, so no hours are named', async (_name, args) => {
    const text = await ask({ ...LONG_RANGE, ...args }, { openMeteo: archive(weekHourly, longDaily) });
    expect(headerLines(text)).toEqual([
      DAILY_TITLE,
      '',
      '- **Period:** 2025-01-01 to 2025-02-15',
      LOCATION,
      '- **Number of days:** 46',
      '- **Degree days (base 65°F, from daily high and low):** 1150 heating · 0 cooling over 46 days',
      '- **Strongest gust:** 45 mph, Jan 6, 2025 (model value for the grid cell, not a measured peak)',
      SNOW,
      ARCHIVE_SOURCE,
      '',
    ]);
    expect(headings(text)).toHaveLength(46);
  });

  it.each([
    ['by hour', JANUARY_WEEK, HOURLY_TITLE, '- **Period:** 2025-01-05 to 2025-01-11', '- **Number of observations:** 168'],
    ['by day', LONG_RANGE, DAILY_TITLE, '- **Period:** 2025-01-01 to 2025-02-15', '- **Number of days:** 46'],
  ])('%s: a line that does not apply leaves no empty item', async (_name, args, title, period, count) => {
    const text = await ask(args, { openMeteo: archive(hourlyBody('2025-01-05', 7), dailyBody('2025-01-01', 46)) });
    expect(headerLines(text)).toEqual([title, '', period, LOCATION, count, ARCHIVE_SOURCE, '']);
  });

  it('a saved place keeps its own paragraph above the title', async () => {
    const store = { get: () => ({ name: 'London, England', latitude: 51.5074, longitude: -0.1278 }), getAll: () => ({}) };
    const args = { location_name: 'home', start_date: '2025-01-05', end_date: '2025-01-11', units: 'imperial' };
    const text = await ask(args, { openMeteo: archive(weekHourly, longDaily), store });
    const lines = headerLines(text);
    expect(lines[0]).toBe('**Location:** home (51.5074, -0.1278)');
    expect(lines.slice(1, 6)).toEqual(['', HOURLY_TITLE, '', '- **Period:** 2025-01-05 to 2025-01-11', LOCATION]);
  });
});

describe('the header of recent US observations is a list', () => {
  beforeEach(() => {
    vi.setSystemTime(new Date('2026-04-05T12:00:00Z'));
  });

  const DENVER = { latitude: 39.7392, longitude: -104.9903, start_date: '2026-04-03', end_date: '2026-04-03' };
  const at = (timestamp: string): Body => ({
    properties: { timestamp, temperature: { unitCode: 'wmoUnit:degC', value: 20 } },
  });
  // 5:53 PM and 4:53 PM in Denver, newest first, as NOAA sends them.
  const features = [at('2026-04-03T23:53:00Z'), at('2026-04-03T22:53:00Z')];
  const LIST = [
    '# Historical Weather Observations',
    '',
    '- **Period:** 2026-04-03 to 2026-04-03',
    '- **Number of observations:** 2',
    '- **Data source:** NOAA Real-time API',
    '- **Timezone:** America/Denver',
    '',
  ];

  const NOT_SHOWN = ['*These reports are shown without precipitation amounts and wind gusts; that does not mean there were none.*', ''];

  it('all rows shown', async () => {
    const text = await ask(DENVER, { noaa: { getHistoricalObservations: vi.fn().mockResolvedValue({ features }) } });
    expect(headerLines(text)).toEqual([...LIST, ...NOT_SHOWN]);
  });

  it('a full answer: the period of its rows stays a paragraph below the list', async () => {
    const text = await ask({ ...DENVER, limit: 2 }, { noaa: { getHistoricalObservations: vi.fn().mockResolvedValue({ features }) } });
    const lines = headerLines(text);
    expect(lines.slice(0, 7)).toEqual(LIST);
    expect(lines[7]).toMatch(/^\*\*Rows cover:\*\* Apr 3, 2026, 4:53 PM.* to Apr 3, 2026, 5:53 PM/);
    expect(lines[8]).toBe('');
    expect(lines[9]).toMatch(/^\*The limit of 2 observations was reached\./);
    expect(lines.slice(10)).toEqual(['', ...NOT_SHOWN]);
  });

  it('the archive answer after a NOAA 404: title, note, list', async () => {
    const noaa = { getHistoricalObservations: vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'no')) };
    const body = hourlyBody('2026-04-03', 1);
    expect(headerLines(await ask({ ...DENVER, units: 'imperial' }, { noaa, openMeteo: archive(body, body) }))).toEqual([
      HOURLY_TITLE,
      '',
      '*NOAA does not cover this location; showing Open-Meteo model data instead.*',
      '',
      '- **Period:** 2026-04-03 to 2026-04-03',
      LOCATION,
      '- **Number of observations:** 24',
      ARCHIVE_SOURCE,
      '',
    ]);
  });
});
