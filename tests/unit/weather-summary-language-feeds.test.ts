/**
 * A summary for a country with one feed per language, where an edition that was read at one try of the alerts fails at a
 * later one: what it gave before is shown, marked, and nothing else changes.
 *
 * The real `handleGetWeatherSummary`, `handleGetAlerts` and `NationalCapService` over a stubbed transport on one fake
 * clock. The current conditions and the forecast are fakes that only take time, because their times decide when the alerts
 * are asked again. What each edition gives depends on the time of the request, never on the code under test. A refused
 * request (404) gets no retry, so each try is one read. Every document is synthetic.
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
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const NOW = Date.parse('2026-12-28T12:00:00Z');
const BUCKET = 'https://cap-sources.s3.amazonaws.com';

interface Doc {
  id: string;
  /** Ends this long after the start of the call; a day when absent. */
  endsMs?: number;
  /** A `Cancel` of this identifier. */
  cancels?: string;
  /** The language it states, when that is not the one of its feed. */
  states?: string;
  /** Its document cannot be read: refused (404), or with this status. */
  isDown?: boolean | number;
  /** Moderate when absent. */
  severity?: string;
  /** `Land` when absent. */
  area?: string;
  /** Its identifier, when another document has the same one. */
  sameAs?: string;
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

const stamp = (ms: number): string => new Date(ms).toISOString().replace('.000Z', '+00:00');
const capOf = ({ id, endsMs = 86_400_000, cancels, severity = 'Moderate', area = 'Land', sameAs = id }: Doc, language: string): string =>
  `<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${sameAs}</identifier>` +
  `<sender>x@example.invalid</sender><sent>${stamp(NOW - 3_600_000)}</sent><status>Actual</status>` +
  `<msgType>${cancels ? 'Cancel' : 'Alert'}</msgType><scope>Public</scope>` +
  (cancels ? `<references>x@example.invalid,${cancels},${stamp(NOW - 3_600_000)}</references>` : '') +
  `<info><language>${language}</language><category>Met</category><event>event ${sameAs}</event><urgency>Expected</urgency>` +
  // Two have the same onset, so that one can be the translation of the other, only when their names end in BB and Aa
  `<severity>${severity}</severity><certainty>Likely</certainty><onset>${stamp(NOW - 1_800_000 - 1_000 * [...sameAs].reduce((sum, char) => sum * 31 + char.charCodeAt(0), 0) % 1e6)}</onset>` +
  `<expires>${stamp(NOW + endsMs)}</expires><headline>HL-${sameAs}</headline><description>DESC-${sameAs}</description>` +
  `<area><areaDesc>${area}</areaDesc></area></info></alert>`;

/** The feeds of `country` on the stubbed transport; `requests` has each URL with its time. */
function world(country: string, phases: Phase[], delayMs = 0) {
  const feed = NATIONAL_CAP_FEEDS[country];
  const editions = [
    { url: feed.indexUrl, folder: feed.allowedPathPrefixes?.[0] ?? '', language: feed.preferLanguage },
    ...(feed.languageFeeds ?? []).map(({ indexUrl, allowedPathPrefixes, language }) => ({ url: indexUrl, folder: allowedPathPrefixes[0], language }))
  ];
  const requests: Array<{ url: string; atMs: number }> = [];
  mockGet.mockImplementation(async (url: string) => {
    const atMs = Date.now() - NOW;
    requests.push({ url, atMs });
    const nth = editions.findIndex(({ folder }) => new URL(url).pathname.startsWith(folder));
    const { folder, language, url: indexUrl } = editions[nth];
    const [, ...given] = lastFrom(phases, atMs);
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    const docs = given[nth];
    const refusal = { response: { status: 404 } };
    if (docs === 'down') throw refusal;
    if (url === indexUrl) {
      const items = docs.map(({ id }) => `<item><title>${id}</title><guid isPermaLink="false">${id}</guid><link>${BUCKET}${folder}${id}.xml</link></item>`);
      return { status: 200, data: `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title><link>${BUCKET}${folder}rss.xml</link><description>d</description>${items.join('')}</channel></rss>` };
    }
    const doc = docs.find(({ id }) => url.endsWith(`/${id}.xml`));
    if (!doc || doc.isDown) throw typeof doc?.isDown === 'number' ? { response: { status: doc.isDown } } : refusal;
    return { status: 200, data: capOf(doc, doc.states ?? language) };
  });
  return {
    requests,
    /** The times at which each index was asked for. */
    askedAt: (): number[][] => editions.map(({ url }) => requests.filter(request => request.url === url).map(({ atMs }) => atMs))
  };
}

