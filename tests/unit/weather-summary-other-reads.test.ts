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
import { withOtherReads } from '../../src/handlers/otherReads.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MetAlertsService } from '../../src/services/metAlerts.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { logger } from '../../src/utils/logger.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import type { AlertPart } from '../../src/utils/unreadParts.js';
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

async function summary({ service }: Exchange, times = TWO, country = 'nl', detail = 'standard', metNorway?: MetAlertsService): Promise<string> {
  Object.assign(sectionMs, times);
  const store = {
    get: () => ({ name: 'Place', ...(country === 'no' ? { latitude: 59.91, longitude: 10.75 } : { latitude: 52, longitude: 5 }), country_code: country }), getAll: () => ({}), has: () => true
  } as unknown as LocationStore;
  let isOver = false;
  const running = runWithToolBudget(55_000, async () => (await handleGetWeatherSummary(
    { location_name: 'x', include: ['current', 'forecast', 'alerts'], detail }, {} as NOAAService, {} as OpenMeteoService,
    {} as NCEIService, store, {} as GeocodingService, service,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, metNorway
  )).content[0].text).finally(() => { isOver = true; });
  running.catch(() => undefined);
  while (!isOver) await vi.advanceTimersByTimeAsync(500);
  return running;
}

/** The names of the warnings that stand in `text`, in its order. */
const shown = (text: string): string[] => [...text.matchAll(/\*\*Headline:\*\* Headline (\w+)/g)].map(match => match[1]);

