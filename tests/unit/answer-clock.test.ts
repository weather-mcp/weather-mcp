/**
 * The clock of the place for an answer in one offset (`src/utils/answerClock.ts`). The value of a made-up row is the
 * UTC hour that it stands for. Every label, offset and text is a literal; the sweep reads its clock from `Intl`.
 */
import { readFileSync } from 'fs';
import { describe, it, expect } from 'vitest';
import {
  clockChangeLine,
  hoursOnPlaceClock,
  firstHourNotOver,
  sunOnPlaceClock,
  zoneOfAnswer
} from '../../src/utils/answerClock.js';
import { sweepZones } from '../helpers/answerClockSweep.js';
import { dailyDates, hourlyBlock, hourlyInstant, type OneOffset } from '../helpers/oneOffsetAnswer.js';

/** Zone data that has every rule of `zoneRules.ts`, so this Node's own data is read. */
const NEW = '2026f';
const OLD = '2026a';

function run(answer: OneOffset, zoneData = NEW) {
  const block = hourlyBlock(answer, ['utc_hour']) as { time: string[]; utc_hour: number[] };
  const result = hoursOnPlaceClock(block, answer.offsetSeconds, answer.zone, zoneData);
  const rows = result.block.time.map((time, i) =>
    `${time.slice(5)} ${result.block.utc_hour[i]}Z${result.corrected?.zoneNames[i] ? ` ${result.corrected.zoneNames[i]}` : ''}`);
  return { block, result, rows };
}

/** The rows from the first that starts with `label`. */
const from = (rows: string[], label: string, count: number): string[] => {
  const at = rows.findIndex(row => row.startsWith(label));
  return rows.slice(at, at + count);
};

const DENVER_SPRING: OneOffset = { zone: 'America/Denver', offsetSeconds: -25200, from: '2027-03-12', days: 4 };
const DENVER_AUTUMN: OneOffset = { zone: 'America/Denver', offsetSeconds: -21600, from: '2027-11-05', days: 4 };

