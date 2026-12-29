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
  keepRefusedRead, keptDocuments, NationalCapService, withKeptDocuments, type EarlierLists, type KeptDocuments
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
  /** The message that this one cancels or updates, and its sender when that is not the usual one. */
  ends?: string;
  endsSender?: string;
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

const capOf = ({ id, message = id, area = 'Land', endsMs = 86_400_000, ends, endsSender = SENDER, msgType = ends ? 'Cancel' : 'Alert', status = 'Actual', polygonUrl }: Doc): string =>
  `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${message}</identifier><sender>${SENDER}</sender>` +
  `<sent>${ends ? '2026-12-28T07:00:00+00:00' : SENT}</sent><status>${status}</status><msgType>${msgType}</msgType><scope>Public</scope>` +
  (ends ? `<references>${endsSender},${ends},${SENT}</references>` : '') +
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
const ids = (result?: Pick<NationalCapResult, 'warnings'>): string[] | undefined => result?.warnings.map(({ identifier }) => identifier);

/** A result of `withKeptDocuments`, with the completed read in place of the function that makes it. */
type Completed = Omit<NationalCapResult, 'withKept'> & { withKept?: NationalCapResult; keptCount?: number };
function madeNow({ withKept, ...plain }: NationalCapResult): Completed {
  const completed = withKept?.();
  return { ...plain, ...(completed && { withKept: completed.read, keptCount: completed.count }) };
}
/** The identifiers of the kept records of one edition. */
const keptIds = (documents: KeptDocuments, edition: string): string[] =>
  [...(documents.records.get(edition) ?? new Map<string, { warning: { identifier: string } }>()).values()].map(({ warning }) => warning.identifier);

