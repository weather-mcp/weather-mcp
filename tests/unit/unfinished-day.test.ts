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
const KATHMANDU = { offset: 20700, zone: 'Asia/Kathmandu' };
const CHATHAM = { offset: 49500, zone: 'Pacific/Chatham' };
const ST_JOHNS = { offset: -12600, zone: 'America/St_Johns' };
const MARQUESAS = { offset: -34200, zone: 'Pacific/Marquesas' };

/** Spaces normalised: ICU can put U+202F before AM and PM (G75). */
const norm = (s: string): string => s.replace(/[\u202F\u00A0]/g, ' ');

const UNREADABLE = 'The times in the answer of the weather archive could not be read, so none of it is shown.';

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
    // Ahead of UTC with a part hour, a row stands for a time that much after its label: at Delhi 17:00 is 12:00Z, 17:30 there.
    ['Delhi, 17:29', DELHI, ['2026-12-24'], '2026-12-24T11:59:00Z', 17, '2026-12-24T16:00', '2026-12-24'],
    ['Delhi, 17:30', DELHI, ['2026-12-24'], '2026-12-24T12:00:00Z', 18, '2026-12-24T17:00', '2026-12-24'],
    ['Kathmandu, 17:44', KATHMANDU, ['2026-12-24'], '2026-12-24T11:59:00Z', 17, '2026-12-24T16:00', '2026-12-24'],
    ['Kathmandu, 17:45', KATHMANDU, ['2026-12-24'], '2026-12-24T12:00:00Z', 18, '2026-12-24T17:00', '2026-12-24'],
    ['Delhi, 00:29, the day before is whole', DELHI, ['2026-12-23', '2026-12-24'], '2026-12-23T18:59:00Z', 24, '2026-12-23T23:00', '2026-12-24'],
    ['Delhi, 00:29, today alone has no row yet', DELHI, ['2026-12-24'], '2026-12-23T18:59:00Z', 0, undefined, '2026-12-24'],
    // Behind UTC it stands for a time before its label, so the label decides: at St John's 17:00 is 20:00Z, 16:30 there.
    ["St John's, 16:59", ST_JOHNS, ['2026-12-24'], '2026-12-24T20:29:00Z', 17, '2026-12-24T16:00', '2026-12-24'],
    ["St John's, 17:00", ST_JOHNS, ['2026-12-24'], '2026-12-24T20:30:00Z', 18, '2026-12-24T17:00', '2026-12-24'],
  ])('%s', (_name, place, dates, instant, rows, last, date) => {
    const clock = at(instant, place);
    expect(clock.date).toBe(date);
    const { body, unfinished } = cutToNow(hourlyBody(hoursOf(...dates)), dates[dates.length - 1], clock);
    expect(unfinished).toBe(true);
    expect(body.hourly.time).toHaveLength(rows);
    expect(body.hourly.time[rows - 1]).toBe(last);
  });

  // Open-Meteo shifts its rows by the whole hours of the offset, cut toward zero (measured on 2026-12-24).
  it.each([
    ['Delhi', DELHI, 5], ['Kathmandu', KATHMANDU, 5], ['Chatham', CHATHAM, 13], ['Anchorage', ANCHORAGE, -9],
    ["St John's", ST_JOHNS, -3], ['Marquesas', MARQUESAS, -9],
  ])('no row stands for a time after now, at any minute of a day: %s', (_name, place, shift) => {
    const time = hoursOf('2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25');
    for (let ms = Date.parse('2026-12-23T12:00:00Z'); ms < Date.parse('2026-12-24T12:00:00Z'); ms += 60_000) {
      const { body } = cutToNow(hourlyBody(time), '2026-12-25', placeClock(ms, place.offset, place.zone, place.zone));
      const last = body.hourly.time[body.hourly.time.length - 1] as string;
      const instant = Date.parse(`${last}Z`) - shift * 3_600_000;
      expect(instant).toBeLessThanOrEqual(ms);
      expect(ms - instant).toBeLessThan(90 * 60_000); // and at most one row is held back
    }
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
  ])('a past entry that cannot be read is an error, never a shorter list: %s', (_name, bad) => {
    const place = at('2026-12-24T12:00:00Z', DELHI);
    for (const index of [0, 5]) {
      const time: unknown[] = hoursOf('2026-12-24');
      time[index] = bad;
      expect(() => cutToNow(hourlyBody(time), '2026-12-24', place)).toThrow(UNREADABLE);
    }
    const later: unknown[] = hoursOf('2026-12-24');
    later[20] = bad;
    expect(cutToNow(hourlyBody(later), '2026-12-24', place).body.hourly.time).toHaveLength(18);
  });

  // A cut there would drop past rows under a note that calls them a forecast.
  it('a past row after a row still to come is the same error', () => {
    const place = at('2026-12-24T12:00:00Z', DELHI);
    const time = hoursOf('2026-12-24');
    [time[1], time[20]] = [time[20], time[1]];
    expect(() => cutToNow(hourlyBody(time), '2026-12-24', place)).toThrow(UNREADABLE);
    expect(() => cutToNow(hourlyBody(hoursOf('2026-12-24').reverse()), '2026-12-24', place)).toThrow(UNREADABLE);
  });

  it('a list of times that is no list is the same error', () => {
    const body = { hourly: { time: 'x' as unknown as unknown[] } };
    expect(() => cutToNow(body, '2026-12-24', at('2026-12-24T12:00:00Z', DELHI))).toThrow(UNREADABLE);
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

  it.each([null, '', '2026-12-2', '2026-12-22T00:00', '2026-02-30'])('a past entry that cannot be read is an error: %j', bad => {
    const place = at('2026-12-24T12:00:00Z', ANCHORAGE);
    expect(() => cutToNow(daily(['2026-12-21', bad, '2026-12-23']), '2026-12-24', place)).toThrow(UNREADABLE);
    expect(() => cutToNow(daily([bad, '2026-12-22', '2026-12-23']), '2026-12-24', place)).toThrow(UNREADABLE);
  });
});

