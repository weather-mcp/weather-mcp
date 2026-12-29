/**
 * `withKeptDocuments`: an answer of the national CAP service, completed with the documents that an earlier read of the
 * same caller had and this one could not read.
 *
 * The real service over a stubbed transport on one fake clock, with the cache off. The feeds are the test's own, so no
 * row depends on a shipped entry. Every document is synthetic.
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
import {
  NationalCapService, withKeptDocuments, type EarlierLists, type KeptDocuments
} from '../../src/services/nationalCap.js';
import type { NationalCapFeed, NationalCapResult } from '../../src/types/cap.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const NOW = Date.parse('2026-12-28T12:00:00Z');
const HOST = 'https://feed.example.org';
const SENDER = 'x@example.invalid';
const SENT = '2026-12-28T06:00:00+00:00';
const DATED = 'Mon, 28 Dec 2026 06:00:00 GMT';

const ONE: NationalCapFeed = {
  name: 'Testland', indexUrl: `${HOST}/main/rss.xml`, indexKind: 'rss', polygonSource: 'inline', preferLanguage: 'en',
  publisher: 'Test service', attribution: 'Test service', allowedHosts: ['feed.example.org'], allowedPathPrefixes: ['/main/']
};
const FEEDS: Record<string, NationalCapFeed> = {
  one: ONE,
  strict: { ...ONE, strictIndexShape: true },
  linked: { ...ONE, polygonSource: 'linked-parameter' },
  limited: { ...ONE, documentRefusalPauseMinutes: 5, documentFetchConcurrency: 1 },
  two: {
    ...ONE, languageName: 'English',
    languageFeeds: [{ language: 'ar', languageName: 'Arabic', indexUrl: `${HOST}/arabic/rss.xml`, allowedPathPrefixes: ['/arabic/'] }]
  }
};

interface Doc {
  id: string;
  /** Its identifier in the document, when that is not `id`. */
  message?: string;
  area?: string;
  endsMs?: number;
  /** The message that this one cancels or updates. */
  ends?: string;
  msgType?: string;
  status?: string;
  polygonUrl?: string;
  /** The index date and the link, when they are not the usual ones. */
  date?: string;
  link?: string;
}
type Reply = () => Promise<{ data: string; status: number }>;

const ok = (data: string): Reply => () => Promise.resolve({ data, status: 200 });
const refused = (status: number): Reply => () => Promise.reject({ response: { status } });
const lost = (code: string): Reply => () => Promise.reject({ code, message: code });

const capOf = ({ id, message = id, area = 'Land', endsMs = 86_400_000, ends, msgType = ends ? 'Cancel' : 'Alert', status = 'Actual', polygonUrl }: Doc): string =>
  `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${message}</identifier><sender>${SENDER}</sender>` +
  `<sent>${ends ? '2026-12-28T07:00:00+00:00' : SENT}</sent><status>${status}</status><msgType>${msgType}</msgType><scope>Public</scope>` +
  (ends ? `<references>${SENDER},${ends},${SENT}</references>` : '') +
  `<info><language>en</language><category>Met</category><event>Wind</event><urgency>Expected</urgency><severity>Moderate</severity>` +
  `<certainty>Likely</certainty><expires>${new Date(NOW + endsMs).toISOString()}</expires><headline>HL-${message}</headline>` +
  (polygonUrl ? `<parameter><valueName>Polygon URL</valueName><value>${polygonUrl}</value></parameter>` : '') +
  `<area><areaDesc>${area}</areaDesc></area></info></alert>`;

let replies: Map<string, Reply>;
const linkOf = (doc: Doc, folder: string): string => doc.link ?? `${HOST}/${folder}/${doc.id}.xml`;

/** Serve one index and its documents. `down` has the reply for each document that cannot be read. */
function serve(docs: Doc[], down: Record<string, Reply> = {}, folder = 'main', channel = `<title>t</title><link>${HOST}/main/</link>`): void {
  const items = docs.map(doc =>
    `<item><guid isPermaLink="false">${doc.id}</guid><pubDate>${doc.date ?? DATED}</pubDate><link>${linkOf(doc, folder)}</link></item>`);
  replies.set(`${HOST}/${folder}/rss.xml`, ok(`<rss version="2.0"><channel>${channel}${items.join('')}</channel></rss>`));
  for (const doc of docs) replies.set(linkOf(doc, folder), down[doc.id] ?? ok(capOf(doc)));
}

/** Run on the fake clock until it has ended. */
async function finish<T>(running: Promise<T>): Promise<T> {
  let isOver = false;
  const watched = running.finally(() => { isOver = true; });
  watched.catch(() => undefined);
  while (!isOver) await vi.advanceTimersByTimeAsync(500);
  return watched;
}

