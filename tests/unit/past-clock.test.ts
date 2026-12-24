/**
 * The clock that a place had on a past day. Pure: every instant is a literal, and none is built from the
 * code under test (G160).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { IANAZone, Settings } from 'luxon';

import {
  ANSWER_MISMATCH,
  clockChangeNote,
  dropOpenDays,
  hoursOfDate,
  joinPeriods,
  keepLocalDays,
  localLabel,
  openDayNote,
  planPastRequest,
  type PastPeriod,
} from '../../src/utils/pastClock.js';

const DECEMBER = Date.parse('2026-12-24T18:00:00Z');
const JULY = Date.parse('2026-07-20T18:00:00Z');
const UNREADABLE = 'The times in the answer of the weather archive could not be read, so none of it is shown.';

const hourly = (start: string, end: string, zone: string, now: number) => planPastRequest(start, end, zone, now, true, '2026e');
const daily = (start: string, end: string, zone: string, now: number) => planPastRequest(start, end, zone, now, false, '2026e');

/** The periods of a daily plan as `zone start end`. */
function periodsOf(start: string, end: string, zone: string, now: number): string[] {
  const plan = daily(start, end, zone, now);
  if (plan.form !== 'periods') return [plan.form];
  return plan.periods.map(p => `${p.timezone} ${p.startDate} ${p.endDate}`);
}

/** Every whole UTC hour from the start of one date to the end of another. */
function utcHours(first: string, last: string): string[] {
  const out: string[] = [];
  for (let ms = Date.parse(`${first}T00:00Z`); ms < Date.parse(`${last}T00:00Z`) + 86_400_000; ms += 3_600_000) {
    out.push(new Date(ms).toISOString().slice(0, 16));
  }
  return out;
}

/** Every calendar date from one to the other. */
function dates(first: string, last: string): string[] {
  const out: string[] = [];
  for (let ms = Date.parse(`${first}T00:00Z`); ms <= Date.parse(`${last}T00:00Z`); ms += 86_400_000) out.push(new Date(ms).toISOString().slice(0, 10));
  return out;
}

/** The local labels of the rows that stay of the hourly request for a range. */
function labels(start: string, end: string, zone: string, now: number): string[] {
  const plan = hourly(start, end, zone, now);
  if (plan.form !== 'utc') throw new Error(`not utc: ${plan.form}`);
  const body = { hourly: { time: utcHours(plan.startDate, plan.endDate) } };
  return keepLocalDays(body, start, end, zone).hourly.time.map(t => localLabel(t, zone));
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const member of Object.values(value)) deepFreeze(member);
    Object.freeze(value);
  }
  return value;
}

describe('planPastRequest: ranges that keep the request of today', () => {
  it.each([
    ['Denver, July asked in July', '2026-07-01', '2026-07-01', 'America/Denver', JULY],
    ['Denver, December asked in December', '2026-12-01', '2026-12-24', 'America/Denver', DECEMBER],
    ['Sydney, January asked in December', '2026-01-05', '2026-01-05', 'Australia/Sydney', DECEMBER],
    ['Phoenix, asked in December', '2026-01-01', '2026-12-24', 'America/Phoenix', DECEMBER],
    ['Phoenix, asked in July', '2025-09-01', '2026-07-19', 'America/Phoenix', JULY],
    ['Delhi, asked in December', '2026-01-01', '2026-12-24', 'Asia/Kolkata', DECEMBER],
    ['Delhi, asked in July', '2025-09-01', '2026-07-19', 'Asia/Kolkata', JULY],
    ['the day after the change', '2026-11-02', '2026-11-02', 'America/Denver', DECEMBER],
    ['a zone that this Node does not know', '2026-07-01', '2026-07-01', 'Mars/Olympus', DECEMBER],
  ])('%s', (_name, start, end, zone, now) => {
    expect(hourly(start, end, zone, now)).toEqual({ form: 'today' });
    expect(daily(start, end, zone, now)).toEqual({ form: 'today' });
  });
});

