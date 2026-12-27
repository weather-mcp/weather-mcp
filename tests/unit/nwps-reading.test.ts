/**
 * `src/utils/nwpsReading.ts`: what a number of a US river gauge is, by the unit that NOAA sends, and which flood
 * levels it is compared with. Limits and expected values are literals (G160), and all levels differ (G13).
 */
import { describe, expect, it } from 'vitest';
import {
  deriveFloodLevel,
  firstQuantity,
  flowCfs,
  flowThresholdCfs,
  flowTrend,
  hasPlausibleValidTime,
  hasRealThreshold,
  isRealValue,
  isUnreadableValidTime,
  readingAge,
  readNwps,
  readSeriesPoint,
  type TimedValue
} from '../../src/utils/nwpsReading.js';
import type { FloodCategories, NWPSGauge } from '../../src/types/noaa.js';

type Flood = NonNullable<NWPSGauge['flood']>;

/** MCXI3's flow levels, and stage levels that a flow in kcfs would pass at once. */
const BOTH: FloodCategories = {
  action: { stage: 9, flow: 10000 },
  minor: { stage: 11, flow: 13000 },
  moderate: { stage: 14, flow: 17000 },
  major: { stage: 25, flow: 22000 }
};
const flood = (over: Partial<Flood> = {}): Flood => ({ stageUnits: 'ft', flowUnits: 'cfs', categories: BOTH, ...over });
const FLOW_ONLY: FloodCategories = {
  action: { stage: -9999, flow: 10000 },
  minor: { stage: -9999, flow: 13000 },
  moderate: { stage: -9999, flow: 17000 },
  major: { stage: -9999, flow: 22000 }
};
const STAGE_ONLY: FloodCategories = {
  action: { stage: 9, flow: -9999 },
  minor: { stage: 11, flow: -9999 },
  moderate: { stage: 14, flow: -9999 },
  major: { stage: 25, flow: -9999 }
};
const flowFirst = (kcfs: number | null, ft: number | null = null) => readNwps(kcfs, 'kcfs', ft, 'ft');
const stageFirst = (ft: number | null, kcfs: number | null = null) => readNwps(ft, 'ft', kcfs, 'kcfs');

describe('readNwps names a number by its unit', () => {
  it('reads both orders to the same names', () => {
    expect(readNwps(58.6, 'ft', 1.3, 'kcfs')).toEqual({ stageFt: 58.6, flowKcfs: 1.3, first: 'stage', unnamed: [] });
    expect(readNwps(1.3, 'kcfs', 58.6, 'ft')).toEqual({ stageFt: 58.6, flowKcfs: 1.3, first: 'flow', unnamed: [] });
  });

  it('reads cfs as a flow, and trims and folds the case', () => {
    expect(readNwps(1300, 'cfs', 58.6, ' FT ')).toEqual({ stageFt: 58.6, flowKcfs: 1.3, first: 'flow', unnamed: [] });
    expect(readNwps(1.3, ' KCFS ', 58.6, 'Ft')).toEqual({ stageFt: 58.6, flowKcfs: 1.3, first: 'flow', unnamed: [] });
  });

  it.each([['an empty text', ''], ['absent', undefined], ['null', null], ['a number', 3], ['an object', {}], ['metres', 'm']])(
    'gives a value no name when its unit is %s',
    (_label, unit) => {
      expect(readNwps(3.2, unit, 7.5, unit)).toEqual({ first: null, unnamed: [3.2, 7.5] });
      expect(readNwps(3.2, unit, 7.5, 'kcfs')).toEqual({ flowKcfs: 7.5, first: null, unnamed: [3.2] });
      expect(readNwps(3.2, 'ft', 7.5, unit)).toEqual({ stageFt: 3.2, first: 'stage', unnamed: [7.5] });
      expect(firstQuantity(unit)).toBeNull();
    }
  );

  it('names the first of two values with one unit, and leaves the second without a name', () => {
    expect(readNwps(3.2, 'ft', 7.5, 'ft')).toEqual({ stageFt: 3.2, first: 'stage', unnamed: [7.5] });
    expect(readNwps(3.2, 'kcfs', 7500, 'cfs')).toEqual({ flowKcfs: 3.2, first: 'flow', unnamed: [7500] });
  });

  it('drops a sentinel and keeps what NOAA sends first', () => {
    expect(readNwps(-999, 'kcfs', 58.6, 'ft')).toEqual({ stageFt: 58.6, first: 'flow', unnamed: [] });
    expect(readNwps(-9999, 'ft', null, '')).toEqual({ first: 'stage', unnamed: [] });
    expect(readNwps(-999, '', -999, '')).toEqual({ first: null, unnamed: [] });
  });

  it('reads a series point with the units of its series', () => {
    const point = { validTime: '2026-12-27T00:00:00Z', generatedTime: '', primary: 15.4, secondary: 6.1 };
    expect(readSeriesPoint(point, { primaryUnits: 'kcfs', secondaryUnits: 'ft' })).toEqual({ stageFt: 6.1, flowKcfs: 15.4, first: 'flow', unnamed: [] });
    expect(readSeriesPoint(point, {})).toEqual({ first: null, unnamed: [15.4, 6.1] });
  });
});

