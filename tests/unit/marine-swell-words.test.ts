/** The words on wind waves and swell beside the sea state: only what the printed heights and period carry. */
import { describe, expect, it } from 'vitest';
import { getSafetyAssessment } from '../../src/utils/marine.js';

const words = (wind: number, swell: number, period?: number) =>
  getSafetyAssessment(1.1, wind, swell, 6.5, period).description.split('.').slice(1).join('.').trim();

describe('the swell words of the sea state line', () => {
  it('say nothing when both heights print as 0.0', () => {
    expect(words(0, 0.04, 1.3)).toBe('');
    expect(words(0.04, 0, 1.3)).toBe('');
  });

  it('give no distant origin to a short swell, by the printed period', () => {
    expect(words(0.1, 0.4, 3.0)).toBe('Conditions dominated by swell.');
    expect(words(0.1, 0.4, 7.94)).toBe('Conditions dominated by swell.');
    expect(words(0.1, 0.4, 7.96)).toBe('Conditions dominated by swell from distant systems.');
  });

  it('are as before for long swell, no period, wind waves and a mixed sea', () => {
    expect(words(0, 0.8, 8.6)).toBe('Conditions dominated by swell from distant systems.');
    expect(words(0, 0.8)).toBe('Conditions dominated by swell from distant systems.');
    expect(words(0.8, 0.1, 3)).toBe('Conditions dominated by local wind waves.');
    expect(words(0.8, 0.8, 3)).toBe('Mixed wind and swell conditions.');
  });
});
