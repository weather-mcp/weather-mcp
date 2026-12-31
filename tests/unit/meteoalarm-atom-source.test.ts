/**
 * The Netherlands is read from MeteoAlarm's short list and the CAP documents it names. Real service, real
 * axios, answers by path. The rules under test: the records are those of the JSON feed; a document that was
 * not read is counted and its list is not kept; a list that fails, is stale or is not whole is an error with
 * the KNMI pages; and no other country changes.
 */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import type { MeteoAlarmWarningList } from '../../src/types/meteoalarm.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import {
  capDocument,
  DOCUMENT_FOLDER,
  exchange,
  fixture,
  INDEX_PATH,
  KNMI_ENDING,
  madeReplies,
  SAVED_AT,
  savedReplies,
  savedUuids,
  shortList,
  type DocumentParts,
  type Reply
} from '../helpers/meteoAlarmShortList.js';

const MINUTE = 60_000;
const config = CacheConfig as { enabled: boolean; maxSize: number };
const saved = { enabled: config.enabled, maxSize: config.maxSize };
const NAMES = Array.from({ length: 10 }, (_, i) => `doc-${i}`);

let warn: MockInstance;
let info: MockInstance;
let error: MockInstance;

beforeEach(() => {
  // One clock for the service, the cache, the budget and the 20 s limit (G271, G306).
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: SAVED_AT });
  config.enabled = true;
  config.maxSize = 1000;
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  Object.assign(config, saved);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Settle a call while the fake clock moves `ms`. */
async function during<T>(ms: number, call: Promise<T>): Promise<T> {
  call.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(ms);
  return call;
}

async function messageOf(call: Promise<unknown>): Promise<string> {
  return call.then(
    () => 'RESOLVED',
    (reason: unknown) => (reason as Error).message
  );
}

function events(list: MeteoAlarmWarningList): string[] {
  return list.map(warning => warning.event ?? '').sort();
}

function outcomes(parts: Partial<NonNullable<MeteoAlarmWarningList['documentOutcomes']>>) {
  return { loaded: 0, unusable: 0, refused: 0, unreachable: 0, unsettled: 0, ...parts };
}

describe('the saved Dutch list', () => {
  it('gives the same records as the JSON feed', async () => {
    const byIdentifier = (list: MeteoAlarmWarningList) =>
      [...list].sort((a, b) => (a.identifier < b.identifier ? -1 : 1));
    // `nl` has no JSON path any more, so the ten JSON entries go through an unchanged country.
    const { service } = exchange({
      ...savedReplies(),
      '/api/v1/warnings/feeds-germany': fixture('warnings.json')
    });
    const list = await service.getWarnings('nl');
    const json = await service.getWarnings('de');
    expect(json).toHaveLength(10);
    expect(byIdentifier(list)).toEqual(byIdentifier(json));
    expect(json).not.toHaveProperty('listUpdated');
    expect(json).not.toHaveProperty('documentOutcomes');
  });

  it('keeps the order of the list, whichever document answers first', async () => {
    const replies = savedReplies();
    const uuids = savedUuids();
    const identifiers = uuids.map(uuid => /<identifier>([^<]+)/.exec(fixture(`${uuid}.xml`))?.[1]);
    uuids.forEach((uuid, i) => {
      replies[DOCUMENT_FOLDER + uuid] = { status: 200, body: fixture(`${uuid}.xml`), delay: (10 - i) * 100 };
    });
    const { service } = exchange(replies);
    const list = await during(5_000, service.getWarnings('nl'));
    expect(list.map(warning => warning.identifier)).toEqual(identifiers);
    expect(list.listUpdated).toBe('2026-12-24T10:10:40.140450Z');
    expect(list.documentOutcomes).toEqual(outcomes({ loaded: 10 }));
    expect(list).not.toHaveProperty('unreadableCount');
    expect(warn).not.toHaveBeenCalled();
  });

  it('requests the list and each document once, six at a time, and never the JSON feed', async () => {
    const { service, paths, requests, mostOpen } = exchange(savedReplies());
    await service.getWarnings('nl');
    expect(paths()).toEqual([INDEX_PATH, ...savedUuids().map(uuid => DOCUMENT_FOLDER + uuid)]);
    expect(mostOpen()).toBe(6);

    for (const request of requests) {
      expect(request.headers.get('Accept')).toBe('*/*');
      expect(request.responseType).toBe('text');
      expect(request.maxRedirects).toBe(0);
    }
    expect(requests[0]).toMatchObject({ maxContentLength: 20 * 1024 * 1024, timeout: CacheConfig.apiTimeoutMs });
    expect(requests[1]).toMatchObject({ maxContentLength: 2_000_000, timeout: 10_000 });
  });

  it('leaves the request of another country as it was', async () => {
    const { service, paths, requests } = exchange({ '/api/v1/warnings/feeds-germany': '{"warnings":[]}' });
    expect(await service.getWarnings('de')).toEqual([]);
    expect(paths()).toEqual(['/api/v1/warnings/feeds-germany']);
    expect(requests[0].headers.get('Accept')).toBe('application/json');
    expect(requests[0].responseType).toBeUndefined();
    expect(requests[0].maxContentLength).toBe(68 * 1024 * 1024);
    expect(requests[0].timeout).toBe(CacheConfig.apiTimeoutMs);
  });
});

