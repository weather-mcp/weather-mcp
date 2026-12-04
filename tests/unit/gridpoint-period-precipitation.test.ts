import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { allocatePeriodPrecipitationMm } from '../../src/utils/gridpointSeries.js';
import { logger } from '../../src/utils/logger.js';

const MM = 'wmoUnit:mm';
const e = (validTime: string, value: unknown) => ({ validTime, value });
const series = (values: unknown, uom: unknown = MM) => ({ uom, values });
const per = (startTime: string, endTime: string) => ({ startTime, endTime });

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('allocatePeriodPrecipitationMm: measured office shapes', () => {
  it('MFL shape: 6 h steps from 12Z, EST periods; the first period starts before the series and is null', () => {
    const s = series([
      e('2026-12-04T12:00:00+00:00/PT6H', 1),
      e('2026-12-04T18:00:00+00:00/PT6H', 2),
      e('2026-12-05T00:00:00+00:00/PT6H', 3),
      e('2026-12-05T06:00:00+00:00/PT6H', 4),
      e('2026-12-05T12:00:00+00:00/PT6H', 5),
      e('2026-12-05T18:00:00+00:00/PT6H', 6)
    ]);
    const periods = [
      per('2026-12-04T06:00:00-05:00', '2026-12-04T18:00:00-05:00'),
      per('2026-12-04T18:00:00-05:00', '2026-12-05T06:00:00-05:00'),
      per('2026-12-05T06:00:00-05:00', '2026-12-05T18:00:00-05:00')
    ];
    const out = allocatePeriodPrecipitationMm(s, periods);
    expect(out[0]).toBeNull();
    // 23Z-00Z of 2 mm (1/6 of 2) + 3 + 06Z-11Z of 4 mm (5/6 of 4)
    expect(out[1]).toBeCloseTo(2 / 6 + 3 + 20 / 6, 9);
    // 11Z-12Z of 4 mm + 5 + 18Z-23Z of 6 mm
    expect(out[2]).toBeCloseTo(4 / 6 + 5 + 5, 9);
    // (a) consecutive periods sum to the series total over the same span (23Z D4 to 23Z D5)
    expect((out[1] as number) + (out[2] as number)).toBeCloseTo(1 / 3 + 3 + 4 + 5 + 5, 9);
  });

  it('HFO shape: first 11Z/PT5H then 16Z/PT6H, -10:00 periods', () => {
    const s = series([
      e('2026-12-04T11:00:00+00:00/PT5H', 5),
      e('2026-12-04T16:00:00+00:00/PT6H', 6),
      e('2026-12-04T22:00:00+00:00/PT6H', 12)
    ]);
    const out = allocatePeriodPrecipitationMm(s, [
      per('2026-12-04T06:00:00-10:00', '2026-12-04T18:00:00-10:00'),
      per('2026-12-03T18:00:00-10:00', '2026-12-04T06:00:00-10:00')
    ]);
    expect(out[0]).toBeCloseTo(18, 9);
    expect(out[1]).toBeNull();
  });

  it('SJU shape: first 12Z/PT4H = 1.778 then 16Z/PT6H = 7.62', () => {
    const s = series([
      e('2026-12-04T12:00:00+00:00/PT4H', 1.778),
      e('2026-12-04T16:00:00+00:00/PT6H', 7.62),
      e('2026-12-04T22:00:00+00:00/PT6H', 3)
    ]);
    const out = allocatePeriodPrecipitationMm(s, [per('2026-12-04T08:00:00-04:00', '2026-12-04T20:00:00-04:00')]);
    expect(out[0]).toBeCloseTo(10.398, 9);
  });

  it('PSR shape: first 10Z/PT2H then 6 h steps, -07:00 periods', () => {
    const s = series([
      e('2026-12-04T10:00:00+00:00/PT2H', 1),
      e('2026-12-04T12:00:00+00:00/PT6H', 6),
      e('2026-12-04T18:00:00+00:00/PT6H', 12)
    ]);
    const out = allocatePeriodPrecipitationMm(s, [per('2026-12-04T03:00:00-07:00', '2026-12-04T15:00:00-07:00')]);
    // 10Z-22Z: 1 + 6 + 4/6 of 12
    expect(out[0]).toBeCloseTo(15, 9);
  });

  it('(m1) a 6 h interval cut 5:1 by a period boundary splits 5 and 1, not 6 and 0', () => {
    const s = series([
      e('2026-12-04T06:00:00+00:00/PT6H', 0),
      e('2026-12-04T12:00:00+00:00/PT6H', 0),
      e('2026-12-04T18:00:00+00:00/PT6H', 6),
      e('2026-12-05T00:00:00+00:00/PT12H', 0)
    ]);
    const out = allocatePeriodPrecipitationMm(s, [
      per('2026-12-04T06:00:00-05:00', '2026-12-04T18:00:00-05:00'),
      per('2026-12-04T18:00:00-05:00', '2026-12-05T06:00:00-05:00')
    ]);
    expect(out[0]).toBeCloseTo(5, 9);
    expect(out[1]).toBeCloseTo(1, 9);
  });

  it('(m2) two 5 mm intervals inside one period add to 10, not the larger 5', () => {
    const s = series([
      e('2026-12-04T12:00:00+00:00/PT6H', 5),
      e('2026-12-04T18:00:00+00:00/PT6H', 5)
    ]);
    const out = allocatePeriodPrecipitationMm(s, [per('2026-12-04T12:00:00+00:00', '2026-12-05T00:00:00+00:00')]);
    expect(out[0]).toBe(10);
  });
});

