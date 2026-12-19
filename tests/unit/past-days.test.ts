import { describe, it, expect, afterEach } from 'vitest';
import { addCalendarDays, dropPastDates, localMidnightsBetween } from '../../src/utils/pastDays.js';

const iso = (s: string): number => Date.parse(s);

describe('localMidnightsBetween', () => {
  // 23:30 -> 00:30 local, as UTC instants of fixed-rule zones
  it.each([
    ['America/Regina', '2025-01-11T05:30:00Z', '2025-01-11T06:30:00Z'],
    ['Asia/Tokyo', '2025-01-10T14:30:00Z', '2025-01-10T15:30:00Z'],
    ['Asia/Kolkata', '2025-01-10T18:00:00Z', '2025-01-10T19:00:00Z'],
  ])('counts one local midnight in %s', (zone, from, to) => {
    expect(localMidnightsBetween(iso(from), iso(to), zone)).toBe(1);
  });

  it.each(['America/Regina', 'Asia/Tokyo', 'Asia/Kolkata'])(
    'counts 0 across a UTC midnight that is not a local midnight in %s',
    (zone) => {
      expect(localMidnightsBetween(iso('2025-01-10T23:30:00Z'), iso('2025-01-11T00:30:00Z'), zone)).toBe(0);
    }
  );

  it('counts 1 across one millisecond and 0 in the reverse order', () => {
    const before = iso('2025-01-11T05:59:59.999Z');
    const at = iso('2025-01-11T06:00:00.000Z');
    expect(localMidnightsBetween(before, at, 'America/Regina')).toBe(1);
    expect(localMidnightsBetween(at, before, 'America/Regina')).toBe(0);
  });

  it('counts two midnights over two days', () => {
    expect(
      localMidnightsBetween(iso('2025-01-10T20:00:00Z'), iso('2025-01-12T20:00:00Z'), 'Asia/Tokyo')
    ).toBe(2);
  });

  it('counts a 25 hour day as one', () => {
    // New York, 2024-11-03 falls back: 04:00Z is local midnight, 05:00Z next day is the next
    expect(localMidnightsBetween(iso('2024-11-03T04:00:00Z'), iso('2024-11-04T05:00:00Z'), 'America/New_York')).toBe(1);
    expect(localMidnightsBetween(iso('2024-11-03T04:00:00Z'), iso('2024-11-04T04:59:00Z'), 'America/New_York')).toBe(0);
  });

  it('counts a 23 hour day as one', () => {
    // New York, 2024-03-10 springs forward: 05:00Z is local midnight, 04:00Z next day is the next
    expect(localMidnightsBetween(iso('2024-03-10T05:00:00Z'), iso('2024-03-11T04:00:00Z'), 'America/New_York')).toBe(1);
  });

  it('counts the date change in a zone whose clock skips midnight', () => {
    // Santiago, 2024-09-08: 03:59Z is 23:59 on the 7th, 04:00Z is 01:00 on the 8th
    expect(localMidnightsBetween(iso('2024-09-08T03:59:00Z'), iso('2024-09-08T04:00:00Z'), 'America/Santiago')).toBe(1);
  });

  describe('a zone that cannot be read', () => {
    const had = Object.prototype.hasOwnProperty.call(process.env, 'TZ');
    const previous = process.env['TZ'];
    afterEach(() => {
      if (had) process.env['TZ'] = previous;
      else delete process.env['TZ'];
    });

    it.each([undefined, '', 'Not/AZone', null, 5])('gives 0 for %j', (zone) => {
      process.env['TZ'] = 'Asia/Tokyo';
      // a sentinel that the switch took, so the undefined row is not vacuous
      expect(new Date('2024-03-05T00:00:00').getHours()).toBe(0);
      expect(new Date('2024-03-05T00:00:00Z').getDate()).toBe(5);
      expect(localMidnightsBetween(iso('2025-01-10T00:00:00Z'), iso('2025-01-13T00:00:00Z'), zone)).toBe(0);
    });
  });

  it('gives 0 for an instant that is not finite', () => {
    expect(localMidnightsBetween(Number.NaN, 1, 'Asia/Tokyo')).toBe(0);
    expect(localMidnightsBetween(0, Number.POSITIVE_INFINITY, 'Asia/Tokyo')).toBe(0);
  });
});

describe('addCalendarDays', () => {
  it('steps over month, year and leap day', () => {
    expect(addCalendarDays('2025-01-31', 1)).toBe('2025-02-01');
    expect(addCalendarDays('2024-12-31', 1)).toBe('2025-01-01');
    expect(addCalendarDays('2024-02-28', 2)).toBe('2024-03-01');
    expect(addCalendarDays('2025-03-01T14:00', 3)).toBe('2025-03-04');
  });
  it('is undefined for an unreadable date or count', () => {
    expect(addCalendarDays('soon', 1)).toBeUndefined();
    expect(addCalendarDays('2025-01-01', 1.5)).toBeUndefined();
  });
});

function sevenDays() {
  const days = ['2025-01-10', '2025-01-11', '2025-01-12', '2025-01-13', '2025-01-14', '2025-01-15', '2025-01-16'];
  return {
    timezone: 'America/Regina',
    daily: {
      time: [...days],
      temperature_2m_max: [10, 11, 12, 13, 14, 15, 16],
      temperature_2m_max_gfs_seamless: [20, 21, 22, 23, 24, 25, 26],
      temperature_2m_max_member01: [30, 31, 32, 33, 34, 35, 36],
    },
    hourly: {
      time: days.flatMap((d) => [`${d}T00:00`, `${d}T12:00`]),
      temperature_2m: days.flatMap((_, i) => [i * 100, i * 100 + 12]),
    },
    daily_units: { temperature_2m_max: '°C' },
    utc_offset_seconds: -21600,
  };
}

