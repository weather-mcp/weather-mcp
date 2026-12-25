import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  GRIDPOINT_MAX_ENTRIES,
  parseValidTime,
  valueAt,
  maxOverlapping,
  accumulationInWindow,
  accumulationInWindowMm,
  percentChanceOverlapping,
  lightningLevelsOverlapping
} from '../../src/utils/gridpointSeries.js';
import { isAllZero } from '../../src/utils/gridpointSeries.js';
import { logger } from '../../src/utils/logger.js';

const START = '2026-11-14T12:00:00+00:00';
const START_MS = Date.parse(START);
const H = 3_600_000;
const D = 24 * H;

const iso = (ms: number): string => new Date(ms).toISOString().replace('.000Z', '+00:00');
const entry = (startMs: number, dur: string, value: unknown) => ({ validTime: `${iso(startMs)}/${dur}`, value });

describe('parseValidTime', () => {
  it.each([
    ['PT1H', H],
    ['PT2H', 2 * H],
    ['PT5H', 5 * H],
    ['PT19H', 19 * H],
    ['P1D', D],
    ['P5D', 5 * D],
    ['P1DT6H', D + 6 * H],
    ['P2DT21H', 2 * D + 21 * H],
    ['P7DT18H', 7 * D + 18 * H],
    ['P8DT6H', 8 * D + 6 * H],
    ['PT30M', 30 * 60_000]
  ])('parses %s with an exact end', (dur, ms) => {
    expect(parseValidTime(`${START}/${dur}`)).toEqual({ startMs: START_MS, endMs: START_MS + ms });
  });

  it('accepts a Z start', () => {
    expect(parseValidTime('2026-11-14T12:00:00Z/PT1H')).toEqual({ startMs: START_MS, endMs: START_MS + H });
  });

  it.each([
    ['no slash', START],
    ['three parts', `${START}/PT1H/PT1H`],
    ['empty string', ''],
    ['unparseable start', 'nonsense+00:00/PT1H'],
    ['naive start', '2026-11-14T12:00:00/PT1H'],
    ['P', `${START}/P`],
    ['PT', `${START}/PT`],
    ['P1DT', `${START}/P1DT`],
    ['week', `${START}/P1W`],
    ['month as P1M', `${START}/P1M`],
    ['seconds', `${START}/PT1S`],
    ['zero hours', `${START}/PT0H`],
    ['no P', `${START}/1H`]
  ])('returns null for %s', (_label, input) => {
    expect(parseValidTime(input)).toBeNull();
  });

  it('returns null for a number', () => {
    expect(parseValidTime(12345)).toBeNull();
  });
});

describe('valueAt', () => {
  const now = START_MS + 30 * 60_000;

  it('includes the start and excludes the end', () => {
    const series = { values: [entry(START_MS, 'PT1H', 7)] };
    expect(valueAt(series, START_MS)).toBe(7);
    expect(valueAt(series, START_MS + H)).toBeNull();
    expect(valueAt(series, START_MS + H - 1)).toBe(7);
  });

  it('returns null before the first and after the last interval', () => {
    const series = { values: [entry(START_MS, 'PT1H', 7), entry(START_MS + H, 'PT1H', 8)] };
    expect(valueAt(series, START_MS - 1)).toBeNull();
    expect(valueAt(series, START_MS + 2 * H)).toBeNull();
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['NaN', Number.NaN]
  ])('returns null for a %s value', (_label, value) => {
    expect(valueAt({ values: [entry(START_MS, 'PT1H', value)] }, now)).toBeNull();
  });

  it('does not search past the containing interval when its value is missing', () => {
    const series = { values: [entry(START_MS, 'PT1H', null), entry(START_MS, 'PT1H', 5)] };
    expect(valueAt(series, now)).toBeNull();
  });

  it('returns null for empty, absent and values-less series', () => {
    expect(valueAt({ values: [] }, now)).toBeNull();
    expect(valueAt(undefined, now)).toBeNull();
    expect(valueAt({}, now)).toBeNull();
  });

  it('skips a stale first interval and returns the current one', () => {
    const n = START_MS;
    const series = {
      values: [entry(n - 9 * H, 'PT8H', 150), entry(n - H, 'PT2H', 732)]
    };
    expect(valueAt(series, n)).toBe(732);
  });
});