describe('allocatePeriodPrecipitationMm: per-period null cases (neighbours unchanged)', () => {
  const base = (): { validTime: unknown; value: unknown }[] => {
    const out = [];
    for (let i = 0; i < 7; i++) {
      const ms = Date.parse('2026-12-04T06:00:00Z') + i * 6 * 3_600_000;
      out.push(e(`${new Date(ms).toISOString().replace('.000Z', '+00:00')}/PT6H`, 1));
    }
    return out;
  };
  const periods = [
    per('2026-12-04T06:00:00-05:00', '2026-12-04T18:00:00-05:00'),
    per('2026-12-04T18:00:00-05:00', '2026-12-05T06:00:00-05:00'),
    per('2026-12-05T06:00:00-05:00', '2026-12-05T18:00:00-05:00')
  ];

  it('baseline: every period is 2', () => {
    expect(allocatePeriodPrecipitationMm(series(base()), periods)).toEqual([2, 2, 2]);
  });

  it.each([
    ['a gap', (v: unknown[]) => v.filter((_, i) => i !== 3)],
    ['an interval overlap', (v: unknown[]) => [...v, e('2026-12-05T01:00:00+00:00/PT1H', 1)]],
    ['a null value', (v: unknown[]) => v.map((x, i) => (i === 3 ? e('2026-12-05T00:00:00+00:00/PT6H', null) : x))],
    ['NaN', (v: unknown[]) => v.map((x, i) => (i === 3 ? e('2026-12-05T00:00:00+00:00/PT6H', NaN) : x))],
    ['a negative value', (v: unknown[]) => v.map((x, i) => (i === 3 ? e('2026-12-05T00:00:00+00:00/PT6H', -1) : x))],
    ['an unparsable validTime inside the period', (v: unknown[]) => v.map((x, i) => (i === 3 ? e('garbage', 1) : x))]
  ])('%s nulls only the affected period', (_name, mutate) => {
    expect(allocatePeriodPrecipitationMm(series(mutate(base())), periods)).toEqual([2, null, 2]);
  });

  it('a true overlap with no later gap (12Z/PT6H + 17Z/PT7H over one period) is null (codex-M2)', () => {
    // The second interval starts an hour before the first ends and runs to the period end,
    // so only the overlap check can null it: there is no gap after it.
    const s = series([
      e('2026-12-04T12:00:00+00:00/PT6H', 4),
      e('2026-12-04T17:00:00+00:00/PT7H', 4)
    ]);
    expect(allocatePeriodPrecipitationMm(s, [per('2026-12-04T12:00:00+00:00', '2026-12-05T00:00:00+00:00')])).toEqual([null]);
  });

  it('a series that ends inside the last period nulls only that period', () => {
    expect(allocatePeriodPrecipitationMm(series(base().slice(0, 6)), periods)).toEqual([2, 2, null]);
  });

  it('(g) all-zero QPF is 0, not null', () => {
    const zeros = base().map((x) => ({ ...x, value: 0 }));
    expect(allocatePeriodPrecipitationMm(series(zeros), periods)).toEqual([0, 0, 0]);
  });
});

