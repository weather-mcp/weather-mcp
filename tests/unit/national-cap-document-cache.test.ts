/**
 * National CAP documents have a cache of their own, with room for at least 1,000 entries.
 *
 * SMN Argentina answers 180 documents and then refuses for 10 minutes. The rest of a longer list is
 * read on a later question, which works only while the first part is still cached. With a small
 * `CACHE_MAX_SIZE` and one shared cache, the list was never complete.
 *
 * The real `NationalCapService` runs behind a mocked axios instance. The service and its caches read
 * the same fake system time, and requests are counted at the mock.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { CacheConfig } from '../../src/config/cache.js';
import {
  NationalCapService,
  NATIONAL_CAP_DOCUMENT_CACHE_MIN_ENTRIES,
  NATIONAL_CAP_FEEDS
} from '../../src/services/nationalCap.js';
import type { NationalCapFeed } from '../../src/types/cap.js';
import { logger } from '../../src/utils/logger.js';

const START = new Date('2026-12-21T18:00:00Z');
const MINUTE = 60_000;
const PUB_DATE = 'Mon, 21 Dec 2026 17:00:00 GMT';

const config = CacheConfig as unknown as { enabled: boolean; maxSize: number };
const saved = { enabled: config.enabled, maxSize: config.maxSize };

const SACHET = 'https://sachet.ndma.gov.in/cap_public_website';
const DOC = `${SACHET}/doc`;
const POLY = `${SACHET}/poly`;
const LINKED_FEED: NationalCapFeed = {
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

function indexXml(indexUrl: string, links: string[]): string {
  const items = links
    .map(link => `<item><guid>${link}</guid><link>${link}</link><pubDate>${PUB_DATE}</pubDate></item>`)
    .join('');
  return `<rss version="2.0"><channel><title>Test</title><link>${indexUrl}</link>${items}</channel></rss>`;
}

/** A warning in force. `parameter` and `polygon` are raw elements for the info block and its area. */
function docXml(id: string, parameter = '', polygon = ''): string {
  return (
    `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${id}</identifier><sender>test-sender</sender>` +
    `<sent>2026-12-21T06:00:00-03:00</sent><status>Actual</status><msgType>Alert</msgType><scope>Public</scope>` +
    `<info><language>en</language><event>Storm</event><severity>Moderate</severity>` +
    `<expires>2026-12-23T00:00:00-03:00</expires><headline>Storm ${id}</headline>${parameter}` +
    `<area><areaDesc>Zone ${id}</areaDesc>${polygon}</area></info></alert>`
  );
}

function reads(url: string): number {
  return mockGet.mock.calls.filter(call => call[0] === url).length;
}

/** Built on real timers, so the cleanup intervals are not fake ones. */
function openService(feeds?: Record<string, NationalCapFeed>): NationalCapService {
  const service = new NationalCapService({ feeds, backoffJitter: () => 0.5 });
  vi.useFakeTimers();
  vi.setSystemTime(START);
  return service;
}

/** One entry with a linked polygon: a full read is one index, one document and one polygon request. */
function serveLinked(): void {
  const bodies = new Map([
    [LINKED_FEED.indexUrl, indexXml(LINKED_FEED.indexUrl, [DOC])],
    [DOC, docXml('IN-1', `<parameter><valueName>Polygon URL</valueName><value>${POLY}</value></parameter>`)],
    [POLY, '<alert><identifier>poly</identifier><polygon>10,10 10,20 20,20 10,10</polygon></alert>']
  ]);
  mockGet.mockImplementation(async (url: string) => {
    const data = bodies.get(url);
    if (data === undefined) throw new Error(`unexpected url: ${url}`);
    return { data, status: 200 };
  });
}

const linkedReads = (): number[] => [reads(LINKED_FEED.indexUrl), reads(DOC), reads(POLY)];

