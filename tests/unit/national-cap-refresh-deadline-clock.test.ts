/**
 * A national CAP refresh ends at its 40 s deadline by the clock, also when the timer that marks the
 * deadline is late (a busy event loop, G293). No further document or polygon is taken up after it, a warning
 * that has already loaded is still shown, and a list cut short behind an index retry is not cached.
 *
 * The timers are fake and are not advanced in the clock rows: only `performance.now` moves, inside a
 * fake answer. `documentFetchConcurrency` is 1, because the default of six workers would have asked
 * for every document of a small list before the clock moves.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

// CacheConfig reads this at import.
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  return { mockGet: vi.fn(), savedCacheEnabled: saved };
});

afterAll(() => {
  if (savedCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = savedCacheEnabled;
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let onRejected: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          (mockGet(...args) as Promise<unknown>).catch((error: unknown) => {
            if (onRejected) return onRejected(error);
            throw error;
          }),
        interceptors: {
          response: { use: (_ok: unknown, bad: (error: unknown) => Promise<never>) => { onRejected = bad; } }
        }
      };
    })
  }
}));

import { NationalCapService } from '../../src/services/nationalCap.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed, NationalCapResult } from '../../src/types/cap.js';

const HOST = 'https://cap.example.invalid';
const INDEX_URL = `${HOST}/feed/index.xml`;
const docUrl = (n: number): string => `${HOST}/feed/doc-${n}.xml`;
const polygonUrl = (n: number): string => `${HOST}/feed/polygon-${n}.xml`;
const COUNT = 3;

const FEED: NationalCapFeed = {
  name: 'Example',
  indexUrl: INDEX_URL,
  indexKind: 'rss',
  polygonSource: 'none',
  preferLanguage: 'en',
  publisher: 'Example Service',
  attribution: 'Example Service',
  allowedHosts: ['cap.example.invalid'],
  allowedPathPrefixes: ['/feed/'],
  documentFetchConcurrency: 1
};
const LINKED_FEED: NationalCapFeed = { ...FEED, polygonSource: 'linked-parameter' };

const INDEX =
  '<?xml version="1.0"?><rss version="2.0"><channel><title>Alerts</title>' +
  Array.from({ length: COUNT }, (_, n) => `<item><title>t</title><guid>g-${n}</guid><link>${docUrl(n)}</link></item>`).join('') +
  '</channel></rss>';

const docXml = (n: number): string =>
  '<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
  `<identifier>id-${n}</identifier><sender>office</sender><sent>2026-12-25T00:00:00+00:00</sent>` +
  '<status>Actual</status><msgType>Alert</msgType><scope>Public</scope>' +
  '<info><language>en</language><category>Met</category><event>Rain</event><urgency>Expected</urgency>' +
  '<severity>Moderate</severity><certainty>Likely</certainty><expires>2099-01-01T00:00:00+00:00</expires>' +
  `<headline>warning ${n}</headline><parameter><valueName>Polygon URL</valueName><value>${polygonUrl(n)}</value></parameter>` +
  '<area><areaDesc>Somewhere</areaDesc></area></info></alert>';

/** What the refresh clock reads on top of the fake clock, which only `advance…` moves. */
let stall = 0;
/** Run as each URL is answered. */
let onAnswer: (url: string) => void | Promise<void>;
/** Statuses for the first index requests; the index is healthy after them. */
let indexFailures: number[];

const asked = (url: string): number => mockGet.mock.calls.filter(call => call[0] === url).length;
const askedDocs = (): number => Array.from({ length: COUNT }, (_, n) => asked(docUrl(n))).reduce((a, b) => a + b, 0);
const askedPolygons = (): number => Array.from({ length: COUNT }, (_, n) => asked(polygonUrl(n))).reduce((a, b) => a + b, 0);
const headlines = (result: NationalCapResult): Array<string | undefined> => result.warnings.map(warning => warning.headline);

const makeService = (feed: NationalCapFeed = FEED): NationalCapService =>
  new NationalCapService({ feeds: { xx: feed }, now: () => new Date('2026-12-25T01:00:00Z'), backoffJitter: () => 0 });

/** Passes the deadline by the clock and leaves its timer pending. */
const passDeadline = (): void => { stall = 41_000; };

