/**
 * A MeteoAlarm warning marked `AllClear` is a warning, unless the entry shows itself that it is over
 * (plan-iceland-warnings). The Icelandic Meteorological Office marks every warning so, and v1.74.24 to
 * v1.107.0 gave a ✅ for Iceland with warnings in force.
 *
 * Two saved Icelandic entries, cut to the fields that are read, go through the real `MeteoAlarmService` (the
 * JSON feed and the documents of the short list) and the real handlers.
 *
 * Mutations of `isMeteoAlarmNonWarning`, each red here: `AllClear` alone hides (the old rule); no test of
 * `expires`; the colour alone decides; no test of the reference; `msgType` in its place; the times compared as
 * text; the times read with `Date`; an absent time taken as an end; no test of green; an absent colour hides;
 * the old rule in `readView` only.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeteoAlarmCapAlert, MeteoAlarmCapInfo, MeteoAlarmWarningList } from '../../src/types/meteoalarm.js';
import { logger } from '../../src/utils/logger.js';
import { alertsAnswer, summaryAnswer } from '../helpers/meteoAlarmAnswer.js';
import {
  DOCUMENT_FOLDER,
  documentFolder,
  exchange,
  INDEX_PATH,
  shortList,
  type ListCountry,
  type Replies,
  type Reply
} from '../helpers/meteoAlarmShortList.js';

const NOW = new Date('2026-12-25T07:00:00Z');
const ICELAND: ListCountry = { slug: 'iceland', code: 'IS' };
const FEED = '/api/v1/warnings/feeds-iceland';
const LIST = '/feeds/meteoalarm-legacy-atom-iceland';
const UPDATED = '2026-12-25T06:50:00Z';
const TOO_LARGE: Reply = {
  throws: Object.assign(new Error('maxContentLength size of 1 exceeded'), { code: 'ERR_BAD_RESPONSE' })
};

const SAVED = JSON.parse(
  readFileSync(new URL('../fixtures/meteoalarm-iceland.json', import.meta.url), 'utf-8')
) as { warnings: Array<{ alert: MeteoAlarmCapAlert }> };
/** An `Alert` that names no message, and an `Update` that names one. Both are yellow, `AllClear`, and in force. */
const [FIRST, UPDATE] = SAVED.warnings.map(({ alert }) => alert);

const VERDICT_NONE = '✅ **No active weather alerts for Iceland.**\n\n';
const NOT_LISTED =
  "*1 entry not listed: Icelandic Meteorological Office marks it as no warning (green on MeteoAlarm's scale) or as over.*\n\n";
const ONE = '⚠️ **1 active warning for Iceland**\n\n';
const ONE_UNREAD =
  '⚠️ *1 entry in the MeteoAlarm feed could not be read and is not shown — this is not an all-clear.*\n\n' +
  'ℹ️ **No active weather alert for Iceland among the entries that could be read.**\n\n';

/** `alert` with other fields; `info` goes into each of its blocks. */
function changed(
  alert: MeteoAlarmCapAlert,
  fields: Partial<MeteoAlarmCapAlert>,
  info: Partial<MeteoAlarmCapInfo> = {}
): MeteoAlarmCapAlert {
  return { ...alert, ...fields, info: (alert.info ?? []).map(block => ({ ...block, ...info })) };
}

const levelOf = (value: string): Partial<MeteoAlarmCapInfo> => ({
  parameter: [{ valueName: 'awareness_level', value }]
});

/** Five minutes ahead of the clock, so that an ended message still passes the lifecycle filter. */
const AHEAD = '2026-12-25T07:05:00+00:00';
/** The shape of all 20 saved German cancellations: it names a message, and its validity ends at its own `sent`. */
const CANCELLATION = changed(UPDATE, { sent: AHEAD }, { expires: AHEAD });

