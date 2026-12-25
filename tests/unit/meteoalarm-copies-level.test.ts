/**
 * Two copies of one MeteoAlarm message (same `sender`, `identifier` and `sent`) merge only when their
 * level (`colour`, `severity`) and `event` agree (plan-alert-coverage-leftovers D5). A merged record is
 * the first copy with the areas of both, so a merge of two levels would hide the higher one or give it
 * to the wrong area. Copies that differ are listed and counted apart.
 *
 * The real `MeteoAlarmService` with a stubbed adapter, for the JSON feed and for the short list.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'meteoalarm-copies-level-test';
});

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { MeteoAlarmCapAlert, MeteoAlarmCapInfo, MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { capDocument, DOCUMENT_FOLDER, exchange, INDEX_PATH, SAVED_AT, shortList, type Replies } from '../helpers/meteoAlarmShortList.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const COPENHAGEN = { latitude: 55.68, longitude: 12.57 };
const DE_BILT = { latitude: 52.11, longitude: 5.18 };
const FEED_PATH = '/api/v1/warnings/feeds-denmark';
const DMI = 'https://www.dmi.dk/';
const SENT = '2026-12-24T09:00:00+01:00';
const YELLOW = [{ valueName: 'awareness_level', value: '2; yellow; Moderate' }];
const ORANGE = [{ valueName: 'awareness_level', value: '3; orange; Severe' }];

/** One copy of the message DK-1. `info` sets the fields that differ; `undefined` leaves a field out (G95). */
function copy(area: string, info: Partial<MeteoAlarmCapInfo>): MeteoAlarmCapAlert {
  return {
    identifier: 'DK-1',
    sender: DMI,
    sent: SENT,
    status: 'Actual',
    msgType: 'Alert',
    scope: 'Public',
    info: [
      {
        language: 'en',
        event: 'Strong wind',
        severity: 'Moderate',
        urgency: 'Immediate',
        certainty: 'Likely',
        expires: '2026-12-25T09:00:00+01:00',
        headline: 'A headline',
        area: [{ areaDesc: area }],
        parameter: YELLOW,
        ...info
      }
    ]
  };
}

const yellow = (): MeteoAlarmCapAlert => copy('Nordjylland', {});
const orange = (): MeteoAlarmCapAlert => copy('Vestjylland', { severity: 'Severe', parameter: ORANGE });

function danish(...alerts: MeteoAlarmCapAlert[]): Replies {
  return { [FEED_PATH]: JSON.stringify({ warnings: alerts.map((alert, index) => ({ alert, uuid: `uuid-${index}` })) }) };
}

async function warningsOf(...alerts: MeteoAlarmCapAlert[]): Promise<MeteoAlarmWarning[]> {
  return exchange(danish(...alerts)).service.getWarnings('dk');
}

type Level = [area: string, colour: string | undefined, severity: string | undefined];
const levels = (warnings: MeteoAlarmWarning[]): Level[] =>
  warnings.map(({ areaDesc, colour, severity }) => [areaDesc.join('; '), colour, severity]);

