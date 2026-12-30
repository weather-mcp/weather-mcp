/**
 * A row that the source left out of an hourly list (not a row with no value): the hourly forecast, its two blocks by
 * day and hourly past weather say so. A whole list, a clock change included, says nothing. Through the handlers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { missingRows } from '../../src/utils/answerClock.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const LIST_LINE = '*Hours are missing from this list: the source left them out, or sent a time that cannot be read.*\n\n';
const SNOW_NOTE = ' (hours missing, so the lowest and highest can be others)';
const WORST_NOTE = '*Hours of this day are missing from the data, so a worse hour is possible.*';
const PAST_LINE = '- **Hours missing:** some hours are missing from the answer of the source, so a stronger gust, or less or more snow on the ground, is possible\n';

/** Whole days of hourly labels from a date on. */
const labels = (first: string, days: number): string[] =>
  Array.from({ length: days * 24 }, (_, i) => new Date(Date.parse(`${first}T00:00Z`) + i * 3_600_000).toISOString().slice(0, 16));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2026-01-10T20:20:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('missingRows', () => {
  const two = labels('2026-01-10', 2);
  const DATES = ['2026-01-10', '2026-01-11'];
  it.each<[string, unknown[], boolean, boolean, boolean]>([
    ['whole', two, false, false, false],
    ['empty', [], false, false, false],
    ['an hour twice', [...two.slice(0, 5), two[4], ...two.slice(5)], false, false, false],
    ['a gap on the second day', two.filter((_, i) => i !== 30), true, false, true],
    ['no first hour', two.slice(1), true, true, false],
    ['no last hour', two.slice(0, 47), true, false, true],
    ['no first day', two.slice(24), true, true, false],
    ['no last day', two.slice(0, 24), true, false, true],
    ['an hour twice and a gap: the clock of the rows is not certain', [...two.slice(0, 5), two[4], ...two.slice(5, 47)], true, true, true],
    ['a label of another century', [...two, '9999-01-01T00:00'], true, true, true],
    ['a time that cannot be read', two.map((t, i) => (i === 30 ? 'soon' : t)), true, true, true]
  ])('%s', (_label, time, any, first, second) => {
    const missing = missingRows(time, DATES);
    expect([missing.any, missing.on('2026-01-10'), missing.on('2026-01-11')]).toEqual([any, first, second]);
  });

  it('sees a whole day that is left out', () => {
    const three = labels('2026-01-10', 3).filter(t => !t.startsWith('2026-01-11'));
    const missing = missingRows(three, []);
    expect([missing.any, missing.on('2026-01-10'), missing.on('2026-01-11'), missing.on('2026-01-12')]).toEqual([true, false, true, false]);
  });

  it('does not wait for an hour that is still to come', () => {
    expect(missingRows(two.slice(0, 40), DATES, { until: '2026-01-11T15:00' }).any).toBe(false);
    expect(missingRows(two.slice(0, 39), DATES, { until: '2026-01-11T15:00' }).any).toBe(true);
  });

  it.each(['1960-01-01', '1969-12-31', '2020-01-01'])('has no gap for an hour that comes twice from %s on', first => {
    const days = labels(first, 3);
    expect(missingRows([...days.slice(0, 2), days[1], ...days.slice(2)], [first]).any).toBe(false);
  });
});

/** The hourly forecast for Regina (or another zone), two days, with the rows of `gone` left out of the source's lists. */
async function forecast(gone: number[], place = { timezone: 'America/Regina', offset: -21600, first: '2026-01-10' }, dates?: unknown): Promise<string> {
  const time = labels(place.first, 2).filter((_, i) => !gone.includes(i));
  const answer = {
    elevation: 500, timezone: place.timezone, utc_offset_seconds: place.offset, hourly_units: { snow_depth: 'm' },
    daily: { time: dates ?? [...new Set(labels(place.first, 2).map(t => t.slice(0, 10)))], temperature_2m_max: [-30, -30], temperature_2m_min: [-40, -40] },
    hourly: { time, temperature_2m: time.map(() => -30), snow_depth: time.map(() => 0.3) }
  };
  const hours = {
    timezone: place.timezone, utc_offset_seconds: place.offset,
    hourly: {
      time, temperature_2m: time.map(() => -30), relative_humidity_2m: time.map(() => 70),
      wind_speed_10m: time.map(() => 20), is_day: time.map(() => 0), cloud_cover: time.map(() => 10)
    }
  };
  const service = { getForecast: async () => answer, getThermalStressHours: async () => hours, getWeatherDescription: () => 'WX' };
  return textOf(await handleGetForecast(
    { latitude: 50.4452, longitude: -104.6189, granularity: 'hourly', source: 'openmeteo', units: 'metric', days: 2, detail: 'full' },
    NONE, service as never, NONE, NONE, undefined, undefined, undefined, undefined, undefined, true
  )).replace(/[\u202F\u00A0]/g, ' ');
}

