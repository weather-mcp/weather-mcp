/**
 * The shared order of a warning list: severity, then expiry, with anything unreadable last.
 * Ranks are literals so that a changed table shows here.
 */

import { describe, it, expect } from 'vitest';
import { capSeverityRank, compareBySeverityThenExpiry } from '../../src/utils/alertOrder.js';

describe('capSeverityRank', () => {
  it.each([
    ['Extreme', 0],
    ['Severe', 1],
    ['Moderate', 2],
    ['Minor', 3],
    ['Unknown', 4],
    ['Catastrophic', 4],
    ['extreme', 4],
    ['', 4],
    ['constructor', 4],
    ['__proto__', 4],
    ['toString', 4],
    [undefined, 4]
  ])('%j ranks %i', (severity, rank) => {
    expect(capSeverityRank(severity)).toBe(rank);
  });

  it.each([[null], [3], [['Extreme']], [{}]])('a non-string %j ranks 4', value => {
    expect(capSeverityRank(value as unknown as string)).toBe(4);
  });
});

const EARLY = '2099-01-01T00:00:00Z';
const LATE = '2099-02-01T00:00:00Z';

function order(a: { severity?: string; expires?: string }, b: { severity?: string; expires?: string }): number[] {
  return [Math.sign(compareBySeverityThenExpiry(a, b)), Math.sign(compareBySeverityThenExpiry(b, a))];
}

const severe = (expires?: string) => ({ severity: 'Severe', expires });

describe('compareBySeverityThenExpiry', () => {
  it('puts the higher severity first, whatever the expiry', () => {
    expect(order({ severity: 'Extreme', expires: LATE }, { severity: 'Minor', expires: EARLY })).toEqual([-1, 1]);
  });

  it('puts a severity named like an object member after Minor', () => {
    expect(order({ severity: 'Minor', expires: LATE }, { severity: 'constructor', expires: EARLY })).toEqual([-1, 1]);
    expect(order({ severity: 'Minor', expires: LATE }, { severity: '__proto__', expires: EARLY })).toEqual([-1, 1]);
  });

  it('puts the earlier expiry first within one severity', () => {
    expect(order(severe(EARLY), severe(LATE))).toEqual([-1, 1]);
  });

  it.each([[undefined], [''], ['soon']])('puts expiry %j after a readable one', expires => {
    expect(order(severe(LATE), severe(expires))).toEqual([-1, 1]);
  });

  it.each([['2099-02-30T00:00:00Z'], ['2099-01-01T00:00:00']])(
    'puts %j, which names no certain moment, after a readable later expiry',
    expires => {
      expect(order(severe('2099-12-31T00:00:00Z'), severe(expires))).toEqual([-1, 1]);
    }
  );

  it.each([
    [EARLY, EARLY],
    [undefined, undefined],
    ['soon', 'later'],
    [undefined, 'soon'],
    ['', undefined],
    ['2099-02-30T00:00:00Z', '2099-01-01T00:00:00']
  ])('gives 0 for expiries %j and %j', (a, b) => {
    expect(compareBySeverityThenExpiry(severe(a), severe(b))).toBe(0);
    expect(compareBySeverityThenExpiry(severe(b), severe(a))).toBe(0);
  });
});
