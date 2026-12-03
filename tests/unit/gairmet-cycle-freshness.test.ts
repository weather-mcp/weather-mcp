import { describe, it, expect } from 'vitest';
import {
  GAIRMET_CYCLE_MAX_AGE_MS,
  GAIRMET_CYCLE_MAX_LEAD_MS,
  gairmetCycleIsCurrent,
  newestGAirmetCycleMs,
} from '../helpers/gairmetCycle.js';
import type { GAirmetAdvisory } from '../../src/types/aviationWeather.js';

const row = (validTime: string | null | undefined, forecastHour: number | null | undefined): GAirmetAdvisory => ({
  validTime,
  forecastHour,
});

describe('newestGAirmetCycleMs', () => {
  it('reads the measured live shape as cycle 03:00Z', () => {
    const rows = [
      row('2026-12-03T03:00:00Z', 0),
      row('2026-12-03T06:00:00Z', 3),
      row('2026-12-03T09:00:00Z', 6),
    ];
    expect(newestGAirmetCycleMs(rows)).toEqual({ ok: true, cycleMs: Date.parse('2026-12-03T03:00:00Z') });
  });

  it('returns the newest of two cycles', () => {
    const rows = [row('2026-12-03T03:00:00Z', 0), row('2026-12-03T12:00:00Z', 3)];
    expect(newestGAirmetCycleMs(rows)).toEqual({ ok: true, cycleMs: Date.parse('2026-12-03T09:00:00Z') });
  });

  it.each([
    ['null', null],
    ['missing', undefined],
    ['NaN', NaN],
  ])('fails on a row whose forecastHour is %s', (_label, hour) => {
    const result = newestGAirmetCycleMs([row('2026-12-03T03:00:00Z', 0), row('2026-12-03T06:00:00Z', hour)]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('forecastHour');
  });

  it('fails on an unparsable, null or missing validTime', () => {
    for (const bad of ['not a time', null, undefined]) {
      const result = newestGAirmetCycleMs([row(bad, 0)]);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('validTime');
    }
  });

  it.each([
    ['a space-separated instant', '2026-12-03 09:00:00.000Z'],
    ['an offset-less instant', '2026-12-03T09:00:00'],
  ])('fails on %s, which the runtime reader rejects', (_label, bad) => {
    const result = newestGAirmetCycleMs([row('2026-12-03T03:00:00Z', 0), row(bad, 6)]);
    expect(result).toEqual({ ok: false, reason: 'a row has no parseable validTime' });
  });

  it('fails on an empty array', () => {
    expect(newestGAirmetCycleMs([])).toEqual({ ok: false, reason: 'no rows' });
  });
});

describe('gairmetCycleIsCurrent', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');

  it('pins the constants to their literals', () => {
    expect(GAIRMET_CYCLE_MAX_AGE_MS).toBe(32_400_000);
    expect(GAIRMET_CYCLE_MAX_LEAD_MS).toBe(3_600_000);
  });

  it('accepts exactly 9 h old and rejects one ms older', () => {
    expect(gairmetCycleIsCurrent(now - 32_400_000, now)).toBe(true);
    expect(gairmetCycleIsCurrent(now - 32_400_000 - 1, now)).toBe(false);
  });

  it('accepts exactly 1 h ahead and rejects one ms further', () => {
    expect(gairmetCycleIsCurrent(now + 3_600_000, now)).toBe(true);
    expect(gairmetCycleIsCurrent(now + 3_600_000 + 1, now)).toBe(false);
  });

  it('rejects a frozen feed whose cycle is days old (design contract 6)', () => {
    const frozen = [
      row('2026-11-28T03:00:00Z', 0),
      row('2026-11-28T06:00:00Z', 3),
      row('2026-11-28T09:00:00Z', 6),
    ];
    const result = newestGAirmetCycleMs(frozen);
    if (!result.ok) throw new Error(result.reason);
    expect(result.cycleMs).toBe(Date.parse('2026-11-28T03:00:00Z'));
    expect(gairmetCycleIsCurrent(result.cycleMs, Date.parse('2026-12-03T04:00:00Z'))).toBe(false);
  });
});