describe('maxOverlapping', () => {
  const from = START_MS;
  const to = START_MS + 48 * H;

  it('counts an in-progress interval', () => {
    expect(maxOverlapping({ values: [entry(from - 2 * H, 'PT4H', 3)] }, from, to)).toBe(3);
  });

  it('does not count an interval ending exactly at fromMs', () => {
    expect(maxOverlapping({ values: [entry(from - H, 'PT1H', 3)] }, from, to)).toBeNull();
  });

  it('counts an interval starting exactly at toMs', () => {
    expect(maxOverlapping({ values: [entry(to, 'PT1H', 3)] }, from, to)).toBe(3);
  });

  it('does not count an interval starting after toMs', () => {
    expect(maxOverlapping({ values: [entry(to + 1000, 'PT1H', 3)] }, from, to)).toBeNull();
  });

  it('returns null when every value is missing', () => {
    const series = { values: [entry(from, 'PT1H', null), entry(from + H, 'PT1H', undefined), entry(from + 2 * H, 'PT1H', Number.NaN)] };
    expect(maxOverlapping(series, from, to)).toBeNull();
  });

  it('returns the largest of several finite overlapping values', () => {
    const series = { values: [entry(from, 'PT1H', 4), entry(from + H, 'PT1H', 9), entry(from + 2 * H, 'PT1H', 9)] };
    expect(maxOverlapping(series, from, to)).toBe(9);
  });

  it('returns null for absent series', () => {
    expect(maxOverlapping(undefined, from, to)).toBeNull();
    expect(maxOverlapping({}, from, to)).toBeNull();
  });
});

describe('cap', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
  });

  const build = (n: number, marker: number) => ({
    values: Array.from({ length: n }, (_v, i) => entry(START_MS + i * H, 'PT1H', i === n - 1 ? marker : 1))
  });

  it('pins the constant', () => {
    expect(GRIDPOINT_MAX_ENTRIES).toBe(500);
  });

  it('reads 500 entries without a warn', () => {
    const series = build(500, 99);
    expect(valueAt(series, START_MS + 499 * H + 1)).toBe(99);
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns once with the exact object and ignores entry 501', () => {
    const series = build(501, 99);
    expect(valueAt(series, START_MS + 500 * H + 1)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Gridpoint series exceeds max entries', {
      length: 501,
      maxEntries: 500,
      securityEvent: true
    });
    expect(series.values).toHaveLength(501);
  });

  it('applies the cap to maxOverlapping too', () => {
    const series = build(501, 99);
    expect(maxOverlapping(series, START_MS, START_MS + 600 * H)).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('isAllZero', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
  });

  const series = (...values: unknown[]) => ({
    values: values.map((v, i) => entry(START_MS + i * H, 'PT1H', v))
  });

  it.each([
    ['an undefined series', undefined, false],
    ['an empty series', { values: [] }, false],
    ['a values-less series', {}, false],
    ['all null', series(null, null), false],
    ['all NaN', series(Number.NaN), false],
    ['[0]', series(0), true],
    ['[0, 0, 0, 0]', series(0, 0, 0, 0), true],
    ['[0, null, 0]', series(0, null, 0), true],
    ['[0, 0.3]', series(0, 0.3), false],
    ['[0.3]', series(0.3), false],
    ['[-0]', series(-0), true]
  ])('%s', (_label, input, expected) => {
    expect(isAllZero(input)).toBe(expected);
  });

  it('ignores a non-zero entry beyond the cap and warns once', () => {
    const values = Array.from({ length: 501 }, (_v, i) => entry(START_MS + i * H, 'PT1H', i === 500 ? 1.0 : 0));
    expect(isAllZero({ values })).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Gridpoint series exceeds max entries', {
      length: 501,
      maxEntries: 500,
      securityEvent: true
    });
  });
});

