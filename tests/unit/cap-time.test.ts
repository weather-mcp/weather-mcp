/**
 * `capInstantMs` (`src/utils/capTime.ts`): a CAP time that names exactly one moment gives it in ms, and
 * every other value gives `undefined` (plan-cap-expiry-reading, D11). The moments are literals.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { capInstantMs, isoDatePartRoundTrips } from '../../src/utils/capTime.js';

/** 2026-12-24T10:00:00Z. */
const TEN = 1798106400000;

const READABLE: Array<[string, number]> = [
  ['2026-12-24T10:00:00Z', TEN],
  ['2026-12-24T13:00:00+03:00', TEN],
  ['2026-12-24T13:00:00+0300', TEN],
  ['2026-12-24T05:00:00-05:00', TEN],
  ['2026-12-24T10:00:00-00:00', TEN],
  ['2026-12-24T10:00Z', TEN],
  ['2026-12-24T13:00+0300', TEN],
  ['2026-12-24T10:00:00.250Z', TEN + 250],
  ['2026-12-24T10:00:00.1234567Z', TEN + 123],
  ['2024-02-29T00:00:00Z', 1709164800000],
  ['2026-12-24T24:00:00Z', 1798156800000]
];

const UNREADABLE: unknown[] = [
  '2026-02-30T10:00:00Z',
  '2026-02-29T10:00:00Z',
  '2026-11-31T10:00:00+02:00',
  '2026-13-01T10:00:00Z',
  '2026-00-10T10:00:00Z',
  '2026-12-24T10:00:00',
  '2026-12-24T10:00',
  '2026-12-24',
  '0001-01-01T00:00:00Z',
  '0099-12-31T23:59:59Z',
  '2026-12-24T10:00:60Z',
  '2026-12-24T24:00:01Z',
  '2026-12-24T10:00:00+99:00',
  '2026-12-24T10:00:00+03',
  '2026-12-24t10:00:00Z',
  '2026-12-24T10:00:00z',
  ' 2026-12-24T10:00:00Z',
  '2026-12-24T10:00:00Z ',
  '2026-12-24 10:00:00Z',
  'Thu, 24 Dec 2026 10:00:00 GMT',
  '0',
  '',
  'soon',
  null,
  undefined,
  TEN,
  ['2026-12-24T10:00:00Z'],
  { toString: null }
];

const savedZone = process.env.TZ;

afterEach(() => {
  if (savedZone === undefined) delete process.env.TZ;
  else process.env.TZ = savedZone;
});

describe('capInstantMs', () => {
  it.each(READABLE)('%s', (text, ms) => {
    expect(capInstantMs(text)).toBe(ms);
    expect(Date.parse(text)).toBe(ms);
  });

  it('gives undefined for a value that does not name exactly one moment', () => {
    expect(UNREADABLE.filter(value => capInstantMs(value) !== undefined)).toEqual([]);
  });

  // The control hour shows that the zone really changed (G162).
  it.each([['UTC', 10], ['America/New_York', 15], ['Asia/Tokyo', 1]])(
    'does not read the zone of the server: %s',
    (zone, utcHour) => {
      process.env.TZ = zone;
      expect(new Date('2026-12-24T10:00:00').getUTCHours()).toBe(utcHour);
      expect(capInstantMs('2026-12-24T10:00:00')).toBeUndefined();
      expect(capInstantMs('2026-12-24T13:00:00+03:00')).toBe(TEN);
    }
  );
});

describe('isoDatePartRoundTrips', () => {
  it('accepts a real date and text with no ISO date, and refuses an impossible date', () => {
    expect(isoDatePartRoundTrips('2024-02-29T00:00:00Z')).toBe(true);
    expect(isoDatePartRoundTrips('Thu, 24 Dec 2026 10:00:00 GMT')).toBe(true);
    expect(isoDatePartRoundTrips('2026-02-29')).toBe(false);
  });
});