describe('the two guards moved from the handler', () => {
  it('keeps the sentinel limit at -900', () => {
    expect([-900, -900.1, -999, -9999].map(isRealValue)).toEqual([false, false, false, false]);
    expect([-899.9, -5, 0].map(isRealValue)).toEqual([true, true, true]);
  });

  it('refuses a year-0001 time, a word and nothing', () => {
    expect(['0001-01-01T00:00:00Z', 'soon', '', undefined].map(hasPlausibleValidTime)).toEqual([false, false, false, false]);
    expect(hasPlausibleValidTime('2026-12-27T00:00:00Z')).toBe(true);
  });
});

describe('real thresholds', () => {
  it('counts a stage of 0 or below, and a flow only above 0', () => {
    expect(hasRealThreshold({ action: { stage: 0, flow: 0 } }, 'stage')).toBe(true);
    expect(hasRealThreshold({ action: { stage: -2, flow: 0 } }, 'stage')).toBe(true);
    expect(hasRealThreshold({ action: { stage: 0, flow: 0 } }, 'flow')).toBe(false);
    expect(hasRealThreshold({ action: { stage: 0, flow: 1 } }, 'flow')).toBe(true);
  });

  it('reads -9999 in every level as none, and in one level as that one only', () => {
    expect(hasRealThreshold(FLOW_ONLY, 'stage')).toBe(false);
    expect(hasRealThreshold(STAGE_ONLY, 'flow')).toBe(false);
    expect(hasRealThreshold({ ...FLOW_ONLY, major: { stage: 25 } }, 'stage')).toBe(true);
    expect(hasRealThreshold(undefined, 'stage')).toBe(false);
  });

  it('gives a flow threshold in cfs, unrounded, and none without a readable unit', () => {
    const one = (flow: number, flowUnits?: string) => flowThresholdCfs({ flowUnits, categories: { minor: { flow } } }, 'minor');
    expect(one(13000, 'cfs')).toBe(13000);
    expect(one(13000.5, 'cfs')).toBe(13000.5);
    expect(one(1.1, 'kcfs')).toBe(1100);
    expect(one(13000)).toBeUndefined();
    expect(one(13000, 'ft')).toBeUndefined();
    expect(one(0, 'cfs')).toBeUndefined();
  });
});