describe('accumulationInWindowMm', () => {
  // A 5 h window, unlike any period length used here.
  const from = START_MS;
  const to = START_MS + 5 * H;
  const sum = (...values: unknown[]) => accumulationInWindowMm({ values: values as never }, from, to);

  it('counts the remaining share of a period in progress', () => {
    expect(sum(entry(from - 4 * H, 'PT6H', 12))).toBe(4);
  });

  it('counts the share inside of a period that crosses the end', () => {
    expect(sum(entry(to - H, 'PT4H', 12))).toBe(3);
  });

  it('counts a period wholly inside exactly', () => {
    expect(sum(entry(from + H, 'PT3H', 6.8580000000000005))).toBe(6.8580000000000005);
  });

  it('counts nothing for a period that only touches the window', () => {
    expect(sum(entry(from - 3 * H, 'PT3H', 12), entry(to, 'PT3H', 12))).toBe(0);
  });

  it('counts window over period for a period longer than the window', () => {
    expect(sum(entry(from - 2 * H, 'PT12H', 24))).toBe(10);
  });

  it('adds two adjacent windows to the joined window', () => {
    const series = { values: [entry(from, 'PT3H', 7), entry(from + 3 * H, 'PT3H', 5)] };
    const split = from + 2 * H;
    const parts = accumulationInWindowMm(series, from, split)! + accumulationInWindowMm(series, split, to)!;
    expect(parts).toBeCloseTo(accumulationInWindowMm(series, from, to)!, 10);
    expect(parts).toBeCloseTo(7 + (5 * 2) / 3, 10);
  });

  it.each([
    ['a null value', entry(from + 2 * H, 'PT1H', null)],
    ['a string value', entry(from + 2 * H, 'PT1H', '40')],
    ['a NaN value', entry(from + 2 * H, 'PT1H', Number.NaN)],
    ['an infinite value', entry(from + 2 * H, 'PT1H', Number.POSITIVE_INFINITY)],
    ['a missing time', { value: 40 }],
    ['an unreadable time', { validTime: 'soon', value: 40 }],
    ['a zone-less time', { validTime: '2026-11-14T13:00:00/PT1H', value: 40 }],
    ['a null entry', null],
    ['a scalar entry', 40]
  ])('skips %s and still counts its neighbour after a gap', (_label, bad) => {
    expect(sum(bad, entry(from + 4 * H, 'PT1H', 3))).toBe(3);
  });

  it.each([
    ['an undefined series', undefined],
    ['null values', { values: null }],
    ['object values', { values: {} }],
    ['string values', { values: 'PT1H' }],
    ['empty values', { values: [] }]
  ])('returns 0 for %s', (_label, series) => {
    expect(accumulationInWindowMm(series as never, from, to)).toBe(0);
  });

  it('returns null for a total that overflows', () => {
    expect(sum(entry(from, 'PT1H', Number.MAX_VALUE), entry(from + H, 'PT1H', Number.MAX_VALUE))).toBeNull();
  });

  it('sums 500 of 501 entries and warns once', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      const values = Array.from({ length: 501 }, (_v, i) => entry(START_MS + i * H, 'PT1H', 1));
      expect(accumulationInWindowMm({ values }, START_MS, START_MS + 600 * H)).toBe(500);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('Gridpoint series exceeds max entries', {
        length: 501,
        maxEntries: 500,
        securityEvent: true
      });
    } finally {
      warn.mockRestore();
    }
  });
});