describe('allocatePeriodPrecipitationMm: unit, absence, instants, bound', () => {
  const periods = [per('2026-12-04T12:00:00+00:00', '2026-12-04T18:00:00+00:00'), per('2026-12-04T18:00:00+00:00', '2026-12-05T00:00:00+00:00')];
  const vals = [e('2026-12-04T12:00:00+00:00/PT12H', 4)];

  it.each([['wmoUnit:in'], ['mm'], [undefined], ['wmoUnit:millimeter'], [5], [{}]])(
    'uom %j gives all null with exactly one warn',
    (uom) => {
      expect(allocatePeriodPrecipitationMm({ uom, values: vals }, periods)).toEqual([null, null]);
      expect(warn).toHaveBeenCalledTimes(1);
      const arg = warn.mock.calls[0]?.[1] as { uom: unknown };
      expect(typeof arg.uom === 'string' || arg.uom === null).toBe(true);
    }
  );

  it('the right unit over a covering series gives amounts', () => {
    expect(allocatePeriodPrecipitationMm(series(vals), periods)).toEqual([2, 2]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([[undefined], [series([])], [{ uom: MM }], [series({})], [series('x')], [series(null)]])(
    'absent, empty or non-array series %j gives all null, no warn',
    (s) => {
      expect(allocatePeriodPrecipitationMm(s as never, periods)).toEqual([null, null]);
      expect(warn).not.toHaveBeenCalled();
    }
  );

  it('(f) naive times and end <= start give null', () => {
    const out = allocatePeriodPrecipitationMm(series(vals), [
      per('2026-12-04T12:00:00', '2026-12-04T18:00:00'),
      per('2026-12-04T12:00:00+00:00', '2026-12-04T18:00:00'),
      per('2026-12-04T18:00:00+00:00', '2026-12-04T12:00:00+00:00'),
      per('2026-12-04T12:00:00+00:00', '2026-12-04T12:00:00+00:00')
    ]);
    expect(out).toEqual([null, null, null, null]);
  });

  it('(h) junk never throws', () => {
    const junk = series([null, 'x', 5, {}, { validTime: 5, value: 1 }, e('2026-12-04T12:00:00+00:00/PT12H', 'a'), ...vals]);
    const junkPeriods = [null, 5, 'x', {}, { startTime: 1, endTime: 2 }, ...periods] as never;
    expect(() => allocatePeriodPrecipitationMm(junk, junkPeriods)).not.toThrow();
    const out = allocatePeriodPrecipitationMm(junk, junkPeriods);
    expect(out).toHaveLength(7);
    expect(out.slice(0, 5)).toEqual([null, null, null, null, null]);
    for (const v of [{}, null, 7, 'x']) {
      expect(() => allocatePeriodPrecipitationMm(v as never, periods)).not.toThrow();
      expect(() => allocatePeriodPrecipitationMm(series(vals), v as never)).not.toThrow();
    }
  });

  it('an over-cap series gives all null, never a trimmed partial, with one cap warn', () => {
    // The first two entries cover the first period; the third overlaps it and would double-count.
    const s = series([
      e('2026-12-04T12:00:00+00:00/PT3H', 1),
      e('2026-12-04T15:00:00+00:00/PT3H', 1),
      e('2026-12-04T16:00:00+00:00/PT2H', 9)
    ]);
    const out = allocatePeriodPrecipitationMm(s, periods, 2);
    expect(out).toEqual([null, null]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe('Gridpoint series exceeds max entries');
    expect(warn.mock.calls[0]?.[1]).toMatchObject({ securityEvent: true, maxEntries: 2, length: 3 });
  });
});

describe('allocatePeriodPrecipitationMm: captured San Juan gridpoint (SJU/162,132)', () => {
  const body = JSON.parse(readFileSync(new URL('../fixtures/nws-gridpoint-SJU-162-132.json', import.meta.url), 'utf8')) as {
    properties: { quantitativePrecipitation: { uom: string; values: unknown[] } };
  };
  const qpf = body.properties.quantitativePrecipitation;

  it('is the captured wmoUnit:mm series with PT12H entries', () => {
    expect(qpf.uom).toBe(MM);
    expect(qpf.values.some((v) => String((v as { validTime: string }).validTime).endsWith('/PT12H'))).toBe(true);
  });

  it('Dec 7 18:00 to Dec 8 06:00 (UTC-04:00) takes 1.524 mm from the published 12-hour interval', () => {
    const out = allocatePeriodPrecipitationMm(qpf, [
      per('2026-12-07T18:00:00-04:00', '2026-12-08T06:00:00-04:00'),
      per('2026-12-07T06:00:00-04:00', '2026-12-07T18:00:00-04:00')
    ]);
    expect(out[0]).toBeCloseTo(1.524, 9);
    // 10Z-16Z 0.508 mm + 16Z-22Z 0.254 mm
    expect(out[1]).toBeCloseTo(0.762, 9);
  });
});

describe('shared series readers on a non-array values field', () => {
  it('valueAt and maxOverlapping return null for values: {} instead of throwing', async () => {
    const { valueAt, maxOverlapping } = await import('../../src/utils/gridpointSeries.js');
    const series = { values: {} } as unknown as Parameters<typeof valueAt>[0];
    expect(valueAt(series, Date.UTC(2026, 11, 5, 12))).toBeNull();
    expect(maxOverlapping(series, Date.UTC(2026, 11, 5), Date.UTC(2026, 11, 6))).toBeNull();
  });
});
