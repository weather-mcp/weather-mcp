/**
 * The cut of a past weather answer at the present hour of the place, and the two notes that say so.
 * Pure: every instant is a literal, and none is built from the code under test (G160).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Settings } from 'luxon';

import { cutToNow, placeClock, unfinishedDayNote } from '../../src/utils/unfinishedDay.js';

const ANCHORAGE = { offset: -32400, zone: 'America/Anchorage' };
const AUCKLAND = { offset: 46800, zone: 'Pacific/Auckland' };
const DELHI = { offset: 19800, zone: 'Asia/Kolkata' };

/** Spaces normalised: ICU can put U+202F before AM and PM (G75). */
const norm = (s: string): string => s.replace(/[\u202F\u00A0]/g, ' ');

const two = (n: number): string => String(n).padStart(2, '0');
const hoursOf = (...dates: string[]): string[] =>
  dates.flatMap(date => Array.from({ length: 24 }, (_, h) => `${date}T${two(h)}:00`));

/** An hourly body: one row for every hour, the row number as the value, and members that no reader knows. */
const hourlyBody = (time: unknown[]) => ({
  elevation: 5,
  hourly_units: { time: 'iso8601', temperature_2m: '°C' },
  hourly: { time, temperature_2m: time.map((_, i) => i), an_unread_series: time.map((_, i) => -i), note: 'not an array' },
});

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const member of Object.values(value)) deepFreeze(member);
    Object.freeze(value);
  }
  return value;
}

const at = (instant: string, place: { offset: unknown; zone: string }) =>
  placeClock(Date.parse(instant), place.offset, place.zone, place.zone);

describe('the hourly cut', () => {
  it.each([
    ['Anchorage, 08:59Z', ANCHORAGE, ['2026-12-23', '2026-12-24'], '2026-12-24T08:59:00Z', 24, '2026-12-23T23:00', '2026-12-23'],
    ['Anchorage, 09:00Z', ANCHORAGE, ['2026-12-23', '2026-12-24'], '2026-12-24T09:00:00Z', 25, '2026-12-24T00:00', '2026-12-24'],
    ['Anchorage, 09:59Z', ANCHORAGE, ['2026-12-23', '2026-12-24'], '2026-12-24T09:59:59Z', 25, '2026-12-24T00:00', '2026-12-24'],
    ['Anchorage, 08:59Z a day later', ANCHORAGE, ['2026-12-23', '2026-12-24'], '2026-12-25T08:59:00Z', 48, '2026-12-24T23:00', '2026-12-24'],
    ['Auckland, 00:30Z', AUCKLAND, ['2026-12-24'], '2026-12-24T00:30:00Z', 14, '2026-12-24T13:00', '2026-12-24'],
    ['Auckland, 10:59Z', AUCKLAND, ['2026-12-24'], '2026-12-24T10:59:00Z', 24, '2026-12-24T23:00', '2026-12-24'],
    ['Delhi, 11:30Z', DELHI, ['2026-12-24'], '2026-12-24T11:30:00Z', 18, '2026-12-24T17:00', '2026-12-24'],
    ['Delhi, 11:29Z', DELHI, ['2026-12-24'], '2026-12-24T11:29:00Z', 17, '2026-12-24T16:00', '2026-12-24'],
  ])('%s', (_name, place, dates, instant, rows, last, date) => {
    const clock = at(instant, place);
    expect(clock.date).toBe(date);
    const { body, unfinished } = cutToNow(hourlyBody(hoursOf(...dates)), dates[dates.length - 1], clock);
    expect(unfinished).toBe(true);
    expect(body.hourly.time).toHaveLength(rows);
    expect(body.hourly.time[rows - 1]).toBe(last);
  });

  it.each([
    ['Anchorage, 09:00Z a day later', ANCHORAGE, '2026-12-25T09:00:00Z'],
    ['Auckland, 11:00Z', AUCKLAND, '2026-12-24T11:00:00Z'],
  ])('a range that is over gives the same object: %s', (_name, place, instant) => {
    const input = hourlyBody(hoursOf('2026-12-24'));
    const { body, unfinished } = cutToNow(input, '2026-12-24', at(instant, place));
    expect(body).toBe(input);
    expect(unfinished).toBe(false);
  });

  it('a range that is over keeps a damaged time list as it came', () => {
    const input = hourlyBody(['', null, '2026-12-22T01:00']);
    expect(cutToNow(input, '2026-12-22', at('2026-12-24T12:00:00Z', DELHI)).body).toBe(input);
  });

  it('cuts every array by the same count, passes the rest through, and never writes to the input', () => {
    const input = deepFreeze(hourlyBody(hoursOf('2026-12-23', '2026-12-24')));
    const { body } = cutToNow(input, '2026-12-24', at('2026-12-24T11:59:00Z', ANCHORAGE));
    const count = 27; // 02:59 there
    expect(body.hourly.time).toEqual(input.hourly.time.slice(0, count));
    expect(body.hourly.temperature_2m).toEqual(input.hourly.temperature_2m.slice(0, count));
    expect(body.hourly.an_unread_series).toEqual(input.hourly.an_unread_series.slice(0, count));
    expect(body.hourly.note).toBe('not an array');
    expect(body.hourly_units).toBe(input.hourly_units);
    expect(body.elevation).toBe(5);
    expect(input.hourly.time).toHaveLength(48);
  });

  it.each([
    ['null', null],
    ['an empty string', ''],
    ['a date with no time', '2026-12-24'],
    ['a short date', '2026-12-2'],
    ['seconds', '2026-12-24T05:00:00'],
    ['a zone', '2026-12-24T05:00Z'],
    ['an hour that does not exist', '2026-12-23T24:00'],
    ['a day that does not exist', '2026-02-30T05:00'],
  ])('an entry that cannot be read ends the list: %s', (_name, bad) => {
    const place = at('2026-12-24T12:00:00Z', DELHI);
    const time: unknown[] = hoursOf('2026-12-24');
    time[5] = bad;
    expect(cutToNow(hourlyBody(time), '2026-12-24', place).body.hourly.time).toHaveLength(5);
    time[0] = bad;
    expect(cutToNow(hourlyBody(time), '2026-12-24', place).body.hourly.time).toEqual([]);
  });
});

