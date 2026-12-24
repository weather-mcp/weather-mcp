/**
 * Only the exact word `Cancel` hides or ends a message, and only the exact word `Update` replaces one
 * (plan-cap-expiry-reading, D9). A damaged, unknown or missing `msgType` hides nothing: at worst a
 * cancellation prints beside the warning that it should end. Both feed kinds, from the raw text.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filterActiveCapWarnings, flattenCapAlert, parseCapDocument } from '../../src/utils/capParse.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NationalCapWarning } from '../../src/types/cap.js';

const NOW = new Date('2026-12-24T12:00:00Z');
const SENDER = 'met@example.org';
const SENT = '2026-12-24T08:00:00Z';
const EXPIRES = '2026-12-25T00:00:00Z';
const NAMES_LIVE = `${SENDER},live,${SENT}`;

function national(id: string, msgType: string | undefined, references: string): NationalCapWarning {
  const xml =
    `<alert><identifier>${id}</identifier><sender>${SENDER}</sender><sent>${SENT}</sent><status>Actual</status>` +
    (msgType === undefined ? '' : `<msgType>${msgType}</msgType>`) +
    `<references>${references}</references><info><language>en</language><event>Storm</event>` +
    `<expires>${EXPIRES}</expires><area><areaDesc>Zone</areaDesc></area></info></alert>`;
  const warning = flattenCapAlert(parseCapDocument(xml), { preferLanguage: 'en', polygonSource: 'none' }, 'ph');
  if (!warning) throw new Error('the document gave no record');
  return warning;
}

function meteoAlarm(identifier: string, msgType: string | undefined, references: string): unknown {
  return {
    alert: {
      identifier,
      sender: SENDER,
      sent: SENT,
      status: 'Actual',
      ...(msgType === undefined ? {} : { msgType }),
      references,
      info: [{ language: 'en', event: 'Storm', expires: EXPIRES }]
    }
  };
}

function nationalIds(msgType: string | undefined): string[] {
  const records = [national('live', 'Alert', ''), national('x', msgType, NAMES_LIVE)];
  return filterActiveCapWarnings(records, NOW).map(warning => warning.identifier);
}

async function meteoAlarmIds(msgType: string | undefined): Promise<string[]> {
  const service = new MeteoAlarmService();
  vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest').mockResolvedValue({
    warnings: [meteoAlarm('live', 'Alert', ''), meteoAlarm('x', msgType, NAMES_LIVE)]
  });
  return (await service.getWarnings('de')).map(warning => warning.identifier);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the CAP message type', () => {
  it.each([['Canc\uFFFDl'], ['cancel'], ['Upd\uFFFDte'], [''], ['Ack'], ['Error'], [undefined]])(
    '%j hides nothing and ends nothing',
    async msgType => {
      expect(nationalIds(msgType)).toEqual(['live', 'x']);
      expect(await meteoAlarmIds(msgType)).toEqual(['live', 'x']);
    }
  );

  it('control: the exact words do', async () => {
    expect(nationalIds('Cancel')).toEqual([]);
    expect(await meteoAlarmIds('Cancel')).toEqual([]);
    expect(nationalIds('Update')).toEqual(['x']);
    expect(await meteoAlarmIds('Update')).toEqual(['x']);
  });
});
