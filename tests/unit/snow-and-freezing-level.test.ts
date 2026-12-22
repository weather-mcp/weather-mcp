import { DateTime, Settings } from 'luxon';
import { afterEach, describe, expect, it } from 'vitest';
import { IMPERIAL_PREFERENCES as US, METRIC_PREFERENCES as SI } from '../../src/config/units.js';
import type { UnitPreferences } from '../../src/config/units.js';
import {
  formatSnowDepthRange,
  groupHoursByDay,
  FREEZING_LEVEL_MAX_ABOVE_GROUND_M,
  metresPerUnit,
  PERMANENT_ICE_DEPTH_M,
  renderSnowAndFreezingLevelByDay,
} from '../../src/utils/snowAndFreezingLevel.js';

type Values = (number | null)[];
/** Lowest and highest of a day (the hours climb from one to the other), or null for a day of nulls. */
type Range = [number, number] | null;

interface Day {
  snow?: Range;
  level?: Range;
  snowLine?: Range;
}

const HEADER = '**Snow and freezing level by day:**\n';
const NOTE =
  '\n*Values of the forecast model for its grid cell. Snow depth and freezing level change fast with height. ' +
  'A day or a part with no line has no usable value here or is outside the limits this server sets, ' +
  'so a missing line does not mean no snow.*\n\n';

const FT = 3.28084;

function ramp(range: Range | undefined, scale: number): Values {
  return Array.from({ length: 24 }, (_, h) =>
    range ? Number(((range[0] + ((range[1] - range[0]) * h) / 23) * scale).toFixed(3)) : null
  );
}

/** Days from Thursday 2026-12-24, 24 hours each. Values are metres, sent as `unit`. */
function hours(days: Day[], unit: 'm' | 'ft' = 'm') {
  const scale = unit === 'ft' ? FT : 1;
  return {
    time: days.flatMap((_, d) =>
      Array.from({ length: 24 }, (_unused, h) => `2026-12-${24 + d}T${String(h).padStart(2, '0')}:00`)
    ),
    snow_depth: days.flatMap((day) => ramp(day.snow, scale)),
    freezing_level_height: days.flatMap((day) => ramp(day.level, scale)),
    snowfall_height: days.flatMap((day) => ramp(day.snowLine, scale)),
  };
}

function unitsOf(unit: string) {
  return { snow_depth: unit, freezing_level_height: unit, snowfall_height: unit };
}

/** The lines without the frame, which one test below pins whole. */
function linesOf(block: string): string[] {
  if (block === '') return [];
  expect(block.startsWith(HEADER)).toBe(true);
  expect(block.endsWith(NOTE)).toBe(true);
  return block.slice(HEADER.length, -NOTE.length).trimEnd().split('\n');
}

function render(days: Day[], ground: number | null | undefined, prefs: UnitPreferences, start = 0): string[] {
  const unit = prefs.precipitation === 'mm' ? 'm' : 'ft';
  return linesOf(renderSnowAndFreezingLevelByDay(hours(days, unit), unitsOf(unit), ground, start, prefs));
}

const THU = '- **Thursday, December 24:** ';
const FRI = '- **Friday, December 25:** ';

it('the two limits', () => {
  expect(PERMANENT_ICE_DEPTH_M).toBe(10);
  expect(FREEZING_LEVEL_MAX_ABOVE_GROUND_M).toBe(3000);
});

describe('metresPerUnit', () => {
  it.each([
    ['m', 1],
    ['ft', 0.3048],
    ['cm', undefined],
    ['M', undefined],
    ['', undefined],
    [undefined, undefined],
  ])('%s -> %s', (unit, expected) => {
    expect(metresPerUnit(unit)).toBe(expected);
  });
});

describe('formatSnowDepthRange', () => {
  it.each([
    [0.4, 1.14, '16 to 45 in', '40 to 114 cm'],
    [0.96, 0.96, '38 in', '96 cm'],
    [1.081, 1.084, '43 in', '108 cm'],
    [0.01, 0.08, 'less than 1 to 3 in', '1 to 8 cm'],
    [0.02, 0.02, 'less than 1 in', '2 cm'],
    [0.02, 0.08, 'less than 1 to 3 in', '2 to 8 cm'],
    [0.02, 0.03, 'up to 1 in', '2 to 3 cm'],
    [0.004, 0.01, 'less than 1 in', 'up to 1 cm'],
    [0, 0.08, '0 to 3 in', '0 to 8 cm'],
    [0, 0.004, 'less than 1 in', 'less than 1 cm'],
    [0.002, 0.004, 'less than 1 in', 'less than 1 cm'],
    [0, 0, undefined, undefined],
    [9.98, 9.99, '393 in', '998 to 999 cm'],
    [9.5, 10, undefined, undefined],
    [20.38, 20.38, undefined, undefined],
  ])('%s to %s m', (low, high, inches, centimetres) => {
    expect(formatSnowDepthRange(low, high, US)).toBe(inches);
    expect(formatSnowDepthRange(low, high, SI)).toBe(centimetres);
  });

  it('takes 10 m sent in feet as 10 m', () => {
    expect(formatSnowDepthRange(1, 32.808 * 0.3048, US)).toBeUndefined();
  });
});

