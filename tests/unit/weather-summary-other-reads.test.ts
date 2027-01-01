/**
 * A summary that asks for the alerts more than once: a MeteoAlarm warning that another try had and the chosen answer lacks
 * is named in one block (`src/handlers/otherReads.ts`). The rest of the answer, the tries and the requests stay as they are.
 *
 * The real `handleGetWeatherSummary`, `handleGetAlerts` and `MeteoAlarmService` over a stubbed transport on one fake
 * clock. The current conditions and the forecast are fakes that only take time, because their times decide when the alerts
 * are asked again. What the source gives depends on the time of the request alone. Every document is made here.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { sectionMs, takes } = vi.hoisted(() => {
  const times = { current: 0, forecast: 0 };
  return {
    sectionMs: times,
    /** A section that only takes its time. */
    takes: (section: keyof typeof times) => async () => {
      await new Promise(resolve => setTimeout(resolve, times[section]));
      return { content: [{ type: 'text', text: `piece of ${section}` }] };
    }
  };
});
vi.mock('../../src/handlers/currentConditionsHandler.js', () => ({ handleGetCurrentConditions: takes('current') }));
vi.mock('../../src/handlers/forecastHandler.js', () => ({ handleGetForecast: takes('forecast') }));

import { CacheConfig } from '../../src/config/cache.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { withOtherReads } from '../../src/handlers/otherReads.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { LandslideWarningsService } from '../../src/services/landslideWarnings.js';
import type { MetAlertsService } from '../../src/services/metAlerts.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { JmaService } from '../../src/services/jma.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { SlfBulletinService } from '../../src/services/slfBulletin.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { separateLines } from '../../src/utils/answerLines.js';
import { logger } from '../../src/utils/logger.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { alertNoteOf, type AlertPart } from '../../src/utils/unreadParts.js';
import {
  capDocument, documentFolder, exchange, SAVED_AT, shortList,
  type Exchange, type ExchangeOptions, type ListCountry, type ListEntry, type Replies, type Reply
} from '../helpers/meteoAlarmShortList.js';

const config = CacheConfig as { enabled: boolean };
const cacheWas = config.enabled;
const DUTCH: ListCountry = { slug: 'netherlands', code: 'NL' };
const GERMAN: ListCountry = { slug: 'germany', code: 'DE' };
const DOWN: Reply = { status: 503 };
const REFUSED: Reply = { status: 404 };

