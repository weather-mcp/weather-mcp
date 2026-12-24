/**
 * `countImpossibleExpiries` (`src/utils/capParse.ts`): a warning whose `expires` is at or before its
 * own `sent` is hidden by the expiry rule, so it is counted for 24 hours after `sent`.
 *
 * Pure: hand-built records, fixed `now`. Times are literals and never read the exported constant
 * (G160). References are full `sender,identifier,sent` triples that name their target (G239).
 */

import { describe, it, expect } from 'vitest';
import {
  IMPOSSIBLE_EXPIRY_NOTICE_MS,
  countImpossibleExpiries,
  filterActiveCapWarnings,
  judgeActiveCapWarnings
} from '../../src/utils/capParse.js';
import type { NationalCapWarning } from '../../src/types/cap.js';

const SENDER = 'forecaster@example.invalid';
const NOW = new Date('2026-12-16T12:00:00Z');

const SENT = '2026-12-16T10:00:00+00:00';
/** Before `SENT`: the dates of an earlier warning. */
const EARLY_EXPIRES = '2026-12-15T18:00:00+00:00';
const IN_FORCE = '2026-12-17T10:00:00+00:00';
const ENDED = '2026-12-16T11:30:00+00:00';

/** The message under test: sent two hours ago, with an expiry on the day before. */
function early(overrides: Partial<NationalCapWarning> = {}): NationalCapWarning {
  return {
    identifier: 'early-1',
    sender: SENDER,
    sent: SENT,
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    expires: EARLY_EXPIRES,
    areaDesc: ['Some states'],
    polygons: [],
    countryCode: 'ng',
    ...overrides
  };
}

/** A later message whose reference names `early()` by its full identity. */
function naming(msgType: 'Cancel' | 'Update', expires: string): NationalCapWarning {
  return early({
    identifier: 'later-1',
    sent: '2026-12-16T11:00:00+00:00',
    msgType,
    expires,
    references: ['early-1'],
    referenceIdentities: [{ sender: SENDER, identifier: 'early-1', sent: SENT }]
  });
}

