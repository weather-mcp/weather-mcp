/**
 * A summary for a country with a national feed, where several documents of an earlier try are kept and one of them takes a
 * warning away: a `Cancel` or an `Update` of a warning that the newest try shows, or a warning that makes a translation line
 * of one. That document stays out and the others are shown.
 *
 * The harness is that of `weather-summary-kept-documents.test.ts`: the real handlers and service over a stubbed transport on
 * one fake clock. Each call is made again through a service whose results cannot be completed, and its requests are the same.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, sectionMs, takes, control } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  const times = { current: 0, forecast: 0 };
  return {
    mockGet: vi.fn(),
    /** `losesTogether`: the answer with all of them lacks this warning. With `isReleased` no answer has the second form (`withSomeKept`), and all else is the same: the choice of v1.143.1. */
    control: { isReleased: false, losesTogether: '' },
    sectionMs: times,
    /** A section that only takes its time. */
    takes: (section: keyof typeof times) => async () => {
      await new Promise(resolve => setTimeout(resolve, times[section]));
      return { content: [{ type: 'text', text: `piece of ${section}` }] };
    }
  };
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args) as Promise<unknown>,
      interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } }
    })),
    isAxiosError: () => false
  }
}));
vi.mock('../../src/handlers/currentConditionsHandler.js', () => ({ handleGetCurrentConditions: takes('current') }));
vi.mock('../../src/handlers/forecastHandler.js', () => ({ handleGetForecast: takes('forecast') }));

vi.mock('../../src/utils/unreadParts.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/utils/unreadParts.js')>();
  const withAlertNote: typeof original.withAlertNote = (answer, note) => {
    const released = { ...note };
    delete released.withSomeKept;
    if (control.losesTogether !== '') {
      const { withSomeKept } = note;
      note = { ...note, withSomeKept: withSomeKept && (async (...args) => {
        const some = await withSomeKept(...args);
        const all = some && original.alertNoteOf(some);
        const parts = all?.parts.map(part => {
          const contents = part.contents?.filter(({ text }) => !text.includes(control.losesTogether));
          return { ...part, contents, shown: part.shown.slice(0, contents?.length) };
        });
        return some && parts && original.withAlertNote({ content: some.content }, { ...all, parts });
      }) };
    }
    return original.withAlertNote(answer, control.isReleased ? released : note);
  };
  return { ...original, withAlertNote };
});

import { CacheConfig } from '../../src/config/cache.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const NOW = Date.parse('2026-12-28T12:00:00Z');
const ISSUED = NOW - 3_600_000;

interface Doc {
  id: string;
  /** Ends this long after the start of the call; a day when absent. */
  endsMs?: number;
  /** A `Cancel` of this identifier, or an `Update` of it. */
  cancels?: string;
  updates?: string;
  /** Its document cannot be read: refused (404), or with this status. */
  isDown?: boolean | number;
  /** Moderate when absent. */
  severity?: string;
  /** Drawn around the place, beside it (2 km) or far from it; not drawn when absent. */
  ring?: keyof typeof RINGS;
  /** What it says, when another warning says the same; its own identifier when absent. */
  says?: string;
  /** Its date in the index (ms), and the name of its file, when they are not the usual ones. */
  dateMs?: number;
  file?: string;
  /** Its text when that is another version, its second area, when it was sent, its agency and its page. */
  text?: string;
  second?: string;
  sentMs?: number;
  agency?: string;
  web?: string;
  /** The index with it has no title and no link of its own, as an error page can have. */
  isBareIndex?: true;
  /** Changes its finished document. */
  edit?: (body: string) => string;
}
/** What one edition gives: its documents, or nothing because its index is refused. */
type Edition = Doc[] | 'down';
/** What the editions give from `fromMs` after the start on, in feed order. */
type Phase = [fromMs: number, ...editions: Edition[]];

/** The entry that holds at `atMs`: the last one that has begun. The first one begins at 0. */
const lastFrom = <T extends [fromMs: number, ...rest: unknown[]]>(entries: T[], atMs: number): T =>
  entries.filter(([fromMs]) => fromMs <= atMs).slice(-1)[0];

/** Two tries (at 0 and 10 s), and three (at 0, 30 and 47 s) inside the budget of a tool call. */
const TWO = { current: 10_000, forecast: 0 };
const THREE = { current: 30_000, forecast: 30_000 };

