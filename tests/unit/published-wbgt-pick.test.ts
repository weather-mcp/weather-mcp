import { describe, it, expect } from 'vitest';
import { pickDailyPublishedWbgt, NWS_WBGT_MAX_INTERVAL_MS } from '../../src/utils/thermalStress.js';
import { intervalSpanMsAt } from '../../src/utils/gridpointSeries.js';

describe('pickDailyPublishedWbgt', () => {
  const time = ['2026-07-01T12:00', '2026-07-01T13:00', '2026-07-01T14:00', '2026-07-02T13:00', '2026-07-03T09:00'];
  it('takes the max per wanted date with its sample index', () => {
    const out = pickDailyPublishedWbgt(time, [80, 88.5, 85, 70, 99], ['2026-07-01', '2026-07-02']);
    expect(out.get('2026-07-01')).toEqual({ time: '2026-07-01T13:00', wbgtF: 88.5, sampleIndex: 1 });
    expect(out.get('2026-07-02')).toEqual({ time: '2026-07-02T13:00', wbgtF: 70, sampleIndex: 3 });
  });
  it('ignores dates not wanted', () => {
    expect(pickDailyPublishedWbgt(time, [80, 88.5, 85, 70, 99], ['2026-07-02']).has('2026-07-01')).toBe(false);
    expect(pickDailyPublishedWbgt(time, [80, 88.5, 85, 70, 99], ['2026-07-02']).has('2026-07-03')).toBe(false);
  });
  it('ties go to the earliest hour', () => {
    const out = pickDailyPublishedWbgt(time, [88, 88, 88, null, null], ['2026-07-01']);
    expect(out.get('2026-07-01')?.sampleIndex).toBe(0);
  });
  it('skips null and non-finite, and omits a date with no usable hour', () => {
    const out = pickDailyPublishedWbgt(time, [null, NaN, 75, null, null], ['2026-07-01', '2026-07-02']);
    expect(out.get('2026-07-01')).toEqual({ time: '2026-07-01T14:00', wbgtF: 75, sampleIndex: 2 });
    expect(out.has('2026-07-02')).toBe(false);
  });
  it('keeps two samples sharing one wall-clock key apart by index', () => {
    const t = ['2026-11-01T01:00', '2026-11-01T01:00'];
    const out = pickDailyPublishedWbgt(t, [70, 72], ['2026-11-01']);
    expect(out.get('2026-11-01')?.sampleIndex).toBe(1);
  });
  it('exports the 24 h bound as 86 400 000 ms', () => {
    expect(NWS_WBGT_MAX_INTERVAL_MS).toBe(86_400_000);
  });
});

describe('intervalSpanMsAt', () => {
  const t = Date.parse('2026-07-01T12:00:00Z');
  const one = (d: string) => ({ values: [{ validTime: `2026-07-01T12:00:00+00:00/${d}`, value: 1 }] });
  it.each([
    ['PT1H', 3_600_000], ['PT5H', 18_000_000], ['P1D', 86_400_000], ['P1DT1M', 86_460_000], ['P7DT20H', 676_800_000]
  ])('reads %s', (d, ms) => {
    expect(intervalSpanMsAt(one(d), t)).toBe(ms);
  });
  it('gives null with no containing interval (end exclusive)', () => {
    expect(intervalSpanMsAt(one('PT1H'), t + 3_600_000)).toBeNull();
    expect(intervalSpanMsAt(one('PT1H'), t - 1)).toBeNull();
  });
  it('reads a null-valued interval and skips a malformed validTime', () => {
    const s = { values: [
      { validTime: 'garbage', value: 1 },
      { validTime: '2026-07-01T12:00:00+00:00/PT2H', value: null }
    ] };
    expect(intervalSpanMsAt(s, t)).toBe(7_200_000);
  });
  it('gives null for an absent series', () => {
    expect(intervalSpanMsAt(undefined, t)).toBeNull();
  });
});
