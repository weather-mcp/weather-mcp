/**
 * `referenceIdentifierSuffix`: a reference that leaves out the ending of the publisher's own
 * identifiers is also read with it (`referencesWithSuffix`, `src/utils/capParse.ts`).
 *
 * TMD (Thailand) names the message that its English document replaces by the Thai document's
 * identifier, `TMD…_2`, and the English one is `TMD…_2-en`. Every row starts from XML and goes
 * through `parseCapDocument`, `flattenCapAlert` and the lifecycle filter (G159). Each row that
 * retires nothing has a control with one thing changed in which the old warning does end (G54).
 * Pure, no mocks, no network. The clock is passed in.
 */

import { describe, it, expect } from 'vitest';
import {
  countImpossibleExpiries,
  filterActiveCapWarnings,
  flattenCapAlert,
  parseCapDocument
} from '../../src/utils/capParse.js';
import {
  capMessageSignature,
  collapseEqualCapCopies,
  filterCapLifecycle,
  mergeCapCopies
} from '../../src/utils/capActiveFilter.js';
import type { CapLifecycleFields } from '../../src/utils/capActiveFilter.js';
import type { NationalCapFeed, NationalCapWarning } from '../../src/types/cap.js';

type Feed = Pick<NationalCapFeed, 'preferLanguage' | 'polygonSource' | 'referenceIdentifierSuffix'>;

const PLAIN: Feed = { preferLanguage: 'en', polygonSource: 'inline' };
const WITH_SUFFIX: Feed = { ...PLAIN, referenceIdentifierSuffix: '-en' };

const NOW = new Date('2026-12-12T16:40:00+07:00');
const OLD_NAME = 'TMD20261212061848_2';
const OLD_ID = `${OLD_NAME}-en`;
const OLD_SENT = '2026-12-12T06:15:00+07:00';
const NEW_ID = 'TMD20261212163725_2-en';
const NEW_SENT = '2026-12-12T16:37:00+07:00';
const OLD_REFERENCE = `TMD,${OLD_NAME},${OLD_SENT}`;

interface Doc {
  id: string;
  /** `undefined` leaves the element out. */
  sender: string | undefined;
  sent: string | undefined;
  references: string | undefined;
  status: string;
  msgType: string;
  event: string;
  /** `undefined` leaves the element out. */
  effective: string | undefined;
  expires: string;
  /** `false` gives a document with no `info` block. */
  info: boolean;
}

/** The warning of 12 December 06:15, in force until 18:00. */
const OLD: Doc = {
  id: OLD_ID,
  sender: 'TMD',
  sent: OLD_SENT,
  references: undefined,
  status: 'Actual',
  msgType: 'Alert',
  event: 'Heavy Rain',
  effective: undefined,
  expires: '2026-12-12T18:00:00+07:00',
  info: true
};

/** The update of 16:37, which names the old one without `-en`. */
const UPDATE: Doc = {
  ...OLD,
  id: NEW_ID,
  sent: NEW_SENT,
  references: OLD_REFERENCE,
  msgType: 'Update',
  expires: '2026-12-13T06:00:00+07:00'
};

const CANCEL: Doc = { ...UPDATE, msgType: 'Cancel' };

function xml(d: Doc): string {
  const element = (name: string, value: string | undefined): string =>
    value === undefined ? '' : `<${name}>${value}</${name}>`;
  const info = d.info
    ? `<info><language>en-US</language><category>Met</category><event>${d.event}</event>` +
      `<urgency>Expected</urgency><severity>Severe</severity><certainty>Possible</certainty>` +
      `${element('effective', d.effective)}<expires>${d.expires}</expires><headline>${d.event} Risk Area</headline>` +
      `<area><areaDesc>Pattani</areaDesc></area></info>`
    : '';
  return (
    `<?xml version="1.0" encoding="utf-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">` +
    element('identifier', d.id) +
    element('sender', d.sender) +
    element('sent', d.sent) +
    `<status>${d.status}</status><msgType>${d.msgType}</msgType><scope>Public</scope>` +
    `${element('references', d.references)}${info}</alert>`
  );
}

function read(d: Doc, feed: Feed = WITH_SUFFIX): NationalCapWarning {
  const warning = flattenCapAlert(parseCapDocument(xml(d)), feed, 'th');
  if (!warning) {
    throw new Error('fixture: the document gives no record');
  }
  return warning;
}

/** The identifiers in force at `NOW`. */
function inForce(docs: Doc[], feed: Feed = WITH_SUFFIX): string[] {
  return filterActiveCapWarnings(docs.map(d => read(d, feed)), NOW).map(w => w.identifier);
}

const published = { sender: 'TMD', identifier: OLD_NAME, sent: OLD_SENT };
const repaired = { sender: 'TMD', identifier: OLD_ID, sent: OLD_SENT };

