/**
 * Pure degree-day module. Every rendered line is pinned whole (G65); the
 * expected numbers were derived by running the function and toFixed in node,
 * never by hand (G36). Fixtures pass null / undefined explicitly and no helper
 * defaults max or min (G95). The gate does not typecheck tests, so fixtures are
 * typed explicitly (G103).
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  DEGREE_DAY_BASE,
  computeDegreeDays,
  dailyExtremesFromHourly,
  formatDegreeDaysLine,
  type DegreeDayInput
} from '../../src/utils/degreeDays.js';

const THREE_DAYS: DegreeDayInput[] = [
  { max: 40, min: 20 },
  { max: 70, min: 50 },
  { max: 90, min: 72 }
];

describe('base constants', () => {
  it('pins 65 F and 18 C, never a converted base', () => {
    expect(DEGREE_DAY_BASE).toEqual({ F: 65, C: 18 });
    expect(DEGREE_DAY_BASE.C).not.toBeCloseTo(18.33, 1);
  });
});

describe('imperial, three distinct days', () => {
  it('sums heating and cooling against 65', () => {
    const r = computeDegreeDays(THREE_DAYS, 65);
    expect(r).toEqual({ heating: 40, cooling: 16, usedDays: 3, totalDays: 3 });
  });

  it('renders the whole line', () => {
    const r = computeDegreeDays(THREE_DAYS, 65);
    expect(formatDegreeDaysLine(r, 'F')).toBe(
      '**Degree days (base 65°F, from daily high and low):** 40 heating · 16 cooling over 3 days\n'
    );
  });

  it('uses max and min only, not a supplied mean', () => {
    const withMean = [{ max: 40, min: 20, mean: 99 }] as unknown as DegreeDayInput[];
    expect(computeDegreeDays(withMean, 65).heating).toBe(35);
  });
});

describe('metric', () => {
  const NEG: DegreeDayInput = { max: -3.1, min: -4 };

  it('one day: base 18 and the C label', () => {
    const r = computeDegreeDays([NEG], 18);
    expect(r.heating).toBeCloseTo(21.55, 10);
    expect(r.cooling).toBe(0);
    expect(formatDegreeDaysLine(r, 'C')).toBe(
      '**Degree days (base 18°C, from daily high and low):** 22 heating · 0 cooling over 1 day\n'
    );
  });

  it('two days: the total is the unrounded sum rounded once (43, not 44)', () => {
    const r = computeDegreeDays([NEG, NEG], 18);
    expect(r.heating).toBeCloseTo(43.1, 10);
    expect((21.55).toFixed(0)).toBe('22');
    expect(Number((21.55).toFixed(0)) * 2).toBe(44);
    expect(formatDegreeDaysLine(r, 'C')).toBe(
      '**Degree days (base 18°C, from daily high and low):** 43 heating · 0 cooling over 2 days\n'
    );
  });
});

describe('at the base', () => {
  it('mean exactly 65 gives zero and still counts', () => {
    const r = computeDegreeDays([{ max: 70, min: 60 }], 65);
    expect(r).toEqual({ heating: 0, cooling: 0, usedDays: 1, totalDays: 1 });
    expect(formatDegreeDaysLine(r, 'F')).toBe(
      '**Degree days (base 65°F, from daily high and low):** 0 heating · 0 cooling over 1 day\n'
    );
  });

  it('0 F is a real temperature, not a missing one (G56)', () => {
    const r = computeDegreeDays([{ max: 0, min: 0 }], 65);
    expect(r.usedDays).toBe(1);
    expect(r.heating).toBe(65);
  });
});

describe('excluded days', () => {
  const MIXED: DegreeDayInput[] = [
    { max: null, min: 50 },
    { max: 80, min: 60 },
    { max: 70, min: undefined },
  ];

  it('null max and undefined min are excluded and counted in M', () => {
    const r = computeDegreeDays(MIXED, 65);
    expect(r).toEqual({ heating: 0, cooling: 5, usedDays: 1, totalDays: 3 });
    expect(formatDegreeDaysLine(r, 'F')).toBe(
      '**Degree days (base 65°F, from daily high and low):** 0 heating · 5 cooling over 1 of 3 days\n'
    );
  });

  it('each of null max, undefined min and NaN max is excluded: over 2 of 3 days', () => {
    const base: DegreeDayInput[] = [
      { max: 50, min: 30 },
      { max: 60, min: 40 }
    ];
    const line = (extra: DegreeDayInput): string | null =>
      formatDegreeDaysLine(computeDegreeDays([...base, extra], 65), 'F');
    const expected =
      '**Degree days (base 65°F, from daily high and low):** 40 heating · 0 cooling over 2 of 3 days\n';
    expect(line({ max: null, min: 1 })).toBe(expected);
    expect(line({ max: 99, min: undefined })).toBe(expected);
    expect(line({ max: NaN, min: 1 })).toBe(expected);
  });

  it('all excluded gives null', () => {
    const r = computeDegreeDays(
      [{ max: null, min: null }, { max: undefined, min: undefined }, { max: NaN, min: 1 }],
      65
    );
    expect(r.usedDays).toBe(0);
    expect(r.totalDays).toBe(3);
    expect(formatDegreeDaysLine(r, 'F')).toBeNull();
  });

  it('an empty list gives null', () => {
    expect(formatDegreeDaysLine(computeDegreeDays([], 65), 'F')).toBeNull();
  });
});

describe('singular forms', () => {
  it('over 1 day', () => {
    const r = computeDegreeDays([{ max: 40, min: 20 }], 65);
    expect(formatDegreeDaysLine(r, 'F')).toBe(
      '**Degree days (base 65°F, from daily high and low):** 35 heating · 0 cooling over 1 day\n'
    );
  });

  it('over 1 of 2 days', () => {
    const r = computeDegreeDays([{ max: 40, min: 20 }, { max: null, min: null }], 65);
    expect(formatDegreeDaysLine(r, 'F')).toBe(
      '**Degree days (base 65°F, from daily high and low):** 35 heating · 0 cooling over 1 of 2 days\n'
    );
  });
});

function hours(date: string, values: (number | null)[]): { time: string[]; temps: (number | null)[] } {
  return {
    time: values.map((_, i) => `${date}T${String(i).padStart(2, '0')}:00`),
    temps: values
  };
}

/** 24 samples whose extremes are `max` and `min`, with filler between. */
function fullDay(max: number, min: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 0; i < 24; i++) {
    out.push(i === 5 ? min : i === 15 ? max : (max + min) / 2);
  }
  return out;
}

