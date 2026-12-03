import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The seam the service calls is the axios instance's `get` (G70), mocked the way
// national-cap-service.test.ts does: `default.create` returns a client whose `get` is the
// hoisted `mockGet`, with the response interceptor wired through.
const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          (mockGet(...args) as Promise<unknown>).catch((error: unknown) => {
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
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

const FUTURE = '2099-01-01T00:00:00+00:00';
const RING = '10,10 10,20 20,20 10,10';

/** Inline-polygon feed (PAGASA-shaped Atom), keyed `xx` so the real feed map is never read. */
function inlineFeed(documentFetchConcurrency?: number): NationalCapFeed {
  return {
    name: 'Testland',
    indexUrl: 'https://cap.example.test/feeds/',
    indexKind: 'atom',
    polygonSource: 'inline',
    preferLanguage: 'en',
    publisher: 'TEST-MET',
    attribution: 'TEST-MET (CC BY 4.0)',
    allowedHosts: ['cap.example.test'],
    allowedPathPrefixes: ['/output/', '/feeds/'],
    ...(documentFetchConcurrency !== undefined ? { documentFetchConcurrency } : {})
  };
}

/** Linked-parameter feed (SACHET-shaped RSS): geometry in a separate polygon document. */
function linkedFeed(documentFetchConcurrency?: number): NationalCapFeed {
  return {
    name: 'Linkland',
    indexUrl: 'https://link.example.test/cap/rss.xml',
    indexKind: 'rss',
    polygonSource: 'linked-parameter',
    preferLanguage: 'en',
    publisher: 'LINK-MET',
    attribution: 'LINK-MET — public domain',
    allowedHosts: ['link.example.test'],
    allowedPathPrefixes: ['/cap/'],
    ...(documentFetchConcurrency !== undefined ? { documentFetchConcurrency } : {})
  };
}

function atomIndex(count: number): string {
  const entries = Array.from(
    { length: count },
    (_, i) =>
      `<entry><id>entry-${i}</id><updated>2026-08-23T00:00:00Z</updated>` +
      `<link type="application/cap+xml" href="https://cap.example.test/output/doc-${i}.xml"/></entry>`
  ).join('');
  return `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><id>test-feed</id><updated>2026-08-23T00:00:00Z</updated><title>Test</title>${entries}</feed>`;
}

function rssIndex(count: number): string {
  const items = Array.from(
    { length: count },
    (_, i) =>
      `<item><guid isPermaLink="false">guid-${i}</guid><link>https://link.example.test/cap/doc-${i}</link>` +
      `<pubDate>Sun, 23 Aug 2026 00:00:00 GMT</pubDate></item>`
  ).join('');
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Test</title>${items}</channel></rss>`;
}

function inlineDoc(i: number): string {
  return `<?xml version="1.0"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
<identifier>INLINE-${i}</identifier>
<sender>TEST-MET</sender>
<sent>2026-08-23T00:00:00+00:00</sent>
<status>Actual</status>
<msgType>Alert</msgType>
<scope>Public</scope>
<info>
<language>en</language>
<category>Met</category>
<event>Heavy Rain</event>
<urgency>Expected</urgency>
<severity>Moderate</severity>
<certainty>Likely</certainty>
<expires>${FUTURE}</expires>
<headline>Warning ${i}</headline>
<area><areaDesc>Area ${i}</areaDesc><polygon>${RING}</polygon></area>
</info>
</alert>`;
}

function linkedDoc(i: number): string {
  return `<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">
<cap:identifier>LINKED-${i}</cap:identifier>
<cap:sender>LINK-MET</cap:sender>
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
<cap:headline>Linked ${i}</cap:headline>
<cap:parameter><cap:valueName>Polygon URL</cap:valueName><cap:value>https://link.example.test/cap/poly-${i}</cap:value></cap:parameter>
<cap:area><cap:areaDesc>District ${i}</cap:areaDesc></cap:area>
</cap:info>
</cap:alert>`;
}

function polygonDoc(): string {
  return `<alert><identifier>poly-doc</identifier><polygon>${RING}</polygon></alert>`;
}

/**
 * Records how many held requests are in flight at once. A held request resolves only when the
 * test releases it, so overlap is forced, never left to scheduling luck.
 */
class InFlightGauge {
  inFlight = 0;
  max = 0;
  private held: Array<() => void> = [];

  hold(body: string): Promise<{ data: string; status: number }> {
    this.inFlight += 1;
    this.max = Math.max(this.max, this.inFlight);
    return new Promise(resolve => {
      this.held.push(() => {
        this.inFlight -= 1;
        resolve({ data: body, status: 200 });
      });
    });
  }

  /** Releases the oldest held request; false when none is held. */
  releaseOne(): boolean {
    const next = this.held.shift();
    if (!next) {
      return false;
    }
    next();
    return true;
  }
}

/**
 * Drives a refresh to completion: let every runner reach its next request, then release one
 * held request, and repeat. Releasing one at a time keeps the runners saturated.
 */
async function drive<T>(promise: Promise<T>, gauge: InFlightGauge): Promise<T> {
  let done = false;
  const tracked = promise.finally(() => {
    done = true;
  });
  for (let step = 0; step < 1000 && !done; step++) {
    await vi.advanceTimersByTimeAsync(0);
    if (!done) {
      gauge.releaseOne();
    }
  }
  return tracked;
}

function ok(data: string): Promise<{ data: string; status: number }> {
  return Promise.resolve({ data, status: 200 });
}

describe('NationalCapService per-feed document fan-out', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-23T00:00:00Z'));
    mockGet.mockReset();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeService(feed: NationalCapFeed): NationalCapService {
    return new NationalCapService({
      feeds: { xx: feed },
      now: () => new Date('2026-08-23T00:00:00Z'),
      backoffJitter: () => 0.5
    });
  }

  /** Inline feed, 13 entries (the design's Colombia index), every document held. */
  async function runInline(feed: NationalCapFeed) {
    const gauge = new InFlightGauge();
    mockGet.mockImplementation((url: string) => {
      if (url === feed.indexUrl) {
        return ok(atomIndex(13));
      }
      const match = /doc-(\d+)\.xml$/.exec(url);
      if (!match) {
        return Promise.reject(new Error('unexpected URL'));
      }
      return gauge.hold(inlineDoc(Number(match[1])));
    });
    const result = await drive(makeService(feed).getWarnings('xx'), gauge);
    return { result, gauge };
  }

  it('runs exactly 2 documents at once when the feed sets documentFetchConcurrency: 2, and returns all 13', async () => {
    const { result, gauge } = await runInline(inlineFeed(2));

    expect(gauge.max).toBe(2);
    expect(result.warnings).toHaveLength(13);
    expect(result.unavailableCount).toBe(0);
    expect(mockGet).toHaveBeenCalledTimes(14);
  });

  it('runs exactly 6 documents at once when the feed sets no fan-out', async () => {
    const { result, gauge } = await runInline(inlineFeed());

    expect(gauge.max).toBe(6);
    expect(result.warnings).toHaveLength(13);
    expect(result.unavailableCount).toBe(0);
  });

  it.each([
    ['0', 0],
    ['-1', -1],
    ['1.5', 1.5],
    ['NaN', Number.NaN]
  ])('falls back to 6 when documentFetchConcurrency is %s', async (_label, value) => {
    const { result, gauge } = await runInline(inlineFeed(value));

    expect(gauge.max).toBe(6);
    expect(result.warnings).toHaveLength(13);
    expect(result.unavailableCount).toBe(0);
  });

  it('bounds the linked polygon stage by the same fan-out: exactly 2 polygon documents at once', async () => {
    const feed = linkedFeed(2);
    const gauge = new InFlightGauge();
    mockGet.mockImplementation((url: string) => {
      if (url === feed.indexUrl) {
        return ok(rssIndex(13));
      }
      const doc = /\/cap\/doc-(\d+)$/.exec(url);
      if (doc) {
        // Documents answer at once, so the polygon stage is the only one held.
        return ok(linkedDoc(Number(doc[1])));
      }
      if (/\/cap\/poly-\d+$/.test(url)) {
        return gauge.hold(polygonDoc());
      }
      return Promise.reject(new Error('unexpected URL'));
    });

    const result = await drive(makeService(feed).getWarnings('xx'), gauge);

    expect(gauge.max).toBe(2);
    expect(result.warnings).toHaveLength(13);
    expect(result.unavailableCount).toBe(0);
    expect(result.polygonUnavailableCount).toBe(0);
    for (const warning of result.warnings) {
      expect(warning.polygons).toHaveLength(1);
    }
  });

  it('at fan-out 2, documents that never answer end the refresh at the deadline with every entry counted unavailable', async () => {
    const feed = inlineFeed(2);
    mockGet.mockImplementation((url: string) => {
      if (url === feed.indexUrl) {
        return ok(atomIndex(13));
      }
      return new Promise(() => {
        /* never resolves */
      });
    });

    const promise = makeService(feed).getWarnings('xx');
    await vi.advanceTimersByTimeAsync(41_000);
    const result = await promise;

    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(13);
    // Only the two runners ever started a document: no new work starts once they are stuck.
    expect(mockGet.mock.calls.filter(call => call[0] !== feed.indexUrl)).toHaveLength(2);
  });
});