const RINGS = {
  over: '19,39 19,41 21,41 21,39 19,39',
  near: '19,40.02 19,42.02 21,42.02 21,40.02 19,40.02',
  far: '25,45 25,47 27,47 27,45 25,45'
};
const stamp = (ms: number): string => new Date(ms).toISOString().replace('.000Z', '+00:00');
/** No two warnings have the same onset, so none is taken for the translation of another. */
const onsetOf = (id: string): number => NOW - 1_800_000 - 1_000 * ([...id].reduce((sum, char) => sum * 31 + char.charCodeAt(0), 0) % 1e6);

const capOf = ({ id, endsMs = 86_400_000, cancels, updates, severity = 'Moderate', ring, says = id, text = `DESC-${says}`, second, sentMs = ISSUED, agency, web }: Doc, language: string): string =>
  `<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${id}</identifier>` +
  `<sender>x@example.invalid</sender><sent>${stamp(sentMs)}</sent><status>Actual</status>` +
  `<msgType>${cancels ? 'Cancel' : updates ? 'Update' : 'Alert'}</msgType><scope>Public</scope>` +
  (cancels ?? updates ? `<references>x@example.invalid,${cancels ?? updates},${stamp(ISSUED)}</references>` : '') +
  `<info><language>${language}</language><category>Met</category><event>event ${says}</event><urgency>Expected</urgency>` +
  `<severity>${severity}</severity><certainty>Likely</certainty><onset>${stamp(onsetOf(says))}</onset>` +
  `<expires>${stamp(NOW + endsMs)}</expires><headline>HL-${says}</headline><description>${text}</description>` +
  (agency ? `<senderName>${agency}</senderName>` : '') + (web ? `<web>${web}</web>` : '') +
  `<area><areaDesc>Land ${id}</areaDesc>${ring ? `<polygon>${RINGS[ring]}</polygon>` : ''}</area>${second ? `<area><areaDesc>${second}</areaDesc></area>` : ''}</info></alert>`;

/** The folder of the documents, where the first path that a feed allows is that of its index. */
const FOLDERS: Record<string, string> = { ph: '/output/', ar: '/CAP/' };

/** The feeds of `country` on the stubbed transport; `requests` has each URL with its time. */
function world(country: string, phases: Phase[], isDated = true, delayMs = 0) {
  const feed = NATIONAL_CAP_FEEDS[country];
  const editions = [
    { url: feed.indexUrl, folder: FOLDERS[country] ?? (feed.allowedPathPrefixes ?? ['/']).slice(-1)[0], language: feed.preferLanguage },
    ...(feed.languageFeeds ?? []).map(({ indexUrl, allowedPathPrefixes, language }) => ({ url: indexUrl, folder: allowedPathPrefixes[0], language }))
  ];
  const requests: string[] = [];
  mockGet.mockImplementation(async (url: string) => {
    const atMs = Date.now() - NOW;
    requests.push(`${url} at ${atMs}`);
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    const isIndex = editions.some(edition => edition.url === url);
    const nth = editions.findIndex(edition => (isIndex ? edition.url === url : new URL(url).pathname.startsWith(edition.folder)));
    const { folder, language, url: indexUrl } = editions[nth];
    const docs = lastFrom(phases, atMs)[nth + 1] as Edition;
    const refusal = { response: { status: 404 } };
    if (docs === 'down') throw refusal;
    const base = `${new URL(indexUrl).origin}${folder}`;
    if (!isIndex) {
      const doc = docs.find(({ id, file = id }) => url.endsWith(`/${file}.xml`));
      if (!doc || doc.isDown) throw typeof doc?.isDown === 'number' ? { response: { status: doc.isDown } } : refusal;
      return { status: 200, data: (doc.edit ?? String)(capOf(doc, language)) };
    }
    const items = docs.map(({ id, file = id, dateMs = ISSUED }) =>
      feed.indexKind === 'atom'
        ? `<entry><id>${id}</id><title>${id}</title><updated>${stamp(dateMs)}</updated><published>${stamp(dateMs)}</published><link type="application/cap+xml" href="${base}${file}.xml"/></entry>`
        : `<item><title>${id}</title><guid isPermaLink="false">${id}</guid>${isDated ? `<pubDate>${new Date(dateMs).toUTCString()}</pubDate>` : ''}<link>${base}${file}.xml</link></item>`
    ).join('');
    return {
      status: 200,
      data: feed.indexKind === 'atom'
        ? `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><id>x</id><title>t</title><updated>${stamp(ISSUED)}</updated>${items}</feed>`
        : `<?xml version="1.0"?><rss version="2.0"><channel>${docs.some(({ isBareIndex }) => isBareIndex) ? '' : `<title>t</title><link>${base}rss.xml</link><description>d</description>`}${items}</channel></rss>`
    };
  });
  return { requests, indexTimes: (): number[] => requests.filter(entry => entry.startsWith(`${feed.indexUrl} at `)).map(entry => Number(entry.split(' at ')[1])) };
}

