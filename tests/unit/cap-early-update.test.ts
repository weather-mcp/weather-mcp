/**
 * An `Update` that begins when the message it names has ended is the warning for the next period: it does not end the
 * running one (`judgeCapLifecycle`, plan-cap-early-updates). An `Update` for an overlapping period still replaces it at
 * once, and a `Cancel` always ends it.
 *
 * The rows marked S run through the pure filter, national XML and the MeteoAlarm service. The clock and every time are
 * literals.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({ get: mockGet, interceptors: { response: { use: vi.fn() } } }))
  }
}));

import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NationalCapWarning } from '../../src/types/cap.js';
import { judgeCapLifecycle, parseCapReferences, type CapLifecycleFields } from '../../src/utils/capActiveFilter.js';
import {
  countOtherCapBlocks,
  filterActiveCapWarnings,
  flattenCapAlert,
  judgeActiveCapWarnings,
  parseCapDocument
} from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';

const S = 'met@example.invalid';
/** The running warning ends at 20:59 and the next one begins at 21:00, East Africa time. */
const BEGAN = '2026-10-28T10:00:00+03:00';
const ENDS = '2026-10-28T20:59:00+03:00';
const NEXT = '2026-10-28T21:00:00+03:00';
const NEXT_ENDS = '2026-10-29T20:59:00+03:00';
const SENT = '2026-10-28T13:50:00+03:00';
const ASKED = '2026-10-28T14:00:00+03:00';
const LATER = '2026-10-28T21:30:00+03:00';

interface Message {
  id: string;
  msgType?: 'Alert' | 'Update' | 'Cancel';
  sent?: string;
  names?: string[];
  onset?: string;
  effective?: string;
  expires?: string;
  status?: string;
}

const old = (fields: Partial<Message> = {}): Message => ({ id: 'A', sent: BEGAN, onset: BEGAN, expires: ENDS, ...fields });
const update = (fields: Partial<Message> = {}): Message =>
  ({ id: 'U', msgType: 'Update', sent: SENT, names: ['A'], onset: NEXT, expires: NEXT_ENDS, ...fields });

function record({ id, msgType = 'Alert', names = [], status = 'Actual', ...times }: Message): CapLifecycleFields {
  const referenceIdentities = parseCapReferences(names.join(' '));
  return { identifier: id, msgType, status, sender: S, references: names, referenceIdentities, ...times };
}

const tag = (name: string, value: string | undefined): string => (value === undefined ? '' : `<${name}>${value}</${name}>`);
const infoXml = ({ onset, effective, expires }: Message, event = 'Rain'): string =>
  `<info><language>en</language><event>${event}</event>${tag('effective', effective)}${tag('onset', onset)}${tag('expires', expires)}` +
  '<area><areaDesc>Coast</areaDesc></area></info>';

function nationalRecord(message: Message, ...infos: string[]): NationalCapWarning {
  const { id, msgType = 'Alert', names = [], sent, status = 'Actual' } = message;
  const xml =
    `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${id}</identifier><sender>${S}</sender>${tag('sent', sent)}` +
    `<status>${status}</status><msgType>${msgType}</msgType>${names.length > 0 ? tag('references', names.join(' ')) : ''}` +
    `${infos.length > 0 ? infos.join('') : infoXml(message)}</alert>`;
  const flat = flattenCapAlert(parseCapDocument(xml), { preferLanguage: 'en', polygonSource: 'none' }, 'tz');
  if (!flat) {
    throw new Error('the document gave no record');
  }
  return flat;
}

type Seam = (messages: Message[], now: string) => Promise<string[]>;
const pure: Seam = async (messages, now) => judgeCapLifecycle(messages.map(record), new Date(now)).active.map(r => r.identifier);
const national: Seam = async (messages, now) =>
  filterActiveCapWarnings(messages.map(m => nationalRecord(m)), new Date(now)).map(r => r.identifier);
const meteoAlarm: Seam = async (messages, now) => {
  vi.setSystemTime(new Date(now));
  mockGet.mockResolvedValue({
    status: 200,
    data: {
      warnings: messages.map(({ id, msgType = 'Alert', names = [], sent, status = 'Actual', onset, expires }, index) => ({
        uuid: `u${index}`,
        alert: {
          identifier: id, sender: S, sent, status, msgType, references: names.join(' '),
          info: [{ language: 'en', event: 'Rain', onset, expires, area: [{ areaDesc: 'Coast' }] }]
        }
      }))
    }
  });
  return (await new MeteoAlarmService().getWarnings('de')).map(r => r.identifier);
};
const ALL: Array<[string, Seam]> = [['pure', pure], ['national CAP', national], ['MeteoAlarm', meteoAlarm]];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(ALL)('S, %s', (_name, standing) => {
  it('keeps the running warning beside an update for the next period, until it ends', async () => {
    expect(await standing([old(), update()], ASKED)).toEqual(['A', 'U']);
    expect(await standing([old(), update()], LATER)).toEqual(['U']);
  });

  it('keeps one that ends at the moment at which the update begins, written in another offset', async () => {
    const messages = [old({ expires: NEXT }), update({ onset: '2026-10-28T18:00:00Z' })];
    expect(await standing(messages, ASKED)).toEqual(['A', 'U']);
  });

  it('retires at once one that ends a second after the update begins', async () => {
    expect(await standing([old({ expires: '2026-10-28T21:00:01+03:00' }), update()], ASKED)).toEqual(['U']);
  });
});

