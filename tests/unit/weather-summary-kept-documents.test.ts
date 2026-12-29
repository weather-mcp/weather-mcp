/**
 * A summary for a country with a national feed, where the document of one warning was read at one try of the alerts and
 * fails at a later one, while the list still names it: the warning is shown as usual, and nothing else changes.
 *
 * The real `handleGetWeatherSummary`, `handleGetAlerts` and `NationalCapService` over a stubbed transport on one fake
 * clock. The current conditions and the forecast are fakes that only take time, because their times decide when the alerts
 * are asked again. What each feed gives depends on the time of the request, never on the code under test. "Today" is the
 * same call through a service that gives a copy of each result: `withKeptDocuments` does not know a copy, so nothing is
 * completed. Every document is synthetic.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, sectionMs, takes } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  const times = { current: 0, forecast: 0 };
  return {
    mockGet: vi.fn(),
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

import { CacheConfig } from '../../src/config/cache.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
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
      return { status: 200, data: capOf(doc, language) };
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

const summary = (country: string, national: NationalCapService, times = TWO, detail = 'standard', google?: GoogleWeatherService): Promise<string> => {
  Object.assign(sectionMs, times);
  const include = times.forecast > 0 ? ['current', 'forecast', 'alerts'] : ['current', 'alerts'];
  return runWithToolBudget(55_000, async () => (await handleGetWeatherSummary(
    { location_name: 'x', include, detail }, {} as NOAAService, {} as OpenMeteoService, {} as NCEIService, storeOf(country),
    {} as GeocodingService, undefined, undefined, undefined, google, national
  )).content[0].text, { now: () => performance.now() });
};
const alerts = async (country: string, national: NationalCapService): Promise<string> => (await handleGetAlerts(
  { location_name: 'x', detail: 'standard' }, {} as NOAAService, storeOf(country), {} as GeocodingService,
  undefined, undefined, undefined, undefined, national
)).content[0].text;

/** The service with results that `withKeptDocuments` does not know, so nothing is completed. */
function asToday(service: NationalCapService): NationalCapService {
  const own = Object.create(service) as NationalCapService;
  own.getWarnings = async (...args) => ({ ...(await service.getWarnings(...args)) });
  return own;
}

/** Google with one alert; each call is put into `requests`. */
const googleOf = (requests: string[]): GoogleWeatherService => ({
  isKeyAvailable: () => true,
  getPublicAlerts: () => {
    requests.push(`google at ${Date.now() - NOW}`);
    return Promise.resolve({ covered: true, alerts: [{ alertTitle: { text: 'Storm of Google' }, severity: 'SEVERE' }], regionCode: 'DO' });
  }
}) as unknown as GoogleWeatherService;

const startClock = (): void => void vi.useFakeTimers({ now: NOW, toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });

interface Run { text: string; requests: string[]; indexTimes: number[] }
/**
 * One summary on a clock and a service of its own, so that nothing of one call is left for the next one. Each cured call
 * is made again as it is today: in every row the requests, those to Google too, and their times are the same.
 */