describe('accumulationInWindow', () => {
  const from = START_MS;
  const to = START_MS + 5 * H;
  const read = (...values: unknown[]) => accumulationInWindow({ values: values as never }, from, to);

  it('gives the latest end, in order and out of order', () => {
    const a = entry(from, 'PT1H', 1);
    const b = entry(from + H, 'PT2H', 2);
    expect(read(a, b)).toEqual({ totalMm: 3, reachMs: from + 3 * H });
    expect(read(b, a)).toEqual({ totalMm: 3, reachMs: from + 3 * H });
  });

  it('is extended by an entry after the window, which adds nothing', () => {
    expect(read(entry(from, 'PT1H', 1), entry(to + D, 'PT6H', 9))).toEqual({ totalMm: 1, reachMs: to + D + 6 * H });
  });

  it('is the own end of an entry before the window', () => {
    expect(read(entry(from - D, 'PT6H', 9))).toEqual({ totalMm: 0, reachMs: from - D + 6 * H });
  });

  it('counts a last entry of 0', () => {
    expect(read(entry(from, 'PT1H', 1), entry(from + H, 'PT6H', 0))).toEqual({ totalMm: 1, reachMs: from + 7 * H });
  });

  it.each([
    ['a null value', entry(from + H, 'PT6H', null)],
    ['a string value', entry(from + H, 'PT6H', '40')],
    ['a NaN value', entry(from + H, 'PT6H', Number.NaN)],
    ['an infinite value', entry(from + H, 'PT6H', Number.POSITIVE_INFINITY)],
    ['a missing time', { value: 40 }],
    ['an unreadable time', { validTime: 'soon', value: 40 }],
    ['a zone-less time', { validTime: '2026-11-14T13:00:00/PT6H', value: 40 }],
    ['a null entry', null]
  ])('is not extended by %s', (_label, bad) => {
    expect(read(entry(from, 'PT1H', 1), bad)).toEqual({ totalMm: 1, reachMs: from + H });
  });

  it.each([[undefined], [{ values: null }], [{ values: [] }]])('has no end for %j', series => {
    expect(accumulationInWindow(series as never, from, to)).toEqual({ totalMm: 0, reachMs: null });
  });

  it('does not reach the entry past the limit, and warns once', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      const values = Array.from({ length: 501 }, (_v, i) => entry(START_MS + i * H, 'PT1H', 1));
      expect(accumulationInWindow({ values }, START_MS, START_MS + 600 * H)).toEqual({ totalMm: 500, reachMs: START_MS + 500 * H });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the end when the total overflows', () => {
    expect(read(entry(from, 'PT1H', Number.MAX_VALUE), entry(from + H, 'PT1H', Number.MAX_VALUE)))
      .toEqual({ totalMm: null, reachMs: from + 2 * H });
  });

  it('gives the total of accumulationInWindowMm', () => {
    for (const values of [
      [entry(from - 4 * H, 'PT6H', 12), entry(to - H, 'PT4H', 12)],
      [entry(from + H, 'PT3H', 6.8580000000000005), null, entry(to + D, 'PT1H', 3)],
      []
    ]) {
      expect(accumulationInWindow({ values: values as never }, from, to).totalMm)
        .toBe(accumulationInWindowMm({ values: values as never }, from, to));
    }
  });
});

