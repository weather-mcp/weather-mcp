/**
 * `collapseAgreeingCapCopies` and `agreeingCapIdentityKeys` (`src/utils/capActiveFilter.ts`): the
 * shared rule that merges copies of one CAP message (equal `sender`, `identifier`, `sent`) only
 * when every copy agrees on its lifecycle signature (`expires`, `msgType`, `status`, `references`,
 * `referenceIdentities`, `onset`, `responseType`). Pure, no mocks, no network.
 *
 * Each row tells apart a design alternative the plan rejected (G32): the per-field rows fail a
 * signature that drops a field (the `responseType` row is the one MeteoAlarm's old list missed),
 * the disagreement rows fail a first-wins merge (`collapseCapIdentityDuplicates`), and the A, A, B
 * row fails a pairwise agreement test.
 */

import { describe, it, expect } from 'vitest';
import {
  agreeingCapIdentityKeys,
  capIdentityKey,
  collapseAgreeingCapCopies,
  type CapCopyFields
} from '../../src/utils/capActiveFilter.js';

interface TestRecord extends CapCopyFields {
  /** Distinguishes copies in assertions; not a lifecycle field. */
  label: string;
  areas: string[];
}

const SENDER = 'smn@example.gob.ar';
const SENT = '2026-12-09T09:00:00-03:00';

/** Every field explicit: an absent field is set by an explicit override (G95). */
function makeRecord(overrides: Partial<TestRecord>): TestRecord {
  return {
    label: 'copy',
    areas: ['area-1'],
    identifier: 'MSG-1',
    sender: SENDER,
    sent: SENT,
    status: 'Actual',
    msgType: 'Alert',
    expires: '2099-01-01T00:00:00Z',
    references: [],
    referenceIdentities: [],
    onset: '2026-12-09T12:00:00-03:00',
    responseType: ['Prepare'],
    ...overrides
  };
}

/** Records each call, then unions the areas into a new record (never mutates). */
function recordingMerge(): {
  calls: Array<[string, string]>;
  merge: (merged: TestRecord, duplicate: TestRecord) => TestRecord;
} {
  const calls: Array<[string, string]> = [];
  return {
    calls,
    merge: (merged, duplicate) => {
      calls.push([merged.label, duplicate.label]);
      return {
        ...merged,
        label: `${merged.label}+${duplicate.label}`,
        areas: [...merged.areas, ...duplicate.areas]
      };
    }
  };
}

const DIFFERENCES: Array<[keyof CapCopyFields, Partial<TestRecord>]> = [
  ['expires', { expires: '2020-01-01T00:00:00Z' }],
  ['msgType', { msgType: 'Update' }],
  ['status', { status: 'Exercise' }],
  ['references', { references: ['MSG-0'] }],
  ['referenceIdentities', { referenceIdentities: [{ identifier: 'MSG-0', sender: SENDER, sent: SENT }] }],
  ['onset', { onset: '2026-12-10T12:00:00-03:00' }],
  ['responseType', { responseType: ['AllClear'] }]
];

describe('collapseAgreeingCapCopies: a group that disagrees on one field passes through', () => {
  for (const [field, difference] of DIFFERENCES) {
    it(`two copies differing only in ${field} stay two records, in input order`, () => {
      const first = makeRecord({ label: 'first', areas: ['north'] });
      const second = makeRecord({ label: 'second', areas: ['south'], ...difference });
      const input = [first, second];
      const { calls, merge } = recordingMerge();

      const out = collapseAgreeingCapCopies(input, merge);

      expect(out).toEqual(input);
      expect(out[0]).toBe(first);
      expect(out[1]).toBe(second);
      expect(calls).toEqual([]);
      expect(agreeingCapIdentityKeys(input).size).toBe(0);
    });
  }

  it('the same responseType entries in a different order count as a disagreement', () => {
    const first = makeRecord({ label: 'first', responseType: ['Prepare', 'Monitor'] });
    const second = makeRecord({ label: 'second', responseType: ['Monitor', 'Prepare'] });
    const out = collapseAgreeingCapCopies([first, second], recordingMerge().merge);
    expect(out).toEqual([first, second]);
  });
});

