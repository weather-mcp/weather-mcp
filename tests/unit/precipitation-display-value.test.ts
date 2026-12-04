import { describe, it, expect } from 'vitest';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import { formatPrecipFromMm, precipitationDisplayValue } from '../../src/utils/unitFormat.js';

describe('precipitationDisplayValue', () => {
  it('imperial: 0.12 mm shows 0, 0.13 mm shows 0.01', () => {
    expect(precipitationDisplayValue(0.12, IMPERIAL_PREFERENCES)).toBe(0);
    expect(precipitationDisplayValue(0.13, IMPERIAL_PREFERENCES)).toBe(0.01);
  });

  it('metric: 0.04 mm shows 0, 0.05 mm shows 0.1 (toFixed of the binary value)', () => {
    expect(precipitationDisplayValue(0.04, METRIC_PREFERENCES)).toBe(0);
    expect(precipitationDisplayValue(0.05, METRIC_PREFERENCES)).toBe(0.1);
  });

  it.each([
    ['imperial', IMPERIAL_PREFERENCES],
    ['metric', METRIC_PREFERENCES]
  ])('%s: equals the number formatPrecipFromMm prints, over 0-50 mm in 0.01 steps', (_n, prefs) => {
    for (let i = 0; i <= 5000; i++) {
      const mm = i / 100;
      expect(precipitationDisplayValue(mm, prefs)).toBe(parseFloat(formatPrecipFromMm(mm, prefs)));
    }
  });
});
