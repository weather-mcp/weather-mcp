/**
 * The heading of a MeteoAlarm warning whose published event names no hazard: MeteoAlarm's own hazard word from
 * `awareness_type` takes its place (plan-norway-fallback-and-event-names D8 to D11).
 *
 * The real `MeteoAlarmService` with a stubbed adapter, through the full feed and through the documents of the short
 * list. The Greek entries are recorded; those of Romania and Luxembourg are made from archived list entries (the
 * fixture says so). The Greek entries need three clocks, because the feed keeps ended ones.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { isMeteoAlarmNonWarning, type MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { MeteoAlarmWarning, MeteoAlarmWarningList } from '../../src/types/meteoalarm.js';
import { logger } from '../../src/utils/logger.js';
import { meteoAlarmPoint, summaryAnswer, warningList } from '../helpers/meteoAlarmAnswer.js';
import { DOCUMENT_FOLDER, exchange, INDEX_PATH, shortList } from '../helpers/meteoAlarmShortList.js';

type Info = Record<string, unknown>;
interface Entry {
  alert: { identifier: string; sender: string; sent: string; status: string; msgType: string; info: Info[] };
}
const recorded = JSON.parse(readFileSync(new URL('../fixtures/meteoalarm-event-names.json', import.meta.url), 'utf8')) as {
  greece: Record<'greenThunderstorm' | 'yellowWind' | 'yellowThunderstorm' | 'orangeThunderstorm' | 'yellowRain' | 'orangeRain', Entry>;
  romania: Entry;
  luxembourg: Entry;
  feeds: Record<string, Entry[]>;
};

const GREEN_CLOCK = '2026-12-20T14:00:30Z';
const WIND_CLOCK = '2026-12-21T18:30:00Z';
const RAIN_CLOCK = '2026-12-24T14:00:00Z';
const ROMANIA_CLOCK = '2026-02-02T09:00:00Z';
const LUXEMBOURG_CLOCK = '2023-12-09T20:00:00Z';

const SLUGS: Record<string, string> = { gr: 'greece', ro: 'romania', lu: 'luxembourg' };
const throughFeed = (entries: readonly unknown[], slug = 'greece'): MeteoAlarmService =>
  exchange({ [`/api/v1/warnings/feeds-${slug}`]: JSON.stringify({ warnings: entries }) }).service;

const xml = (name: string, value: unknown): string =>
  value === undefined ? '' : `<${name}>${String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</${name}>`;
/** The same alert as the CAP document that a short list names. */
function documentOf({ alert }: Entry): string {
  const info = alert.info.map(block => {
    const parameters = (block.parameter as Array<{ valueName: string; value: unknown }>)
      .map(({ valueName, value }) => `<parameter>${xml('valueName', valueName)}${xml('value', value)}</parameter>`).join('');
    const areas = (block.area as Array<{ areaDesc: string }>).map(({ areaDesc }) => `<area>${xml('areaDesc', areaDesc)}</area>`).join('');
    const fields = ['language', 'event', 'urgency', 'severity', 'certainty', 'onset', 'expires', 'headline', 'description'];
    return `<info>${fields.map(field => xml(field, block[field])).join('')}${parameters}${areas}</info>`;
  });
  return (
    '<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    xml('identifier', alert.identifier) + xml('sender', alert.sender) + xml('sent', alert.sent) + xml('status', alert.status) +
    `${xml('msgType', alert.msgType)}<scope>Public</scope>${info.join('')}</alert>`
  );
}
/** The Netherlands is always read through the short list, so its route is the one of a document. */
const throughDocument = (entry: Entry, clock: string): MeteoAlarmService =>
  exchange({
    [INDEX_PATH]: shortList([{ name: 'one', identifier: entry.alert.identifier }], clock),
    [`${DOCUMENT_FOLDER}one`]: documentOf(entry)
  }).service;

const at = (clock: string): void => {
  vi.setSystemTime(new Date(clock));
};
const eventsOf = async (service: MeteoAlarmService, country: string): Promise<Array<string | undefined>> =>
  (await service.getWarnings(country)).map(({ event }) => event);

