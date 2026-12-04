import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The seam the service calls is the axios instance's `get` (G70), mocked the way
// national-cap-service.test.ts does. An empty body would be '' (G111); no row here needs one.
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

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { isAllowedFeedUrl, parseCapDocument } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

/**
 * The clock every fixture is anchored to (G67): 2026-12-03T13:00:00Z. The fixtures are trimmed
 * captures of the live feeds (probe 2026-12-03); their expiries are CO 2026-12-03T11:00:00-05:00
 * (16:00Z), SA 2026-12-03T20:00:00+03:00 (17:00Z) and NZ 2026-12-05T06:00:00+13:00, all after it.
 */
const NOW = new Date('2026-12-03T13:00:00Z');

const CO_BASE = 'https://alertascap.ideam.gov.co/ospa/xml/cap/';
const SA_BASE = 'https://www.ncm.gov.sa/cap/en/alerts/';
const NZ_BASE = 'https://alerts.metservice.com/cap/alert?id=';

// ---- Colombia (IDEAM): Atom, <updated> stamp, link rel="related", two infos (en-CO, es-CO) ----

function coIndex(count: number): string {
  const entries = Array.from(
    { length: count },
    (_, i) =>
      `<entry>\n<id>${CO_BASE}co-${i}.xml</id>\n<title>Wind and waves warning ${i}</title>\n` +
      `<cap:effective>2026-12-02T09:35:02-05:00</cap:effective>\n<cap:expires>2026-12-03T11:00:00-05:00</cap:expires>\n` +
      `<updated>2026-12-02T14:35:02-00:00</updated>\n` +
      `<link rel="related" type="application/cap+xml" href="${CO_BASE}co-${i}.xml"/>\n</entry>\n`
  ).join('');
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">\n` +
    `<link href="https://alertascap.ideam.gov.co/ospa/2026-12-02-2" rel="self"/>\n` +
    `<id>https://alertascap.ideam.gov.co/ospa/2026-12-02-2</id>\n<updated>2026-12-02T20:35:03+00:00</updated>\n` +
    `<title>Current Watches, Warnings and Advisories Issued by IDEAM</title>\n${entries}</feed>`
  );
}

const CO_RING = '11.0,-80.0 11.0,-79.0 12.0,-79.0 12.0,-80.0 11.0,-80.0';

function coDoc(i: number, pad = ''): string {
  return (
    `<?xml version='1.0' encoding='utf-8'?>\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">\n` +
    `<identifier>2.49.0.0.170.1.CO.${i}</identifier>\n<sender>servicio@ideam.gov.co</sender>\n` +
    `<sent>2026-12-02T14:35:02-00:00</sent>\n<status>Actual</status>\n<msgType>Alert</msgType>\n<scope>Public</scope>\n` +
    `<info>\n<language>en-CO</language>\n<category>Met</category>\n<event>Wind and waves warning ${i}</event>\n` +
    `<urgency>Future</urgency>\n<severity>Moderate</severity>\n<certainty>Likely</certainty>\n` +
    `<expires>2026-12-03T11:00:00-05:00</expires>\n<description>English text ${i}${pad}</description>\n` +
    `<area>\n<areaDesc>Caribbean ${i}</areaDesc>\n<polygon>${CO_RING}</polygon>\n</area>\n</info>\n` +
    `<info>\n<language>es-CO</language>\n<category>Met</category>\n<event>Advertencia por viento y oleaje ${i}</event>\n` +
    `<urgency>Future</urgency>\n<severity>Moderate</severity>\n<certainty>Likely</certainty>\n` +
    `<expires>2026-12-03T11:00:00-05:00</expires>\n<description>Texto en espanol ${i}</description>\n` +
    `<area>\n<areaDesc>Caribe ${i}</areaDesc>\n<polygon>${CO_RING}</polygon>\n</area>\n</info>\n</alert>`
  );
}

// ---- Saudi Arabia (NCM): RSS, guid in braces, pubDate GMT, one en-US info ----

function saIndex(count: number): string {
  const items = Array.from(
    { length: count },
    (_, i) =>
      `<item><guid>{sa-${i}}</guid><title>Raised dust, Eastern</title><link>${SA_BASE}sa-${i}.xml</link>` +
      `<description>Raised dust</description><author>cr@ncm.gov.sa</author>` +
      `<pubDate>Thu, 03 Dec 2026 09:48:47 GMT</pubDate></item>`
  ).join('');
  return (
    `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>` +
    `<title>Early Warning System from National Center of Meteorology, Saudi Arabia</title>` +
    `<link>https://www.ncm.gov.sa/en/cap-alerts</link><language>en</language>` +
    `<pubDate>Thu, 03 Dec 2026 12:56:02 GMT</pubDate>${items}</channel></rss>`
  );
}