describe('collapseAgreeingCapCopies: an agreeing group merges', () => {
  it('an agreeing pair becomes one record at the first position, built by merge; a record between stays put', () => {
    const first = makeRecord({ label: 'first', areas: ['north'] });
    const between = makeRecord({ label: 'between', identifier: 'MSG-2', areas: ['east'] });
    const second = makeRecord({ label: 'second', areas: ['south'] });
    const { calls, merge } = recordingMerge();

    const out = collapseAgreeingCapCopies([first, between, second], merge);

    expect(out).toHaveLength(2);
    expect(out[0].label).toBe('first+second');
    expect(out[0].areas).toEqual(['north', 'south']);
    expect(out[1]).toBe(between);
    expect(calls).toEqual([['first', 'second']]);
  });

  it('merge runs in array order as merge(merged so far, next) for a three-copy group', () => {
    const a = makeRecord({ label: 'a', areas: ['1'] });
    const b = makeRecord({ label: 'b', areas: ['2'] });
    const c = makeRecord({ label: 'c', areas: ['3'] });
    const { calls, merge } = recordingMerge();

    const out = collapseAgreeingCapCopies([a, b, c], merge);

    expect(calls).toEqual([
      ['a', 'b'],
      ['a+b', 'c']
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].label).toBe('a+b+c');
    expect(out[0].areas).toEqual(['1', '2', '3']);
  });
});

describe('collapseAgreeingCapCopies: agreement is per group, not per pair', () => {
  it('a group of A, A, B passes through whole: none of the three is merged', () => {
    const a1 = makeRecord({ label: 'a1' });
    const a2 = makeRecord({ label: 'a2' });
    const b = makeRecord({ label: 'b', expires: '2020-01-01T00:00:00Z' });
    const input = [a1, a2, b];
    const { calls, merge } = recordingMerge();

    const out = collapseAgreeingCapCopies(input, merge);

    expect(out).toEqual(input);
    expect(out[0]).toBe(a1);
    expect(out[1]).toBe(a2);
    expect(out[2]).toBe(b);
    expect(calls).toEqual([]);
  });
});

describe('collapseAgreeingCapCopies: a record without the full triple is never grouped', () => {
  for (const [missing, overrides] of [
    ['sender', { sender: undefined }],
    ['sent', { sent: undefined }]
  ] as Array<[string, Partial<TestRecord>]>) {
    it(`two otherwise equal records with no ${missing} stay two records`, () => {
      const first = makeRecord({ label: 'first', ...overrides });
      const second = makeRecord({ label: 'second', ...overrides });
      const input = [first, second];
      const { calls, merge } = recordingMerge();

      const out = collapseAgreeingCapCopies(input, merge);

      expect(out).toEqual(input);
      expect(out[0]).toBe(first);
      expect(out[1]).toBe(second);
      expect(calls).toEqual([]);
    });
  }
});

describe('agreeingCapIdentityKeys', () => {
  it('holds the agreeing key and excludes a singleton, a disagreeing group and a record with no triple', () => {
    const agreeA = makeRecord({ label: 'agree-a', identifier: 'AGREE' });
    const agreeB = makeRecord({ label: 'agree-b', identifier: 'AGREE' });
    const single = makeRecord({ label: 'single', identifier: 'SINGLE' });
    const disagreeA = makeRecord({ label: 'disagree-a', identifier: 'DISAGREE' });
    const disagreeB = makeRecord({ label: 'disagree-b', identifier: 'DISAGREE', msgType: 'Cancel' });
    const noTripleA = makeRecord({ label: 'no-triple-a', identifier: 'NOTRIPLE', sent: undefined });
    const noTripleB = makeRecord({ label: 'no-triple-b', identifier: 'NOTRIPLE', sent: undefined });

    const keys = agreeingCapIdentityKeys([agreeA, single, disagreeA, noTripleA, agreeB, disagreeB, noTripleB]);

    expect([...keys]).toEqual([capIdentityKey(agreeA)]);
    expect(keys.has(capIdentityKey(single) as string)).toBe(false);
    expect(keys.has(capIdentityKey(disagreeA) as string)).toBe(false);
  });
});

describe('collapseAgreeingCapCopies: no mutation', () => {
  it('leaves the input array and every record unchanged', () => {
    const first = makeRecord({ label: 'first', areas: ['north'] });
    const second = makeRecord({ label: 'second', areas: ['south'] });
    const other = makeRecord({ label: 'other', identifier: 'MSG-9', expires: '2020-01-01T00:00:00Z' });
    const otherCopy = makeRecord({ label: 'other-copy', identifier: 'MSG-9' });
    const input = [first, other, second, otherCopy];
    const snapshot = structuredClone(input);
    const order = [...input];

    collapseAgreeingCapCopies(input, recordingMerge().merge);

    expect(input).toEqual(snapshot);
    expect(input).toHaveLength(4);
    input.forEach((record, index) => expect(record).toBe(order[index]));
  });
});