describe('hours over a clock change', () => {
  it.each<[string, OneOffset, string, string[], number, string]>([
    ['Denver, spring', DENVER_SPRING, '03-14T01:00', ['03-14T01:00 8Z', '03-14T03:00 9Z', '03-14T04:00 10Z'], 95, '03-15T23:00 5Z'],
    ['Denver, autumn', DENVER_AUTUMN, '11-07T01:00', ['11-07T01:00 7Z MDT', '11-07T01:00 8Z MST', '11-07T02:00 9Z'], 96, '11-08T22:00 5Z'],
    ['London', { zone: 'Europe/London', offsetSeconds: 0, from: '2027-03-26', days: 4 }, '03-28T00:00',
      ['03-28T00:00 0Z', '03-28T02:00 1Z', '03-28T03:00 2Z'], 95, '03-29T23:00 22Z'],
    ['Santiago, no midnight', { zone: 'America/Santiago', offsetSeconds: -14400, from: '2027-09-03', days: 4 }, '09-04T23:00',
      ['09-04T23:00 3Z', '09-05T01:00 4Z', '09-05T02:00 5Z'], 95, '09-06T23:00 2Z'],
    ['Santiago, 11 PM twice', { zone: 'America/Santiago', offsetSeconds: -10800, from: '2027-04-02', days: 4 }, '04-03T23:00',
      ['04-03T23:00 2Z GMT-3', '04-03T23:00 3Z GMT-4', '04-04T00:00 4Z'], 96, '04-05T22:00 2Z'],
    ['Lord Howe, 30 minutes back', { zone: 'Australia/Lord_Howe', offsetSeconds: 39600, from: '2027-04-02', days: 4 }, '04-04T01:00',
      ['04-04T01:00 14Z', '04-04T01:30 15Z GMT+10:30', '04-04T02:30 16Z'], 96, '04-05T22:30 12Z'],
    ['Lord Howe, 30 minutes on', { zone: 'Australia/Lord_Howe', offsetSeconds: 37800, from: '2027-10-01', days: 4 }, '10-03T00:30',
      ['10-03T00:30 14Z', '10-03T01:30 15Z', '10-03T03:00 16Z'], 95, '10-04T23:00 12Z'],
    ['Sydney, April', { zone: 'Australia/Sydney', offsetSeconds: 39600, from: '2027-04-02', days: 4 }, '04-04T01:00',
      ['04-04T01:00 14Z', '04-04T02:00 15Z GMT+11', '04-04T02:00 16Z GMT+10', '04-04T03:00 17Z'], 96, '04-05T22:00 12Z'],
    ['Troll, two hours', { zone: 'Antarctica/Troll', offsetSeconds: 0, from: '2027-03-26', days: 4 }, '03-28T00:00',
      ['03-28T00:00 0Z', '03-28T03:00 1Z', '03-28T04:00 2Z'], 94, '03-29T23:00 21Z'],
    ['Adelaide, a part hour and a change', { zone: 'Australia/Adelaide', offsetSeconds: 37800, from: '2027-04-02', days: 4 }, '04-04T01:30',
      ['04-04T01:30 15Z', '04-04T02:30 16Z GMT+10:30', '04-04T02:30 17Z GMT+9:30', '04-04T03:30 18Z'], 96, '04-05T22:30 13Z']
  ])('%s', (_name, answer, label, expected, count, last) => {
    const { result, rows } = run(answer);
    expect(from(rows, label, expected.length)).toEqual(expected);
    expect(rows).toHaveLength(count);
    expect(rows.at(-1)).toBe(last);
    // The labels of the source stand one hour apart always, and go with the same rows.
    const source = result.sourceTime.map(t => Date.parse(`${t}Z`));
    expect(source.every((ms, i) => i === 0 || ms - source[i - 1] === 3_600_000)).toBe(true);
    expect(result.sourceTime.map(t => hourlyInstant(t, answer.offsetSeconds))).toEqual(result.corrected?.instants);
    expect(source).toHaveLength(count);
  });

  it.each<[string, number]>([[OLD, 0], ['2026e', 0], [NEW, 1]])('Havana, midnight twice, with zone data %s', (zoneData, own) => {
    const { rows } = run({ zone: 'America/Havana', offsetSeconds: -14400, from: '2027-11-05', days: 4 }, zoneData);
    expect(from(rows, '11-07T00:00', 3)).toEqual([
      expect.stringMatching(own ? /^11-07T00:00 4Z \S+$/ : /^11-07T00:00 4Z GMT-4$/),
      expect.stringMatching(/^11-07T00:00 5Z \S+$/),
      '11-07T01:00 6Z'
    ]);
    expect(rows).toHaveLength(96);
  });

  it('an answer whose first day was cut at a midnight with a change still fits', () => {
    // Asked on Saturday at 11:30 PM, read on Sunday: neither end of the range has the offset of the answer.
    expect(from(run({ zone: 'America/Santiago', offsetSeconds: -14400, from: '2027-09-05', days: 2 }).rows, '09-05', 2))
      .toEqual(['09-05T01:00 4Z', '09-05T02:00 5Z']);
    expect(run({ zone: 'America/Santiago', offsetSeconds: -10800, from: '2027-04-04', days: 2 }).rows[0]).toBe('04-04T00:00 4Z');
  });
});

