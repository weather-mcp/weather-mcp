/**
 * A cached national CAP document or linked polygon is served only for the URL it was fetched from.
 *
 * The cache key is the index entry's (identifier, published) pair. A publisher can repair an
 * entry's link and leave that pair unchanged, so the second refresh must read the new link and
 * must never fall back to the old body.
 *
 * The real `NationalCapService` runs behind a mocked axios instance. Each test uses one service for
 * all its refreshes, because the cache belongs to the instance.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

// CacheConfig reads this at import, so it is set before any import (G21). With the cache off every
// row below would pass without testing anything.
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
import { logger } from '../../src/utils/logger.js';

const START = '2026-12-11T00:00:00Z';
const FUTURE = '2099-01-01T00:00:00+00:00';
const PAST = '2020-01-01T00:00:00+00:00';

/** The same on every refresh: only the link changes. */
const GUID = 'THREAD-1';
const PUB_DATE = 'Thu, 10 Dec 2026 23:00:00 GMT';

const SACHET = 'https://sachet.ndma.gov.in/cap_public_website';
const DOC_A = `${SACHET}/doc-a`;
const DOC_B = `${SACHET}/doc-b`;
const POLY_1 = `${SACHET}/poly-1`;
const POLY_2 = `${SACHET}/poly-2`;

const RING_1 = '10,10 10,20 20,20 10,10';
const RING_1_PARSED = [[10, 10], [10, 20], [20, 20], [10, 10]];
const RING_2 = '30,30 30,40 40,40 30,30';
const RING_2_PARSED = [[30, 30], [30, 40], [40, 40], [30, 30]];
const RING_3 = '50,50 50,60 60,60 50,50';
const RING_3_PARSED = [[50, 50], [50, 60], [60, 60], [50, 50]];

/** A private copy of the SACHET shape: linked polygons, real hosts and path prefix. */
const SACHET_FEED: NationalCapFeed = {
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

function indexWithLink(link: string): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Test</title><link>https://ssl.smn.gob.ar/</link><item><guid isPermaLink="false">${GUID}</guid><link>${link}</link><pubDate>${PUB_DATE}</pubDate></item></channel></rss>`;
}

function capDoc(opts: { headline: string; expires?: string; polygonUrl?: string }): string {
  return `<?xml version="1.0"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
<identifier>CAP-1</identifier>
<sender>test-sender</sender>
<sent>2026-12-10T23:00:00+00:00</sent>
<status>Actual</status>
<msgType>Alert</msgType>
<scope>Public</scope>
<info>
<language>en</language>
<event>Flood Warning</event>
<urgency>Expected</urgency>
<severity>Moderate</severity>
<certainty>Possible</certainty>
<expires>${opts.expires ?? FUTURE}</expires>
<headline>${opts.headline}</headline>
${
  opts.polygonUrl
    ? `<parameter><valueName>Polygon URL</valueName><value>${opts.polygonUrl}</value></parameter>`
    : ''
}
<area><areaDesc>Test District</areaDesc></area>
</info>
</alert>`;
}

function polygonDoc(ring: string): string {
  return `<alert><identifier>poly-doc</identifier><polygon>${ring}</polygon></alert>`;
}

const NOT_FOUND = { response: { status: 404 } };