async function render(replies: Replies, country: 'dk' | 'nl', detail: string): Promise<string> {
  const result = await handleGetAlerts(
    { ...(country === 'dk' ? COPENHAGEN : DE_BILT), detail },
    {} as unknown as NOAAService,
    { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    exchange(replies).service,
    undefined,
    nominatimAnswering(country)
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0].text;
}

/** The heading and the area of each entry, in the order shown. */
const entries = (text: string): string[] => text.match(/^(?:🟠|🟡) .*$|^\*\*Area:\*\* .*$/gmu) ?? [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(SAVED_AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('copies of one message that differ in level or event stay apart', () => {
  it.each([
    ['yellow first', (): MeteoAlarmCapAlert[] => [yellow(), orange()]],
    ['orange first', (): MeteoAlarmCapAlert[] => [orange(), yellow()]]
  ])('%s: two entries, each with its own level and area, the orange one shown first', async (_label, build) => {
    expect(levels(await warningsOf(...build())).sort()).toEqual([
      ['Nordjylland', 'yellow', 'Moderate'],
      ['Vestjylland', 'orange', 'Severe']
    ]);

    const text = await render(danish(...build()), 'dk', 'standard');
    expect(text).toContain('⚠️ **2 active warnings for Denmark**\n\n');
    expect(entries(text)).toEqual([
      '🟠 **Strong wind** — Orange (Severe)',
      '**Area:** Vestjylland',
      '🟡 **Strong wind** — Yellow (Moderate)',
      '**Area:** Nordjylland'
    ]);

    const summary = await render(danish(...build()), 'dk', 'summary');
    expect(summary).toContain('**By severity:** Severe: 1 | Moderate: 1\n**By colour:** Orange: 1 | Yellow: 1\n');
  });

  it('one severity with two colours', async () => {
    expect(levels(await warningsOf(yellow(), copy('Vestjylland', { parameter: ORANGE })))).toEqual([
      ['Nordjylland', 'yellow', 'Moderate'],
      ['Vestjylland', 'orange', 'Moderate']
    ]);
  });

  it('one colour with two severities', async () => {
    expect(levels(await warningsOf(yellow(), copy('Vestjylland', { severity: 'Severe' })))).toEqual([
      ['Nordjylland', 'yellow', 'Moderate'],
      ['Vestjylland', 'yellow', 'Severe']
    ]);
  });

  it('two events in one message', async () => {
    const out = await warningsOf(yellow(), copy('Nordjylland', { event: 'Heavy rain' }));
    expect(out.map(warning => warning.event)).toEqual(['Strong wind', 'Heavy rain']);
  });

  it('one copy without a level', async () => {
    expect(
      levels(await warningsOf(copy('Nordjylland', { severity: undefined, parameter: undefined }), orange()))
    ).toEqual([
      ['Nordjylland', undefined, undefined],
      ['Vestjylland', 'orange', 'Severe']
    ]);
  });

  it('one copy without a severity and one with the published severity Unknown, in both orders', async () => {
    const without = (): MeteoAlarmCapAlert => copy('Nordjylland', { severity: undefined });
    const unknown = (): MeteoAlarmCapAlert => copy('Vestjylland', { severity: 'Unknown' });
    expect(levels(await warningsOf(without(), unknown()))).toEqual([
      ['Nordjylland', 'yellow', undefined],
      ['Vestjylland', 'yellow', 'Unknown']
    ]);
    expect(levels(await warningsOf(unknown(), without()))).toEqual([
      ['Vestjylland', 'yellow', 'Unknown'],
      ['Nordjylland', 'yellow', undefined]
    ]);
  });

  it('the short list: the same', async () => {
    // Two entries and two links for one CAP identifier, or the two copies never meet.
    const replies: Replies = {
      [INDEX_PATH]: shortList([
        { name: 'a', identifier: 'NL.pair' },
        { name: 'b', identifier: 'NL.pair', severity: 'Severe' }
      ]),
      [`${DOCUMENT_FOLDER}a`]: capDocument('pair'),
      [`${DOCUMENT_FOLDER}b`]: capDocument('pair', { severity: 'Severe', level: '3; orange; Severe' }).replace('Texel', 'Ameland')
    };
    expect(levels(await exchange(replies).service.getWarnings('nl')).sort()).toEqual([
      ['Ameland', 'orange', 'Severe'],
      ['Texel', 'yellow', 'Moderate']
    ]);

    const text = await render(replies, 'nl', 'standard');
    expect(text).toContain('⚠️ **2 active warnings for Netherlands**\n\n');
    expect(entries(text)).toEqual([
      '🟠 **Wind pair** — Orange (Severe)',
      '**Area:** Ameland',
      '🟡 **Wind pair** — Yellow (Moderate)',
      '**Area:** Texel'
    ]);
  });

  it('a Cancel that names the message ends both copies', async () => {
    const cancel: MeteoAlarmCapAlert = {
      identifier: 'DK-2',
      sender: DMI,
      sent: '2026-12-24T10:00:00+01:00',
      status: 'Actual',
      msgType: 'Cancel',
      scope: 'Public',
      references: `${DMI},DK-1,${SENT}`
    };
    const other = { ...copy('Fyn', {}), identifier: 'DK-3' };
    expect((await warningsOf(yellow(), orange(), other, cancel)).map(warning => warning.identifier)).toEqual(['DK-3']);
  });
});

describe('copies that agree in level and event still merge', () => {
  it('other areas: one entry with both', async () => {
    expect(levels(await warningsOf(orange(), copy('Fyn', { severity: 'Severe', parameter: ORANGE })))).toEqual([
      ['Vestjylland; Fyn', 'orange', 'Severe']
    ]);
  });

  it('equal copies, as Denmark and Austria send them: one entry', async () => {
    expect(levels(await warningsOf(orange(), orange()))).toEqual([['Vestjylland', 'orange', 'Severe']]);
  });
});