beforeEach(() => {
  vi.useFakeTimers();
  stall = 0;
  onAnswer = () => undefined;
  indexFailures = [];
  const fakeNow = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => fakeNow() + stall);
  mockGet.mockReset();
  mockGet.mockImplementation(async (url: string, config?: { signal?: AbortSignal }) => {
    if (config?.signal?.aborted) throw { code: 'ERR_CANCELED', message: 'canceled' };
    if (url === INDEX_URL) {
      const status = indexFailures.shift();
      if (status !== undefined) throw { response: { status } };
      await onAnswer(url);
      return { data: INDEX, status: 200 };
    }
    for (let n = 0; n < COUNT; n++) {
      if (url === docUrl(n)) {
        await onAnswer(url);
        return { data: docXml(n), status: 200 };
      }
    }
    throw { response: { status: 404 } };
  });
  for (const method of ['info', 'warn', 'error'] as const) vi.spyOn(logger, method).mockImplementation(() => undefined);
});

afterEach(() => {
  // The spy first, so that the faked function is not put back over the real one.
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the clock passes 40 s and the timer has not fired', () => {
  it('inside a document answer: no further document is asked for, and the loaded warning is shown', async () => {
    onAnswer = url => { if (url === docUrl(0)) passDeadline(); };
    const result = await makeService().getWarnings('xx');
    expect(askedDocs()).toBe(1);
    expect(headlines(result)).toEqual(['warning 0']);
    expect(result.unavailableCount).toBe(COUNT - 1);
  });

  it('inside the index answer: no document is asked for, and every entry counts as unavailable', async () => {
    onAnswer = url => { if (url === INDEX_URL) passDeadline(); };
    const result = await makeService().getWarnings('xx');
    expect(askedDocs()).toBe(0);
    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(COUNT);
  });

  it('inside the last document answer: no polygon is asked for, and each warning is listed without its area', async () => {
    onAnswer = url => { if (url === docUrl(COUNT - 1)) passDeadline(); };
    const result = await makeService(LINKED_FEED).getWarnings('xx');
    expect(askedDocs()).toBe(COUNT);
    expect(askedPolygons()).toBe(0);
    expect(headlines(result)).toEqual(['warning 0', 'warning 1', 'warning 2']);
    expect(result.warnings.every(warning => warning.polygonUnavailable === true)).toBe(true);
    expect(result.unavailableCount).toBe(0);
  });

  it('after an index retry: the cut list is not cached, so the next call reads the index again', async () => {
    indexFailures = [503];
    onAnswer = url => { if (url === docUrl(0)) passDeadline(); };
    const service = makeService();
    const pending = service.getWarnings('xx');
    // The backoff before the retry; far from the 40 s of the timer.
    await vi.advanceTimersByTimeAsync(1_000);
    const first = await pending;
    expect(first.unavailableCount).toBe(COUNT - 1);
    expect(asked(INDEX_URL)).toBe(2);

    onAnswer = () => undefined;
    const second = await service.getWarnings('xx');
    expect(asked(INDEX_URL)).toBe(3);
    expect(second.unavailableCount).toBe(0);
    expect(headlines(second)).toHaveLength(COUNT);
  });
});

describe('controls', () => {
  it('with the timer on time, the same case ends the same way and drops the late document', async () => {
    onAnswer = async url => {
      if (url === docUrl(1)) await new Promise(resolve => setTimeout(resolve, 41_000));
    };
    const pending = makeService().getWarnings('xx');
    await vi.advanceTimersByTimeAsync(42_000);
    const result = await pending;
    expect(askedDocs()).toBe(2);
    expect(headlines(result)).toEqual(['warning 0']);
    expect(result.unavailableCount).toBe(COUNT - 1);
  });

  it('a refresh that ends in time is complete, and is cached, also after an index retry', async () => {
    indexFailures = [503];
    onAnswer = url => { if (url === docUrl(0)) stall = 30_000; };
    const service = makeService();
    const pending = service.getWarnings('xx');
    await vi.advanceTimersByTimeAsync(1_000);
    const first = await pending;
    expect(first.unavailableCount).toBe(0);
    expect(headlines(first)).toHaveLength(COUNT);
    await service.getWarnings('xx');
    expect(asked(INDEX_URL)).toBe(2);
  });
});
