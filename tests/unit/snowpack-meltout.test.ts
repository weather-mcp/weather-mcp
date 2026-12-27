/** The median date by which the snow at a SNOTEL site is gone (src/utils/snowpack.ts). */

import { describe, expect, it } from 'vitest';
import { formatSnowpackSection, parseSnotelData, type SnotelSiteData, type SnotelStation } from '../../src/utils/snowpack.js';
import { resolveUnitPreferences } from '../../src/utils/unitPreferences.js';

const imperial = resolveUnitPreferences({ units: 'imperial' });
const metric = resolveUnitPreferences({ units: 'metric' });
const TRIPLET = '415:CO:SNTL';
const SITE: SnotelStation = {
  triplet: TRIPLET, name: 'Copper Mountain', stateCode: 'CO', elevationFt: 10500, latitude: 39.48917, longitude: -106.17154,
};
const PEAK = { month: 4, day: 26, value: 17.4 };
const GONE = { month: 6, day: 3 };

const read = (timing: unknown, unit = 'in'): SnotelSiteData | undefined =>
  parseSnotelData(
    [{
      stationTriplet: TRIPLET,
      data: [{
        stationElement: { elementCode: 'WTEQ', storedUnitCode: unit },
        timingCentralTendencies: timing,
        values: [{ date: '2026-11-29', value: 1.2, median: 3.4 }],
      }],
    }],
    TRIPLET
  );
/** The lines between the site line and the two footers. */
const seasonLines = (timing: unknown, prefs = imperial): string[] =>
  formatSnowpackSection(SITE, 11.4, 274, read(timing) as SnotelSiteData, prefs).split('\n').slice(4, -2);

describe('median date the snow is gone', () => {
  it('stands after the peak on one line, the same in both units', () => {
    const timing = { medianPeak: PEAK, medianMeltout: GONE };
    expect(seasonLines(timing)).toEqual(['Median peak 17.4 in around Apr 26. Median date the snow is gone: around Jun 3.']);
    expect(seasonLines(timing, metric)).toEqual(['Median peak 442 mm around Apr 26. Median date the snow is gone: around Jun 3.']);
  });

  it('stands alone without a usable peak', () => {
    const alone = ['Median date the snow is gone: around Jun 3.'];
    expect(seasonLines({ medianMeltout: GONE })).toEqual(alone);
    expect(seasonLines({ medianPeak: { ...PEAK, day: 31 }, medianMeltout: GONE })).toEqual(alone);
    expect(seasonLines({ medianPeak: { ...PEAK, value: 1e308 }, medianMeltout: GONE }, metric)).toEqual(alone);
  });

  it('leaves no line with neither', () => {
    expect(seasonLines(undefined)).toEqual([]);
    expect(seasonLines({ medianPeak: null, medianMeltout: null })).toEqual([]);
  });

  it('takes 29 February', () => {
    expect(seasonLines({ medianPeak: PEAK, medianMeltout: { month: 2, day: 29 } })).toEqual([
      'Median peak 17.4 in around Apr 26. Median date the snow is gone: around Feb 29.',
    ]);
  });

  it.each<[string, unknown]>([
    ['31 February', { month: 2, day: 31 }],
    ['month 13', { month: 13, day: 3 }],
    ['month 0', { month: 0, day: 3 }],
    ['day 0', { month: 6, day: 0 }],
    ['half a day', { month: 6, day: 6.5 }],
    ['text for a day', { month: 6, day: '3' }],
    ['a null month', { month: null, day: 3 }],
    ['text', 'June'],
    ['null', null],
    ['absent', undefined],
  ])('%s gives no sentence, and the peak stays', (_name, medianMeltout) => {
    const timing = { medianPeak: PEAK, medianMeltout };
    expect(read(timing)?.medianMeltout).toBeUndefined();
    expect(seasonLines(timing)).toEqual(['Median peak 17.4 in around Apr 26.']);
  });

  it('reads neither date from a series in another unit', () => {
    const data = read({ medianPeak: PEAK, medianMeltout: GONE }, 'cm');
    expect(data?.unknownUnit).toBe(true);
    expect(data?.medianPeak).toBeUndefined();
    expect(data?.medianMeltout).toBeUndefined();
  });
});