/** The names of the warnings in the block, and what stands before the block and after it. */
const BLOCK = /⚠️ \*\*Another read of MeteoAlarm in this same call also listed [^\n]*\n\n(?:- [^\n]*\n)+/;
const named = (text: string): string[] => [...(BLOCK.exec(text)?.[0] ?? '').matchAll(/^- (?:Wind )?([^,\n]*?)(?: \(|,|$)/gm)].map(match => match[1]);

/** The document of a message that names another one. */
const naming = (name: string, msgType: 'Cancel' | 'Update', other: string): string =>
  capDocument(name).replace('<msgType>Alert</msgType>', `<msgType>${msgType}</msgType>`)
    .replace('<info>', `<references>noreply@knmi.nl,NL.${other},2026-12-24T08:16:10+00:00</references><info>`);

const first: Try = { list: ['A', 'B'], replies: { B: DOWN } };
const second: Try = { list: ['A', 'B'], replies: { A: DOWN } };
const run = (tries: readonly Try[], country = DUTCH, detail = 'standard'): Promise<string> => {
  const times = tries.length === 3 ? THREE : TWO;
  return summary(source(tries, times, country), times, country.code.toLowerCase(), detail);
};
const full = (warnings: unknown[]): Reply => ({ status: 200, body: { warnings } as unknown as string });

describe('a warning that only another try had', () => {
  it.each([DOWN, REFUSED, '', { code: 'ECONNRESET' }])('is named when its document fails: %j', async reply => {
    const world = source([first, { list: ['A', 'B'], replies: { A: reply } }]);
    const text = await summary(world);
    expect(shown(text)).toEqual(['B']);
    expect(text).toContain('**1 active warning for Netherlands**');
    expect(BLOCK.exec(text)?.[0]).toBe(
      '⚠️ **Another read of MeteoAlarm in this same call also listed 1 warning that this answer does not have in the same form. ' +
      'This is not an all-clear.** It may be over, changed or replaced by now. Check https://www.meteoalarm.org.\n\n' +
      '- Wind A (Yellow, Moderate), for Texel, issued 2026-12-24 08:16 (+00:00), until 2026-12-25 08:00 (+00:00)\n'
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
    const norway: ListCountry = { slug: 'norway', code: 'NO' };
    // The list of MET Norway fails, so the summary asks again
    const metNorway = { getWarnings: async () => { throw new Error('down'); } } as unknown as MetAlertsService;
    const world = source([{ list: [], full: full([{ alert, uuid: 'F' }]) }, { list: ['F', 'N'], replies: { F: DOWN } }], TWO, norway);
    const text = await summary(world, TWO, 'no', 'standard', metNorway);
    expect(text).toContain('did not arrive, so this answer uses its short list');
    expect([shown(text), named(text)]).toEqual([['N'], ['F']]);
  });

  it('is not named when no other try had one, nor when there is one try', async () => {
    expect(await run([first, { list: ['A', 'B'] }])).not.toContain('Another read');
    expect(await run([{ list: ['A'] }, { list: [] }])).not.toContain('Another read');
  });

  it('is not named when its own end has passed', async () => {
    const until = (ms: number): Try => ({
      list: ['A', 'B'], replies: { A: capDocument('A', { expires: new Date(SAVED_AT.getTime() + ms).toISOString() }), B: DOWN }
    });
    expect(named(await run([until(10_000), second]))).toEqual([]);
    expect(named(await run([until(60_000), second]))).toEqual(['A']);
  });

  it('stands directly above the ✅ of a full feed that has no warning', async () => {
    const text = await run([first, { list: [], full: full([]) }], GERMAN);
    expect(named(text)).toEqual(['A']);
    expect(text).toMatch(/until 2026-12-25 08:00 \(\+00:00\)\n\n✅ \*\*No active weather alerts for Germany\.\*\*\n/);
  });

  it('is named from the first and the last try when the one between is shown', async () => {
    const text = await run([first, { list: ['C', 'D', 'B'], replies: { B: DOWN } }, { list: ['E', 'B'], replies: { B: DOWN } }]);
    expect([...shown(text), ...named(text)].sort()).toEqual(['A', 'C', 'D', 'E']);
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
    const norway: ListCountry = { slug: 'norway', code: 'NO' };
    const text = await summary(source(tries, TWO, norway), TWO, 'no', 'standard', metNorway);
    expect(text).toContain('**Headline:** Live MET Gale');
    expect(shown(text)).toEqual(ys);
    expect(named(text)).toEqual([]);
    expect(named(await summary(source(tries, TWO, norway), TWO, 'no'))).toEqual(['A']);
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
    expect(levels).toContain('- Wind A (Red, Extreme), for Texel');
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
  const note = (warnings: MeteoAlarmWarning[], more: Partial<AlertPart> = {}, beside: AlertPart[] = []): { meteoAlarm: MeteoAlarmWarning[]; parts: AlertPart[] } => ({
    meteoAlarm: warnings,
    parts: [{ name: 'meteoalarm', missing: 0, whole: true, shown: warnings.map(({ identifier }) => identifier), ...more }, ...beside]
  });
  const names = (chosen: ReturnType<typeof note> | undefined, ...others: Array<ReturnType<typeof note>>): string[] =>
    named(withOtherReads('answer', chosen, others, at));

  it('names five at most, the highest first, and counts the rest', () => {
    const low = ['1', '2', '3', '4', '5', '6'].map(id => warning(id));
    const text = withOtherReads('answer', note([]), [note([...low, warning('7', { colour: 'red' })])], at);
    expect(named(text)).toEqual(['7', '1', '2', '3', '4', '…and 2 more']);
    expect(text).toContain('also listed 7 warnings ');
    expect(text).not.toMatch(/\bactive\b/);
  });

  it('names a warning of two other tries once, and the areas that the answer lacks alone', () => {
    const wide = warning('A', { areaDesc: ['North', 'South', 'a\n# b', '4', '5', '6', '7'] });
    const text = withOtherReads('answer', note([warning('A')]), [note([wide]), note([warning('A', { areaDesc: ['South'] })])], at);
    expect(text).toContain('- Wind A (Yellow, Moderate), for South; a # b; 4; 5; 6 and 1 more, issued (time not stated), until (end not stated)\n');
    const apart = withOtherReads('answer', note([warning('A')]), [note([warning('A', { areaDesc: ['East'] })]), note([warning('A', { areaDesc: ['South'] })])], at);
    expect(apart).toContain('for South; East, issued');
    expect(names(note([wide]), note([warning('A')]))).toEqual([]);
    expect(names(undefined, note([warning('A', { areaDesc: [] })]), note([warning('A', { areaDesc: [] })]))).toEqual(['A']);
  });

  it('leaves out a warning that a try says is over, but not when two senders use its identifier or that try still lists it', () => {
    const ends = note([], { over: ['A'] });
    expect(names(ends, note([warning('A')]))).toEqual([]);
    expect(names(note([]), note([warning('A')]), ends)).toEqual([]);
    expect(names(ends, note([warning('A'), warning('A', { sender: 't' })]))).toEqual(['A', 'A']);
    expect(names(note([]), note([warning('A')], { over: ['A'] }))).toEqual(['A']);
  });

  it('leaves out a warning that the answer prints from another source, not one that it only names as unread there', () => {
    const beside = (printed?: AlertPart['printed']): AlertPart => ({ name: 'nve', missing: 0, whole: true, shown: ['A'], ...(printed && { printed }) });
    expect(names(note([], {}, [beside()]), note([warning('A')]))).toEqual([]);
    expect(names(note([], {}, [beside([{ id: 'A', words: 'w' }])]), note([warning('A')]))).toEqual([]);
    expect(names(note([], {}, [beside([{ id: 'A' }])]), note([warning('A')]))).toEqual(['A']);
    expect(names(note([], {}, [beside([])]), note([warning('A')]))).toEqual(['A']);
  });

  it('stands above the ✅ also beside flood warnings', () => {
    const text = 'head\n\n✅ **No active MeteoAlarm weather warnings for United Kingdom.**\nrest';
    const made = withOtherReads(text, note([]), [note([warning('A')])], at);
    expect(made).toMatch(/^head\n\n⚠️ [^]*\n\n✅ \*\*No active MeteoAlarm weather warnings for United Kingdom\.\*\*\nrest$/);
    expect(withOtherReads(text, note([]), [note([])], at)).toBe(text);
  });
});