describe('places with a part-hour offset', () => {
  it.each<[string, string, number, string, string, number]>([
    ['Delhi', 'Asia/Kolkata', 19800, '12-25T00:30 19Z', '12-26T23:30 18Z', 48],
    ['Kathmandu', 'Asia/Kathmandu', 20700, '12-25T00:45 19Z', '12-26T23:45 18Z', 48],
    ['Adelaide', 'Australia/Adelaide', 37800, '12-25T00:30 14Z', '12-26T23:30 13Z', 48],
    // Behind UTC the first row of the source is 11:30 PM of the day before.
    ["St John's", 'America/St_Johns', -12600, '12-25T00:30 4Z', '12-26T22:30 2Z', 47],
    ['Marquesas', 'Pacific/Marquesas', -34200, '12-25T00:30 10Z', '12-26T22:30 8Z', 47]
  ])('%s', (_name, zone, offsetSeconds, first, last, count) => {
    const { rows, result } = run({ zone, offsetSeconds, from: '2026-12-25', days: 2 });
    expect([rows[0], rows.at(-1), rows.length]).toEqual([first, last, count]);
    expect(result.corrected?.zoneNames.every(name => name === '')).toBe(true);
  });

  it('finds the first row that is not over, by its instant', () => {
    const start = (result: ReturnType<typeof run>['result'], now: string, hour: string | undefined) => firstHourNotOver(result, Date.parse(now), hour);
    const { result } = run({ zone: 'America/St_Johns', offsetSeconds: -12600, from: '2026-12-25', days: 1 });
    // 10:10 PM is the row of 10:30 PM. At 11:10 PM no row of the day is left. The next day is not in the list.
    expect(start(result, '2026-12-26T01:40Z', '2026-12-25T22')).toBe(22);
    expect(start(result, '2026-12-26T02:40Z', '2026-12-25T23')).toBe(23);
    expect(start(result, '2026-12-26T03:40Z', '2026-12-26T00')).toBeUndefined();
    expect(start(result, '2026-12-26T01:40Z', undefined)).toBeUndefined();
    // 1 AM comes twice in Denver, at 07Z and at 08Z.
    const denver = run({ zone: 'America/Denver', offsetSeconds: -21600, from: '2027-11-07', days: 2 }).result;
    expect(['2027-11-07T07:59Z', '2027-11-07T08:00Z', '2027-11-07T08:59Z'].map(now => start(denver, now, '2027-11-07T01'))).toEqual([1, 2, 2]);
    const plain = run({ zone: 'America/Regina', offsetSeconds: -21600, from: '2026-12-25', days: 1 }).block;
    plain.time.pop();
    expect(start(hoursOnPlaceClock(plain, -21600, 'America/Regina', NEW), '2026-12-26T05:10Z', '2026-12-25T23')).toBeUndefined();
  });

  it('names the one of two equal hours that the list holds, in the same block', () => {
    // Santiago goes back from midnight to 11 PM. The day of the change ends with the first 11 PM.
    const { block, result } = run({ zone: 'America/Santiago', offsetSeconds: -10800, from: '2027-04-03', days: 1 });
    expect(result.block).toBe(block);
    expect(result.corrected?.zoneNames).toEqual([...Array<string>(23).fill(''), expect.stringMatching(/^(GMT-3|CLST)$/)]);
  });
});

