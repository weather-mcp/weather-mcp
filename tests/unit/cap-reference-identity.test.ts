/**
 * CAP `Cancel` / `Update` retire by message identity (`sender`, `identifier`,
 * `sent`), not bare identifier — `filterCapLifecycle` and `parseCapReferences`
 * in `src/utils/capActiveFilter.ts` (plan-cap-reference-identity, contracts
 * C1-C14).
 *
 * Hand-built records with `referenceIdentities` set, plus bare-path cases
 * (no `referenceIdentities`, so `references` is read as bare identifiers).
 * Every record carries a distinct `tag`, so copies that share an identity
 * stay tellable apart; each assertion names the whole survivor list.
 * Fixed `now`; distinct expiries.
 */

import { describe, it, expect, vi } from 'vitest';

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: vi.fn(),
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import {
  filterCapLifecycle,
  parseCapReferences,
  type CapLifecycleFields,
  type CapReference
} from '../../src/utils/capActiveFilter.js';
import { parseReferences as parseReferencesNational } from '../../src/utils/capParse.js';
import { parseReferences as parseReferencesMeteoAlarm } from '../../src/services/meteoalarm.js';

const NOW = new Date('2026-11-11T12:00:00Z');
const IN_ONE_HOUR = '2026-11-11T13:00:00Z';
const IN_SIX_HOURS = '2026-11-11T18:00:00Z';
const IN_TWO_DAYS = '2026-11-13T12:00:00Z';
const AN_HOUR_AGO = '2026-11-11T11:00:00Z';

const S1 = 'smn@smn.gob.ar';
const S2 = 'other-issuer@example.org';
const T0 = '2026-11-11T08:00:00-03:00';
const T1 = '2026-11-11T09:00:00-03:00';
const T2 = '2026-11-11T10:00:00-03:00';
const T9 = '2026-11-11T11:30:00-03:00';

interface Rec extends CapLifecycleFields {
  tag: string;
}

/** One record; every lifecycle field stated by the caller. */
function rec(fields: {
  tag: string;
  identifier: string;
  msgType: string;
  expires: string | undefined;
  sender?: string;
  sent?: string;
  status?: string;
  references?: string[];
  referenceIdentities?: CapReference[];
}): Rec {
  const record: Rec = {
    tag: fields.tag,
    identifier: fields.identifier,
    msgType: fields.msgType,
    expires: fields.expires,
    status: fields.status,
    references: fields.references ?? (fields.referenceIdentities ?? []).map(r => r.identifier)
  };
  if (fields.sender !== undefined) record.sender = fields.sender;
  if (fields.sent !== undefined) record.sent = fields.sent;
  if (fields.referenceIdentities !== undefined) record.referenceIdentities = fields.referenceIdentities;
  return record;
}

function survivors(records: Rec[]): string[] {
  return filterCapLifecycle(records, NOW).map(r => r.tag);
}

describe('parseCapReferences', () => {
  it('parses one, two, three and more-than-three part entries', () => {
    expect(parseCapReferences('X1 S,X2 S,X3,T S,X4,T,extra')).toEqual([
      { identifier: 'X1' },
      { sender: 'S', identifier: 'X2' },
      { sender: 'S', identifier: 'X3', sent: 'T' },
      { sender: 'S', identifier: 'X4' }
    ]);
  });

  it('treats an empty part as absent, never the empty string', () => {
    expect(parseCapReferences(',X1,T S,X2, ,X3,')).toEqual([
      { identifier: 'X1', sent: 'T' },
      { sender: 'S', identifier: 'X2' },
      { identifier: 'X3' }
    ]);
  });

  it('skips an entry with no identifier, and empty or absent input', () => {
    expect(parseCapReferences('S,,T ,, X')).toEqual([{ identifier: 'X' }]);
    expect(parseCapReferences('')).toEqual([]);
    expect(parseCapReferences('   ')).toEqual([]);
    expect(parseCapReferences(undefined)).toEqual([]);
  });

  it('splits on any whitespace run, trimmed', () => {
    expect(parseCapReferences('\n  S,X1,T\t\tS,X2,T  \n')).toEqual([
      { sender: 'S', identifier: 'X1', sent: 'T' },
      { sender: 'S', identifier: 'X2', sent: 'T' }
    ]);
  });

  // C11 — identifier parity with both parseReferences copies.
  const PARITY_TABLE: Array<string | undefined> = [
    undefined,
    '',
    '   ',
    'X',
    'S,X',
    'S,X,T',
    'S,X,T,extra',
    'S,X,T,extra,more',
    ',X,T',
    'S,,T',
    ',,',
    ',',
    'S,X,',
    'X1 X2',
    'S,X1,T S2,X2,T2',
    '  S,X1,T\n\tS,X2,T  ',
    'a,b,c d,e f',
    `${S1},AR-1,${T0} ${S2},AR-1,${T1} AR-2`,
    'https://www.metoffice.gov.uk/,v1,2026-08-13T09:20:02+00:00'
  ];

  it.each(PARITY_TABLE.map(input => [JSON.stringify(input), input]))(
    'C11: identifiers equal both parseReferences copies for %s',
    (_label, input) => {
      const identifiers = parseCapReferences(input).map(r => r.identifier);
      expect(identifiers).toEqual(parseReferencesNational(input));
      expect(identifiers).toEqual(parseReferencesMeteoAlarm(input));
    }
  );
});