describe('dropPastDates', () => {
  it('returns the same object at 0 and for a negative count', () => {
    const body = sevenDays();
    expect(dropPastDates(body, 0)).toBe(body);
    expect(dropPastDates(body, -2)).toBe(body);
  });

  it('cuts every series of both blocks from the front, by one count', () => {
    const body = sevenDays();
    const before = structuredClone(body);
    const out = dropPastDates(body, 1) as ReturnType<typeof sevenDays> & { pastDaysDropped?: number };
    expect(out.daily.time).toEqual(before.daily.time.slice(1));
    expect(out.daily.temperature_2m_max).toEqual([11, 12, 13, 14, 15, 16]);
    expect(out.daily.temperature_2m_max_gfs_seamless).toEqual([21, 22, 23, 24, 25, 26]);
    expect(out.daily.temperature_2m_max_member01).toEqual([31, 32, 33, 34, 35, 36]);
    expect(out.hourly.time[0]).toBe('2025-01-11T00:00');
    expect(out.hourly.time).toHaveLength(12);
    expect(out.hourly.temperature_2m).toEqual(before.hourly.temperature_2m.slice(2));
    expect(out.daily_units).toEqual(before.daily_units);
    expect(out.utc_offset_seconds).toBe(-21600);
    expect(out.pastDaysDropped).toBe(1);
    expect(body).toEqual(before);
  });

  it('cuts three days from the front, not the back', () => {
    const out = dropPastDates(sevenDays(), 3) as ReturnType<typeof sevenDays>;
    expect(out.daily.time).toEqual(['2025-01-13', '2025-01-14', '2025-01-15', '2025-01-16']);
    expect(out.daily.temperature_2m_max).toEqual([13, 14, 15, 16]);
  });

  it('cuts an hourly-only body by the hours of its first date, on a 24 and a 25 hour day', () => {
    const day = (d: string) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`);
    const plain = { hourly: { time: [...day('2025-01-10'), ...day('2025-01-11')], v: Array.from({ length: 48 }, (_, i) => i) } };
    const out = dropPastDates(plain, 1) as typeof plain;
    expect(out.hourly.time).toEqual(day('2025-01-11'));
    expect(out.hourly.v[0]).toBe(24);

    // fall-back day: 01:00 appears twice, so 25 entries
    const fall = [...day('2024-11-03').slice(0, 2), '2024-11-03T01:00', ...day('2024-11-03').slice(2)];
    const body = { hourly: { time: [...fall, ...day('2024-11-04')], v: Array.from({ length: 49 }, (_, i) => i) } };
    expect(fall).toHaveLength(25);
    const cut = dropPastDates(body, 1) as typeof body;
    expect(cut.hourly.time).toEqual(day('2024-11-04'));
    expect(cut.hourly.v[0]).toBe(25);
  });

  it('gives undefined when nothing is left', () => {
    const one = { daily: { time: ['2025-01-10'], t: [1] } };
    expect(dropPastDates(one, 1)).toBeUndefined();
  });

  it('gives undefined when only one block is empty after the cut', () => {
    const body = { daily: { time: ['2025-01-10', '2025-01-11'], t: [1, 2] }, hourly: { time: ['2025-01-10T00:00'], t: [1] } };
    expect(dropPastDates(body, 1)).toBeUndefined();
  });

  it('gives undefined for a non-string time met on the way to the cut', () => {
    const body = { daily: { time: ['2025-01-10', null, '2025-01-12'], t: [1, 2, 3] } };
    expect(dropPastDates(body as never, 1)).toBeUndefined();
  });

  it('returns the same object when there is no readable first date', () => {
    const noBlocks = { timezone: 'x' };
    expect(dropPastDates(noBlocks, 2)).toBe(noBlocks);
    const empty = { daily: { time: [] as string[] } };
    expect(dropPastDates(empty, 2)).toBe(empty);
    const junk = { daily: { time: ['soon', '2025-01-11'] } };
    expect(dropPastDates(junk, 1)).toBe(junk);
    const nonString = { daily: { time: [null, '2025-01-11'] } };
    expect(dropPastDates(nonString as never, 1)).toBe(nonString);
  });

  it('starts from the hourly block when there is no daily', () => {
    const body = { hourly: { time: ['2025-01-10T23:00', '2025-01-11T00:00'], v: [1, 2] } };
    const out = dropPastDates(body, 1) as typeof body;
    expect(out.hourly).toEqual({ time: ['2025-01-11T00:00'], v: [2] });
  });

  it('takes the first date from daily when the blocks start on different dates', () => {
    const body = {
      daily: { time: ['2025-01-10', '2025-01-11', '2025-01-12'], t: [1, 2, 3] },
      hourly: { time: ['2025-01-09T12:00', '2025-01-10T12:00', '2025-01-11T12:00', '2025-01-12T12:00'], v: [0, 1, 2, 3] },
    };
    const out = dropPastDates(body, 1) as typeof body;
    expect(out.daily.time).toEqual(['2025-01-11', '2025-01-12']);
    expect(out.hourly.time).toEqual(['2025-01-11T12:00', '2025-01-12T12:00']);
  });

  it('passes non-array members through and leaves the input unwritten', () => {
    const body = { daily: { time: ['2025-01-10', '2025-01-11'], label: 'x', n: 4 } };
    const out = dropPastDates(body, 1) as typeof body;
    expect(out.daily.label).toBe('x');
    expect(out.daily.n).toBe(4);
    expect(body.daily.time).toHaveLength(2);
  });
});
