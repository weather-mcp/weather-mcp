/**
 * How a CAP `status` is read (`readCapStatus`), and the two lists of `judgeCapLifecycle`: the
 * messages in force, and those that would be in force if their unreadable status were `Actual`
 * (plan-cap-expiry-reading, D1 to D4).
 *
 * Fixed `now`; the expiries are distinct (G13).
 */

import { describe, it, expect } from 'vitest';
import {
  filterCapLifecycle,
  judgeCapLifecycle,
  type CapLifecycleFields
} from '../../src/utils/capActiveFilter.js';
import { readCapStatus } from '../../src/utils/capStatus.js';

const NOW = new Date('2026-12-24T12:00:00Z');
const AN_HOUR_AGO = '2026-12-24T11:00:00Z';
const IN_ONE_HOUR = '2026-12-24T13:00:00Z';
const IN_SIX_HOURS = '2026-12-24T18:00:00Z';

const SENDER = 'met@example.org';
const SENT = '2026-12-24T08:00:00Z';
const DAMAGED = 'Actu\uFFFDl';

/** A record with a full triple. `names` lists the identifiers it refers to, as full triples. */
function record(
  identifier: string,
  status: unknown,
  msgType: string,
  expires: string | undefined,
  names: string[] = []
): CapLifecycleFields {
  return {
    identifier,
    status: status as string | undefined,
    msgType,
    expires,
    sender: SENDER,
    sent: SENT,
    references: names,
    referenceIdentities: names.map(name => ({ sender: SENDER, identifier: name, sent: SENT }))
  };
}

function judge(records: CapLifecycleFields[], now = NOW): { active: string[]; unread: string[] } {
  const { active, unread } = judgeCapLifecycle(records, now);
  return { active: active.map(r => r.identifier), unread: unread.map(r => r.identifier) };
}

const NOT_ACTUAL = ['Test', 'Exercise', 'System', 'Draft'];
const UNREADABLE: Array<[string, unknown]> = [
  ['actual', 'actual'],
  ['ACTUAL', 'ACTUAL'],
  ['TEST', 'TEST'],
  ['a damaged letter', DAMAGED],
  ['Actual with a space', 'Actual '],
  ['empty', ''],
  ['a space', ' '],
  ['null', null],
  ['a list', ['Actual']],
  ['a list of Test', ['Test']],
  ['an object', {}],
  ['zero', 0],
  ['constructor', 'constructor'],
  ['__proto__', '__proto__']
];

describe('readCapStatus', () => {
  it('reads Actual and an absent status as actual', () => {
    expect(readCapStatus('Actual')).toBe('actual');
    expect(readCapStatus(undefined)).toBe('actual');
  });

  it.each(NOT_ACTUAL)('reads %s as not actual', word => {
    expect(readCapStatus(word)).toBe('not-actual');
  });

  it.each(UNREADABLE)('reads %s as unreadable', (_name, value) => {
    expect(readCapStatus(value)).toBe('unreadable');
  });
});