const build = (): NationalCapService => new NationalCapService({ feeds: FEEDS, backoffJitter: () => 0.5 });
const ids = (result?: NationalCapResult): string[] | undefined => result?.warnings.map(({ identifier }) => identifier);

/** Reads of one caller, one after the other, each with the documents of the ones before. */
function caller(service = build(), documents: KeptDocuments = new Map(), lists: EarlierLists = new Map()) {
  return {
    documents,
    read: async (country = 'one'): Promise<NationalCapResult> => {
      const plain = await finish(FEEDS[country].languageFeeds ? service.getWarnings(country, lists) : service.getWarnings(country));
      const before = structuredClone(plain);
      const result = withKeptDocuments(plain, documents);
      // What the caller gets without it never changes
      expect(plain).toEqual(before);
      expect(result).toMatchObject(before);
      return result;
    }
  };
}

const A: Doc = { id: 'A' };
const B: Doc = { id: 'B' };
const C: Doc = { id: 'C' };
const cacheAtStart = CacheConfig.enabled;

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = false;
  replies = new Map();
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  mockGet.mockReset();
  mockGet.mockImplementation((url: string) => (replies.get(url) ?? refused(404))());
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = cacheAtStart;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a document that was read before and fails now', () => {
  it.each<[string, Reply]>([
    ['no connection', lost('ENOTFOUND')],
    ['a timeout', lost('ECONNABORTED')],
    ['503', refused(503)],
    ['404', refused(404)],
    ['a body with no alert', ok('<html></html>')]
  ])('%s: it is there at its own place, and is no longer counted', async (_name, failure) => {
    const { read } = caller();
    serve([B, A, C]);
    expect(await read()).not.toHaveProperty('withKept');
    serve([B, A, C], { A: failure });
    const result = await read();
    expect(ids(result)).toEqual(['B', 'C']);
    expect(result.unavailableCount).toBe(1);
    expect(ids(result.withKept)).toEqual(['B', 'A', 'C']);
    expect(result.withKept).toMatchObject({ unavailableCount: 0, documentOutcomes: { loaded: 3 } });
    expect(result.keptCount).toBe(1);
    expect(result.withKept).not.toHaveProperty('withKept');
  });

  it('not started before the time limit of the refresh', async () => {
    const { read } = caller();
    const slow: Doc[] = Array.from({ length: 6 }, (_, nth) => ({ id: `S${nth}` }));
    serve([...slow, A]);
    await read();
    serve([...slow, A], Object.fromEntries(slow.map(({ id }) => [id, () => new Promise<never>(() => undefined)])));
    const result = await read();
    expect(result.documentOutcomes?.unsettled).toBe(7);
    expect(mockGet.mock.calls.filter(([url]) => url === `${HOST}/main/A.xml`)).toHaveLength(1);
    expect(ids(result.withKept)).toEqual([...slow.map(({ id }) => id), 'A']);
    expect(result.withKept?.unavailableCount).toBe(0);
    expect(result.keptCount).toBe(7);
  });

  it('another document that was never read still counts', async () => {
    const { read } = caller();
    serve([A, B], { B: refused(503) });
    await read();
    serve([A, B], { A: refused(503), B: refused(503) });
    const { withKept } = await read();
    expect(ids(withKept)).toEqual(['A']);
    expect(withKept?.unavailableCount).toBe(1);
  });

  it.each<[string, Doc]>([
    ['a Cancel', { id: 'X', ends: 'A' }],
    ['an Update', { id: 'X', ends: 'A', msgType: 'Update' }]
  ])('%s of it in this read ends it', async (_name, ending) => {
    const { read } = caller();
    serve([A, B]);
    await read();
    serve([A, B, ending], { A: refused(404) });
    const { withKept } = await read();
    expect(ids(withKept)).toEqual(ending.msgType ? ['B', 'X'] : ['B']);
  });

  it('it is not there once it has ended', async () => {
    const { read } = caller();
    serve([{ ...A, endsMs: 5_000 }, B]);
    await read();
    vi.setSystemTime(NOW + 10_000);
    serve([{ ...A, endsMs: 5_000 }, B], { A: refused(404) });
    const result = await read();
    expect(result.keptCount).toBe(1);
    expect(ids(result.withKept)).toEqual(['B']);
  });

  it.each<[string, Doc]>([
    ['another index date', { ...A, date: 'Mon, 28 Dec 2026 09:00:00 GMT' }],
    ['another link', { ...A, link: `${HOST}/main/new.xml` }],
    ['another identifier', { id: 'A2', link: `${HOST}/main/A.xml` }]
  ])('%s is another document', async (_name, changed) => {
    const service = build();
    const documents: KeptDocuments = new Map();
    serve([A, B]);
    withKeptDocuments(await finish(service.getWarnings('one')), documents);
    serve([changed, B], { [changed.id]: refused(404) });
    const plain = await finish(service.getWarnings('one'));
    expect(plain.unavailableCount).toBe(1);
    expect(withKeptDocuments(plain, documents)).toBe(plain);
  });

  it('two copies of one message are one warning with the areas of both', async () => {
    const copies: Doc[] = [{ id: 'A', message: 'M', area: 'North' }, { id: 'B', message: 'M', area: 'South' }];
    const { read } = caller();
    serve(copies);
    await read();
    serve(copies, { A: refused(404) });
    const result = await read();
    expect(result.warnings.map(({ areaDesc }) => areaDesc)).toEqual([['South']]);
    expect(result.withKept?.warnings.map(({ areaDesc }) => areaDesc)).toEqual([['North', 'South']]);
  });

  it('one with an unreadable status is not kept, as the document cache does not keep it', async () => {
    const { read, documents } = caller();
    serve([{ ...A, status: 'Odd' }, B]);
    await read();
    expect(documents.size).toBe(1);
    serve([{ ...A, status: 'Odd' }, B], { A: refused(404) });
    expect(await read()).not.toHaveProperty('withKept');
  });
});