async function run(country: string, phases: Phase[], options: { times?: typeof TWO; detail?: string; isToday?: boolean; hasGoogle?: boolean } = {}): Promise<Run> {
  const { times = TWO, detail = 'standard', isToday = false, hasGoogle = false } = options;
  vi.useRealTimers();
  startClock();
  const { requests, indexTimes } = world(country, phases);
  const service = isToday ? asToday(serviceOf()) : serviceOf();
  const text = await finish(() => summary(country, service, times, detail, hasGoogle ? googleOf(requests) : undefined));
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
const E: Doc = { id: 'E' };
const COUNTRIES = Object.keys(NATIONAL_CAP_FEEDS);
/** The other editions of `country`, read and empty. */
const others = (country: string): Edition[] => (NATIONAL_CAP_FEEDS[country].languageFeeds ?? []).map(() => []);
/** `a` read and B not, then the other way round. */
const swap = (country: string, a: Doc = A, status: boolean | number = true): Phase[] =>
  [[0, [a, down(B, status)], ...others(country)], [5_000, [down(a, status), B], ...others(country)]];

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

describe('the document of a warning fails at the second try', () => {
  it.each(COUNTRIES)('%s: the warning is shown as usual', async country => {
    // Not a refusal: a feed that limits its requests is not asked again for one
    const { text, indexTimes } = await run(country, swap(country, A, 503));
    expect(indexTimes).toHaveLength(2);
    expect(shown(text)).toEqual(['A', 'B']);
    expect(text).not.toMatch(/could not be loaded|could not be read|shortly before|✅/);
  });

  it('27 countries were tried', () => {
    expect(COUNTRIES).toHaveLength(27);
  });

  it.each<[string, boolean | number]>([['404', true], ['503', 503], ['429', 429]])('the same for %s', async (_name, status) => {
    const { text } = await run('bw', [[0, [A, down(B, status)]], [5_000, [down(A, status), B]]]);
    expect(shown(text)).toEqual(['A', 'B']);
  });

  it('a new warning came, and the other document fails again: that one is counted', async () => {
    const { text } = await run('bw', [[0, [A, down(B)]], [5_000, [down(A), down(B), E]]]);
    expect(shown(text)).toEqual(['A', 'E']);
    expect(text).toMatch(/⚠️ \*1 alert in the .* feed could not be loaded and is not shown/);
  });

  it('cache on: an index with no dates, and a list that another call read 295 s before', async () => {
    setCache(true);
    const [cured, today] = [serviceOf(), asToday(serviceOf())].map(service => async () => {
      vi.useRealTimers();
      startClock();
      const { requests } = world('bw', [[0, [A, down(B)]], [297_000, [down(A), B]]], false);
      await finish(() => service.getWarnings('bw'));
      vi.setSystemTime(NOW + 295_000);
      return { ids: shown(await finish(() => summary('bw', service))), requests };
    });
    const { ids, requests } = await cured();
    expect(ids).toEqual(['A', 'B']);
    expect(requests).toEqual((await today()).requests);
  });

  it('drawn areas: over the point, and beside it', async () => {
    const over = (await run('br', swap('br', { ...A, ring: 'over' }))).text;
    expect(over).toContain('**1 active warning matched to your location**');
    expect(over.indexOf('HL-A')).toBeLessThan(over.indexOf('**Country-level warnings**'));
    const near = (await run('br', swap('br', { ...A, ring: 'near' }))).text;
    expect(near.indexOf('**Drawn beside your point:**')).toBeGreaterThan(-1);
    expect(near.indexOf('HL-A')).toBeGreaterThan(near.indexOf('**Drawn beside your point:**'));
  });

  it("Mexico: a warning drawn elsewhere is a line of its list", async () => {
    const phases = swap('mx', { ...A, ring: 'far' });
    expect((await run('mx', phases)).text).toContain('- **Warning:** event A, Moderate: Land A');
    expect((await run('mx', phases, { isToday: true })).text).not.toContain('event A');
  });

  it("Mexico at summary: the warnings that today's answer prints as lines stay lines", async () => {
    const far: Doc = { ...E, ring: 'far', severity: 'Extreme' };
    const phases = swap('mx', { ...A, ring: 'near' }).map(([fromMs, docs]): Phase => [fromMs, [...(docs as Doc[]).map(doc => (doc.id === 'B' ? { ...doc, ring: 'far' as const } : doc)), far]]);
    const today = (await run('mx', phases, { detail: 'summary', isToday: true })).text;
    const { text } = await run('mx', phases, { detail: 'summary' });
    for (const line of ['- **Warning:** event E, Extreme: Land E', '- **Warning:** event B, Moderate: Land B']) {
      expect(today).toContain(line);
      expect(text).toContain(line);
    }
    expect(text).toContain('**Drawn within 5 km, not over your point:** Moderate: 1');
  });

  it.each(['summary', 'standard', 'full'])('Mexico at %s: a warning far away is still named when the kept one is over the point', async detail => {
    const phases = swap('mx', { ...A, ring: 'over' }).map(([fromMs, docs]): Phase =>
      [fromMs, (docs as Doc[]).map(doc => (doc.id === 'B' ? { ...doc, ring: 'far' } : doc))]);
    const line = '- **Warning:** event B, Moderate: Land B';
    expect((await run('mx', phases, { detail, isToday: true })).text).toContain(line);
    const { text } = await run('mx', phases, { detail });
    expect(text).toContain(line);
    expect(text).toMatch(/matched to your location|Matched to your location/);
  });

  it('the Dominican Republic at summary: a kept warning with two areas pushes no name out', async () => {
    const many: Doc[] = Array.from({ length: 40 }, (_, nth) => ({ id: `O${nth}` }));
    const two: Doc = { ...A, severity: 'Severe', second: 'Second' };
    const phases: Phase[] = [[0, [two, ...many.map(doc => down(doc))]], [5_000, [down(two), ...many]]];
    const { text } = await run('do', phases, { detail: 'summary' });
    for (const name of ['Land A', 'Second', ...many.map(({ id }) => `Land ${id}`)]) expect(text).toMatch(new RegExp(`${name}[;\n]`));
  });

  // The English list fails at the last try, so its warnings stand in the block of an earlier try. K of the other list is kept
  const [K, L]: Doc[] = [{ id: 'K', severity: 'Severe' }, { id: 'L' }];
  const X: Doc = { id: 'X' };
  const old: Doc = { id: 'A', severity: 'Extreme' };
  const update: Doc = { id: 'U', updates: 'A', severity: 'Minor', endsMs: 5_000 };
  const cancelled: Edition = [{ id: 'C', cancels: 'A', isBareIndex: true }];
  const [lostK, lostL] = [K, L].map(doc => down(doc, 503));
  it.each<[string, typeof TWO, Phase[]]>([
    ['replaced by an Update that is over, two tries', TWO, [[0, [old, update, X], [K, lostL]], [5_000, 'down', [lostK, lostL]]]],
    ['replaced by an Update that is over, three tries', THREE, [[0, [old, update, X], [K, lostL]], [15_000, 'down', [lostK, lostL]]]],
    ['cancelled in a list that is refused, two tries', TWO, [[0, [old, X], [K, lostL]], [5_000, cancelled, [lostK, L]]]],
    ['cancelled in a list that is refused, three tries', THREE, [[0, [old, X], [K, lostL]], [15_000, cancelled, [lostK, lostL]], [40_000, 'down', [lostK, L]]]]
  ])('no completed answer is made with the block of an earlier try that has a warning %s', async (_name, times, phases) => {
    for (const country of ['bh', 'qa']) {
      const { text, indexTimes } = await run(country, phases, { times });
      expect(indexTimes).toHaveLength(times === THREE ? 3 : 2);
      expect(text).toBe((await run(country, phases, { times, isToday: true })).text);
    }
  });

  it('the choice between tries takes no older answer because a warning of it has one area more', async () => {
    const R = { id: 'R', endsMs: 35_000 };
    const { text, indexTimes } = await run('tc', [
      [0, [], [{ id: 'S', isDown: true }], [{ id: 'M', second: 'Isla' }, R]],
      [15_000, [], [{ id: 'S' }], 'down'],
      [40_000, 'down', [], [{ id: 'M' }, { id: 'Q', isDown: true }]]
    ], { times: THREE });
    expect(indexTimes).toEqual([0, 30_000, 47_000]);
    // R has ended at 35 s. The answer of the second try has it, in the block of the Spanish edition
    expect(text).not.toContain('Land R');
    expect(text).toContain('Land M');
  });

  it('Argentina: the entry of two equal texts keeps the time, the sender and the link that it has today', async () => {
    const says = 'Tierra del Fuego';
    const first: Doc = { ...A, sentMs: ISSUED - 3_600_000 };
    const phases = swap('ar', first, 503).map(([fromMs, docs]): Phase => [fromMs, (docs as Doc[]).map(doc => ({
      ...doc, ring: 'far', says, ...(doc.id === 'B' && { agency: 'Agency B', web: 'https://example.org/warning-b' })
    }))]);
    for (const detail of ['standard', 'full']) {
      const today = (await run('ar', phases, { detail, isToday: true })).text;
      const { text } = await run('ar', phases, { detail });
      expect(text).toContain('**Area:** Land A; Land B\n');
      for (const line of ['**Issued:** 2026-12-28 11:00 (+00:00)', '**Sender:** Agency B', ...(detail === 'full' ? ['**More info:** https://example.org/warning-b'] : [])]) {
        expect(today).toContain(line);
        expect(text).toContain(line);
      }
    }
  });

  it('Argentina: one of two warnings with equal texts that name the province, in one entry with both areas', async () => {
    const says = 'Tierra del Fuego';
    const phases = swap('ar', { ...A, ring: 'far', says }, 503).map(([fromMs, docs]): Phase =>
      [fromMs, (docs as Doc[]).map(doc => ({ ...doc, ring: 'far', says }))]);
    const { text } = await run('ar', phases);
    expect(text.split(`**Headline:** HL-${says}`)).toHaveLength(2);
    expect(text).toMatch(/\*\*Area:\*\* Land (A; Land B|B; Land A)\n/);
    expect(text).not.toMatch(/could not be loaded|✅/);
    expect((await run('ar', phases, { isToday: true })).text).toMatch(/\*\*Area:\*\* Land B\n/);
  });

  it.each([{ detail: 'standard', limit: 10 }, { detail: 'full', limit: 25 }])('$limit others at $detail: all are printed', async ({ detail, limit }) => {
    const many: Doc[] = Array.from({ length: limit - 1 }, (_, nth) => ({ id: `N${nth}`, severity: 'Minor' }));
    const severe: Doc = { ...A, severity: 'Severe' };
    const { text } = await run('bw', [[0, [...many, severe, down(B)]], [5_000, [...many, down(severe), B]]], { detail });
    expect(shown(text)).toEqual([...many.map(({ id }) => id), 'A', 'B'].sort());
    expect(text.indexOf('HL-A')).toBeLessThan(text.indexOf('HL-N0'));
  });

  it('Bahrain: later its whole feed fails, and the marked block has it', async () => {
    const phases: Phase[] = [[0, [], [A, down(B, 503)]], [15_000, [], [down(A, 503), B]], [40_000, [E], 'down']];
    const { text, indexTimes } = await run('bh', phases, { times: THREE });
    expect(indexTimes).toHaveLength(3);
    expect(shown(text)).toEqual(['A', 'B', 'E']);
    const block = text.indexOf('**Read shortly before, from the Arabic edition**');
    expect(text.indexOf('HL-E')).toBeLessThan(block);
    expect(block).toBeLessThan(text.indexOf('HL-A'));
    expect(shown((await run('bh', phases, { times: THREE, isToday: true })).text)).toEqual(['B', 'E']);
  });

  it('the Dominican Republic with an alert of Google: both warnings, and the alert once', async () => {
    const { text, requests } = await run('do', swap('do'), { hasGoogle: true });
    expect(requests.filter(entry => entry.startsWith('google'))).toEqual(['google at 0', 'google at 10000']);
    expect(shown(text)).toEqual(['A', 'B']);
    expect(text.split('Storm of Google')).toHaveLength(2);
    expect(text).not.toContain('✅');
  });

  it('at summary the count has it', async () => {
    expect((await run('bw', swap('bw'), { detail: 'summary' })).text).toContain('Moderate: 2');
    expect((await run('bw', swap('bw'), { detail: 'summary', isToday: true })).text).toContain('Moderate: 1');
  });
});

describe('the answer stays as it was', () => {
  it.each<[string, Doc]>([
    ['a warning elsewhere', { ...A, ring: 'far' }],
    ['a warning that is over at the second try', { ...A, endsMs: 5_000 }],
    ['one that ends while the summary runs', { ...A, endsMs: 10_000 }]
  ])('for %s', async (_name, doc) => {
    const phases = swap('br', doc);
    const { text } = await run('br', phases);
    expect(text).toBe((await run('br', phases, { isToday: true })).text);
    expect(shown(text)).toEqual(['B']);
    expect(text).toContain('⚠️ *1 alert in the INMET feed could not be loaded');
  });

  it.each<[string, Doc[]]>([
    ['a Cancel of it is read', [down(A), B, { id: 'C', cancels: 'A' }]],
    ['its date in the index changed', [down({ ...A, dateMs: NOW }), B]],
    ['its link changed', [down({ ...A, file: 'A-2' }), B]],
    ['the list has it no more', [B, down(E)]]
  ])('when %s', async (_name, second) => {
    const phases: Phase[] = [[0, [A, down(B)]], [5_000, second]];
    const { text } = await run('bw', phases);
    expect(shown(text)).toEqual(['B']);
    expect(text).toBe((await run('bw', phases, { isToday: true })).text);
  });

  it('three tries: the list of the last one has it no more', async () => {
    const phases: Phase[] = [[0, [A, down(B, 503)]], [15_000, [down(A, 503), B]], [40_000, [B, down(E, 503)]]];
    const { text, indexTimes } = await run('bw', phases, { times: THREE });
    expect(indexTimes).toHaveLength(3);
    expect(shown(text)).toEqual(['B']);
  });

  it('three tries: kept from the first one to the last', async () => {
    const phases: Phase[] = [[0, [A, down(B, 503)]], [15_000, [down(A, 503), B]], [40_000, [down(A, 503), B, E]]];
    expect(shown((await run('bw', phases, { times: THREE })).text)).toEqual(['A', 'B', 'E']);
  });

  const D: Doc = { id: 'D' };
  const [lostA, lostB, lostD] = [A, B, D].map(doc => down(doc, 503));
  /** Three tries. A and D are read at the first one, B later; what the second one shows of A is `second`. */
  const three = (second: Doc[], third: Edition, first: Doc = A): Phase[] =>
    [[0, [first, D, lostB]], [15_000, [...second, lostD, lostB]], [40_000, third]];

  it.each<[string, Phase[]]>([
    ['a Cancel of it that the last list lacks', three([lostA, { id: 'C', cancels: 'A' }], [lostA, lostD, B])],
    ['a Cancel of it that cannot be read at the last try', three([lostA, { id: 'C', cancels: 'A' }], [lostA, lostD, B, { id: 'C', cancels: 'A', isDown: 503 }])],
    ['a newer text at another link, when the link goes back', three([{ ...A, file: 'repaired', text: 'REPAIRED' }], [lostA, lostD, B])],
    ['a newer text with another date, when the date goes back', three([{ ...A, dateMs: NOW, text: 'REPAIRED' }], [lostA, lostD, B])],
    ['a list without it, when the next list has it again', three([], [lostA, lostD, B])]
  ])('three tries, the second one with %s: the others are still shown', async (_name, phases) => {
    const { text, indexTimes } = await run('bw', phases, { times: THREE });
    expect(indexTimes).toEqual([0, 30_000, 47_000]);
    expect(shown(text)).toEqual(['B', 'D']);
    expect(text).toMatch(/⚠️ \*[12] alerts? in the .* feed could not be loaded/);
  });

  it('three tries, the last list refused as empty, with a Cancel in it: the others are still shown', async () => {
    const phases: Phase[] = [[0, [A, D, lostB]], [15_000, [lostA, lostD, B, down(E, 503)]], [40_000, [{ id: 'C', cancels: 'A', isBareIndex: true }]]];
    const { text, indexTimes, requests } = await run('bw', phases, { times: THREE });
    expect(indexTimes).toEqual([0, 30_000, 47_000]);
    expect(requests.at(-1)).toMatch(/C\.xml at 47000$/);
    expect(shown(text)).toEqual(['B', 'D']);
  });

  it('one that ended after the last answer, while the last try failed: the others are still shown', async () => {
    const short: Doc = { ...A, endsMs: 39_000 };
    const phases: Phase[] = [[0, [short, E, lostB]], [15_000, [down(short, 503), down(E, 503), B]], [40_000, 'down']];
    const { text, indexTimes } = await run('bw', phases, { times: THREE });
    expect(indexTimes).toEqual([0, 30_000, 47_000]);
    expect(shown(text)).toEqual(['B', 'E']);
    expect(shown((await run('bw', phases, { times: THREE, isToday: true })).text)).toEqual(['B']);
    const atSummary = await run('bw', phases, { times: THREE, detail: 'summary' });
    expect(atSummary.text).toContain('Moderate: 2\n');
  });

  it('nothing of it reaches another caller, during the summary or after it', async () => {
    const service = serviceOf();
    const { requests } = world('bw', swap('bw'), true, 100);
    const after = async <T>(ms: number, start: () => Promise<T>): Promise<T> => {
      await new Promise(resolve => setTimeout(resolve, ms));
      return start();
    };
    const [first, second, beside] = await finish(() => Promise.all([
      summary('bw', service), after(10_000, () => summary('bw', service)), after(10_000, () => alerts('bw', service))
    ]));
    expect(requests.filter(entry => entry.endsWith('rss.xml at 10000'))).toHaveLength(1);
    expect(shown(first)).toEqual(['A', 'B']);
    expect([shown(second), shown(beside)]).toEqual([['B'], ['B']]);
    expect(shown(await finish(() => alerts('bw', service)))).toEqual(['B']);
    expect(shown(await finish(() => summary('bw', service)))).toEqual(['B']);
  });
});

/** The entry of a warning, up to the next one. */
const entryOf = (text: string, id: string): string => text.split('**Headline:** ').find(part => part.startsWith(`HL-${id}\n`)) ?? '';
/** Repeatable numbers from 0 to 1. */
const randomOf = (seed: number) => (): number => (seed = (seed * 1_664_525 + 1_013_904_223) >>> 0) / 2 ** 32;

interface RandomCall { phases: Phase[]; times: typeof TWO; detail: string }
/** A call with documents and lists that fail, and warnings that are new, over, cancelled, removed, near, far and too many. */
function randomCall(country: string, random: () => number): RandomCall {
  const isDrawn = NATIONAL_CAP_FEEDS[country].polygonSource === 'inline';
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
  const detail = pick(['standard', 'full']);
  let count = 0;
  const fresh = (): Doc => ({
    id: `W${count++}`, severity: pick(['Severe', 'Moderate', 'Minor']),
    ...(isDrawn && random() < 0.8 && { ring: pick(['over', 'near', 'far'] as const) }),
    ...(random() < 0.1 && { endsMs: 20_000 })
  });
  const lists: Doc[][] = [[], ...others(country)].map(() => {
    const isLong = random() < 0.12;
    return Array.from({ length: 1 + Math.floor(random() * 5) + (isLong ? (detail === 'full' ? 22 : 7) : 0) }, fresh);
  });
  const phases = [0, 15_000, 40_000].map((fromMs): Phase => [fromMs, ...lists.map((docs, nth): Edition => {
    if (fromMs > 0) {
      const live = docs.filter(({ id, cancels }) => !cancels && !docs.some(other => other.cancels === id));
      if (live.length > 0 && random() < 0.12) {
        const { id } = pick(live);
        lists[nth] = random() < 0.5 ? docs.filter(doc => doc.id !== id) : [...docs, { id: `C${count++}`, cancels: id }];
      }
      if (random() < 0.2) lists[nth] = [...lists[nth], fresh()];
    }
    return random() < 0.1 ? 'down' : lists[nth].map(doc => ({ ...doc, isDown: random() < 0.12 && (random() < 0.5 || 503) }));
  })]);
  return { phases, detail, times: pick([THREE, { current: 10_000, forecast: 10_000 }]) };
}

describe('against today, with the same calls', () => {
  it.each<[string, string, Phase[], typeof TWO]>([
    ['two tries', 'bw', swap('bw'), TWO],
    ['two editions', 'bh', swap('bh'), TWO],
    ['three tries', 'bw', [[0, [A, down(B, 503)]], [15_000, [down(A, 503), B]], [40_000, [A, B, E]]], THREE],
    ['a second try with nothing left to miss but the first document', 'bw', [[0, [A, down(B, 503)]], [15_000, [down(A, 503), B]], [40_000, [down(A, 503), B, E]]], THREE]
  ])('no request more or less, and none at another time: %s', async (_name, country, phases, times) => {
    const { indexTimes } = await run(country, phases, { times });
    expect(indexTimes).toEqual(times === THREE ? [0, 30_000, 47_000] : [0, 10_000]);
  });

  it('a third try that only the ordinary answer asks for: it is made, and brings a warning of its own', async () => {
    // Completed, the second answer lacks nothing
    const phases: Phase[] = [[0, [A, down(B, 503)]], [15_000, [down(A, 503), B]], [40_000, [down(A, 503), B, E]]];
    const { text, indexTimes } = await run('bw', phases, { times: THREE });
    expect(indexTimes).toEqual([0, 30_000, 47_000]);
    expect(shown(text)).toEqual(['A', 'B', 'E']);
  });

  it('Indonesia, one request each second: the same requests in 50 random calls', async () => {
    const random = randomOf(11);
    for (let call = 0; call < 50; call++) {
      const { phases, ...options } = randomCall('id', random);
      await run('id', phases, options);
    }
  });

  // One test for each feed, so that none comes near the time limit on a busy machine
  it.each([['bw', 1, 6], ['bh', 2, 16], ['br', 3, 2], ['mx', 4, 2], ['do', 5, 3]] as const)('no live warning is lost, there is no new ✅, and some calls gain one: %s', async (country, seed, atLeast) => {
    let gains = 0;
    const random = randomOf(seed);
    for (let call = 0; call < 40; call++) {
      const { phases, ...options } = randomCall(country, random);
      const [cured, today] = [await run(country, phases, options), await run(country, phases, { ...options, isToday: true })];
      const lastMs = Math.max(...today.indexTimes);
      const ended = new Set(phases.flatMap(([, ...editions]) => editions.flatMap(edition => (edition === 'down' ? [] : edition)))
        .filter(({ endsMs = Infinity }) => endsMs <= lastMs).map(({ id }) => id));
      for (const id of shown(today.text).filter(one => !ended.has(one))) {
        expect(shown(cured.text)).toContain(id);
        expect(entryOf(cured.text, id).includes(`DESC-${id}`)).toBe(entryOf(today.text, id).includes(`DESC-${id}`));
      }
      expect(cured.text.includes('✅') && !today.text.includes('✅')).toBe(false);
      gains += shown(cured.text).some(id => !shown(today.text).includes(id)) ? 1 : 0;
    }
    expect(gains).toBeGreaterThanOrEqual(atLeast);
  });
});
