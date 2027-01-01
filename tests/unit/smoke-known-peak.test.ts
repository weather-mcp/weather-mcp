/** A missing hour hides neither a known smoke peak nor the section (review finding D6). Limits are literals (G160). */
import { describe, it, expect } from 'vitest';
import { formatSmokeSection, type SmokeForecast } from '../../src/utils/smokeForecast.js';

const HOUR = 3_600_000;
const RUN = Date.parse('2026-12-26T03:00:00Z');
const NOW = Date.parse('2026-12-26T15:20:00Z');
const ZONE = 'America/Chicago';

/** 52 hours of 1 μg/m³, but for the hours named. */
const run = (special: Record<string, number | null>): SmokeForecast => ({
  issuedAtMs: RUN,
  hours: Array.from({ length: 52 }, (_, i) => {
    const validAtMs = RUN + i * HOUR;
    const key = new Date(validAtMs).toISOString().slice(5, 13);
    return { validAtMs, ugPerM3: key in special ? special[key]! : 1 };
  })
});
const lines = (special: Record<string, number | null>, timeFormat: '12h' | '24h' = '12h', now = NOW): string[] | null =>
  formatSmokeSection(run(special), now, ZONE, timeFormat)?.split('\n\n')[1]!.split('\n') ?? null;

describe('a day of the smoke forecast with a missing hour', () => {
  it('says the highest known amount, on both clocks', () => {
    const day = { '12-26T18': null, '12-26T21': 180 };
    expect(lines(day)?.[1]).toBe('**Sat, Dec 26:** highest known about 180 μg/m³, around 3 PM (hours missing)');
    expect(lines(day, '24h')?.[1]).toBe('**Sat, Dec 26:** highest known about 180 μg/m³, around 15:00 (hours missing)');
  });

  it('opens the section from the second day alone, and says when the data end', () => {
    expect(lines({ '12-27T18': null, '12-27T21': 5 })).toEqual([
      '**Now:** under 5 μg/m³',
      '**Sat, Dec 26:** under 5 μg/m³',
      '**Sun, Dec 27:** highest known about 5 μg/m³, around 3 PM (hours missing)'
    ]);
  });

  it('opens the section late in the evening, with under 6 hours left', () => {
    const now = Date.parse('2026-12-27T01:10:00Z');
    expect(lines({ '12-27T03': 180, '12-27T04': null }, '12h', now)).toEqual([
      '**Now:** under 5 μg/m³',
      '**Sat, Dec 26:** highest known about 180 μg/m³, around 9 PM (hours missing)',
      '**Sun, Dec 27:** under 5 μg/m³'
    ]);
    expect(lines({ '12-27T03': 4, '12-27T04': null }, '12h', now)).toBeNull();
  });

  it('with a low known peak it stays not known, and opens nothing', () => {
    expect(lines({ '12-26T18': null, '12-26T21': 4.4 })).toBeNull();
    expect(lines({ '12-26T18': null, '12-26T21': 4.4, '12-27T21': 9 })?.[1]).toBe('**Sat, Dec 26:** not known (hours missing)');
  });

  it('with smoke now and later, the highest known is that of the whole day', () => {
    expect(lines({ '12-26T15': 180, '12-26T18': null, '12-26T21': 150 })?.slice(0, 2)).toEqual([
      '**Now:** about 180 μg/m³',
      '**Sat, Dec 26:** highest known about 180 μg/m³, around 9 AM (hours missing)'
    ]);
  });
});
