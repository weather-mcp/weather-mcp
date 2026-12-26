/**
 * `&amp;` as text in a MeteoAlarm area or headline is printed as `&` (plan-small-faults-1227 B1 to B4). Greece
 * publishes one area so. The real `MeteoAlarmService` with a stubbed adapter, through the full feed and through a
 * document of the short list, and the real `get_alerts` and `get_weather_summary`.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { MeteoAlarmWarning, MeteoAlarmWarningList } from '../../src/types/meteoalarm.js';
import { logger } from '../../src/utils/logger.js';
import { decodeDoubledAmpersand, singleLineText } from '../../src/utils/upstreamText.js';
import { alertsAnswer, summaryAnswer, warningList } from '../helpers/meteoAlarmAnswer.js';
import { DOCUMENT_FOLDER, exchange, INDEX_PATH, shortList } from '../helpers/meteoAlarmShortList.js';

type Info = Record<string, unknown>;
interface Entry {
  alert: { identifier: string; sender: string; sent: string; status: string; msgType: string; info: Info[] };
}
const recorded = JSON.parse(readFileSync(new URL('../fixtures/meteoalarm-event-names.json', import.meta.url), 'utf8')) as {
  feeds: { greece: Entry[] };
};
const greek = recorded.feeds.greece.find(({ alert }) => alert.identifier === '2.49.0.0.300.0.GR.261221131100.010000003') as Entry;
/** Inside the validity of the recorded entry, and of every made one. */
const CLOCK = '2026-12-22T04:00:00Z';

const throughFeed = (entries: readonly unknown[], slug = 'greece'): MeteoAlarmService =>
  exchange({ [`/api/v1/warnings/feeds-${slug}`]: JSON.stringify({ warnings: entries }) }).service;

const xml = (name: string, value: unknown): string =>
  value === undefined ? '' : `<${name}>${String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</${name}>`;
/** The same alert as the CAP document that a short list names, so an `&amp;` in the text is escaped twice. */
function documentOf({ alert }: Entry): string {
  const info = alert.info.map(block => {
    const parameters = (block.parameter as Array<{ valueName: string; value: unknown }>)
      .map(({ valueName, value }) => `<parameter>${xml('valueName', valueName)}${xml('value', value)}</parameter>`).join('');
    const areas = (block.area as Array<{ areaDesc: string }>).map(({ areaDesc }) => `<area>${xml('areaDesc', areaDesc)}</area>`).join('');
    const fields = ['language', 'event', 'urgency', 'severity', 'certainty', 'onset', 'expires', 'headline', 'description', 'instruction'];
    return `<info>${fields.map(field => xml(field, block[field])).join('')}${parameters}${areas}</info>`;
  });
  return (
    '<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    xml('identifier', alert.identifier) + xml('sender', alert.sender) + xml('sent', alert.sent) + xml('status', alert.status) +
    `${xml('msgType', alert.msgType)}<scope>Public</scope>${info.join('')}</alert>`
  );
}
/** The Netherlands is always read through the short list, so its route is the one of a document. */
const throughDocument = (entry: Entry): MeteoAlarmService =>
  exchange({
    [INDEX_PATH]: shortList([{ name: 'one', identifier: entry.alert.identifier }], CLOCK),
    [`${DOCUMENT_FOLDER}one`]: documentOf(entry)
  }).service;

/** One made warning in force at `CLOCK`. An `undefined` in `info` leaves the field out. */
function made(info: Info, identifier = 'made.1'): Entry {
  return {
    alert: {
      identifier, sender: 'noreply@example.org', sent: '2026-12-22T01:00:00+00:00', status: 'Actual', msgType: 'Alert',
      info: [{
        language: 'en-GB', event: 'Rain', severity: 'Moderate', urgency: 'Expected', certainty: 'Likely',
        expires: '2026-12-22T20:00:00+00:00', headline: 'A headline', area: [{ areaDesc: 'Valley' }],
        parameter: [{ valueName: 'awareness_type', value: '10; Rain' }, { valueName: 'awareness_level', value: '2; yellow; Moderate' }],
        ...info
      }]
    }
  };
}

const AREA = '**Area:** East Sterea & Evvoia';
const HEADLINE = '**Headline:** Yellow warning for East Sterea & Evvoia';
const linesOf = (text: string): string[] => text.split('\n');
const facts = (list: MeteoAlarmWarningList) => ({ unreadableCount: list.unreadableCount, listUpdated: list.listUpdated });
const answerOf = (country: string, list: MeteoAlarmWarningList, detail: string): Promise<string> =>
  alertsAnswer(country, warningList(list, facts(list)), { detail });