describe('a document that was not read', () => {
  const bad = DOCUMENT_FOLDER + NAMES[3];
  const made = (parts: DocumentParts): string => capDocument(NAMES[3], parts);

  it.each<[string, Reply, 'unusable' | 'refused' | 'unreachable']>([
    ['a 500', { status: 500 }, 'unreachable'],
    ['a 429', { status: 429 }, 'unreachable'],
    ['a 404', { status: 404 }, 'refused'],
    ['a 301', { status: 301 }, 'refused'],
    ['a timeout', { code: 'ECONNABORTED' }, 'unreachable'],
    ['a refused connection', { code: 'ECONNREFUSED' }, 'unreachable'],
    ['an error with no text', { throws: new Error('') }, 'unreachable'],
    ['broken XML', '<alert><identifier>SENTINEL</alert>', 'unusable'],
    ['an HTML page', '<!DOCTYPE html><html><body>SENTINEL</body></html>', 'unusable'],
    ['a JSON body', '{"error":"SENTINEL"}', 'unusable'],
    ['an empty body', '', 'unusable'],
    ['no identifier', made({ without: 'identifier' }), 'unusable'],
    ['no info', made({ without: 'info' }), 'unusable']
  ])('is counted and asked again: %s', async (_label, reply, fault) => {
    const replies = { ...madeReplies(NAMES), [bad]: reply };
    const { service, paths, requests } = exchange(replies);

    const first = await service.getWarnings('nl');
    expect(first).toHaveLength(9);
    expect(first.unreadableCount).toBe(1);
    expect(first.documentOutcomes).toEqual(outcomes({ loaded: 9, [fault]: 1 }));
    // Asked once: no retry ladder for a document.
    expect(paths()).toHaveLength(11);
    expect(warn).toHaveBeenCalledTimes(1);

    // The list was not kept, so the next call asks for it and for this document only.
    requests.length = 0;
    replies[bad] = capDocument(NAMES[3]);
    const second = await service.getWarnings('nl');
    expect(paths()).toEqual([INDEX_PATH, bad]);
    expect(second).toHaveLength(10);
    expect(second).not.toHaveProperty('unreadableCount');

    // Now it is whole, and kept.
    requests.length = 0;
    expect(await service.getWarnings('nl')).toHaveLength(10);
    expect(paths()).toEqual([]);
  });

  it('is counted for a link that is refused, and the list is not kept', async () => {
    const replies = madeReplies(NAMES);
    replies[INDEX_PATH] = shortList([...NAMES, { name: 'x', link: 'https://example.org/x' }]);
    const { service, paths, requests } = exchange(replies);
    const list = await service.getWarnings('nl');
    expect(list).toHaveLength(10);
    expect(list.unreadableCount).toBe(1);
    expect(list.documentOutcomes).toEqual(outcomes({ loaded: 10, refused: 1 }));
    requests.length = 0;
    await service.getWarnings('nl');
    expect(paths()).toEqual([INDEX_PATH]);
  });

  it('gives a counted answer, not an error, when none could be read', async () => {
    const { service } = exchange({ [INDEX_PATH]: shortList(NAMES) });
    const list = await service.getWarnings('nl');
    expect(list).toHaveLength(0);
    expect(list.unreadableCount).toBe(10);
  });
});

