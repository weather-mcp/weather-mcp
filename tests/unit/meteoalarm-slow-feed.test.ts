/**
 * When the short list of a country stands in for its full feed, and when it does not. Real service, real
 * axios with the request deadline, answers by path, one fake clock.
 *
 * The rules under test: the full feed always decides; the list is asked after 20 s, or at once after a timeout
 * or an oversize answer; it is used after those two and nothing else; when it does not help, the feed's own error
 * stands; it is never kept as the country's feed; and nothing of it runs on after the last answer.
 */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import { LIST_START_AFTER_MS, LIST_WAIT_LIMIT_MS } from '../../src/services/meteoalarm.js';
import type { MeteoAlarmWarningList } from '../../src/types/meteoalarm.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget, TOOL_BUDGET_FLOOR_MS } from '../../src/utils/toolBudget.js';
import {
  capDocument,
  documentFolder,
  exchange,
  madeReplies,
  SAVED_AT,
  shortList,
  type Exchange,
  type ExchangeOptions,
  type ListCountry,
  type Replies,
  type Reply
} from '../helpers/meteoAlarmShortList.js';

const SWISS: ListCountry = { slug: 'switzerland', code: 'CH' };
const FEED = '/api/v1/warnings/feeds-switzerland';
const LIST = '/feeds/meteoalarm-legacy-atom-switzerland';
const FOLDER = documentFolder(SWISS);
const UPDATED = '2026-12-24T10:10:40.140450Z';
/** Longer than any limit: only a deadline or a cancel ends it. */
const HANGS: Reply = { status: 200, delay: 10_000_000 };
const TIMED_OUT = 'MeteoAlarm request timed out';
const TOO_LARGE: Reply = { throws: Object.assign(new Error('maxContentLength size of 1 exceeded'), { code: 'ERR_BAD_RESPONSE' }) };
const FEED_BODY = JSON.stringify({
  warnings: [
    {
      alert: {
        identifier: 'FEED.1',
        sender: 'x@example.org',
        sent: '2026-12-24T08:00:00+00:00',
        status: 'Actual',
        msgType: 'Alert',
        info: [{ language: 'en', event: 'From the feed', severity: 'Moderate', expires: '2026-12-26T08:00:00+00:00' }]
      }
    }
  ]
});

const config = CacheConfig as { enabled: boolean; maxSize: number; apiTimeoutMs: number };
const saved = { enabled: config.enabled, maxSize: config.maxSize };
const spies: MockInstance[] = [];

beforeEach(() => {
  // One clock for the service, the cache, the budget and the limits (G271, G306).
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: SAVED_AT });
  config.enabled = true;
  config.maxSize = 1000;
  spies.length = 0;
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    spies.push(vi.spyOn(logger, level).mockImplementation(() => undefined));
  }
});

