/**
 * The date helpers name the month, so 3 April and 4 March cannot be read for each other. The rows
 * for the fallbacks use an RFC 2822 string: Luxon's ISO parser refuses it and `Date` reads it.
 */
import { describe, it, expect } from 'vitest';
import {
  formatDateInTimezone,
  formatInTimezone,
  formatNamedDate,
  formatNamedDateTime,
  formatTimeRangeInTimezone
} from '../../src/utils/timezone.js';

/** ICU prints a narrow no-break space before AM/PM on some Node versions (G75). */
const plain = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

describe('formatNamedDate and formatNamedDateTime', () => {
  it.each([
    ['2026-04-03T11:00:00Z', 'UTC', 'Apr 3, 2026', '11:00 AM', '11:00'],
    ['2026-03-04T23:05:00Z', 'UTC', 'Mar 4, 2026', '11:05 PM', '23:05'],
    ['2026-04-03T23:00:00Z', 'Asia/Tokyo', 'Apr 4, 2026', '8:00 AM', '08:00'],
    ['2026-04-03T00:00:00Z', 'UTC', 'Apr 3, 2026', '12:00 AM', '00:00']
  ])('%s in %s', (iso, zone, date, twelve, twentyFour) => {
    const at = new Date(iso);
    expect(formatNamedDate(at, zone)).toBe(date);
    expect(plain(formatNamedDateTime(at, '12h', zone))).toBe(`${date}, ${twelve}`);
    expect(formatNamedDateTime(at, '24h', zone)).toBe(`${date}, ${twentyFour}`);
  });

  it('with no zone uses the zone of this computer', () => {
    const at = new Date(2026, 3, 3, 11, 0);
    expect(formatNamedDate(at)).toBe('Apr 3, 2026');
    expect(plain(formatNamedDateTime(at))).toBe('Apr 3, 2026, 11:00 AM');
    expect(formatNamedDateTime(at, '24h')).toBe('Apr 3, 2026, 11:00');
  });

  it('an unreadable date gives the words, and does not throw', () => {
    expect(formatNamedDate(new Date('nonsense'))).toBe('Invalid Date');
    expect(formatNamedDateTime(new Date('nonsense'), '24h', 'UTC')).toBe('Invalid Date');
  });
});

describe('text that Luxon cannot read still names the month', () => {
  const APRIL = 'Fri, 03 Apr 2026 11:00:00 GMT';
  const MARCH = 'Wed, 04 Mar 2026 18:00:00 GMT';

  it('formatInTimezone, on both clocks', () => {
    expect(plain(formatInTimezone(APRIL, 'UTC'))).toBe('Apr 3, 2026, 11:00 AM');
    expect(formatInTimezone(APRIL, 'UTC', 'medium', '24h')).toBe('Apr 3, 2026, 11:00');
    expect(formatInTimezone(APRIL, 'Asia/Tokyo', 'medium', '24h')).toBe('Apr 3, 2026, 20:00');
  });

  it('formatDateInTimezone, in the zone it is given', () => {
    expect(formatDateInTimezone(APRIL, 'UTC')).toBe('Apr 3, 2026');
    expect(formatDateInTimezone(MARCH, 'Asia/Tokyo')).toBe('Mar 5, 2026');
  });

  it('formatTimeRangeInTimezone', () => {
    expect(plain(formatTimeRangeInTimezone(MARCH, APRIL, 'UTC'))).toBe('Mar 4, 2026, 6:00 PM - Apr 3, 2026, 11:00 AM');
  });
});