describe('the same object', () => {
  it.each<[string, number, string]>([
    ['America/Denver', -25200, '2027-01-15'], ['America/Denver', -21600, '2027-07-15'],
    ['America/Phoenix', -25200, '2027-01-15'], ['America/Phoenix', -25200, '2027-07-15'],
    ['Asia/Tokyo', 32400, '2027-01-15'], ['Asia/Tokyo', 32400, '2027-07-15'],
    ['Europe/London', 0, '2027-01-15'], ['Europe/London', 3600, '2027-07-15'],
    ['UTC', 0, '2027-01-15'], ['UTC', 0, '2027-07-15']
  ])('%s at %i from %s', (zone, offsetSeconds, day) => {
    const { block, result } = run({ zone, offsetSeconds, from: day, days: 16 });
    expect(result.block).toBe(block);
    expect(result.sourceTime).toBe(block.time);
    expect(result.corrected).toBeUndefined();
  });

  it.each<[string, unknown, unknown]>([
    ['no zone', undefined, 19800], ['an unknown zone', 'Not/AZone', 19800], ['local', 'local', 19800],
    ['no offset', 'Asia/Kolkata', null], ['an offset that is text', 'Asia/Kolkata', '19800'], ['NaN', 'Asia/Kolkata', NaN],
    ['an offset that the zone has nowhere', 'Asia/Kolkata', 18000]
  ])('%s', (_name, zone, offset) => {
    const block = hourlyBlock({ zone: 'Asia/Kolkata', offsetSeconds: 19800, from: '2026-12-25', days: 1 }, ['utc_hour']);
    expect(hoursOnPlaceClock(block, offset, zone, NEW).block).toBe(block);
  });

  it('a label that cannot be read, and an empty list', () => {
    for (const bad of ['', '2026-12-25', '2026-13-25T00:00', null]) {
      const block = { time: ['2026-12-25T00:00', bad as string] };
      expect(hoursOnPlaceClock(block, 19800, 'Asia/Kolkata', NEW).block).toBe(block);
    }
    const empty = { time: [] };
    expect(hoursOnPlaceClock(empty, 19800, 'Asia/Kolkata', NEW).block).toBe(empty);
  });

  it.each<[string, string[]]>([
    // A list that is in local time already, as the source may give one day.
    ['the repeated hour of autumn', ['2027-11-07T00:00', '2027-11-07T01:00', '2027-11-07T01:00', '2027-11-07T02:00']],
    ['a label with minutes', ['2027-11-07T00:30', '2027-11-07T01:30', '2027-11-07T02:30']],
    ['a label out of order', ['2027-11-07T03:00', '2027-11-07T02:00']]
  ])('%s', (_name, time) => {
    const block = { time };
    expect(hoursOnPlaceClock(block, -21600, 'America/Denver', NEW).block).toBe(block);
  });

  it('a missing hour is no reason to leave the rest', () => {
    const time = ['2027-11-07T01:00', '2027-11-07T03:00', '2027-11-07T04:00'];
    expect(hoursOnPlaceClock({ time }, -21600, 'America/Denver', NEW).block.time)
      .toEqual(['2027-11-07T01:00', '2027-11-07T02:00', '2027-11-07T03:00']);
  });

  it('Vancouver on old zone data, where the change that Node expects does not come', () => {
    const answer: OneOffset = { zone: 'America/Vancouver', offsetSeconds: -25200, from: '2027-03-12', days: 4 };
    const { block, result } = run(answer, OLD);
    expect(result.block).toBe(block);
    const dates = dailyDates(answer);
    expect(clockChangeLine(dates, -25200, answer.zone, OLD, true)).toBe('');
    expect(sunOnPlaceClock('2027-03-15T07:20', dates, -25200, answer.zone, OLD)).toBe('2027-03-15T07:20');
  });

  it('never writes to the answer, and leaves out the same rows of every list', () => {
    const answer: OneOffset = { zone: 'America/St_Johns', offsetSeconds: -12600, from: '2026-12-25', days: 1 };
    const { time, a, b } = hourlyBlock(answer, ['a', 'b']);
    const block = { time, a, b, note: 'kept' };
    for (const value of Object.values(block)) Object.freeze(value);
    Object.freeze(block);
    const out = hoursOnPlaceClock(block, -12600, 'America/St_Johns', NEW).block;
    expect(out).not.toBe(block);
    expect(out.a).toEqual(block.a.slice(1));
    expect(out.b).toEqual(block.b.slice(1));
    expect(out.time).toHaveLength(23);
    expect(out.note).toBe('kept');
  });
});

describe('sun times', () => {
  const spring = dailyDates(DENVER_SPRING);
  const autumn = dailyDates(DENVER_AUTUMN);

  it.each<[string, string, string[], number, string, string]>([
    ['before the spring change', '2027-03-13T06:18', spring, -25200, 'America/Denver', '2027-03-13T06:18'],
    ['after the spring change', '2027-03-14T06:16', spring, -25200, 'America/Denver', '2027-03-14T07:16'],
    ['before the autumn change', '2027-11-06T07:35', autumn, -21600, 'America/Denver', '2027-11-06T07:35'],
    ['after the autumn change', '2027-11-07T07:36', autumn, -21600, 'America/Denver', '2027-11-07T06:36'],
    // The full offset, not its whole hours: nothing to move.
    ['Adelaide', '2026-12-25T06:01', ['2026-12-25'], 37800, 'Australia/Adelaide', '2026-12-25T06:01'],
    ['a zone that has another offset', '2027-03-14T06:16', spring, 0, 'America/Denver', '2027-03-14T06:16'],
    ['a time that cannot be read', 'soon', spring, -25200, 'America/Denver', 'soon'],
    ['days that cannot be read', '2027-03-14T06:16', ['', 'x'], -25200, 'America/Denver', '2027-03-14T06:16']
  ])('%s', (_name, time, dates, offset, zone, expected) => {
    expect(sunOnPlaceClock(time, dates, offset, zone, NEW)).toBe(expected);
  });
});