describe('planPastRequest: a Node whose zone data is older than the rules of the zone', () => {
  // Only the form is asserted: what a Node prints for these zones depends on its own zone data (G259).
  const form = (zone: string, start: string, end: string, version: string | undefined, hours: boolean): string =>
    planPastRequest(start, end, zone, DECEMBER, hours, version).form;

  it.each([
    ['America/Vancouver', '2026a', '2026e'],
    ['America/Edmonton', '2026d', '2026e'],
    ['America/Yellowknife', '2026a', '2026f'],
    ['America/Inuvik', '2026a', '2026e'],
    ['America/Winnipeg', '2025b', '2027a'],
    ['Africa/Casablanca', '2026a', '2026e'],
    ['Africa/El_Aaiun', '2026a', '2026e'],
    ['America/Asuncion', '2024b', '2025a'],
  ])('%s keeps the request of today with %s, and not with %s', (zone, old, knows) => {
    // A year over changes that every version knows.
    for (const hours of [true, false]) {
      expect(form(zone, '2024-01-01', '2024-12-31', old, hours)).toBe('today');
      expect(form(zone, '2024-01-01', '2024-12-31', undefined, hours)).toBe('today');
      expect(form(zone, '2024-01-01', '2024-12-31', 'unknown', hours)).toBe('today');
      expect(form(zone, '2024-01-01', '2024-12-31', knows, hours)).toBe(hours ? 'utc' : 'periods');
    }
  });

  it('is the same with every version for a zone whose rules are old', () => {
    for (const version of ['2024a', '2026e', undefined]) expect(form('America/Denver', '2026-07-01', '2026-07-01', version, true)).toBe('utc');
  });
});

describe('planPastRequest: hours in UTC', () => {
  it.each([
    ['Denver, July asked in December', '2026-07-01', '2026-07-01', 'America/Denver', DECEMBER, '2026-07-01', '2026-07-02'],
    ['Denver, January asked in July', '2026-01-05', '2026-01-05', 'America/Denver', JULY, '2026-01-05', '2026-01-06'],
    ['Sydney, January asked in July', '2026-01-05', '2026-01-05', 'Australia/Sydney', JULY, '2026-01-04', '2026-01-05'],
    ['only the first date is on another clock', '2026-11-01', '2026-11-05', 'America/Denver', DECEMBER, '2026-11-01', '2026-11-06'],
    ['only the last date is on another clock', '2026-03-01', '2026-03-08', 'America/Denver', DECEMBER, '2026-03-01', '2026-03-09'],
    ['to today, never after today in UTC', '2026-11-01', '2026-11-19', 'America/Denver', Date.parse('2026-11-20T03:00Z'), '2026-11-01', '2026-11-20'],
    ['to today, when that ends tomorrow in UTC', '2026-11-01', '2026-11-20', 'America/Denver', Date.parse('2026-11-20T18:00Z'), '2026-11-01', '2026-11-20'],
    ['the first date of the archive', '1940-01-01', '1940-01-01', 'Europe/Berlin', JULY, '1940-01-01', '1940-01-01'],
    ['Santiago, a date with no midnight', '2026-09-06', '2026-09-06', 'America/Santiago', DECEMBER, '2026-09-06', '2026-09-07'],
    ['Cairo, a date with no midnight', '2026-04-24', '2026-04-24', 'Africa/Cairo', JULY, '2026-04-23', '2026-04-24'],
    ["St John's, the clock goes back to the date", '2009-10-31', '2009-10-31', 'America/St_Johns', JULY, '2009-10-31', '2009-11-01'],
    ['Goose Bay, a date with two midnights', '2009-11-01', '2009-11-01', 'America/Goose_Bay', DECEMBER, '2009-11-01', '2009-11-02'],
  ])('%s', (_name, start, end, zone, now, startDate, endDate) => {
    expect(hourly(start, end, zone, now)).toEqual({ form: 'utc', startDate, endDate });
  });

  it('keeps the 24 hours of a Denver summer day', () => {
    const rows = labels('2026-07-01', '2026-07-01', 'America/Denver', DECEMBER);
    expect(rows).toHaveLength(24);
    expect(rows[0]).toBe('2026-07-01T00:00-06:00');
    expect(rows[23]).toBe('2026-07-01T23:00-06:00');
  });

  it('keeps 25 hours in autumn, with two different 1 AM labels', () => {
    const rows = labels('2026-11-01', '2026-11-01', 'America/Denver', DECEMBER);
    expect(rows).toHaveLength(25);
    expect(rows.slice(0, 4)).toEqual([
      '2026-11-01T00:00-06:00', '2026-11-01T01:00-06:00', '2026-11-01T01:00-07:00', '2026-11-01T02:00-07:00',
    ]);
    expect(hoursOfDate('2026-11-01', 'America/Denver')).toBe(25);
  });

  it('keeps 23 hours in spring, with no 2 AM', () => {
    const rows = labels('2026-03-08', '2026-03-08', 'America/Denver', DECEMBER);
    expect(rows).toHaveLength(23);
    expect(rows.slice(1, 3)).toEqual(['2026-03-08T01:00-07:00', '2026-03-08T03:00-06:00']);
    expect(hoursOfDate('2026-03-08', 'America/Denver')).toBe(23);
  });

  it.each([
    ['America/Havana', '2026-11-01', DECEMBER, 25, '2026-11-01T00:00-04:00', '2026-11-01T00:00-05:00'],
    ['America/Sao_Paulo', '2018-11-04', DECEMBER, 23, '2018-11-04T01:00-02:00', '2018-11-04T02:00-02:00'],
    ['America/Santiago', '2026-09-06', DECEMBER, 23, '2026-09-06T01:00-03:00', '2026-09-06T02:00-03:00'],
    ['Africa/Cairo', '2026-04-24', JULY, 23, '2026-04-24T01:00+03:00', '2026-04-24T02:00+03:00'],
    ['Australia/Adelaide', '2026-07-10', DECEMBER, 24, '2026-07-10T00:30+09:30', '2026-07-10T01:30+09:30'],
    ['Australia/Lord_Howe', '2026-04-05', DECEMBER, 25, '2026-04-05T00:00+11:00', '2026-04-05T01:00+11:00'],
    ['Australia/Lord_Howe', '2026-10-04', DECEMBER, 23, '2026-10-04T00:30+10:30', '2026-10-04T01:30+10:30'],
    ['Antarctica/Troll', '2026-03-29', DECEMBER, 22, '2026-03-29T00:00+00:00', '2026-03-29T03:00+02:00'],
    ['Pacific/Kwajalein', '1969-09-30', DECEMBER, 47, '1969-09-30T00:00+11:00', '1969-09-30T01:00+11:00'],
  ])('%s on %s', (zone, date, now, count, first, second) => {
    const rows = labels(date, date, zone, now);
    expect(rows).toHaveLength(count);
    expect(rows.slice(0, 2)).toEqual([first, second]);
    expect(hoursOfDate(date, zone)).toBe(count);
  });

  it("keeps both 11:30 PM hours of St John's before 2012", () => {
    const rows = labels('2009-10-31', '2009-10-31', 'America/St_Johns', JULY);
    expect(rows.slice(-2)).toEqual(['2009-10-31T23:30-02:30', '2009-10-31T23:30-03:30']);
    expect(hoursOfDate('2009-10-31', 'America/St_Johns')).toBe(rows.length);
  });
});