describe('judgeCapLifecycle', () => {
  it.each(UNREADABLE)('puts an Alert and an Update in unread: status %s', (_name, value) => {
    const records = [
      record('live', 'Actual', 'Alert', IN_ONE_HOUR),
      record('a', value, 'Alert', IN_SIX_HOURS),
      record('u', value, 'Update', undefined)
    ];
    expect(judge(records)).toEqual({ active: ['live'], unread: ['a', 'u'] });
  });

  it.each(['Alert', 'Update', 'Cancel'])('gives an unreadable %s no power over the warning it names', msgType => {
    const records = [
      record('live', 'Actual', 'Alert', IN_ONE_HOUR),
      record('x', DAMAGED, msgType, IN_SIX_HOURS, ['live'])
    ];
    expect(judge(records)).toEqual({ active: ['live'], unread: msgType === 'Cancel' ? [] : ['x'] });
  });

  it('gives an unreadable message no power over another unreadable one', () => {
    const records = [
      record('a', DAMAGED, 'Alert', IN_ONE_HOUR),
      record('u', DAMAGED, 'Update', IN_SIX_HOURS, ['a']),
      record('c', DAMAGED, 'Cancel', IN_SIX_HOURS, ['a'])
    ];
    expect(judge(records)).toEqual({ active: [], unread: ['a', 'u'] });
  });

  it('drops an unread message at its expiry', () => {
    const records = [record('a', DAMAGED, 'Alert', IN_ONE_HOUR)];
    expect(judge(records, new Date(Date.parse(IN_ONE_HOUR) - 1)).unread).toEqual(['a']);
    expect(judge(records, new Date(IN_ONE_HOUR)).unread).toEqual([]);
  });

  it('drops an unread message that a readable Cancel names, expired or not', () => {
    for (const expires of [AN_HOUR_AGO, IN_SIX_HOURS]) {
      const records = [
        record('a', DAMAGED, 'Alert', IN_ONE_HOUR),
        record('other', DAMAGED, 'Alert', IN_SIX_HOURS),
        record('c', 'Actual', 'Cancel', expires, ['a'])
      ];
      expect(judge(records)).toEqual({ active: [], unread: ['other'] });
    }
  });

  it('drops an unread message that an Update in force replaces, and not one that an expired Update names', () => {
    const damaged = record('a', DAMAGED, 'Alert', IN_ONE_HOUR);
    expect(judge([damaged, record('u', 'Actual', 'Update', IN_SIX_HOURS, ['a'])])).toEqual({
      active: ['u'],
      unread: []
    });
    expect(judge([damaged, record('u', 'Actual', 'Update', AN_HOUR_AGO, ['a'])])).toEqual({
      active: [],
      unread: ['a']
    });
  });

  it('puts a damaged copy and a good copy of one message in one list each', () => {
    const good = record('a', 'Actual', 'Alert', IN_ONE_HOUR);
    const damaged = record('a', DAMAGED, 'Alert', IN_ONE_HOUR);
    for (const records of [[good, damaged], [damaged, good]]) {
      const { active, unread } = judgeCapLifecycle(records, NOW);
      expect(active).toEqual([good]);
      expect(unread).toEqual([damaged]);
    }
  });

  it.each(NOT_ACTUAL)('puts a %s message in neither list, and it ends nothing', word => {
    const records = [
      record('live', 'Actual', 'Alert', IN_ONE_HOUR),
      record('a', word, 'Alert', IN_SIX_HOURS),
      record('u', word, 'Update', IN_SIX_HOURS, ['live']),
      record('c', word, 'Cancel', IN_SIX_HOURS, ['live'])
    ];
    expect(judge(records)).toEqual({ active: ['live'], unread: [] });
  });

  it('keeps an absent status as Actual, for an Alert and for a Cancel', () => {
    expect(judge([record('a', undefined, 'Alert', IN_ONE_HOUR)])).toEqual({ active: ['a'], unread: [] });
    expect(
      judge([record('a', 'Actual', 'Alert', IN_ONE_HOUR), record('c', undefined, 'Cancel', undefined, ['a'])])
    ).toEqual({ active: [], unread: [] });
  });

  it('gives filterCapLifecycle its active list, with and without textOf', () => {
    const statuses: unknown[] = ['Actual', undefined, 'Test', DAMAGED];
    const textOf = (r: CapLifecycleFields): string => String(r.status);
    let withUnread = 0;
    for (const target of statuses) {
      for (const holder of statuses) {
        for (const msgType of ['Alert', 'Update', 'Cancel']) {
          for (const expires of [AN_HOUR_AGO, IN_ONE_HOUR, undefined]) {
            const records = [
              record('a', target, 'Alert', IN_SIX_HOURS),
              record('a', 'Actual', 'Alert', IN_ONE_HOUR),
              record('h', holder, msgType, expires, ['a'])
            ];
            for (const text of [undefined, textOf]) {
              const { active, unread } = judgeCapLifecycle(records, NOW, text);
              expect(filterCapLifecycle(records, NOW, text)).toEqual(active);
              withUnread += unread.length > 0 ? 1 : 0;
            }
          }
        }
      }
    }
    expect(withUnread).toBeGreaterThan(0);
  });
});
