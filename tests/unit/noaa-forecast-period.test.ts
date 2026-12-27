/** Which NWS forecast entries at the start of a stored list have ended (src/utils/noaaForecastPeriod.ts). */

import { afterEach, describe, expect, it } from 'vitest';
import { DateTime, Settings } from 'luxon';
import { withoutEndedPeriods } from '../../src/utils/noaaForecastPeriod.js';

const NOW = Date.UTC(2026, 11, 27, 4, 3); // 22:03 in Birmingham, AL
const ending = (endTime: unknown, name = 'x') => ({ name, endTime });
const RUNNING = ending('2026-12-26T23:00:00-06:00', 'running');
const LATER = ending('2026-12-27T00:00:00-06:00', 'later');
const ENDED = ending('2026-12-26T22:00:00-06:00', 'ended');

describe('withoutEndedPeriods', () => {
  it('drops an end at or before now, and keeps one a millisecond after it', () => {
    const entries = [ending('2026-12-27T04:03:00Z', 'first'), LATER];
    expect(withoutEndedPeriods(entries, NOW - 1)).toEqual(entries);
    expect(withoutEndedPeriods(entries, NOW)).toEqual([LATER]);
    expect(withoutEndedPeriods(entries, NOW + 1)).toEqual([LATER]);
  });

  it('drops the leading run only: an ended entry behind a running one stays', () => {
    const earlier = ending('2026-12-26T21:00:00-06:00', 'earlier');
    expect(withoutEndedPeriods([earlier, ENDED, RUNNING, LATER], NOW)).toEqual([RUNNING, LATER]);
    expect(withoutEndedPeriods([RUNNING, ENDED, LATER], NOW)).toEqual([RUNNING, ENDED, LATER]);
    expect(withoutEndedPeriods([ENDED, RUNNING, ENDED, LATER], NOW)).toEqual([RUNNING, ENDED, LATER]);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['an empty object', {}],
    ['a string', '2026-12-26T21:00:00-06:00'],
    ['a list', []],
    ['an empty end', ending('')],
    ['an end that is a number', ending(0)],
    ['a date only', ending('2026-12-20')],
    ['no offset', ending('2026-12-20T21:00:00')],
    ['a clock time only', ending('21:00:00-06:00')],
  ])('stops at an entry with no sure end: %s', (_name, first) => {
    expect(withoutEndedPeriods([first, ENDED, RUNNING], NOW)).toEqual([first, ENDED, RUNNING]);
  });

  it('does not take 30 February for 2 March', () => {
    const entries = [ending('2026-02-30T18:00:00-06:00'), ending('2026-03-04T06:00:00-06:00')];
    expect(withoutEndedPeriods(entries, Date.UTC(2026, 2, 3, 12))).toEqual(entries);
  });

  it('compares instants, whatever the offset', () => {
    expect(withoutEndedPeriods([ending('2026-12-27T04:00:00Z'), RUNNING], NOW)).toEqual([RUNNING]);
    expect(withoutEndedPeriods([ending('2026-12-26T22:00:00-06:00'), RUNNING], NOW)).toEqual([RUNNING]);
    expect(withoutEndedPeriods([ending('2026-12-27T05:00:00Z'), LATER], NOW)).toHaveLength(2);
  });

  it('tells the two 1 AM hours of 1 November apart', () => {
    const firstHour = ending('2026-11-01T01:00:00-05:00', 'midnight hour');
    const secondHour = ending('2026-11-01T01:00:00-06:00', 'first 1 AM hour');
    expect(withoutEndedPeriods([firstHour, secondHour], Date.UTC(2026, 10, 1, 6, 30))).toEqual([secondHour]);
  });

  it('keeps every entry when all have ended, and an empty list empty', () => {
    const all = [ENDED, ending('2026-12-26T22:01:00-06:00')];
    expect(withoutEndedPeriods(all, NOW)).toEqual(all);
    expect(withoutEndedPeriods([], NOW)).toEqual([]);
  });

  it('does not change its input', () => {
    const entries = Object.freeze([Object.freeze({ ...ENDED }), Object.freeze({ ...RUNNING })]);
    expect(withoutEndedPeriods(entries, NOW)).toEqual([RUNNING]);
    expect(entries).toEqual([ENDED, RUNNING]);
  });

  describe('an end without an offset, on computers in two zones', () => {
    const original = process.env.TZ;
    afterEach(() => {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
      Settings.resetCaches();
    });

    it.each([
      ['Pacific/Kiritimati', 27],
      ['Pacific/Pago_Pago', 26],
    ])('%s: it stays', (zone, day) => {
      process.env.TZ = zone;
      Settings.resetCaches();
      expect(DateTime.fromMillis(NOW).day).toBe(day); // the switch took effect (G303)
      const entries = [ending('2026-12-27T04:00:00'), RUNNING];
      expect(withoutEndedPeriods(entries, NOW)).toEqual(entries);
    });
  });
});