describe('deriveFloodLevel on a flow-first reading', () => {
  it.each([
    [9.999, null],
    [10, 'action'],
    [12.999, 'action'],
    [13, 'minor'],
    [12.9996, 'minor'], // prints as 13000 cfs
    [12.9994, 'action'], // prints as 12999 cfs
    [17, 'moderate'],
    [22, 'major']
  ])('%d kcfs against 10,000 / 13,000 / 17,000 / 22,000 cfs is %s', (kcfs, level) => {
    expect(deriveFloodLevel(flowFirst(kcfs), flood())).toEqual({ comparedAs: 'flow', level });
  });

  it('compares with thresholds in kcfs', () => {
    const kcfs = flood({
      flowUnits: 'kcfs',
      categories: { action: { flow: 10 }, minor: { flow: 13 }, moderate: { flow: 17 }, major: { flow: 22 } }
    });
    expect(deriveFloodLevel(flowFirst(12.999), kcfs)).toEqual({ comparedAs: 'flow', level: 'action' });
    expect(deriveFloodLevel(flowFirst(13), kcfs)).toEqual({ comparedAs: 'flow', level: 'minor' });
  });

  it('prefers the flow, although the stage passes a higher level', () => {
    expect(deriveFloodLevel(flowFirst(13, 30), flood())).toEqual({ comparedAs: 'flow', level: 'minor' });
  });

  it('takes the stage when the point has no flow, or the gauge no usable flow level', () => {
    expect(deriveFloodLevel(flowFirst(-999, 14.2), flood())).toEqual({ comparedAs: 'stage', level: 'moderate' });
    expect(deriveFloodLevel(flowFirst(23, 11.3), flood({ categories: STAGE_ONLY }))).toEqual({ comparedAs: 'stage', level: 'minor' });
    expect(deriveFloodLevel(flowFirst(23, 11.3), flood({ flowUnits: undefined }))).toEqual({ comparedAs: 'stage', level: 'minor' });
  });

  it('needs a readable stage unit for that', () => {
    expect(deriveFloodLevel(flowFirst(-999, 14.2), flood({ stageUnits: undefined }))).toEqual({ comparedAs: null, level: null });
    expect(deriveFloodLevel(flowFirst(-999, 14.2), flood({ stageUnits: 'm' }))).toEqual({ comparedAs: null, level: null });
  });

  it('compares nothing when the first unit cannot be read, although a stage has a name', () => {
    expect(deriveFloodLevel(readNwps(30, undefined, 30, 'ft'), flood())).toEqual({ comparedAs: null, level: null });
  });

  it('never compares the flow with stages', () => {
    expect(deriveFloodLevel(flowFirst(23), flood({ categories: STAGE_ONLY }))).toEqual({ comparedAs: null, level: null });
    expect(deriveFloodLevel(flowFirst(23), flood({ flowUnits: undefined }))).toEqual({ comparedAs: null, level: null });
  });

  it('skips a level that is -9999 or 0', () => {
    const gaps = flood({ categories: { action: { flow: 10000 }, minor: { flow: 13000 }, moderate: { flow: -9999 }, major: { flow: 0 } } });
    expect(deriveFloodLevel(flowFirst(50), gaps)).toEqual({ comparedAs: 'flow', level: 'minor' });
    expect(deriveFloodLevel(flowFirst(1), gaps)).toEqual({ comparedAs: 'flow', level: null });
  });

  it('cannot compare with no real level at all', () => {
    const none: FloodCategories = { action: { stage: -9999, flow: -9999 }, minor: { stage: -9999, flow: 0 } };
    expect(deriveFloodLevel(flowFirst(50, 50), flood({ categories: none }))).toEqual({ comparedAs: null, level: null });
    expect(deriveFloodLevel(flowFirst(50, 50), undefined)).toEqual({ comparedAs: null, level: null });
  });
});

describe('deriveFloodLevel on a stage-first reading', () => {
  it.each([[8.994, null], [8.996, 'action'], [11, 'minor'], [14, 'moderate'], [25, 'major']])('%d ft is %s', (ft, level) => {
    expect(deriveFloodLevel(stageFirst(ft), flood())).toEqual({ comparedAs: 'stage', level });
  });

  it('keeps out the flow, however high, and does not look at the stage unit', () => {
    expect(deriveFloodLevel(stageFirst(4.2, 99), flood())).toEqual({ comparedAs: 'stage', level: null });
    expect(deriveFloodLevel(stageFirst(4.2, 99), flood({ categories: FLOW_ONLY }))).toEqual({ comparedAs: null, level: null });
    expect(deriveFloodLevel(stageFirst(-999, 99), flood())).toEqual({ comparedAs: null, level: null });
    expect(deriveFloodLevel(stageFirst(14), { categories: BOTH })).toEqual({ comparedAs: 'stage', level: 'moderate' });
  });

  it('gives no level to a reading whose first unit cannot be read', () => {
    expect(deriveFloodLevel(readNwps(30, undefined, 99, 'kcfs'), flood())).toEqual({ comparedAs: null, level: null });
  });
});