afterEach(() => {
  Object.assign(config, saved);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

interface Started {
  list?: MeteoAlarmWarningList;
  error?: unknown;
  /** When the call settled, in ms after its start. */
  at?: number;
}

/** Start a call inside a tool budget. Nothing is awaited, so the test moves the clock next. */
function start({ service }: Exchange, country = 'ch', budgetMs = 55_000): Started {
  const from = performance.now();
  const state: Started = {};
  void runWithToolBudget(budgetMs, () => service.getWarnings(country)).then(
    list => Object.assign(state, { list, at: performance.now() - from }),
    (error: unknown) => Object.assign(state, { error, at: performance.now() - from })
  );
  return state;
}

const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const events = (state: Started): Array<string | undefined> | undefined => state.list?.map(({ event }) => event).sort();
const swiss = (replies: Replies, options: ExchangeOptions = {}): Exchange =>
  exchange(replies, { deadline: true, timeout: 30_000, ...options });
const made = (names: string[], updated = UPDATED): Replies => madeReplies(names, updated, SWISS);
const after = (delay: number, body: string): Reply => ({ status: 200, body, delay });

/** The feed's own timeout, with no list facts, and nothing left running. */
function expectFeedError(state: Started, at: number, message = TIMED_OUT): void {
  expect(state.error).toMatchObject({ name: 'MeteoAlarmRequestError', message });
  expect(state.at).toBe(at);
  expect(vi.getTimerCount()).toBe(0);
}

describe('the full feed decides', () => {
  it('at 19.9 s: no list request and no timer left', async () => {
    const x = swiss({ ...made(['a']), [FEED]: after(19_900, FEED_BODY) });
    const state = start(x);
    await pass(19_900);
    expect(events(state)).toEqual(['From the feed']);
    expect(x.paths()).toEqual([FEED]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('at 25 s with the list ready: the feed, kept as the country\'s feed', async () => {
    const x = swiss({ ...made(['a']), [FEED]: after(25_000, FEED_BODY) });
    const state = start(x);
    await pass(25_000);
    expect(state.at).toBe(25_000);
    expect(events(state)).toEqual(['From the feed']);
    expect(state.list).not.toHaveProperty('listUpdated');
    expect(x.paths()).toEqual([FEED, LIST, `${FOLDER}a`]);
    expect(vi.getTimerCount()).toBe(0);

    const again = start(x);
    await pass(0);
    expect(events(again)).toEqual(['From the feed']);
    expect(x.paths()).toHaveLength(3);
  });

  it.each<[string, Replies, number]>([
    ['the list hangs', { [LIST]: HANGS }, 1],
    ['the list is between two tries', { [LIST]: { status: 503, delay: 4_500 } }, 1],
    ['the documents hang', { ...made(Array.from({ length: 20 }, (_, i) => `d${i}`)), ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`${FOLDER}d${i}`, HANGS])) }, 7]
  ])('at 25 s while %s: every request and timer of the list ends with the answer', async (_label, replies, requests) => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const x = swiss({ ...replies, [FEED]: after(25_000, FEED_BODY) });
    const state = start(x);
    await pass(25_000);
    expect(events(state)).toEqual(['From the feed']);
    expect(x.paths()).toHaveLength(1 + requests);
    // The stub's delayed answers end at the signal of their request, so this counts them too.
    expect(vi.getTimerCount()).toBe(0);
    await pass(20_000);
    expect(x.paths()).toHaveLength(1 + requests);
    expect(spies[2]).not.toHaveBeenCalled();
  });

  it('a call that still waits keeps the list when another has its answer', async () => {
    const replies: Replies = { ...made(['a']), [LIST]: after(9_000, shortList(['a'], UPDATED, SWISS)), [FEED]: { status: 404, delay: 24_000 } };
    const x = swiss(replies);
    const first = start(x);
    await pass(2_000);
    // The feed of the second call never comes. It joins the list at 22 s; the first call leaves at 24 s.
    replies[FEED] = HANGS;
    const second = start(x);
    await pass(22_000);
    expect(first.at).toBe(24_000);
    expect(first.error).toBeDefined();
    await pass(8_000);
    expect(second.at).toBe(30_000);
    expect(events(second)).toEqual(['Wind a']);
    expect(x.paths()).toEqual([FEED, FEED, LIST, `${FOLDER}a`]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the short list stands in', () => {
  it('when the feed ends at 30 s: at once, marked, and never kept as the country\'s feed', async () => {
    const replies: Replies = { ...made(['a', 'b']), [FEED]: HANGS };
    const x = swiss(replies);
    const state = start(x);
    await pass(19_999);
    expect(x.paths()).toEqual([FEED]);
    await pass(10_001);
    expect(state.at).toBe(30_000);
    expect(events(state)).toEqual(['Wind a', 'Wind b']);
    expect(state.list?.listUpdated).toBe(UPDATED);
    expect(state.list).not.toHaveProperty('unreadableCount');
    expect(x.paths()).toEqual([FEED, LIST, `${FOLDER}a`, `${FOLDER}b`]);
    expect(vi.getTimerCount()).toBe(0);

    // The next call asks for the feed first; the kept list costs no request.
    x.requests.length = 0;
    const next = start(x);
    await pass(29_999);
    expect(next.at).toBeUndefined();
    await pass(1);
    expect(events(next)).toEqual(['Wind a', 'Wind b']);
    expect(x.paths()).toEqual([FEED]);

    // And a feed that is well again is used at once.
    replies[FEED] = FEED_BODY;
    const well = start(x);
    await pass(0);
    expect(events(well)).toEqual(['From the feed']);
    expect(well.list).not.toHaveProperty('listUpdated');
  });

  it('at once after an oversize answer', async () => {
    const replies: Replies = { ...made(['a']), [FEED]: TOO_LARGE };
    const x = swiss(replies);
    const state = start(x);
    await pass(0);
    expect(state.at).toBe(0);
    expect(events(state)).toEqual(['Wind a']);
  });

  it.each([
    ['5 s: asked and used at 5 s', 5_000, 5_000, 5_000],
    ['45 s: asked at 20 s, used at 45 s', 45_000, 20_000, 45_000]
  ])('with a timeout of %s', async (_label, timeout, asked, used) => {
    const x = swiss({ ...made(['a']), [FEED]: HANGS }, { timeout });
    const state = start(x);
    await pass(asked - 1);
    expect(x.paths()).toEqual([FEED]);
    await pass(1);
    expect(x.paths()).toContain(LIST);
    await pass(used - asked);
    expect(state.at).toBe(used);
    expect(events(state)).toEqual(['Wind a']);
  });

  it('with 3 of 5 documents: the three, and a count of 2', async () => {
    const x = swiss({
      ...made(['a', 'b', 'c', 'd', 'e']),
      [FEED]: HANGS,
      [`${FOLDER}b`]: { status: 500 },
      [`${FOLDER}d`]: '<html></html>'
    });
    const state = start(x);
    await pass(30_000);
    expect(events(state)).toEqual(['Wind a', 'Wind c', 'Wind e']);
    expect(state.list?.unreadableCount).toBe(2);
    expect(state.list?.listUpdated).toBe(UPDATED);
  });

  it('with the 267 warnings of a storm day, 40 a second after a list of 4 s: every one', async () => {
    const names = Array.from({ length: 267 }, (_, i) => `d${i}`);
    const replies: Replies = { ...made(names), [FEED]: HANGS, [LIST]: after(4_000, shortList(names, UPDATED, SWISS)) };
    for (const name of names) {
      replies[FOLDER + name] = after(150, capDocument(name));
    }
    const state = start(swiss(replies));
    await pass(40_000);
    expect(state.at).toBe(30_750);
    expect(state.list).toHaveLength(267);
    expect(state.list).not.toHaveProperty('unreadableCount');
  });

  it('when the time ends first: the mildest are left out, the rest keep their order, and the next call goes on', async () => {
    const severities = ['Minor', 'Odd', 'Severe', 'Extreme'];
    const names = Array.from({ length: 40 }, (_, i) => `d${i}`);
    const list = names.map((name, i) => ({ name, severity: severities[i % 4] }));
    const replies: Replies = { ...made(names), [FEED]: HANGS, [LIST]: shortList(list, UPDATED, SWISS) };
    for (const name of names) {
      replies[FOLDER + name] = after(3_500, capDocument(name));
    }
    const x = swiss(replies);
    const state = start(x);
    await pass(40_000);
    // Five rounds of six end within 19 s; the sixth round is cut. Ten of each severity.
    const read = (severity: string): string[] => list.filter(entry => entry.severity === severity).map(({ name }) => `Wind ${name}`);
    expect(state.list?.map(({ event }) => event)).toEqual([...read('Extreme'), ...read('Severe'), ...read('Odd')]);
    expect(state.list?.unreadableCount).toBe(10);

    x.requests.length = 0;
    const next = start(x);
    await pass(40_000);
    expect(next.list).toHaveLength(40);
    expect(x.paths().filter(path => path.startsWith(FOLDER))).toHaveLength(10);
  });

  it('with an empty, whole list: an empty answer that is marked', async () => {
    const state = start(swiss({ ...made([]), [FEED]: HANGS }));
    await pass(30_000);
    expect(state.list).toEqual(Object.assign([], state.list));
    expect(state.list).toHaveLength(0);
    expect(state.list?.listUpdated).toBe(UPDATED);
  });

  it('without a warning that ended between the list and the end of the feed', async () => {
    const x = swiss({
      ...made(['a', 'b']),
      [FEED]: HANGS,
      [`${FOLDER}a`]: capDocument('a', { expires: '2026-12-24T10:20:25+00:00' })
    });
    const state = start(x);
    await pass(30_000);
    expect(events(state)).toEqual(['Wind b']);
  });

  it('for Great Britain: its own address, and a list id that ends in UK', async () => {
    const uk: ListCountry = { slug: 'united-kingdom', code: 'UK' };
    const x = swiss({ ...madeReplies(['a'], UPDATED, uk), '/api/v1/warnings/feeds-united-kingdom': HANGS });
    const state = start(x, 'gb');
    await pass(30_000);
    expect(events(state)).toEqual(['Wind a']);
    expect(x.paths()).toEqual([
      '/api/v1/warnings/feeds-united-kingdom',
      '/feeds/meteoalarm-legacy-atom-united-kingdom',
      '/api/v1/warnings/feeds-united-kingdom/a'
    ]);
  });
});

describe('any other error of the feed stands, whatever the list says', () => {
  it.each<[string, Reply, string]>([
    ['404', { status: 404 }, 'MeteoAlarm API returned status 404'],
    ['a wrong shape', '<html></html>', 'MeteoAlarm feed returned an unexpected shape'],
    ['another failure', { code: 'CERT_HAS_EXPIRED' }, 'MeteoAlarm request failed']
  ])('%s: no list request', async (_label, reply, message) => {
    const x = swiss({ ...made(['a']), [FEED]: reply });
    const state = start(x);
    await pass(0);
    expectFeedError(state, 0, message);
    expect(x.paths()).toEqual([FEED]);
  });

  it.each<[string, Reply, string]>([
    ['503', { status: 503 }, 'MeteoAlarm API server error (status 503)'],
    ['a refused connection', { code: 'ECONNREFUSED' }, 'Unable to connect to the MeteoAlarm feed service']
  ])('%s, after its four tries: no list request', async (_label, reply, message) => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const x = swiss({ ...made(['a']), [FEED]: reply });
    const state = start(x);
    await pass(7_000);
    expectFeedError(state, 7_000, message);
    expect(x.paths()).toEqual([FEED, FEED, FEED, FEED]);
  });

  it('503 whose tries pass 20 s: the list was asked and is not used', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const x = swiss({ ...made(['a']), [FEED]: { status: 503, delay: 5_000 } });
    const state = start(x);
    await pass(27_000);
    expectFeedError(state, 27_000, 'MeteoAlarm API server error (status 503)');
    expect(x.paths()).toContain(LIST);
  });
});

describe('the first error stands when the list does not help', () => {
  const old = (updated: string): string => shortList(['a'], updated, SWISS);

  it.each<[string, Replies]>([
    ['404', { [LIST]: { status: 404 } }],
    ['a cut body', { [LIST]: shortList(['a'], UPDATED, SWISS).slice(0, -20) }],
    ['a list 3 h 1 min old', { [LIST]: old('2026-12-24T07:19:20Z') }],
    ['the list of another country', { [LIST]: shortList(['a'], UPDATED, { ...SWISS, code: 'DE' }) }],
    ['a list over its limit', { [LIST]: TOO_LARGE }],
    ['0 of 2 documents', { [`${FOLDER}a`]: { status: 500 }, [`${FOLDER}b`]: { status: 404 } }],
    [
      'only unreadable statuses',
      { [`${FOLDER}a`]: capDocument('a', { status: 'SENTINEL' }), [`${FOLDER}b`]: capDocument('b', { status: '' }) }
    ],
    ['only links that are not allowed', { [LIST]: shortList([{ name: 'a', link: 'https://example.org/a' }], UPDATED, SWISS) }]
  ])('%s', async (_label, replies) => {
    const x = swiss({ ...made(['a', 'b']), [FEED]: { code: 'ECONNABORTED', delay: 30_000 }, ...replies });
    const state = start(x);
    await pass(30_000);
    expect(x.paths()).toContain(LIST);
    expectFeedError(state, 30_000);
  });

  it('is the same object that the feed threw', async () => {
    const x = swiss({ ...made(['a']), [FEED]: { code: 'ECONNABORTED' }, [LIST]: { status: 404 } });
    const own = new Set<unknown>();
    const service = x.service as unknown as { getFeedWarnings: (...args: unknown[]) => Promise<unknown> };
    const real = service.getFeedWarnings.bind(service);
    service.getFeedWarnings = (...args) => real(...args).catch((error: unknown) => {
      own.add(error);
      throw error;
    });
    const state = start(x);
    await pass(0);
    expect(own.size).toBe(1);
    expect(own.has(state.error)).toBe(true);
  });

  it('when the list turns 3 h old while the call waits, and not a second before', async () => {
    // Asked at 20 s, used at 30 s (10:20:30): the edge is `updated` 07:20:30.
    const late = start(swiss({ ...made(['a'], '2026-12-24T07:20:29Z'), [FEED]: { code: 'ETIMEDOUT', delay: 30_000 } }));
    await pass(30_000);
    expectFeedError(late, 30_000);
    vi.setSystemTime(SAVED_AT);
    const onTime = start(swiss({ ...made(['a'], '2026-12-24T07:20:30Z'), [FEED]: { code: 'ETIMEDOUT', delay: 30_000 } }));
    await pass(30_000);
    expect(events(onTime)).toEqual(['Wind a']);
  });
});

describe('time limits', () => {
  it('fit in the tool budget together', () => {
    expect(LIST_START_AFTER_MS).toBe(20_000);
    expect(LIST_WAIT_LIMIT_MS).toBe(20_000);
    expect(LIST_START_AFTER_MS + LIST_WAIT_LIMIT_MS).toBeLessThan(TOOL_BUDGET_FLOOR_MS);
  });

  it('waits at most 20 s for a list that keeps answering 503', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const x = swiss({ [FEED]: HANGS, [LIST]: { status: 503, delay: 9_500 } });
    const state = start(x);
    await pass(39_999);
    expect(state.at).toBeUndefined();
    await pass(1);
    expect(state.at).toBe(40_000);
    expect(state.error).toMatchObject({ message: TIMED_OUT });
    const asked = x.paths().length;
    await pass(60_000);
    expect(x.paths()).toHaveLength(asked);
  });

  it('a list that comes on its second try is used', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const replies: Replies = { ...made(['a']), [FEED]: HANGS, [LIST]: { status: 503, delay: 9_500 } };
    const x = swiss(replies);
    const state = start(x);
    await pass(29_400);
    replies[LIST] = made(['a'])[LIST];
    await pass(5_000);
    expect(events(state)).toEqual(['Wind a']);
    expect(x.paths()).toEqual([FEED, LIST, LIST, `${FOLDER}a`]);
  });

  it('waits at most 20 s for a list that takes 21 s', async () => {
    // A service timeout of 35 s, so neither the feed nor the list is cut before 35 s.
    const x = swiss(
      { ...made(['a']), [FEED]: HANGS, [LIST]: after(21_000, shortList(['a'], UPDATED, SWISS)) },
      { timeout: 35_000 }
    );
    const state = start(x);
    await pass(40_000);
    expectFeedError(state, 40_000);
    await pass(10_000);
    expect(x.paths()).toEqual([FEED, LIST]);
  });

  it('with 25 s of budget left: the timeout at 25 s, and nothing after it', async () => {
    const x = swiss({ ...made(['a']), [FEED]: HANGS, [LIST]: after(8_000, shortList(['a'], UPDATED, SWISS)) });
    const state = start(x, 'ch', 25_000);
    await pass(25_000);
    expect(state.at).toBe(25_000);
    expect(state.error).toMatchObject({ message: TIMED_OUT });
    await pass(30_000);
    expect(x.paths()).toEqual([FEED, LIST]);
  });

  it('with no budget left: no request', async () => {
    const x = swiss({ ...made(['a']), [FEED]: HANGS });
    const state = start(x, 'ch', 0);
    await pass(0);
    expect(state.error).toMatchObject({ message: TIMED_OUT });
    expect(x.paths()).toEqual([]);
  });

  it('two calls at the same time: two feed requests, one list, each document once', async () => {
    // The list takes 1 s, so both calls wait for it together and neither finds it kept.
    const x = swiss({ ...made(['a', 'b']), [FEED]: HANGS, [LIST]: after(1_000, shortList(['a', 'b'], UPDATED, SWISS)) });
    const calls = [start(x), start(x)];
    await pass(20_500);
    expect(x.paths()).toEqual([FEED, FEED, LIST]);
    await pass(9_500);
    for (const call of calls) {
      expect(events(call)).toEqual(['Wind a', 'Wind b']);
    }
    expect(x.paths()).toEqual([FEED, FEED, LIST, `${FOLDER}a`, `${FOLDER}b`]);
  });

  it('a call never joins a list that nobody waits for any more', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    // The list of the first call fails 0.9 s before its wait ends, and would be tried again 0.1 s after that.
    const replies: Replies = { [FEED]: HANGS, [LIST]: { status: 503, delay: LIST_WAIT_LIMIT_MS - 900 } };
    const x = swiss(replies, { timeout: 120_000 });
    const first = start(x, 'ch', 120_000);
    await pass(LIST_START_AFTER_MS + LIST_WAIT_LIMIT_MS + 50);
    expect(first.at).toBeUndefined();
    Object.assign(replies, made(['a']), { [FEED]: TOO_LARGE });
    const second = start(x, 'ch', 120_000);
    await pass(100);
    expect(events(second)).toEqual(['Wind a']);
    expect(x.paths()).toEqual([FEED, LIST, FEED, LIST, `${FOLDER}a`]);
    await pass(80_000);
    expect(first.error).toMatchObject({ message: TIMED_OUT });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a call that asks in the moment of the stop starts a list of its own', async () => {
    const x = swiss({ [LIST]: after(1_000, shortList([], UPDATED, SWISS)) });
    interface Join { list: Promise<MeteoAlarmWarningList | undefined>; leave: () => void }
    const service = x.service as unknown as { joinShortList: (country: string, feed: { slug: string }) => Join };
    const first = service.joinShortList('ch', { slug: SWISS.slug });
    await pass(500);
    // The stopped refresh has not settled yet: nothing is awaited between the two.
    first.leave();
    const second = service.joinShortList('ch', { slug: SWISS.slug });
    await pass(1_000);
    expect(await first.list).toBeUndefined();
    expect((await second.list)?.listUpdated).toBe(UPDATED);
    expect(x.paths()).toEqual([LIST, LIST]);
  });

  it('a call whose wait has ended leaves only once, so the list goes on for the other', async () => {
    // First call: its wait ends at 40 s and its feed at 41 s. The list comes at 42 s, in time for the second.
    const x = swiss({ [FEED]: HANGS, [LIST]: after(22_000, shortList([], UPDATED, SWISS)) }, { timeout: 41_000 });
    const first = start(x);
    await pass(5_000);
    const second = start(x);
    await pass(41_000);
    expect(first.at).toBe(41_000);
    expect(first.error).toMatchObject({ message: TIMED_OUT });
    expect(second.list?.listUpdated).toBe(UPDATED);
    expect(x.paths()).toEqual([FEED, FEED, LIST]);
  });

  it.each([
    ['the wait for the list', 120_000, LIST_WAIT_LIMIT_MS],
    ['the budget of the call', 1_000, 1_000]
  ])('a list whose parse runs past %s is not used', async (_label, budgetMs, limit) => {
    const clock = performance.now.bind(performance);
    let parse = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock() + parse);
    // The parse blocks the server, so no timer can fire in it: only the clock moves.
    const answerAfter = async (parseMs: number): Promise<Started> => {
      parse = 0;
      const x = swiss({ [FEED]: TOO_LARGE, [LIST]: after(limit - 100, shortList([], UPDATED, SWISS)) }, { timeout: 60_000 });
      const service = x.service as unknown as { fetchIndex: (...args: unknown[]) => Promise<unknown> };
      const real = service.fetchIndex.bind(service);
      service.fetchIndex = async (...args) => {
        const index = await real(...args);
        parse = parseMs;
        return index;
      };
      const state = start(x, 'ch', budgetMs);
      await pass(limit - 100);
      return state;
    };
    expect((await answerAfter(50)).list?.listUpdated).toBe(UPDATED);
    expect((await answerAfter(2_000)).error).toMatchObject({ message: 'MeteoAlarm response too large' });
  });

  it('a document that hangs does not cost the ones that were read, however late the list came', async () => {
    const x = swiss({
      ...made(['a', 'b']),
      [FEED]: TOO_LARGE,
      [LIST]: after(12_000, shortList(['a', 'b'], UPDATED, SWISS)),
      [`${FOLDER}b`]: HANGS
    });
    const state = start(x);
    await pass(20_000);
    expect(events(state)).toEqual(['Wind a']);
    expect(state.list?.unreadableCount).toBe(1);
    expect(state.at).toBeLessThan(20_000);
  });

  it('a list that was stopped is asked again by the next call, and works', async () => {
    const replies: Replies = { ...made(['a']), [FEED]: after(25_000, '{"warnings":[]}'), [LIST]: HANGS };
    const x = swiss(replies);
    start(x);
    await pass(25_000);
    x.service.clearCache();
    Object.assign(replies, made(['a']), { [FEED]: HANGS });
    const state = start(x);
    await pass(30_000);
    expect(events(state)).toEqual(['Wind a']);
  });
});