const storeOf = (country: string): LocationStore => ({
  // Argentina: Ushuaia, for the warnings that name its province
  get: () => ({ name: 'Place', ...(country === 'ar' ? { latitude: -54.8, longitude: -68.3 } : { latitude: 20, longitude: 40 }), country_code: country }), getAll: () => ({}), has: () => true
}) as unknown as LocationStore;

/** Run `start` on the fake clock until it has ended. */
async function finish<T>(start: () => Promise<T>): Promise<T> {
  let isOver = false;
  const running = start().finally(() => { isOver = true; });
  running.catch(() => undefined);
  while (!isOver) await vi.advanceTimersByTimeAsync(500);
  return running;
}

const serviceOf = (): NationalCapService => new NationalCapService({ backoffJitter: () => 0.5 });

const summary = (country: string, national: NationalCapService, times = TWO, detail = 'standard'): Promise<string> => {
  Object.assign(sectionMs, times);
  const include = times.forecast > 0 ? ['current', 'forecast', 'alerts'] : ['current', 'alerts'];
  return runWithToolBudget(55_000, async () => (await handleGetWeatherSummary(
    { location_name: 'x', include, detail }, {} as NOAAService, {} as OpenMeteoService, {} as NCEIService, storeOf(country),
    {} as GeocodingService, undefined, undefined, undefined, undefined, national
  )).content[0].text, { now: () => performance.now() });
};

/** The same call as v1.143.1 answers it. */
async function released(country: string, phases: Phase[], options: { times?: typeof TWO; detail?: string } = {}): Promise<string> {
  control.isReleased = true;
  try {
    return (await run(country, phases, options)).text;
  } finally {
    control.isReleased = false;
  }
}

/** The service with results that `withKeptDocuments` does not know, so nothing is completed. */
function asToday(service: NationalCapService): NationalCapService {
  const own = Object.create(service) as NationalCapService;
  own.getWarnings = async (...args) => ({ ...(await service.getWarnings(...args)) });
  return own;
}

const startClock = (): void => void vi.useFakeTimers({ now: NOW, toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });

interface Run { text: string; requests: string[]; indexTimes: number[] }
/**
 * One summary on a clock and a service of its own, so that nothing of one call is left for the next one. Each cured call
 * is made again as it is today: in every row the requests, and their times are the same.
 */
async function run(country: string, phases: Phase[], options: { times?: typeof TWO; detail?: string; isToday?: boolean} = {}): Promise<Run> {
  const { times = TWO, detail = 'standard', isToday = false } = options;
  vi.useRealTimers();
  startClock();
  const { requests, indexTimes } = world(country, phases);
  const service = isToday ? asToday(serviceOf()) : serviceOf();
  const text = await finish(() => summary(country, service, times, detail));
  const result = { text, requests, indexTimes: indexTimes() };
  if (!isToday) {
    expect(result.requests).toEqual((await run(country, phases, { ...options, isToday: true })).requests);
  }
  return result;
}

const shown = (text: string): string[] => [...new Set([...text.matchAll(/HL-(\w+)/g)].map(match => match[1]))].sort();
const setCache = (enabled: boolean): void => void ((CacheConfig as { enabled: boolean }).enabled = enabled);
const cacheAtStart = CacheConfig.enabled;