async function onlyWarning(service: MeteoAlarmService, country = 'gr'): Promise<MeteoAlarmWarning> {
  const list = await service.getWarnings(country);
  expect(list).toHaveLength(1);
  return list[0] as MeteoAlarmWarning;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(CLOCK) });
  for (const level of ['info', 'warn'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the recorded Greek entry', () => {
  it('is published with the escape as text', () => {
    expect(greek.alert.info[0]?.headline).toBe('Yellow warning for East Sterea &amp; Evvoia');
    expect(documentOf(greek)).toContain('<areaDesc>East Sterea &amp;amp; Evvoia</areaDesc>');
  });

  it.each(['standard', 'full'])('prints `&` through the full feed and through a document, at %s', async detail => {
    for (const [country, service] of [['gr', throughFeed([greek])], ['nl', throughDocument(greek)]] as const) {
      const text = await answerOf(country, await service.getWarnings(country), detail);
      expect(linesOf(text)).toContain(AREA);
      expect(linesOf(text)).toContain(HEADLINE);
      expect(text).not.toContain('&amp;');
    }
  });

  it('prints `&` in get_weather_summary too (G19)', async () => {
    const lines = linesOf(await summaryAnswer('gr', warningList(await throughFeed([greek]).getWarnings('gr')), 'standard'));
    expect(lines).toContain(AREA);
    expect(lines).toContain(HEADLINE);
  });
});

describe('what is decoded', () => {
  it.each([
    ['A &amp; B', 'A & B'],
    ['A &amp; B &amp; C', 'A & B & C'],
    ['A &amp;amp; B', 'A &amp; B'],
    ['&amp;lt;b&amp;gt;', '&lt;b&gt;'],
    ['&amp;#10;# x', '&#10;# x'],
    ['A & B', 'A & B'],
    ['&#225; &lt;b&gt; &quot; &apos; &nbsp; &#38; &#x26; &AMP; &amp', '&#225; &lt;b&gt; &quot; &apos; &nbsp; &#38; &#x26; &AMP; &amp'],
    ['no entity', 'no entity'],
    ['', '']
  ])('%s gives %s, in one pass and nothing else', async (published, printed) => {
    expect(decodeDoubledAmpersand(published)).toBe(printed);
    const entry = made({ headline: published, area: [{ areaDesc: published }, { areaDesc: 'Valley' }] });
    for (const [service, country] of [[throughFeed([entry]), 'gr'], [throughDocument(entry), 'nl']] as const) {
      const warning = await onlyWarning(service, country);
      expect(warning.headline ?? '').toBe(printed);
      expect(warning.areaDesc).toEqual(printed === '' ? ['Valley'] : [printed, 'Valley']);
    }
  });

  it('every area, and a country whose outlines are read', async () => {
    const entry = made({ headline: 'H &amp; I', area: ['One', 'A &amp; B', 'C &amp; D'].map(areaDesc => ({ areaDesc })) });
    for (const [service, country] of [[throughFeed([entry], 'switzerland'), 'ch'], [throughDocument(entry), 'nl']] as const) {
      const { headline, areaDesc } = await onlyWarning(service, country);
      expect({ headline, areaDesc }).toEqual({ headline: 'H & I', areaDesc: ['One', 'A & B', 'C & D'] });
    }
  });

  it('no new character but `&` comes out, so no line, fence, heading or tag can start', () => {
    for (const code of ['#10', '#13', '#x0A', '#96', '#42', '#35', '#62', '#8232', 'NewLine', 'grave', 'ast', 'num', 'lt', 'gt']) {
      const published = `Coast &amp;${code};&amp;${code};&amp;${code}; x`;
      expect(singleLineText(decodeDoubledAmpersand(published))).toBe(`Coast &${code};&${code};&${code}; x`);
    }
  });

  it('the text still goes through the one-line form at the render', async () => {
    const entry = made({ headline: 'One &amp;\n# two\n```', area: [{ areaDesc: 'Coast &amp;\n\n## Valley' }] });
    const lines = linesOf(await answerOf('gr', await throughFeed([entry]).getWarnings('gr'), 'full'));
    expect(lines).toContain('**Headline:** One & # two ```');
    expect(lines).toContain('**Area:** Coast & ## Valley');
  });

  it('`description` and `instruction` stay as published', async () => {
    const entry = made({ description: 'Rain &amp; wind', instruction: 'Stay &amp; wait' });
    for (const [service, country] of [[throughFeed([entry]), 'gr'], [throughDocument(entry), 'nl']] as const) {
      const text = await answerOf(country, await service.getWarnings(country), 'full');
      expect(text).toContain('Rain &amp; wind');
      expect(text).toContain('Stay &amp; wait');
    }
  });

  it('the event stays as published', async () => {
    expect((await onlyWarning(throughFeed([made({ event: 'Rain &amp; wind' })]))).event).toBe('Rain &amp; wind');
  });
});

