/**
 * Tests for Zulu time formatting (src/utils/zuluTime.ts).
 * Run under a non-UTC zone: every field must read the UTC accessors (G162).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { formatZulu, formatZuluRange } from '../../src/utils/zuluTime.js';

let originalTz: string | undefined;

beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'America/New_York';
});

afterAll(() => {
  if (originalTz === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = originalTz;
  }
});

describe('zuluTime', () => {
  it('proves the zone switch took effect (New York sentinel)', () => {
    expect(new Date('2024-03-05').getDate()).toBe(4);
  });

  it('formats an instant from UTC fields, not the process zone', () => {
    expect(formatZulu(Date.UTC(2026, 10, 28, 18, 0))).toBe('2026-11-28 18:00Z');
    // 02:30Z is the previous evening in New York.
    expect(formatZulu(Date.UTC(2026, 0, 1, 2, 30))).toBe('2026-01-01 02:30Z');
  });

  it('pads month, day, hour and minute', () => {
    expect(formatZulu(Date.UTC(2026, 2, 5, 3, 7))).toBe('2026-03-05 03:07Z');
  });

  it('prints the date once for a range on one UTC day', () => {
    expect(formatZuluRange(Date.UTC(2026, 10, 28, 18, 0), Date.UTC(2026, 10, 28, 21, 0))).toBe(
      '2026-11-28 18:00Z to 21:00Z'
    );
  });

  it('prints both dates for a range across midnight UTC', () => {
    expect(formatZuluRange(Date.UTC(2026, 10, 28, 21, 0), Date.UTC(2026, 10, 29, 3, 0))).toBe(
      '2026-11-28 21:00Z to 2026-11-29 03:00Z'
    );
  });

  it('judges "one day" by UTC, not local time', () => {
    // 03:00Z-05:00Z is one UTC day but straddles local midnight in New York (22:00-00:00 the day before).
    expect(formatZuluRange(Date.UTC(2026, 10, 28, 3, 0), Date.UTC(2026, 10, 28, 5, 0))).toBe(
      '2026-11-28 03:00Z to 05:00Z'
    );
  });

  it('returns undefined for a non-finite input, never Invalid Date', () => {
    expect(formatZulu(NaN)).toBeUndefined();
    expect(formatZulu(Infinity)).toBeUndefined();
    expect(formatZulu(8.64e15 + 1)).toBeUndefined();
    expect(formatZuluRange(NaN, 0)).toBeUndefined();
    expect(formatZuluRange(0, NaN)).toBeUndefined();
  });

  it('adds the seconds only when they are asked for and are not 0', () => {
    const at = Date.UTC(2026, 11, 29, 12, 0, 5);
    expect(formatZulu(at)).toBe('2026-12-29 12:00Z');
    expect(formatZulu(at, true)).toBe('2026-12-29 12:00:05Z');
    expect(formatZulu(at - 5000, true)).toBe('2026-12-29 12:00Z');
    expect(formatZuluRange(at, at + 86_400_000, true)).toBe('2026-12-29 12:00:05Z to 2026-12-30 12:00:05Z');
  });
});