describe('planPastRequest: days in periods', () => {
  it.each([
    ['America/Denver', '2025-11-01', '2026-10-31', ['GMT-6 2025-11-01 2025-11-02', 'GMT-7 2025-11-03 2026-03-08', 'GMT-6 2026-03-09 2026-10-31']],
    ['America/Santiago', '2026-09-06', '2026-10-07', ['GMT-3 2026-09-06 2026-10-07']],
    ['Africa/Monrovia', '1960-01-01', '1960-03-01', ['GMT-0:45 1960-01-01 1960-03-01']],
    ['Pacific/Apia', '2011-12-20', '2012-01-31', ['GMT-10 2011-12-20 2011-12-29', 'GMT+14 2011-12-31 2012-01-31']],
    ['Australia/Adelaide', '2026-05-01', '2026-07-01', ['GMT+9:30 2026-05-01 2026-07-01']],
    ['America/St_Johns', '2009-10-20', '2009-11-25', ['GMT-2:30 2009-10-20 2009-10-31', 'GMT-3:30 2009-11-01 2009-11-25']],
    ['Europe/London', '2026-06-01', '2026-11-30', ['GMT+1 2026-06-01 2026-10-25', 'GMT 2026-10-26 2026-11-30']],
  ])('%s, %s to %s', (zone, start, end, expected) => {
    expect(periodsOf(start, end, zone, DECEMBER)).toEqual(expected);
  });

  it('gives Casablanca three periods around Ramadan', () => {
    const plan = daily('2026-01-01', '2026-06-30', 'Africa/Casablanca', DECEMBER);
    expect(plan.form === 'periods' && plan.periods.map(p => p.timezone)).toEqual(['GMT+1', 'GMT', 'GMT+1']);
  });

  it('carries the offset in seconds', () => {
    expect(daily('1960-01-01', '1960-03-01', 'Africa/Monrovia', DECEMBER)).toEqual({
      form: 'periods',
      periods: [{ timezone: 'GMT-0:45', offsetSeconds: -2700, startDate: '1960-01-01', endDate: '1960-03-01' }],
    });
  });

  it('has no date at all for a day that Samoa skipped', () => {
    expect(hourly('2011-12-30', '2011-12-30', 'Pacific/Apia', DECEMBER)).toEqual({ form: 'none' });
    expect(daily('2011-12-30', '2011-12-30', 'Pacific/Apia', DECEMBER)).toEqual({ form: 'none' });
  });

  it('puts every date that existed in exactly one period, in order', () => {
    const skipped: string[] = [];
    const zones = [
      'Pacific/Apia', 'Pacific/Fakaofo', 'Europe/London', 'Africa/Casablanca', 'Asia/Beirut', 'America/Havana', 'America/St_Johns', 'Antarctica/Troll',
    ];
    for (const zone of zones) {
      for (const [start, end] of [['1947-02-01', '1947-12-01'], ['2011-09-15', '2012-04-15']]) {
        const plan = daily(start, end, zone, DECEMBER);
        if (plan.form !== 'periods') {
          expect(plan.form, zone).toBe('today');
          continue;
        }
        const joined = plan.periods.flatMap(p => dates(p.startDate, p.endDate));
        const missing = dates(start, end).filter(d => !joined.includes(d));
        expect(joined, zone).toEqual(dates(start, end).filter(d => !missing.includes(d)));
        skipped.push(...missing.map(d => `${zone} ${d}`));
      }
    }
    expect(new Set(skipped)).toEqual(new Set(['Pacific/Apia 2011-12-30', 'Pacific/Fakaofo 2011-12-30']));
  });
});