describe('national CAP: the document cache', () => {
  beforeEach(() => {
    config.enabled = true;
    mockGet.mockReset();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    config.enabled = saved.enabled;
    config.maxSize = saved.maxSize;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('completes a list of 304 behind a limit of 180, with CACHE_MAX_SIZE at 100', async () => {
    config.maxSize = 100;
    const indexUrl = NATIONAL_CAP_FEEDS.ar.indexUrl;
    const links = Array.from(
      { length: 304 },
      (_, i) => `https://ssl.smn.gob.ar/feeds/CAP/xml_generados/CAP_${i}.xml`
    );
    const index = indexXml(indexUrl, links);
    // 180 documents, then 429 until 10 minutes have passed with no document request.
    let documentRequests = 0;
    let answered = 0;
    let lastRequest = -Infinity;
    mockGet.mockImplementation(async (url: string) => {
      if (url === indexUrl) return { data: index, status: 200 };
      documentRequests += 1;
      if (Date.now() - lastRequest >= 10 * MINUTE) answered = 0;
      lastRequest = Date.now();
      if (answered >= 180) throw { response: { status: 429 } };
      answered += 1;
      const ring = '<polygon>-45,-70 -45,-69 -46,-69 -46,-70 -45,-70</polygon>';
      return { data: docXml(url, '', ring), status: 200 };
    });
    const service = openService();

    const first = await service.getWarnings('ar');
    expect(first.warnings).toHaveLength(180);
    expect(first.unavailableCount).toBe(124);

    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    const second = await service.getWarnings('ar');
    expect(second.warnings).toHaveLength(304);
    expect(second.unavailableCount).toBe(0);

    const before = documentRequests;
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    const third = await service.getWarnings('ar');
    expect(third.warnings).toHaveLength(304);
    expect(documentRequests).toBe(before);
    expect(reads(indexUrl)).toBe(3);
  });

  it('has room for 1,000 entries, or for CACHE_MAX_SIZE when that is more', () => {
    expect(NATIONAL_CAP_DOCUMENT_CACHE_MIN_ENTRIES).toBe(1000);

    // The statistics add the list cache (CACHE_MAX_SIZE) to the document cache.
    config.maxSize = 100;
    expect(new NationalCapService().getCacheStats().maxSize).toBe(100 + 1000);
    config.maxSize = 5000;
    expect(new NationalCapService().getCacheStats().maxSize).toBe(5000 + 5000);
  });

  it('adds up the statistics of both caches', async () => {
    serveLinked();
    const service = openService({ in: LINKED_FEED });

    await service.getWarnings('in');
    // The list, the document and the polygon: each one missed, then stored.
    expect(service.getCacheStats()).toMatchObject({ hits: 0, misses: 3, evictions: 0, size: 3 });

    await service.getWarnings('in');
    expect(service.getCacheStats()).toMatchObject({ hits: 1, misses: 3, size: 3 });

    // The list has expired: it misses, and the document and the polygon hit.
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    await service.getWarnings('in');
    expect(service.getCacheStats()).toMatchObject({ hits: 3, misses: 4, size: 3 });
    expect(linkedReads()).toEqual([2, 1, 1]);
  });

  it('keeps nothing with the cache off, and reads everything again', async () => {
    config.enabled = false;
    serveLinked();
    const service = openService({ in: LINKED_FEED });

    await service.getWarnings('in');
    // The size shows the write guards: a skipped read alone would leave entries behind.
    expect(service.getCacheStats().size).toBe(0);
    const second = await service.getWarnings('in');

    expect(second.warnings).toHaveLength(1);
    expect(service.getCacheStats().size).toBe(0);
    expect(linkedReads()).toEqual([2, 2, 2]);
  });

  it('clearCache empties both, so the next question reads everything again', async () => {
    serveLinked();
    const service = openService({ in: LINKED_FEED });
    await service.getWarnings('in');

    service.clearCache();
    expect(service.getCacheStats().size).toBe(0);
    await service.getWarnings('in');

    expect(linkedReads()).toEqual([2, 2, 2]);
  });
});
