/**
 * The pollen peak of each forecast day in Europe. The amounts of Budapest are those that the source gave for
 * 28 to 30 August 2026. Every expected text is written out, never built from the constants of the code (G160).
 */
import { describe, it, expect } from 'vitest';
import { pollenDayLine, pollenDayPeak, pollenForecastNote, type PollenDay } from '../../src/utils/pollenForecast.js';
import type { OpenMeteoAirQualityHourlyData } from '../../src/types/openmeteo.js';

type Row = number | null;
type Species = 'alder_pollen' | 'birch_pollen' | 'grass_pollen' | 'mugwort_pollen' | 'olive_pollen' | 'ragweed_pollen';
type Series = Record<Species, Row[]>;

const range = (count: number, from = 0): number[] => Array.from({ length: count }, (_, i) => from + i);
const hours = (date: string, list: readonly number[]): string[] => list.map(h => `${date}T${String(h).padStart(2, '0')}:00`);
/** A flat series with one peak, so that a peak read from a wrong row or species shows. */
const withPeak = (length: number, at: number, peak: number, base = 0): Row[] => range(length).map(i => (i === at ? peak : base));

const NOTE_WITH_PEAKS = '*Pollen is the highest hourly value of the day in the CAMS European model, for alder, birch, grass, mugwort, olive and ragweed only. A 0 is for that day, not for the season. A day with no pollen line has no complete pollen data.*';
const NOTE_NOT_COMPLETE = '*Pollen: the model has no complete day here, so no daily peak is shown.*';

function day(series: Partial<Series> = {}, time = hours('2026-08-28', range(24))): OpenMeteoAirQualityHourlyData {
  const zero = (): Row[] => time.map(() => 0);
  return {
    time,
    alder_pollen: zero(), birch_pollen: zero(), grass_pollen: zero(),
    mugwort_pollen: zero(), olive_pollen: zero(), ragweed_pollen: zero(),
    ...series
  };
}
const line = (hourly: OpenMeteoAirQualityHourlyData, entries = range(24)): string | null => {
  const peak = pollenDayPeak(hourly, entries);
  return peak === null ? null : pollenDayLine(peak, false);
};

describe('pollenDayPeak', () => {
  it.each([
    [3.0, 14.8, 592.9, '- **Pollen peak:** ragweed 592.9, mugwort 14.8, grass 3 grains/m³\n'],
    [3.2, 19.4, 355.2, '- **Pollen peak:** ragweed 355.2, mugwort 19.4, grass 3.2 grains/m³\n'],
    [3.3, 31.5, 663.8, '- **Pollen peak:** ragweed 663.8, mugwort 31.5, grass 3.3 grains/m³\n']
  ])('Budapest: grass %d, mugwort %d, ragweed %d', (grass, mugwort, ragweed, expected) => {
    expect(line(day({
      grass_pollen: withPeak(24, 5, grass, 0.4), mugwort_pollen: withPeak(24, 9, mugwort, 1.1), ragweed_pollen: withPeak(24, 13, ragweed, 20)
    }))).toBe(expected);
  });

  it('reads each species from its own series', () => {
    expect(line(day({
      alder_pollen: withPeak(24, 1, 1), birch_pollen: withPeak(24, 2, 2), grass_pollen: withPeak(24, 3, 3),
      mugwort_pollen: withPeak(24, 4, 4), olive_pollen: withPeak(24, 5, 5), ragweed_pollen: withPeak(24, 6, 6)
    }))).toBe('- **Pollen peak:** ragweed 6, olive 5, mugwort 4, grass 3, birch 2, alder 1 grains/m³\n');
  });

  it('keeps the order of the list for a tie, and two values that print alike are a tie', () => {
    expect(line(day({ olive_pollen: withPeak(24, 3, 7), birch_pollen: withPeak(24, 8, 7) })))
      .toBe('- **Pollen peak:** birch 7, olive 7 grains/m³\n');
    expect(line(day({ olive_pollen: withPeak(24, 3, 7.04), birch_pollen: withPeak(24, 8, 6.96) })))
      .toBe('- **Pollen peak:** birch 7, olive 7 grains/m³\n');
  });

  it('does not name a species that rounds to 0', () => {
    expect(line(day({ grass_pollen: withPeak(24, 3, 0.04), olive_pollen: withPeak(24, 3, 0.05) })))
      .toBe('- **Pollen peak:** olive 0.1 grains/m³\n');
    expect(pollenDayPeak(day({ grass_pollen: withPeak(24, 3, 0.04) }), range(24))).toEqual([]);
  });

  it.each<[string, Partial<Series>]>([
    ['null at noon', { grass_pollen: withPeak(24, 5, 9).map((v, i) => (i === 12 ? null : v)) }],
    ['one species missing', { olive_pollen: undefined }],
    ['a series shorter than the times', { ragweed_pollen: withPeak(23, 5, 9) }],
    ['a negative value', { birch_pollen: withPeak(24, 5, -1, 3) }],
    ['NaN', { birch_pollen: withPeak(24, 5, NaN, 3) }],
    ['an amount too large to round', { birch_pollen: withPeak(24, 5, 1e308, 3) }]
  ])('not complete: %s', (_name, series) => {
    expect(pollenDayPeak({ ...day({ grass_pollen: withPeak(24, 5, 9) }), ...series }, range(24))).toBeNull();
  });

  it('not complete: a day that ends at 6 PM, and a day with no rows', () => {
    expect(pollenDayPeak(day({}, hours('2026-08-28', range(19))), range(19))).toBeNull();
    expect(pollenDayPeak(day(), [])).toBeNull();
  });

  it('complete: only the last hour is left, and hours that are over do not count', () => {
    const hourly = day({ grass_pollen: withPeak(24, 5, 90, 2.5), olive_pollen: withPeak(24, 5, 1).map((v, i) => (i < 23 ? null : v)) });
    expect(pollenDayPeak(hourly, [23])).toEqual([{ label: 'Grass', shown: 2.5 }]);
  });

  it('an autumn day with one hour twice: both rows count', () => {
    const time = hours('2027-10-31', [0, 1, 2, 2, ...range(21, 3)]);
    expect(line(day({ grass_pollen: withPeak(25, 3, 8, 1) }, time), range(25))).toBe('- **Pollen peak:** grass 8 grains/m³\n');
    const second = withPeak(25, 5, 8, 1).map((v, i) => (i === 3 ? null : v));
    expect(pollenDayPeak(day({ grass_pollen: second }, time), range(25))).toBeNull();
  });
});