describe('groupHoursByDay', () => {
  it('groups by the date text from the start index, and skips an entry that is no time', () => {
    const time = ['2026-12-24T22:00', '2026-12-24T23:00', null, '2026-12-25T00:00', '2026-12-25T01:00'];
    expect([...groupHoursByDay(time as string[], 1)]).toEqual([
      ['2026-12-24', [1]],
      ['2026-12-25', [3, 4]],
    ]);
  });

  it('keeps both hours of a repeated clock hour', () => {
    const time = ['2026-10-25T01:00', '2026-10-25T02:00', '2026-10-25T02:00', '2026-10-25T03:00'];
    expect(groupHoursByDay(time, 0).get('2026-10-25')).toEqual([0, 1, 2, 3]);
  });
});

describe('renderSnowAndFreezingLevelByDay: the nine places', () => {
  const zermatt: Day[] = [
    { snow: [0.4, 1.14], level: [1180, 2350], snowLine: [1180, 2250] },
    { snow: [1.09, 1.12], level: [2260, 3380], snowLine: [2160, 3280] },
    { snow: [1.0, 1.08], level: [2500, 3780] },
  ];

  it.each<[string, Day[], number, string[], string[]]>([
    [
      'Zermatt', zermatt, 1608,
      [
        `${THU}snow on the ground 16 to 45 in · freezing level from the ground to 7,700 ft above sea level, any precipitation falls as snow above 7,400 ft, at times down to the ground`,
        `${FRI}snow on the ground 43 to 44 in · freezing level 7,400 to 11,100 ft above sea level, any precipitation falls as snow above 7,100 to 10,800 ft`,
        '- **Saturday, December 26:** snow on the ground 39 to 43 in · freezing level 8,200 to 12,400 ft above sea level',
      ],
      [
        `${THU}snow on the ground 40 to 114 cm · freezing level from the ground to 2,350 m above sea level, any precipitation falls as snow above 2,250 m, at times down to the ground`,
        `${FRI}snow on the ground 109 to 112 cm · freezing level 2,250 to 3,400 m above sea level, any precipitation falls as snow above 2,150 to 3,300 m`,
        '- **Saturday, December 26:** snow on the ground 100 to 108 cm · freezing level 2,500 to 3,800 m above sea level',
      ],
    ],
    [
      'Sapporo', [{ snow: [0.24, 0.38], level: [-1010, 790] }, { snow: [0.3, 0.3], level: [-1010, -200] }], 26,
      [
        `${THU}snow on the ground 9 to 15 in · freezing level from the ground to 2,600 ft above sea level`,
        `${FRI}snow on the ground 12 in · freezing level at or below the ground all day`,
      ],
      [
        `${THU}snow on the ground 24 to 38 cm · freezing level from the ground to 800 m above sea level`,
        `${FRI}snow on the ground 30 cm · freezing level at or below the ground all day`,
      ],
    ],
    [
      'Reykjavik',
      [
        { snow: [0.01, 0.08], level: [-150, 960], snowLine: [-320, 730] },
        { snow: [0.01, 0.01], level: [300, 600], snowLine: [-320, -10] },
      ],
      0,
      [
        `${THU}snow on the ground less than 1 to 3 in · freezing level from the ground to 3,100 ft above sea level, any precipitation falls as snow above 2,400 ft, at times down to the ground`,
        `${FRI}snow on the ground less than 1 in · freezing level 1,000 to 2,000 ft above sea level, any precipitation falls as snow down to the ground`,
      ],
      [
        `${THU}snow on the ground 1 to 8 cm · freezing level from the ground to 950 m above sea level, any precipitation falls as snow above 750 m, at times down to the ground`,
        `${FRI}snow on the ground 1 cm · freezing level 300 to 600 m above sea level, any precipitation falls as snow down to the ground`,
      ],
    ],
    [
      'Summit', [{ snow: [20.38, 20.38], level: [-410, 610] }], 3205,
      [`${THU}freezing level at or below the ground all day`],
      [`${THU}freezing level at or below the ground all day`],
    ],
    ['Oslo', [{ snow: [0, 0] }], 10, [], []],
    ['Tromso', [{ snow: [0.04, 0.12] }], 10,
      [`${THU}snow on the ground 2 to 5 in`], [`${THU}snow on the ground 4 to 12 cm`]],
    ['Singapore', [{ snow: [0, 0], level: [5000, 5850] }], 10, [], []],
    ['Atlantic', [{ snow: [0, 0], level: [1490, 3960] }], 0,
      [`${THU}freezing level 4,900 to 13,000 ft above sea level`],
      [`${THU}freezing level 1,500 to 3,950 m above sea level`]],
    // Quito's ground is high, so its level is inside the 3,000 m limit.
    ['Quito', [{ snow: [0, 0], level: [5000, 5850] }], 2903,
      [`${THU}freezing level 16,400 to 19,200 ft above sea level`],
      [`${THU}freezing level 5,000 to 5,850 m above sea level`]],
  ])('%s', (_place, days, ground, imperial, metric) => {
    expect(render(days, ground, US)).toEqual(imperial);
    expect(render(days, ground, SI)).toEqual(metric);
  });
});

