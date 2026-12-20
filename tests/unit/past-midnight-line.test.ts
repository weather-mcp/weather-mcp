import { describe, it, expect } from 'vitest';
import { pastMidnightLine } from '../../src/utils/pastDays.js';

describe('pastMidnightLine', () => {
  it('gives the whole line, with its trailing blank line, when days were dropped and the answer is short', () => {
    expect(pastMidnightLine(1, 4, 5)).toBe(
      '*This forecast was loaded before midnight local time, so it covers 4 of the 5 days requested.*\n\n',
    );
  });

  it.each([
    ['an undefined count', undefined, 4, 5],
    ['a count of 0', 0, 4, 5],
    ['a full answer', 1, 5, 5],
  ])('gives an empty string for %s', (_label, dropped, shown, days) => {
    expect(pastMidnightLine(dropped, shown, days)).toBe('');
  });
});