describe('countImpossibleExpiries', () => {
  it('the notice lasts 24 hours', () => {
    expect(IMPOSSIBLE_EXPIRY_NOTICE_MS).toBe(86400000);
  });

  it('the fixture is hidden by the active filter, so only the count can disclose it', () => {
    expect(filterActiveCapWarnings([early()], NOW)).toEqual([]);
  });

  describe('counts 1', () => {
    it('expires before sent', () => {
      expect(countImpossibleExpiries([early()], NOW)).toBe(1);
    });

    it('expires equal to sent, written in another offset', () => {
      expect(countImpossibleExpiries([early({ expires: '2026-12-16T11:00:00+01:00' })], NOW)).toBe(1);
    });

    it('status absent', () => {
      expect(countImpossibleExpiries([early({ status: undefined })], NOW)).toBe(1);
    });

    it('1 ms before 24 hours after sent', () => {
      expect(countImpossibleExpiries([early()], new Date('2026-12-17T09:59:59.999Z'))).toBe(1);
    });

    it('named only by an Update that has itself expired', () => {
      expect(countImpossibleExpiries([early(), naming('Update', ENDED)], NOW)).toBe(1);
    });

    it('beside the correct message, with no reference between them', () => {
      const correct = early({ identifier: 'correct-1', sent: '2026-12-16T10:07:00+00:00', expires: IN_FORCE });
      expect(countImpossibleExpiries([early(), correct], NOW)).toBe(1);
    });

    it('an Update with an impossible expiry of its own', () => {
      expect(countImpossibleExpiries([naming('Update', EARLY_EXPIRES)], NOW)).toBe(1);
    });
  });

  describe('counts 0', () => {
    it('exactly 24 hours after sent', () => {
      expect(countImpossibleExpiries([early()], new Date('2026-12-17T10:00:00.000Z'))).toBe(0);
    });

    it('an empty list', () => {
      expect(countImpossibleExpiries([], NOW)).toBe(0);
    });

    it.each<[string, Partial<NationalCapWarning>]>([
      ['expires after sent, now past', { expires: ENDED }],
      ['expires after sent, still in force', { expires: IN_FORCE }],
      ['no expires', { expires: undefined }],
      ['unparseable expires', { expires: 'soon' }],
      ['no sent', { sent: undefined }],
      ['unparseable sent', { sent: 'today' }],
      ['sent and expires both in the future', { sent: '2026-12-16T15:00:00Z', expires: '2026-12-16T14:00:00Z' }],
      ['a Test', { status: 'Test' }],
      ['an Exercise', { status: 'Exercise' }],
      ['a Cancel', { msgType: 'Cancel' }],
      ['an AllClear', { responseType: ['AllClear'] }]
    ])('%s', (_name, overrides) => {
      expect(countImpossibleExpiries([early(overrides)], NOW)).toBe(0);
    });

    it('named by a Cancel that has not expired', () => {
      expect(countImpossibleExpiries([early(), naming('Cancel', IN_FORCE)], NOW)).toBe(0);
    });

    it('named by a Cancel that has expired', () => {
      expect(countImpossibleExpiries([early(), naming('Cancel', ENDED)], NOW)).toBe(0);
    });

    it('named by an Update in force', () => {
      expect(countImpossibleExpiries([early(), naming('Update', IN_FORCE)], NOW)).toBe(0);
    });
  });

  // The clock is just after the date that `Date` makes of 30 February, 2 March (G272).
  it.each([
    ['an impossible date', '2026-02-30T10:00:00Z', '2026-03-03T09:00:00Z'],
    ['a time with no zone', '2026-03-02T01:00:00', '2026-03-03T09:00:00Z']
  ])('%s in expires: listed, so not counted as hidden; with an unreadable status, only in unread', (_name, expires, sent) => {
    const warning = early({ expires, sent });
    const now = new Date('2026-03-03T18:00:00Z');
    expect(countImpossibleExpiries([warning], now)).toBe(0);
    expect(filterActiveCapWarnings([warning], now)).toEqual([warning]);

    const bothFaults = early({ expires, sent, status: 'Actu\uFFFDl' });
    expect(judgeActiveCapWarnings([bothFaults], now)).toEqual({ active: [], unread: [bothFaults] });
    expect(countImpossibleExpiries([bothFaults], now)).toBe(0);
    // The control: a certain expiry ends the record, so only this count can disclose it.
    const ended = early({ expires: '2026-03-02T10:00:00Z', sent, status: 'Actu\uFFFDl' });
    expect(countImpossibleExpiries([ended, bothFaults, warning], now)).toBe(1);
  });

  it('a sent with no zone still counts 1', () => {
    expect(countImpossibleExpiries([early({ sent: '2026-12-16T10:00:00' })], NOW)).toBe(1);
  });

  it('a sent on an impossible date still counts 1', () => {
    const warning = early({ sent: '2026-02-30T10:00:00Z', expires: '2026-02-28T10:00:00Z' });
    expect(countImpossibleExpiries([warning], new Date('2026-03-02T18:00:00Z'))).toBe(1);
  });

  it('two candidates count 2', () => {
    expect(countImpossibleExpiries([early(), early({ identifier: 'early-2' })], NOW)).toBe(2);
  });

  it('one candidate that names another does not retire it: each is judged with the rest as published', () => {
    expect(countImpossibleExpiries([early(), naming('Update', EARLY_EXPIRES)], NOW)).toBe(2);
  });

  it('changes neither the array nor its records', () => {
    const list = [early(), naming('Update', ENDED), early({ identifier: 'early-2' })];
    const records = [...list];
    const before = structuredClone(list);
    expect(countImpossibleExpiries(list, NOW)).toBe(2);
    expect(list).toEqual(before);
    expect(list.every((record, index) => record === records[index])).toBe(true);
  });
});