describe('renderSnowAndFreezingLevelByDay: rules', () => {
  const originalZone = process.env.TZ;
  afterEach(() => {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
    Settings.resetCaches();
  });

  it('prints the whole block, with the note as its own paragraph', () => {
    const block = renderSnowAndFreezingLevelByDay(hours([{ snow: [0.3, 0.3] }]), unitsOf('m'), 26, 0, SI);
    expect(block).toBe(
      '**Snow and freezing level by day:**\n' +
        '- **Thursday, December 24:** snow on the ground 30 cm\n' +
        '\n' +
        '*Values of the forecast model for its grid cell. Snow depth and freezing level change fast with height. ' +
        'A day or a part with no line has no usable value here or is outside the limits this server sets, ' +
        'so a missing line does not mean no snow.*\n\n'
    );
  });

  it.each([
    ['Pacific/Kiritimati', 24],
    ['Pacific/Pago_Pago', 23],
    ['UTC', 24],
  ])('keeps the date with the process in %s', (zone, hostDay) => {
    process.env.TZ = zone;
    // Luxon keeps the first host zone it saw. The next line proves that the switch took effect.
    Settings.resetCaches();
    expect(DateTime.fromJSDate(new Date('2026-12-24T00:00:00Z')).day).toBe(hostDay);
    expect(render([{ snow: [0.3, 0.3] }], 26, SI)).toEqual([`${THU}snow on the ground 30 cm`]);
  });

  it('counts today from the first shown row', () => {
    const day: Day = { snow: [0, 0.23], level: [0, 2300] };
    expect(render([day], 0, SI, 12)).toEqual([
      `${THU}snow on the ground 12 to 23 cm · freezing level 1,200 to 2,300 m above sea level`,
    ]);
  });

  it('says "rest of the day" for a cut day only', () => {
    const cold: Day = { level: [-500, -100] };
    expect(render([cold, cold], 0, SI, 12)).toEqual([
      `${THU}freezing level at or below the ground for the rest of the day`,
      `${FRI}freezing level at or below the ground all day`,
    ]);
    expect(render([cold, cold], 0, SI, 24)).toEqual([`${FRI}freezing level at or below the ground all day`]);
  });

  it('makes no "all day" claim when an hour is missing', () => {
    const data = hours([{ level: [-500, -100] }]);
    data.freezing_level_height[5] = null;
    expect(linesOf(renderSnowAndFreezingLevelByDay(data, unitsOf('m'), 0, 0, SI))).toEqual([
      `${THU}freezing level at or below the ground`,
    ]);
  });

  it.each<[string, number, (hour: number) => boolean]>([
    ['one hour of a whole day', 0, (hour) => hour === 5],
    ['one hour after the start of a cut day', 12, (hour) => hour === 20],
    ['the last hours of the day', 0, (hour) => hour > 20],
  ])('makes no "all day" claim when the list itself lacks %s', (_name, start, gone) => {
    const data = hours([{ level: [-500, -100] }]);
    const cut = <T>(list: T[]): T[] => list.filter((_, hour) => !gone(hour));
    const short = {
      time: cut(data.time),
      snow_depth: cut(data.snow_depth),
      freezing_level_height: cut(data.freezing_level_height),
      snowfall_height: cut(data.snowfall_height),
    };
    expect(linesOf(renderSnowAndFreezingLevelByDay(short, unitsOf('m'), 0, start, SI))).toEqual([
      `${THU}freezing level at or below the ground`,
    ]);
  });

  it.each<[string, Range, number, string[]]>([
    ['at the 3,000 m limit', [3100, 4000], 100, [`${THU}freezing level 3,100 to 4,000 m above sea level`]],
    ['1 m over the limit', [3101, 4000], 100, []],
    ['shows as the ground', [1610, 1620], 1608, [`${THU}freezing level at or below the ground all day`]],
    ['one step above the ground', [1630, 1640], 1608, [`${THU}freezing level 1,650 m above sea level`]],
  ])('freezing level %s', (_name, level, ground, expected) => {
    expect(render([{ level }], ground, SI)).toEqual(expected);
  });

  it('meets the 3,000 m limit in feet too', () => {
    expect(render([{ level: [3100, 4000] }], 100, US)).toEqual([
      `${THU}freezing level 10,200 to 13,100 ft above sea level`,
    ]);
    expect(render([{ level: [3101, 4000] }], 100, US)).toEqual([]);
  });

  it('skips nulls and non-finite values, and survives short series', () => {
    const data = hours([{ snow: [0.3, 0.3], level: [500, 500] }, { snow: [0.4, 0.4] }]);
    data.snow_depth[0] = null;
    data.snow_depth[1] = Number.NaN;
    data.snow_depth[2] = Number.POSITIVE_INFINITY;
    data.snow_depth.length = 20;
    data.freezing_level_height.length = 3;
    expect(linesOf(renderSnowAndFreezingLevelByDay(data, unitsOf('m'), 0, 0, SI))).toEqual([
      `${THU}snow on the ground 30 cm · freezing level 500 m above sea level`,
    ]);
  });

  it('gives no snow line for half a day of snowfall height', () => {
    const data = hours([{ level: [1000, 1500], snowLine: [700, 1200] }]);
    data.snowfall_height.fill(null, 12);
    expect(linesOf(renderSnowAndFreezingLevelByDay(data, unitsOf('m'), 0, 0, SI))).toEqual([
      `${THU}freezing level 1,000 to 1,500 m above sea level`,
    ]);
  });

  it('compares the snow line only where the freezing level has a value', () => {
    const data = hours([{ level: [1000, 1000], snowLine: [700, 700] }]);
    data.freezing_level_height[23] = null;
    data.snowfall_height[23] = 100;
    expect(linesOf(renderSnowAndFreezingLevelByDay(data, unitsOf('m'), 0, 0, SI))).toEqual([
      `${THU}freezing level 1,000 m above sea level, any precipitation falls as snow above 700 m`,
    ]);
  });

  it('leaves out a snow line that prints the same as the freezing level', () => {
    expect(render([{ level: [1000, 1500], snowLine: [990, 1490] }], 0, SI)).toEqual([
      `${THU}freezing level 1,000 to 1,500 m above sea level`,
    ]);
  });

  it('drops only the part whose unit is unknown', () => {
    const data = hours([{ snow: [0.3, 0.3], level: [1000, 1500], snowLine: [700, 1200] }]);
    const lines = (units: object) => linesOf(renderSnowAndFreezingLevelByDay(data, units, 0, 0, SI));
    expect(lines({ ...unitsOf('m'), snow_depth: 'cm' })).toEqual([
      `${THU}freezing level 1,000 to 1,500 m above sea level, any precipitation falls as snow above 700 to 1,200 m`,
    ]);
    expect(lines({ ...unitsOf('m'), freezing_level_height: 'km' })).toEqual([`${THU}snow on the ground 30 cm`]);
    expect(lines({ ...unitsOf('m'), snowfall_height: undefined })).toEqual([
      `${THU}snow on the ground 30 cm · freezing level 1,000 to 1,500 m above sea level`,
    ]);
    expect(renderSnowAndFreezingLevelByDay(data, undefined, 0, 0, SI)).toBe('');
  });

  it('follows the precipitation unit for depth and the distance unit for height', () => {
    const data = hours([{ snow: [0.3, 0.3], level: [1000, 1500] }]);
    const mixed: UnitPreferences = { ...SI, distance: 'mi' };
    expect(linesOf(renderSnowAndFreezingLevelByDay(data, unitsOf('m'), 0, 0, mixed))).toEqual([
      `${THU}snow on the ground 30 cm · freezing level 3,300 to 4,900 ft above sea level`,
    ]);
  });

  it.each([undefined, null, Number.NaN])('keeps only the snow part with a ground of %s', (ground) => {
    expect(render([{ snow: [0.3, 0.3], level: [500, 900] }], ground, SI)).toEqual([`${THU}snow on the ground 30 cm`]);
  });

  it('prints nothing without hours', () => {
    expect(renderSnowAndFreezingLevelByDay(undefined, unitsOf('m'), 0, 0, SI)).toBe('');
    expect(renderSnowAndFreezingLevelByDay({ snow_depth: [1] }, unitsOf('m'), 0, 0, SI)).toBe('');
    expect(render([{ snow: [0.3, 0.3] }], 0, SI, 24)).toEqual([]);
  });
});