/** Reads of one caller, one after the other, each with the documents of the ones before. */
function caller(service = build(), documents: KeptDocuments = keptDocuments(), lists: EarlierLists = new Map()) {
  return {
    documents,
    read: async (country = 'one'): Promise<Completed> => {
      const plain = await finish(FEEDS[country].languageFeeds ? service.getWarnings(country, lists) : service.getWarnings(country));
      const before = structuredClone(plain);
      const result = withKeptDocuments(plain, documents);
      // What the caller gets without it never changes
      expect(plain).toEqual(before);
      expect(result).toMatchObject(before);
      return madeNow(result);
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
    const result = await read();
    expect(ids(result)).toEqual(ending.msgType ? ['B', 'X'] : ['B']);
    expect(result).not.toHaveProperty('withKept');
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
    const documents = keptDocuments();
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
    expect(keptIds(documents, 'one')).toEqual(['B']);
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
    const service = build();
    const documents = keptDocuments();
    serve([linked]);
    replies.set(`${HOST}/main/poly.xml`, () => new Promise(resolve => { setTimeout(() => resolve({ data: '', status: 200 }), 10_000); }));
    const whole = finish(service.getWarnings('linked'));
    // The caller has no more time before the area has come
    withKeptDocuments(await runWithToolBudget(5_000, () => service.getWarnings('linked'), { now: () => performance.now() }), documents);
    await whole;
    serve([linked, B], { A: refused(404) });
    const { withKept } = await caller(service, documents).read('linked');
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

describe('each count of the documents', () => {
  it('a completed one is counted as loaded, and no longer as it failed', async () => {
    const { read } = caller();
    const failures: Record<string, Reply> = { R: refused(404), U: ok('<html></html>'), N: refused(503), S: () => new Promise<never>(() => undefined) };
    const docs: Doc[] = ['R', 'U', 'N', 'S', 'R2', 'U2', 'N2', 'S2'].map(id => ({ id }));
    // The four with a number are never read
    serve(docs.filter(({ id }) => !id.endsWith('2')));
    await read();
    serve(docs, Object.fromEntries(docs.map(({ id }) => [id, failures[id[0]]])));
    const result = await read();
    expect(result.documentOutcomes).toEqual({ loaded: 0, refused: 2, unusable: 2, unreachable: 2, unsettled: 2 });
    expect(result.withKept?.documentOutcomes).toEqual({ loaded: 4, refused: 1, unusable: 1, unreachable: 1, unsettled: 1 });
    expect(result.withKept?.unavailableCount).toBe(4);
  });
});

describe('what a read of the same caller has shown to be over does not come back', () => {
  const D: Doc = { id: 'D' };
  const X: Doc = { id: 'X', ends: 'A' };
  const lost = { A: refused(503), D: refused(503) };

  it.each<[string, Doc[], Record<string, Reply>, number]>([
    ['the list has the Cancel no more', [A, B, D], {}, 1],
    ['the Cancel cannot be read then', [A, B, D, X], { X: refused(503) }, 1],
    ['the Cancel has another date, and cannot be read then', [A, B, D, { ...X, date: 'Mon, 28 Dec 2026 09:00:00 GMT' }], { X: refused(503) }, 2]
  ])('cancelled at the second of three reads, and %s', async (_name, third, down, unread) => {
    const { read } = caller();
    serve([A, B, D]);
    await read();
    serve([A, B, D, X], lost);
    expect(ids((await read()).withKept)).toEqual(['B', 'D']);
    serve(third, { ...lost, ...down });
    const { withKept, keptCount } = await read();
    // The other kept one stays, and the cancelled one is still counted as not read
    expect(ids(withKept)).toEqual(['B', 'D']);
    expect(withKept?.unavailableCount).toBe(unread);
    expect(keptCount).toBeGreaterThan(0);
  });

  it.each([['in force', 86_400_000], ['that is over since then', 5_000]])('updated at the second read, by an Update %s', async (_name, endsMs) => {
    const { read } = caller();
    serve([A, B, D]);
    await read();
    serve([A, B, D, { ...X, msgType: 'Update', endsMs }], lost);
    await read();
    vi.setSystemTime(NOW + 20_000);
    serve([A, B, D], lost);
    expect(ids((await read()).withKept)).toEqual(['B', 'D']);
  });

  it('a Cancel of a message of another sender ends nothing', async () => {
    const { read } = caller();
    serve([A, B]);
    await read();
    serve([A, B, { ...X, endsSender: 'other@example.invalid' }], lost);
    await read();
    serve([A, B], lost);
    expect(ids((await read()).withKept)).toEqual(['A', 'B']);
  });

  it.each<[string, Doc[], Record<string, Reply>]>([
    ['another link, and is read there', [{ ...A, link: `${HOST}/main/new.xml` }], {}],
    ['another link, and is not read there', [{ ...A, link: `${HOST}/main/new.xml` }], { A: refused(503) }],
    ['another date', [{ ...A, date: 'Mon, 28 Dec 2026 09:00:00 GMT' }], {}],
    ['no place in the list', [], {}],
    ['a status that cannot be read', [{ ...A, status: 'Odd' }], {}]
  ])('a warning that had %s between, when the list names the first document again', async (_name, second, down) => {
    const { read } = caller();
    serve([A, B, D]);
    await read();
    serve([...second, B, D], { ...down, D: refused(503) });
    await read();
    serve([A, B, D], lost);
    expect(ids((await read()).withKept)).toEqual(['B', 'D']);
  });

  it('a warning that ends between the read and the choice, each at its own time', async () => {
    const service = build();
    const documents = keptDocuments();
    const docs: Doc[] = [{ ...A, endsMs: 10_000 }, B, { ...D, endsMs: 20_000 }];
    serve(docs);
    withKeptDocuments(await finish(service.getWarnings('one')), documents);
    serve(docs, lost);
    const { withKept } = withKeptDocuments(await finish(service.getWarnings('one')), documents);
    const at = [5_000, 10_000, 20_000].map(ms => {
      vi.setSystemTime(NOW + ms);
      return ids(withKept?.()?.read);
    });
    expect(at).toEqual([['A', 'B', 'D'], ['B', 'D'], ['B']]);
  });

  it.each(['one', 'two'])('a warning that an Update of the same list ended does not come back when the Update is over (%s)', async country => {
    const service = build();
    const documents = keptDocuments();
    const get = async (): Promise<NationalCapResult> =>
      withKeptDocuments(await finish(service.getWarnings(country, ...(country === 'two' ? [new Map()] : []))), documents);
    const rest = (down: Record<string, Reply>): void => {
      const docs = [A, B, { ...X, msgType: 'Update', endsMs: 10_000 }];
      serve(country === 'one' ? [...docs, D] : docs, down);
      serve([D], down, 'arabic');
    };
    rest({});
    await get();
    rest({ D: refused(503) });
    const { withKept } = await get();
    expect(ids(withKept?.()?.read)).toEqual(['B', 'X', 'D']);
    vi.setSystemTime(NOW + 10_000);
    expect(ids(withKept?.()?.read)).toEqual(['B', 'D']);
    // Replaced in the list itself: over, and not a document that could not be read
    expect(withKept?.()?.read.unavailableCount).toBe(0);
  });

  it.each(['one', 'two'])('an Update that is over when it is read still ends a warning that the same try read (%s)', async country => {
    const service = build();
    const documents = keptDocuments();
    const get = async (): Promise<NationalCapResult> =>
      withKeptDocuments(await finish(service.getWarnings(country, ...(country === 'two' ? [new Map()] : []))), documents);
    const rest = (docs: Doc[], down: Record<string, Reply>): void => {
      serve(country === 'one' ? [...docs, D] : docs, down);
      serve([D], down, 'arabic');
    };
    rest([A, B], {});
    await get();
    rest([A, B, { ...X, msgType: 'Update', endsMs: -1000 }], { D: refused(503) });
    const result = await get();
    expect(ids(result)?.slice(0, 2)).toEqual(['A', 'B']);
    const completed = result.withKept?.()?.read;
    expect(ids(completed)).toEqual(['B', 'D']);
    // A is out of an answer that is made of several reads, so that answer does not say that all was read
    expect(completed?.unavailableCount).toBe(1);
  });

  it('a warning of the other edition, which was read, ends too between the read and the choice', async () => {
    const service = build();
    const documents = keptDocuments();
    const get = async (): Promise<NationalCapResult> => withKeptDocuments(await finish(service.getWarnings('two', new Map())), documents);
    serve([{ ...A, endsMs: 10_000 }, B]);
    serve([D], {}, 'arabic');
    await get();
    serve([D], { D: refused(503) }, 'arabic');
    const { withKept } = await get();
    expect(ids(withKept?.()?.read)).toEqual(['A', 'B', 'D']);
    vi.setSystemTime(NOW + 10_000);
    expect(ids(withKept?.()?.read)).toEqual(['B', 'D']);
  });

  it.each<[string, boolean]>([
    ['an Update that is over ended it', false],
    ['a Cancel in a refused list ended it', true]
  ])('the block of an edition that failed, with nothing to add to it, lacks a warning when %s', async (_name, isRefused) => {
    FEEDS.strictBoth = { ...FEEDS.two, strictIndexShape: true };
    const quiet = `<title>t</title><link>${HOST}/arabic/</link>`;
    const lists: EarlierLists = new Map();
    const { read, documents } = caller(build(), keptDocuments(), lists);
    serve([D]);
    serve([A, B, ...(isRefused ? [] : [{ ...X, msgType: 'Update', endsMs: -1000 }])], {}, 'arabic', quiet);
    await read('strictBoth');
    if (isRefused) {
      serve([X], {}, 'arabic', '');
      await read('strictBoth');
      expect([...documents.endings.values()].flat()).toHaveLength(1);
    }
    replies.set(`${HOST}/arabic/rss.xml`, refused(404));
    serve([D], { D: refused(503) });
    const { earlierRead, withKept } = await read('strictBoth');
    // The first answer is as it was, and the completed one has the evidence
    expect(earlierRead?.map(ids)).toEqual([['A', 'B']]);
    expect(ids(withKept)).toEqual(['D']);
    expect(withKept?.earlierRead?.map(ids)).toEqual([['B']]);
  });

  it.each(['strict', 'strictBoth'])('a Cancel in a list that was refused as empty counts too (%s)', async country => {
    FEEDS.strictBoth = { ...FEEDS.two, strictIndexShape: true };
    // The list of the last edition is the one that is refused
    const folder = country === 'strict' ? 'main' : 'arabic';
    const quiet = `<title>t</title><link>${HOST}/${folder}/</link>`;
    const service = build();
    const documents = keptDocuments();
    const get = (): Promise<NationalCapResult> => finish(service.getWarnings(country, ...(country === 'strict' ? [] : [new Map()])));
    serve([]);
    serve([A, B, D], {}, folder, quiet);
    withKeptDocuments(await get(), documents);
    serve([A, B, D], lost, folder, quiet);
    const { withKept } = withKeptDocuments(await get(), documents);
    expect(ids(withKept?.()?.read)).toEqual(['A', 'B', 'D']);
    if (folder === 'arabic') replies.set(`${HOST}/main/rss.xml`, refused(404));
    serve([X], {}, folder, '');
    const error: unknown = await get().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    keepRefusedRead(error, documents);
    expect(ids(withKept?.()?.read)).toEqual(['B', 'D']);
    // An error of someone else says nothing
    keepRefusedRead(new Error('x'), documents);
    keepRefusedRead(undefined, documents);
    expect(ids(withKept?.()?.read)).toEqual(['B', 'D']);
  });

  it('the proof that times are mislabelled, which a later read of the same message can lack', async () => {
    FEEDS.mislabelled = { ...ONE, utcStampedAs: '-03:00' };
    // Read as labelled, `sent` is 30 minutes and 10 seconds ahead of the clock
    const sent = '2026-12-28T09:30:10-03:00';
    const body = ok(capOf({ ...A, message: 'A' }).replace(SENT, sent).replace(/<expires>[^<]*/, '<expires>2026-12-28T18:30:00-03:00'));
    const { read } = caller();
    serve([{ ...A, date: 'x' }], { A: body });
    const [{ issued, expires }] = (await read('mislabelled')).warnings;
    expect(issued).toBe('2026-12-28T06:30:10-03:00');
    vi.setSystemTime(NOW + 20_000);
    expect((await read('mislabelled')).warnings[0].issued).toBeUndefined();
    serve([{ ...A, date: 'x' }], { A: refused(503) });
    expect((await read('mislabelled')).withKept?.warnings[0]).toMatchObject({ issued, expires });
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
    const earlier = (result?: Pick<NationalCapResult, 'earlierRead'>): unknown =>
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
    expect(keptIds(second.documents, 'one')).toEqual(['B']);
  });

  it('a refresh that still reads areas does not change what a caller keeps', async () => {
    const linked: Doc = { ...A, polygonUrl: `${HOST}/main/poly.xml` };
    const service = build();
    serve([linked]);
    replies.set(`${HOST}/main/poly.xml`, () => new Promise(resolve => {
      setTimeout(() => resolve({ data: '<alert><identifier>p</identifier><polygon>1,1 1,2 2,2 1,1</polygon></alert>', status: 200 }), 10_000);
    }));
    const documents = keptDocuments();
    const whole = finish(service.getWarnings('linked'));
    const early = await runWithToolBudget(5_000, () => service.getWarnings('linked'), { now: () => performance.now() });
    withKeptDocuments(early, documents);
    const records = (): unknown[] => [...(documents.records.get('linked')?.values() ?? [])].map(({ warning }) => warning);
    const kept = structuredClone(records());
    expect(kept).toMatchObject([{ identifier: 'A', polygons: [] }]);
    expect((await whole).warnings[0].polygons).toHaveLength(1);
    expect(records()).toEqual(kept);
  });

  it('it makes no request and no log line, and does not know a result of someone else', async () => {
    const service = build();
    const documents = keptDocuments();
    serve([]);
    serve([A, B], {}, 'arabic');
    withKeptDocuments(await finish(service.getWarnings('two', new Map())), documents);
    replies.set(`${HOST}/main/rss.xml`, refused(404));
    serve([A, B], { A: refused(404) }, 'arabic');
    const plain = await finish(service.getWarnings('two', new Map()));
    const counts = (): number[] => [mockGet, vi.mocked(logger.warn), vi.mocked(logger.info)].map(({ mock }) => mock.calls.length);
    const before = counts();
    expect(ids(madeNow(withKeptDocuments(plain, documents)).withKept)).toEqual(['A', 'B']);
    expect(counts()).toEqual(before);
    const copy = { ...plain };
    expect(withKeptDocuments(copy, documents)).toBe(copy);
  });
});