describe('a document that is not the one the list names', () => {
  const path = `${DOCUMENT_FOLDER}doc-3`;

  it('is shown, counted and not kept', async () => {
    const replies = { ...madeReplies(NAMES), [path]: capDocument('other') };
    const set = vi.spyOn(Cache.prototype, 'set');
    const { service, paths, requests } = exchange(replies);
    const first = await service.getWarnings('nl');
    // Nine documents are written, never this one, and not the list.
    expect(set.mock.calls.map(([, value]) => (value as { event?: string }).event).sort()).toEqual(
      NAMES.filter(name => name !== 'doc-3').map(name => `Wind ${name}`)
    );
    expect(events(first)).toContain('Wind other');
    expect(first).toHaveLength(10);
    expect(first.unreadableCount).toBe(1);
    expect(first.documentOutcomes).toEqual(outcomes({ loaded: 9, unusable: 1 }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'MeteoAlarm warnings could not be read',
      expect.objectContaining({ country: 'nl', count: 1, unusable: 1, notTheOneNamed: 1, securityEvent: true })
    );
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/doc-3|other|NL\.|https?:/);

    // Neither the list nor this document was kept.
    requests.length = 0;
    replies[path] = capDocument('doc-3');
    const second = await service.getWarnings('nl');
    expect(paths()).toEqual([INDEX_PATH, path]);
    expect(events(second)).toContain('Wind doc-3');
    expect(events(second)).not.toContain('Wind other');
    expect(second).not.toHaveProperty('unreadableCount');
  });

  it('is counted when it is a copy of another document of the list', async () => {
    const { service } = exchange({ ...madeReplies(NAMES), [path]: capDocument('doc-4') });
    const list = await service.getWarnings('nl');
    expect(list).toHaveLength(9);
    expect(list.unreadableCount).toBe(1);
  });

  it('is counted when the document is over, and holds no warning to show', async () => {
    const over = capDocument('other', { expires: '2026-12-24T10:00:00+00:00' });
    const { service } = exchange({ ...madeReplies(NAMES), [path]: over });
    const list = await service.getWarnings('nl');
    expect(list).toHaveLength(9);
    expect(list.unreadableCount).toBe(1);
  });

  it.each([
    ['another version', 'NL.doc-3_6'],
    ['another case', 'nl.doc-3']
  ])('is told by the whole text: %s', async (_label, identifier) => {
    const replies = madeReplies(NAMES);
    replies[INDEX_PATH] = shortList(NAMES.map(name => (name === 'doc-3' ? { name, identifier } : name)));
    const list = await exchange(replies).service.getWarnings('nl');
    expect(list).toHaveLength(10);
    expect(list.unreadableCount).toBe(1);
  });

  it('is what an entry with no identifier gets, because nothing proves the document', async () => {
    const replies = madeReplies(NAMES);
    replies[INDEX_PATH] = shortList(NAMES.map(name => (name === 'doc-3' ? { name, identifier: null } : name)));
    const { service, paths, requests } = exchange(replies);
    const list = await service.getWarnings('nl');
    expect(list).toHaveLength(10);
    expect(list.unreadableCount).toBe(1);
    requests.length = 0;
    await service.getWarnings('nl');
    expect(paths()).toEqual([INDEX_PATH, path]);
  });

  it('counts each other warning that the list names under one link', async () => {
    const replies = madeReplies(['a', 'b']);
    const link = `https://feeds.meteoalarm.org${DOCUMENT_FOLDER}a`;
    replies[INDEX_PATH] = shortList(['a', 'b', { name: 'a-2', link, identifier: 'NL.second' }]);
    const list = await exchange(replies).service.getWarnings('nl');
    expect(list).toHaveLength(2);
    expect(list.unreadableCount).toBe(1);
    expect(list.documentOutcomes).toEqual(outcomes({ loaded: 2, unusable: 1 }));
  });

  describe('in the cache', () => {
    /** Every document is kept; six minutes later the list names another warning under the link of `doc-3`. */
    async function renamed() {
      const replies = madeReplies(NAMES);
      const made = exchange(replies);
      await made.service.getWarnings('nl');
      vi.setSystemTime(SAVED_AT.getTime() + 6 * MINUTE);
      replies[INDEX_PATH] = shortList(NAMES.map(name => (name === 'doc-3' ? { name, identifier: 'NL.new' } : name)));
      made.requests.length = 0;
      return { ...made, replies };
    }

    it('is asked for again, and replaced by the one the list names', async () => {
      const { service, paths, replies } = await renamed();
      replies[path] = capDocument('new');
      const list = await service.getWarnings('nl');
      expect(paths()).toEqual([INDEX_PATH, path]);
      expect(events(list)).toContain('Wind new');
      expect(events(list)).not.toContain('Wind doc-3');
      expect(list).not.toHaveProperty('unreadableCount');
    });

    it('is still shown, and counted, when the request for the new one fails', async () => {
      const { service, replies } = await renamed();
      replies[path] = { status: 500 };
      const list = await service.getWarnings('nl');
      expect(events(list)).toContain('Wind doc-3');
      expect(list).toHaveLength(10);
      expect(list.unreadableCount).toBe(1);
      expect(list.documentOutcomes).toEqual(outcomes({ loaded: 9, unreachable: 1 }));
    });
  });
});