const down = (doc: Doc, isDown: boolean | number = true): Doc => ({ ...doc, isDown });
const A: Doc = { id: 'A' };
const B: Doc = { id: 'B' };
beforeEach(() => {
  setCache(false);
  startClock();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  setCache(cacheAtStart);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A, and the message that takes E away, are read at the first try. E, B and nothing else at the second one. */
const E: Doc = { id: 'E' };
const lost = (...docs: Doc[]): Doc[] => docs.map(doc => down(doc, 503));
const taking = (taker: Doc, order: (docs: Doc[]) => Doc[] = docs => docs): Phase[] =>
  [[0, order([A, taker, ...lost(E, B)])], [5_000, order([...lost(A, taker), E, B])]];
const reversed = (docs: Doc[]): Doc[] => [...docs].reverse();
const CANCEL: Doc = { id: 'K', cancels: 'E' };
const UPDATE: Doc = { id: 'U', updates: 'E' };
const countOf = (text: string): number => Number(/⚠️ \*(\d+) alerts? in the .* feed could not be loaded/.exec(text)?.[1] ?? 0);

describe('one kept document takes a warning away', () => {
  it.each<[string, Doc]>([['a Cancel', CANCEL], ['an Update', UPDATE]])(
    '%s stays out and is counted, and the other kept warning is shown', async (_name, taker) => {
      for (const order of [undefined, reversed]) {
        const { text } = await run('bw', taking(taker, order));
        expect(shown(text)).toEqual(['A', 'B', 'E']);
        expect(countOf(text)).toBe(1);
        expect(text).not.toContain('✅');
        const today = await run('bw', taking(taker, order), { isToday: true });
        expect(shown(today.text)).toEqual(['B', 'E']);
        expect(countOf(today.text)).toBe(2);
      }
    }
  );

  it('an Update that is over by then hides nothing, so it counts as read', async () => {
    const { text } = await run('bw', taking({ ...UPDATE, endsMs: 8_000 }));
    expect(shown(text)).toEqual(['A', 'B', 'E']);
    expect(countOf(text)).toBe(0);
  });

  it('the message that takes away is in the list no more: nothing is left in the count', async () => {
    const { text } = await run('bw', [[0, [A, CANCEL, ...lost(E, B)]], [5_000, [...lost(A), E, B]]]);
    expect(shown(text)).toEqual(['A', 'B', 'E']);
    expect(countOf(text)).toBe(0);
  });

  it('at summary the count has the other one, and at full its text', async () => {
    expect((await run('bw', taking(CANCEL), { detail: 'summary' })).text).toContain('Moderate: 3');
    expect((await run('bw', taking(CANCEL), { detail: 'full' })).text).toContain('DESC-A');
  });

  it('a kept warning that a read ended is not added, and neither is one that is over', async () => {
    const D: Doc = { id: 'D' };
    const S: Doc = { id: 'S', endsMs: 9_000 };
    const taker2: Doc = { id: 'K2', cancels: 'D' };
    const { text } = await run('bw', [
      [0, [A, D, S, CANCEL, taker2, ...lost(E, B)]], [5_000, [...lost(A, D, S, CANCEL, taker2), E, B]]
    ]);
    expect(shown(text)).toEqual(['A', 'B', 'E']);
  });

  it('two that take away, and two that do not', async () => {
    const D: Doc = { id: 'D' };
    const second: Doc = { id: 'K2', cancels: 'B' };
    const { text } = await run('bw', [[0, [A, D, CANCEL, second, ...lost(E, B)]], [5_000, [...lost(A, D, CANCEL, second), E, B]]]);
    expect(shown(text)).toEqual(['A', 'B', 'D', 'E']);
    expect(countOf(text)).toBe(2);
  });

  it('nothing but the one that takes away is kept: the answer stays as it was', async () => {
    const phases: Phase[] = [[0, [CANCEL, ...lost(E, B)]], [5_000, [...lost(CANCEL), E, B]]];
    const { text } = await run('bw', phases);
    expect(text).toBe((await run('bw', phases, { isToday: true })).text);
    expect(shown(text)).toEqual(['B', 'E']);
  });

  it('the only gain is a warning elsewhere: the answer stays as it was', async () => {
    const far: Doc = { ...A, ring: 'far' };
    const phases: Phase[] = [[0, [far, CANCEL, ...lost(E, B)]], [5_000, [...lost(far, CANCEL), E, B]]];
    expect((await run('br', phases)).text).toBe((await run('br', phases, { isToday: true })).text);
  });

  it('the second try is shown: its warnings are not lost for one that only the first try had', async () => {
    const D: Doc = { id: 'D' };
    const phases: Phase[] = [
      [0, [CANCEL, D, ...lost(A, B, E)]], [28_000, [A, B, E, ...lost(CANCEL, D)]], [45_000, [E, ...lost(A, B, CANCEL, D)]]
    ];
    expect(shown((await run('bw', phases, { times: THREE, isToday: true })).text)).toEqual(['A', 'B', 'E']);
    const { text, indexTimes } = await run('bw', phases, { times: THREE });
    expect(indexTimes).toHaveLength(3);
    expect(shown(text)).toEqual(['A', 'B', 'D', 'E']);
    expect(countOf(text)).toBe(1);
  });

  it('two editions use one identifier: the one that takes away stays out, the other one does not', async () => {
    const same: Doc = { id: 'K', says: 'other' };
    const { text } = await run('tc', [
      [0, [CANCEL, ...lost(E, B)], [], [same]], [5_000, [...lost(CANCEL), E, B], [], lost(same)]
    ]);
    expect(shown(text)).toEqual(['B', 'E', 'other']);
  });

  it('room that a kept warning makes is not used to print a cancelled one', async () => {
    const many = Array.from({ length: 10 }, (_, index): Doc => ({ id: `W${index}`, severity: 'Severe' }));
    const kept: Doc = { id: 'Z', severity: 'Minor' };
    const phasesOf = (old: Doc): Phase[] => [[0, [CANCEL, ...lost(old, ...many), kept]], [5_000, [...lost(CANCEL), old, ...many, ...lost(kept)]]];
    const today = (await run('bw', phasesOf(E), { isToday: true })).text;
    expect(shown(today)).not.toContain('E');
    expect((await run('bw', phasesOf(E))).text).toBe(today);
    // As severe as the kept one, it stays behind that one
    const { text } = await run('bw', phasesOf({ ...E, severity: 'Minor' }));
    expect(shown(text)).toEqual([...many.map(({ id }) => id), 'Z']);
  });

  it('a feed that failed now: a warning of its earlier block that a read ended is not made valid again', async () => {
    const Y: Doc = { id: 'Y' };
    const over: Doc = { id: 'KY', cancels: 'Y' };
    const phases: Phase[] = [
      [0, [A, CANCEL, ...lost(E, B)], [], [over, ...lost(Y)]], [28_000, [...lost(A, CANCEL, B), E], [], [Y, ...lost(over)]],
      [45_000, [...lost(A, CANCEL), E, B], [], 'down']
    ];
    const { text } = await run('tc', phases, { times: THREE });
    expect(shown(text)).toEqual(['A', 'B', 'E', 'Y']);
    expect(text).toContain('1 warning message from a read of it shortly before stands at the end');
    expect(text.indexOf('HL-Y')).toBeGreaterThan(text.indexOf('**Read shortly before'));
    expect(countOf(text)).toBe(1);
  });

  const many = (prefix: string, count: number, severity = 'Moderate'): Doc[] =>
    Array.from({ length: count }, (_, index) => ({ id: `${prefix}${String(index).padStart(2, '0')}`, severity }));
  /** Sorted by a repeatable number. */
  const shuffled = (seed: number) => (docs: Doc[]): Doc[] => [...docs].sort((a, b) => ((onsetOf(a.id) * seed) % 7_919) - ((onsetOf(b.id) * seed) % 7_919));
  const orders = [(docs: Doc[]): Doc[] => docs, reversed, ...[3, 5, 11].map(shuffled)];

  it.each([25, 26, 27])('more kept warnings than an answer has room for: the first 25 in every order, and nothing is pushed out: %i', async count => {
    for (const [severity, own] of [['Moderate', 'Moderate'], ['Severe', 'Minor']]) {
      const [kept, now] = [many('S', count, severity), [...many('L', 9, own), { ...E, severity: own }]];
      for (const order of orders) {
        const { text } = await run('bw', [[0, order([...kept, CANCEL, ...lost(...now)])], [5_000, order([...lost(...kept, CANCEL), ...now])]]);
        expect(shown(text)).toEqual([...now, ...kept.slice(0, 25)].map(({ id }) => id).sort());
        expect(countOf(text)).toBe(1 + count - 25);
      }
    }
  });

  it('the newest read has more than it can print: every kept warning is shown in every order', async () => {
    const [kept, now] = [many('S', 3), many('N', 14)];
    for (const order of orders) {
      const phases: Phase[] = [[0, order([...kept, CANCEL, ...lost(E, ...now)])], [5_000, order([...lost(...kept, CANCEL), E, ...now])]];
      const today = shown(await released('bw', phases));
      expect(today).toHaveLength(10);
      expect(shown((await run('bw', phases)).text)).toEqual([...today, ...kept.map(({ id }) => id)].sort());
    }
  });

  it('an earlier answer with more than it can print is kept: what it prints stays, whatever the order', async () => {
    const [first, second] = [many('S', 25), many('C', 14)];
    for (const order of orders) {
      const phases: Phase[] = [
        [0, order([...first, CANCEL, ...lost(...second, E)])], [28_000, order([...lost(...first, CANCEL), ...second, E])],
        [45_000, reversed(order([...lost(...first, CANCEL, ...second), E]))]
      ];
      const today = shown(await released('bw', phases, { times: THREE }));
      expect(today).toHaveLength(10);
      expect(shown((await run('bw', phases, { times: THREE })).text)).toEqual([...today, ...first.map(({ id }) => id)].sort());
    }
  });

  it('an answer that lacks one only with all of them together does not replace the other one', async () => {
    const today = await released('bw', taking(CANCEL));
    control.losesTogether = 'HL-E';
    try {
      expect((await run('bw', taking(CANCEL))).text).toBe(today);
      control.losesTogether = 'HL-none';
      expect(shown((await run('bw', taking(CANCEL))).text)).toEqual(['A', 'B', 'E']);
    } finally {
      control.losesTogether = '';
    }
  });

  it('a cancelled warning that is only counted beyond the limit is not printed', async () => {
    const [first, second] = [{ ...A, severity: 'Minor' }, { id: 'D', severity: 'Minor' }];
    // The ten severe ones fill the answer. With room for two more, E stands before the added ones or behind them
    const phasesOf = (severity: string): Phase[] => {
      const now = [{ ...E, severity }, ...many('W', 10, 'Severe')];
      return [[0, [first, second, CANCEL, ...lost(...now)]], [5_000, [...lost(first, second, CANCEL), ...now]]];
    };
    const today = await released('bw', phasesOf('Moderate'));
    expect(shown(today)).not.toContain('E');
    expect((await run('bw', phasesOf('Moderate'))).text).toBe(today);
    const { text } = await run('bw', phasesOf('Minor'));
    expect(shown(text)).toEqual(['A', 'D', ...many('W', 10).map(({ id }) => id)]);
    expect(countOf(text)).toBe(1);
  });

  it('with more than an answer has room for, the most severe one is added first, and then the one that ends first', async () => {
    const [group, now] = [many('A', 25), [E, B]];
    for (const [extra, isAdded] of [[{ id: 'Z', severity: 'Extreme' }, true], [{ id: 'Z', endsMs: 80_000 }, true], [{ id: 'Z' }, false]] as const) {
      for (const order of orders) {
        const kept: Doc[] = [...group, extra];
        const { text } = await run('bw', [[0, order([...kept, CANCEL, ...lost(...now)])], [5_000, order([...lost(...kept, CANCEL), ...now])]]);
        const leftOut = isAdded ? 'A24' : 'Z';
        expect(shown(text)).toEqual([...kept, ...now].map(({ id }) => id).filter(id => id !== leftOut).sort());
        expect(countOf(text)).toBe(2);
      }
    }
  });

  it.each([24, 25, 26])('kept documents that are over by then take no place: %i', async count => {
    const kept: Doc[] = [...many('A', count, 'Severe').map(doc => ({ ...doc, endsMs: 9_000 })), { id: 'Z' }];
    for (const order of orders) {
      const phases: Phase[] = [[0, order([CANCEL, ...kept, ...lost(E, B)])], [5_000, order([...lost(CANCEL, ...kept), E, B])]];
      expect(shown(await released('bw', phases))).toEqual(['B', 'E']);
      const { text } = await run('bw', phases);
      expect(shown(text)).toEqual(['B', 'E', 'Z']);
      expect(countOf(text)).toBe(1);
      expect(text).not.toContain('✅');
    }
  });

  it('nor do they make room for a warning that is only counted', async () => {
    const [kept, now] = [[...many('A', 3).map(doc => ({ ...doc, endsMs: 9_000 })), { id: 'Z' }], [...many('W', 12), E]];
    const phases: Phase[] = [[0, [CANCEL, ...kept, ...lost(...now)]], [5_000, [...lost(CANCEL, ...kept), ...now]]];
    const today = shown(await released('bw', phases));
    expect(today).toHaveLength(10);
    expect(shown((await run('bw', phases)).text)).toEqual([...today, 'Z'].sort());
  });

  it('two editions with one identifier: what was added is shown before what is only counted, in every order', async () => {
    const now: Doc[] = [{ ...E, severity: 'Severe' }, ...many('W', 9, 'Severe'), { id: 'X', says: 'ENG' }];
    const kept: Doc[] = [{ id: 'X', says: 'ARX' }, { id: 'Z', says: 'ARZ' }];
    const added = ['ARX', 'ARZ', 'E', ...many('W', 9).map(({ id }) => id)];
    for (const [english, arabic] of orders.flatMap(first => [kept, reversed(kept)].map(second => [first, second] as const))) {
      const phases: Phase[] = [[0, english([CANCEL, ...lost(...now)]), arabic], [5_000, english([...lost(CANCEL), ...now]), lost(...arabic)]];
      const { text } = await run('qa', phases);
      expect(shown(text)).toEqual(added);
      expect(countOf(text)).toBe(1);
    }
  });

  it('a place that the limit gains goes to the same warning in every order, and not to one that a read ended', async () => {
    const top = [{ ...E, severity: 'Severe' }, ...many('T', 9, 'Severe')];
    const [R1, R2, Z]: Doc[] = [{ id: 'R1', endsMs: 7_200_000 }, { id: 'R2', endsMs: 7_200_000 }, { id: 'Z' }];
    for (const [cancels, first] of [[undefined, 'R1'], ['R1', 'R2'], ['R2', 'R1']] as const) {
      const ends: Doc[] = cancels ? [{ id: 'C', cancels }] : [];
      for (const order of orders) {
        const { text } = await run('bw', [
          [0, order([CANCEL, ...ends, Z, ...lost(...top, R1, R2)])], [5_000, order([...lost(CANCEL, ...ends, Z), ...top, R1, R2])]
        ]);
        expect(shown(text)).toEqual([...top.map(({ id }) => id), first].sort());
      }
    }
  });

  it('two documents that differ in the instruction alone: the same one gets the place in every order', async () => {
    const top = [{ ...E, severity: 'Severe' }, ...many('T', 9, 'Severe')];
    const pair = ['R1', 'R2'].map((id): Doc => ({
      id, says: 'same', endsMs: 7_200_000,
      edit: body => body.replace(`<identifier>${id}<`, '<identifier>X<').replace('</description>', `</description><instruction>act ${id}</instruction>`)
    }));
    const now = [...top, ...pair];
    for (const order of orders) {
      const { text } = await run('bw', [[0, order([A, CANCEL, ...lost(...now)])], [5_000, order([...lost(A, CANCEL), ...now])]]);
      expect(countOf(text)).toBe(1);
      expect(text.match(/act R\d/g)).toEqual(['act R1']);
      expect(text.match(/Land R\d/g)).toEqual(['Land R1']);
    }
  });

  it('two documents without an identity that differ in the area alone: also then', async () => {
    const top = [{ ...E, severity: 'Severe' }, ...many('T', 9, 'Severe')];
    const pair = ['R1', 'R2'].map((id): Doc => ({ id, says: 'same', endsMs: 7_200_000, edit: body => body.replace(`<identifier>${id}</identifier>`, '<identifier>X</identifier>').replace(/<sender>.*?<\/sender>/, '') }));
    const now = [...top, ...pair];
    for (const order of orders) {
      const { text } = await run('bw', [[0, order([A, CANCEL, ...lost(...now)])], [5_000, order([...lost(A, CANCEL), ...now])]]);
      expect(text.match(/Land R\d/g)).toEqual(['Land R1']);
    }
  });

  it('an edition that failed now: what was added to its earlier block is shown before what is only counted', async () => {
    const [Z, earlier]: [Doc, Doc[]] = [{ id: 'Z' }, many('Y', 12)];
    for (const order of orders) {
      const phases: Phase[] = [
        [0, [CANCEL, ...lost(E, B)], order([Z, ...lost(...earlier)])], [28_000, [...lost(CANCEL, E), B], order([...lost(Z), ...earlier])], [45_000, [...lost(CANCEL), E, B], 'down']
      ];
      const today = shown(await released('qa', phases, { times: THREE }));
      expect(shown((await run('qa', phases, { times: THREE })).text)).toEqual([...new Set([...today, 'Z'])].sort());
    }
  });
});

describe('a feed that names the areas of the warnings it only counts', () => {
  // At `summary` the released answer names 40 areas, and one with kept warnings names all of them
  const wide = (names: number): Doc => ({
    ...B, severity: 'Severe', edit: body => body.replace('</info>', `${Array.from({ length: names - 1 }, (_, index) => `<area><areaDesc>zone${index}</areaDesc></area>`).join('')}</info>`)
  });
  const phasesOf = (names: number, order: (docs: Doc[]) => Doc[], old: Doc): Phase[] => [
    [0, order([A, CANCEL, ...lost(wide(names), old)])], [5_000, order([...lost(A, CANCEL), wide(names), old])]
  ];
  const old: Doc = { ...E, severity: 'Minor' };

  it.each(['do', 'dz'].flatMap(country => (['as listed', 'reversed'] as const).map(name => [country, name] as const)))(
    'an area of a cancelled warning is not named for the first time: %s, %s', async (country, name) => {
      const order = name === 'reversed' ? reversed : (docs: Doc[]): Doc[] => docs;
      const before = await released(country, phasesOf(39, order, old), { detail: 'summary' });
      expect(before).toContain('zone37; Land E\n');
      const { text } = await run(country, phasesOf(39, order, old), { detail: 'summary' });
      expect(text).toContain('zone37; Land A; Land E\n');
      for (const names of [40, 41]) {
        const today = await released(country, phasesOf(names, order, old), { detail: 'summary' });
        expect(today).not.toContain('Land E');
        expect((await run(country, phasesOf(names, order, old), { detail: 'summary' })).text).toBe(today);
      }
    }
  );

  it('an area that a warning in force has too is no reason', async () => {
    const shared: Doc = { ...old, edit: body => body.replace('Land E', 'Land A') };
    const { text } = await run('do', phasesOf(41, docs => docs, shared), { detail: 'summary' });
    expect(text).toContain('zone39; Land A\n');
  });

  it('the line under the blocks counts too', async () => {
    const many = Array.from({ length: 10 }, (_, index): Doc => ({ id: `W${index}`, severity: 'Extreme' }));
    const phases = (names: number): Phase[] => [
      [0, [A, CANCEL, ...lost(...many, wide(names), old)]], [5_000, [...lost(A, CANCEL), ...many, wide(names), old]]
    ];
    const today = await released('do', phases(40));
    expect(today).toContain('zone38; and 1 more');
    expect((await run('do', phases(40))).text).toBe(today);
  });
});

describe('a kept warning that makes a translation line of another one', () => {
  // The English X and the Spanish Y have the same times and severity
  const [english, spanish]: Doc[] = [{ id: 'X', says: 'same' }, { id: 'Y', says: 'same', text: 'TEXT-Y' }];
  const phasesOf = (second: Doc[]): Phase[] => [
    [0, [english, A, ...lost(B)], [], lost(spanish)], [5_000, second, [], [spanish]]
  ];

  it('stays out, and the others are shown', async () => {
    const { text } = await run('tc', phasesOf([...lost(english, A), B]));
    expect(shown(text)).toEqual(['A', 'B', 'same']);
    expect(text).toContain('TEXT-Y');
    expect(text).not.toContain('DESC-same');
    expect(countOf(text)).toBe(1);
    expect(shown((await run('tc', phasesOf([...lost(english, A), B]), { isToday: true })).text)).toEqual(['B', 'same']);
  });
});

describe('against v1.143.1, with random calls that cancel, update and fail', () => {
  /** Repeatable numbers from 0 to 1. */
  const randomOf = (seed: number) => (): number => (seed = (seed * 1_664_525 + 1_013_904_223) >>> 0) / 2 ** 32;
  /** What an answer prints of its warnings, without the counts. */
  const linesOf = (text: string): string[] => text.split('\n').filter(line => /HL-|DESC-|Land /.test(line));

  // The last one of each row is a call that is known to gain by the second form, with the warnings that it gains
  it.each([
    ['bw', 3, [14, 'W01,W02']], ['bh', 5, [4, 'W02,W03']], ['tc', 7, [14, 'W02,W12,W23']], ['br', 9, [37, 'W02,W03']]
  ] as const)('no warning is lost and there is no new ✅: %s', async (country, seed, known) => {
    const random = randomOf(seed);
    const gained: Array<[call: number, ids: string]> = [];
    for (let call = 0; call < 40; call++) {
      const isDrawn = NATIONAL_CAP_FEEDS[country].polygonSource === 'inline';
      const lists = [undefined, ...(NATIONAL_CAP_FEEDS[country].languageFeeds ?? [])].map((_, nth) => {
        const warnings = Array.from({ length: 4 }, (_unused, index): Doc => ({ id: `W${nth}${index}`, ...(isDrawn && { ring: 'over' as const }) }));
        const takers = [{ id: `K${nth}`, cancels: `W${nth}0` }, { id: `U${nth}`, updates: `W${nth}1`, ...(isDrawn && { ring: 'over' as const }) }];
        // One number for each: how often a sort asks its function differs between versions of Node
        return [...warnings, ...takers].map(doc => ({ doc, at: random() })).sort((a, b) => a.at - b.at).map(({ doc }) => doc);
      });
      const phases = [0, 5_000].map((fromMs): Phase => [fromMs, ...lists.map(docs => docs.map(doc => down(doc, random() < 0.5 && 503)))]);
      const [cured, today] = [(await run(country, phases)).text, await released(country, phases)];
      expect(linesOf(cured)).toEqual(expect.arrayContaining(linesOf(today)));
      expect(cured.includes('✅') && !today.includes('✅')).toBe(false);
      const more = shown(cured).filter(id => !shown(today).includes(id));
      if (more.length > 0) gained.push([call, more.join()]);
    }
    expect(gained).toContainEqual(known);
  });
});