describe('filterCapLifecycle — retire by message identity', () => {
  it('C1: a cross-issuer Cancel retires only the message its triple names', () => {
    const records = [
      rec({ tag: 'S1-X', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sender: S1, sent: T0 }),
      rec({ tag: 'S2-X', identifier: 'X', msgType: 'Alert', expires: IN_TWO_DAYS, sender: S2, sent: T0 }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ sender: S1, identifier: 'X', sent: T0 }]
      })
    ];
    expect(survivors(records)).toEqual(['S2-X']);
  });

  it('C2: an Update that reuses its identifier retires the earlier message and survives', () => {
    const records = [
      rec({ tag: 'X@t0', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sender: S1, sent: T0 }),
      rec({
        tag: 'X@t1',
        identifier: 'X',
        msgType: 'Update',
        expires: IN_TWO_DAYS,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ sender: S1, identifier: 'X', sent: T0 }]
      })
    ];
    expect(survivors(records)).toEqual(['X@t1']);
  });

  it('C2: along a three-message chain with one identifier, only the newest survives', () => {
    const records = [
      rec({ tag: 'X@t0', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sender: S1, sent: T0 }),
      rec({
        tag: 'X@t1',
        identifier: 'X',
        msgType: 'Update',
        expires: IN_TWO_DAYS,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ sender: S1, identifier: 'X', sent: T0 }]
      }),
      rec({
        tag: 'X@t2',
        identifier: 'X',
        msgType: 'Update',
        expires: IN_TWO_DAYS,
        sender: S1,
        sent: T2,
        referenceIdentities: [{ sender: S1, identifier: 'X', sent: T1 }]
      })
    ];
    expect(survivors(records)).toEqual(['X@t2']);
  });

  it('C3: a single-target Cancel as a full triple retires its target', () => {
    const records = [
      rec({ tag: 'X', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sender: S1, sent: T0 }),
      rec({ tag: 'Y', identifier: 'Y', msgType: 'Alert', expires: IN_TWO_DAYS, sender: S1, sent: T0 }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ sender: S1, identifier: 'X', sent: T0 }]
      })
    ];
    expect(survivors(records)).toEqual(['Y']);
  });

  it('C3: a single-target Cancel as a bare identifier retires its target', () => {
    const records = [
      rec({ tag: 'X', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sender: S1, sent: T0 }),
      rec({ tag: 'Y', identifier: 'Y', msgType: 'Alert', expires: IN_TWO_DAYS, sender: S1, sent: T0 }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ identifier: 'X' }]
      })
    ];
    expect(survivors(records)).toEqual(['Y']);
  });

  it('C3: the bare path (no referenceIdentities) still retires a unique target', () => {
    const records = [
      rec({ tag: 'X', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS }),
      rec({ tag: 'Y', identifier: 'Y', msgType: 'Alert', expires: IN_TWO_DAYS }),
      rec({ tag: 'cancel', identifier: 'C', msgType: 'Cancel', expires: IN_ONE_HOUR, references: ['X'] })
    ];
    expect(survivors(records)).toEqual(['Y']);
  });

  it('reads referenceIdentities in place of references when the key is present', () => {
    const records = [
      rec({ tag: 'X', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        references: ['X'],
        referenceIdentities: []
      })
    ];
    expect(survivors(records)).toEqual(['X']);
  });

  it('C4: a bare reference whose identifier two messages carry retires neither', () => {
    const records = [
      rec({ tag: 'S1-X', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sender: S1, sent: T0 }),
      rec({ tag: 'S2-X', identifier: 'X', msgType: 'Alert', expires: IN_TWO_DAYS, sender: S2, sent: T1 }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T2,
        referenceIdentities: [{ identifier: 'X' }]
      })
    ];
    expect(survivors(records)).toEqual(['S1-X', 'S2-X']);
  });

  it('C4: on the bare path, two records carrying one identifier are both kept', () => {
    const records = [
      rec({ tag: 'X-a', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS }),
      rec({ tag: 'X-b', identifier: 'X', msgType: 'Alert', expires: IN_TWO_DAYS }),
      rec({ tag: 'cancel', identifier: 'C', msgType: 'Cancel', expires: IN_ONE_HOUR, references: ['X'] })
    ];
    expect(survivors(records)).toEqual(['X-a', 'X-b']);
  });

  it('C5: a full triple naming an absent message retires nothing, even with its identifier present', () => {
    const records = [
      rec({ tag: 'X@t0', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sender: S1, sent: T0 }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ sender: S1, identifier: 'X', sent: T9 }]
      })
    ];
    expect(survivors(records)).toEqual(['X@t0']);
  });

  it('C5: with a comparable and an identity-less same-identifier record, the triple decides', () => {
    const records = [
      rec({ tag: 'X-full', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sender: S2, sent: T0 }),
      rec({ tag: 'X-bare', identifier: 'X', msgType: 'Alert', expires: IN_TWO_DAYS }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ sender: S1, identifier: 'X', sent: T9 }]
      })
    ];
    expect(survivors(records)).toEqual(['X-full', 'X-bare']);
  });

  it('C6: a self-reference by full triple supersedes nothing', () => {
    const records = [
      rec({
        tag: 'X@t1',
        identifier: 'X',
        msgType: 'Update',
        expires: IN_TWO_DAYS,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ sender: S1, identifier: 'X', sent: T1 }]
      })
    ];
    expect(survivors(records)).toEqual(['X@t1']);
  });

  it('C6: a bare self-reference on a record without an identity supersedes nothing', () => {
    const records = [
      rec({ tag: 'X-update', identifier: 'X', msgType: 'Update', expires: IN_TWO_DAYS, references: ['X'] }),
      rec({ tag: 'Y', identifier: 'Y', msgType: 'Alert', expires: IN_SIX_HOURS })
    ];
    expect(survivors(records)).toEqual(['X-update', 'Y']);
  });

  it('C7: a full triple meeting targets with no sender/sent takes the unique-identifier fallback', () => {
    const records = [
      rec({ tag: 'X', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS }),
      rec({ tag: 'Y', identifier: 'Y', msgType: 'Alert', expires: IN_TWO_DAYS }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ sender: S1, identifier: 'X', sent: T0 }]
      })
    ];
    expect(survivors(records)).toEqual(['Y']);
  });

  it('C7: the fallback after a full triple still refuses two identity-less candidates', () => {
    const records = [
      rec({ tag: 'X-a', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS }),
      rec({ tag: 'X-b', identifier: 'X', msgType: 'Alert', expires: IN_TWO_DAYS }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ sender: S1, identifier: 'X', sent: T0 }]
      })
    ];
    expect(survivors(records)).toEqual(['X-a', 'X-b']);
  });

  it('C8: a partial sender,identifier reference meeting two messages retires neither', () => {
    const records = [
      rec({ tag: 'S1-X@t0', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sender: S1, sent: T0 }),
      rec({ tag: 'S2-X@t1', identifier: 'X', msgType: 'Alert', expires: IN_TWO_DAYS, sender: S2, sent: T1 }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T2,
        referenceIdentities: [{ sender: S1, identifier: 'X' }]
      })
    ];
    expect(survivors(records)).toEqual(['S1-X@t0', 'S2-X@t1']);
  });

  it('C9: an expired record sharing the identifier makes a bare reference ambiguous', () => {
    const records = [
      rec({ tag: 'X-expired', identifier: 'X', msgType: 'Alert', expires: AN_HOUR_AGO, sender: S2, sent: T0 }),
      rec({ tag: 'X-live', identifier: 'X', msgType: 'Alert', expires: IN_TWO_DAYS, sender: S1, sent: T1 }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T2,
        referenceIdentities: [{ identifier: 'X' }]
      })
    ];
    expect(survivors(records)).toEqual(['X-live']);
  });

  it('C10: a Cancel sharing the identifier is not a candidate', () => {
    const records = [
      rec({ tag: 'X', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sender: S1, sent: T0 }),
      rec({ tag: 'Y', identifier: 'Y', msgType: 'Alert', expires: IN_TWO_DAYS, sender: S1, sent: T0 }),
      rec({
        tag: 'cancel-also-X',
        identifier: 'X',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S2,
        sent: T1,
        referenceIdentities: [{ identifier: 'W' }]
      }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T2,
        referenceIdentities: [{ identifier: 'X' }]
      })
    ];
    expect(survivors(records)).toEqual(['Y']);
  });

  it('C12: a non-string sender is not comparable, so the triple takes the fallback', () => {
    const numericSender = rec({ tag: 'X', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sent: T0 });
    (numericSender as unknown as { sender: unknown }).sender = 5;
    const records = [
      numericSender,
      rec({ tag: 'Y', identifier: 'Y', msgType: 'Alert', expires: IN_TWO_DAYS }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ sender: '5', identifier: 'X', sent: T0 }]
      })
    ];
    expect(survivors(records)).toEqual(['Y']);
  });

  it('C13: two copies of one self-referencing Update both survive', () => {
    const copy = (tag: string): Rec =>
      rec({
        tag,
        identifier: 'X',
        msgType: 'Update',
        expires: IN_TWO_DAYS,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ sender: S1, identifier: 'X', sent: T1 }]
      });
    expect(survivors([copy('copy-a'), copy('copy-b')])).toEqual(['copy-a', 'copy-b']);
  });

  it('C6: a full self-reference does not retire a same-identifier peer that has no triple', () => {
    const records = [
      rec({ tag: 'identity-less peer', identifier: 'X', msgType: 'Alert', expires: IN_TWO_DAYS }),
      rec({
        tag: 'holder',
        identifier: 'X',
        msgType: 'Update',
        expires: IN_TWO_DAYS,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ sender: S1, identifier: 'X', sent: T1 }]
      })
    ];
    expect(survivors(records)).toEqual(['identity-less peer', 'holder']);
  });

  it('C13: two copies of one Update with a bare self-reference both survive', () => {
    const copy = (tag: string): Rec =>
      rec({
        tag,
        identifier: 'X',
        msgType: 'Update',
        expires: IN_TWO_DAYS,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ identifier: 'X' }]
      });
    expect(survivors([copy('copy-a'), copy('copy-b')])).toEqual(['copy-a', 'copy-b']);
  });

  it('C14: a bare Cancel of a message listed as two copies retires both copies', () => {
    const records = [
      rec({ tag: 'copy-a', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sender: S1, sent: T0 }),
      rec({ tag: 'copy-b', identifier: 'X', msgType: 'Alert', expires: IN_SIX_HOURS, sender: S1, sent: T0 }),
      rec({ tag: 'Y', identifier: 'Y', msgType: 'Alert', expires: IN_TWO_DAYS, sender: S1, sent: T0 }),
      rec({
        tag: 'cancel',
        identifier: 'C',
        msgType: 'Cancel',
        expires: IN_ONE_HOUR,
        sender: S1,
        sent: T1,
        referenceIdentities: [{ identifier: 'X' }]
      })
    ];
    expect(survivors(records)).toEqual(['Y']);
  });
});