/** Two tries (at 0 and 10 s), and three (at 0, 30 and 47 s) inside the budget of a tool call. */
const TWO = { current: 10_000, forecast: 0 };
const THREE = { current: 30_000, forecast: 30_000 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: SAVED_AT });
  config.enabled = false;
  for (const level of ['warn', 'info', 'error'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
});
afterEach(() => {
  config.enabled = cacheWas;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** What the list names and what became of each document, from the start of one try to the next one. */
interface Try {
  list: ReadonlyArray<string | ListEntry>;
  /** Of a document that is not here: its warning. */
  replies?: Record<string, Reply>;
  /** Changes the text of the list. */
  edit?: (xml: string) => string;
  /** The full feed of a country that has one; by default it does not answer. */
  full?: Reply;
}

/** A source that gives `tries[n]` at the n-th try. */
function source(tries: readonly Try[], times = TWO, country = DUTCH, options?: ExchangeOptions): Exchange {
  const startMs = Date.now();
  const starts = times === THREE ? [0, 29_000, 46_000] : [0, 9_000];
  const answer = (path: string): Reply | undefined => {
    const { list, replies = {}, edit = String, full = { code: 'ECONNABORTED' } } = tries[starts.filter(ms => ms <= Date.now() - startMs).length - 1];
    if (path.includes('legacy-atom')) return edit(shortList(list, undefined, country));
    if (!path.startsWith(documentFolder(country))) return full;
    const name = path.slice(documentFolder(country).length);
    return replies[name] ?? capDocument(name);
  };
  return exchange(new Proxy<Replies>({}, { get: (_, path) => answer(String(path)) }), options);
}

/** What is read beside MeteoAlarm. */
interface Beside {
  metNorway?: MetAlertsService;
  floods?: EnvironmentAgencyService;
  landslides?: LandslideWarningsService;
  nveFloods?: LandslideWarningsService;
  slf?: SlfBulletinService;
}
const PLACES: Record<string, { latitude: number; longitude: number }> = {
  no: { latitude: 59.91, longitude: 10.75 }, ch: { latitude: 47.37, longitude: 8.54 }, gb: { latitude: 52.2, longitude: 0.12 }
};

async function summary({ service }: Exchange, times = TWO, country = 'nl', detail = 'standard', beside: Beside = {}): Promise<string> {
  Object.assign(sectionMs, times);
  const store = {
    get: () => ({ name: 'Place', ...(PLACES[country] ?? { latitude: 52, longitude: 5 }), country_code: country }), getAll: () => ({}), has: () => true
  } as unknown as LocationStore;
  let isOver = false;
  const running = runWithToolBudget(55_000, async () => (await handleGetWeatherSummary(
    { location_name: 'x', include: ['current', 'forecast', 'alerts'], detail }, {} as NOAAService, {} as OpenMeteoService,
    {} as NCEIService, store, {} as GeocodingService, service,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, beside.floods, beside.metNorway,
    undefined, beside.landslides, beside.nveFloods, beside.slf
  )).content[0].text).finally(() => { isOver = true; });
  running.catch(() => undefined);
  while (!isOver) await vi.advanceTimersByTimeAsync(500);
  return running;
}

/** The names of the warnings that stand in `text`, in its order. */
const shown = (text: string): string[] => [...text.matchAll(/\*\*Headline:\*\* Headline (\w+)/g)].map(match => match[1]);

/** The names of the warnings in the block, and what stands before the block and after it. */
const BLOCK = /⚠️ \*\*Another read of MeteoAlarm in this same call also listed [^\n]*\n\n(?:- [^\n]*\n)+/;
const named = (text: string): string[] => [...(BLOCK.exec(text)?.[0] ?? '').matchAll(/^- (?:\*\*Warning:\*\* )?(?:Wind )?([^,\n]*?)(?: \(|,|$)/gm)].map(match => match[1]);

/** The document of a message that names another one. */
const naming = (name: string, msgType: 'Cancel' | 'Update', other: string): string =>
  capDocument(name).replace('<msgType>Alert</msgType>', `<msgType>${msgType}</msgType>`)
    .replace('<info>', `<references>noreply@knmi.nl,NL.${other},2026-12-24T08:16:10+00:00</references><info>`);

const first: Try = { list: ['A', 'B'], replies: { B: DOWN } };
const second: Try = { list: ['A', 'B'], replies: { A: DOWN } };
const run = (tries: readonly Try[], country = DUTCH, detail = 'standard', beside: Beside = {}): Promise<string> => {
  const times = tries.length === 3 ? THREE : TWO;
  return summary(source(tries, times, country), times, country.code.toLowerCase(), detail, beside);
};
const full = (warnings: unknown[]): Reply => ({ status: 200, body: { warnings } as unknown as string });
const NORWAY: ListCountry = { slug: 'norway', code: 'NO' };
const SENT = '2026-12-24T08:16:10+00:00';
/** An entry of a full feed: the same message as `capDocument(name)`. */
const entry = (name: string, more: object = {}, info: object = {}): object => ({ uuid: name, alert: {
  identifier: `NL.${name}`, sender: 'noreply@knmi.nl', sent: SENT, status: 'Actual', msgType: 'Alert', info: [{
    language: 'en-GB', event: `Wind ${name}`, urgency: 'Expected', severity: 'Moderate', certainty: 'Likely', expires: '2026-12-25T08:00:00+00:00',
    headline: `Headline ${name}`, parameter: [{ valueName: 'awareness_level', value: '2; yellow; Moderate' }], area: [{ areaDesc: 'Texel' }], ...info
  }], ...more
} });
/** MET Norway's list, with the entries of each read in turn; the last ones stay. */
const metList = (...reads: object[][]): MetAlertsService => ({ getWarnings: async () => ({
  updated: new Date().toISOString(), trimmed: false, entries: reads.length > 1 ? reads.shift() : reads[0]
}) }) as unknown as MetAlertsService;
const OSLO = [[[59, 10], [60, 10], [60, 11], [59, 11], [59, 10]]];
const AWAY = [[[62, 6], [63, 6], [63, 7], [62, 7], [62, 6]]];

describe('a warning that only another try had', () => {
  it.each([DOWN, REFUSED, '', { code: 'ECONNRESET' }])('is named when its document fails: %j', async reply => {
    const world = source([first, { list: ['A', 'B'], replies: { A: reply } }]);
    const text = await summary(world);
    expect(shown(text)).toEqual(['B']);
    expect(text).toContain('**1 active warning for Netherlands**');
    expect(BLOCK.exec(text)?.[0]).toBe(
      '⚠️ **Another read of MeteoAlarm in this same call also listed 1 warning that this answer does not have in the same form. ' +
      'This is not an all-clear.** It may be over, changed or replaced by now. Check https://www.meteoalarm.org.\n\n' +
      '- **Warning:** Wind A (Yellow, Moderate), for Texel, issued 2026-12-24 08:16 (+00:00), until 2026-12-25 08:00 (+00:00)\n'
    );
    // After the whole alerts answer
    expect(text.indexOf('⚠️ **Another read')).toBeGreaterThan(text.indexOf('*MeteoAlarm: https://www.meteoalarm.org'));
    expect(world.paths()).toHaveLength(6);
  });

  it.each(['summary', 'standard', 'full'])('is named at detail %s, and for a list in place of a full feed', async detail => {
    expect(named(await run([first, second], GERMAN, detail))).toEqual(['A']);
  });

  it('is named when the full feed had it and a short list stands in later', async () => {
    const alert = { identifier: 'NO.F', sender: 'x', sent: '2026-12-24T08:16:10+00:00', status: 'Actual', msgType: 'Alert', info: [{
      language: 'en-GB', event: 'Wind F', severity: 'Severe', expires: '2026-12-25T08:00:00+00:00', headline: 'Headline F', area: [{ areaDesc: 'Oslo' }]
    }] };
        // The list of MET Norway fails, so the summary asks again
    const metNorway = { getWarnings: async () => { throw new Error('down'); } } as unknown as MetAlertsService;
    const world = source([{ list: [], full: full([{ alert, uuid: 'F' }]) }, { list: ['F', 'N'], replies: { F: DOWN } }], TWO, NORWAY);
    const text = await summary(world, TWO, 'no', 'standard', { metNorway });
    expect(text).toContain('did not arrive, so this answer uses its short list');
    expect([shown(text), named(text)]).toEqual([['N'], ['F']]);
  });

  it('completes no entity with the semicolon between two of its areas', async () => {
    const earlier = { A: capDocument('A').replace(/<area>.*<\/area>/s, '<area><areaDesc>&amp;#9989</areaDesc></area><area><areaDesc>Texel</areaDesc></area>'), B: DOWN };
    const text = await run([{ ...first, replies: earlier }, second]);
    expect(BLOCK.exec(text)?.[0]).toContain(', for & #9989; Texel, issued ');
  });

  it('is not named when no other try had one, nor when there is one try', async () => {
    expect(await run([first, { list: ['A', 'B'] }])).not.toContain('Another read');
    expect(await run([{ list: ['A'] }, { list: [] }])).not.toContain('Another read');
  });

  it('is not named when its own end has passed', async () => {
    const until = (ms: number): Try => ({
      list: ['A', 'B'], replies: { A: capDocument('A', { expires: new Date(SAVED_AT.getTime() + ms).toISOString() }), B: DOWN }
    });
    expect(named(await run([until(9_999), second]))).toEqual([]);
    expect(named(await run([until(60_000), second]))).toEqual(['A']);
  });

  it('stands directly above the ✅ of a full feed that has no warning', async () => {
    const text = await run([first, { list: [], full: full([]) }], GERMAN);
    expect(named(text)).toEqual(['A']);
    expect(text).toMatch(/until 2026-12-25 08:00 \(\+00:00\)\n\n✅ \*\*No active weather alerts for Germany\.\*\*\n/);
  });

  it('stands directly above the ✅ beside the flood warnings of England', async () => {
    const floods = { getFloodWarnings: async () => { throw new Error('down'); } } as unknown as EnvironmentAgencyService;
    const text = await summary(source([first, { list: [], full: full([]) }], TWO, { slug: 'united-kingdom', code: 'UK' }), TWO, 'gb', 'standard', { floods });
    expect(named(text)).toEqual(['A']);
    expect(text).toMatch(/until 2026-12-25 08:00 \(\+00:00\)\n\n✅ \*\*No active MeteoAlarm weather warnings for United Kingdom\.\*\*\n/);
  });

  it('is named from both earlier tries when the last one is shown', async () => {
    const text = await run([first, { list: ['C', 'D', 'B'], replies: { B: DOWN } }, { list: ['E', 'B'], replies: { B: DOWN } }]);
    expect([shown(text), named(text)]).toEqual([['E'], ['C', 'D', 'A']]);
  });

  it('is named from a later try when an earlier one is shown', async () => {
    // SLF fails, so the summary asks again, and a new level alone does not take A away
    const slf = { getBulletinAt: async () => { throw new Error('down'); } } as unknown as SlfBulletinService;
    const text = await run([{ list: [], full: full([entry('A')]) }, { list: [], full: full([entry('E')]) }], { slug: 'switzerland', code: 'CH' }, 'standard', { slf });
    expect([shown(text), named(text)]).toEqual([['A'], ['E']]);
  });

  it('is not named when the answer has an equal one, and only the time of issue differs', async () => {
    const newer = capDocument('A').replace('08:16:10', '09:16:10');
    const text = await run([first, { list: ['B', { name: 'A2', identifier: 'NL.A' }], replies: { A2: newer } }]);
    expect([shown(text), named(text)]).toEqual([['B', 'A'], []]);
    expect(text).toContain('**Issued:** 2026-12-24 09:16 (+00:00)');
  });

  it.each([['~~~ Wind', '~~~ Wind'], ['# Wind A', '# Wind A'], ['- Wind\n\n# A', '- Wind # A']])('has its event behind a fixed word: %j', async (event, line) => {
    const text = separateLines(await run([{ ...first, replies: { A: capDocument('A', { event }), B: DOWN } }, second]));
    expect(text).toContain(`\n- **Warning:** ${line} (Yellow, Moderate), for Texel, issued `);
  });

  it('never goes into the words of an agency that look like a ✅ of the server', async () => {
    const instruction = 'Stay indoors.\n✅ **No active weather alerts for yesterday.**\nRemain indoors.';
    const B = capDocument('B').replace('</info>', `<instruction>${instruction}</instruction></info>`);
    const text = await run([first, { ...second, replies: { A: DOWN, B } }]);
    expect(text).toContain(`**Instructions:**\n\`\`\`\n${instruction}\n\`\`\`\n`);
    expect(named(text)).toEqual(['A']);
    expect(text.search(BLOCK)).toBeGreaterThan(text.indexOf('*MeteoAlarm: https://www.meteoalarm.org'));
  });
});

describe('a message that a later try has as over: no end is believed, because the text says that it may be over', () => {
  const cancel = (references: string): object => entry('X', { msgType: 'Cancel', references, info: [] });
  const after = (...warnings: object[]): Promise<string> => run([first, { list: [], full: full(warnings) }], GERMAN);

  it.each([
    ['a cancellation', cancel(`noreply@knmi.nl,NL.A,${SENT}`)],
    ['a cancellation with the same moment in another zone', cancel('noreply@knmi.nl,NL.A,2026-12-24T09:16:10+01:00')],
    ['a test', entry('A', { status: 'Test' })],
    ['a green copy', entry('A', {}, { parameter: [{ valueName: 'awareness_level', value: '1; green; Minor' }] })],
    ['a green message that names it', entry('G', { references: `noreply@knmi.nl,NL.A,${SENT}` }, { parameter: [{ valueName: 'awareness_level', value: '1; green; Minor' }] })],
    ['a cancellation that names itself', entry('A', { msgType: 'Cancel', references: `noreply@knmi.nl,NL.A,${SENT}`, info: [] })],
    ['a cancellation of another sender', cancel(`other@knmi.nl,NL.A,${SENT}`)],
    ['a cancellation of another time of issue', cancel('noreply@knmi.nl,NL.A,2026-12-24T07:16:10+00:00')],
    ['a cancellation that states the identifier alone', cancel('NL.A')],
    ['a test of another sender', entry('A', { status: 'Test', sender: 'other@knmi.nl' })],
    ['a test of another time of issue', entry('A', { status: 'Test', sent: '2026-12-24T07:16:10+00:00' })],
    ['a green copy of another sender', entry('A', { sender: 'other@knmi.nl' }, { parameter: [{ valueName: 'awareness_level', value: '1; green; Minor' }] })],
    ['a green message that names another sender', entry('G', { references: `other@knmi.nl,NL.A,${SENT}` }, { parameter: [{ valueName: 'awareness_level', value: '1; green; Minor' }] })]
  ])('is named directly above the ✅ after %s', async (_, end) => {
    const text = await after(end);
    expect(named(text)).toEqual(['A']);
    expect(text).toMatch(/\(\+00:00\)\n\n✅ /);
  });

  it('is named when neither the warning nor the end states a time of issue', async () => {
    const A = capDocument('A').replace(`<sent>${SENT}</sent>`, '');
    const text = await run([{ ...first, replies: { A, B: DOWN } }, { list: [], full: full([cancel('noreply@knmi.nl,NL.A')]) }], GERMAN);
    expect(named(text)).toEqual(['A']);
  });

  const over = { id: 'NL.A', title: 'Wind A', event: 'Wind', state: 'ended', colour: 'green', outlineComplete: false, rings: [] };
  it.each([[[over], []], [[], [over]]])('is named when MET Norway has the end: %#', async (...reads) => {
    const text = await run([first, { list: [], full: full([]) }], NORWAY, 'standard', { metNorway: metList(...reads) });
    expect(named(text)).toEqual(['A']);
    expect(text).toContain('✅ **No active weather alerts for Norway.**');
  });
});

describe('a read that says more of the same message', () => {
  const cancelOf = (sent: string): object => entry('X', { msgType: 'Cancel', references: `noreply@knmi.nl,NL.A,${sent}`, info: [] });
  const sentAt = (sent: string): Try => ({ ...first, replies: { A: capDocument('A').replace(`<sent>${SENT}<`, `<sent>${sent}<`), B: DOWN } });
  const after = (warnings: object[], tried = first): Promise<string> => run([tried, { list: [], full: full(warnings) }], GERMAN);

  it.each([
    '2026-12-24T08:16:10', 'bad', '2026-02-30T08:16:10Z', '2026-12-24T08:16:10.1234Z', '2026-12-24T08:16:10.120Z'
  ])('is named when it is cancelled with its own time of issue: %s', async sent => {
    expect(named(await after([cancelOf(sent)], sentAt(sent)))).toEqual(['A']);
  });

  it('is named when the read after the cancellation failed', async () => {
    const floods = { getFloodWarnings: async () => { throw new Error('down'); } } as unknown as EnvironmentAgencyService;
    const world = source([first, { list: [], full: full([cancelOf(SENT)]) }, { list: ['A'], replies: { A: DOWN } }], THREE, { slug: 'united-kingdom', code: 'UK' });
    const text = await summary(world, THREE, 'gb', 'standard', { floods });
    expect(named(text)).toEqual(['A']);
    expect(text).toMatch(/\(\+00:00\)\n\n✅ /);
  });

  it('is named when two senders use the identifier that MET Norway prints', async () => {
    const MET = { id: 'NL.A', title: 'Wind A', event: 'Wind', state: 'inForce', colour: 'red', severity: 'Extreme', outlineComplete: true, rings: OSLO };
    const read = async (...warnings: object[]): Promise<string> => {
      let reads = 0;
      const metNorway = { getWarnings: async () => {
        if (reads++ === 0) throw new Error('down');
        return { updated: new Date().toISOString(), trimmed: false, entries: [MET] };
      } } as unknown as MetAlertsService;
      return run([{ list: [], full: full(warnings) }, { list: [], full: full([]) }], NORWAY, 'standard', { metNorway });
    };
    expect(named(await read(entry('A')))).toEqual([]);
    expect(named(await read(entry('A'), entry('A', { sender: 'someone' })))).toEqual(['A', 'A']);
  });
});

it('one warning with its times in another notation is not named', async () => {
  const twin = entry('A', { sent: '2026-12-24T09:16:10+01:00', msgType: 'Update', references: 'noreply@knmi.nl,NL.0,2026-12-24T08:00:00+01:00' },
    { expires: '2026-12-25T09:00:00+01:00' });
  const A = naming('A', 'Update', '0').replace(`NL.0,${SENT}`, 'NL.0,2026-12-24T07:00:00Z').replace(`<sent>${SENT}<`, '<sent>2026-12-24T08:16:10Z<');
  const text = await run([{ list: ['A', 'B'], replies: { A, B: DOWN } }, { list: [], full: full([twin]) }], GERMAN);
  expect([shown(text), named(text)]).toEqual([['A'], []]);
});

describe('a warning that the answer has from another source', () => {
  const gale = (rings: number[][][], more = {}): object =>
    ({ id: 'NL.A', title: 'Live MET Gale', event: 'Gale', state: 'inForce', colour: 'red', severity: 'Extreme', outlineComplete: true, rings, ...more });
  const others = Array.from({ length: 10 }, (_, nth) => gale(OSLO, { id: `M${nth}`, expires: '2026-12-24T12:00:00Z' }));

  it.each([
    ['drawn over the point', 'standard', [gale(OSLO)], []],
    ['drawn over the point', 'full', [gale(OSLO)], []],
    ['only counted at summary', 'summary', [gale(OSLO)], ['A']],
    ['only counted, because it is drawn elsewhere', 'full', [gale(AWAY)], ['A']],
    ['only counted, because it is beyond the limit', 'standard', [...others, gale(OSLO)], ['A']],
    ['with no usable area, on a line', 'standard', [gale([], { outlineComplete: false })], []],
    ['with no usable area, only counted', 'summary', [gale([], { outlineComplete: false })], ['A']],
    ['with no name on its line', 'standard', [gale([], { outlineComplete: false, title: undefined, event: undefined })], ['A']]
  ])('MET Norway: %s, %s', async (_, detail, entries, names) => {
    expect(named(await run([first, second], NORWAY, detail, { metNorway: metList(entries) }))).toEqual(names);
  });

  const landslide = (name: string): object => ({ identifier: `NL.${name}`, title: 'Landslide', headline: 'Landslide warning', colour: 'orange',
    severity: 'Severe', allExpires: ['2026-12-25T08:00:00Z'], expires: '2026-12-25T08:00:00Z', rings: AWAY, outlineComplete: true, norwegianOnly: false });
  const nve = (...reads: object[][]): LandslideWarningsService => ({ getWarnings: async () => ({
    warnings: reads.length > 1 ? reads.shift() : reads[0], unread: [], notCounted: [], trimmed: false
  }) }) as unknown as LandslideWarningsService;

  it.each([['standard', []], ['summary', ['A']]])('NVE at %s: a line names it, a count does not', async (detail, names) => {
    const text = await run([first, second], NORWAY, detail, { landslides: nve([landslide('A')]) });
    expect(text).toContain('**Elsewhere in Norway: 1**');
    expect(named(text)).toEqual(names);
  });

  /** Both lists of MeteoAlarm fail. */
  const down: Try = { list: [], edit: () => '<feed/>' };
  const bare = { title: undefined, headline: undefined, event: undefined };
  const numbered = (count: number): object[] => Array.from({ length: count }, (_, nth) => ({ identifier: `N${nth}`, title: `N${nth}` }));
  it.each<[string, object[], object[], string[]]>([
    ['a block with no name', [{ ...landslide('A'), ...bare, rings: OSLO }], [], ['A']],
    ['a block with an event alone', [{ ...landslide('A'), ...bare, event: 'Flood', rings: OSLO }], [], []],
    ['a block with a title alone', [{ ...landslide('A'), ...bare, title: 'Flom', rings: OSLO }], [], []],
    ['a line with no name', [{ ...landslide('A'), ...bare }], [], ['A']],
    ['a line that leaves the event out', [{ ...landslide('A'), ...bare, event: 'Flood' }], [], ['A']],
    ['a line with a title alone', [{ ...landslide('A'), ...bare, title: 'Flom' }], [], []],
    ['an unread one with a title', [], [{ identifier: 'NL.A', title: 'Flom' }], []],
    ['an unread one with no title', [], [{ identifier: 'NL.A' }], ['A']],
    ['the last unread one inside the limit', [], [...numbered(39), { identifier: 'NL.A', title: 'Flom' }], []],
    ['an unread one beyond the limit', [], [...numbered(40), { identifier: 'NL.A', title: 'Flom' }], ['A']]
  ])('NVE: %s', async (_, warnings, unread, names) => {
    const service = (list: object[], notRead: object[]): LandslideWarningsService =>
      ({ getWarnings: async () => ({ warnings: list, unread: notRead, notCounted: [], trimmed: false }) }) as unknown as LandslideWarningsService;
    expect(named(await run([first, second], NORWAY, 'standard', { landslides: service(warnings, unread) }))).toEqual(names);
    expect(named(await run([first, second], NORWAY, 'summary', { landslides: service(warnings, unread) }))).toEqual(['A']);
    // The flood list is read only when MeteoAlarm fails
    const floods = await run([first, down], NORWAY, 'standard', { landslides: service([], []), nveFloods: service([...warnings, landslide('Z')], unread) });
    expect(floods).toContain('## Flood warnings (NVE)');
    expect(named(floods)).toEqual(names);
  });

  // Both lists of MeteoAlarm fail at the second read, and the other source has one warning more
  it.each([['standard', []], ['summary', ['A']]])('MET Norway in place of MeteoAlarm, %s', async (detail, names) => {
    const text = await run([first, down], NORWAY, detail, { metNorway: metList([], [gale(OSLO), gale(OSLO, { id: 'M' })]) });
    expect(text).toContain("so this answer has only MET Norway's own warnings");
    expect(named(text)).toEqual(names);
  });

  it.each([[false, []], [true, []]])('NVE beside MET Norway in place of MeteoAlarm (floods: %s)', async (floods, names) => {
    const text = await run([first, down], NORWAY, 'standard', {
      metNorway: metList([], [gale(OSLO, { id: 'M' })]), landslides: nve([], [landslide('A')]), ...(floods && { nveFloods: nve([]) })
    });
    expect(text).toContain('**Elsewhere in Norway: 1**');
    expect(named(text)).toEqual(names);
  });

  it.each([['standard', []], ['summary', ['A']]])('NVE alone in place of MeteoAlarm, %s', async (detail, names) => {
    const text = await run([first, down], NORWAY, detail, { landslides: nve([], [landslide('A'), landslide('N')]), nveFloods: nve([]) });
    expect(text).toContain("so this answer has only NVE's warnings");
    expect(named(text)).toEqual(names);
  });
});

it('the noted place of the ✅ counts the location line above the answer', async () => {
  const store = { get: () => ({ name: 'Place', latitude: 52, longitude: 5, country_code: 'de' }), getAll: () => ({}), has: () => true } as unknown as LocationStore;
  const answer = await handleGetAlerts({ location_name: 'home' }, {} as NOAAService, store, {} as GeocodingService, source([{ list: [], full: full([]) }], TWO, GERMAN).service);
  const { text } = answer.content[0];
  expect(text).toMatch(/^\*\*Location:\*\* .*home/);
  expect(text.slice(alertNoteOf(answer)?.allClearAt)).toMatch(/^✅ \*\*No active weather alerts for Germany/);
});

describe('the country lookup changes between two tries, and another source has a ✅', () => {
  const quiet = {
    noaa: { getAlerts: async () => ({ updated: SENT, features: [] }) },
    geoMet: { getAlerts: async () => [], getMarineZones: async () => [] },
    google: { isKeyAvailable: () => true, getPublicAlerts: async () => ({ alerts: [], covered: true }) },
    national: { getWarnings: async () => ({ warnings: [], unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false }) },
    jma: { getWarnings: async (officeCode: string) => ({ officeCode, indexStale: false, indexClockUnknown: false, indexTrimmed: false, indexUnparsedEntries: 0,
      document: { publishingOffice: 'JMA', areas: [{ code: '130010', kinds: [] }] } }) }
  };
  it.each([
    ['us', 47.6, -122.3], ['ca', 43.6532, -79.3832], ['by', 53.9, 27.57], ['nz', -41.29, 174.78], ['jp', 35.6895, 139.6917]
  ])('%s: the block stands directly above the ✅', async (code, latitude, longitude) => {
    Object.assign(sectionMs, TWO);
    const codes = ['de', code];
    const nominatim = { reverseCountry: async () => codes.shift() };
    const { service } = source([first, first], TWO, GERMAN);
    let isOver = false;
    const running = runWithToolBudget(55_000, async () => (await handleGetWeatherSummary(
      { latitude, longitude, include: ['current', 'forecast', 'alerts'] }, quiet.noaa as unknown as NOAAService, {} as OpenMeteoService, {} as NCEIService,
      {} as LocationStore, {} as GeocodingService, service, quiet.geoMet as unknown as GeoMetService, nominatim as unknown as NominatimService,
      quiet.google as unknown as GoogleWeatherService, quiet.national as unknown as NationalCapService, quiet.jma as unknown as JmaService
    )).content[0].text).finally(() => { isOver = true; });
    running.catch(() => undefined);
    while (!isOver) await vi.advanceTimersByTimeAsync(500);
    const text = await running;
    expect(codes).toEqual([]);
    expect(named(text)).toEqual(['A']);
    expect(text.match(/✅/g)).toHaveLength(1);
    expect(text).toMatch(/until 2026-12-25 08:00 \(\+00:00\)\n\n✅ /);
  });
});

describe('the inputs of the review of the earlier attempt', () => {
  const X = naming('X', 'Cancel', 'A');
  const ys = Array.from({ length: 10 }, (_, nth) => `Y${nth}`);
  const a2 = { name: 'A2', identifier: 'NL.A' };
  const a3 = { name: 'A3', identifier: 'NL.A' };
  const other = capDocument('A').replace('noreply@knmi.nl', 'other@knmi.nl').replace('Headline A', 'Headline Other');

  it.each([
    ['cancelled', { list: ['A', 'B', 'X'], replies: { A: DOWN, B: DOWN, X } }],
    ['left out', { list: ['B', 'C'], replies: { B: DOWN, C: DOWN } }]
  ])('B1: %s at the last try, it is named as one that may be over, never shown as active', async (_, third) => {
    const text = await run([first, second, third]);
    expect(shown(text)).toEqual(['B']);
    expect(text).toContain('**1 active warning for Netherlands**');
    expect(named(text)).toEqual(['A']);
  });

  it('B1: over by the clock after the last try, it is not named', async () => {
    const A = capDocument('A', { expires: new Date(SAVED_AT.getTime() + 40_000).toISOString() });
    const text = await run([{ ...first, replies: { A, B: DOWN } }, second, { list: ['A', 'B'], edit: () => '<feed/>' }]);
    expect(shown(text)).toEqual(['B']);
    expect(named(text)).toEqual([]);
  });

  it("B2: MET Norway's block stays, and its warning is not named again", async () => {
    const metNorway = { getWarnings: async () => ({
      updated: SAVED_AT.toISOString(), trimmed: false,
      entries: [{ id: 'NL.A', title: 'Live MET Gale', event: 'Gale', state: 'inForce', colour: 'red', severity: 'Extreme', outlineComplete: true,
        rings: [[[59, 10], [60, 10], [60, 11], [59, 11], [59, 10]]] }]
    }) } as unknown as MetAlertsService;
    const tries = [first, { list: [...ys, 'A'], replies: { A: DOWN } }];
        const text = await summary(source(tries, TWO, NORWAY), TWO, 'no', 'standard', { metNorway });
    expect(text).toContain('**Headline:** Live MET Gale');
    expect(shown(text)).toEqual(ys);
    expect(named(text)).toEqual([]);
    expect(named(await summary(source(tries, TWO, NORWAY), TWO, 'no'))).toEqual(['A']);
  });

  it('B3: copies with one identifier: every warning keeps its place, and the other sender or level is named', async () => {
    const red = capDocument('A', { level: '4; red; Extreme', severity: 'Extreme' });
    const senders = await run([
      { list: ['A', a2, 'B'], replies: { A: red, A2: red, B: DOWN } }, { list: ['A', a2, a3, ...ys], replies: { A: DOWN, A2: DOWN, A3: other } }
    ]);
    expect(shown(senders)).toEqual(['Other', ...ys.slice(0, 9)]);
    expect(named(senders)).toEqual(['A']);
    const levels = await run([
      { list: ['A', 'B'], replies: { A: red, B: DOWN } },
      { list: ['A', a2, a3, ...ys], replies: { A: DOWN, A2: capDocument('A'), A3: capDocument('A') } }
    ]);
    expect(shown(levels)).toEqual(['A', ...ys.slice(0, 9)]);
    expect(levels).toContain('- **Warning:** Wind A (Red, Extreme), for Texel');
  });

  it('B4: new words of the same warning stay, and the old ones are not named', async () => {
    const fresh = capDocument('A').replace('Headline A', 'Headline New').replace('</info>', '<description>NEW WARNING TEXT</description></info>');
    const text = await run([first, { list: ['A', a2, 'B'], replies: { A: DOWN, A2: fresh } }], DUTCH, 'full');
    expect(shown(text)).toEqual(['New', 'B']);
    expect(text).toContain('NEW WARNING TEXT');
    expect(named(text)).toEqual([]);
  });

  it('B5: an entry with another date is named, not shown', async () => {
    const dated = (updated: string, sent?: string) => (xml: string): string =>
      xml.replace('<id>A</id>', `<updated>${updated}</updated>${sent ? `<cap:sent>${sent}</cap:sent>` : ''}<id>A</id>`);
    const text = await run([
      { ...first, edit: dated('2026-12-24T08:16:10Z', '2026-12-24T08:16:10Z') }, { ...second, edit: dated('2026-12-24T08:16:10Z') }
    ]);
    expect([shown(text), named(text)]).toEqual([['B'], ['A']]);
    expect(text).toContain('1 entry in the MeteoAlarm feed could not be read');
  });

  it('B6: left out by a list between that gave no answer, it is named, not shown', async () => {
    const text = await run([first, { list: ['B'], replies: { B: DOWN } }, second], GERMAN);
    expect([shown(text), named(text)]).toEqual([['B'], ['A']]);
  });

  it('B7: two senders with one identifier are both named', async () => {
    const bare = X.replace('noreply@knmi.nl,NL.A,2026-12-24T08:16:10+00:00', 'NL.A');
    const list = ['A', a2, 'X', 'B'];
    const text = await run([{ list, replies: { A2: other, X: bare, B: DOWN } }, { list, replies: { A: DOWN, A2: DOWN, X: DOWN } }]);
    expect(shown(text)).toEqual(['B']);
    expect(text).toContain('also listed 2 warnings');
  });

  it('B8: an Update that was over at the first try takes nothing away', async () => {
    const dead = naming('X', 'Update', 'A').replace('2026-12-25T08:00:00+00:00', '2026-12-24T10:00:00Z');
    const text = await run([{ list: ['X', 'A', 'B'], replies: { X: dead, B: DOWN } }, second]);
    expect([shown(text), named(text)]).toEqual([['B'], ['A']]);
  });
});

describe('withOtherReads', () => {
  const at = SAVED_AT.getTime();
  const warning = (id: string, more: Partial<MeteoAlarmWarning> = {}): MeteoAlarmWarning =>
    ({ identifier: id, sender: 's', references: [], event: `Wind ${id}`, colour: 'yellow', severity: 'Moderate', areaDesc: ['North'], ...more });
  type Note = NonNullable<Parameters<typeof withOtherReads>[1][number]>;
  const note = (warnings: MeteoAlarmWarning[], more: Partial<Note> = {}, beside: Partial<AlertPart> = {}): Note => ({
    meteoAlarm: warnings, parts: [{ name: 'metalerts', missing: 0, whole: true, shown: [], ...beside }], ...more
  });
  const block = (...notes: Array<Note | undefined>): string => withOtherReads('answer', notes, 0, at);
  const names = (...notes: Array<Note | undefined>): string[] => named(block(...notes));

  it('names five at most, the highest first, and counts the rest', () => {
    const low = ['1', '2', '3', '4', '5', '6'].map(id => warning(id));
    const text = block(note([]), note([...low, warning('7', { colour: 'red' })]));
    expect(named(text)).toEqual(['7', '1', '2', '3', '4', '…and 2 more']);
    expect(text).toContain('also listed 7 warnings ');
    expect(text).not.toMatch(/\bactive\b/);
    expect(text).not.toContain('including');
  });

  it('orders one colour by severity and then by the earlier end', () => {
    const low = ['1', '2', '3', '4'].map(id => warning(id, { expires: '2026-12-25T08:00:00Z' }));
    expect(names(note([]), note([...low, warning('5', { expires: '2026-12-25T07:00:00Z' }), warning('6', { severity: 'Severe' })])))
      .toEqual(['6', '5', '1', '2', '3', '…and 1 more']);
  });

  it('names the highest severity of those left out when it is above those named', () => {
    const orange = ['1', '2', '3', '4', '5'].map(id => warning(id, { colour: 'orange', severity: 'Minor' }));
    const text = block(note([]), note([...orange, warning('6', { severity: 'Extreme' }), warning('7', { severity: 'Severe' })]));
    expect(text).toMatch(/\n- …and 2 more, including 1 Extreme\n$/);
    expect(text).not.toContain('detail=');
  });

  it('names a warning of two other tries once, and the areas that the answer lacks alone', () => {
    const wide = warning('A', { areaDesc: ['North', 'South', 'a\n# b', '4', '5', '6', '7'] });
    expect(block(note([warning('A')]), note([wide]), note([warning('A', { areaDesc: ['South'] })])))
      .toContain('- **Warning:** Wind A (Yellow, Moderate), for South; a # b; 4; 5; 6 and 1 more, issued (time not stated), until (end not stated)\n');
    expect(block(note([warning('A')]), note([warning('A', { areaDesc: ['East'] })]), note([warning('A', { areaDesc: ['South'] })]))).toContain('for South; East, issued');
    expect(names(note([wide]), note([warning('A')]))).toEqual([]);
    expect(names(undefined, note([warning('A', { areaDesc: [] })]), note([warning('A', { areaDesc: [] })]))).toEqual(['A']);
  });

  it('names a warning until its end is a full millisecond over', () => {
    const until = (expires: string): string[] => names(note([]), note([warning('A', { expires })]));
    const end = (ms: number): string => new Date(at + ms).toISOString();
    expect(until(end(-1))).toEqual([]);
    expect(until(end(0))).toEqual(['A']);
    expect(until(end(0).replace('Z', '1Z'))).toEqual(['A']);
    expect(until(end(-1).slice(0, -1))).toEqual(['A']);
  });

  it('believes no end that another source states', () => {
    expect(names(note([]), note([warning('A', { sent: SENT })]), note([], {}, { over: ['A'] }))).toEqual(['A']);
  });

  it('stands at the place that the answer notes, whatever its source is', () => {
    const chosen: Note = { parts: [], allClearAt: 5 };
    expect(withOtherReads('Text ✅ none', [chosen, note([warning('A')])], 0, at)).toMatch(/^Text ⚠️ [^\n]*\n\n- [^\n]*\n\n✅ none$/);
    expect(withOtherReads('Text ✅ none', [{ parts: [] }, note([warning('A')])], 0, at)).toMatch(/^Text ✅ none\n\n⚠️ /);
  });

  it('leaves out a warning that the answer prints by name, when one message has its identifier', () => {
    const prints = note([], { named: ['A'] });
    const lists = note([warning('A', { sent: SENT })]);
    expect(names(prints, lists)).toEqual([]);
    expect(names(prints, note([warning('A'), warning('A', { sender: 't' })]))).toEqual(['A', 'A']);
    expect(names(prints, lists, note([warning('A', { sent: '2026-12-24T09:16:10+01:00' })]))).toEqual([]);
    expect(names(note([]), lists, prints)).toEqual(['A']);
  });

  it('takes a time in another notation for the same one, and another moment or a text that is no time for another', () => {
    const until = (expires: string, more = {}): Note => note([warning('A', { sent: SENT, expires, references: ['r'], ...more })]);
    expect(names(until('2026-12-25T08:00:00Z'), until('2026-12-25T09:00:00+01:00'))).toEqual([]);
    for (const other of ['2026-12-25T08:00:01Z', '2026-12-25T08:00:00', '2026-12-25T08:00:00.0001Z']) {
      expect(names(until('2026-12-25T08:00:00Z'), until(other))).toEqual(['A']);
    }
    // With another headline, or the two are equal but for the time of issue
    const reworded = (more: Partial<MeteoAlarmWarning>): Note => until('2026-12-25T08:00:00Z', { headline: 'New words', ...more });
    expect(names(until('2026-12-25T08:00:00Z'), reworded({}))).toEqual([]);
    expect(names(until('2026-12-25T08:00:00Z'), reworded({ sent: 'bad' }))).toEqual(['A']);
    // An identifier that looks like a time is no time
    const naming = (identifier: string): Partial<MeteoAlarmWarning> => ({ referenceIdentities: [{ identifier, sender: 's', sent: SENT }] });
    expect(names(until('2026-12-25T08:00:00Z', naming('2026-12-24T08:16:10Z')), reworded(naming('2026-12-24T09:16:10+01:00')))).toEqual(['A']);
  });

  it('names equal warnings once, and none that the answer has with another time of issue or notation of its end', () => {
    const copy = (identifier: string, sent: string, more = {}): MeteoAlarmWarning =>
      warning('A', { identifier, sent, expires: '2026-12-25T08:00:00Z', ...more });
    const both = [copy('old', '2026-12-24T07:00:00Z'), copy('new', '2026-12-24T07:30:00Z')];
    const text = block(note([]), note(both));
    expect(text).toContain('also listed 1 warning ');
    expect(text.match(/issued .*?,/g)).toEqual(['issued 2026-12-24 07:30 (UTC),']);
    expect(names(note([copy('old', '2026-12-24T07:00:00Z', { expires: '2026-12-25T09:00:00+01:00' })]), note(both))).toEqual([]);
    expect(names(note([copy('old', '2026-12-24T07:00:00Z', { colour: 'orange' })]), note(both))).toEqual(['A']);
  });

  it('leaves the text as it is with nothing to name', () => {
    expect(withOtherReads('answer\n\n', [note([]), note([])], 0, at)).toBe('answer\n\n');
  });
});