const feedOf = (alerts: MeteoAlarmCapAlert[]): string => JSON.stringify({ warnings: alerts.map(alert => ({ alert })) });
const fromFeed = (...alerts: MeteoAlarmCapAlert[]): Promise<MeteoAlarmWarningList> =>
  exchange({ [FEED]: feedOf(alerts) }).service.getWarnings('is');

/** `get_alerts` for Iceland from the JSON feed with these entries. */
async function answer(...alerts: MeteoAlarmCapAlert[]): Promise<string> {
  return alertsAnswer('is', await fromFeed(...alerts));
}

/** A JSON entry as the CAP document of a short list. */
function documentOf(alert: MeteoAlarmCapAlert): string {
  const element = (name: string, value: unknown): string => {
    if (value === undefined) {
      return '';
    }
    if (Array.isArray(value)) {
      return value.map(item => element(name, item)).join('');
    }
    const body =
      typeof value === 'object' && value !== null
        ? Object.entries(value).map(([key, part]) => element(key, part)).join('')
        : String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;');
    return `<${name}>${body}</${name}>`;
  };
  return element('alert', alert).replace('<alert>', '<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">');
}

function listReplies(path: string, country: ListCountry | undefined, folder: string, alerts: MeteoAlarmCapAlert[]): Replies {
  const entries = alerts.map((alert, i) => ({ name: `d${i}`, identifier: alert.identifier ?? null }));
  const replies: Replies = { [path]: shortList(entries, UPDATED, country) };
  alerts.forEach((alert, i) => {
    replies[`${folder}d${i}`] = documentOf(alert);
  });
  return replies;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const level of ['info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Icelandic warnings, all marked AllClear', () => {
  it('the saved entries have the shape that was hidden', () => {
    expect([FIRST, UPDATE].map(alert => [alert.msgType, alert.references !== undefined])).toEqual([
      ['Alert', false],
      ['Update', true]
    ]);
    for (const block of [...(FIRST.info ?? []), ...(UPDATE.info ?? [])]) {
      expect(block.responseType).toEqual(['AllClear']);
    }
  });

  it('an Alert that names no message is listed', async () => {
    const text = await answer(FIRST);
    expect(text).toContain(`${ONE}🟡 **Weather Warning: Snow Storm** — Yellow (Moderate)\n`);
    expect(text).toContain('**Area:** Northwest Iceland\n');
    expect(text).not.toContain('✅');
    expect(text).not.toContain('not listed');
  });

  it('an Update that names a message and ends later is listed', async () => {
    const text = await answer(UPDATE);
    expect(text).toContain(`${ONE}🟡 **Weather Warning: Wind** — Yellow (Moderate)\n`);
    expect(text).toContain('**Area:** Northeast Iceland\n');
    expect(text).not.toContain('✅');
    expect(text).not.toContain('not listed');
  });

  it('both, in get_weather_summary', async () => {
    const text = await summaryAnswer('is', await fromFeed(FIRST, UPDATE), 'standard');
    expect(text).toContain('⚠️ **2 active warnings for Iceland**\n\n');
    expect(text).toContain('Northwest Iceland');
    expect(text).toContain('Northeast Iceland');
    expect(text).not.toContain(VERDICT_NONE);
  });

  it('after the last one has ended: a plain ✅', async () => {
    vi.setSystemTime(new Date('2026-12-25T18:00:00Z'));
    const text = await answer(FIRST, UPDATE);
    expect(text).toContain(`${VERDICT_NONE}---\n`);
  });

  it('two copies of one message, one of them marked: both are listed, so a yellow one hides no red one', async () => {
    const red = [{ valueName: 'awareness_level', value: '4; red; Extreme' }];
    const north = changed(FIRST, {}, { area: [{ areaDesc: 'North' }] });
    const south = changed(FIRST, {}, { area: [{ areaDesc: 'South' }], responseType: ['Prepare'], severity: 'Extreme', parameter: red });
    for (const text of [await answer(north, south), await answer(south, north)]) {
      expect(text).toContain('**2 active warnings for Iceland**');
      expect(text).toContain('**Area:** North\n');
      expect(text).toContain('**Area:** South\n');
      expect(text.match(/Extreme/g)?.length).toBeGreaterThan(0);
    }
  });

  it('with an unreadable status: counted, not shown', async () => {
    expect(await answer(changed(FIRST, { status: 'Actu\uFFFDl' }))).toContain(ONE_UNREAD);
  });

  it('as a second text beside one that has ended: counted, not shown', async () => {
    const [, english] = FIRST.info ?? [];
    const ended = { ...english, expires: '2026-12-25T06:00:00+00:00' };
    expect(await answer({ ...FIRST, info: [ended, english] })).toContain(ONE_UNREAD);
  });
});

describe('an AllClear hides an entry only with proof that it is over', () => {
  it('names a message and ends when it was sent: not listed', async () => {
    expect(await answer(CANCELLATION)).toContain(VERDICT_NONE + NOT_LISTED);
  });

  it('the same moment, written with another offset: not listed', async () => {
    const text = await answer(changed(CANCELLATION, {}, { expires: '2026-12-25T08:05:00+01:00' }));
    expect(text).toContain(VERDICT_NONE + NOT_LISTED);
  });

  it('green, with a later end: not listed', async () => {
    expect(await answer(changed(FIRST, {}, levelOf('1; green; Minor')))).toContain(VERDICT_NONE + NOT_LISTED);
  });

  it.each<[string, MeteoAlarmCapAlert]>([
    ['names no message', changed(CANCELLATION, { references: undefined })],
    ['ends one second after it was sent', changed(CANCELLATION, {}, { expires: '2026-12-25T07:05:01+00:00' })],
    ['no colour, and a later end', changed(UPDATE, {}, { parameter: [] })],
    ['sent has no time zone', changed(CANCELLATION, { sent: '2026-12-27T07:05:00' })],
    ['sent is absent', changed(CANCELLATION, { sent: undefined })],
    ['expires has no time zone', changed(CANCELLATION, {}, { expires: '2026-12-23T07:05:00' })],
    ['expires is absent', changed(CANCELLATION, {}, { expires: undefined })],
    ['not marked', changed(CANCELLATION, {}, { responseType: ['None'] })]
  ])('%s: listed', async (_name, alert) => {
    const text = await answer(alert);
    expect(text).toContain(ONE);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('not listed');
  });
});

describe('the same rule for the documents of the short list', () => {
  it('Iceland, when the full feed is too large: listed, with the note of the short list', async () => {
    const x = exchange({
      ...listReplies(LIST, ICELAND, documentFolder(ICELAND), [FIRST, UPDATE]),
      [FEED]: TOO_LARGE
    });
    const text = await alertsAnswer('is', await x.service.getWarnings('is'));
    expect(x.paths()).toContain(LIST);
    expect(text).toContain("*MeteoAlarm's full list for Iceland did not arrive");
    expect(text).toContain('⚠️ **2 active warnings for Iceland**\n\n');
    expect(text).toContain('Northwest Iceland');
    expect(text).toContain('Northeast Iceland');
    expect(text).not.toContain('not listed');
    expect(text).not.toContain('could not be read');
  });

  it('the Netherlands: a marked warning is listed, a cancellation is not, and there is never a ✅', async () => {
    const read = async (...alerts: MeteoAlarmCapAlert[]): Promise<string> => {
      const { service } = exchange(listReplies(INDEX_PATH, undefined, DOCUMENT_FOLDER, alerts));
      return alertsAnswer('nl', await service.getWarnings('nl'));
    };
    const both = await read(FIRST, CANCELLATION);
    expect(both).toContain('⚠️ **1 active warning for Netherlands**\n\n*1 entry not listed: KNMI marks it as no warning');
    expect(both).toContain('**Area:** Northwest Iceland\n');

    const ended = await read(CANCELLATION);
    expect(ended).toContain('*1 entry not listed: KNMI marks it as no warning');
    expect(ended).toContain('This is not an all-clear.');
    expect(ended).not.toContain('✅');
  });
});