describe('flowTrend', () => {
  const end = Date.parse('2026-12-27T02:00:00Z');
  /** Readings by hours before the end. */
  const at = (...points: Array<[number, number]>): TimedValue[] => points.map(([hoursAgo, value]) => ({ time: end - hoursAgo * 3600_000, value }));

  it('gives the direction and a signed amount in cfs', () => {
    expect(flowTrend(at([6, 4.644], [3, 2], [0, 1.3]), 6)).toBe('↘ falling (-3344 cfs / 6h)');
    expect(flowTrend(at([6, 1.3], [0, 4.644]), 6)).toBe('↗ rising (+3344 cfs / 6h)');
  });

  it('is steady under 5 % of the earlier value, and not at 5 %', () => {
    expect(flowTrend(at([6, 10], [0, 10.49]), 6)).toBe('→ steady (+490 cfs / 6h)');
    expect(flowTrend(at([6, 10], [0, 10.51]), 6)).toBe('↗ rising (+510 cfs / 6h)');
    expect(flowTrend(at([6, 10], [0, 9.51]), 6)).toBe('→ steady (-490 cfs / 6h)');
    expect(flowTrend(at([6, 1.1], [0, 1.155]), 6)).toBe('↗ rising (+55 cfs / 6h)');
  });

  it('is steady under 1 cfs, and never prints -0', () => {
    expect(flowTrend(at([6, 0.003], [0, 0.0026]), 6)).toBe('→ steady (+0 cfs / 6h)');
    expect(flowTrend(at([6, 0.003], [0, 0.001]), 6)).toBe('↘ falling (-2 cfs / 6h)');
    expect(flowTrend(at([6, 2], [0, 2]), 6)).toBe('→ steady (+0 cfs / 6h)');
  });

  it('starts from 0', () => {
    expect(flowTrend(at([6, 0], [0, 0.4]), 6)).toBe('↗ rising (+400 cfs / 6h)');
    expect(flowTrend(at([6, 0], [0, 0]), 6)).toBe('→ steady (+0 cfs / 6h)');
  });

  it('takes the window, or the nearest earlier reading when the window is empty', () => {
    expect(flowTrend(at([0, 5], [12, 3], [7, 4], [5, 2]), 6)).toBe('↗ rising (+3000 cfs / 5h)');
    expect(flowTrend(at([12, 3], [0, 5]), 6)).toBe('↗ rising (+2000 cfs / 12h)');
  });

  it('needs two readings at two times', () => {
    expect(flowTrend([], 6)).toBeUndefined();
    expect(flowTrend(at([0, 5]), 6)).toBeUndefined();
    expect(flowTrend(at([0, 5], [0, 7]), 6)).toBeUndefined();
  });
});

describe('flowCfs', () => {
  it('is the whole number that a line prints', () => {
    expect([15.4, 12.9996, 0.0504].map(flowCfs)).toEqual([15400, 13000, 50]);
  });
});

describe('readingAge', () => {
  const now = Date.parse('2026-12-27T12:00:00Z');
  it.each([
    ['2026-12-27T06:00:00Z', null],
    ['2026-12-27T05:59:59Z', '6 hours'],
    ['2026-12-27T05:00:01Z', '6 hours'],
    ['2026-12-25T13:00:00Z', '47 hours'],
    ['2026-12-25T12:00:00Z', '2 days'],
    ['2026-12-05T11:00:00Z', '22 days'],
    ['2026-12-28T12:00:00Z', null],
    ['0001-02-30T00:00:00Z', null],
    ['soon', null],
    [undefined, null]
  ])('of %s is %s', (validTime, age) => {
    expect(readingAge(validTime, now)).toBe(age);
  });
});

describe('isUnreadableValidTime', () => {
  it('is true for a time that was sent and names no moment', () => {
    expect(['2026-02-30T01:30:00Z', '2026-12-27T01:30:00', '2026-12-27', 'soon', 2026].map(isUnreadableValidTime)).toEqual([true, true, true, true, true]);
  });

  it('is false for a moment, an absent time and the year-0001 placeholder', () => {
    expect(['2026-12-27T01:30:00Z', '', undefined, null, '0001-01-01T00:00:00Z', '0001-01-01T00:00:00'].map(isUnreadableValidTime)).toEqual([
      false, false, false, false, false, false
    ]);
  });
});