describe('a damaged field', () => {
  it('a missing headline stays missing', async () => {
    const warning = await onlyWarning(throughFeed([made({ headline: undefined })]));
    expect(warning.headline).toBeUndefined();
  });

  it.each<[string, unknown]>([['a number', 7], ['null', null], ['a list', ['x &amp; y']], ['an object', {}]])(
    'a headline that is %s loses no warning of the country',
    async (_name, headline) => {
      const list = await throughFeed([made({ headline }, 'made.1'), greek]).getWarnings('gr');
      expect(list.map(({ identifier }) => identifier)).toEqual(['made.1', greek.alert.identifier]);
      expect(list[0]?.headline).toEqual(headline);
      expect(linesOf(await answerOf('gr', list, 'standard'))).toContain(HEADLINE);
    }
  );

  it('an area that is no text is still dropped', async () => {
    const area = [{ areaDesc: 7 }, null, 'x', { areaDesc: null }, {}, { areaDesc: '' }, { areaDesc: 'A &amp; B' }];
    expect((await onlyWarning(throughFeed([made({ area })]))).areaDesc).toEqual(['A & B']);
  });
});

describe('nothing else about a warning changes', () => {
  /** The feed with `&` in the place of each `&amp;`. */
  const clean = (entries: readonly Entry[]): Entry[] =>
    JSON.parse(JSON.stringify(entries).replaceAll('&amp;', '&')) as Entry[];

  it('one feed with and without the escape gives the same records, order and answer', async () => {
    const other = made({ headline: 'Red &amp; high', area: [{ areaDesc: 'X &amp; Y' }], severity: 'Extreme' }, 'made.2');
    const update: Entry = {
      alert: { ...made({ headline: 'New &amp; later' }, 'made.3').alert, msgType: 'Update', references: 'noreply@example.org,made.1,2026-12-22T01:00:00+00:00' } as Entry['alert']
    };
    const feed = [greek, made({}), other, update, ...recorded.feeds.greece.filter(entry => entry !== greek)];
    const list = await throughFeed(feed).getWarnings('gr');
    const cleaned = await throughFeed(clean(feed)).getWarnings('gr');
    expect(list.length).toBeGreaterThan(2);
    expect(list.map(({ identifier }) => identifier)).not.toContain('made.1');
    expect(list).toEqual(cleaned);
    for (const detail of ['summary', 'standard', 'full']) {
      expect(await answerOf('gr', list, detail)).toBe(await answerOf('gr', cleaned, detail));
    }
  });

  it('copies of one message merge as before, and an area in both forms is one', async () => {
    const copy = (areaDesc: string): Entry => made({ area: [{ areaDesc }] });
    const warning = await onlyWarning(throughFeed([copy('A &amp; B'), copy('C'), copy('A & B')]));
    expect(warning.areaDesc).toEqual(['A & B', 'C']);
  });

  it.each<[string[], string[]]>([
    [['A &amp; B', 'A & B'], ['A & B']],
    [['A & B', 'C', 'A &amp; B'], ['A & B', 'C']],
    // No escape, so the repeat stays as published.
    [['A & B', 'A & B'], ['A & B', 'A & B']]
  ])('one block with the areas %j lists %j', async (published, expected) => {
    const entry = made({ area: published.map(areaDesc => ({ areaDesc })) });
    for (const [service, country] of [[throughFeed([entry]), 'gr'], [throughDocument(entry), 'nl']] as const) {
      expect((await onlyWarning(service, country)).areaDesc).toEqual(expected);
    }
  });

  it('two messages with one text stay two', async () => {
    const list = await throughFeed([made({ headline: 'A &amp; B' }, 'made.1'), made({ headline: 'A & B' }, 'made.2')]).getWarnings('gr');
    expect(list.map(({ headline }) => headline)).toEqual(['A & B', 'A & B']);
  });

  it('a second read, from the cache, is the same and is not decoded again', async () => {
    const service = throughFeed([made({ headline: 'A &amp;amp; B' })]);
    expect((await onlyWarning(service)).headline).toBe('A &amp; B');
    expect((await onlyWarning(service)).headline).toBe('A &amp; B');
  });
});
