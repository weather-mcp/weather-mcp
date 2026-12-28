/**
 * A language edition of a national CAP feed that was read and then fails in the same call: `getWarnings` with an
 * `EarlierLists` gives what is still in force of the earlier list in `earlierRead`, apart from the new read.
 *
 * Through the real NationalCapService behind the axios seam. The feed map is the test's own, keyed `tc`, and the cache
 * is off unless a row says otherwise. Every document is synthetic. axios is mocked down to `default.create`, so in the
 * budget row only `capBudgetSpent` can answer a caller at the end of its budget.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args) as Promise<unknown>,
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { CacheConfig } from '../../src/config/cache.js';
import { NATIONAL_CAP_FEEDS, NationalCapService, type EarlierLists } from '../../src/services/nationalCap.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed, NationalCapResult } from '../../src/types/cap.js';

const BUCKET = 'https://cap-sources.s3.amazonaws.com';
const SENDER = 'forecaster@example.invalid';
const PUBLISHER = 'Test Alerts service';
const START = Date.parse('2026-12-04T15:00:00Z');
const SENT = '2026-12-04T14:00:00+00:00';
const IN_FORCE = '2026-12-06T00:00:00+00:00';
const IN_TEN_SECONDS = '2026-12-04T15:00:10+00:00';

type Lang = 'en' | 'ht' | 'es';
const LANGS: Lang[] = ['en', 'ht', 'es'];
const NAMES: Record<Lang, string> = { en: 'English', ht: 'Haitian Creole', es: 'Spanish' };
const folder = (lang: Lang): string => `/tc-gov-${lang}/`;
const indexUrl = (lang: Lang): string => `${BUCKET}${folder(lang)}rss.xml`;
const docUrl = (lang: Lang, id: string): string => `${BUCKET}${folder(lang)}${id}.xml`;

const SINGLE: NationalCapFeed = {
  name: 'Testland',
  indexUrl: indexUrl('en'),
  indexKind: 'rss',
  polygonSource: 'none',
  preferLanguage: 'en',
  publisher: PUBLISHER,
  attribution: 'Test Alerts',
  allowedHosts: ['cap-sources.s3.amazonaws.com'],
  allowedPathPrefixes: [folder('en')],
  strictIndexShape: true,
  checkQuietLinkPath: true
};
const MULTI: NationalCapFeed = {
  ...SINGLE,
  languageName: NAMES.en,
  languageFeeds: (['ht', 'es'] as const).map(lang => ({
    language: lang, languageName: NAMES[lang], indexUrl: indexUrl(lang), allowedPathPrefixes: [folder(lang)]
  }))
};

interface Doc {
  id: string;
  msgType?: string;
  expires?: string;
  /** The identifier of the message that this one names. */
  names?: string;
}

const capDoc = (lang: Lang, { id, msgType = 'Alert', expires = IN_FORCE, names }: Doc): string =>
  `<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${id}</identifier>` +
  `<sender>${SENDER}</sender><sent>${SENT}</sent><status>Actual</status><msgType>${msgType}</msgType><scope>Public</scope>` +
  (names ? `<references>${SENDER},${names},${SENT}</references>` : '') +
  `<info><language>${lang}</language><category>Met</category><event>event ${lang}</event><urgency>Expected</urgency>` +
  `<severity>Moderate</severity><certainty>Likely</certainty><expires>${expires}</expires><headline>${id} in ${lang}</headline>` +
  '<area><areaDesc>Testland</areaDesc></area></info></alert>';

