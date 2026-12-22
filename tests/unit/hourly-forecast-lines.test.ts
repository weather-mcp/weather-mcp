/**
 * The pure helpers of the hourly forecast. The limits are written here as numbers and are not imported, so a
 * moved limit is red (G160).
 */
import { describe, it, expect } from 'vitest';
import { firstHourIndex, poorVisibilityLine, pressureTrendLines } from '../../src/utils/hourlyForecastLines.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';

const imperial = IMPERIAL_PREFERENCES;
const metric = METRIC_PREFERENCES;

describe('firstHourIndex', () => {
  const day = Array.from({ length: 24 }, (_, h) => `2026-01-10T${String(h).padStart(2, '0')}:00`);
  it.each<[string, readonly unknown[], string | undefined, number]>([
    ['midday', day, '2026-01-10T14', 14],
    ['the last hour of the day', day, '2026-01-10T23', 23],
    ['an hour before the series', day, '2026-01-09T20', 0],
    ['every row has ended', day, '2026-01-11T00', 0],
    ['no clock hour', day, undefined, 0],
    ['the repeated autumn hour', ['2025-11-02T00:00', '2025-11-02T01:00', '2025-11-02T01:00', '2025-11-02T02:00'], '2025-11-02T01', 1],
    ['an entry that is not a string', [null, 5, '2026-01-10T03:00'], '2026-01-10T01', 2],
    ['no rows', [], '2026-01-10T01', 0]
  ])('%s', (_name, times, hour, expected) => {
    expect(firstHourIndex(times, hour)).toBe(expected);
  });
});

describe('pressureTrendLines', () => {
  /** 60 hours from midnight, with none missing. */
  const TIMES = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2026, 0, 10, i)).toISOString().slice(0, 16));
  const trend = (values: (number | null)[] | undefined, start: number, prefs: UnitPreferences): string =>
    pressureTrendLines(TIMES, values, start, prefs);

  /** 60 hours at 900, with the two values that count at `start` and 24 hours later. */
  const series = (first: number | null, last: number | null, start = 5): (number | null)[] =>
    Array.from({ length: 60 }, (_, i) => (i === start ? first : i === start + 24 ? last : 900));

  it('pins the whole text', () => {
    expect(trend(series(1006, 985), 5, metric)).toBe(
      '**Sea-Level Pressure:** 1006 hPa at the start, 985 hPa after 24 hours (falling)\n\n' +
        '*Falling or rising means a change of 3 hPa or more (0.09 inHg in that unit), a limit set by this server. On high ground, sea-level pressure is a calculated value.*\n\n'
    );
  });

  it.each<[number, number, string]>([
    [1000, 1003, '1000 hPa at the start, 1003 hPa after 24 hours (rising)'],
    [1000, 1002, '1000 hPa at the start, 1002 hPa after 24 hours (little change)'],
    [1003, 1000, '1003 hPa at the start, 1000 hPa after 24 hours (falling)'],
    [1000, 1000, '1000 hPa at the start, 1000 hPa after 24 hours (little change)'],
    // The displayed numbers decide: a raw 2.2 shows as 3, a raw 2.9 as 3, a raw 2.8 as 2.
    [1000.4, 1002.6, '1000 hPa at the start, 1003 hPa after 24 hours (rising)'],
    [1000.4, 1003.3, '1000 hPa at the start, 1003 hPa after 24 hours (rising)'],
    [999.6, 1002.4, '1000 hPa at the start, 1002 hPa after 24 hours (little change)']
  ])('hPa: %d then %d', (first, last, text) => {
    expect(trend(series(first, last), 5, metric)).toContain(text);
  });

  it.each<[number, number, string]>([
    [1006, 1003, '29.71 inHg at the start, 29.62 inHg after 24 hours (falling)'],
    [1003, 1006, '29.62 inHg at the start, 29.71 inHg after 24 hours (rising)'],
    [1000, 1002.7, '29.53 inHg at the start, 29.61 inHg after 24 hours (little change)']
  ])('inHg: %d then %d', (first, last, text) => {
    expect(trend(series(first, last), 5, imperial)).toContain(text);
  });

  it.each<[string, number]>([['an hour between the two', 12], ['the end hour itself', 29]])('no line when %s is missing', (_name, gone) => {
    const cut = <T>(list: T[]): T[] => list.filter((_, i) => i !== gone);
    expect(pressureTrendLines(cut(TIMES), cut(series(1006, 985)), 5, metric)).toBe('');
  });

  it('needs both ends', () => {
    expect(trend(series(null, 985), 5, metric)).toBe('');
    expect(trend(series(1006, null), 5, metric)).toBe('');
    expect(trend(new Array<number>(24).fill(1000), 0, metric)).toBe('');
    expect(trend(new Array<number>(25).fill(1000), 0, metric)).not.toBe('');
    expect(trend([], 0, metric)).toBe('');
    expect(trend(undefined, 0, metric)).toBe('');
  });
});

describe('poorVisibilityLine', () => {
  it.each<[number | undefined, unknown, string, string]>([
    // raw, unit, km text, mi text; '' is no line
    [5000, 'm', '', ''],
    [4999, 'm', '', ''],
    [4940, 'm', '4.9 km', ''],
    [4900, 'm', '4.9 km', '3.0 mi'],
    [16405, 'ft', '', ''],
    [16404, 'ft', '', ''],
    [16076, 'ft', '4.9 km', '3.0 mi'],
    [459.318, 'ft', '0.1 km', '0.1 mi'],
    [80, 'm', '0.1 km', 'less than 0.1 mi'],
    [40, 'm', 'less than 0.1 km', 'less than 0.1 mi'],
    [0, 'm', 'less than 0.1 km', 'less than 0.1 mi'],
    [-1, 'm', '', ''],
    [undefined, 'm', '', ''],
    [NaN, 'm', '', ''],
    [100, 'km', '', ''],
    [100, '', '', ''],
    [100, undefined, '', '']
  ])('%s %s', (raw, unit, km, mi) => {
    const line = (text: string): string => (text === '' ? '' : `**Visibility:** ${text}\n`);
    expect(poorVisibilityLine(raw, unit, metric)).toBe(line(km));
    expect(poorVisibilityLine(raw, unit, imperial)).toBe(line(mi));
  });
});
