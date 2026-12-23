/**
 * A national CAP document whose index entry has no date is read again after 5 minutes.
 *
 * The index date is what makes a changed document a new cache entry. Without one, a warning raised
 * to Extreme at the same address would stay hidden behind the first copy for 24 hours. A dated entry
 * keeps 24 hours, and so does a feed with `utcStampedAs`: there only the first read can prove that
 * the times are mislabelled.
 *
 * The real `NationalCapService` runs behind a mocked axios instance, with its default clock, so that
 * the service and its cache move together with the fake system time. Index reads and document reads
 * are counted apart, because a cached list would hide a missing document read.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

// CacheConfig reads this at import, so it is set before any import. With the cache off, the rows
// that expect a second read would pass without testing anything.
const { savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  return { savedCacheEnabled: saved };
});

afterAll(() => {
  if (savedCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = savedCacheEnabled;
});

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

import { CacheConfig } from '../../src/config/cache.js';
import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import type { NationalCapFeed } from '../../src/types/cap.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';

const START = Date.parse('2026-12-11T00:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DATED = 'Thu, 10 Dec 2026 23:00:00 GMT';

const SACHET = 'https://sachet.ndma.gov.in/cap_public_website';
const DOC = `${SACHET}/doc`;
const POLY = `${SACHET}/poly`;
const NOT_FOUND = { response: { status: 404 } };

const RING_1 = '10,10 10,20 20,20 10,10';
const RING_1_PARSED = [[10, 10], [10, 20], [20, 20], [10, 10]];
const RING_2 = '30,30 30,40 40,40 30,30';
const RING_2_PARSED = [[30, 30], [30, 40], [40, 40], [30, 30]];

/** A private copy of the SACHET shape: linked polygons, no `utcStampedAs`. */
const FEED: NationalCapFeed = {
  name: 'India',
  indexUrl: `${SACHET}/rss/rss_india.xml`,
  indexKind: 'rss',
  polygonSource: 'linked-parameter',
  preferLanguage: 'en',
  publisher: 'NDMA SACHET',
  attribution: 'NDMA SACHET — public domain',
  allowedHosts: ['sachet.ndma.gov.in'],
  allowedPathPrefixes: ['/cap_public_website/']
};

/** A one-entry index. `pubDate: undefined` leaves the element out. */
function indexOf(feed: NationalCapFeed, link: string, pubDate: string | undefined): string {
  const date = pubDate === undefined ? '' : `<pubDate>${pubDate}</pubDate>`;
  return (
    `<?xml version="1.0"?><rss version="2.0"><channel><title>Test</title><link>${feed.indexUrl}</link>` +
    `<description>Test</description>` +
    `<item><title>One</title><guid isPermaLink="false">THREAD-1</guid><link>${link}</link>${date}</item></channel></rss>`
  );
}

interface DocFields {
  severity: string;
  sent?: string;
  expires?: string;
  polygonUrl?: string;
}

function capDoc({ severity, sent, expires, polygonUrl }: DocFields): string {
  const polygon =
    polygonUrl === undefined
      ? ''
      : `<parameter><valueName>Polygon URL</valueName><value>${polygonUrl}</value></parameter>`;
  return (
    `<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>CAP-1</identifier>` +
    `<sender>test-sender</sender><sent>${sent ?? '2026-12-10T23:00:00+00:00'}</sent><status>Actual</status>` +
    `<msgType>Alert</msgType><scope>Public</scope><info><language>en</language><event>Flood Warning</event>` +
    `<urgency>Expected</urgency><severity>${severity}</severity><certainty>Possible</certainty>` +
    `<expires>${expires ?? '2099-01-01T00:00:00+00:00'}</expires><headline>Flood</headline>${polygon}` +
    `<area><areaDesc>Test District</areaDesc></area></info></alert>`
  );
}

function polygonDoc(ring: string): string {
  return `<alert><identifier>poly-doc</identifier><polygon>${ring}</polygon></alert>`;
}

