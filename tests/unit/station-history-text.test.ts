import { describe, it, expect } from 'vitest';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import { amountText, monthDay } from '../../src/utils/stationHistoryText.js';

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

describe('monthDay', () => {
  it('drops the leading zero of the day', () => {
    expect(monthDay('2026-01-05')).toBe('Jan 5');
  });

  it('reads the last day of the year', () => {
    expect(monthDay('2026-12-31')).toBe('Dec 31');
  });
});