function saDoc(i: number): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>sa-${i}</identifier>` +
    `<sender>cr@ncm.gov.sa</sender><sent>2026-12-03T12:48:47+03:00</sent><status>Actual</status>` +
    `<msgType>Alert</msgType><scope>Public</scope><info><language>en-US</language><category>Met</category>` +
    `<event>Raised dust</event><urgency>Expected</urgency><severity>Moderate</severity><certainty>Possible</certainty>` +
    `<effective>2026-12-03T13:00:00+03:00</effective><expires>2026-12-03T20:00:00+03:00</expires>` +
    `<headline>Watch, Raised dust ${i}</headline><description>Low visibility</description><instruction/>` +
    `<area><areaDesc>Eastern region ${i}</areaDesc><polygon>25.0,50.0 25.0,51.0 26.0,51.0 26.0,50.0 25.0,50.0</polygon></area>` +
    `</info></alert>`
  );
}

// ---- New Zealand (MetService): RSS, +13:00 pubDate, query-string document URLs, no <language> ----

function nzIndex(count: number): string {
  const items = Array.from(
    { length: count },
    (_, i) =>
      `<item>\n<title>Strong Wind Warning ${i}</title>\n<guid>nz.${i}</guid>\n<category>Met</category>\n` +
      `<pubDate>Thu, 03 Dec 2026 20:53:53 +1300</pubDate>\n<description>Severe gale</description>\n` +
      `<link>${NZ_BASE}nz.${i}</link>\n</item>\n`
  ).join('');
  return (
    `<?xml version="1.0" encoding="UTF-8" ?>\n<rss version="2.0">\n<channel>\n<title>Metservice Public CAP Alerts</title>\n` +
    `<link>https://www.metservice.com</link>\n<pubDate>Fri, 04 Dec 2026 01:57:29 +1300</pubDate>\n${items}</channel>\n</rss>`
  );
}

function nzDoc(i: number): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="no"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">` +
    `<identifier>nz.${i}</identifier><sender>https://www.metservice.com</sender><sent>2026-12-03T20:53:53+13:00</sent>` +
    `<status>Actual</status><msgType>Alert</msgType><scope>Public</scope><info><category>Met</category><event>wind</event>` +
    `<urgency>Future</urgency><severity>Moderate</severity><certainty>Likely</certainty>` +
    `<expires>2026-12-05T06:00:00+13:00</expires><headline>Strong Wind Warning ${i}</headline>` +
    `<description>Severe gale northwest</description>` +
    `<area><areaDesc>Canterbury High Country ${i}</areaDesc>` +
    `<polygon>-43.8,171.2 -43.8,171.3 -44.0,171.3 -44.0,171.2 -43.8,171.2</polygon></area></info></alert>`
  );
}

function ok(data: string): Promise<{ data: string; status: number }> {
  return Promise.resolve({ data, status: 200 });
}

/** Holds each request until released, recording the in-flight maximum. */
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

  releaseOne(): boolean {
    const next = this.held.shift();
    if (!next) {
      return false;
    }
    next();
    return true;
  }
}