const index = (lang: Lang, ids: string[], linkFolder = folder(lang)): string =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Latest alerts</title><link>${BUCKET}${linkFolder}rss.xml</link>` +
  '<description>d</description>' +
  ids.map(id => `<item><title>${id}</title><guid isPermaLink="false">${id}</guid><link>${docUrl(lang, id)}</link></item>`).join('') +
  '</channel></rss>';

type Reply = () => Promise<{ data: string; status: number }>;
const ok = (data: string): Reply => () => Promise.resolve({ data, status: 200 });
const refused: Reply = () => Promise.reject({ response: { status: 404 } });
const never: Reply = () => new Promise(() => undefined);

let replies: Map<string, Reply>;
let nowMs: number;

function serve(lang: Lang, docs: Doc[]): void {
  replies.set(indexUrl(lang), ok(index(lang, docs.map(({ id }) => id))));
  for (const doc of docs) replies.set(docUrl(lang, doc.id), ok(capDoc(lang, doc)));
}
const fail = (lang: Lang, reply: Reply = refused): void => void replies.set(indexUrl(lang), reply);

const build = (feed: NationalCapFeed = MULTI, now = (): Date => new Date(nowMs)): NationalCapService =>
  new NationalCapService({ feeds: { tc: feed }, now, backoffJitter: () => 0.5 });

/** What `earlierRead` holds, as [language, headlines]. */
const earlierOf = ({ earlierRead }: NationalCapResult): unknown =>
  earlierRead?.map(({ language, warnings }) => [language, warnings.map(({ headline }) => headline)]);

const setCache = (enabled: boolean): void => void ((CacheConfig as { enabled: boolean }).enabled = enabled);
const cacheAtStart = CacheConfig.enabled;

beforeEach(() => {
  setCache(false);
  nowMs = START;
  replies = new Map();
  for (const lang of LANGS) serve(lang, []);
  mockGet.mockReset();
  mockGet.mockImplementation((url: string) => (replies.get(url) ?? (() => Promise.reject(new Error('unexpected url'))))());
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  setCache(cacheAtStart);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('an edition that was read and then fails', () => {
  it('gives its warning in earlierRead alone, and the rest is the answer without a map', async () => {
    const service = build();
    const lists: EarlierLists = new Map();
    serve('ht', [{ id: 'old' }]);
    expect(await service.getWarnings('tc', lists)).not.toHaveProperty('earlierRead');

    serve('en', [{ id: 'new' }]);
    fail('ht');
    const { earlierRead, ...rest } = await service.getWarnings('tc', lists);
    expect(earlierRead).toEqual([{
      language: 'Haitian Creole',
      warnings: [expect.objectContaining({ headline: 'old in ht', editionLanguage: 'Haitian Creole', sourceEdition: 'Haitian Creole' })]
    }]);
    const without = await service.getWarnings('tc');
    expect(without).not.toHaveProperty('earlierRead');
    expect(rest).toEqual(without);
    expect(rest.warnings.map(({ headline }) => headline)).toEqual(['new in en']);
    expect(rest.unreadLanguages).toEqual(['Haitian Creole']);
  });

  it('gives no key when the warning has ended by then', async () => {
    const service = build();
    const lists: EarlierLists = new Map();
    serve('ht', [{ id: 'old', expires: IN_TEN_SECONDS }]);
    await service.getWarnings('tc', lists);
    fail('ht');
    expect(earlierOf(await service.getWarnings('tc', lists))).toEqual([['Haitian Creole', ['old in ht']]]);
    nowMs += 10_000;
    const later = await service.getWarnings('tc', lists);
    expect(later).not.toHaveProperty('earlierRead');
    expect(later).toEqual(await service.getWarnings('tc'));
  });

  it('gives a warning back whose Update ended in between: the kept list is the unfiltered one', async () => {
    const service = build();
    const lists: EarlierLists = new Map();
    serve('ht', [{ id: 'first' }, { id: 'update', msgType: 'Update', names: 'first', expires: IN_TEN_SECONDS }]);
    const read = await service.getWarnings('tc', lists);
    expect(read.warnings.map(({ headline }) => headline)).toEqual(['update in ht']);
    fail('ht');
    nowMs += 10_000;
    expect(earlierOf(await service.getWarnings('tc', lists))).toEqual([['Haitian Creole', ['first in ht']]]);
  });

  it('keeps to a Cancel inside the earlier list, and not to one of another language', async () => {
    const service = build();
    const lists: EarlierLists = new Map();
    serve('ht', [{ id: 'gone' }, { id: 'c1', msgType: 'Cancel', names: 'gone' }, { id: 'stays' }]);
    await service.getWarnings('tc', lists);
    fail('ht');
    serve('en', [{ id: 'c2', msgType: 'Cancel', names: 'stays' }]);
    expect(earlierOf(await service.getWarnings('tc', lists))).toEqual([['Haitian Creole', ['stays in ht']]]);
  });

  it('goes by the last read: a warning that it no longer had is not brought back', async () => {
    const service = build();
    const lists: EarlierLists = new Map();
    serve('ht', [{ id: 'old' }]);
    await service.getWarnings('tc', lists);
    serve('ht', []);
    expect(await service.getWarnings('tc', lists)).not.toHaveProperty('earlierRead');
    fail('ht');
    expect(await service.getWarnings('tc', lists)).not.toHaveProperty('earlierRead');
  });

  it.each<[string, Reply]>([
    ['is refused', refused],
    ['timed out', () => Promise.reject({ code: 'ECONNABORTED' })],
    ['has an unexpected shape', ok('<html><body>maintenance</body></html>')],
    ['is empty in an envelope that is not quiet', ok(index('ht', [], folder('en')))]
  ])('counts as failed when its index %s', async (_label, reply) => {
    const service = build();
    const lists: EarlierLists = new Map();
    serve('ht', [{ id: 'old' }]);
    await service.getWarnings('tc', lists);
    fail('ht', reply);
    const result = await service.getWarnings('tc', lists);
    expect(result.unreadLanguages).toEqual(['Haitian Creole']);
    expect(earlierOf(result)).toEqual([['Haitian Creole', ['old in ht']]]);
  });

  it('gives two editions in edition order, each with its own warnings', async () => {
    const service = build();
    const lists: EarlierLists = new Map();
    for (const lang of LANGS) serve(lang, [{ id: 'a' }]);
    await service.getWarnings('tc', lists);
    fail('es');
    fail('en');
    expect(earlierOf(await service.getWarnings('tc', lists))).toEqual([['English', ['a in en']], ['Spanish', ['a in es']]]);
  });

  it('every edition fails: the error of the main feed, and the map stays as it was', async () => {
    const service = build();
    const lists: EarlierLists = new Map();
    serve('ht', [{ id: 'old' }]);
    await service.getWarnings('tc', lists);
    const before = new Map(lists);
    fail('en');
    fail('ht', () => Promise.reject({ code: 'ENOTFOUND' }));
    fail('es', () => Promise.reject({ response: { status: 403 } }));
    await expect(service.getWarnings('tc', lists)).rejects.toThrow(`${PUBLISHER} alert feed returned status 404`);
    expect([...lists]).toEqual([...before]);
    fail('ht');
    serve('en', []);
    expect(earlierOf(await service.getWarnings('tc', lists))).toEqual([['Haitian Creole', ['old in ht']]]);
  });
});

describe('a caller whose tool budget ends first', () => {
  it('before the index: the earlier list. With a document still open: read, and that partial list is the one kept', async () => {
    const service = build(MULTI, () => new Date());
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const lists: EarlierLists = new Map();
    serve('ht', [{ id: 'a' }, { id: 'b' }]);
    await service.getWarnings('tc', lists);

    /** Read with 25 s left, less than the 40 s of a refresh, then let that refresh end. */
    const readAtBudget = async (): Promise<NationalCapResult> => {
      const answer = runWithToolBudget(25_000, () => service.getWarnings('tc', lists), { now: () => Date.now() });
      await vi.advanceTimersByTimeAsync(25_000);
      const result = await answer;
      await vi.advanceTimersByTimeAsync(20_000);
      return result;
    };
    const goodIndex = replies.get(indexUrl('ht')) as Reply;
    fail('ht', never);
    expect(earlierOf(await readAtBudget())).toEqual([['Haitian Creole', ['a in ht', 'b in ht']]]);

    replies.set(indexUrl('ht'), goodIndex);
    replies.set(docUrl('ht', 'b'), never);
    const partial = await readAtBudget();
    expect(partial).not.toHaveProperty('earlierRead');
    expect(partial).toMatchObject({ unavailableCount: 1, documentOutcomes: { loaded: 1, unsettled: 1 } });

    fail('ht');
    expect(earlierOf(await service.getWarnings('tc', lists))).toEqual([['Haitian Creole', ['a in ht']]]);
  });
});

describe('who gets the lists', () => {
  it('callers that share one refresh: each fills its own map, and one without a map gets no field', async () => {
    const service = build();
    const [first, second]: EarlierLists[] = [new Map(), new Map()];
    const all = (): Promise<NationalCapResult[]> =>
      Promise.all([service.getWarnings('tc', first), service.getWarnings('tc', second), service.getWarnings('tc')]);
    serve('ht', [{ id: 'old' }]);
    await all();
    expect(mockGet).toHaveBeenCalledTimes(4);
    expect([...first.keys()]).toEqual(['tc', 'tc/ht', 'tc/es']);
    expect([...second.keys()]).toEqual(['tc', 'tc/ht', 'tc/es']);
    fail('ht');
    expect((await all()).map(earlierOf)).toEqual([[['Haitian Creole', ['old in ht']]], [['Haitian Creole', ['old in ht']]], undefined]);
  });

  it('a feed read in one language leaves the map empty', async () => {
    const service = build(SINGLE);
    const lists: EarlierLists = new Map();
    serve('en', [{ id: 'old' }]);
    expect(await service.getWarnings('tc', lists)).toEqual(await service.getWarnings('tc'));
    expect(lists.size).toBe(0);
    fail('en');
    await expect(service.getWarnings('tc', lists)).rejects.toThrow('status 404');
  });

  it('cache on: a kept list that ends is still in the map, and nothing of it is in the cache', async () => {
    setCache(true);
    const service = build(MULTI, () => new Date());
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    const { cache } = service as unknown as { cache: { get(key: string): unknown } };
    const cachedKeys = (): string[] => Object.keys(cache.get('nationalcap:list:tc/ht') as object).sort();
    serve('ht', [{ id: 'old' }]);
    await service.getWarnings('tc');
    const before = cachedKeys();
    const lists: EarlierLists = new Map();
    vi.setSystemTime(START + 299_000);
    await service.getWarnings('tc', lists);
    expect(cachedKeys()).toEqual(before);
    expect(JSON.stringify(cache.get('nationalcap:list:tc/ht'))).not.toMatch(/earlierRead|editionLanguage|sourceEdition/);

    vi.setSystemTime(START + 301_000);
    fail('ht');
    expect(earlierOf(await service.getWarnings('tc', lists))).toEqual([['Haitian Creole', ['old in ht']]]);
    expect(cache.get('nationalcap:list:tc/ht')).toBeUndefined();
    expect(await service.getWarnings('tc')).not.toHaveProperty('earlierRead');
  });
});

it('every shipped feed with language editions is matched at country level, so the earlier block needs no test of the point', () => {
  const feeds = Object.entries(NATIONAL_CAP_FEEDS).filter(([, feed]) => feed.languageFeeds?.length);
  expect(feeds.map(([code]) => code).sort()).toEqual(['bh', 'cm', 'eg', 'qa', 'tc', 'tz']);
  for (const [, feed] of feeds) expect(feed.polygonSource).toBe('none');
});
