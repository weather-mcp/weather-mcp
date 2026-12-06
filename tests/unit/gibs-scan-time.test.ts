import { afterEach, describe, expect, it } from 'vitest';
import {
  GIBS_SCAN_TIME_HEADER,
  SCAN_TIME_FUTURE_SKEW_MS,
  SCAN_TIME_MAX_CHARS,
  compositeScanTimeSentence,
  parseLayerTimeActual,
  singleFrameScanTimeLine,
  summarizeScanTimes,
} from '../../src/utils/gibsScanTime.js';

const NOW = Date.UTC(2026, 11, 6, 8, 20, 0);
const T1 = new Date('2026-12-06T08:10:00Z');
const T2 = new Date('2026-12-06T08:20:00Z');

describe('constants (G160: literals)', () => {
  it('pins the header, skew and length', () => {
    expect(GIBS_SCAN_TIME_HEADER).toBe('layer-time-actual');
    expect(SCAN_TIME_FUTURE_SKEW_MS).toBe(300000);
    expect(SCAN_TIME_MAX_CHARS).toBe(64);
  });
});

describe('parseLayerTimeActual', () => {
  it('reads the live shape', () => {
    expect(parseLayerTimeActual('2026-12-06T08:10:00Z', NOW)?.toISOString()).toBe('2026-12-06T08:10:00.000Z');
  });

  it.each([
    ['milliseconds', '2026-12-06T08:10:00.000Z'],
    ['offset', '2026-12-06T08:10:00+00:00'],
    ['lower-case t', '2026-12-06t08:10:00Z'],
    ['lower-case z', '2026-12-06T08:10:00z'],
    ['space separator', '2026-12-06 08:10:00Z'],
    ['trailing space', '2026-12-06T08:10:00Z '],
    ['65 characters', '2026-12-06T08:10:00Z' + ' '.repeat(45)],
    ['month 13', '2026-13-06T08:10:00Z'],
    ['day 32', '2026-12-32T08:10:00Z'],
    ['hour 24', '2026-12-06T24:10:00Z'],
    ['minute 60', '2026-12-06T08:60:00Z'],
    ['second 60', '2026-12-06T08:10:60Z'],
    ['month 0', '2026-00-06T08:10:00Z'],
    ['day 0', '2026-12-00T08:10:00Z'],
    ['2026-02-30', '2026-02-30T08:10:00Z'],
    ['year 0050', '0050-01-01T00:00:00Z'],
    ['empty', ''],
  ])('refuses %s', (_label, value) => {
    expect(parseLayerTimeActual(value, NOW)).toBeNull();
  });

  it('refuses non-strings', () => {
    expect(parseLayerTimeActual(['2026-12-06T08:10:00Z'], NOW)).toBeNull();
    expect(parseLayerTimeActual(0, NOW)).toBeNull();
    expect(parseLayerTimeActual(null, NOW)).toBeNull();
    expect(parseLayerTimeActual(undefined, NOW)).toBeNull();
  });

  it('accepts exactly now + 5 min and refuses one second more', () => {
    expect(parseLayerTimeActual('2026-12-06T08:25:00Z', NOW)?.getTime()).toBe(Date.UTC(2026, 11, 6, 8, 25, 0));
    expect(parseLayerTimeActual('2026-12-06T08:25:01Z', NOW)).toBeNull();
  });

  describe('time zone independence (G162)', () => {
    const original = process.env.TZ;
    afterEach(() => {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    });

    it('equals the UTC answer under America/New_York', () => {
      const utc = parseLayerTimeActual('2026-03-08T07:30:00Z', Date.UTC(2026, 2, 8, 8, 0, 0))?.getTime();
      process.env.TZ = 'America/New_York';
      expect(new Date('2024-03-05').getDate()).toBe(4);
      const ny = parseLayerTimeActual('2026-03-08T07:30:00Z', Date.UTC(2026, 2, 8, 8, 0, 0))?.getTime();
      expect(ny).toBe(utc);
      expect(ny).toBe(1772955000000);
    });
  });
});

