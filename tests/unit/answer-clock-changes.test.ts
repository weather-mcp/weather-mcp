/** The other half of the zone sweep of `answer-clock.test.ts`: answers that cross the changes of spring and autumn. */
import { describe, it, expect } from 'vitest';
import { sweepZones } from '../helpers/answerClockSweep.js';

describe('every zone that Node knows, 16 days over a season of clock changes', () => {
  it.each(['2027-03-12', '2027-10-28'])('asked on %s', { timeout: 60_000 }, day => {
    const { wrong, rows } = sweepZones(day);
    expect(wrong).toEqual([]);
    expect(rows).toBeGreaterThan(150_000);
  });
});