describe('the record', () => {
  it.each([
    ['an Update', UPDATE],
    ['a Cancel with an info block', CANCEL],
    ['a Cancel with no info block', { ...CANCEL, info: false }]
  ] as Array<[string, Doc]>)('%s has the published triple, then the repaired one', (_label, d) => {
    const warning = read(d);
    expect(warning.referenceIdentities).toEqual([published, repaired]);
    expect(warning.references).toEqual([OLD_NAME]);
  });

  it('two references are each repaired, in order', () => {
    const second = { sender: 'TMD', identifier: 'TMD20261211163446_2', sent: '2026-12-11T16:30:00+07:00' };
    const warning = read({
      ...UPDATE,
      references: `${OLD_REFERENCE} ${second.sender},${second.identifier},${second.sent}`
    });
    expect(warning.referenceIdentities).toEqual([
      published,
      repaired,
      second,
      { ...second, identifier: 'TMD20261211163446_2-en' }
    ]);
    expect(warning.references).toEqual([OLD_NAME, 'TMD20261211163446_2']);
  });

  it('a reference that has the ending is unchanged', () => {
    const warning = read({ ...UPDATE, references: `TMD,${OLD_ID},${OLD_SENT}` });
    expect(warning.referenceIdentities).toEqual([repaired]);
  });

  it('a list that names both forms gets no third entry, in either order', () => {
    const both = [OLD_REFERENCE, `TMD,${OLD_ID},${OLD_SENT}`];
    expect(read({ ...UPDATE, references: both.join(' ') }).referenceIdentities).toEqual([published, repaired]);
    expect(read({ ...UPDATE, references: both.reverse().join(' ') }).referenceIdentities).toEqual([
      repaired,
      published
    ]);
  });

  it('one name with two send times: the triple that is missing is added', () => {
    const later = '2026-12-12T06:16:00+07:00';
    const warning = read({ ...UPDATE, references: `${OLD_REFERENCE} TMD,${OLD_ID},${later}` });
    expect(warning.referenceIdentities).toEqual([published, repaired, { ...repaired, sent: later }]);
  });

  it('a reference that is listed twice is repaired once', () => {
    const warning = read({ ...UPDATE, references: `${OLD_REFERENCE} ${OLD_REFERENCE}` });
    expect(warning.referenceIdentities).toEqual([published, repaired, published]);
  });

  it.each([
    ['an Update', UPDATE],
    ['a Cancel with no info block', { ...CANCEL, info: false }]
  ] as Array<[string, Doc]>)('%s is the same record with the setting absent and empty', (_label, d) => {
    const plain = read(d, PLAIN);
    expect(plain.referenceIdentities).toEqual([published]);
    expect(read(d, { ...PLAIN, referenceIdentifierSuffix: undefined })).toEqual(plain);
    expect(read(d, { ...PLAIN, referenceIdentifierSuffix: '' })).toEqual(plain);
    // The setting changes one field and no other.
    expect({ ...read(d), referenceIdentities: [published] }).toEqual(plain);
  });
});

describe('not repaired, so the old warning stays', () => {
  it('control: the full reference of a -en document ends it, and only with the setting', () => {
    expect(inForce([OLD, UPDATE])).toEqual([NEW_ID]);
    expect(inForce([OLD, UPDATE], PLAIN)).toEqual([OLD_ID, NEW_ID]);
  });

  it.each([
    ['the document has no -en in its own identifier', { id: 'TMD20261212163725_2' }, [published]],
    ['the ending is in another case', { id: 'TMD20261212163725_2-EN' }, [published]],
    ['the reference is bare', { references: OLD_NAME }, [{ identifier: OLD_NAME }]],
    ['it has no send time', { references: `TMD,${OLD_NAME}` }, [{ sender: 'TMD', identifier: OLD_NAME }]],
    ['its send time is empty', { references: `TMD,${OLD_NAME},` }, [{ sender: 'TMD', identifier: OLD_NAME }]],
    ['its sender is empty', { references: `,${OLD_NAME},${OLD_SENT}` }, [{ identifier: OLD_NAME, sent: OLD_SENT }]]
  ] as Array<[string, Partial<Doc>, unknown[]]>)('%s', (_label, change, identities) => {
    const update = { ...UPDATE, ...change };
    expect(read(update).referenceIdentities).toEqual(identities);
    expect(inForce([OLD, update])).toEqual([OLD_ID, update.id]);
  });
});