describe('national CAP cache: a body answers only for the URL it came from', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  /** What each URL serves now; a URL with no entry answers 404. A test changes it between refreshes. */
  let bodies: Map<string, string>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(START));
    bodies = new Map();
    mockGet.mockReset();
    mockGet.mockImplementation((url: string) => {
      const data = bodies.get(url);
      return data === undefined ? Promise.reject(NOT_FOUND) : Promise.resolve({ data, status: 200 });
    });
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeService(feeds: Record<string, NationalCapFeed> = { in: SACHET_FEED }): NationalCapService {
    return new NationalCapService({ feeds, backoffJitter: () => 0.5 });
  }

  function makeArgentinaService(): NationalCapService {
    return makeService({ ar: NATIONAL_CAP_FEEDS.ar });
  }

  /** Past the 5-minute list TTL, so the next call reads the index again. */
  function nextRefresh(): void {
    vi.setSystemTime(new Date(Date.now() + 6 * 60 * 1000));
  }

  function linkTo(url: string): void {
    bodies.set(SACHET_FEED.indexUrl, indexWithLink(url));
  }

  function linkArgentinaTo(url: string): void {
    bodies.set(NATIONAL_CAP_FEEDS.ar.indexUrl, indexWithLink(url));
  }

  function requestsFor(url: string): number {
    return mockGet.mock.calls.map(c => c[0] as string).filter(u => u === url).length;
  }

  /** Every request but the index. */
  function nonIndexRequests(indexUrl: string): string[] {
    return mockGet.mock.calls.map(c => c[0] as string).filter(u => u !== indexUrl);
  }

  function headlines(result: { warnings: Array<{ headline?: string }> }): Array<string | undefined> {
    return result.warnings.map(w => w.headline);
  }

  it('runs with the cache on', () => {
    expect(CacheConfig.enabled).toBe(true);
  });

  describe('documents', () => {
    it('reads a repaired link and returns its live warning (row 1)', async () => {
      const service = makeService();
      bodies.set(DOC_A, capDoc({ headline: 'Body A', expires: PAST }));
      bodies.set(DOC_B, capDoc({ headline: 'Body B' }));

      linkTo(DOC_A);
      const first = await service.getWarnings('in');
      expect(first.warnings).toEqual([]);
      expect(first.unavailableCount).toBe(0);

      nextRefresh();
      linkTo(DOC_B);
      const second = await service.getWarnings('in');
      expect(requestsFor(DOC_B)).toBe(1);
      expect(headlines(second)).toEqual(['Body B']);
      expect(second.unavailableCount).toBe(0);
    });

    it('counts a repaired link that fails, without the old body, and retries it (row 2)', async () => {
      const service = makeService();
      bodies.set(DOC_A, capDoc({ headline: 'Body A' }));

      linkTo(DOC_A);
      expect(headlines(await service.getWarnings('in'))).toEqual(['Body A']);

      nextRefresh();
      linkTo(DOC_B);
      const second = await service.getWarnings('in');
      expect(second.warnings).toEqual([]);
      expect(second.unavailableCount).toBe(1);
      expect(second.documentOutcomes?.refused).toBe(1);

      nextRefresh();
      bodies.set(DOC_B, capDoc({ headline: 'Body B' }));
      const third = await service.getWarnings('in');
      expect(headlines(third)).toEqual(['Body B']);
      expect(third.unavailableCount).toBe(0);
      expect(requestsFor(DOC_B)).toBe(2);
    });

    it('counts a repaired link whose body is not CAP, without the old body (row 3)', async () => {
      const service = makeService();
      bodies.set(DOC_A, capDoc({ headline: 'Body A' }));
      bodies.set(DOC_B, '<html><body>Not an alert</body></html>');

      linkTo(DOC_A);
      expect(headlines(await service.getWarnings('in'))).toEqual(['Body A']);

      nextRefresh();
      linkTo(DOC_B);
      const second = await service.getWarnings('in');
      expect(second.warnings).toEqual([]);
      expect(second.unavailableCount).toBe(1);
      expect(second.documentOutcomes?.unusable).toBe(1);
    });

    it('refuses a repaired link off the allowlist, although the entry is cached (row 4)', async () => {
      const foreign = 'https://alerts.example.com/cap_public_website/doc-b';
      const service = makeService();
      bodies.set(DOC_A, capDoc({ headline: 'Body A' }));
      bodies.set(foreign, capDoc({ headline: 'Body B' }));

      linkTo(DOC_A);
      expect(headlines(await service.getWarnings('in'))).toEqual(['Body A']);

      nextRefresh();
      linkTo(foreign);
      const second = await service.getWarnings('in');
      expect(requestsFor(foreign)).toBe(0);
      expect(second.warnings).toEqual([]);
      expect(second.unavailableCount).toBe(1);
      expect(warnSpy).toHaveBeenCalledWith(
        'National CAP document URL outside the feed allowlist',
        expect.objectContaining({ reason: 'url-not-allowed', securityEvent: true })
      );
    });

    it('answers an unchanged link from the cache, with no cache field on the warning (row 5)', async () => {
      const service = makeService();
      bodies.set(DOC_A, capDoc({ headline: 'Body A' }));
      linkTo(DOC_A);

      const first = await service.getWarnings('in');
      nextRefresh();
      const second = await service.getWarnings('in');

      expect(requestsFor(SACHET_FEED.indexUrl)).toBe(2);
      expect(requestsFor(DOC_A)).toBe(1);
      expect(headlines(first)).toEqual(['Body A']);
      expect(second).toEqual(first);
      for (const warning of [...first.warnings, ...second.warnings]) {
        expect(Object.keys(warning)).not.toContain('url');
        expect(Object.keys(warning)).not.toContain('body');
      }
    });

    it('reads the first link again when the link flips back (row 6)', async () => {
      const service = makeService();
      bodies.set(DOC_A, capDoc({ headline: 'Body A' }));
      bodies.set(DOC_B, capDoc({ headline: 'Body B' }));

      const seen: Array<string | undefined> = [];
      for (const link of [DOC_A, DOC_B, DOC_A]) {
        linkTo(link);
        seen.push(...headlines(await service.getWarnings('in')));
        nextRefresh();
      }

      expect(seen).toEqual(['Body A', 'Body B', 'Body A']);
      expect(requestsFor(DOC_A)).toBe(2);
      expect(requestsFor(DOC_B)).toBe(1);
    });
  });

  describe('the effective URL (shipped Argentina feed)', () => {
    const AR_INDEX = NATIONAL_CAP_FEEDS.ar.indexUrl;

    it.each([
      {
        name: 'an unchanged http: link (row 7)',
        links: ['http://www3.smn.gob.ar/feeds/CAP/x/a.xml', 'http://www3.smn.gob.ar/feeds/CAP/x/a.xml'],
        sent: 'https://www3.smn.gob.ar/feeds/CAP/x/a.xml'
      },
      {
        name: 'an http: link respelled as https: (row 8)',
        links: ['http://www3.smn.gob.ar/feeds/CAP/x/a.xml', 'https://www3.smn.gob.ar/feeds/CAP/x/a.xml'],
        sent: 'https://www3.smn.gob.ar/feeds/CAP/x/a.xml'
      },
      {
        name: 'an aliased host respelled as its target (row 8)',
        links: ['http://forms.smn.gob.ar/feeds/CAP/x/a.xml', 'https://ssl.smn.gob.ar/feeds/CAP/x/a.xml'],
        sent: 'https://ssl.smn.gob.ar/feeds/CAP/x/a.xml'
      }
    ])('makes one document request for $name', async ({ links, sent }) => {
      const service = makeArgentinaService();
      bodies.set(sent, capDoc({ headline: 'Body A' }));

      linkArgentinaTo(links[0]);
      expect(headlines(await service.getWarnings('ar'))).toEqual(['Body A']);
      nextRefresh();
      linkArgentinaTo(links[1]);
      expect(headlines(await service.getWarnings('ar'))).toEqual(['Body A']);

      expect(requestsFor(AR_INDEX)).toBe(2);
      expect(nonIndexRequests(AR_INDEX)).toEqual([sent]);
    });
  });

  describe('linked polygons', () => {
    it('answers an unchanged polygon link from the cache (row 9)', async () => {
      const service = makeService();
      bodies.set(DOC_A, capDoc({ headline: 'Body A', polygonUrl: POLY_1 }));
      bodies.set(POLY_1, polygonDoc(RING_1));
      linkTo(DOC_A);

      const first = await service.getWarnings('in');
      nextRefresh();
      const second = await service.getWarnings('in');

      expect(requestsFor(SACHET_FEED.indexUrl)).toBe(2);
      expect(nonIndexRequests(SACHET_FEED.indexUrl)).toEqual([DOC_A, POLY_1]);
      expect(first.warnings.map(w => w.polygons)).toEqual([[RING_1_PARSED]]);
      expect(second.warnings.map(w => w.polygons)).toEqual([[RING_1_PARSED]]);
    });

    /** Refresh 1 caches document A and polygon 1; the index then links document B. */
    async function cacheFirstPolygonThenLinkB(polygonUrl: string): Promise<NationalCapService> {
      const service = makeService();
      bodies.set(DOC_A, capDoc({ headline: 'Body A', polygonUrl: POLY_1 }));
      bodies.set(DOC_B, capDoc({ headline: 'Body B', polygonUrl }));
      bodies.set(POLY_1, polygonDoc(RING_1));

      linkTo(DOC_A);
      const first = await service.getWarnings('in');
      expect(first.warnings.map(w => w.polygons)).toEqual([[RING_1_PARSED]]);

      nextRefresh();
      linkTo(DOC_B);
      return service;
    }

    it('reads the first polygon link again when the link flips back (row 13)', async () => {
      const service = await cacheFirstPolygonThenLinkB(POLY_2);
      bodies.set(POLY_2, polygonDoc(RING_2));
      const second = await service.getWarnings('in');
      expect(second.warnings.map(w => w.polygons)).toEqual([[RING_2_PARSED]]);

      nextRefresh();
      linkTo(DOC_A);
      bodies.set(POLY_1, polygonDoc(RING_3));
      const third = await service.getWarnings('in');
      expect(requestsFor(POLY_1)).toBe(2);
      expect(third.warnings.map(w => w.polygons)).toEqual([[RING_3_PARSED]]);
    });

    it('reads a changed polygon link and attaches only its ring (row 10)', async () => {
      const service = await cacheFirstPolygonThenLinkB(POLY_2);
      bodies.set(POLY_2, polygonDoc(RING_2));

      const second = await service.getWarnings('in');
      expect(requestsFor(POLY_2)).toBe(1);
      expect(headlines(second)).toEqual(['Body B']);
      expect(second.warnings[0].polygons).toEqual([RING_2_PARSED]);
      expect(second.polygonUnavailableCount).toBe(0);
    });

    it('discloses a changed polygon link that fails, without the old ring (row 11)', async () => {
      const service = await cacheFirstPolygonThenLinkB(POLY_2);

      const second = await service.getWarnings('in');
      expect(requestsFor(POLY_2)).toBe(1);
      expect(headlines(second)).toEqual(['Body B']);
      expect(second.warnings[0].polygons).toEqual([]);
      expect(second.warnings[0].polygonUnavailable).toBe(true);
      expect(second.polygonUnavailableCount).toBe(1);
    });

    it('refuses a changed polygon link off the allowlist, without the old ring (row 12)', async () => {
      const foreign = 'https://alerts.example.com/cap_public_website/poly-2';
      const service = await cacheFirstPolygonThenLinkB(foreign);
      bodies.set(foreign, polygonDoc(RING_2));

      const second = await service.getWarnings('in');
      expect(requestsFor(foreign)).toBe(0);
      expect(headlines(second)).toEqual(['Body B']);
      expect(second.warnings[0].polygons).toEqual([]);
      expect(second.polygonUnavailableCount).toBe(1);
      expect(warnSpy).toHaveBeenCalledWith(
        'National CAP polygon URL outside the feed allowlist',
        expect.objectContaining({ reason: 'url-not-allowed', securityEvent: true })
      );
    });
  });
});
