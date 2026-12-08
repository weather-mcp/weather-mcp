/**
 * Distinct-slot rule for dailyExtremesFromHourly: a date is complete only with
 * 24 distinct finite hour stamps and no repeated stamp. Stamps are strings (G162).
 */
import { describe, it, expect } from 'vitest';
import { dailyExtremesFromHourly, HOURS_PER_COMPLETE_DAY } from '../../src/utils/degreeDays.js';

const NONE = { max: null, min: null };

function stamps(date: string, count: number): string[] {
  const out: string[] = [];
  for (let h = 0; h < count; h++) {
    out.push(`${date}T${String(h).padStart(2, '0')}:00`);
  }
  return out;
}

function temps(count: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let h = 0; h < count; h++) {
    out.push(h + 10);
  }
  return out;
}

describe('dailyExtremesFromHourly distinct slots', () => {
  it('pins the constant', () => {
    expect(HOURS_PER_COMPLETE_DAY).toBe(24);
  });

  it('(a) 23 distinct stamps, one repeated (24 rows) is incomplete', () => {
    const time = [...stamps('2026-03-05', 23), '2026-03-05T05:00'];
    expect(dailyExtremesFromHourly(time, temps(24))).toEqual([NONE]);
  });

  it('(b) 24 distinct stamps plus a repeat (25 rows) is incomplete', () => {
    const time = [...stamps('2026-03-05', 24), '2026-03-05T05:00'];
    expect(dailyExtremesFromHourly(time, temps(25))).toEqual([NONE]);
  });

  it('(b2) same on a fall-back date, 2026-11-01', () => {
    const time = [...stamps('2026-11-01', 24), '2026-11-01T01:00'];
    expect(dailyExtremesFromHourly(time, temps(25))).toEqual([NONE]);
  });

  it('(c) 24 distinct stamps with one null sample is incomplete', () => {
    const t = temps(24);
    t[7] = null;
    expect(dailyExtremesFromHourly(stamps('2026-03-05', 24), t)).toEqual([NONE]);
  });

  it('(d) 24 distinct finite stamps give max and min', () => {
    expect(dailyExtremesFromHourly(stamps('2026-03-05', 24), temps(24))).toEqual([{ max: 33, min: 10 }]);
  });

  it('(e) 24 distinct finite stamps plus a duplicate row with a null sample is incomplete', () => {
    const time = [...stamps('2026-03-05', 24), '2026-03-05T05:00'];
    const t = [...temps(24), null];
    expect(dailyExtremesFromHourly(time, t)).toEqual([NONE]);
  });

  it('(f) a repeat on one date leaves the neighbouring date and the order unchanged', () => {
    const time = [...stamps('2026-03-05', 24), '2026-03-05T05:00', ...stamps('2026-03-06', 24)];
    const t = [...temps(25), ...temps(24)];
    expect(dailyExtremesFromHourly(time, t)).toEqual([NONE, { max: 33, min: 10 }]);
    const reversed = [...stamps('2026-03-06', 24), ...stamps('2026-03-05', 24), '2026-03-05T05:00'];
    const rt = [...temps(24), ...temps(25)];
    expect(dailyExtremesFromHourly(reversed, rt)).toEqual([{ max: 33, min: 10 }, NONE]);
  });

  it('(g) a day whose extremes are both 0 is complete', () => {
    const zeros: (number | null)[] = stamps('2026-03-05', 24).map(() => 0);
    expect(dailyExtremesFromHourly(stamps('2026-03-05', 24), zeros)).toEqual([{ max: 0, min: 0 }]);
  });
});