const storeOf = (country: string): LocationStore => ({
  get: () => ({ name: 'Place', latitude: 20, longitude: 40, country_code: country }), getAll: () => ({}), has: () => true
}) as unknown as LocationStore;

/** Run `start` on the fake clock until it has ended. */
async function finish<T>(start: () => Promise<T>): Promise<T> {
  let isOver = false;
  const running = start().finally(() => { isOver = true; });
  running.catch(() => undefined);
  while (!isOver) await vi.advanceTimersByTimeAsync(500);
  return running;
}

const summary = (country: string, national: NationalCapService, times = TWO, detail = 'standard'): Promise<string> => {
  Object.assign(sectionMs, times);
  const include = times.forecast > 0 ? ['current', 'forecast', 'alerts'] : ['current', 'alerts'];
  return runWithToolBudget(55_000, async () => (await handleGetWeatherSummary(
    { location_name: 'x', include, detail }, {} as NOAAService, {} as OpenMeteoService, {} as NCEIService, storeOf(country),
    {} as GeocodingService, undefined, undefined, undefined, undefined, national
  )).content[0].text, { now: () => performance.now() });
};
const alerts = async (country: string, national: NationalCapService): Promise<string> => (await handleGetAlerts(
  { location_name: 'x', detail: 'standard' }, {} as NOAAService, storeOf(country), {} as GeocodingService,
  undefined, undefined, undefined, undefined, national
)).content[0].text;

/** The service as every other caller sees it: whatever the summary passes on for the earlier lists is dropped. */
function withoutLists(service: NationalCapService): NationalCapService {
  const own = Object.create(service) as NationalCapService;
  own.getWarnings = country => service.getWarnings(country);
  return own;
}

const shown = (text: string): string[] => [...new Set([...text.matchAll(/HL-(\w+)/g)].map(match => match[1]))].sort();
/** The entry of a warning, up to the next one; empty when it has none of its own, as a translation under another warning. */
const entryOf = (text: string, id: string): string => text.split('**Headline:** ').find(part => part.startsWith(`HL-${id}\n`)) ?? '';
const again = (language: string): string => `⚠️ *The ${language} edition of the`;
const BLOCK = '**Read shortly before, from the ';
const setCache = (enabled: boolean): void => void ((CacheConfig as { enabled: boolean }).enabled = enabled);
const cacheAtStart = CacheConfig.enabled;

const A: Doc = { id: 'A' };
const B: Doc = { id: 'B' };
const E: Doc = { id: 'E' };
/** The second edition of each country, which has the warning A at the first try. */
const SECOND = Object.entries(NATIONAL_CAP_FEEDS)
  .flatMap(([country, { languageFeeds }]) => (languageFeeds?.length ? [{ country, language: languageFeeds[0].languageName, more: languageFeeds.length - 1 }] : []));

