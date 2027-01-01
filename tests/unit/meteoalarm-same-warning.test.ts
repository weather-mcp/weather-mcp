/**
 * Messages of MeteoAlarm that read alike in everything but their time of issue are one warning in an answer, the newest
 * (`newestOfEqual`). Anything else that differs keeps them apart, and the service itself still gives every message.
 *
 * The first case is the form of Austria on 1 January 2027: an `Update` names another message than the old one that is
 * in the list, a second apart, so it does not end it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { newestOfEqual } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { MeteoAlarmCapAlert, MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { alertsAnswer, madeWarning, summaryAnswer, warningList } from '../helpers/meteoAlarmAnswer.js';
import { exchange, SAVED_AT } from '../helpers/meteoAlarmShortList.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const OLD = '2026-12-24T08:16:10+01:00';
const NEW = '2026-12-24T14:43:10+01:00';
const older = madeWarning({ identifier: 'old', sent: OLD });
const newer = madeWarning({ identifier: 'new', sent: NEW, msgType: 'Update', references: ['old'] });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(SAVED_AT);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('equal warnings in an answer', () => {
  it('an Update that names another message, a second apart: both stay in the service, one in the answer', async () => {
    const message = (identifier: string, sent: string, references?: string): { alert: MeteoAlarmCapAlert } => ({
      alert: {
        identifier, sender: 'zamg', sent, status: 'Actual', msgType: references ? 'Update' : 'Alert', scope: 'Public',
        ...(references && { references }),
        info: [{
          language: 'en-GB', event: 'Orange storm warning', severity: 'Severe', urgency: 'Future', certainty: 'Likely',
          expires: '2026-12-25T18:00:00+01:00', headline: 'Storm', area: [{ areaDesc: 'Innsbruck' }],
          parameter: [{ valueName: 'awareness_level', value: '3; orange; Severe' }]
        }]
      }
    });
    const warnings = [message('AT.081610', OLD), message('AT.144310', NEW, 'zamg,AT.081611,2026-12-24T08:16:11+01:00')];
    const { service } = exchange({ '/api/v1/warnings/feeds-austria': JSON.stringify({ warnings }) });
    expect(await service.getWarnings('at')).toHaveLength(2);
    const { content } = await handleGetAlerts(
      { latitude: 47.27, longitude: 11.39 }, {} as NOAAService, { get: () => undefined } as unknown as LocationStore,
      {} as GeocodingService, service, undefined, nominatimAnswering('at')
    );
    expect(content[0].text).toContain('⚠️ **1 active warning for Austria**');
    expect(content[0].text.match(/\*\*Issued:\*\* .*/g)).toEqual(['**Issued:** 2026-12-24 14:43 (+01:00)']);
  });

  it.each([['old first', [older, newer]], ['new first', [newer, older]]])('%s: the newest, counted once at each level', async (_label, warnings) => {
    const counts = await alertsAnswer('at', warningList(warnings), { detail: 'summary' });
    expect(counts).toContain('**By severity:** Moderate: 1\n**By colour:** Yellow: 1\n');
    expect(counts).toContain('**Issued:** 2026-12-24 14:43 (+01:00)\n');
    expect(await summaryAnswer('at', warningList(warnings))).toContain('⚠️ **1 active warning for Austria**');
    for (const detail of ['standard', 'full']) {
      const text = await alertsAnswer('at', warningList(warnings), { detail });
      expect(text).toContain('⚠️ **1 active warning for Austria**');
      expect(text.match(/\*\*Issued:\*\* .*/g)).toEqual(['**Issued:** 2026-12-24 14:43 (+01:00)']);
    }
  });

  it('copies take no place of the display limit', async () => {
    const copies = Array.from({ length: 12 }, (_, i) => madeWarning({ identifier: `${i}`, colour: 'orange' }));
    const text = await alertsAnswer('at', warningList([...copies, madeWarning({ identifier: 'x', event: 'Snow' })]), { detail: 'standard' });
    expect(text).toContain('**Snow** — Yellow');
    expect(text).not.toContain('…and ');
  });
});

describe('newestOfEqual', () => {
  const RING: Array<[number, number]> = [[1, 1], [1, 2], [2, 2], [1, 1]];
  it.each<[string, Partial<MeteoAlarmWarning>]>([
    ['event', { event: 'Snow' }], ['colour', { colour: 'orange' }], ['no colour', { colour: undefined }], ['severity', { severity: 'Severe' }],
    ['urgency', { urgency: 'Future' }], ['certainty', { certainty: 'Observed' }], ['onset', { onset: OLD }],
    ['end', { expires: '2099-12-31T22:00:00+01:00' }], ['headline', { headline: 'x' }], ['description', { description: 'x' }],
    ['instruction', { instruction: 'x' }], ['sender name', { senderName: 'x' }], ['sender', { sender: 'x' }],
    ['one more area', { areaDesc: ['Valley', 'Hills'] }], ['outline', { rings: [RING] }], ['a whole outline', { outlineComplete: true }],
    ['a second text', { otherBlocks: [{}] }]
  ])('another %s keeps both', (_field, other) => {
    expect(newestOfEqual([older, { ...newer, ...other }])).toHaveLength(2);
  });

  it('keeps the place of the first, and the order of the rest', () => {
    const snow = madeWarning({ event: 'Snow' });
    expect(newestOfEqual([older, snow, newer])).toEqual([newer, snow]);
  });

  it('a time of issue that names no certain moment is never the newest; of equal ones the first stays', () => {
    const unclear = { ...older, sent: '2026-12-24T23:00:00' };
    expect(newestOfEqual([unclear, older])).toEqual([older]);
    expect(newestOfEqual([older, unclear])).toEqual([older]);
    expect(newestOfEqual([older, { ...newer, sent: OLD }])).toEqual([older]);
  });

  it('compares an outline with the last 20 under one text: a copy of an earlier one stays apart, never lost', () => {
    const drawn = (n: number, identifier = `w${n}`): MeteoAlarmWarning =>
      ({ ...older, identifier, rings: [[[n, 10], [n, 11], [n + 1, 11], [n, 10]]] });
    const list = Array.from({ length: 21 }, (_, n) => drawn(n));
    expect(newestOfEqual([...list, drawn(1, 'copy')])).toHaveLength(21);
    expect(newestOfEqual([...list, drawn(0, 'copy')]).at(-1)?.identifier).toBe('copy');
  });
});