describe('a document that is not the one the list names', () => {
  const OTHER = shortList([{ name: 'a', identifier: 'CH.other' }], UPDATED, SWISS);

  it('fresh: the feed\'s error, and never that warning', async () => {
    const state = start(swiss({ [FEED]: TOO_LARGE, [LIST]: OTHER, [`${FOLDER}a`]: capDocument('a') }));
    await pass(0);
    expectFeedError(state, 0, 'MeteoAlarm response too large');
  });

  it('kept from an earlier list, and not to be had again: the same', async () => {
    const replies: Replies = { ...made(['a']), [FEED]: TOO_LARGE };
    const x = swiss(replies);
    const warm = start(x);
    await pass(301_000);
    expect(events(warm)).toEqual(['Wind a']);
    Object.assign(replies, { [LIST]: OTHER, [`${FOLDER}a`]: { status: 500 } });
    const state = start(x);
    await pass(0);
    expect(state.error).toMatchObject({ message: 'MeteoAlarm response too large' });
  });

  it('beside one that is: only the named one is shown, and the other counts as unread', async () => {
    const entries = [{ name: 'a', identifier: 'CH.other' }, 'b'];
    const x = swiss({ ...made(['a', 'b']), [FEED]: TOO_LARGE, [LIST]: shortList(entries, UPDATED, SWISS) });
    const state = start(x);
    await pass(0);
    expect(events(state)).toEqual(['Wind b']);
    expect(state.list?.unreadableCount).toBe(1);
  });

  it('a named one with an unreadable status is no evidence for an unrelated one', async () => {
    const entries = [{ name: 'a', identifier: 'CH.other' }, 'b'];
    const x = swiss({
      ...made(['a', 'b']),
      [FEED]: TOO_LARGE,
      [LIST]: shortList(entries, UPDATED, SWISS),
      [`${FOLDER}b`]: capDocument('b', { status: 'odd' })
    });
    const state = start(x);
    await pass(0);
    expectFeedError(state, 0, 'MeteoAlarm response too large');
  });
});

