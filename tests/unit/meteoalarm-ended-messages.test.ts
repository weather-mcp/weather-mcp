/**
 * `ended` on MeteoAlarm's answer: the identifiers of messages that the list itself says are over, which the
 * lifecycle filter drops without a trace. For `withLostWarning` alone. Real service, answers by path.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import type { MeteoAlarmWarningList } from '../../src/types/meteoalarm.js';
import { logger } from '../../src/utils/logger.js';
import { capDocument, exchange, madeReplies, SAVED_AT, DOCUMENT_FOLDER } from '../helpers/meteoAlarmShortList.js';

const FEED = '/api/v1/warnings/feeds-norway';
const SENT = '2026-12-24T08:00:00+00:00';
const SENDER = 'x@example.org';
const named = (...ids: string[]): string => ids.map(id => `${SENDER},${id},${SENT}`).join(' ');

function entry(identifier: string, more: Record<string, unknown> = {}): object {
  return {
    alert: {
      identifier, sender: SENDER, sent: SENT, status: 'Actual', msgType: 'Alert',
      info: [{ language: 'en', event: `Wind ${identifier}`, severity: 'Moderate', expires: '2026-12-26T08:00:00+00:00' }],
      ...more
    }
  };
}
const cancel = (references: string | undefined, more: Record<string, unknown> = {}): object =>
  entry('C', { msgType: 'Cancel', references, sent: '2026-12-24T09:00:00+00:00', ...more });

const config = CacheConfig as { enabled: boolean };
const enabled = config.enabled;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: SAVED_AT });
  config.enabled = true;
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  config.enabled = enabled;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const read = async (...warnings: object[]): Promise<MeteoAlarmWarningList> =>
  exchange({ [FEED]: JSON.stringify({ warnings }) }).service.getWarnings('no');

describe('the full feed', () => {
  it.each<{ name: string; entries: object[]; ended: string[] | undefined; shown: string[] }>([
    { name: 'a cancellation: what it names, not itself', entries: [cancel(named('A', 'B')), entry('D')], ended: ['A', 'B'], shown: ['D'] },
    { name: 'the message is in the list too', entries: [entry('A'), cancel(named('A'))], ended: ['A'], shown: [] },
    { name: 'a cancellation with no text', entries: [cancel(named('A'), { info: undefined })], ended: ['A'], shown: [] },
    { name: 'a cancellation with no status', entries: [cancel(named('A'), { status: undefined })], ended: ['A'], shown: [] },
    { name: 'a cancellation whose status cannot be read', entries: [cancel(named('A'), { status: 'Aktual' })], ended: undefined, shown: [] },
    { name: 'a test cancellation: only itself', entries: [cancel(named('A'), { status: 'Test' })], ended: ['C'], shown: [] },
    { name: 'a test message: itself, and not what it names', entries: [entry('T', { status: 'Exercise', references: named('A') })], ended: ['T'], shown: [] },
    { name: 'a newer version with the same identifier is in force', entries: [entry('A', { sent: '2026-12-24T10:00:00+00:00' }), cancel(named('A', 'B'))], ended: ['B'], shown: ['A'] },
    {
      name: 'a version whose status cannot be read may be in force',
      entries: [entry('A', { sent: '2026-12-24T10:00:00+00:00', status: 'Aktual' }), cancel(named('A'))], ended: undefined, shown: []
    },
    { name: 'a message that ran out, or that an update replaced', entries: [entry('A'), entry('U', { msgType: 'Update', references: named('A') })], ended: undefined, shown: ['U'] },
    { name: 'nothing is over', entries: [entry('A')], ended: undefined, shown: ['A'] }
  ])('$name', async ({ entries, ended, shown }) => {
    const list = await read(...entries);
    expect(list.map(({ identifier }) => identifier)).toEqual(shown);
    expect(list.ended).toEqual(ended);
    expect('ended' in list).toBe(ended !== undefined);
  });

  it('the kept list has it too, with no request', async () => {
    const { service, requests } = exchange({ [FEED]: JSON.stringify({ warnings: [cancel(named('A')), entry('D')] }) });
    const first = await service.getWarnings('no');
    const second = await service.getWarnings('no');
    expect(requests).toHaveLength(1);
    expect([first.ended, second.ended]).toEqual([['A'], ['A']]);
  });
});

describe('a short list has none', () => {
  it.each([true, false])('the Netherlands (cache: %s)', async cache => {
    config.enabled = cache;
    const replies = madeReplies(['A', 'B']);
    replies[`${DOCUMENT_FOLDER}B`] = capDocument('B')
      .replace('<msgType>Alert</msgType>', '<msgType>Cancel</msgType>')
      .replace('</scope>', '</scope><references>noreply@knmi.nl,NL.old,2026-12-24T07:00:00+00:00</references>');
    const { service } = exchange(replies);
    for (const list of [await service.getWarnings('nl'), await service.getWarnings('nl')]) {
      expect(list.map(({ identifier }) => identifier)).toEqual(['NL.A']);
      expect('ended' in list).toBe(false);
    }
  });
});