describe('keepLocalDays', () => {
  it('cuts every array at the same places, leaves out a series that is no list, and never writes to the input', () => {
    const time = utcHours('2026-07-01', '2026-07-02');
    const body = deepFreeze({ elevation: 5, hourly: { time, temperature_2m: time.map((_, i) => i), note: 'x', short: [1, 2, 3, 4, 5, 6, 7] } });
    const kept = keepLocalDays(body, '2026-07-01', '2026-07-01', 'America/Denver');
    expect(kept.elevation).toBe(5);
    expect(kept.hourly.time[0]).toBe('2026-07-01T06:00');
    expect(kept.hourly.temperature_2m).toEqual(Array.from({ length: 24 }, (_, i) => i + 6));
    expect(kept.hourly).not.toHaveProperty('note');
    expect(kept.hourly.short).toEqual([7]);
  });

  it('keeps finite numbers only: a real 0 stays, anything else is no value', () => {
    const time = utcHours('2026-07-01', '2026-07-01').slice(6, 12);
    const kept = keepLocalDays({ hourly: { time, precipitation: [0, '3', null, NaN, {}, 2.5], temperature_2m: { 0: 5 } } }, '2026-07-01', '2026-07-01', 'America/Denver');
    expect(kept.hourly).toEqual({ time, precipitation: [0, null, null, null, null, 2.5] });
  });

  it.each([[null], ['2026-07-01T25:00'], ['2026-07-01'], [5]])('refuses the time %j', bad => {
    expect(() => keepLocalDays({ hourly: { time: ['2026-07-01T06:00', bad] } }, '2026-07-01', '2026-07-01', 'America/Denver')).toThrow(UNREADABLE);
  });

  it('refuses a time list that is not a list, and passes a body with no hours', () => {
    expect(() => keepLocalDays({ hourly: { time: 'x' as unknown as string[] } }, '2026-07-01', '2026-07-01', 'UTC')).toThrow(UNREADABLE);
    const body: { hourly?: { time: string[] } } = {};
    expect(keepLocalDays(body, '2026-07-01', '2026-07-01', 'UTC')).toBe(body);
  });
});