describe('the daily cut of a list out of order', () => {
  it('a past date after the present one is an error', () => {
    const time = ['2026-12-21', '2026-12-24', '2026-12-23', '2026-12-22'];
    expect(() => cutToNow({ daily: { time } }, '2026-12-24', at('2026-12-24T12:00:00Z', ANCHORAGE))).toThrow(UNREADABLE);
  });
});

describe('the clock of the place', () => {
  const NOON = Date.parse('2026-12-24T11:58:59Z');

  it('reads the offset and the zone of the answer', () => {
    expect(placeClock(NOON, 3600, 'Europe/Paris', 'Europe/London')).toEqual({
      date: '2026-12-24', clock: '2026-12-24T12:58', rowClock: '2026-12-24T12:58', zone: 'Europe/Paris',
    });
    expect(placeClock(NOON, 0, 'GMT', 'Europe/London').zone).toBe('GMT');
  });

  it('believes the offset of the answer beside its zone, also where this Node knows another one', () => {
    expect(placeClock(NOON, -25200, 'Europe/Paris', 'Europe/London')).toEqual({
      date: '2026-12-24', clock: '2026-12-24T04:58', rowClock: '2026-12-24T04:58', zone: 'Europe/Paris',
    });
  });

  it.each([
    ['absent', undefined], ['null', null], ['a string', '3600'], ['NaN', NaN], ['huge', 1e12], ['over a day', 86401],
  ])('an offset that cannot be used gives the clock and the name of our own zone: %s', (_name, offset) => {
    expect(placeClock(NOON, offset, 'Europe/Paris', 'Asia/Kolkata')).toEqual({
      date: '2026-12-24', clock: '2026-12-24T17:28', rowClock: '2026-12-24T16:58', zone: 'Asia/Kolkata',
    });
  });

  it.each([['local'], [''], [undefined], ['x\n# y']])('a zone that cannot be used is never printed: %j', zone => {
    expect(placeClock(NOON, 0, zone, 'Europe/London').zone).toBe('Europe/London');
    expect(placeClock(Date.parse('2026-12-24T04:00:00Z'), -18000, zone, 'Europe/London')).toEqual({
      date: '2026-12-23', clock: '2026-12-23T23:00', rowClock: '2026-12-23T23:00', zone: 'UTC-05:00',
    });
    expect(placeClock(NOON, 20700, zone, 'Europe/London').zone).toBe('UTC+05:45');
  });

  it('reads UTC when this Node does not know our own zone', () => {
    expect(placeClock(NOON, undefined, undefined, 'Not/AZone')).toEqual({ date: '2026-12-24', clock: '2026-12-24T11:58', rowClock: '2026-12-24T11:58', zone: 'UTC' });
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