describe('strict readers of a severe weather window', () => {
  const from = START_MS;
  const to = START_MS + 48 * H;
  const BAD_VALUE = 'Gridpoint value or time not usable; treated as unknown';
  const BAD_UNIT = 'Unrecognised gridpoint unit; line omitted';
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
  });

  /** Successive one-hour intervals from the start of the window. */
  const run = (...values: unknown[]) => ({ values: values.map((value, i) => entry(from + i * H, 'PT1H', value)) });
  /** The chance as a number, or `{ atLeast }` for a lower bound. */
  const chance = (series: unknown) => {
    const { percent, atLeast } = percentChanceOverlapping(series as never, 'probabilityOfThunder', from, to);
    return atLeast ? { atLeast: percent } : percent;
  };
  const levels = (series: unknown) => lightningLevelsOverlapping(series as never, from, to);

  describe('percentChanceOverlapping', () => {
    it.each([[0], [100]])('accepts %d', (value) => {
      expect(chance(run(value))).toBe(value);
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([[100.1], [130], [-1]])('gives null for %d alone and warns once, without the value', (value) => {
      expect(chance(run(value))).toBeNull();
      expect(warn.mock.calls).toEqual([[BAD_VALUE, { field: 'probabilityOfThunder', uom: null }]]);
    });

    it.each([
      ['after', [40, 130]],
      ['before', [130, 40]]
    ])('gives a 40 as a lower bound when the bad value comes %s it', (_label, values) => {
      expect(chance(run(...values))).toEqual({ atLeast: 40 });
      expect(warn.mock.calls).toEqual([[BAD_VALUE, { field: 'probabilityOfThunder', uom: null }]]);
    });

    it('gives the largest readable value as the bound, never 0, and 100 as it is', () => {
      expect(chance(run(4, 130, 9, -1, 2))).toEqual({ atLeast: 9 });
      expect(chance(run(0, 130))).toBeNull();
      expect(chance(run(130, 0, 0))).toBeNull();
      expect(chance(run(130, 100))).toBe(100);
    });

    it('warns once for two bad values', () => {
      expect(chance(run(130, -1))).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('ignores a bad value and a bad entry outside the window', () => {
      expect(chance({ values: [entry(from - 3 * H, 'PT1H', 130), entry(from, 'PT1H', 40), entry(to + H, 'PT1H', 130)] })).toBe(40);
      expect(warn).not.toHaveBeenCalled();
    });

    it('takes null and an absent value as no value', () => {
      expect(chance(run(null, 40))).toBe(40);
      expect(chance({ values: [{ validTime: `${iso(from)}/PT1H` }, entry(from + H, 'PT1H', 40)] })).toBe(40);
      expect(chance(run(null))).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([['a string', '130'], ['a numeric string in range', '30'], ['an object', {}], ['NaN', Number.NaN]])(
      'makes a 40 a lower bound beside %s', (_label, value) => {
        expect(chance(run(value, 40))).toEqual({ atLeast: 40 });
        expect(chance(run(40, value))).toEqual({ atLeast: 40 });
        expect(chance(run(value))).toBeNull();
      });

    it.each([['absent', {}], ['null', { uom: null }], ['percent', { uom: 'wmoUnit:percent' }]])(
      'accepts the unit: %s', (_label, unit) => {
        expect(chance({ ...unit, ...run(40) })).toBe(40);
        expect(warn).not.toHaveBeenCalled();
      });

    it.each([
      ['wmoUnit:m_s-1', 'wmoUnit:m_s-1'],
      ['', ''],
      [5, null]
    ])('refuses the unit %j with one warn', (uom, logged) => {
      expect(chance({ uom, ...run(40, 130) })).toBeNull();
      expect(warn.mock.calls).toEqual([[BAD_UNIT, { field: 'probabilityOfThunder', uom: logged }]]);
    });

    it('does not judge the unit of a series with no value', () => {
      expect(chance({ uom: 'wmoUnit:m_s-1', values: [] })).toBeNull();
      expect(chance({ uom: 'wmoUnit:m_s-1', ...run(null) })).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    });

    it('returns the largest of several chances', () => {
      expect(chance(run(4, 9, 9, 2))).toBe(9);
    });
  });

  describe('lightningLevelsOverlapping', () => {
    it.each([
      [[1], 1, false],
      [[1, 2], 2, false],
      [[5, 6], 5, true],
      [[6], null, true],
      [[0], 0, false],
      [[], null, false],
      [[null], null, false],
      [[2, 5, 5, 3, 6], 5, true]
    ])('reads %j', (values, highest, dry) => {
      expect(levels(run(...values))).toEqual({ highest, dry, unreadable: false });
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([[7], [2.5], [-1], ['3']])('keeps the 2 beside the bad level %j', (bad) => {
      const expected = { highest: 2, dry: false, unreadable: true };
      expect(levels(run(bad, 2))).toEqual(expected);
      expect(levels(run(2, bad))).toEqual(expected);
      expect(warn.mock.calls).toEqual(Array.from({ length: 2 }, () => [BAD_VALUE, { field: 'lightningActivityLevel', uom: null }]));
    });

    it('ignores a bad level outside the window', () => {
      expect(levels({ values: [entry(from - H, 'PT1H', 7), entry(from, 'PT1H', 2), entry(to + 1000, 'PT1H', 7)] }))
        .toEqual({ highest: 2, dry: false, unreadable: false });
    });
  });

  describe('both readers', () => {
    const none = { highest: null, dry: false, unreadable: false };

    it.each([
      ['an interval in progress', from - 2 * H, 'PT4H', true],
      ['an interval that ends exactly at the start', from - H, 'PT1H', false],
      ['an interval that starts exactly at the end', to, 'PT1H', true],
      ['an interval that starts after the end', to + 1000, 'PT1H', false]
    ])('judges %s by the rule of maxOverlapping', (_label, startMs, duration, counted) => {
      const series = { values: [entry(startMs, duration, 3)] };
      expect(chance(series)).toBe(counted ? 3 : null);
      expect(levels(series).highest).toBe(counted ? 3 : null);
      expect(maxOverlapping(series, from, to)).toBe(counted ? 3 : null);
    });

    it('reads a malformed series as no value and does not throw', () => {
      for (const series of [undefined, {}, { values: {} }, { values: [null] }, { values: [{ validTime: 5 }] }]) {
        expect(chance(series)).toBeNull();
        expect(levels(series)).toEqual(none);
      }
      const withNull = { values: [null, entry(from, 'PT1H', 4)] };
      expect(chance(withNull)).toBe(4);
      expect(levels(withNull).highest).toBe(4);
    });

    it.each([
      ['text', { validTime: 'garbage', value: 3 }],
      ['a number', { validTime: 5, value: 3 }],
      ['missing', { value: 3 }],
      ['without a zone', { validTime: '2026-11-14T06:00:00/PT1H', value: 3 }],
      ['without a duration', { validTime: iso(from), value: 3 }],
      ['nowhere, because the entry is not an object', 3]
    ])('counts an entry as bad when its time is %s', (_label, bad) => {
      const good = entry(from, 'PT1H', 2);
      for (const values of [[bad, good], [good, bad]]) {
        expect(chance({ values })).toEqual({ atLeast: 2 });
        expect(levels({ values })).toEqual({ highest: 2, dry: false, unreadable: true });
      }
      expect(warn).toHaveBeenCalledTimes(4);
      expect(warn.mock.calls.every(([text]: unknown[]) => text === BAD_VALUE)).toBe(true);
      expect(chance({ values: [bad] })).toBeNull();
      expect(warn).toHaveBeenCalledTimes(5);
      expect(chance({ values: [bad, entry(from, 'PT1H', 0)] })).toBeNull();
      expect(levels({ values: [bad] })).toEqual({ ...none, unreadable: true });
    });

    it('takes an entry with no value as no value, whatever its time', () => {
      const values = [{ validTime: 'garbage', value: null }, { validTime: 5 }, entry(from, 'PT1H', 2)];
      expect(chance({ values })).toBe(2);
      expect(levels({ values })).toEqual({ highest: 2, dry: false, unreadable: false });
      expect(warn).not.toHaveBeenCalled();
    });

    it('leaves out past and later entries with a time that can be read', () => {
      const values = [
        entry(from - 5 * H, 'PT1H', 90), entry(from - 3 * H, 'PT3H', 130),
        entry(from, 'PT1H', 1), entry(to + 1000, 'PT1H', 130), entry(to + 9 * H, 'P1D', 6)
      ];
      expect(chance({ values })).toBe(1);
      expect(levels({ values })).toEqual({ highest: 1, dry: false, unreadable: false });
      expect(warn).not.toHaveBeenCalled();
    });

    it('stops at 500 entries, and takes the rest as entries that could not be read', () => {
      const long = (last: number) => ({
        values: Array.from({ length: 501 }, (_v, i) => entry(from, 'PT1H', i === 500 ? last : 2))
      });
      const texts = ['Gridpoint series exceeds max entries', BAD_VALUE];
      expect(chance(long(130))).toEqual({ atLeast: 2 });
      expect(warn).toHaveBeenCalledTimes(2);
      expect(levels(long(7))).toEqual({ highest: 2, dry: false, unreadable: true });
      expect(warn.mock.calls.map(([text]: unknown[]) => text)).toEqual([...texts, ...texts]);
    });

    it('a cut series: a readable 0 is unknown, 100 stays exact, and a level beyond the cut leaves a sign', () => {
      const series = (count: number, first: number, last: number) => ({
        values: Array.from({ length: count }, (_v, i) => entry(from, 'PT1H', i === count - 1 ? last : first))
      });
      expect(chance(series(500, 5, 95))).toBe(95);
      expect(levels(series(500, 1, 6))).toEqual({ highest: 1, dry: true, unreadable: false });
      expect(warn).not.toHaveBeenCalled();
      expect(chance(series(501, 5, 95))).toEqual({ atLeast: 5 });
      expect(chance(series(501, 0, 95))).toBeNull();
      expect(chance(series(501, 100, 1))).toBe(100);
      expect(levels(series(501, 1, 6))).toEqual({ highest: 1, dry: false, unreadable: true });
    });
  });
});