describe('what the repaired reference ends', () => {
  it('nothing when the send time differs from the old warning\'s', () => {
    const otherTime = { ...UPDATE, references: `TMD,${OLD_NAME},2026-12-12T06:16:00+07:00` };
    expect(inForce([OLD, otherTime])).toEqual([OLD_ID, NEW_ID]);
    expect(inForce([{ ...OLD, sent: '2026-12-12T06:16:00+07:00' }, otherTime])).toEqual([NEW_ID]);
  });

  it('nothing when the sender differs from the old warning\'s', () => {
    const otherSender = { ...UPDATE, references: `TMD2,${OLD_NAME},${OLD_SENT}` };
    expect(inForce([OLD, otherSender])).toEqual([OLD_ID, NEW_ID]);
    expect(inForce([{ ...OLD, sender: 'TMD2' }, otherSender])).toEqual([NEW_ID]);
  });

  it('nothing when two warnings of different text have the named triple', () => {
    const other = { ...OLD, event: 'Very Heavy Rain' };
    expect(inForce([OLD, other, UPDATE])).toEqual([OLD_ID, OLD_ID, NEW_ID]);
    expect(inForce([OLD, OLD, UPDATE])).toEqual([NEW_ID]);
  });

  it('only the named one of two warnings with one sender and send time', () => {
    const veryHeavy = { ...OLD, id: 'TMD20261212061901_2-en', event: 'Very Heavy Rain' };
    expect(inForce([OLD, veryHeavy, UPDATE])).toEqual([veryHeavy.id, NEW_ID]);
    const namesOther = { ...UPDATE, references: `TMD,TMD20261212061901_2,${OLD_SENT}` };
    expect(inForce([OLD, veryHeavy, namesOther])).toEqual([OLD_ID, NEW_ID]);
  });

  it('nothing when the Update has itself expired', () => {
    expect(inForce([OLD, { ...UPDATE, expires: '2026-12-12T16:39:00+07:00' }])).toEqual([OLD_ID]);
    expect(inForce([OLD, { ...UPDATE, expires: '2026-12-12T16:41:00+07:00' }])).toEqual([NEW_ID]);
  });

  it.each([
    ['with an info block', true],
    ['with no info block', false]
  ])('the named warning for a Cancel %s, and nothing for a Test one', (_label, info) => {
    const cancel = { ...CANCEL, info };
    expect(inForce([OLD, cancel])).toEqual([]);
    expect(inForce([OLD, cancel], PLAIN)).toEqual([OLD_ID]);
    expect(inForce([OLD, { ...cancel, status: 'Test' }])).toEqual([OLD_ID]);
  });

  it('also a Thai document in the list, by the published name', () => {
    const thai = { ...OLD, id: OLD_NAME };
    expect(inForce([thai, UPDATE])).toEqual([NEW_ID]);
    expect(inForce([thai, OLD, UPDATE])).toEqual([NEW_ID]);
    const otherTime = { ...UPDATE, references: `TMD,${OLD_NAME},2026-12-12T06:16:00+07:00` };
    expect(inForce([thai, otherTime])).toEqual([OLD_NAME, NEW_ID]);
  });

  // No TMD document without a `sent` was seen. This pins the filter's own fallback: a target with no
  // full triple is taken when it is the only message with that identifier.
  it('a target with no send time, when it is the only message with that identifier', () => {
    const noSent = { ...OLD, sent: undefined };
    expect(inForce([noSent, UPDATE])).toEqual([NEW_ID]);
    expect(inForce([noSent, { ...noSent }, UPDATE])).toEqual([OLD_ID, OLD_ID, NEW_ID]);
  });
});