describe('the limits', () => {
  it('reads 1,000 of 1,001 documents, the most severe ones, and counts the other', async () => {
    const names = Array.from({ length: 1_001 }, (_, i) => `doc-${i}`);
    const replies = madeReplies(names);
    replies[INDEX_PATH] = shortList(names.map(name => ({ name, severity: name === 'doc-1000' ? 'Extreme' : 'Minor' })));
    const { service, paths } = exchange(replies);
    const list = await service.getWarnings('nl');
    expect(paths()).toHaveLength(1_001);
    expect(paths()[1]).toBe(`${DOCUMENT_FOLDER}doc-1000`);
    expect(paths()).not.toContain(`${DOCUMENT_FOLDER}doc-999`);
    expect(list).toHaveLength(1_000);
    expect(list.unreadableCount).toBe(1);
    expect(list.documentOutcomes).toEqual(outcomes({ loaded: 1_000, unsettled: 1 }));
  });

  it('over the limit, reads a warning of unknown severity and leaves out a mild one', async () => {
    const names = Array.from({ length: 1_001 }, (_, i) => `doc-${i}`);
    const replies = madeReplies(names);
    replies[INDEX_PATH] = shortList(names.map(name => ({ name, severity: name === 'doc-1000' ? 'Odd' : 'Minor' })));
    const { service } = exchange(replies);
    const list = await service.getWarnings('nl');
    // Read first, and still at its old place in the answer: the last.
    expect(list.at(-1)?.event).toBe('Wind doc-1000');
    expect(events(list)).not.toContain('Wind doc-999');
    expect(list.unreadableCount).toBe(1);
  });

  it('starts no document 20 s after the refresh began', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `doc-${i}`);
    const replies = madeReplies(names);
    for (const name of names) {
      replies[DOCUMENT_FOLDER + name] = { status: 200, body: capDocument(name), delay: 5_000 };
    }
    const { service, paths } = exchange(replies);
    // Starts at 0, 5, 10 and 15 s, six each; at 20 s none.
    const list = await during(21_000, service.getWarnings('nl'));
    expect(paths()).toHaveLength(25);
    expect(list).toHaveLength(24);
    expect(list.unreadableCount).toBe(6);
    expect(list.documentOutcomes).toEqual(outcomes({ loaded: 24, unsettled: 6 }));
  });

  it('counts the time of the list, but still takes the documents that it holds', async () => {
    const replies = madeReplies(NAMES);
    const { service, paths, requests } = exchange(replies);
    await service.getWarnings('nl');
    vi.setSystemTime(SAVED_AT.getTime() + 6 * MINUTE);
    replies[INDEX_PATH] = { status: 200, body: shortList([...NAMES, 'new']), delay: 21_000 };
    replies[`${DOCUMENT_FOLDER}new`] = capDocument('new');
    requests.length = 0;
    const list = await during(22_000, service.getWarnings('nl'));
    expect(paths()).toEqual([INDEX_PATH]);
    expect(list).toHaveLength(10);
    expect(list.documentOutcomes).toEqual(outcomes({ loaded: 10, unsettled: 1 }));

    // Not kept.
    replies[INDEX_PATH] = shortList([...NAMES, 'new']);
    expect(await service.getWarnings('nl')).toHaveLength(11);
  });

  it('counts every document when the list alone takes 21 s', async () => {
    const replies = madeReplies(NAMES);
    replies[INDEX_PATH] = { status: 200, body: shortList(NAMES), delay: 21_000 };
    const { service, paths } = exchange(replies);
    const list = await during(22_000, service.getWarnings('nl'));
    expect(paths()).toEqual([INDEX_PATH]);
    expect(list).toHaveLength(0);
    expect(list.unreadableCount).toBe(10);
  });
});