describe('summarizeScanTimes', () => {
  it('is none for an empty list', () => {
    expect(summarizeScanTimes([])).toEqual({ kind: 'none' });
  });
  it('is none when any entry is null', () => {
    expect(summarizeScanTimes([T1, null])).toEqual({ kind: 'none' });
  });
  it('is single when all agree', () => {
    expect(summarizeScanTimes([T1, new Date(T1.getTime())])).toEqual({ kind: 'single', at: T1 });
  });
  it('is a range for a non-uniform list', () => {
    expect(summarizeScanTimes([T1, T2, T1])).toEqual({ kind: 'range', earliest: T1, latest: T2 });
  });
  it('orders the range whatever the input order', () => {
    expect(summarizeScanTimes([T2, T1])).toEqual({ kind: 'range', earliest: T1, latest: T2 });
  });
});

describe('singleFrameScanTimeLine', () => {
  const prefix = '**Scan time:** 2026-12-06T08:10:00.000Z (about ';
  const suffix = ' min old, as the tile service reported when this answer was made)';
  it('reads 0 min at zero age', () => {
    expect(singleFrameScanTimeLine(T1, new Date('2026-12-06T08:10:00Z'))).toBe(`${prefix}0${suffix}`);
  });
  it('floors 59.9 s to 0', () => {
    expect(singleFrameScanTimeLine(T1, new Date('2026-12-06T08:10:59.900Z'))).toBe(`${prefix}0${suffix}`);
  });
  it('reads 66 min', () => {
    expect(singleFrameScanTimeLine(T1, new Date('2026-12-06T09:16:00Z'))).toBe(`${prefix}66${suffix}`);
  });
  it('reads 0 min for a time 2 min in the future', () => {
    expect(singleFrameScanTimeLine(T1, new Date('2026-12-06T08:08:00Z'))).toBe(`${prefix}0${suffix}`);
  });
  it('says not reported for null and undefined', () => {
    expect(singleFrameScanTimeLine(null, T2)).toBe('**Scan time:** not reported by the tile service');
    expect(singleFrameScanTimeLine(undefined, T2)).toBe('**Scan time:** not reported by the tile service');
  });
});

describe('compositeScanTimeSentence', () => {
  it('names one time', () => {
    expect(compositeScanTimeSentence({ kind: 'single', at: T1 })).toBe('Scan time 2026-12-06T08:10:00.000Z.');
  });
  it('names a range', () => {
    expect(compositeScanTimeSentence({ kind: 'range', earliest: T1, latest: T2 })).toBe(
      'Scan times 2026-12-06T08:10:00.000Z to 2026-12-06T08:20:00.000Z (the tiles come from different scans).',
    );
  });
  it('says not reported for none and undefined', () => {
    expect(compositeScanTimeSentence({ kind: 'none' })).toBe('The tile service did not report the scan time.');
    expect(compositeScanTimeSentence(undefined)).toBe('The tile service did not report the scan time.');
  });
});

describe('non-finite inputs (diff review F5)', () => {
  const BAD = new Date(Number.NaN);
  const NOT_REPORTED_LINE = '**Scan time:** not reported by the tile service';
  const NOT_REPORTED_SENTENCE = 'The tile service did not report the scan time.';

  it('parseLayerTimeActual refuses a non-finite now', () => {
    expect(parseLayerTimeActual('2099-01-01T00:00:00Z', Number.NaN)).toBeNull();
    expect(parseLayerTimeActual('2026-12-06T08:10:00Z', Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('summarizeScanTimes treats an Invalid Date entry as no time', () => {
    expect(summarizeScanTimes([BAD, T1])).toEqual({ kind: 'none' });
    expect(summarizeScanTimes([T1, BAD])).toEqual({ kind: 'none' });
  });

  it('singleFrameScanTimeLine reads an Invalid Date as not reported', () => {
    expect(singleFrameScanTimeLine(BAD, T2)).toBe(NOT_REPORTED_LINE);
    expect(singleFrameScanTimeLine(T1, BAD)).toBe(NOT_REPORTED_LINE);
  });

  it('compositeScanTimeSentence reads an Invalid Date as not reported', () => {
    expect(compositeScanTimeSentence({ kind: 'single', at: BAD })).toBe(NOT_REPORTED_SENTENCE);
    expect(compositeScanTimeSentence({ kind: 'range', earliest: BAD, latest: T2 })).toBe(NOT_REPORTED_SENTENCE);
    expect(compositeScanTimeSentence({ kind: 'range', earliest: T1, latest: BAD })).toBe(NOT_REPORTED_SENTENCE);
  });
});