describe('the counts of the completed read', () => {
  const LIMITED = refused(429);
  it.each<{ name: string; docs: Doc[]; down: Record<string, Reply>; limited: number; left?: number; unread: number }>([
    // B is asked first and refused by the limit, then A gets no request in the pause
    { name: 'both kept back, one completed', docs: [B, A], down: { B: LIMITED }, limited: 2, left: 1, unread: 1 },
    { name: 'the one kept back is completed', docs: [C, A], down: { C: refused(404), A: LIMITED }, limited: 1, left: undefined, unread: 1 },
    { name: 'the one refused is completed', docs: [A, B], down: { A: refused(404), B: LIMITED }, limited: 1, left: 1, unread: 1 }
  ])('$name', async ({ docs, down, limited, left, unread }) => {
    const { read } = caller();
    // Only A is read before; the other one is not listed yet
    serve([A]);
    await read('limited');
    serve(docs, down);
    const result = await read('limited');
    expect(result.limitedCount).toBe(limited);
    expect(ids(result.withKept)).toEqual(['A']);
    expect(result.withKept?.limitedCount).toBe(left);
    expect(result.withKept?.unavailableCount).toBe(unread);
  });

  it('a linked area that never loaded: the kept warning is marked, and counted among those', async () => {
    const linked: Doc = { ...A, polygonUrl: `${HOST}/main/poly.xml` };
    const { read } = caller();
    // Cancelled at the first read, so the refresh does not ask for its area there
    serve([linked, { id: 'X', ends: 'A' }]);
    expect(ids(await read('linked'))).toEqual([]);
    serve([linked, B], { A: refused(404) });
    const { withKept } = await read('linked');
    expect(withKept?.warnings.map(({ identifier, polygonUnavailable }) => [identifier, polygonUnavailable === true])).toEqual([['A', true], ['B', false]]);
    expect(withKept?.polygonUnavailableCount).toBe(1);
  });

  it('a view that would be refused is not given', async () => {
    const { read } = caller();
    const over: Doc = { ...A, endsMs: -1_000 };
    serve([over], {}, 'main', '');
    await expect(read('strict')).rejects.toThrow('unexpected shape');
    // A quiet index gives the document to the caller, and the next one is not quiet
    serve([over]);
    expect(ids(await read('strict'))).toEqual([]);
    serve([over], { A: refused(404) }, 'main', '');
    const result = await read('strict');
    expect(result.unavailableCount).toBe(1);
    expect(result).not.toHaveProperty('withKept');
  });
});