describe('what is kept', () => {
  it('writes the list for 5 minutes and each document for 24 hours', async () => {
    const set = vi.spyOn(Cache.prototype, 'set');
    const { service } = exchange(madeReplies(['a', 'b']));
    await service.getWarnings('nl');
    expect(set.mock.calls.map(([, , ttl]) => ttl)).toEqual([86_400_000, 86_400_000, 300_000]);
    expect(service.getCacheStats()).toMatchObject({ size: 3 });
    service.clearCache();
    expect(service.getCacheStats()).toMatchObject({ size: 0 });
  });

  it('asks for the list only, after 5 minutes', async () => {
    const { service, paths, requests } = exchange(madeReplies(NAMES));
    await service.getWarnings('nl');
    requests.length = 0;
    vi.setSystemTime(SAVED_AT.getTime() + 4 * MINUTE);
    await service.getWarnings('nl');
    expect(paths()).toEqual([]);
    vi.setSystemTime(SAVED_AT.getTime() + 6 * MINUTE);
    expect(await service.getWarnings('nl')).toHaveLength(10);
    expect(paths()).toEqual([INDEX_PATH]);
  });

  it('counts a warning with an unreadable status, and asks for that document again', async () => {
    const replies = madeReplies(NAMES);
    replies[`${DOCUMENT_FOLDER}doc-3`] = capDocument('doc-3', { status: 'Actuol' });
    const { service, paths, requests } = exchange(replies);
    const list = await service.getWarnings('nl');
    expect(list).toHaveLength(9);
    expect(list.unreadableCount).toBe(1);
    expect(list.documentOutcomes).toEqual(outcomes({ loaded: 10 }));
    // The list was read whole, so it is kept; the count is made at each read.
    requests.length = 0;
    expect((await service.getWarnings('nl')).unreadableCount).toBe(1);
    expect(paths()).toEqual([]);

    vi.setSystemTime(SAVED_AT.getTime() + 6 * MINUTE);
    replies[`${DOCUMENT_FOLDER}doc-3`] = capDocument('doc-3');
    expect(await service.getWarnings('nl')).toHaveLength(10);
    expect(paths()).toEqual([INDEX_PATH, `${DOCUMENT_FOLDER}doc-3`]);
  });

  it('holds all documents of a list with a small CACHE_MAX_SIZE', async () => {
    config.maxSize = 100;
    const names = Array.from({ length: 150 }, (_, i) => `doc-${i}`);
    const { service, paths, requests } = exchange(madeReplies(names));
    await service.getWarnings('nl');
    vi.setSystemTime(SAVED_AT.getTime() + 6 * MINUTE);
    requests.length = 0;
    expect(await service.getWarnings('nl')).toHaveLength(150);
    expect(paths()).toEqual([INDEX_PATH]);
  });

  it('keeps nothing with the cache off, and still shares a running refresh', async () => {
    config.enabled = false;
    const set = vi.spyOn(Cache.prototype, 'set');
    const { service, paths } = exchange(madeReplies(NAMES));
    await Promise.all([service.getWarnings('nl'), service.getWarnings('nl')]);
    expect(paths()).toHaveLength(11);
    await service.getWarnings('nl');
    expect(paths()).toHaveLength(22);
    expect(set).not.toHaveBeenCalled();
    expect(service.getCacheStats()).toMatchObject({ size: 0 });
  });

  it('drops a warning that ends while the list is kept', async () => {
    const replies = madeReplies(['a', 'b']);
    replies[`${DOCUMENT_FOLDER}a`] = capDocument('a', { expires: '2026-12-24T10:22:00+00:00' });
    const { service, paths, requests } = exchange(replies);
    expect(events(await service.getWarnings('nl'))).toEqual(['Wind a', 'Wind b']);
    requests.length = 0;
    vi.setSystemTime(new Date('2026-12-24T10:23:00Z'));
    expect(events(await service.getWarnings('nl'))).toEqual(['Wind b']);
    expect(paths()).toEqual([]);
  });

  it('keeps an expired warning in the kept list, so that only the read judges it', async () => {
    const replies = madeReplies(['a']);
    replies[`${DOCUMENT_FOLDER}a`] = capDocument('a', { expires: '2026-12-24T10:19:00+00:00' });
    const set = vi.spyOn(Cache.prototype, 'set');
    const { service } = exchange(replies);
    expect(await service.getWarnings('nl')).toHaveLength(0);
    expect(set.mock.calls.at(-1)?.[1]).toHaveLength(1);
  });

  it('reads a kept list again when its own time passes 3 hours', async () => {
    const old = '2026-12-24T07:21:00Z';
    const replies = madeReplies(NAMES, old);
    const { service, paths, requests } = exchange(replies);
    expect(await service.getWarnings('nl')).toHaveLength(10);
    requests.length = 0;

    vi.setSystemTime(SAVED_AT.getTime() + 2 * MINUTE);
    expect(await messageOf(service.getWarnings('nl'))).toBe(
      `MeteoAlarm's list for the Netherlands is out of date.${KNMI_ENDING}`
    );
    expect(paths()).toEqual([INDEX_PATH]);

    replies[INDEX_PATH] = shortList(NAMES, '2026-12-24T10:20:30Z');
    const list = await service.getWarnings('nl');
    expect(list).toHaveLength(10);
    expect(list.listUpdated).toBe('2026-12-24T10:20:30Z');
  });
});