describe('the daily cut', () => {
  const DATES = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'];
  const daily = (time: unknown[]) => ({ daily_units: { time: 'iso8601' }, daily: { time, temperature_2m_max: time.map((_, i) => i) } });

  it.each([
    ['the present date goes', '2026-12-24T12:00:00Z', ['2026-12-21', '2026-12-22', '2026-12-23']],
    ['a date that has not begun goes too', '2026-12-24T08:59:00Z', ['2026-12-21', '2026-12-22']],
    ['the present date goes in its last hour', '2026-12-25T08:59:00Z', ['2026-12-21', '2026-12-22', '2026-12-23']],
  ])('%s', (_name, instant, kept) => {
    const { body, unfinished } = cutToNow(daily(DATES), '2026-12-24', at(instant, ANCHORAGE));
    expect(unfinished).toBe(true);
    expect(body.daily.time).toEqual(kept);
    expect(body.daily.temperature_2m_max).toEqual(kept.map((_, i) => i));
  });

  it.each([null, '', '2026-12-2', '2026-12-22T00:00', '2026-02-30'])('an entry that cannot be read ends the list: %j', bad => {
    const place = at('2026-12-24T12:00:00Z', ANCHORAGE);
    expect(cutToNow(daily(['2026-12-21', bad, '2026-12-23']), '2026-12-24', place).body.daily.time).toEqual(['2026-12-21']);
    expect(cutToNow(daily([bad, '2026-12-22', '2026-12-23']), '2026-12-24', place).body.daily.time).toEqual([]);
  });
});