describe('the line on daily values', () => {
  const text = (date: string, days: string, size: string): string =>
    `*The clocks change at this location on ${date}. The source keeps one clock for all days of a forecast, so the values for ` +
    `${days} for 24 hours that are up to ${size} off the local day.*\n\n`;
  const THAT = 'that day are';
  const AND_AFTER = 'that day and the days after it are';
  const AFTER = 'the days after it are';

  it('with and without the words on the sun', () => {
    const dates = ['2027-03-13', '2027-03-14', '2027-03-15'];
    expect(clockChangeLine(dates, -25200, 'America/Denver', NEW, true)).toBe(
      '*The clocks change at this location on Mar 14, 2027. The source keeps one clock for all days of a forecast, so the values for that day and the days after it are for 24 hours that are up to one hour off the local day. Sunrise and sunset are in local time.*\n\n'
    );
    expect(clockChangeLine(dates, -25200, 'America/Denver', NEW, false)).toBe(text('Mar 14, 2027', AND_AFTER, 'one hour'));
  });

  it.each<[string, string, number, string[], string]>([
    ['the range ends the day before', 'America/Denver', -25200, ['2027-03-12', '2027-03-13'], ''],
    ['the range ends on the day', 'America/Denver', -25200, ['2027-03-13', '2027-03-14'], text('Mar 14, 2027', THAT, 'one hour')],
    ['asked before the change on that day', 'America/Denver', -25200, ['2027-03-14', '2027-03-15'], text('Mar 14, 2027', AND_AFTER, 'one hour')],
    ['asked after the change on that day', 'America/Denver', -21600, ['2027-03-14', '2027-03-15'], text('Mar 14, 2027', THAT, 'one hour')],
    ['asked after the change, one day', 'America/Denver', -25200, ['2027-11-07'], text('Nov 7, 2027', THAT, 'one hour')],
    ['the day after the change', 'America/Denver', -21600, ['2027-03-15', '2027-03-16'], ''],
    ['autumn', 'America/Denver', -21600, ['2027-11-06', '2027-11-07', '2027-11-08'], text('Nov 7, 2027', AND_AFTER, 'one hour')],
    ['Lord Howe', 'Australia/Lord_Howe', 39600, ['2027-04-03', '2027-04-04', '2027-04-05'], text('Apr 4, 2027', AND_AFTER, '30 minutes')],
    ['Troll', 'Antarctica/Troll', 0, ['2027-03-27', '2027-03-28', '2027-03-29'], text('Mar 28, 2027', AND_AFTER, '2 hours')],
    ['the day of the change is cut', 'America/Santiago', -10800, ['2027-04-04', '2027-04-05'], text('Apr 3, 2027', AFTER, 'one hour')],
    ['a midnight that does not exist', 'America/Santiago', -14400, ['2027-09-05', '2027-09-06'], text('Sep 5, 2027', AND_AFTER, 'one hour')],
    ['a part-hour zone', 'Asia/Kolkata', 19800, ['2026-12-25', '2026-12-26'], ''],
    ['an offset of another season', 'America/Denver', -25200, ['2027-07-01', '2027-07-02'], ''],
    ['a zone that cannot be read', 'local', -25200, ['2027-03-13', '2027-03-14'], ''],
    ['a date that cannot be read is passed over', 'America/Denver', -25200, ['', '2027-03-13', '2027-03-14'], text('Mar 14, 2027', THAT, 'one hour')],
    ['no day', 'America/Denver', -25200, [], '']
  ])('%s', (_name, zone, offset, dates, expected) => {
    expect(clockChangeLine(dates, offset, zone, NEW, false)).toBe(expected);
  });

  it.each([OLD, '2026e', NEW])('Havana with zone data %s names 7 November 2027', zoneData => {
    const dates = ['2027-11-05', '2027-11-06', '2027-11-07', '2027-11-08'];
    expect(clockChangeLine(dates, -14400, 'America/Havana', zoneData, false)).toBe(text('Nov 7, 2027', AND_AFTER, 'one hour'));
    expect(clockChangeLine(dates.slice(0, 2), -14400, 'America/Havana', zoneData, false)).toBe('');
  });

  it('Havana in the winter of 2026 stays on summer time on old data', () => {
    expect(clockChangeLine(['2026-12-25', '2026-12-26'], -14400, 'America/Havana', OLD, false)).toBe('');
  });
});