describe('callers at the same time', () => {
  it('share one refresh', async () => {
    const { service, paths } = exchange(savedReplies());
    const lists = await Promise.all([1, 2, 3].map(() => service.getWarnings('nl')));
    expect(paths()).toHaveLength(11);
    expect(lists.map(list => list.length)).toEqual([10, 10, 10]);
  });

  it('a caller with a spent budget gets the timeout and starts nothing', async () => {
    const { service, paths } = exchange(savedReplies());
    expect(await messageOf(runWithToolBudget(0, () => service.getWarnings('nl')))).toBe(
      `MeteoAlarm request timed out.${KNMI_ENDING}`
    );
    expect(paths()).toEqual([]);
  });

  it('a caller whose budget ends while it waits gets the timeout, and the refresh goes on', async () => {
    const replies = savedReplies();
    replies[INDEX_PATH] = { status: 200, body: fixture('index.xml'), delay: 5_000 };
    const { service, requests } = exchange(replies);
    let answer = '';
    void runWithToolBudget(55_000, async () => {
      await new Promise(resolve => setTimeout(resolve, 54_000));
      answer = await messageOf(service.getWarnings('nl'));
    });
    await vi.advanceTimersByTimeAsync(54_900);
    expect(answer).toBe('');
    await vi.advanceTimersByTimeAsync(200);
    expect(answer).toBe(`MeteoAlarm request timed out.${KNMI_ENDING}`);

    await vi.advanceTimersByTimeAsync(5_000);
    requests.length = 0;
    expect(await service.getWarnings('nl')).toHaveLength(10);
    expect(requests).toHaveLength(0);
  });
});

