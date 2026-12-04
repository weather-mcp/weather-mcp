/**
 * National CAP document outcomes are typed and counted by kind (plan national-cap-document-outcome, T1).
 *
 * Every row drives `getWarnings`, never a private method (G45), and asserts both
 * `documentOutcomes` and `unavailableCount`: the split is new, the total is not. The cause of a
 * failure decides its kind by which step failed — the fetch (`unreachable`, except an oversize
 * body, which arrived and was refused) or the parse (`unusable`) — never by message text.
 *
 * The axios mock and the fixtures are trimmed copies of national-cap-service.test.ts, which does
 * not export them. The service is built before fake timers are turned on (G133), and every clock
 * advance is start-advance-await.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          mockGet(...args).catch((error: unknown) => {
            if (errorInterceptor) {
              return errorInterceptor(error);
            }
            throw error;
          }),
        interceptors: {
          response: {
            use: (_onFulfilled: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
            }
          }
        }
      };
    })
  }
}));

import { NationalCapService } from '../../src/services/nationalCap.js';
import { CacheConfig } from '../../src/config/cache.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed, NationalCapResult } from '../../src/types/cap.js';

const FEED: NationalCapFeed = {
  name: 'India',
  indexUrl: 'https://sachet.ndma.gov.in/cap_public_website/rss/rss_india.xml',
  indexKind: 'rss',
  polygonSource: 'linked-parameter',
  preferLanguage: 'en',
  publisher: 'NDMA SACHET',
  attribution:
    'NDMA SACHET (National Disaster Management Authority, Government of India) — public domain',
  allowedHosts: ['sachet.ndma.gov.in'],
  allowedPathPrefixes: ['/cap_public_website/']
};

const TEST_FEEDS: Record<string, NationalCapFeed> = { in: FEED };

const FUTURE = '2099-01-01T00:00:00+00:00';
const START = new Date('2026-08-23T00:00:00Z');

function docUrl(name: string): string {
  return `https://sachet.ndma.gov.in/cap_public_website/${name}`;
}

/** An RSS index. `link: ''` is an entry normalisation drops (no document URL). */
function rssIndex(items: Array<{ guid: string; link: string }>): string {
  const itemsXml = items
    .map(i => `<item><guid isPermaLink="false">${i.guid}</guid><link>${i.link}</link></item>`)
    .join('');
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Test</title>${itemsXml}</channel></rss>`;
}

/** A SACHET-shaped document. `identifier` has no default: `''` is the no-identifier fixture (G95). */
function sachetDoc(identifier: string): string {
  return `<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">
<cap:identifier>${identifier}</cap:identifier>
<cap:sender>Test-SDMA</cap:sender>
<cap:sent>2026-08-23T00:00:00+00:00</cap:sent>
<cap:status>Actual</cap:status>
<cap:msgType>Alert</cap:msgType>
<cap:scope>Public</cap:scope>
<cap:info>
<cap:language>en</cap:language>
<cap:event>Flood Warning</cap:event>
<cap:urgency>Expected</cap:urgency>
<cap:severity>Moderate</cap:severity>
<cap:certainty>Possible</cap:certainty>
<cap:expires>${FUTURE}</cap:expires>
<cap:headline>Test headline ${identifier}</cap:headline>
<cap:area>
<cap:areaDesc>Test District</cap:areaDesc>
</cap:area>
</cap:info>
</cap:alert>`;
}

function ok(data: string) {
  return Promise.resolve({ data, status: 200 });
}

/** A request that never answers (the mock ignores the abort signal, as a stuck socket would). */
function hang(): Promise<never> {
  return new Promise<never>(() => undefined);
}

type Responder = () => Promise<unknown>;

/** Route the index and each document URL to its responder; anything else is a test bug. */
function route(indexXml: string, docs: Record<string, Responder>): void {
  mockGet.mockImplementation((url: string) => {
    if (url === FEED.indexUrl) return ok(indexXml);
    const responder = docs[url];
    if (responder) return responder();
    return Promise.reject(new Error(`unexpected url: ${url}`));
  });
}

function countCalls(url: string): number {
  return (mockGet.mock.calls as unknown as Array<[string]>).filter(c => c[0] === url).length;
}

function outcomes(loaded: number, unusable: number, unreachable: number, unsettled: number) {
  return { loaded, unusable, unreachable, unsettled };
}

/** One document entry in an index, with its own responder. */
interface DocCase {
  guid: string;
  link: string;
  respond: Responder;
}

/** The index of `cases`, each routed to its responder. */
function routeCases(cases: DocCase[]): void {
  route(
    rssIndex(cases.map(c => ({ guid: c.guid, link: c.link }))),
    Object.fromEntries(cases.map(c => [c.link, c.respond]))
  );
}

/** Start, advance the fake clock, then await: a hang shows as a count, never as a timeout (G133). */
async function settle<T>(promise: Promise<T>, ms: number): Promise<T> {
  const caught = promise.then(
    value => ({ value }),
    (error: unknown) => ({ error })
  );
  await vi.advanceTimersByTimeAsync(ms);
  const outcome = await caught;
  if ('error' in outcome) throw outcome.error;
  return outcome.value;
}

describe('NationalCapService — document outcomes by kind', () => {
  let service: NationalCapService;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mockGet.mockReset();
    // Built before fake timers (G133): the cache's cleanup interval stays a real, unref'd timer.
    service = new NationalCapService({
      feeds: TEST_FEEDS,
      now: () => new Date(),
      backoffJitter: () => 0.5
    });
    vi.useFakeTimers();
    vi.setSystemTime(START);
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function warnMessages(): string[] {
    return (warnSpy.mock.calls as unknown as Array<[string]>).map(c => c[0]);
  }

  describe('unusable: a body arrived and could not be used', () => {
    it('(a) a document URL off the allowlist', async () => {
      const offList = 'https://evil.example.com/cap_public_website/a';
      routeCases([{ guid: 'A', link: offList, respond: () => ok(sachetDoc('A')) }]);

      const result = await service.getWarnings('in');

      expect(result.documentOutcomes).toEqual(outcomes(0, 1, 0, 0));
      expect(result.unavailableCount).toBe(1);
      expect(countCalls(offList)).toBe(0);
      expect(warnMessages()).toContain('National CAP document URL outside the feed allowlist');
    });

    it('(b) an oversize document (ERR_BAD_RESPONSE with a maxContentLength message)', async () => {
      const link = docUrl('big');
      routeCases([
        {
          guid: 'B',
          link,
          respond: () =>
            Promise.reject({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 4000000 exceeded' })
        }
      ]);

      const result = await service.getWarnings('in');

      expect(result.documentOutcomes).toEqual(outcomes(0, 1, 0, 0));
      expect(result.unavailableCount).toBe(1);
      // The same warn line and message as before the mark existed.
      expect(warnSpy).toHaveBeenCalledWith('National CAP document unavailable', {
        country: 'in',
        reason: 'NDMA SACHET alert feed response too large'
      });
    });

    it('(c) a document that is not well-formed XML', async () => {
      const link = docUrl('broken');
      routeCases([{ guid: 'C', link, respond: () => ok('<cap:alert><unclosed>') }]);

      const result = await service.getWarnings('in');

      expect(result.documentOutcomes).toEqual(outcomes(0, 1, 0, 0));
      expect(result.unavailableCount).toBe(1);
      expect(warnMessages()).toContain('National CAP document unavailable');
    });

    it('(d) a well-formed CAP document with no identifier', async () => {
      const link = docUrl('noid');
      routeCases([{ guid: 'D', link, respond: () => ok(sachetDoc('')) }]);

      const result = await service.getWarnings('in');

      expect(result.documentOutcomes).toEqual(outcomes(0, 1, 0, 0));
      expect(result.unavailableCount).toBe(1);
      expect(warnMessages()).toContain('National CAP document had an unusable shape');
    });
  });

  describe('unreachable: the fetch failed', () => {
    it('(e) ECONNABORTED', async () => {
      const link = docUrl('slow');
      routeCases([{ guid: 'E', link, respond: () => Promise.reject({ code: 'ECONNABORTED' }) }]);

      const result = await service.getWarnings('in');

      expect(result.documentOutcomes).toEqual(outcomes(0, 0, 1, 0));
      expect(result.unavailableCount).toBe(1);
      expect(countCalls(link)).toBe(1);
    });

    it('(f) a 5xx on both attempts', async () => {
      const link = docUrl('down');
      routeCases([
        { guid: 'F', link, respond: () => Promise.reject({ response: { status: 503 } }) }
      ]);

      const result = await service.getWarnings('in');

      expect(result.documentOutcomes).toEqual(outcomes(0, 0, 1, 0));
      expect(result.unavailableCount).toBe(1);
      expect(countCalls(link)).toBe(2);
    });

    it('(g) ECONNREFUSED', async () => {
      const link = docUrl('refused');
      routeCases([{ guid: 'G', link, respond: () => Promise.reject({ code: 'ECONNREFUSED' }) }]);

      const result = await service.getWarnings('in');

      expect(result.documentOutcomes).toEqual(outcomes(0, 0, 1, 0));
      expect(result.unavailableCount).toBe(1);
    });
  });

  describe('loaded', () => {
    it('(h) a fresh fetch', async () => {
      const link = docUrl('good');
      routeCases([{ guid: 'H', link, respond: () => ok(sachetDoc('H-1')) }]);

      const result = await service.getWarnings('in');

      expect(result.documentOutcomes).toEqual(outcomes(1, 0, 0, 0));
      expect(result.unavailableCount).toBe(0);
      expect(result.warnings).toHaveLength(1);
    });

    it('(i) a document-cache hit on a later refresh (list entry expired, document entry warm)', async () => {
      const link = docUrl('cached');
      routeCases([{ guid: 'I', link, respond: () => ok(sachetDoc('I-1')) }]);

      const first = await service.getWarnings('in');
      expect(first.documentOutcomes).toEqual(outcomes(1, 0, 0, 0));
      expect(countCalls(link)).toBe(1);

      // Past the list's TTL, well inside the document's.
      vi.setSystemTime(new Date(START.getTime() + CacheConfig.ttl.alerts + 60_000));
      expect(CacheConfig.ttl.alerts + 60_000).toBeLessThan(CacheConfig.ttl.capDocument);
      const second = await service.getWarnings('in');

      expect(countCalls(FEED.indexUrl)).toBe(2); // a real second refresh
      expect(countCalls(link)).toBe(1); // the document came from its cache
      expect(second.documentOutcomes).toEqual(outcomes(1, 0, 0, 0));
      expect(second.unavailableCount).toBe(0);
      expect(second.warnings).toHaveLength(1);
    });
  });

  describe('unsettled', () => {
    it('(j) a document that hangs past the 40 s refresh deadline', async () => {
      const good = docUrl('good');
      const stuck = docUrl('stuck');
      routeCases([
        { guid: 'J1', link: good, respond: () => ok(sachetDoc('J-1')) },
        { guid: 'J2', link: stuck, respond: hang }
      ]);

      const result = await settle(service.getWarnings('in'), 40_000);

      expect(result.documentOutcomes).toEqual(outcomes(1, 0, 0, 1));
      expect(result.unavailableCount).toBe(1);
      expect(result.warnings).toHaveLength(1);
    });
  });

  describe('sum invariant over a mixed index', () => {
    /** One dropped entry, then one document of each kind. */
    function mixedCases(): DocCase[] {
      return [
        { guid: 'M-LOADED', link: docUrl('m-loaded'), respond: () => ok(sachetDoc('M-1')) },
        { guid: 'M-UNUSABLE', link: docUrl('m-unusable'), respond: () => ok('<not-closed>') },
        {
          guid: 'M-UNREACHABLE',
          link: docUrl('m-unreachable'),
          respond: () => Promise.reject({ code: 'ECONNREFUSED' })
        },
        { guid: 'M-STUCK', link: docUrl('m-stuck'), respond: hang }
      ];
    }

    function routeMixed(): void {
      const cases = mixedCases();
      route(
        rssIndex([{ guid: 'M-DROPPED', link: '' }, ...cases.map(c => ({ guid: c.guid, link: c.link }))]),
        Object.fromEntries(cases.map(c => [c.link, c.respond]))
      );
    }

    const DROPPED = 1;

    function expectInvariant(result: NationalCapResult): void {
      expect(result.documentOutcomes).toEqual(outcomes(1, 1, 1, 1));
      const o = result.documentOutcomes;
      if (!o) throw new Error('documentOutcomes missing');
      expect(o.unusable + o.unreachable + o.unsettled + DROPPED).toBe(result.unavailableCount);
      expect(result.unavailableCount).toBe(4);
      expect(result.warnings).toHaveLength(1);
    }

    it('(k) on the refresh return', async () => {
      routeMixed();
      expectInvariant(await settle(service.getWarnings('in'), 40_000));
    });

    it('(l) on a cached read inside the TTL', async () => {
      routeMixed();
      await settle(service.getWarnings('in'), 40_000);
      const indexCalls = countCalls(FEED.indexUrl);

      const cached = await service.getWarnings('in');

      expect(countCalls(FEED.indexUrl)).toBe(indexCalls); // served from the list cache
      expectInvariant(cached);
    });

    it('(m) on the budget-spent view, before the refresh deadline', async () => {
      routeMixed();
      // A 55 s budget with 30 s already spent ends 25 s into the refresh, before its own 40 s.
      const answer = runWithToolBudget(
        55_000,
        async () => {
          await new Promise<void>(resolve => setTimeout(resolve, 30_000));
          return service.getWarnings('in');
        },
        { now: () => Date.now() }
      );

      const result = await settle(answer, 55_000);

      expectInvariant(result);
    });
  });

  it('(n) control: the same index with every document good', async () => {
    const cases = [1, 2, 3, 4].map(i => ({
      guid: `N-${i}`,
      link: docUrl(`n-${i}`),
      respond: () => ok(sachetDoc(`N-DOC-${i}`))
    }));
    routeCases(cases);

    const result = await service.getWarnings('in');

    expect(result.documentOutcomes).toEqual(outcomes(4, 0, 0, 0));
    expect(result.unavailableCount).toBe(0);
    expect(result.warnings).toHaveLength(4);
  });
});