describe('pollenDayLine', () => {
  it('says when a part of the day is over, and when all six are 0', () => {
    expect(pollenDayLine([{ label: 'Birch', shown: 12.3 }], true)).toBe('- **Pollen peak, rest of the day:** birch 12.3 grains/m³\n');
    expect(pollenDayLine([], false)).toBe('- **Pollen peak:** 0 grains/m³ for all six species\n');
    expect(pollenDayLine([], true)).toBe('- **Pollen peak, rest of the day:** 0 grains/m³ for all six species\n');
  });
});

describe('pollenForecastNote', () => {
  const zero = (label: string, restOfDay = false): PollenDay => ({ label, restOfDay, peak: [] });
  const gap = (label: string): PollenDay => ({ label, restOfDay: false, peak: null });
  const pollen = (label: string): PollenDay => ({ label, restOfDay: false, peak: [{ label: 'Grass', shown: 4 }] });
  const all0 = (names: string, scope = 'these days and species'): string =>
    `*Pollen: the CAMS European model has 0 grains/m³ of alder, birch, grass, mugwort, olive and ragweed on ${names}. That is for ${scope}, not for the season or for other pollen.*`;

  it('names the days when every complete one is 0', () => {
    expect(pollenForecastNote([zero('Sunday, Dec 27')])).toBe(all0('Sunday, Dec 27', 'this day and these species'));
    expect(pollenForecastNote([zero('Sunday, Dec 27', true)]))
      .toBe(all0('Sunday, Dec 27 (rest of the day)', 'this day and these species'));
    expect(pollenForecastNote([zero('Sunday, Dec 27', true), zero('Monday, Dec 28')]))
      .toBe(all0('Sunday, Dec 27 (rest of the day) and Monday, Dec 28'));
    expect(pollenForecastNote([zero('Sunday, Dec 27'), zero('Monday, Dec 28'), zero('Tuesday, Dec 29')]))
      .toBe(all0('Sunday, Dec 27, Monday, Dec 28 and Tuesday, Dec 29'));
  });

  it('does not name a day that is not complete', () => {
    expect(pollenForecastNote([gap('Sunday, Dec 27'), zero('Monday, Dec 28'), zero('Tuesday, Dec 29'), gap('Wednesday, Dec 30')]))
      .toBe(all0('Monday, Dec 28 and Tuesday, Dec 29'));
  });

  it('explains the lines when at least one day has pollen', () => {
    expect(pollenForecastNote([zero('Sunday, Dec 27'), pollen('Monday, Dec 28'), gap('Tuesday, Dec 29')])).toBe(NOTE_WITH_PEAKS);
  });

  it('says that no day is complete', () => {
    expect(pollenForecastNote([gap('Sunday, Dec 27'), gap('Monday, Dec 28')])).toBe(NOTE_NOT_COMPLETE);
  });
});
