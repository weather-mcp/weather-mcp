import { describe, it, expect } from 'vitest';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import { amountText, monthDay, printsAsZero } from '../../src/utils/stationHistoryText.js';

describe('amountText', () => {
  it('prints zero as zero, not as a smaller-than', () => {
    expect(amountText(0, METRIC_PREFERENCES)).toBe('0.0 mm');
    expect(amountText(0, IMPERIAL_PREFERENCES)).toBe('0.00 in');
  });

  it('prints an ordinary amount in the preferred unit', () => {
    expect(amountText(3.2, METRIC_PREFERENCES)).toBe('3.2 mm');
    // 3.2 / 25.4 = 0.126
    expect(amountText(3.2, IMPERIAL_PREFERENCES)).toBe('0.13 in');
  });

  it('reads a non-zero amount that prints as zero as less than the smallest step', () => {
    // 0.1 mm = 0.0039 in
    expect(amountText(0.1, IMPERIAL_PREFERENCES)).toBe('<0.01 in');
    expect(amountText(0.04, METRIC_PREFERENCES)).toBe('<0.1 mm');
  });

  it('prints an amount just over the first printable step as that step', () => {
    // 0.3 mm = 0.0118 in
    expect(amountText(0.3, IMPERIAL_PREFERENCES)).toBe('0.01 in');
    expect(amountText(0.1, METRIC_PREFERENCES)).toBe('0.1 mm');
  });
});

describe('printsAsZero', () => {
  it.each([
    [0, false, false],
    [0.03, true, true],
    [0.04, true, true],
    [0.06, false, true],
    [0.1, false, true],
    [0.12, false, true],
    [0.13, false, false],
    [4.29, false, false]
  ])('%f mm: metric %s, imperial %s', (mm, metric, imperial) => {
    expect(printsAsZero(mm, METRIC_PREFERENCES)).toBe(metric);
    expect(printsAsZero(mm, IMPERIAL_PREFERENCES)).toBe(imperial);
    // The two can never disagree.
    expect(amountText(mm, METRIC_PREFERENCES).startsWith('<')).toBe(metric);
    expect(amountText(mm, IMPERIAL_PREFERENCES).startsWith('<')).toBe(imperial);
  });
});

describe('monthDay', () => {
  it('drops the leading zero of the day', () => {
    expect(monthDay('2026-01-05')).toBe('Jan 5');
  });

  it('reads the last day of the year', () => {
    expect(monthDay('2026-12-31')).toBe('Dec 31');
  });
});
