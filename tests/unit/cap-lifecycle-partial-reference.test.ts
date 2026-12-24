/**
 * A bare or partial CAP reference never ends a message that was sent later than its own, and two
 * updates that name each other with no readable order end neither (plan-alert-safety-leftovers-2, D3).
 * A full `sender,identifier,sent` triple names one message exactly, and its rule does not change.
 *
 * The rows run through the pure filter, the national CAP seam (XML to view) and the MeteoAlarm service.
 */

import { describe, it, expect, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({ get: mockGet, interceptors: { response: { use: vi.fn() } } }))
  }
}));

import { filterCapLifecycle, parseCapReferences, type CapLifecycleFields } from '../../src/utils/capActiveFilter.js';
import { filterActiveCapWarnings, flattenCapAlert, parseCapDocument } from '../../src/utils/capParse.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NationalCapWarning } from '../../src/types/cap.js';

const NOW = new Date('2026-12-24T12:00:00Z');
const EXPIRES = '2099-01-01T00:00:00Z';
const S = 'met@example.org';
const T0 = '2026-12-24T08:00:00Z';
const T1 = '2026-12-24T09:00:00Z';
const T1_OTHER_OFFSET = '2026-12-24T10:00:00+01:00';
const T2 = '2026-12-24T10:00:00Z';
const NO_ZONE = '2026-12-24T09:00:00';

interface Message {
  id: string;
  msgType: 'Alert' | 'Update' | 'Cancel';
  sent?: string;
  references?: string;
  event?: string;
}

const alert = (id: string, sent?: string): Message => ({ id, msgType: 'Alert', sent });
const update = (id: string, sent: string | undefined, references: string): Message => ({ id, msgType: 'Update', sent, references });
const cancel = (id: string, sent: string | undefined, references: string): Message => ({ id, msgType: 'Cancel', sent, references });

function pureRecord(message: Message): CapLifecycleFields & { event?: string } {
  const referenceIdentities = parseCapReferences(message.references);
  return {
    identifier: message.id,
    msgType: message.msgType,
    status: 'Actual',
    expires: EXPIRES,
    sender: S,
    sent: message.sent,
    references: referenceIdentities.map(r => r.identifier),
    referenceIdentities,
    event: message.event
  };
}

function pure(messages: Message[], textOf?: (record: { event?: string }) => string): string[] {
  return filterCapLifecycle(messages.map(pureRecord), NOW, textOf).map(r => r.identifier);
}

function national(messages: Message[]): string[] {
  const records = messages.map((m): NationalCapWarning => {
    const xml =
      `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${m.id}</identifier><sender>${S}</sender>` +
      `${m.sent === undefined ? '' : `<sent>${m.sent}</sent>`}<status>Actual</status><msgType>${m.msgType}</msgType>` +
      `${m.references === undefined ? '' : `<references>${m.references}</references>`}` +
      `<info><language>en</language><event>Storm</event><expires>${EXPIRES}</expires>` +
      '<area><areaDesc>Zone</areaDesc></area></info></alert>';
    const record = flattenCapAlert(parseCapDocument(xml), { preferLanguage: 'en', polygonSource: 'none' }, 'ph');
    if (!record) {
      throw new Error('the document gave no record');
    }
    return record;
  });
  return filterActiveCapWarnings(records, NOW).map(r => r.identifier);
}

async function meteoAlarm(messages: Message[]): Promise<string[]> {
  mockGet.mockResolvedValue({
    status: 200,
    data: {
      warnings: messages.map((m, index) => ({
        uuid: `u${index}`,
        alert: {
          identifier: m.id,
          sender: S,
          sent: m.sent,
          status: 'Actual',
          msgType: m.msgType,
          references: m.references,
          info: [{ language: 'en', event: 'Storm', expires: EXPIRES, area: [{ areaDesc: 'Zone' }] }]
        }
      }))
    }
  });
  return (await new MeteoAlarmService().getWarnings('de')).map(r => r.identifier);
}