beforeEach(() => {
  setCache(false);
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  setCache(cacheAtStart);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Rows of two tries whose requests must be those of a summary without the earlier lists. */
const REPRO: Phase[] = [[0, 'down', [A], []], [5_000, [E], 'down', []]];
const OTHER_WAY: Phase[] = [[0, [A], 'down'], [5_000, 'down', [E]]];
const TWO_FAIL: Phase[] = [[0, [A], [B], 'down'], [5_000, 'down', 'down', [E]]];

describe('one edition fails at the first try and another one at the second', () => {
  it('six countries are read in several languages', () => {
    expect(SECOND.map(({ country }) => country).sort()).toEqual(['bh', 'cm', 'eg', 'qa', 'tc', 'tz']);
  });

  it.each(SECOND)('$country: the warnings of both are shown, those of the first try marked', async ({ country, language }) => {
    world(country, REPRO);
    const text = await finish(() => summary(country, new NationalCapService()));
    expect(shown(text)).toEqual(['A', 'E']);
    expect(text).toContain(`${again(language)}`);
    expect(text).toContain('could not be read again. 1 warning message from a read of it shortly before stands at the end');
    expect(text.indexOf('HL-E')).toBeLessThan(text.indexOf(`${BLOCK}${language} edition**`));
    expect(text.indexOf(`${BLOCK}${language} edition**`)).toBeLessThan(text.indexOf('HL-A'));
    expect(text).not.toContain('✅');
  });

  it('the other way round', async () => {
    world('bh', OTHER_WAY);
    const text = await finish(() => summary('bh', new NationalCapService()));
    expect(shown(text)).toEqual(['A', 'E']);
    expect(text).toContain(again('English'));
    expect(text).toContain(`${BLOCK}English edition**`);
  });

  it('two editions fail at the second try: two lines and two blocks', async () => {
    world('tc', TWO_FAIL);
    const text = await finish(() => summary('tc', new NationalCapService()));
    expect(shown(text)).toEqual(['A', 'B', 'E']);
    for (const language of ['English', 'Haitian Creole']) {
      expect(text).toContain(again(language));
      expect(text).toContain(`${BLOCK}${language} edition**`);
    }
  });

  it('cache on: the same when the list that another call fetched ends between the tries', async () => {
    setCache(true);
    const service = new NationalCapService();
    // English was read by nobody before the summary: its list is forgotten
    const { askedAt } = world('bh', [[0, [], [A]], [100_000, 'down', [A]], [304_000, [E], 'down']]);
    await service.getWarnings('bh');
    (service as unknown as { cache: { delete(key: string): void } }).cache.delete('nationalcap:list:bh');
    vi.setSystemTime(NOW + 295_000);
    const text = await finish(() => summary('bh', service));
    expect(shown(text)).toEqual(['A', 'E']);
    expect(text).toContain(again('Arabic'));
    // Arabic: the call before, and the second try. The first try had the kept list
    expect(askedAt()).toEqual([[0, 295_000, 305_000], [0, 305_000]]);
  });

  it('the other edition is read and empty: the headline says where the warning comes from', async () => {
    world('bh', [[0, 'down', [A]], [5_000, [], 'down']]);
    const text = await finish(() => summary('bh', new NationalCapService()));
    expect(text).toContain('⚠️ **1 active warning message from a read shortly before**');
    expect(text).not.toMatch(/No alert in force|✅/);
    expect(shown(text)).toEqual(['A']);
  });

  it.each([
    { name: 'one edition', country: 'bh', phases: REPRO },
    { name: 'the other way round', country: 'bh', phases: OTHER_WAY },
    { name: 'two editions', country: 'tc', phases: TWO_FAIL }
  ])('no request more or less, and none at another time: $name', async ({ country, phases }) => {
    const first = world(country, phases);
    await finish(() => summary(country, new NationalCapService()));
    vi.setSystemTime(NOW);
    const second = world(country, phases);
    const today = await finish(() => summary(country, withoutLists(new NationalCapService())));
    expect(today).not.toContain('shortly before');
    expect(first.requests.length).toBeGreaterThan(4);
    expect(first.requests).toEqual(second.requests);
  });
});

describe('what is not shown', () => {
  it('a warning that has ended by the second try: the text of an edition that failed at both', async () => {
    world('bh', [[0, 'down', [{ id: 'A', endsMs: 5_000 }]], [5_000, [E], 'down']]);
    const text = await finish(() => summary('bh', new NationalCapService()));
    vi.setSystemTime(NOW);
    world('bh', [[0, [], 'down'], [5_000, [E], 'down']]);
    expect(text).toBe(await finish(() => summary('bh', new NationalCapService())));
    expect(shown(text)).toEqual(['E']);
  });

  it('a warning that its own feed no longer has', async () => {
    world('bh', [[0, 'down', [A]], [5_000, [E], []]]);
    const text = await finish(() => summary('bh', new NationalCapService()));
    expect(shown(text)).toEqual(['E']);
    expect(text).not.toContain('shortly before');
  });

  it('every edition fails at the second try: the first answer', async () => {
    world('bh', [[0, 'down', [A]], [5_000, 'down', 'down']]);
    const text = await finish(() => summary('bh', new NationalCapService()));
    expect(shown(text)).toEqual(['A']);
    expect(text).toContain('The English edition of the');
    expect(text).not.toContain('shortly before');
  });
});

describe('three tries', () => {
  it('the edition fails twice: its warning stays, and each index is asked for three times', async () => {
    const { askedAt } = world('bh', [[0, 'down', [A]], [15_000, [E], 'down'], [40_000, [E], 'down']]);
    const text = await finish(() => summary('bh', new NationalCapService(), THREE));
    expect(shown(text)).toEqual(['A', 'E']);
    expect(askedAt()).toEqual([[0, 30_000, 47_000], [0, 30_000, 47_000]]);
  });

  it('the last read of an edition counts', async () => {
    const { askedAt } = world('bh', [[0, 'down', [A]], [15_000, 'down', [B]], [40_000, [E], 'down']]);
    const text = await finish(() => summary('bh', new NationalCapService(), THREE));
    expect(shown(text)).toEqual(['B', 'E']);
    expect(askedAt()[0]).toEqual([0, 30_000, 47_000]);
  });

  it('an earlier warning starts no third try, which could lose it', async () => {
    const refusedDocument: Doc = { id: 'X', isDown: true };
    const { askedAt } = world('bh', [
      [0, [refusedDocument], [A]],
      [15_000, [], 'down'],
      [40_000, [E], [{ ...A, isDown: true }]]
    ]);
    const text = await finish(() => summary('bh', new NationalCapService(), THREE));
    expect(askedAt()).toEqual([[0, 30_000], [0, 30_000]]);
    expect(shown(text)).toEqual(['A']);
  });
});

describe('no block in the answer', () => {
  it('a warning that ended meanwhile does not come back from an earlier try', async () => {
    const phases: Phase[] = [
      [0, [E], [{ id: 'D', endsMs: 13_000 }, { id: 'W', severity: 'Severe' }, { id: 'Z', isDown: 503 }]],
      [40_000, 'down', []]
    ];
    world('bh', phases);
    const today = await finish(() => summary('bh', withoutLists(new NationalCapService()), THREE));
    expect(shown(today)).toEqual(['E', 'W']);
    vi.setSystemTime(NOW);
    world('bh', phases);
    expect(await finish(() => summary('bh', new NationalCapService(), THREE))).toBe(today);
  });
});

describe('the display limit', () => {
  const severe = (count: number): Doc[] => Array.from({ length: count }, (_, nth) => ({ id: `S${nth}`, severity: 'Severe' }));

  it.each([{ detail: 'standard', limit: 10 }, { detail: 'full', limit: 25 }])(
    'a warning that the answer without the earlier list prints is not only counted ($detail)',
    async ({ detail, limit }) => {
      const phases: Phase[] = [
        [0, 'down', [A]],
        [15_000, [...severe(limit), E], 'down'],
        [40_000, [E, { id: 'G', isDown: true }], [A]]
      ];
      world('bh', phases);
      const today = await finish(() => summary('bh', withoutLists(new NationalCapService()), THREE, detail));
      expect(shown(today)).toEqual(['A', 'E']);
      vi.setSystemTime(NOW);
      world('bh', phases);
      expect(shown(await finish(() => summary('bh', new NationalCapService(), THREE, detail)))).toEqual(['A', 'E']);
    }
  );

  it.each([
    { detail: 'standard', others: 9 }, { detail: 'standard', others: 10 }, { detail: 'full', others: 24 }, { detail: 'full', others: 25 }
  ])('a warning after $others others has its description at $detail', async ({ detail, others }) => {
    const before = Array.from({ length: others }, (_, nth): Doc => ({ id: `F${nth}` }));
    world('bh', [[0, 'down', [B]], [15_000, [...before, A], 'down'], [40_000, [A, { id: 'Z', isDown: true }], [B]]]);
    const text = await finish(() => summary('bh', new NationalCapService(), THREE, detail));
    for (const id of ['A', 'B']) expect(entryOf(text, id)).toContain(`DESC-${id}`);
  });

  it.each(['standard', 'full'])('a warning with an entry of its own does not become a translation under another one (%s)', async detail => {
    // BB and Aa have the same times, so the second try prints Aa as the translation of BB
    world('tc', [
      [0, 'down', 'down', [B]], [15_000, [{ id: 'BB' }], [{ id: 'Aa' }], 'down'],
      [40_000, [{ id: 'Z', isDown: true }], [{ id: 'Aa' }], [B]]
    ]);
    const text = await finish(() => summary('tc', new NationalCapService(), THREE, detail));
    for (const id of ['Aa', 'B']) expect(entryOf(text, id)).toContain(`DESC-${id}`);
  });

  it('two copies of one message with different areas: neither area is only counted', async () => {
    const north: Doc = { id: 'X1', sameAs: 'X', states: 'en', area: 'North' };
    const south: Doc = { ...north, id: 'X2', area: 'South' };
    world('tc', [
      [0, 'down', 'down', [{ ...B, severity: 'Severe' }]], [15_000, [...severe(9), north], [south], 'down'],
      [40_000, [north, { id: 'Z', isDown: true }], [south], [{ ...B, severity: 'Severe' }]]
    ]);
    const text = await finish(() => summary('tc', new NationalCapService(), THREE));
    for (const area of ['North', 'South']) expect(text).toContain(area);
  });

  it('within the limit, the answer with more warnings is shown', async () => {
    world('bh', [[0, 'down', [A]], [15_000, [...severe(9), E], 'down'], [40_000, [E, { id: 'G', isDown: true }], [A]]]);
    expect(shown(await finish(() => summary('bh', new NationalCapService(), THREE)))).toHaveLength(11);
  });
});

describe('nothing is kept beyond the call', () => {
  it('a second summary and get_alerts after it show nothing of the earlier list', async () => {
    const service = new NationalCapService();
    world('bh', REPRO);
    expect(shown(await finish(() => summary('bh', service)))).toEqual(['A', 'E']);
    const after = await finish(() => summary('bh', service));
    expect(shown(after)).toEqual(['E']);
    expect(after).not.toContain('shortly before');
    expect(shown(await finish(() => alerts('bh', service)))).toEqual(['E']);
  });

  it('get_alerts that joins the reads of the second try does not get it either', async () => {
    const service = new NationalCapService();
    const { askedAt } = world('bh', REPRO, 1_000);
    const [text, alone] = await finish(() => Promise.all([
      summary('bh', service),
      new Promise(resolve => setTimeout(resolve, 10_500)).then(() => alerts('bh', service))
    ]));
    expect(shown(text)).toEqual(['A', 'E']);
    expect(shown(alone)).toEqual(['E']);
    expect(alone).not.toContain('shortly before');
    expect(askedAt()).toEqual([[0, 10_000], [0, 10_000]]);
  });

  it('a country with one feed is asked with one argument, at each try', async () => {
    const service = new NationalCapService();
    const getWarnings = vi.spyOn(service, 'getWarnings');
    world('bw', [[0, 'down'], [5_000, [E]]]);
    expect(shown(await finish(() => summary('bw', service)))).toEqual(['E']);
    expect(getWarnings.mock.calls).toEqual([['bw'], ['bw']]);
  });
});

describe('random calls, beside the same calls without the earlier lists', () => {
  /** A generator with a fixed seed. */
  const randomOf = (seed: number) => (): number => (seed = (seed * 1_664_525 + 1_013_904_223) >>> 0) / 2 ** 32;

  it.each([{ country: 'bh', atLeast: 10 }, { country: 'tc', atLeast: 40 }])(
    '$country: no live warning less, no new ✅, and the same requests',
    async ({ country, atLeast }) => {
      const random = randomOf(country.charCodeAt(0));
      const languages = [NATIONAL_CAP_FEEDS[country].preferLanguage, ...(NATIONAL_CAP_FEEDS[country].languageFeeds ?? []).map(({ language }) => language)];
      let withEarlier = 0;
      for (let call = 0; call < 400; call++) {
        let nextId = 0;
        const lists: Doc[][] = languages.map(() => []);
        /** The warnings that their own feed neither removed nor cancelled. */
        const standing = (docs: Doc[]): Doc[] => docs.filter(({ id, cancels }) => !cancels && !docs.some(other => other.cancels === id));
        const standingFrom: Array<[fromMs: number, docs: Doc[]]> = [];
        const { detail, limit } = random() < 0.5 ? { detail: 'standard', limit: 10 } : { detail: 'full', limit: 25 };
        const phases = [0, 15_000, 40_000].map((fromMs, nth): Phase => {
          // Two warnings with the same times in two editions: one can be printed as the translation of the other
          if (random() < 0.3) {
            const first = Math.floor(random() * languages.length);
            const pair = nextId++;
            [`W${pair}BB`, `W${pair}Aa`].forEach((id, second) => lists[(first + second) % languages.length].push({ id }));
          }
          const given = lists.map((docs, edition): Edition => {
            const live = standing(docs);
            if (live.length > 0 && random() < 0.12) {
              const { id } = live[Math.floor(random() * live.length)];
              lists[edition] = random() < 0.5 ? docs.filter(doc => doc.id !== id) : [...docs, { id: `C${nextId++}`, cancels: id }];
            }
            // Now and then a list that comes near the display limit or goes over it
            const others = random() < 0.06 ? limit - 3 + Math.floor(random() * 6) : 0;
            lists[edition] = [...lists[edition], ...Array.from({ length: others }, () => ({ id: `F${nextId++}` }))];
            if (random() < (nth > 0 ? 0.3 : 0.6)) {
              lists[edition] = [...lists[edition], {
                id: `W${nextId++}`,
                ...(random() < 0.15 && { endsMs: 20_000 }),
                ...(random() < 0.15 && { states: languages[Math.floor(random() * languages.length)] })
              }];
            }
            return random() < 0.4 ? 'down' : lists[edition].map(doc => ({ ...doc, isDown: random() < 0.07 }));
          });
          standingFrom.push([fromMs, lists.flatMap(standing)]);
          return [fromMs, ...given];
        });
        const times = random() < 0.5 ? THREE : { current: 10_000, forecast: 10_000 };
        const run = async (wrap: (service: NationalCapService) => NationalCapService) => {
          vi.setSystemTime(NOW);
          const { requests } = world(country, phases);
          return { text: await finish(() => summary(country, wrap(new NationalCapService()), times, detail)), requests };
        };
        const today = await run(withoutLists);
        const kept = await run(service => service);
        expect(kept.requests).toEqual(today.requests);
        if (!today.text.includes('✅')) expect(kept.text).not.toContain('✅');
        if (kept.text.includes(BLOCK)) withEarlier += 1;
        const lastTryMs = Math.max(...kept.requests.map(({ atMs }) => atMs));
        const [, inForce] = lastFrom(standingFrom, lastTryMs);
        const live = inForce.filter(({ endsMs = Infinity }) => endsMs > lastTryMs).map(({ id }) => id);
        // An entry of its own, with its description, stays one; a translation stays at least that
        const lost = shown(today.text).filter(id => live.includes(id) &&
          (entryOf(today.text, id) ? !entryOf(kept.text, id).includes(`DESC-${id}`) : !shown(kept.text).includes(id)));
        expect({ call, lost }).toEqual({ call, lost: [] });
      }
      expect(withEarlier).toBeGreaterThanOrEqual(atLeast);
    },
    30_000
  );
});