describe('a true revision replaces at once, as recorded in New Zealand', () => {
  it.each([
    [
      'Northland wind',
      old({ sent: '2026-04-11T05:00:00+12:00', onset: '2026-04-11T19:00:00+12:00', expires: '2026-04-12T14:00:00+12:00' }),
      update({ sent: '2026-04-11T09:52:57+12:00', onset: '2026-04-11T21:00:00+12:00', expires: '2026-04-12T14:00:00+12:00' }),
      '2026-04-11T10:30:00+12:00'
    ],
    [
      'Auckland rain',
      old({ sent: '2026-04-18T21:00:00+12:00', onset: '2026-04-19T06:00:00+12:00', expires: '2026-04-19T20:00:00+12:00' }),
      update({ sent: '2026-04-19T09:57:31+12:00', onset: '2026-04-19T14:00:00+12:00', expires: '2026-04-20T06:00:00+12:00' }),
      '2026-04-19T10:30:00+12:00'
    ]
  ])('%s', async (_name, first, second, now) => {
    expect(await national([first, second], now)).toEqual(['U']);
  });
});

it('a Cancel ends the running warning at once, whatever its own onset says', async () => {
  expect(await national([old(), update({ id: 'C', msgType: 'Cancel' })], ASKED)).toEqual([]);
});

describe('the begin of an update', () => {
  it('is its effective time when it has no onset', async () => {
    expect(await national([old(), update({ onset: undefined, effective: NEXT })], ASKED)).toEqual(['A', 'U']);
  });

  it('is its onset when it has both', async () => {
    expect(await national([old(), update({ onset: ASKED, effective: NEXT })], ASKED)).toEqual(['U']);
    expect(await national([old(), update({ onset: NEXT, effective: ASKED })], ASKED)).toEqual(['A', 'U']);
  });

  it.each([
    ['has no offset', '2026-10-31T21:00:00'],
    ['is on 30 February', '2027-02-30T21:00:00+03:00'],
    ['is empty', '']
  ])('is not known when the onset %s, so the update replaces at once', async (_name, onset) => {
    expect(await national([old(), update({ onset, effective: '2026-10-31T21:00:00+03:00', expires: '2027-04-01T00:00:00Z' })], ASKED)).toEqual(['U']);
  });

  it.each([
    ['stands twice', `<onset>${NEXT}</onset><onset>${NEXT}</onset>`],
    ['has an attribute', `<onset x="1">${NEXT}</onset>`]
  ])('is not known when the onset %s', (_name, onset) => {
    const info = infoXml({ id: 'U', effective: NEXT, expires: NEXT_ENDS }).replace('<expires>', `${onset}<expires>`);
    const records = [nationalRecord(old()), nationalRecord(update(), info)];
    expect(filterActiveCapWarnings(records, new Date(ASKED)).map(r => r.identifier)).toEqual(['U']);
  });
});

it.each([
  ['absent', undefined],
  ['on 30 February', '2026-02-30T20:59:00+03:00']
])('an update replaces at once a warning whose end is %s', async (_name, expires) => {
  expect(await national([old({ expires }), update()], ASKED)).toEqual(['U']);
});

it('an update that names the running message and an older version of its own period ends only that version', async () => {
  const messages = [old(), update({ id: 'B1' }), update({ id: 'B2', sent: '2026-10-28T13:55:00+03:00', names: ['A', 'B1'] })];
  expect(await national(messages, ASKED)).toEqual(['A', 'B2']);
});

it('a running message with an unreadable status stays unread until it ends', () => {
  const records = [nationalRecord(old({ status: 'Actua' })), nationalRecord(update())];
  const view = (now: string): string[][] => {
    const { active, unread } = judgeActiveCapWarnings(records, new Date(now));
    return [active, unread].map(list => list.map(r => r.identifier));
  };
  expect(view(ASKED)).toEqual([['U'], ['A']]);
  expect(view(LATER)).toEqual([['U'], []]);
});

it('a second text of the running message is counted while that message stands', () => {
  const twoTexts = nationalRecord(old(), infoXml(old()), infoXml(old(), 'Wind'));
  const count = (next: Message): number => countOtherCapBlocks([twoTexts, nationalRecord(next)], new Date(ASKED));
  expect(count(update())).toBe(1);
  expect(count(update({ onset: ASKED }))).toBe(0);
});

it('an update for the next period with an unreadable end retires nothing, as before', async () => {
  expect(await national([old(), update({ expires: '2026-02-30T00:00:00Z' })], ASKED)).toEqual(['A', 'U']);
});
