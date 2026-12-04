import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The seam the service calls is the axios instance's `get` (G70), mocked the way
// national-cap-service.test.ts does.
const { mockGet, parseCapIndexOverride } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  parseCapIndexOverride: { impl: undefined as undefined | (() => never) }
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

// A pass-through seam on `parseCapIndex`: every row reads the real parser, except the one that
// sets `parseCapIndexOverride.impl` to throw a non-parser error.
vi.mock('../../src/utils/capParse.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/utils/capParse.js')>();
  return {
    ...actual,
    parseCapIndex: (...args: Parameters<typeof actual.parseCapIndex>) =>
      parseCapIndexOverride.impl ? parseCapIndexOverride.impl() : actual.parseCapIndex(...args)
  };
});

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { logger } from '../../src/utils/logger.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';

/**
 * A national CAP index that cannot be parsed throws a fixed sentence naming the feed's publisher,
 * on both index paths (`getWarnings`'s refresh and `getIndex`): the parser's oversize sentence maps
 * to `<publisher> alert feed response too large` (the transport oversize text), every other parse
 * throw to `<publisher> alert feed index has an unexpected shape`. One warn records the parser's
 * own fixed sentence as `reason`, or `'unclassified'` for anything else.
 */

const NOW = new Date('2026-12-04T05:00:00Z');

const COUNTRIES = Object.keys(NATIONAL_CAP_FEEDS);

const shapeSentence = (cc: string): string =>
  `${NATIONAL_CAP_FEEDS[cc].publisher} alert feed index has an unexpected shape`;
const tooLargeSentence = (cc: string): string => `${NATIONAL_CAP_FEEDS[cc].publisher} alert feed response too large`;

/** An Atom document: the wrong root for an RSS feed. */
const ATOM_BODY =
  '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">' +
  '<id>urn:x</id><updated>2026-12-04T00:00:00Z</updated><title>Feed</title></feed>';
/** An RSS document: the wrong root for an Atom feed. */
const RSS_BODY =
  '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>' +
  '<title>Feed</title><link>https://example.invalid/</link></channel></rss>';

/** The cross-root body for a feed: an Atom `<feed>` for an RSS feed, an `<rss>` for an Atom feed. */
function crossRootBody(cc: string): string {
  return NATIONAL_CAP_FEEDS[cc].indexKind === 'rss' ? ATOM_BODY : RSS_BODY;
}

function serve(body: string): void {
  mockGet.mockImplementation(() => Promise.resolve({ data: body, status: 200 }));
}

function requested(): unknown[] {
  return mockGet.mock.calls.map(call => call[0]);
}

function makeService(): NationalCapService {
  return new NationalCapService({ now: () => NOW, backoffJitter: () => 0.5 });
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return error as Error;
  }
  throw new Error('expected a rejection');
}

type WarnCall = [string, Record<string, unknown>?];

function unusableWarns(): WarnCall[] {
  return (vi.mocked(logger.warn).mock.calls as WarnCall[]).filter(c => c[0] === 'National CAP index unusable');
}