describe('the hourly forecast', () => {
  it('says that a row is missing, above the rows and at its day only', async () => {
    const text = await forecast([30]);
    expect(text.split(LIST_LINE)).toHaveLength(2);
    expect(text.indexOf(LIST_LINE)).toBeLessThan(text.indexOf('\n## '));
    expect(text).toContain('- **Saturday, January 10:** snow on the ground 30 cm\n');
    expect(text).toContain(`- **Sunday, January 11:** snow on the ground 30 cm${SNOW_NOTE}\n`);
    expect(text).toContain('- **Saturday, January 10:** 🥶 **Frostbite risk');
    expect(text).toContain(`- **Sunday, January 11:** ${WORST_NOTE}\n`);
    expect(text.split(WORST_NOTE)).toHaveLength(2);
  });

  it.each([[[47]], [Array.from({ length: 24 }, (_, i) => 24 + i)]])('says that the end of the list is missing', async gone => {
    const text = await forecast(gone);
    expect(text).toContain(LIST_LINE);
    if (gone.length > 1) return;
    expect(text).toContain(`- **Sunday, January 11:** snow on the ground 30 cm${SNOW_NOTE}\n`);
    expect(text).toContain(`- **Sunday, January 11:** ${WORST_NOTE}\n`);
    expect(text.split(WORST_NOTE)).toHaveLength(2);
  });

  it.each<[string, unknown]>([['a text', 'broken'], ['an object', { a: 1 }], ['an object with a length', { length: 2 }], ['no dates', [null, 5, {}, 'soon', '2026-02-30']]])('judges the list by its own labels when the days are %s', async (_label, dates) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const whole = await forecast([], undefined, dates);
    expect(whole).toContain('\n## Jan 10, 2026');
    expect(whole).not.toContain(LIST_LINE);
    expect(await forecast([30], undefined, dates)).toContain(LIST_LINE);
    expect(JSON.stringify(log.mock.calls)).not.toContain('thermal-stress lines failed');
    log.mockRestore();
  });

  // The source's 11 PM of 8 March is midnight of 9 March there, and its midnight of 2 November is 11 PM of 1 November.
  it.each([
    [23, -25200, '2026-03-08', 'Monday, March 9', 'Sunday, March 8'],
    [24, -21600, '2026-11-01', 'Sunday, November 1', 'Monday, November 2']
  ])('marks the day of the place over a clock change: row %s from %s', async (row, offset, first, marked, whole) => {
    vi.setSystemTime(new Date(Date.parse(`${first}T06:20Z`) - offset * 1000));
    const text = await forecast([row], { timezone: 'America/Denver', offset, first });
    expect(text).toContain(`- **${marked}:** snow on the ground 30 cm${SNOW_NOTE}\n`);
    expect(text).toContain(`- **${whole}:** snow on the ground 30 cm\n`);
    expect(text).toContain(`- **${marked}:** ${WORST_NOTE}\n`);
    expect(text).not.toContain(`- **${whole}:** ${WORST_NOTE}`);
  });

  it.each([
    ['a whole list', { timezone: 'America/Regina', offset: -21600, first: '2026-01-10' }],
    ['half an hour in the offset', { timezone: 'Asia/Kolkata', offset: 19800, first: '2026-01-11' }],
    ['a day of 23 hours', { timezone: 'America/Denver', offset: -25200, first: '2026-03-08' }],
    ['a day of 25 hours', { timezone: 'America/Denver', offset: -21600, first: '2026-11-01' }]
  ])('says nothing with %s', async (_label, place) => {
    vi.setSystemTime(new Date(Date.parse(`${place.first}T06:20Z`) - place.offset * 1000));
    const text = await forecast([], place);
    expect(text).toContain('snow on the ground 30 cm');
    expect(text).toContain('Frostbite risk');
    expect(text).not.toMatch(/hours (of this day )?(are )?missing/i);
  });
});

describe('hourly past weather', () => {
  async function past(gone: number[]): Promise<string> {
    const time = labels('2020-01-01', 3).filter((_, i) => !gone.includes(i));
    const answer = {
      latitude: 51.5, longitude: -0.13, utc_offset_seconds: 0, timezone: 'Europe/London', elevation: 11, hourly_units: { snow_depth: 'm' },
      hourly: { time, temperature_2m: time.map(() => 5), wind_gusts_10m: time.map(() => 30), snow_depth: time.map(() => 0.1) }
    };
    return textOf(await handleGetHistoricalWeather(
      { latitude: 51.5074, longitude: -0.1278, start_date: '2020-01-01', end_date: '2020-01-03' },
      NONE, { getHistoricalWeather: async () => answer, getWeatherDescription: () => 'WX' } as never, NONE, NONE
    ));
  }

  it('says that a row is missing, above the strongest gust', async () => {
    const text = await past([30]);
    expect(text).toContain(`${PAST_LINE}- **Strongest gust:**`);
    expect(text).toContain('- **Snow on the ground:**');
  });

  it.each([['last hour', 71, 1], ['first day', 0, 24], ['last day', 48, 24]])('says that the %s is missing', async (_label, from, count) => {
    expect(await past(Array.from({ length: count }, (_, i) => from + i))).toContain(PAST_LINE);
  });

  it('says nothing with a whole list', async () => {
    expect(await past([])).not.toContain('Hours missing');
  });
});