describe('the zone of an answer', () => {
  it('is asked at each instant', () => {
    const at = (iso: string): number => Date.parse(iso);
    const zoneAt = zoneOfAnswer(-14400, 'America/Havana', at('2027-11-05T04:00Z'), at('2027-11-09T03:00Z'), OLD);
    expect([zoneAt?.(at('2027-11-07T04:59Z')), zoneAt?.(at('2027-11-07T05:00Z'))]).toEqual(['-04:00', 'America/Havana']);
    expect(zoneOfAnswer(-14400, 'America/Havana', NaN, 0, OLD)).toBeUndefined();
  });
});

describe('a real answer: Denver, 31 October to 2 November 2026, asked in December', () => {
  interface Real { utc_offset_seconds: number; timezone: string; hourly: { time: string[]; temperature_2m: number[] }; daily: { time: string[]; sunrise: string[] } }
  const { auto, gmt } = JSON.parse(
    readFileSync(new URL('../fixtures/open-meteo-clock-change/denver-20261031.json', import.meta.url), 'utf8')
  ) as { auto: Real; gmt: Real };

  it('every row has the temperature of its instant', () => {
    const truth = new Map(gmt.hourly.time.map((t, i) => [Date.parse(`${t}Z`), gmt.hourly.temperature_2m[i]]));
    const clock = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Denver', dateStyle: 'short', timeStyle: 'short' });
    /** The labels that `Intl` gives for the instants, with their values. */
    const expected = [...truth].map(([ms, value]) => `${clock.format(ms).replace(' ', 'T')} ${value}`);
    const { block } = hoursOnPlaceClock(auto.hourly, auto.utc_offset_seconds, auto.timezone, NEW);
    const rows = block.time.map((t, i) => `${t} ${block.temperature_2m[i]}`);
    // The source starts at midnight MST, which is 1 AM MDT on 31 October.
    expect(rows).toHaveLength(72);
    const start = expected.indexOf(rows[0]);
    expect(rows[0].slice(0, 16)).toBe('2026-10-31T01:00');
    expect(expected.slice(start, start + 72)).toEqual(rows);
    expect(rows.filter(row => row.startsWith('2026-11-01'))).toHaveLength(25);
  });

  it('the sun rises an hour earlier by the clock after the change', () => {
    expect(auto.daily.sunrise.map(t => sunOnPlaceClock(t, auto.daily.time, auto.utc_offset_seconds, auto.timezone, NEW).slice(11)))
      .toEqual(['07:27', '06:28', '06:29']);
  });
});

// The changes of March and October are in `answer-clock-changes.test.ts`, so that the two files run side by side.
describe('every zone that Node knows, 16 days', () => {
  it.each(['2027-01-15', '2027-07-15'])('asked on %s', { timeout: 60_000 }, day => {
    const { wrong, rows } = sweepZones(day);
    expect(wrong).toEqual([]);
    expect(rows).toBeGreaterThan(150_000);
  });
});