describe('a list that fails is an error with the KNMI pages', () => {
  it.each<[string, Reply, string, number]>([
    ['a 404', { status: 404 }, 'MeteoAlarm API returned status 404.', 1],
    ['a 406', { status: 406 }, 'MeteoAlarm API returned status 406.', 1],
    ['a 429, after the ladder', { status: 429 }, 'MeteoAlarm API rate limit exceeded.', 4],
    ['a 503, after the ladder', { status: 503 }, 'MeteoAlarm API server error (status 503).', 4],
    ['a timeout', { code: 'ECONNABORTED' }, 'MeteoAlarm request timed out.', 1],
    ['an error with no text', { throws: new Error('') }, 'MeteoAlarm request failed.', 1],
    ['an HTML page', '<!DOCTYPE html><html><body>SENTINEL</body></html>', 'MeteoAlarm feed returned an unexpected shape.', 1],
    ['a JSON body', '{"warnings":[]}', 'MeteoAlarm feed returned an unexpected shape.', 1],
    ['an empty body', '', 'MeteoAlarm feed returned an unexpected shape.', 1],
    ['a body with no end', fixture('index.xml').slice(0, 20_000), 'MeteoAlarm feed returned an unexpected shape.', 1],
    ['a list 3 h 1 min old', shortList([], '2026-12-24T07:19:00Z'), "MeteoAlarm's list for the Netherlands is out of date.", 1]
  ])('%s', async (_label, reply, text, requested) => {
    const { service, paths } = exchange({ ...savedReplies(), [INDEX_PATH]: reply });
    const call = messageOf(service.getWarnings('nl'));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await call).toBe(text + KNMI_ENDING);
    expect(paths()).toEqual(Array.from({ length: requested }, () => INDEX_PATH));
    // Never kept: the next call asks again and can succeed.
    expect(service.getCacheStats()).toMatchObject({ size: 0 });
  });

  it.each<[string, Reply, string]>([
    ['a timeout', { code: 'ECONNABORTED' }, 'MeteoAlarm request timed out'],
    ['a 404', { status: 404 }, 'MeteoAlarm API returned status 404'],
    ['a wrong body', '{}', 'MeteoAlarm feed returned an unexpected shape']
  ])('another country keeps its text: %s', async (_label, reply, text) => {
    const { service } = exchange({ '/api/v1/warnings/feeds-germany': reply });
    expect(await messageOf(service.getWarnings('de'))).toBe(text);
  });
});

describe('logs', () => {
  it('name counts and reasons, never a link or upstream text', async () => {
    const names = [...NAMES, 'SENTINEL-doc'];
    const replies = madeReplies(names);
    replies[INDEX_PATH] = shortList([
      ...NAMES,
      { name: 'SENTINEL-doc', identifier: 'NL.SENTINEL' },
      { name: 'SENTINEL-id', link: 'https://SENTINEL.example.org/x' }
    ]);
    replies[`${DOCUMENT_FOLDER}doc-0`] = { code: 'ECONNRESET' };
    replies[`${DOCUMENT_FOLDER}doc-1`] = '<SENTINEL>';
    replies[`${DOCUMENT_FOLDER}SENTINEL-doc`] = capDocument('SENTINEL', { status: 'SENTINEL' });
    const { service } = exchange(replies);
    const list = await service.getWarnings('nl');
    expect(list.unreadableCount).toBe(4);
    expect(warn).toHaveBeenCalledWith('MeteoAlarm warnings could not be read', {
      country: 'nl',
      count: 3,
      total: 12,
      failed: 1,
      unusable: 1,
      overLimit: 0,
      notStarted: 0,
      link: 1,
      securityEvent: true
    });

    replies[INDEX_PATH] = '<SENTINEL/>';
    expect(await messageOf(service.getWarnings('nl'))).not.toContain('SENTINEL');
    expect(warn).toHaveBeenCalledWith('MeteoAlarm list refused', { country: 'nl', reason: 'shape', securityEvent: true });

    const lines = JSON.stringify([warn, info, error].flatMap(spy => spy.mock.calls));
    expect(lines).not.toMatch(/SENTINEL|https?:|doc-0/i);
  });
});