describe('national CAP index parse errors name the publisher', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    mockGet.mockReset();
    parseCapIndexOverride.impl = undefined;
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    parseCapIndexOverride.impl = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('covers nine feeds (a new feed joins the rows below)', () => {
    expect(COUNTRIES).toHaveLength(9);
  });

  it.each(COUNTRIES)('%s: a cross-root index body rejects with the publisher-named shape sentence', async cc => {
    serve(crossRootBody(cc));
    const error = await rejection(makeService().getWarnings(cc));
    expect(error.message).toBe(shapeSentence(cc));
    // Not retried: only the index URL, once.
    expect(requested()).toEqual([NATIONAL_CAP_FEEDS[cc].indexUrl]);
  });

  it.each(['ar', 'ph'])('%s: getIndex rejects with the same sentence', async cc => {
    serve(crossRootBody(cc));
    const error = await rejection(makeService().getIndex(cc));
    expect(error.message).toBe(shapeSentence(cc));
    expect(requested()).toEqual([NATIONAL_CAP_FEEDS[cc].indexUrl]);
  });

  it('the twin rows cover one RSS and one Atom feed', () => {
    expect(NATIONAL_CAP_FEEDS.ar.indexKind).toBe('rss');
    expect(NATIONAL_CAP_FEEDS.ph.indexKind).toBe('atom');
  });

  describe('each parser cause maps to the shape sentence, and its own sentence is the warn reason', () => {
    const rows: Array<{ name: string; cc: string; body: string; reason: string }> = [
      {
        name: 'not well-formed',
        cc: 'ph',
        body: '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><a></feed>',
        reason: 'CAP document is not well-formed XML'
      },
      {
        name: 'DOCTYPE',
        cc: 'ph',
        body: '<?xml version="1.0"?><!DOCTYPE feed [<!ENTITY x "y">]><feed xmlns="http://www.w3.org/2005/Atom"/>',
        reason: 'CAP document contains a DOCTYPE declaration'
      },
      {
        name: 'HTML error page on an XML feed',
        cc: 'ph',
        body: '<!DOCTYPE html><html><body>503</body></html>',
        reason: 'Alert feed returned an unexpected shape'
      },
      {
        name: 'wrong root',
        cc: 'ph',
        body: RSS_BODY,
        reason: 'Alert feed index has an unexpected shape'
      },
      {
        name: 'SACHET HTML page with no entries',
        cc: 'in',
        body: '<html><body><h1>Scheduled maintenance</h1></body></html>',
        reason: 'Alert feed index has an unexpected shape'
      }
    ];

    it.each(rows)('$name', async ({ cc, body, reason }) => {
      serve(body);
      const error = await rejection(makeService().getWarnings(cc));
      expect(error.message).toBe(shapeSentence(cc));
      expect(unusableWarns()).toEqual([['National CAP index unusable', { country: cc, reason, securityEvent: true }]]);
      expect(requested()).toEqual([NATIONAL_CAP_FEEDS[cc].indexUrl]);
    });
  });

  describe('an oversize index body', () => {
    it('rejects with the publisher-named oversize sentence, equal to the transport oversize text', async () => {
      const cc = 'ph';
      const bound = NATIONAL_CAP_FEEDS[cc].maxDocumentBytes ?? 2_000_000;
      expect(bound).toBe(2_000_000);
      const body = RSS_BODY + ' '.repeat(bound + 1 - Buffer.byteLength(RSS_BODY));
      expect(Buffer.byteLength(body)).toBe(2_000_001);
      serve(body);
      const parsed = await rejection(makeService().getWarnings(cc));
      expect(parsed.message).toBe(tooLargeSentence(cc));
      expect(parsed.message).toBe('PAGASA-DOST alert feed response too large');
      expect(unusableWarns()).toEqual([
        ['National CAP index unusable', { country: cc, reason: 'CAP document too large', securityEvent: true }]
      ]);
      expect(requested()).toEqual([NATIONAL_CAP_FEEDS[cc].indexUrl]);

      // The transport oversize scenario (national-cap-co-sa-nz-feeds.test.ts): the same text.
      mockGet.mockReset();
      mockGet.mockImplementation(() =>
        Promise.reject({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 2000000 exceeded' })
      );
      const transport = await rejection(makeService().getWarnings(cc));
      expect(transport.message).toBe(parsed.message);
    });
  });

  it("a non-parser throw is logged as 'unclassified', never its own text", async () => {
    parseCapIndexOverride.impl = () => {
      throw new TypeError("Cannot read properties of undefined (reading 'secret-upstream-text')");
    };
    serve(ATOM_BODY);
    const error = await rejection(makeService().getWarnings('nz'));
    expect(error.message).toBe(shapeSentence('nz'));
    expect(unusableWarns()).toEqual([
      ['National CAP index unusable', { country: 'nz', reason: 'unclassified', securityEvent: true }]
    ]);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('secret-upstream-text');
  });

  it('neither sentence is one isRetryable retries on', () => {
    for (const cc of COUNTRIES) {
      for (const sentence of [shapeSentence(cc), tooLargeSentence(cc)]) {
        expect(sentence).not.toContain('rate limit');
        expect(sentence).not.toContain('server error');
      }
    }
  });

  it('get_alerts for Manila with a shape-broken index rejects naming PAGASA-DOST', async () => {
    serve(RSS_BODY);
    const service = makeService();
    let text: string | undefined;
    let failure: unknown;
    try {
      const out = await handleGetAlerts(
        { latitude: 14.5995, longitude: 120.9842 },
        { getAlerts: vi.fn() } as unknown as NOAAService,
        { get: vi.fn(() => undefined) } as unknown as LocationStore,
        { search: vi.fn(async () => []) } as unknown as GeocodingService,
        { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
        { getAlerts: vi.fn(async () => []) } as unknown as GeoMetService,
        { reverseCountry: vi.fn(async () => 'ph') } as unknown as NominatimService,
        { isKeyAvailable: vi.fn(() => true), getPublicAlerts: vi.fn() } as unknown as GoogleWeatherService,
        service
      );
      text = out.content[0].text;
    } catch (error) {
      failure = error;
    }
    expect(text).toBeUndefined();
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('PAGASA-DOST alert feed index has an unexpected shape');
    expect(requested()).toEqual([NATIONAL_CAP_FEEDS.ph.indexUrl]);
  });
});