describe('dailyExtremesFromHourly', () => {
  it('one 24-sample date yields its max and min', () => {
    const h = hours('2026-01-01', fullDay(41, 12));
    expect(dailyExtremesFromHourly(h.time, h.temps)).toEqual([{ max: 41, min: 12 }]);
  });

  it('a 23-sample date is incomplete', () => {
    const h = hours('2026-01-01', fullDay(41, 12).slice(0, 23));
    expect(dailyExtremesFromHourly(h.time, h.temps)).toEqual([{ max: null, min: null }]);
  });

  it('24 entries with one null is incomplete', () => {
    const v = fullDay(41, 12);
    v[3] = null;
    const h = hours('2026-01-01', v);
    expect(dailyExtremesFromHourly(h.time, h.temps)).toEqual([{ max: null, min: null }]);
  });

  it('missing temps makes every date incomplete', () => {
    const h = hours('2026-01-01', fullDay(41, 12));
    const t2 = hours('2026-01-02', fullDay(41, 12));
    expect(dailyExtremesFromHourly([...h.time, ...t2.time], undefined)).toEqual([
      { max: null, min: null },
      { max: null, min: null }
    ]);
  });

  it('missing time gives an empty list', () => {
    expect(dailyExtremesFromHourly(undefined, [1, 2])).toEqual([]);
  });

  it('groups in order of first appearance', () => {
    const a = hours('2026-01-02', fullDay(10, 1));
    const b = hours('2026-01-01', fullDay(30, 20));
    expect(dailyExtremesFromHourly([...a.time, ...b.time], [...a.temps, ...b.temps])).toEqual([
      { max: 10, min: 1 },
      { max: 30, min: 20 }
    ]);
  });
});

