import { describe, it, expect } from 'vitest';
import { DateTime } from 'luxon';
import { computeDayAstronomy, formatAstronomyBlock } from '../../src/utils/astronomy.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';

/** "Polar day" and "polar night" are said about the sun, and only when it stays up, or down, for the whole day. */

const NOT_DARK = 'none (it does not get dark enough)';

const twilightOf = (latitude: number, longitude: number, zone: string, date: string): string[] => {
  const day = computeDayAstronomy(latitude, longitude, DateTime.fromISO(date, { zone }));
  const line = formatAstronomyBlock(day, METRIC_PREFERENCES).split('\n')[1]!;
  return [...line.matchAll(/(?:Civil|Nautical|Astronomical) ([^·]+)/g)].map(match => match[1]!.trim());
};

const TIMES = expect.stringMatching(/^\d\d:\d\d \/ \d\d:\d\d$/) as string;

describe('a twilight that does not come', () => {
  it.each([
    ['London', 51.5, -0.12, 'Europe/London', [TIMES, TIMES, NOT_DARK]],
    ['Vancouver', 49.28, -123.12, 'America/Vancouver', [TIMES, TIMES, NOT_DARK]],
    ['Edinburgh', 55.95, -3.19, 'Europe/London', [TIMES, NOT_DARK, NOT_DARK]],
    ['Anchorage', 61.2, -149.9, 'America/Anchorage', [NOT_DARK, NOT_DARK, NOT_DARK]],
  ])('%s in June: the sun sets, so it is no polar day', (_place, latitude, longitude, zone, words) => {
    expect(twilightOf(latitude, longitude, zone, '2026-06-21')).toEqual(words);
  });

  it('the sun stays up all day: a polar day, as before', () => {
    expect(twilightOf(69.65, 18.96, 'Europe/Oslo', '2026-06-21')).toEqual(Array(3).fill('none (polar day)'));
  });

  it('a sunset after midnight is a sunset of this date', () => {
    // Tromso, the last days before the sun stays up: it goes down only after midnight and comes up again.
    expect(twilightOf(69.65, 18.96, 'Europe/Oslo', '2026-05-17')).toEqual(Array(3).fill(NOT_DARK));
  });

  it('the sun stays below the horizon all day: a polar night, as before', () => {
    expect(twilightOf(78.22, 15.65, 'Arctic/Longyearbyen', '2026-12-21')).toEqual(['none (polar night)', TIMES, TIMES]);
  });

  it.each([
    // The highest sun of the day is 0.04 degrees below -6, -12 and -18. Refraction would lift it over them.
    [72.6, ['none (polar night)', TIMES, TIMES]],
    [78.6, ['none (polar night)', 'none (polar night)', TIMES]],
    [84.6, ['none (polar night)', 'none (polar night)', 'none (polar night)']],
  ])('at %s N in December the sky is too dark, not too light', (latitude, words) => {
    expect(twilightOf(latitude, 0, 'UTC', '2026-12-21')).toEqual(words);
  });

  it.each([
    // The lowest sun of the day is just above -18, -12 and -6.
    [48.6, [TIMES, TIMES, NOT_DARK]],
    [54.6, [TIMES, NOT_DARK, NOT_DARK]],
    [60.6, [NOT_DARK, NOT_DARK, NOT_DARK]],
  ])('at %s N in June the sky is too light', (latitude, words) => {
    expect(twilightOf(latitude, 0, 'UTC', '2026-06-21')).toEqual(words);
  });

  it('the sun is just below the horizon all day: neither a polar day nor dark', () => {
    // The South Pole, some days after its one sunset of the year.
    expect(twilightOf(-90, 0, 'Antarctica/McMurdo', '2026-03-28')).toEqual([NOT_DARK, NOT_DARK, NOT_DARK]);
  });
});