/** One made warning, in force at `RAIN_CLOCK`. `undefined` leaves a field out (G95). */
function made(event: unknown, type: unknown, level: unknown = '2; yellow; Moderate', over: Info = {}): Entry {
  const parameter = [
    ...(type === undefined ? [] : [{ valueName: 'awareness_type', value: type }]),
    ...(level === undefined ? [] : [{ valueName: 'awareness_level', value: level }])
  ];
  return {
    alert: {
      identifier: 'made.1', sender: 'noreply@example.org', sent: '2026-12-24T12:00:00+00:00', status: 'Actual', msgType: 'Alert',
      info: [{
        language: 'en-GB', ...(event === undefined ? {} : { event }), severity: 'Moderate', urgency: 'Expected', certainty: 'Likely',
        expires: '2026-12-25T08:00:00+00:00', headline: 'A headline', area: [{ areaDesc: 'Valley' }], parameter, ...over
      }]
    }
  };
}

async function answer(country: string, service: MeteoAlarmService, detail = 'standard'): Promise<string> {
  const result = await handleGetAlerts(
    { ...meteoAlarmPoint(country), detail },
    {} as unknown as NOAAService,
    { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    service,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    country
  );
  return result.content.map(({ text }) => text).join('');
}
const headings = (text: string): string[] => text.split('\n').filter(line => /^\S+ \*\*[^*]+\*\* — /u.test(line));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(RAIN_CLOCK) });
  for (const level of ['info', 'warn'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('each published form, through the full feed and through a document of the short list', () => {
  const { greece, romania, luxembourg } = recorded;
  it.each<[string, string, Entry, string, string]>([
    ['Greece, green', 'gr', greece.greenThunderstorm, GREEN_CLOCK, 'Thunderstorm warning'],
    ['Greece, yellow wind', 'gr', greece.yellowWind, WIND_CLOCK, 'Wind warning'],
    ['Greece, yellow thunderstorm', 'gr', greece.yellowThunderstorm, RAIN_CLOCK, 'Thunderstorm warning'],
    ['Greece, orange thunderstorm', 'gr', greece.orangeThunderstorm, RAIN_CLOCK, 'Thunderstorm warning'],
    ['Greece, yellow rain', 'gr', greece.yellowRain, RAIN_CLOCK, 'Rain warning'],
    ['Greece, orange rain', 'gr', greece.orangeRain, RAIN_CLOCK, 'Rain warning'],
    ['Romania', 'ro', romania, ROMANIA_CLOCK, 'Low-temperature warning'],
    ['Luxembourg', 'lu', luxembourg, LUXEMBOURG_CLOCK, 'Wind warning'],
    ['no event', 'gr', made(undefined, '13; rain-flood'), RAIN_CLOCK, 'Rain-flood warning'],
    ['a blank event', 'gr', made('  ', '7; coastalevent'), RAIN_CLOCK, 'Coastalevent warning'],
    ['No Text', 'gr', made(' No Text ', '4; Fog'), RAIN_CLOCK, 'Fog warning'],
    ['codes with no space and with decimals', 'gr', made('awareness_type=07,awareness_level=2.0', '7; coastalevent'), RAIN_CLOCK, 'Coastalevent warning']
  ])('%s', async (_name, country, entry, clock, event) => {
    at(clock);
    expect(await eventsOf(throughFeed([entry], SLUGS[country]), country)).toEqual([event]);
    expect(await eventsOf(throughDocument(entry, clock), 'nl')).toEqual([event]);
  });

  it('the rendered headings', async () => {
    at(ROMANIA_CLOCK);
    expect(headings(await answer('ro', throughFeed([romania], 'romania')))).toEqual(['🟡 **Low-temperature warning** — Yellow (Moderate)']);
    at(LUXEMBOURG_CLOCK);
    expect(headings(await answer('lu', throughFeed([luxembourg], 'luxembourg')))).toEqual(['🟡 **Wind warning** — Yellow (Moderate)']);
    at(RAIN_CLOCK);
    expect(headings(await answer('gr', throughFeed([greece.yellowRain, greece.orangeThunderstorm])))).toEqual([
      '🟠 **Thunderstorm warning** — Orange (Severe)',
      '🟡 **Rain warning** — Yellow (Moderate)'
    ]);
    expect(headings(await answer('gr', throughFeed([made('no text', undefined)])))).toEqual(['🟡 **Weather warning** — Yellow (Moderate)']);
  });

  it('the headline, the description and the areas stay as published', async () => {
    const text = await answer('gr', throughFeed([greece.orangeRain]), 'full');
    const [info] = greece.orangeRain.alert.info;
    expect(text).toContain('**Headline:** Orange warning for East Peloponnisos\n');
    expect(text).toContain('\n**Area:** East Peloponnisos\n');
    expect(info.description).toMatch(/\w/);
    expect(text).toContain(String(info.description));
  });

  it('get_weather_summary prints the same heading', async () => {
    const list = warningList(await throughFeed([greece.orangeRain]).getWarnings('gr'));
    expect(headings(await summaryAnswer('gr', list, 'standard'))).toEqual(['🟠 **Rain warning** — Orange (Severe)']);
  });
});

describe('what stays as published', () => {
  it.each<[string, unknown]>([
    // The colour in the event is not the one that was read, or none was read: the event says something of its own.
    ['Yellow Warning', '3; orange; Severe'],
    ['Yellow Warning', undefined],
    ['Yellow Warning', 'high'],
    ['awareness_type=1, awareness_level=2', undefined],
    // A damaged level: the word in the place of the colour is a hazard.
    ['Wind Warning', '2; Wind; Moderate'],
    ['awareness_type=1, awareness_level=2', '2; Wind; Moderate'],
    ['Yellow Fog Warning', '2; yellow; Moderate'],
    ['Wind Level 1', '2; yellow; Moderate'],
    ['Moderate wind warning', '2; yellow; Moderate'],
    ['FOG', '2; yellow; Moderate'],
    ['Warning', '2; yellow; Moderate'],
    ['Green warning for fog', '1; green; Minor'],
    ['awareness_type=1, awareness_level=2 strong', '2; yellow; Moderate'],
    ['no text available', '2; yellow; Moderate']
  ])('%s with the level %s', async (event, level) => {
    const [info] = made(event, '1; Wind').alert.info;
    const parameter = (info.parameter as unknown[]).slice(0, 1).concat(level === undefined ? [] : [{ valueName: 'awareness_level', value: level }]);
    expect(await eventsOf(throughFeed([made(event, '1; Wind', undefined, { parameter })]), 'gr')).toEqual([event]);
  });
});

describe('the word of `awareness_type`', () => {
  const UNUSABLE: Array<[string, unknown]> = [
    ['absent', undefined], ['a number only', '6'], ['no number', '; x-ray'], ['a word only', 'Wind'], ['a number type', 6],
    ['an object', { a: 1 }], ['an object that cannot be made text', { toString: 1, valueOf: 1 }], ['a list', ['6; Wind']], ['null', null], ['Markdown', '6; **x**'], ['two lines', '6; wind\n# x'], ['a digit in it', '6; wind 9'],
    ['200 letters', `6; ${'a'.repeat(200)}`], ['one letter', '6; x'], ['41 letters', `6; ${'a'.repeat(41)}`], ['nothing after it', '6; '],
    ['a hyphen at the end', '6; snow-']
  ];
  it.each(UNUSABLE)('%s: not used', async (_name, type) => {
    expect(await eventsOf(throughFeed([made('no text', type)]), 'gr')).toEqual([undefined]);
    expect(await eventsOf(throughFeed([made('Yellow Warning', type)]), 'gr')).toEqual(['Yellow Warning']);
    expect(await eventsOf(throughFeed([made('awareness_type=6, awareness_level=2', type)]), 'gr')).toEqual(['awareness_type=6, awareness_level=2']);
  });

  it.each([
    ['2; xy', 'Xy warning'],
    [`6; ${'A'.repeat(40)}`, `A${'a'.repeat(39)} warning`],
    ['5; high-temperature', 'High-temperature warning'],
    ['8;forest-fire', 'Forest-fire warning'],
    [' 2 ;  Snow Ice ', 'Snow ice warning']
  ])('%s: %s', async (type, event) => {
    expect(await eventsOf(throughFeed([made('no text', type)]), 'gr')).toEqual([event]);
  });

  it('a damaged list of parameters fails nothing', async () => {
    for (const parameter of [undefined, null, 'x', {}, [null, 7, 'x', { value: '1; Wind' }]]) {
      expect(await eventsOf(throughFeed([made('no text', undefined, undefined, { parameter })]), 'gr')).toEqual([undefined]);
    }
  });

  it('an event that is no text counts as absent', async () => {
    expect(await eventsOf(throughFeed([made(7, '1; Wind'), made({}, '4; Fog')]), 'gr')).toEqual(['Wind warning', 'Fog warning']);
  });

  it('comes from the block that is shown', async () => {
    const entry = made('Yellow Warning', '10; Rain');
    entry.alert.info.unshift({ ...made('Κίτρινη Προειδοποίηση', '1; Wind').alert.info[0], language: 'el-GR' });
    expect(await eventsOf(throughFeed([entry]), 'gr')).toEqual(['Rain warning']);
  });
});

describe('copies of one message', () => {
  it('rain and wind, both "Yellow Warning": two warnings', async () => {
    const wind = made('Yellow Warning', '1; Wind', undefined, { area: [{ areaDesc: 'Coast' }] });
    const rain = made('Yellow Warning', '10; Rain');
    const list = await throughFeed([rain, wind]).getWarnings('gr');
    expect(list.map(({ event, areaDesc }) => [event, areaDesc])).toEqual([['Rain warning', ['Valley']], ['Wind warning', ['Coast']]]);
  });

  it('a damaged level with a hazard in the place of the colour: two warnings, in both orders and on both routes', async () => {
    const north = made('Wind Warning', '10; Rain', '2; Wind; Moderate', { area: [{ areaDesc: 'North' }] });
    const south = made('Rain warning', '10; Rain', '2; Wind; Moderate', { area: [{ areaDesc: 'South' }] });
    for (const order of [[north, south], [south, north]]) {
      const list = await throughFeed(order).getWarnings('gr');
      expect(list.map(({ event, areaDesc }) => [event, areaDesc]).sort()).toEqual([['Rain warning', ['South']], ['Wind Warning', ['North']]]);
    }
    expect(await eventsOf(throughDocument(north, RAIN_CLOCK), 'nl')).toEqual(['Wind Warning']);
  });

  it('one hazard and two areas: one warning with both', async () => {
    const list = await throughFeed([
      made('Yellow Warning', '10; Rain'),
      made('Yellow Warning', '10; Rain', '2; yellow; Moderate', { area: [{ areaDesc: 'Coast' }] })
    ]).getWarnings('gr');
    expect(list.map(({ event, areaDesc }) => [event, areaDesc])).toEqual([['Rain warning', ['Valley', 'Coast']]]);
  });
});

describe('a few entries of each of 15 recorded feeds', () => {
  const CODES: Record<string, string> = {
    austria: 'at', belgium: 'be', bulgaria: 'bg', croatia: 'hr', czechia: 'cz', denmark: 'dk', finland: 'fi', france: 'fr',
    germany: 'de', greece: 'gr', italy: 'it', norway: 'no', poland: 'pl', spain: 'es', switzerland: 'ch'
  };

  it('no warning is lost and none is made: the numbers of before', async () => {
    at(GREEN_CLOCK);
    const numbers: Record<string, [number, number]> = {};
    const changed: string[] = [];
    for (const [slug, entries] of Object.entries(recorded.feeds)) {
      const list: MeteoAlarmWarningList = await throughFeed(entries, slug).getWarnings(CODES[slug]);
      expect(list.unreadableCount, slug).toBeUndefined();
      const over = list.filter(isMeteoAlarmNonWarning).length;
      numbers[slug] = [list.length - over, over];
      const published = new Set(entries.flatMap(({ alert }) => alert.info.map(({ event }) => event)));
      changed.push(...list.filter(({ event }: MeteoAlarmWarning) => !published.has(event)).map(({ event }) => `${slug}: ${event}`));
    }
    // [warnings, entries that are none], from the code before this change.
    expect(numbers).toEqual({
      austria: [5, 0], belgium: [1, 1], bulgaria: [0, 5], croatia: [4, 1], czechia: [2, 1], denmark: [0, 5], finland: [2, 0], france: [5, 0],
      germany: [5, 0], greece: [4, 1], italy: [1, 4], norway: [1, 1], poland: [5, 0], spain: [5, 0], switzerland: [3, 0]
    });
    expect(changed).toEqual([
      'greece: Thunderstorm warning', 'greece: Wind warning', 'greece: Thunderstorm warning', 'greece: Thunderstorm warning', 'greece: Rain warning'
    ]);
  });
});