describe('clockChangeNote', () => {
  const TAIL = 'The daily values for such a day are for 24 hours, so they miss up to one hour of it or include up to one hour of the day beside it.*';
  it('names one, two and three days', () => {
    expect(clockChangeNote(dates('2026-03-01', '2026-04-10'), 'America/Denver'))
      .toBe(`*The clocks changed at this location on Mar 8, 2026 (23 hours). ${TAIL}`);
    expect(clockChangeNote(dates('2026-03-01', '2026-12-01'), 'America/Denver'))
      .toBe(`*The clocks changed at this location on Mar 8, 2026 (23 hours) and Nov 1, 2026 (25 hours). ${TAIL}`);
    expect(clockChangeNote(dates('2025-11-01', '2026-11-01'), 'America/Denver'))
      .toBe(`*The clocks changed at this location on Nov 2, 2025 (25 hours), Mar 8, 2026 (23 hours) and Nov 1, 2026 (25 hours). ${TAIL}`);
  });

  it('is empty when no shown date is such a day', () => {
    expect(clockChangeNote(dates('2026-04-01', '2026-10-31'), 'America/Denver')).toBe('');
    expect(clockChangeNote([], 'America/Denver')).toBe('');
  });

  it('names half hours, a date with no midnight, and a change of more than one hour', () => {
    expect(clockChangeNote(dates('2026-04-01', '2026-10-31'), 'Australia/Lord_Howe'))
      .toBe(`*The clocks changed at this location on Apr 5, 2026 (24.5 hours) and Oct 4, 2026 (23.5 hours). ${TAIL}`);
    expect(clockChangeNote(dates('2026-09-06', '2026-10-07'), 'America/Santiago')).toContain('on Sep 6, 2026 (23 hours). ');
    expect(clockChangeNote(dates('2026-11-01', '2026-11-30'), 'America/Havana')).toContain('on Nov 1, 2026 (25 hours). ');
    expect(clockChangeNote(dates('2009-10-20', '2009-11-25'), 'America/St_Johns')).toContain('on Oct 31, 2009 (25 hours). ');
    expect(clockChangeNote(dates('2026-03-01', '2026-04-10'), 'Antarctica/Troll'))
      .toBe('*The clocks changed at this location on Mar 29, 2026 (22 hours). The daily values for such a day are for 24 hours, so they miss up to 2 hours of it or include up to 2 hours of the day beside it.*');
  });
});