describe('Colombia, Saudi Arabia and New Zealand national CAP feeds (the shipped map entries)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    mockGet.mockReset();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** A service over the real map entry, keyed by its real country code. */
  function serviceFor(code: 'co' | 'sa' | 'nz', feedOverride?: NationalCapFeed): NationalCapService {
    return new NationalCapService({
      feeds: { [code]: feedOverride ?? NATIONAL_CAP_FEEDS[code] },
      now: () => NOW,
      backoffJitter: () => 0.5
    });
  }

  function route(index: string, urlPrefix: string, docFor: (i: number) => string): void {
    mockGet.mockImplementation((url: string) => {
      if (!url.startsWith(urlPrefix)) {
        return ok(index);
      }
      const match = /(?:co|sa|nz)[-.](\d+)(?:\.xml)?$/.exec(url);
      return match ? ok(docFor(Number(match[1]))) : Promise.reject(new Error('unexpected URL'));
    });
  }

  describe('each feed end to end', () => {
    it('co: three warnings, closed rings, the en-CO info rather than es-CO', async () => {
      route(coIndex(3), CO_BASE, i => coDoc(i));
      const result = await serviceFor('co').getWarnings('co');

      expect(result.warnings).toHaveLength(3);
      expect(result.unavailableCount).toBe(0);
      for (const warning of result.warnings) {
        expect(warning.language).toBe('en-CO');
        expect(warning.event).toMatch(/^Wind and waves warning \d$/);
        expect(warning.polygons).toHaveLength(1);
        const ring = warning.polygons[0];
        expect(ring).toHaveLength(5);
        expect(ring[0]).toEqual(ring[ring.length - 1]);
        expect(warning.countryCode).toBe('co');
      }
    });

    it('sa: three warnings from the RSS index, one en-US info, closed rings', async () => {
      route(saIndex(3), SA_BASE, i => saDoc(i));
      const result = await serviceFor('sa').getWarnings('sa');

      expect(result.warnings).toHaveLength(3);
      expect(result.unavailableCount).toBe(0);
      for (const warning of result.warnings) {
        expect(warning.language).toBe('en-US');
        expect(warning.event).toBe('Raised dust');
        const ring = warning.polygons[0];
        expect(ring[0]).toEqual(ring[ring.length - 1]);
      }
    });

    it('nz: three warnings through query-string document URLs, the first info (no language)', async () => {
      route(nzIndex(3), NZ_BASE, i => nzDoc(i));
      const result = await serviceFor('nz').getWarnings('nz');

      expect(result.warnings).toHaveLength(3);
      expect(result.unavailableCount).toBe(0);
      for (const warning of result.warnings) {
        expect(warning.language).toBeUndefined();
        expect(warning.event).toBe('wind');
        expect(warning.polygons).toHaveLength(1);
      }
      const requested = mockGet.mock.calls.map(call => call[0] as string);
      expect(requested).toContain(`${NZ_BASE}nz.0`);
    });

    it('nz: an index with zero items is an honest empty, not an error', async () => {
      mockGet.mockImplementation(() => ok(nzIndex(0)));
      const result = await serviceFor('nz').getWarnings('nz');

      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
    });

    it.each([
      ['co', coIndex(1), CO_BASE],
      ['sa', saIndex(1), SA_BASE],
      ['nz', nzIndex(1), NZ_BASE]
    ] as const)('%s: an index entry linking off the allowlist is counted unavailable, never dropped (F1)', async (code, index, base) => {
      const offList = index.split(base).join('https://evil.example/cap/alert?id=');
      mockGet.mockImplementation(() => ok(offList));
      const result = await serviceFor(code).getWarnings(code);

      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(1);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('co size and fan-out', () => {
    /** A valid co document padded past the 2,000,000-byte default (R3). */
    function paddedCoDoc(): string {
      const base = coDoc(0, '');
      const doc = coDoc(0, 'x'.repeat(2_100_000 - Buffer.byteLength(base)));
      return doc;
    }

    it('the padded co document is 2,100,000 bytes and parses under the co bound', async () => {
      const doc = paddedCoDoc();
      expect(Buffer.byteLength(doc)).toBe(2_100_000);
      route(coIndex(1), CO_BASE, () => doc);
      const result = await serviceFor('co').getWarnings('co');

      expect(result.warnings).toHaveLength(1);
      expect(result.unavailableCount).toBe(0);
    });

    it('the same document under a feed without the bound is refused (the bound is what admits it)', async () => {
      const { maxDocumentBytes: _bound, ...unbounded } = NATIONAL_CAP_FEEDS.co;
      void _bound;
      const doc = paddedCoDoc();
      route(coIndex(1), CO_BASE, () => doc);
      const result = await serviceFor('co', unbounded).getWarnings('co');

      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(1);
      expect(() => parseCapDocument(doc)).toThrow('CAP document too large');
      expect(() => parseCapDocument(doc, 16_000_000)).not.toThrow();
    });

    it('a 17,000,000-byte body is refused with the fixed message and counted unavailable', async () => {
      const body = 'x'.repeat(17_000_000);
      expect(() => parseCapDocument(body, 16_000_000)).toThrow('CAP document too large');
      route(coIndex(1), CO_BASE, () => body);
      const result = await serviceFor('co').getWarnings('co');

      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(1);
    });

    it('the co request config carries maxContentLength and maxBodyLength of 16000000', async () => {
      route(coIndex(1), CO_BASE, i => coDoc(i));
      await serviceFor('co').getWarnings('co');

      expect(mockGet).toHaveBeenCalled();
      for (const call of mockGet.mock.calls) {
        const config = call[1] as { maxContentLength?: number; maxBodyLength?: number };
        expect(config.maxContentLength).toBe(16_000_000);
        expect(config.maxBodyLength).toBe(16_000_000);
      }
      expect(NATIONAL_CAP_FEEDS.co.maxDocumentBytes).toBe(16_000_000);
    });

    it('a transport rejection for an oversize index maps to the fixed IDEAM message', async () => {
      mockGet.mockImplementation(() =>
        Promise.reject({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 16000000 exceeded' })
      );
      await expect(serviceFor('co').getWarnings('co')).rejects.toThrow('IDEAM alert feed response too large');
    });

    it('over a 13-entry co index the in-flight maximum is exactly 2', async () => {
      const gauge = new InFlightGauge();
      mockGet.mockImplementation((url: string) => {
        if (url === NATIONAL_CAP_FEEDS.co.indexUrl) {
          return ok(coIndex(13));
        }
        const match = /co-(\d+)\.xml$/.exec(url);
        return match ? gauge.hold(coDoc(Number(match[1]))) : Promise.reject(new Error('unexpected URL'));
      });

      const promise = serviceFor('co').getWarnings('co');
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
      const result = await tracked;

      expect(NATIONAL_CAP_FEEDS.co.documentFetchConcurrency).toBe(2);
      expect(gauge.max).toBe(2);
      expect(result.warnings).toHaveLength(13);
      expect(result.unavailableCount).toBe(0);
    });
  });

  describe('allowlists (isAllowedFeedUrl over the shipped entries)', () => {
    it.each([
      ['nz', 'https://alerts.metservice.com/cap/alert?id=abc', 'alerts.metservice.com', '/cap/'],
      ['co', 'https://alertascap.ideam.gov.co/ospa/xml/cap/abc.xml', 'alertascap.ideam.gov.co', '/ospa/xml/'],
      ['sa', 'https://www.ncm.gov.sa/cap/en/alerts/abc.xml', 'www.ncm.gov.sa', '/cap/en/alerts/']
    ] as const)('%s: accepts its own document URL and refuses a traversal, http, a port and another host', (code, good, host, prefix) => {
      const feed = NATIONAL_CAP_FEEDS[code];
      expect(isAllowedFeedUrl(good, feed)).toBe(true);
      expect(isAllowedFeedUrl(`https://${host}${prefix}../x`, feed)).toBe(false);
      expect(isAllowedFeedUrl(good.replace('https:', 'http:'), feed)).toBe(false);
      expect(isAllowedFeedUrl(good.replace(host, `${host}:8443`), feed)).toBe(false);
      expect(isAllowedFeedUrl(good.replace(host, 'evil.example'), feed)).toBe(false);
    });

    it('sa also allows its index path', () => {
      expect(isAllowedFeedUrl('https://www.ncm.gov.sa/en/cap-alerts', NATIONAL_CAP_FEEDS.sa)).toBe(true);
    });
  });

  describe('map shape', () => {
    it('co, sa and nz are strict-shape feeds with no index window; IN/PH/ID set no bound, and ID is strict', () => {
      for (const code of ['co', 'sa', 'nz'] as const) {
        expect(NATIONAL_CAP_FEEDS[code].strictIndexShape).toBe(true);
        expect(NATIONAL_CAP_FEEDS[code].indexMaxAgeDays).toBeUndefined();
        expect(NATIONAL_CAP_FEEDS[code].requestsPerMinute).toBeUndefined();
      }
      expect(NATIONAL_CAP_FEEDS.sa.documentFetchConcurrency).toBeUndefined();
      expect(NATIONAL_CAP_FEEDS.nz.maxDocumentBytes).toBeUndefined();
      for (const code of ['in', 'ph', 'id'] as const) {
        const feed = NATIONAL_CAP_FEEDS[code];
        expect(feed.maxDocumentBytes).toBeUndefined();
        expect(feed.documentFetchConcurrency).toBeUndefined();
      }
      for (const code of ['in', 'ph'] as const) {
        expect(NATIONAL_CAP_FEEDS[code].strictIndexShape).toBeUndefined();
      }
      expect(NATIONAL_CAP_FEEDS.id.strictIndexShape).toBe(true);
    });
  });
});
