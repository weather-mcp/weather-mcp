/**
 * The NWS snow level over the wet part of a forecast period (src/utils/snowLevel.ts).
 * Expected numbers are literals, never the constants of the code (G160).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveUnitPreferences } from '../../src/utils/unitPreferences.js';
import { logger } from '../../src/utils/logger.js';
import { SNOW_LEVEL_MAX_ABOVE_POINT_M, SNOW_LEVEL_NOTE, snowLevelLine, wetSnowLevelRangesM } from '../../src/utils/snowLevel.js';

const IMPERIAL = resolveUnitPreferences({ units: 'imperial' });
const METRIC = resolveUnitPreferences({ units: 'metric' });

const T0 = Date.UTC(2026, 11, 27, 0);
const at = (hour: number): number => T0 + hour * 3_600_000;
const time = (hour: number, hours: number): string =>
  `${new Date(at(hour)).toISOString().slice(0, 19)}+00:00/PT${hours}H`;
const entry = (hour: number, hours: number, value: unknown): unknown => ({ validTime: time(hour, hours), value });
const levels = (...values: unknown[]) => ({ uom: 'wmoUnit:m', values });
const rain = (...values: unknown[]) => ({ uom: 'wmoUnit:mm', values });
const span = (from: number, to: number) => ({ fromMs: at(from), toMs: at(to) });

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('snowLevelLine', () => {
  it('shows the range beside the height of the point, by the distance unit', () => {
    const range = { lowM: 1463, highM: 1859 };
    expect(snowLevelLine(range, 1898, IMPERIAL)).toBe(
      '**Snow Level:** 4,800 to 6,100 ft above sea level (this point: 6,227 ft)'
    );
    expect(snowLevelLine(range, 1898, METRIC)).toBe(
      '**Snow Level:** 1,450 to 1,850 m above sea level (this point: 1,898 m)'
    );
    const mixed = resolveUnitPreferences({ units: 'metric', temperature_unit: 'F' });
    expect(snowLevelLine(range, 1898, mixed)).toBe(
      '**Snow Level:** 1,450 to 1,850 m above sea level (this point: 1,898 m)'
    );
  });

  it('gives one number when both ends show alike', () => {
    expect(snowLevelLine({ lowM: 701, highM: 701 }, 1487, IMPERIAL)).toBe(
      '**Snow Level:** 2,300 ft above sea level (this point: 4,879 ft)'
    );
    expect(snowLevelLine({ lowM: 695, highM: 710 }, 1487, IMPERIAL)).toBe(
      '**Snow Level:** 2,300 ft above sea level (this point: 4,879 ft)'
    );
  });

  it('shows sea level as 0, never -0, and a level below it with its sign', () => {
    expect(snowLevelLine({ lowM: 0, highM: 91 }, 40, IMPERIAL)).toBe(
      '**Snow Level:** 0 to 300 ft above sea level (this point: 131 ft)'
    );
    expect(snowLevelLine({ lowM: -10, highM: -10 }, 40, IMPERIAL)).toContain('**Snow Level:** 0 ft above');
    expect(snowLevelLine({ lowM: -10, highM: -10 }, 40, METRIC)).toContain('**Snow Level:** 0 m above');
    expect(snowLevelLine({ lowM: 0, highM: 91 }, -0.1, METRIC)).toContain('(this point: 0 m)');
    expect(snowLevelLine({ lowM: -100, highM: 91 }, -80, METRIC)).toBe(
      '**Snow Level:** -100 to 100 m above sea level (this point: -80 m)'
    );
  });

  it('is empty in plain rain: the lowest level more than 1,000 m above the point', () => {
    expect(SNOW_LEVEL_MAX_ABOVE_POINT_M).toBe(1000);
    expect(snowLevelLine({ lowM: 1100, highM: 4000 }, 100, METRIC)).toContain('1,100 to 4,000 m');
    expect(snowLevelLine({ lowM: 1101, highM: 4000 }, 100, METRIC)).toBe('');
  });

  it('is empty without a range or without the height of the point', () => {
    expect(snowLevelLine(null, 100, METRIC)).toBe('');
    expect(snowLevelLine(undefined, 100, METRIC)).toBe('');
    for (const point of [null, undefined, NaN]) {
      expect(snowLevelLine({ lowM: 500, highM: 900 }, point, METRIC)).toBe('');
    }
  });

  it('has the note letter by letter', () => {
    expect(SNOW_LEVEL_NOTE).toBe(
      '*Snow level is the lowest height at which NWS expects the precipitation to be snow; rain and snow can mix near it. A range is how the level changes while it is wet, not a band where it snows. The forecast text of each period says what to expect at this point. A period with no snow level line can still have snow.*'
    );
  });
});

describe('wetSnowLevelRangesM: only the wet part counts', () => {
  it('leaves out the level of the dry hours', () => {
    const level = levels(entry(0, 3, 2400), entry(3, 6, 1500), entry(9, 3, 2300));
    const precip = rain(entry(0, 3, 0), entry(3, 6, 4), entry(9, 3, 0));
    expect(wetSnowLevelRangesM(level, precip, [span(0, 12)])).toEqual([{ lowM: 1500, highM: 1500 }]);
  });

  it('reads level intervals of different lengths under one wet interval, in any order', () => {
    const level = levels(entry(4, 6, 1700), entry(0, 1, 1600), entry(1, 3, 1500));
    expect(wetSnowLevelRangesM(level, rain(entry(0, 10, 4)), [span(0, 10)])).toEqual([{ lowM: 1500, highM: 1700 }]);
  });

  it('cuts at both edges of the window, and an interval that only touches is not used', () => {
    // Wet from 2 before the window to 2 after it; the levels at hours -2 to 0 and 12 to 14 are outside.
    const level = levels(entry(-6, 6, 100), entry(0, 4, 1600), entry(4, 8, 1500), entry(12, 6, 3000));
    const precip = rain(entry(-2, 6, 3), entry(4, 10, 3));
    expect(wetSnowLevelRangesM(level, precip, [span(0, 12)])).toEqual([{ lowM: 1500, highM: 1600 }]);
    // A level interval that crosses each edge does count.
    const crossing = levels(entry(-3, 6, 1200), entry(3, 12, 1900));
    expect(wetSnowLevelRangesM(crossing, precip, [span(0, 12)])).toEqual([{ lowM: 1200, highM: 1900 }]);
  });

  it('counts two wet pieces and not the dry one between them', () => {
    const level = levels(entry(0, 2, 1400), entry(2, 2, 800), entry(4, 2, 1700));
    const precip = rain(entry(0, 2, 1), entry(2, 2, 0), entry(4, 2, 1));
    expect(wetSnowLevelRangesM(level, precip, [span(0, 6)])).toEqual([{ lowM: 1400, highM: 1700 }]);
  });

  it('reads only what is ahead of the start of the window, and keeps the place of each window', () => {
    const level = levels(entry(0, 3, 900), entry(3, 3, 1500), entry(6, 6, 1800));
    const precip = rain(entry(0, 6, 2), entry(6, 6, 0));
    expect(
      wetSnowLevelRangesM(level, precip, [null, span(4, 12), span(6, 12), span(5, 5), span(6, 2), span(0, 6)])
    ).toEqual([null, { lowM: 1500, highM: 1500 }, null, null, null, { lowM: 900, highM: 1500 }]);
  });
});

describe('wetSnowLevelRangesM: everything or nothing', () => {
  // Window A is hours 0 to 6 and holds the fault; window B is hours 6 to 12 and keeps its value.
  const precip = rain(entry(0, 6, 2), entry(6, 6, 2));
  const good = entry(6, 6, 1500);
  const windows = [span(0, 6), span(6, 12)];

  it.each<[string, unknown[]]>([
    ['a gap at the start', [entry(1, 5, 1200)]],
    ['a gap in the middle', [entry(0, 2, 1200), entry(3, 3, 1300)]],
    ['a gap at the end', [entry(0, 5, 1200)]],
    ['an overlap', [entry(0, 4, 1200), entry(3, 3, 1300)]],
    ['two entries for the same hours', [entry(0, 6, 1200), entry(0, 6, 1300)]],
    ['null', [entry(0, 6, null)]],
    ['a null beside a value', [entry(0, 3, 1200), entry(3, 3, null)]],
    ['NaN', [entry(0, 6, NaN)]],
    ['text', [entry(0, 6, '1200')]],
    ['an entry that is null', [entry(0, 3, 1200), null]],
    ['an entry that is text', [entry(0, 3, 1200), 'x']],
    ['an unreadable time', [entry(0, 3, 1200), { validTime: 'soon/PT3H', value: 1300 }]],
    ['too low', [entry(0, 6, -101)]],
    ['too high', [entry(0, 6, 9001)]],
  ])('%s refuses its own window only', (_name, faulty) => {
    expect(wetSnowLevelRangesM(levels(...faulty, good), precip, windows)).toEqual([null, { lowM: 1500, highM: 1500 }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('takes the two limits themselves', () => {
    const level = levels(entry(0, 3, -100), entry(3, 3, 9000), good);
    expect(wetSnowLevelRangesM(level, precip, windows)).toEqual([
      { lowM: -100, highM: 9000 },
      { lowM: 1500, highM: 1500 },
    ]);
  });

  it('does not mind a fault in dry hours', () => {
    const level = levels(entry(0, 3, 1200), entry(3, 1, null), entry(5, 1, 9001), good);
    const dryAfter = rain(entry(0, 3, 2), entry(3, 3, 0), entry(6, 6, 2));
    expect(wetSnowLevelRangesM(level, dryAfter, windows)).toEqual([
      { lowM: 1200, highM: 1200 },
      { lowM: 1500, highM: 1500 },
    ]);
  });

  it('refuses an impossible date in either series, and a good window beside it stays', () => {
    // Date.parse reads 31 November as 1 December.
    const november = Date.UTC(2026, 10, 30, 12);
    const day = (hour: number) => new Date(november + hour * 3_600_000).toISOString().slice(0, 19);
    const e = (hour: number, value: number) => ({ validTime: `${day(hour)}+00:00/PT12H`, value });
    const rolled = (value: number) => ({ validTime: '2026-11-31T00:00:00+00:00/PT12H', value });
    const w = [0, 12].map(hour => ({ fromMs: november + hour * 3_600_000, toMs: november + (hour + 12) * 3_600_000 }));
    const goodOnly = [{ lowM: 1500, highM: 1500 }, null];
    expect(wetSnowLevelRangesM(levels(e(0, 1500), rolled(900)), rain(e(0, 2), e(12, 2)), w)).toEqual(goodOnly);
    expect(wetSnowLevelRangesM(levels(e(0, 1500), e(12, 900)), rain(e(0, 2), rolled(2)), w)).toEqual(goodOnly);
    // Beside a wet piece with a real date: the range must not come from the rest.
    const half = { validTime: '2026-12-01T12:00:00+00:00/PT12H', value: 3 };
    expect(
      wetSnowLevelRangesM(
        levels(e(0, 1500), e(12, 900), e(24, 1100)),
        rain(e(0, 2), rolled(2), half),
        [w[0]!, { fromMs: w[1]!.fromMs, toMs: w[1]!.toMs + 12 * 3_600_000 }]
      )
    ).toEqual(goodOnly);
  });
});

describe('wetSnowLevelRangesM: the whole series', () => {
  const precip = rain(entry(0, 6, 2), entry(6, 6, 2), entry(12, 6, 2));
  const three = [span(0, 6), span(6, 12), span(12, 18)];
  const many = (count: number) => [
    entry(0, 6, 1200), entry(6, 6, 1300), entry(12, 6, 1400),
    ...Array.from({ length: count - 3 }, (_, i) => entry(18 + i, 1, 2000)),
  ];

  it('reads 500 entries and not 501, with one warn for three windows', () => {
    expect(wetSnowLevelRangesM(levels(...many(500)), precip, three)).toEqual([
      { lowM: 1200, highM: 1200 }, { lowM: 1300, highM: 1300 }, { lowM: 1400, highM: 1400 },
    ]);
    expect(warn).not.toHaveBeenCalled();
    expect(wetSnowLevelRangesM(levels(...many(501)), precip, three)).toEqual([null, null, null]);
    expect(warn.mock.calls).toEqual([
      ['Gridpoint series exceeds max entries', { length: 501, maxEntries: 500, securityEvent: true }],
    ]);
  });

  it.each<[unknown, string | null]>([
    ['wmoUnit:ft', 'wmoUnit:ft'],
    ['wmoUnit:mm', 'wmoUnit:mm'],
    [undefined, null],
    [7, null],
  ])('refuses the unit %s with one warn for three windows', (uom, logged) => {
    expect(wetSnowLevelRangesM({ uom, values: many(3) }, precip, three)).toEqual([null, null, null]);
    expect(warn.mock.calls).toEqual([['Unrecognised gridpoint unit; line omitted', { field: 'snowLevel', uom: logged }]]);
  });

  it('reads and logs nothing without a window', () => {
    expect(wetSnowLevelRangesM({ uom: 'wmoUnit:ft', values: many(3) }, precip, [null, span(3, 3)])).toEqual([null, null]);
    expect(wetSnowLevelRangesM({ uom: 'wmoUnit:ft', values: many(3) }, precip, [])).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('counts a 0 in a series that varies, and takes a series of zeros for a fill', () => {
    const varying = levels(entry(0, 6, 0), entry(6, 6, 90), entry(12, 6, 0));
    expect(wetSnowLevelRangesM(varying, precip, [span(0, 12), span(12, 18)])).toEqual([
      { lowM: 0, highM: 90 }, { lowM: 0, highM: 0 },
    ]);
    const zeros = [entry(0, 6, 0), entry(6, 6, 0), entry(12, 6, 0)];
    expect(wetSnowLevelRangesM(levels(...zeros), precip, three)).toEqual([null, null, null]);
    expect(wetSnowLevelRangesM(levels(...zeros, entry(18, 6, null)), precip, three)).toEqual([null, null, null]);
  });

  it('takes a fill for a fill beside a damaged entry, and a 0 for a height beside a good one', () => {
    const wet = rain(entry(0, 6, 2));
    const beside = (other: unknown) => wetSnowLevelRangesM(levels(entry(0, 6, 0), other), wet, [span(0, 6)]);
    expect(beside({ validTime: 'soon/PT6H', value: 900 })).toEqual([null]);
    expect(beside({ validTime: '2026-11-31T00:00:00+00:00/PT6H', value: 900 })).toEqual([null]);
    expect(beside(entry(6, 6, 9001))).toEqual([null]);
    expect(beside(entry(6, 6, -101))).toEqual([null]);
    expect(beside(entry(6, 6, 900))).toEqual([{ lowM: 0, highM: 0 }]);
    // The limits themselves are good
    expect(beside(entry(6, 6, 9000))).toEqual([{ lowM: 0, highM: 0 }]);
    expect(beside(entry(6, 6, -100))).toEqual([{ lowM: 0, highM: 0 }]);
  });

  it('is silent for an absent, empty or damaged series', () => {
    for (const series of [undefined, null, {}, { values: [] }, { uom: 'wmoUnit:ft', values: [] }, { values: {} }]) {
      expect(wetSnowLevelRangesM(series, precip, three)).toEqual([null, null, null]);
    }
    expect(wetSnowLevelRangesM(levels(...many(3)), undefined, three)).toEqual([null, null, null]);
    expect(warn).not.toHaveBeenCalled();
  });
});