describe('dailyExtremesFromHourly with the real number of hours of a date', () => {
  const two = (n: number): string => String(n).padStart(2, '0');
  // Denver, 1 November 2026: 0 and 1 AM in UTC-6, then 1 AM to 11 PM in UTC-7.
  const AUTUMN = [
    '2026-11-01T00:00-06:00', '2026-11-01T01:00-06:00',
    ...Array.from({ length: 23 }, (_, i) => `2026-11-01T${two(i + 1)}:00-07:00`)
  ];
  // Denver, 8 March 2026: no 2 AM.
  const SPRING = [
    '2026-03-08T00:00-07:00', '2026-03-08T01:00-07:00',
    ...Array.from({ length: 21 }, (_, i) => `2026-03-08T${two(i + 3)}:00-06:00`)
  ];
  const hoursOf = (date: string): number => (date === '2026-11-01' ? 25 : 23);

  it('counts a day of 25 hours, with a high in the second 1 AM hour', () => {
    const temps = AUTUMN.map((_, i) => (i === 2 ? 70 : 40));
    expect(dailyExtremesFromHourly(AUTUMN, temps, hoursOf)).toEqual([{ max: 70, min: 40 }]);
  });

  it('does not count 24 of 25 hours', () => {
    expect(dailyExtremesFromHourly(AUTUMN, AUTUMN.map((_, i) => (i === 9 ? null : 40)), hoursOf)).toEqual([{ max: null, min: null }]);
    expect(dailyExtremesFromHourly(AUTUMN.slice(0, 24), AUTUMN.map(() => 40), hoursOf)).toEqual([{ max: null, min: null }]);
  });

  it('counts a day of 23 hours only with its real number of hours', () => {
    const temps = SPRING.map((_, i) => i);
    expect(SPRING).toHaveLength(23);
    expect(dailyExtremesFromHourly(SPRING, temps, hoursOf)).toEqual([{ max: 22, min: 0 }]);
    expect(dailyExtremesFromHourly(SPRING, temps)).toEqual([{ max: null, min: null }]);
  });
});

describe('equivalence: daily input equals 72 hourly samples', () => {
  it('gives identical results', () => {
    const days = [fullDay(40, 20), fullDay(70, 50), fullDay(90, 72)];
    const times: string[] = [];
    const temps: (number | null)[] = [];
    days.forEach((v, i) => {
      const h = hours(`2026-01-0${i + 1}`, v);
      times.push(...h.time);
      temps.push(...h.temps);
    });
    expect(times).toHaveLength(72);
    const fromHourly = computeDegreeDays(dailyExtremesFromHourly(times, temps), 65);
    const fromDaily = computeDegreeDays(THREE_DAYS, 65);
    expect(fromHourly).toEqual(fromDaily);
    expect(formatDegreeDaysLine(fromHourly, 'F')).toBe(formatDegreeDaysLine(fromDaily, 'F'));
  });
});

describe('zone independence (G162)', () => {
  const ORIGINAL_TZ = process.env.TZ;
  afterEach(() => {
    if (ORIGINAL_TZ === undefined) delete process.env.TZ; else process.env.TZ = ORIGINAL_TZ;
  });

  it('groups by the date string under America/New_York', () => {
    const a = hours('2024-03-09', fullDay(50, 30));
    const b = hours('2024-03-10', fullDay(60, 40));
    const time = [...a.time, ...b.time];
    const temps = [...a.temps, ...b.temps];
    const reference = dailyExtremesFromHourly(time, temps);
    process.env.TZ = 'America/New_York';
    expect(new Date('2024-03-05').getDate()).toBe(4); // sentinel: the zone switch took (G41)
    expect(dailyExtremesFromHourly(time, temps)).toEqual(reference);
    expect(reference).toEqual([{ max: 50, min: 30 }, { max: 60, min: 40 }]);
  });
});