describe('joinPeriods', () => {
  const PERIODS: PastPeriod[] = [
    { timezone: 'GMT-6', offsetSeconds: -21600, startDate: '2026-10-31', endDate: '2026-11-01' },
    { timezone: 'GMT-7', offsetSeconds: -25200, startDate: '2026-11-02', endDate: '2026-11-04' },
  ];
  const body = (offset: number, time: unknown, series: Record<string, unknown> = {}) => ({
    latitude: 1, longitude: 2, elevation: 3, utc_offset_seconds: offset, daily_units: { temperature_2m_max: '°C' }, daily: { time, ...series },
  });
  const first = (series = {}) => body(-21600, ['2026-10-31', '2026-11-01'], series);
  const second = (series = {}) => body(-25200, ['2026-11-02', '2026-11-03', '2026-11-04'], series);

  it('joins the periods in order, with the place and units of the first', () => {
    const joined = joinPeriods(deepFreeze([first({ temperature_2m_max: [1, 2] }), second({ temperature_2m_max: [3, 4, 5] })]), PERIODS);
    expect(joined.elevation).toBe(3);
    expect(joined.daily_units).toEqual({ temperature_2m_max: '°C' });
    expect(joined.daily).toEqual({
      time: ['2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04'],
      temperature_2m_max: [1, 2, 3, 4, 5],
    });
  });

  it('never moves a value to another date', () => {
    const joined = joinPeriods([
      first({ temperature_2m_max: [1], precipitation_sum: ['9', 2], weather_code: [1, 2, 99] }),
      second({ temperature_2m_max: [3, 4, 5], precipitation_sum: [3, NaN, 5], weather_code: [3, 4, 5], snowfall_sum: [6, 7, 8] }),
    ], PERIODS);
    expect(joined.daily).toMatchObject({
      temperature_2m_max: [1, null, 3, 4, 5],
      precipitation_sum: [null, 2, 3, null, 5],
      weather_code: [1, 2, 3, 4, 5],
      snowfall_sum: [null, null, 6, 7, 8],
    });
  });

  it('reads a value that is no number as absent in one period too', () => {
    expect(joinPeriods([first({ precipitation_sum: ['9', 2] })], [PERIODS[0]]).daily?.precipitation_sum).toEqual([null, 2]);
  });

  it('refuses periods in different units', () => {
    const inFeet = { ...second(), daily_units: { temperature_2m_max: '°F' } };
    expect(() => joinPeriods([first(), inFeet], PERIODS)).toThrow(ANSWER_MISMATCH);
    expect(() => joinPeriods([first(), { ...second(), daily_units: undefined }], PERIODS)).toThrow(ANSWER_MISMATCH);
  });

  it.each([
    ['too few bodies', [first()]],
    ['too many bodies', [first(), second(), second()]],
    ['the wrong order', [second(), first()]],
    ['another offset', [first(), { ...second(), utc_offset_seconds: -21600 }]],
    ['no offset', [first(), { ...second(), utc_offset_seconds: undefined }]],
    ['a missing date', [first(), body(-25200, ['2026-11-02', '2026-11-04'])]],
    ['a date twice', [first(), body(-25200, ['2026-11-02', '2026-11-02', '2026-11-04'])]],
    ['a date too many', [first(), body(-25200, ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'])]],
    ['a time that is no list', [first(), body(-25200, 'x')]],
    ['no daily block', [first(), { utc_offset_seconds: -25200 }]],
    ['null', [first(), null]],
  ])('refuses %s', (_name, bodies) => {
    expect(() => joinPeriods(bodies, PERIODS)).toThrow(ANSWER_MISMATCH);
  });
});

describe('dropOpenDays: a day of 23 hours has daily values for 24', () => {
  const PERIODS: PastPeriod[] = [{ timezone: 'GMT-7', offsetSeconds: -25200, startDate: '2026-03-07', endDate: '2026-03-08' }];
  const answer = deepFreeze({
    latitude: 1, longitude: 2, generationtime_ms: 0, utc_offset_seconds: -25200, timezone: 'GMT-7', timezone_abbreviation: 'GMT-7', elevation: 3,
    daily: { time: ['2026-03-07', '2026-03-08'], temperature_2m_max: [1, 2] },
  });

  it('leaves the day out until those 24 hours are over', () => {
    // 12:59 AM on 9 March, daylight time: 24 hours after the start of 8 March is 1 AM.
    const cut = dropOpenDays(answer, PERIODS, Date.parse('2026-03-09T06:59Z'));
    expect(cut.body.daily).toEqual({ time: ['2026-03-07'], temperature_2m_max: [1] });
    expect(cut.open).toEqual(['2026-03-08']);
    expect(openDayNote(cut.open)).toBe(
      '*Mar 8, 2026 is not shown: the clocks changed that day, and its daily values are for 24 hours that are not over yet. Ask again in an hour or two.*'
    );
  });

  it('shows it from then on, as the same object', () => {
    const cut = dropOpenDays(answer, PERIODS, Date.parse('2026-03-09T07:00Z'));
    expect(cut.body).toBe(answer);
    expect(openDayNote(cut.open)).toBe('');
  });
});

describe('the zone of this computer', () => {
  const before = process.env.TZ;
  afterEach(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
    Settings.resetCaches();
    IANAZone.resetCache();
  });

  it('changes nothing', () => {
    const seen = ['UTC', 'Pacific/Auckland'].map(tz => {
      process.env.TZ = tz;
      Settings.resetCaches();
      return {
        host: new Date('2026-07-01T18:00Z').getDate(),
        out: JSON.stringify([
          hourly('2026-07-01', '2026-07-01', 'America/Denver', DECEMBER),
          daily('2025-11-01', '2026-10-31', 'America/Denver', DECEMBER),
          labels('2026-11-01', '2026-11-01', 'America/Denver', DECEMBER),
          clockChangeNote(dates('2026-03-01', '2026-12-01'), 'America/Denver'),
        ]),
      };
    });
    expect(seen.map(s => s.host)).toEqual([1, 2]);
    expect(seen[1].out).toBe(seen[0].out);
  });
});
