import { describe, it, expect } from 'vitest';
import { localHourOf } from '../../src/utils/pastDays.js';

const at = (s: string): number => Date.parse(s);

describe('localHourOf', () => {
  it('gives the running hour in the zone it is handed', () => {
    expect(localHourOf(at('2025-01-10T20:05:00Z'), 'America/Regina')).toBe('2025-01-10T14');
    expect(localHourOf(at('2025-01-10T18:29:59Z'), 'Asia/Kolkata')).toBe('2025-01-10T23');
    expect(localHourOf(at('2025-01-10T18:30:00Z'), 'Asia/Kolkata')).toBe('2025-01-11T00');
    expect(localHourOf(at('2025-01-10T18:30:00Z'), 'GMT')).toBe('2025-01-10T18');
  });

  it('gives one string for both runs of a repeated hour', () => {
    expect(localHourOf(at('2025-11-02T05:30:00Z'), 'America/New_York')).toBe('2025-11-02T01');
    expect(localHourOf(at('2025-11-02T06:30:00Z'), 'America/New_York')).toBe('2025-11-02T01');
  });

  it.each([undefined, null, '', 5, 'Not/AZone', 'local', 'system', 'default'])('gives undefined for the zone %j', (zone) => {
    expect(localHourOf(at('2025-01-10T20:05:00Z'), zone)).toBeUndefined();
  });

  it.each([undefined, NaN, Infinity])('gives undefined for the instant %s', (ms) => {
    expect(localHourOf(ms, 'Asia/Tokyo')).toBeUndefined();
  });
});