const ROWS: Array<[name: string, messages: Message[], standing: string[]]> = [
  ['an older bare Cancel leaves a later warning', [alert('A', T1), cancel('C', T0, 'A')], ['A']],
  ['an older bare Update leaves a later warning', [alert('A', T1), update('U', T0, 'A')], ['A', 'U']],
  ['an older Cancel with sender,identifier leaves it', [alert('A', T1), cancel('C', T0, `${S},A`)], ['A']],
  ['a later bare Cancel ends the warning', [alert('A', T0), cancel('C', T1, 'A')], []],
  ['a later bare Update ends the warning', [alert('A', T0), update('U', T1, 'A')], ['U']],
  ['a later Update with sender,identifier ends it', [alert('A', T0), update('U', T1, `${S},A`)], ['U']],
  ['a bare Cancel sent at the same time ends it', [alert('A', T1), cancel('C', T1_OTHER_OFFSET, 'A')], []],
  ['a Cancel with no time ends it', [alert('A', T1), cancel('C', undefined, 'A')], []],
  ['a Cancel ends a warning with no time', [alert('A'), cancel('C', T0, 'A')], []],
  ['one Update names the other, with no time', [alert('A'), update('U', undefined, 'A')], ['U']],
  ['one Update names another Update, at one time', [update('U', T1, 'V'), update('V', T1, 'X')], ['U']],
  ['two Updates name each other, one later', [update('U', T1, 'V'), update('V', T2, 'U')], ['V']],
  ['two Updates name each other, at one time', [update('U', T1, 'V'), update('V', T1, 'U')], ['U', 'V']],
  ['the same, as one instant in two offsets', [update('U', T1, 'V'), update('V', T1_OTHER_OFFSET, 'U')], ['U', 'V']],
  ['two Updates name each other, with no times', [update('U', undefined, 'V'), update('V', undefined, 'U')], ['U', 'V']],
  ['the same, one time without a zone', [update('U', NO_ZONE, 'V'), update('V', T2, 'U')], ['U', 'V']],
  [
    'the two name each other, but only one is an Update',
    [update('U', T1, 'V'), { id: 'V', msgType: 'Alert', sent: T1, references: 'U' }],
    ['U']
  ],
  ['a Cancel and an Update name each other, at one time', [update('V', T1, 'C'), cancel('C', T1, 'V')], []],
  [
    'two Updates name each other, one without a time and named by a full triple',
    [update('U', undefined, 'V'), update('V', T1, `${S},U,${T0}`)],
    ['U', 'V']
  ],
  ['an older full triple ends a later warning, as before', [alert('A', T1), cancel('C', T0, `${S},A,${T1}`)], []],
  ['a full triple of another version ends nothing', [alert('A', T1), cancel('C', T2, `${S},A,${T0}`)], ['A']],
  ['a full triple with no full target, no order', [alert('A'), cancel('C', T0, `${S},A,${T0}`)], []],
  [
    'the other Update names a different message with the same identifier',
    [update('U', T1, 'V'), update('V', T1, `${S},U,${T0}`)],
    ['U']
  ]
];

describe('a partial reference and the order of the messages', () => {
  it.each(ROWS)('%s (pure)', (_name, messages, standing) => {
    expect(pure(messages)).toEqual(standing);
  });

  it.each(ROWS)('%s (national CAP)', (_name, messages, standing) => {
    expect(national(messages)).toEqual(standing);
  });

  it.each(ROWS)('%s (MeteoAlarm)', async (_name, messages, standing) => {
    expect(await meteoAlarm(messages)).toEqual(standing);
  });

  it('a full triple that meets a target with a time but no sender follows the times', () => {
    const later = { ...pureRecord(alert('A', T1)), sender: undefined };
    const older = pureRecord(cancel('C', T0, `${S},A,${T0}`));
    const newer = pureRecord(cancel('C', T2, `${S},A,${T0}`));
    expect(filterCapLifecycle([later, older], NOW)).toEqual([later]);
    expect(filterCapLifecycle([later, newer], NOW)).toEqual([]);
  });

  it('two copies of the later message both stay, and both go for a later Cancel', () => {
    expect(pure([alert('A', T1), alert('A', T1), cancel('C', T0, 'A')])).toEqual(['A', 'A']);
    expect(pure([alert('A', T1), alert('A', T1), cancel('C', T2, 'A')])).toEqual([]);
  });

  it('the text rule still runs last', () => {
    const copies = [
      { ...alert('A', T1), event: 'Rain' },
      { ...alert('A', T1), event: 'Wind' }
    ];
    const textOf = (record: { event?: string }): string => record.event ?? '';
    expect(pure([...copies, cancel('C', T2, 'A')], textOf)).toEqual(['A', 'A']);
    expect(pure([copies[0], cancel('C', T2, 'A')], textOf)).toEqual([]);
    expect(pure([copies[0], cancel('C', T0, 'A')], textOf)).toEqual(['A']);
  });
});