describe('a feed in two languages', () => {
  it('one edition is completed, and later its whole feed fails: its earlier warnings are the completed ones', async () => {
    const { read } = caller();
    serve([]);
    serve([A, B], { B: refused(404) }, 'arabic');
    await read('two');
    serve([A, B], { A: refused(404) }, 'arabic');
    const second = await read('two');
    expect([ids(second), ids(second.withKept), second.keptCount, second.withKept?.unavailableCount]).toEqual([['B'], ['A', 'B'], 1, 0]);
    expect(second.withKept?.warnings.map(({ sourceEdition }) => sourceEdition)).toEqual(['Arabic', 'Arabic']);

    replies.set(`${HOST}/arabic/rss.xml`, refused(404));
    const third = await read('two');
    const earlier = (result?: NationalCapResult): unknown =>
      result?.earlierRead?.map(({ language, warnings }) => [language, warnings.map(({ identifier }) => identifier)]);
    expect(earlier(third)).toEqual([['Arabic', ['B']]]);
    expect(earlier(third.withKept)).toEqual([['Arabic', ['A', 'B']]]);
    expect(third.withKept?.unreadLanguages).toEqual(['Arabic']);
    expect(third.keptCount).toBe(1);
  });

  it('a document of one edition does not stand for one of the other', async () => {
    const shared: Doc = { ...A, link: `${HOST}/shared/A.xml` };
    FEEDS.shared = {
      ...FEEDS.two, allowedPathPrefixes: ['/main/', '/shared/'],
      languageFeeds: FEEDS.two.languageFeeds?.map(edition => ({ ...edition, allowedPathPrefixes: ['/arabic/', '/shared/'] }))
    };
    const { read } = caller();
    serve([shared]);
    serve([], {}, 'arabic');
    await read('shared');
    serve([]);
    serve([shared], { A: refused(404) }, 'arabic');
    const result = await read('shared');
    expect(result.unavailableCount).toBe(1);
    expect(result).not.toHaveProperty('withKept');
  });

  it('an edition whose completed view would be refused keeps its count, and the other one is completed', async () => {
    FEEDS.strictTwo = { ...FEEDS.two, strictIndexShape: true };
    const { read } = caller();
    const over: Doc = { id: 'O', endsMs: -1_000 };
    serve([over]);
    serve([A, B], {}, 'arabic', `<title>t</title><link>${HOST}/arabic/</link>`);
    await read('strictTwo');
    serve([over], { O: refused(404) }, 'main', '');
    serve([A, B], { A: refused(404) }, 'arabic', `<title>t</title><link>${HOST}/arabic/</link>`);
    const result = await read('strictTwo');
    expect(result.unavailableCount).toBe(2);
    expect(result.keptCount).toBe(1);
    expect(ids(result.withKept)).toEqual(['A', 'B']);
    expect(result.withKept?.unavailableCount).toBe(1);
  });
});

describe('what one caller keeps', () => {
  it('two callers of one refresh do not see each other', async () => {
    const service = build();
    const [first, second] = [caller(service), caller(service)];
    serve([A, B]);
    await first.read();
    serve([A, B], { A: refused(404) });
    const before = mockGet.mock.calls.length;
    const [one, two] = await Promise.all([first.read(), second.read()]);
    // The index and two documents: they joined
    expect(mockGet.mock.calls.length - before).toBe(3);
    expect(ids(one.withKept)).toEqual(['A', 'B']);
    expect(two).not.toHaveProperty('withKept');
    expect([...second.documents.values()].map(({ identifier }) => identifier)).toEqual(['B']);
  });

  it('a refresh that still reads areas does not change what a caller keeps', async () => {
    const linked: Doc = { ...A, polygonUrl: `${HOST}/main/poly.xml` };
    const service = build();
    serve([linked]);
    replies.set(`${HOST}/main/poly.xml`, () => new Promise(resolve => {
      setTimeout(() => resolve({ data: '<alert><identifier>p</identifier><polygon>1,1 1,2 2,2 1,1</polygon></alert>', status: 200 }), 10_000);
    }));
    const documents: KeptDocuments = new Map();
    const whole = finish(service.getWarnings('linked'));
    const early = await runWithToolBudget(5_000, () => service.getWarnings('linked'), { now: () => performance.now() });
    withKeptDocuments(early, documents);
    const kept = structuredClone([...documents.values()]);
    expect(kept).toMatchObject([{ identifier: 'A', polygons: [] }]);
    expect((await whole).warnings[0].polygons).toHaveLength(1);
    expect([...documents.values()]).toEqual(kept);
  });

  it('it makes no request and no log line, and does not know a result of someone else', async () => {
    const service = build();
    const documents: KeptDocuments = new Map();
    serve([]);
    serve([A, B], {}, 'arabic');
    withKeptDocuments(await finish(service.getWarnings('two', new Map())), documents);
    replies.set(`${HOST}/main/rss.xml`, refused(404));
    serve([A, B], { A: refused(404) }, 'arabic');
    const plain = await finish(service.getWarnings('two', new Map()));
    const counts = (): number[] => [mockGet, vi.mocked(logger.warn), vi.mocked(logger.info)].map(({ mock }) => mock.calls.length);
    const before = counts();
    expect(ids(withKeptDocuments(plain, documents).withKept)).toEqual(['A', 'B']);
    expect(counts()).toEqual(before);
    const copy = { ...plain };
    expect(withKeptDocuments(copy, documents)).toBe(copy);
  });
});