describe('the clock of the place', () => {
  const NOON = Date.parse('2026-12-24T11:58:59Z');

  it('reads the offset and the zone of the answer', () => {
    expect(placeClock(NOON, 3600, 'Europe/Paris', 'Europe/London')).toEqual({
      date: '2026-12-24', clock: '2026-12-24T12:58', zone: 'Europe/Paris',
    });
    expect(placeClock(NOON, 0, 'GMT', 'Europe/London').zone).toBe('GMT');
  });

  it('believes the offset of the answer beside its zone, also where this Node knows another one', () => {
    expect(placeClock(NOON, -25200, 'Europe/Paris', 'Europe/London')).toEqual({
      date: '2026-12-24', clock: '2026-12-24T04:58', zone: 'Europe/Paris',
    });
  });

  it.each([
    ['absent', undefined], ['null', null], ['a string', '3600'], ['NaN', NaN], ['huge', 1e12], ['over a day', 86401],
  ])('an offset that cannot be used gives the clock and the name of our own zone: %s', (_name, offset) => {
    expect(placeClock(NOON, offset, 'Europe/Paris', 'Asia/Kolkata')).toEqual({
      date: '2026-12-24', clock: '2026-12-24T17:28', zone: 'Asia/Kolkata',
    });
  });

  it.each([['local'], [''], [undefined], ['x\n# y']])('a zone that cannot be used is never printed: %j', zone => {
    expect(placeClock(NOON, 0, zone, 'Europe/London').zone).toBe('Europe/London');
    expect(placeClock(Date.parse('2026-12-24T04:00:00Z'), -18000, zone, 'Europe/London')).toEqual({
      date: '2026-12-23', clock: '2026-12-23T23:00', zone: 'UTC-05:00',
    });
    expect(placeClock(NOON, 20700, zone, 'Europe/London').zone).toBe('UTC+05:45');
  });

  it('reads UTC when this Node does not know our own zone', () => {
    expect(placeClock(NOON, undefined, undefined, 'Not/AZone')).toEqual({ date: '2026-12-24', clock: '2026-12-24T11:58', zone: 'UTC' });
  });
});

describe('the notes', () => {
  const paris = (instant: string) => placeClock(Date.parse(instant), 3600, 'Europe/Paris', 'Europe/Paris');
  const hourlyNote = (time: string): string =>
    `*Dec 24, 2026 is not over at this location: it is ${time} there (Europe/Paris). Hours still to come are not shown, and the lines above do not count them: the source has only forecast values for them. For the rest of the day, use \`get_forecast\`. The newest hours shown are model values, not measurements, and can still change.*`;
  const dailyNote = (time: string): string =>
    `*Dec 24, 2026 is not over at this location: it is ${time} there (Europe/Paris). The days below end with Dec 23, 2026, and the lines above count no later day, because its values would be partly a forecast. For the hours of Dec 24, 2026 so far, ask for that date alone. For the rest of the day, use \`get_forecast\`.*`;

  it.each([
    ['2026-12-24T11:58:00Z', '24h', '12:58'],
    ['2026-12-24T11:58:00Z', '12h', '12:58 PM'],
    ['2026-12-23T23:05:00Z', '24h', '00:05'],
    ['2026-12-23T23:05:00Z', '12h', '12:05 AM'],
  ] as const)('whole, at %s, %s', (instant, format, time) => {
    expect(norm(unfinishedDayNote(paris(instant), 'hourly', format))).toBe(hourlyNote(time));
    expect(norm(unfinishedDayNote(paris(instant), '2026-12-23', format))).toBe(dailyNote(time));
  });

  it('the daily note names the day that it is given, not the day before the present date', () => {
    expect(unfinishedDayNote(paris('2026-12-24T11:58:00Z'), '2026-12-20', '24h')).toContain('The days below end with Dec 20, 2026,');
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

  it('changes nothing', () => {
    const run = (zone: string) => {
      setZone(zone);
      const hostDay = new Date('2026-12-24T12:00:00Z').getDate();
      const answers = [3600, undefined].map(offset => {
        const place = placeClock(Date.parse('2026-12-24T11:58:00Z'), offset, 'Europe/Paris', 'Europe/Paris');
        const { body } = cutToNow(hourlyBody(hoursOf('2026-12-23', '2026-12-24')), '2026-12-24', place);
        return [place, body, unfinishedDayNote(place, 'hourly', '12h'), unfinishedDayNote(place, '2026-12-23', '12h')];
      });
      return { hostDay, answers };
    };
    const utc = run('UTC');
    const auckland = run('Pacific/Auckland');
    expect([utc.hostDay, auckland.hostDay]).toEqual([24, 25]); // the switch worked
    expect(auckland.answers).toEqual(utc.answers);
  });
});