it('uses the full feed that another call has kept meanwhile, not the short list', async () => {
  const replies: Replies = { ...made(['a']), [FEED]: after(25_000, FEED_BODY) };
  const x = swiss(replies);
  const first = start(x);
  await pass(5_000);
  replies[FEED] = HANGS;
  const second = start(x);
  await pass(20_000);
  expect(events(first)).toEqual(['From the feed']);
  await pass(10_000);
  expect(second.at).toBe(30_000);
  expect(events(second)).toEqual(['From the feed']);
  expect(second.list).not.toHaveProperty('listUpdated');
});

describe('what is kept', () => {
  it('the list 5 minutes under its own key, each document 24 hours', async () => {
    const set = vi.spyOn(Cache.prototype, 'set');
    start(swiss({ ...made(['a']), [FEED]: HANGS }));
    await pass(30_000);
    expect(set.mock.calls.map(([key, , ttl]) => [key.split(':')[0], ttl])).toEqual([
      ['meteoalarm-document', 86_400_000],
      ['meteoalarm-list', 300_000]
    ]);
    expect(set.mock.calls[1][0]).toBe('meteoalarm-list:ch');
  });

  it('nothing with CACHE_ENABLED=false', async () => {
    config.enabled = false;
    const set = vi.spyOn(Cache.prototype, 'set');
    const x = swiss({ ...made(['a']), [FEED]: HANGS });
    for (let i = 0; i < 2; i++) {
      x.requests.length = 0;
      const state = start(x);
      await pass(30_000);
      expect(events(state)).toEqual(['Wind a']);
      expect(x.paths()).toEqual([FEED, LIST, `${FOLDER}a`]);
    }
    expect(set).not.toHaveBeenCalled();
  });

  it.each([100, 1_000])('the progress of each of seven slow countries, with CACHE_MAX_SIZE=%d', async size => {
    config.maxSize = size;
    const names = Array.from({ length: 200 }, (_, i) => `d${i}`);
    const replies: Replies = {};
    const countries: Array<[string, ListCountry]> = [
      ['ch', SWISS],
      ['de', { slug: 'germany', code: 'DE' }],
      ['es', { slug: 'spain', code: 'ES' }],
      ['fr', { slug: 'france', code: 'FR' }],
      ['it', { slug: 'italy', code: 'IT' }],
      ['at', { slug: 'austria', code: 'AT' }],
      ['gb', { slug: 'united-kingdom', code: 'UK' }]
    ];
    for (const [, place] of countries) {
      Object.assign(replies, madeReplies(names, UPDATED, place), { [`/api/v1/warnings/feeds-${place.slug}`]: TOO_LARGE });
      for (const name of names) {
        replies[documentFolder(place) + name] = after(710, capDocument(name));
      }
    }
    const x = swiss(replies);
    const round = async (): Promise<Array<number | undefined>> => {
      const read: Array<number | undefined> = [];
      for (const [country] of countries) {
        const state = start(x, country);
        await pass(21_000);
        read.push(state.list?.length);
      }
      return read;
    };
    for (const count of await round()) {
      expect(count).toBeGreaterThan(100);
      expect(count).toBeLessThan(200);
    }
    expect(await round()).toEqual([200, 200, 200, 200, 200, 200, 200]);
  });

  it('the documents of several countries, also with the smallest CACHE_MAX_SIZE', async () => {
    config.maxSize = 100;
    const german: ListCountry = { slug: 'germany', code: 'DE' };
    const names = Array.from({ length: 150 }, (_, i) => `d${i}`);
    const x = swiss({
      ...made(names),
      ...madeReplies(names, UPDATED, german),
      [FEED]: HANGS,
      '/api/v1/warnings/feeds-germany': HANGS
    });
    for (const country of ['ch', 'de']) {
      start(x, country);
    }
    await pass(30_000);
    expect(x.paths()).toHaveLength(2 + 2 + 300);

    // The lists are over their 5 minutes: each is read again, and no document is.
    await pass(300_000);
    x.requests.length = 0;
    const again = [start(x, 'ch'), start(x, 'de')];
    await pass(30_000);
    expect(again.map(state => state.list?.length)).toEqual([150, 150]);
    expect(x.paths()).toHaveLength(2 + 2);
  });
});

it('puts nothing of the list or of a document in a log line or an error', async () => {
  const x = swiss({
    ...made(['SENTINEL', 'b']),
    [FEED]: HANGS,
    [`${FOLDER}SENTINEL`]: { status: 500, body: 'SENTINEL' },
    [`${FOLDER}b`]: capDocument('b', { status: 'SENTINEL' })
  });
  const state = start(x);
  await pass(30_000);
  expect(state.error).toMatchObject({ message: TIMED_OUT });
  expect(spies[2]).toHaveBeenCalled();
  for (const spy of spies) {
    expect(JSON.stringify(spy.mock.calls)).not.toContain('SENTINEL');
  }
});