describe('the added reference works from the time that the update takes effect', () => {
  const SOON = '2026-12-12T16:41:00+07:00';
  const STARTED = '2026-12-12T16:39:00+07:00';

  it('the added entry of an Update has the time, and the published one has not', () => {
    expect(read({ ...UPDATE, effective: SOON }).referenceIdentities).toEqual([
      published,
      { ...repaired, from: SOON }
    ]);
    const both = { ...UPDATE, effective: SOON, references: `${OLD_REFERENCE} TMD,${OLD_ID},${OLD_SENT}` };
    expect(read(both).referenceIdentities).toEqual([published, repaired]);
  });

  it.each([
    ['one minute before', SOON, [OLD_ID, NEW_ID]],
    ['at that instant', '2026-12-12T16:40:00+07:00', [NEW_ID]],
    ['one minute after', STARTED, [NEW_ID]],
    ['with no such time, as CAP 1.2 says', undefined, [NEW_ID]],
    ['with a time that is not one, so the old warning stays', 'tomorrow', [OLD_ID, NEW_ID]],
    ['with an empty time', '', [OLD_ID, NEW_ID]],
    ['with a number, which `Date` reads as the year 2000', '0', [OLD_ID, NEW_ID]],
    ['with a date and no time', '2026-12-12', [OLD_ID, NEW_ID]],
    // Passed in every zone, so the row does not depend on the zone that runs it.
    ['with no offset', '2026-12-11T00:00:00', [OLD_ID, NEW_ID]],
    ['with an hour that does not exist', '2026-12-11T25:00:00+07:00', [OLD_ID, NEW_ID]],
    // `Date` reads 31 November as 1 December (G272).
    ['with a day that does not exist', '2026-11-31T06:00:00+07:00', [OLD_ID, NEW_ID]],
    ['control: with a fraction and Z', '2026-12-12T09:39:00.500Z', [NEW_ID]]
  ] as Array<[string, string | undefined, string[]]>)('%s', (_label, effective, expected) => {
    expect(inForce([OLD, { ...UPDATE, effective }])).toEqual(expected);
  });

  it('with a time that cannot be read, the record has the published entry only', () => {
    for (const effective of ['0', '2026-12-11T25:00:00+07:00']) {
      expect(read({ ...UPDATE, effective }).referenceIdentities).toEqual([published]);
    }
  });

  it.each(['Alert', 'Ack', 'Error'])('the entry of an %s has no time', msgType => {
    expect(read({ ...UPDATE, msgType, effective: SOON }).referenceIdentities).toEqual([published, repaired]);
  });

  it('a published reference that is correct does not wait', () => {
    const correct = { ...UPDATE, effective: SOON, references: `TMD,${OLD_ID},${OLD_SENT}` };
    expect(inForce([OLD, correct])).toEqual([NEW_ID]);
    expect(inForce([OLD, correct], PLAIN)).toEqual([NEW_ID]);
  });

  it('a Cancel does not wait, and its entry has no time', () => {
    const cancel = { ...CANCEL, effective: SOON };
    expect(read(cancel).referenceIdentities).toEqual([published, repaired]);
    expect(inForce([OLD, cancel])).toEqual([]);
  });

  it('the filter itself does not let a Cancel wait', () => {
    const record = { identifier: OLD_ID, sender: 'TMD', sent: OLD_SENT, msgType: 'Alert', references: [] };
    const holder = (msgType: string): CapLifecycleFields => ({
      identifier: NEW_ID,
      sender: 'TMD',
      sent: NEW_SENT,
      msgType,
      references: [OLD_NAME],
      referenceIdentities: [{ ...repaired, from: SOON }]
    });
    expect(filterCapLifecycle([record, holder('Cancel')], NOW)).toEqual([]);
    expect(filterCapLifecycle([record, holder('Update')], NOW)).toHaveLength(2);
  });

  it('two copies of one update, one with the correct name: the merged record does not wait either', () => {
    const wrongName = { ...UPDATE, effective: SOON };
    const rightName = { ...wrongName, references: `TMD,${OLD_ID},${OLD_SENT}` };
    for (const copies of [[wrongName, rightName], [rightName, wrongName]]) {
      const raw = [OLD, ...copies].map(d => read(d));
      expect(filterActiveCapWarnings(raw, NOW).map(w => w.identifier)).toEqual([NEW_ID, NEW_ID]);
      const merged = collapseEqualCapCopies(raw, mergeCapCopies, capMessageSignature);
      expect(merged).toHaveLength(2);
      expect(filterActiveCapWarnings(merged, NOW).map(w => w.identifier)).toEqual([NEW_ID]);
    }
    const bothWrong = collapseEqualCapCopies([wrongName, wrongName].map(d => read(d)), mergeCapCopies, capMessageSignature);
    expect(bothWrong.map(w => w.referenceIdentities)).toEqual([[published, { ...repaired, from: SOON }]]);
  });

  it('nothing but the added entry differs from the record without the setting', () => {
    const update = { ...UPDATE, effective: SOON };
    expect({ ...read(update), referenceIdentities: [published] }).toEqual(read(update, PLAIN));
  });

  it('a message that expired before it was sent still counts until the Update takes effect', () => {
    const dead = { ...OLD, expires: '2026-12-12T06:00:00+07:00' };
    const count = (effective: string): number =>
      countImpossibleExpiries([dead, { ...UPDATE, effective }].map(d => read(d)), NOW);
    expect(count(SOON)).toBe(1);
    expect(count(STARTED)).toBe(0);
  });
});

describe('countImpossibleExpiries', () => {
  it('does not count a message that expired before it was sent when a live Update names it', () => {
    const dead = { ...OLD, expires: '2026-12-12T06:00:00+07:00' };
    const count = (docs: Doc[], feed: Feed): number =>
      countImpossibleExpiries(docs.map(d => read(d, feed)), NOW);
    expect(count([dead, UPDATE], WITH_SUFFIX)).toBe(0);
    expect(count([dead], WITH_SUFFIX)).toBe(1);
    expect(count([dead, UPDATE], PLAIN)).toBe(1);
  });
});