describe('national CAP: how long a document is kept', () => {
  /** What each URL serves now; a URL with no entry answers 404. */
  let bodies: Map<string, string>;

  beforeEach(() => {
    bodies = new Map();
    mockGet.mockReset();
    mockGet.mockImplementation((url: string) => {
      const data = bodies.get(url);
      return data === undefined ? Promise.reject(NOT_FOUND) : Promise.resolve({ data, status: 200 });
    });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Built on real timers, so the cache's cleanup interval is not a fake one. */
  function openService(country = 'in', feed = FEED): NationalCapService {
    vi.useRealTimers();
    const service = new NationalCapService({ feeds: { [country]: feed }, backoffJitter: () => 0.5 });
    vi.useFakeTimers();
    vi.setSystemTime(START);
    return service;
  }

  function at(elapsed: number): void {
    vi.setSystemTime(START + elapsed);
  }

  function reads(url: string): number {
    return mockGet.mock.calls.filter(call => call[0] === url).length;
  }

  it('runs with the cache on, and with the two settled lifetimes', () => {
    expect(CacheConfig.enabled).toBe(true);
    expect(CacheConfig.ttl.alerts).toBe(300_000);
    expect(CacheConfig.ttl.capDocument).toBe(86_400_000);
  });

  describe('an entry with no date', () => {
    it.each([
      ['no pubDate element', undefined],
      ['an empty pubDate', ''],
      ['a pubDate of spaces', '   ']
    ])('is read again after 6 minutes, and a raised severity is seen (%s)', async (_name, pubDate) => {
      const service = openService();
      bodies.set(FEED.indexUrl, indexOf(FEED, DOC, pubDate));
      bodies.set(DOC, capDoc({ severity: 'Minor' }));
      const first = await service.getWarnings('in');
      expect(first.warnings.map(w => w.severity)).toEqual(['Minor']);

      bodies.set(DOC, capDoc({ severity: 'Extreme' }));
      at(6 * MINUTE);
      const second = await service.getWarnings('in');

      expect(reads(FEED.indexUrl)).toBe(2);
      expect(reads(DOC)).toBe(2);
      expect(second.warnings.map(w => w.severity)).toEqual(['Extreme']);
      expect(second.unavailableCount).toBe(0);
    });

    it('has its document and its polygon stored for exactly 5 minutes', async () => {
      const service = openService();
      const set = vi.spyOn(Cache.prototype, 'set');
      bodies.set(FEED.indexUrl, indexOf(FEED, DOC, undefined));
      bodies.set(DOC, capDoc({ severity: 'Severe', polygonUrl: POLY }));
      bodies.set(POLY, polygonDoc(RING_1));
      await service.getWarnings('in');

      const lifetimeOf = (url: string): number[] =>
        set.mock.calls.filter(call => (call[1] as { url?: string }).url === url).map(call => call[2]);
      expect(lifetimeOf(DOC)).toEqual([300_000]);
      expect(lifetimeOf(POLY)).toEqual([300_000]);
    });

    // The list cache answers here; the row above is the check of the document's own lifetime.
    it('is not read again inside the 5 minutes, because the list is still kept', async () => {
      const service = openService();
      bodies.set(FEED.indexUrl, indexOf(FEED, DOC, undefined));
      bodies.set(DOC, capDoc({ severity: 'Minor' }));
      await service.getWarnings('in');

      at(4 * MINUTE);
      await service.getWarnings('in');

      expect(reads(FEED.indexUrl)).toBe(1);
      expect(reads(DOC)).toBe(1);
    });

    it('has its linked polygon read again too, and a moved area is seen', async () => {
      const service = openService();
      bodies.set(FEED.indexUrl, indexOf(FEED, DOC, undefined));
      bodies.set(DOC, capDoc({ severity: 'Severe', polygonUrl: POLY }));
      bodies.set(POLY, polygonDoc(RING_1));
      const first = await service.getWarnings('in');
      expect(first.warnings.map(w => w.polygons)).toEqual([[RING_1_PARSED]]);

      bodies.set(POLY, polygonDoc(RING_2));
      at(6 * MINUTE);
      const second = await service.getWarnings('in');

      expect(reads(FEED.indexUrl)).toBe(2);
      expect(reads(POLY)).toBe(2);
      expect(second.warnings.map(w => w.polygons)).toEqual([[RING_2_PARSED]]);
    });

    it('counts unavailable when the second read fails, and the old copy is not shown', async () => {
      const service = openService();
      bodies.set(FEED.indexUrl, indexOf(FEED, DOC, undefined));
      bodies.set(DOC, capDoc({ severity: 'Minor' }));
      await service.getWarnings('in');

      bodies.delete(DOC);
      at(6 * MINUTE);
      const second = await service.getWarnings('in');

      expect(second.warnings).toEqual([]);
      expect(second.unavailableCount).toBe(1);
      expect(second.documentOutcomes?.refused).toBe(1);
    });
  });

  describe('a dated and an undated copy of one warning that link one polygon', () => {
    const DOC_A = `${SACHET}/doc-a`;
    const DOC_B = `${SACHET}/doc-b`;
    const dated = `<item><title>A</title><guid>A</guid><link>${DOC_A}</link><pubDate>${DATED}</pubDate></item>`;
    const undated = `<item><title>B</title><guid>B</guid><link>${DOC_B}</link></item>`;
    const index = (items: string[]): string =>
      `<rss version="2.0"><channel><title>Test</title><link>${FEED.indexUrl}</link>${items.join('')}</channel></rss>`;

    beforeEach(() => {
      const doc = capDoc({ severity: 'Extreme', polygonUrl: POLY });
      bodies.set(DOC_A, doc);
      bodies.set(DOC_B, doc);
      bodies.set(POLY, polygonDoc(RING_1));
    });

    it.each([
      ['the dated copy first', [dated, undated]],
      ['the undated copy first', [undated, dated]],
      ['the dated copy alone at first', [dated]]
    ])('has the moved area after 6 minutes, with one polygon request each time (%s)', async (_name, items) => {
      const service = openService();
      bodies.set(FEED.indexUrl, index(items));
      const first = await service.getWarnings('in');
      expect(first.warnings.map(w => w.polygons)).toEqual([[RING_1_PARSED]]);
      expect(reads(POLY)).toBe(1);

      bodies.set(FEED.indexUrl, index([dated, undated]));
      bodies.set(POLY, polygonDoc(RING_2));
      at(6 * MINUTE);
      const second = await service.getWarnings('in');

      expect(reads(POLY)).toBe(2);
      expect(second.warnings.map(w => w.polygons)).toEqual([[RING_2_PARSED]]);
    });

    it('is listed without an area when the polygon cannot be read again', async () => {
      const service = openService();
      bodies.set(FEED.indexUrl, index([dated, undated]));
      await service.getWarnings('in');

      bodies.delete(POLY);
      at(6 * MINUTE);
      const second = await service.getWarnings('in');

      expect(second.warnings.map(w => w.polygons)).toEqual([[]]);
      expect(second.polygonUnavailableCount).toBe(1);
    });
  });

  it.each([
    ['a date', DATED],
    ['a date that cannot be read', 'yesterday evening']
  ])('an entry with %s keeps its document and polygon for 24 hours', async (_name, pubDate) => {
    const service = openService();
    bodies.set(FEED.indexUrl, indexOf(FEED, DOC, pubDate));
    bodies.set(DOC, capDoc({ severity: 'Severe', polygonUrl: POLY }));
    bodies.set(POLY, polygonDoc(RING_1));

    const seen: number[][] = [];
    // The list is kept for 5 minutes, so each step is more than that after the one before.
    for (const elapsed of [0, 6 * MINUTE, 23 * HOUR + 59 * MINUTE, 24 * HOUR + 5 * MINUTE]) {
      at(elapsed);
      const result = await service.getWarnings('in');
      expect(result.warnings).toHaveLength(1);
      seen.push([reads(FEED.indexUrl), reads(DOC), reads(POLY)]);
    }

    expect(seen).toEqual([
      [1, 1, 1],
      [2, 1, 1],
      [3, 1, 1],
      [4, 2, 2]
    ]);
  });

  it('Argentina keeps an undated notice, so its times are still corrected 3 hours later', async () => {
    const feed = NATIONAL_CAP_FEEDS.ar;
    const link = 'https://ssl.smn.gob.ar/feeds/CAP/avisocortoplazo/2026_12_11_0000_cap_es.xml';
    const service = openService('ar', feed);
    bodies.set(feed.indexUrl, indexOf(feed, link, ''));
    // UTC clock times under the label -03:00: issued now, and over in 4 hours.
    bodies.set(
      link,
      capDoc({ severity: 'Severe', sent: '2026-12-11T00:00:00-03:00', expires: '2026-12-11T04:00:00-03:00' })
    );
    const first = await service.getWarnings('ar');
    expect(first.warnings.map(w => w.expires)).toEqual(['2026-12-11T01:00:00-03:00']);

    at(3 * HOUR);
    const second = await service.getWarnings('ar');

    expect(reads(feed.indexUrl)).toBe(2);
    expect(reads(link)).toBe(1);
    expect(second.warnings.map(w => w.expires)).toEqual(['2026-12-11T01:00:00-03:00']);
  });
});
