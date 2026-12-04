/**
 * Indonesia (BMKG) under `strictIndexShape` (plan `plan-national-cap-strict-index-id`, T1).
 *
 * The service drives the real map entry (`NATIONAL_CAP_FEEDS.id`), so the shipped flag is what is
 * tested; `LOOSE` is the same entry without the flag, the pre-change parse. Bodies are literals: the
 * live channel title and link are written out, never built from the feed object (G160).
 *
 * `getIndex` is the diagnostic path: uncached, and it fetches no documents. `getWarnings` makes its
 * own index GET. Each row therefore builds a fresh service per method, asserts the index-GET count
 * per method, and asserts document-URL parity through `getWarnings` only (triage codex-R1).
 *
 * axios is mocked down to `default.create` (G70). BMKG's 60/min limiter spaces request starts 1 s
 * apart on the faked `Date`, so each call is started, the clock advanced, then the call awaited
 * (G133).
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

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed, NationalCapResult } from '../../src/types/cap.js';

const NOW_ISO = '2026-12-04T05:00:00Z';
const SHAPE_ERROR = `${NATIONAL_CAP_FEEDS.id.publisher} alert feed index has an unexpected shape`;
const INDEX_URL = 'https://www.bmkg.go.id/alerts/nowcast/en';
/** Longer than every limiter wait a row makes (index + 3 documents, 1 s apart); far below the 40 s refresh deadline. */
const ADVANCE_MS = 10_000;

const LOOSE: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.id, strictIndexShape: undefined };

const LIVE_TITLE = '<title>BMKG Weather Alerts</title>';
const LIVE_LINK = '<link>https://www.bmkg.go.id/alerts/nowcast/en/rss.xml</link>';

const docUrl = (i: number) => `https://www.bmkg.go.id/alerts/nowcast/doc/${i}.xml`;
const item = (i: number) => `<item><guid isPermaLink="false">bmkg-${i}</guid><link>${docUrl(i)}</link></item>`;

function rss(channelBody: string, rssBody = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0">${rssBody}<channel>${channelBody}</channel></rss>`;
}

function bmkgDoc(i: number): string {
  return `<?xml version="1.0" ?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
  <identifier>BMKG-${i}</identifier>
  <sender>cuaca.ekstrem@bmkg.go.id</sender>
  <sent>2026-12-04T04:00:00+07:00</sent>
  <status>Actual</status>
  <msgType>Alert</msgType>
  <scope>Public</scope>
  <info>
    <language>en</language>
    <event>Thunderstorm</event>
    <urgency>Immediate</urgency>
    <severity>Moderate</severity>
    <certainty>Observed</certainty>
    <expires>2099-01-01T00:00:00+00:00</expires>
    <headline>Test BMKG headline ${i}</headline>
    <area>
      <areaDesc>Test Area</areaDesc>
      <polygon>-7,106 -7,107 -6,107 -7,106</polygon>
    </area>
  </info>
</alert>`;
}

/** Serve `indexXml` at the BMKG index URL and a live CAP document at every BMKG document URL. */
function serve(indexXml: string): void {
  mockGet.mockImplementation((url: string) => {
    if (url === INDEX_URL) return Promise.resolve({ data: indexXml, status: 200 });
    const doc = /\/alerts\/nowcast\/doc\/(\d+)\.xml$/.exec(url);
    if (doc) return Promise.resolve({ data: bmkgDoc(Number(doc[1])), status: 200 });
    return Promise.reject(new Error(`unexpected URL in test: ${url}`));
  });
}

function makeService(feed: NationalCapFeed = NATIONAL_CAP_FEEDS.id): NationalCapService {
  return new NationalCapService({ feeds: { id: feed }, now: () => new Date(NOW_ISO), backoffJitter: () => 0 });
}

/** Start the call, advance past the limiter waits, then read how it settled. */
async function settle<T>(call: () => Promise<T>): Promise<{ value?: T; error?: unknown }> {
  const settled = call().then(
    value => ({ value }),
    (error: unknown) => ({ error })
  );
  await vi.advanceTimersByTimeAsync(ADVANCE_MS);
  return settled;
}

const urls = (): string[] => mockGet.mock.calls.map(c => c[0] as string);
const docUrls = (): string[] => urls().filter(u => u !== INDEX_URL).sort();
const indexGets = (): number => urls().filter(u => u === INDEX_URL).length;

/** One `getWarnings` on a fresh service, with the calls it made. */
async function warningsOn(feed: NationalCapFeed, body: string) {
  mockGet.mockClear();
  serve(body);
  const result = await settle(() => makeService(feed).getWarnings('id'));
  return { ...result, urls: urls(), docUrls: docUrls(), indexGets: indexGets() };
}

/** One `getIndex` on a fresh service, with the calls it made. */
async function indexOn(feed: NationalCapFeed, body: string) {
  mockGet.mockClear();
  serve(body);
  const result = await settle(() => makeService(feed).getIndex('id'));
  return { ...result, urls: urls() };
}

describe('Indonesia (BMKG) strict index shape', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_ISO));
    mockGet.mockReset();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('map pin: id is strict and names no extra quiet-link host', () => {
    expect(NATIONAL_CAP_FEEDS.id.strictIndexShape).toBe(true);
    expect(NATIONAL_CAP_FEEDS.id.quietIndexLinkHosts).toBeUndefined();
    expect(NATIONAL_CAP_FEEDS.id.indexUrl).toBe(INDEX_URL);
    expect(LOOSE.strictIndexShape).toBeUndefined();
  });

  describe('live-shaped quiet channel is an honest empty', () => {
    const QUIET = `<rss version="2.0"><channel>${LIVE_TITLE}${LIVE_LINK}</channel></rss>`;

    it('getIndex: empty, none dropped, one index GET', async () => {
      const run = await indexOn(NATIONAL_CAP_FEEDS.id, QUIET);
      expect(run.error).toBeUndefined();
      expect(run.value).toEqual({ entries: [], trimmed: false, dropped: 0 });
      expect(run.urls).toEqual([INDEX_URL]);
    });

    it('getWarnings: no warnings, nothing unavailable, only the index fetched', async () => {
      const run = await warningsOn(NATIONAL_CAP_FEEDS.id, QUIET);
      expect(run.error).toBeUndefined();
      const result = run.value as NationalCapResult;
      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
      expect(run.urls).toEqual([INDEX_URL]);
    });
  });

  describe('refused with the fixed message, no document fetched', () => {
    const rows: Array<{ name: string; body: string }> = [
      { name: 'error element in the channel, no item', body: rss(`${LIVE_TITLE}${LIVE_LINK}<error>maintenance</error>`) },
      {
        name: 'error element in the channel beside one valid item',
        body: rss(`${LIVE_TITLE}${LIVE_LINK}<error>maintenance</error>${item(1)}`)
      },
      { name: 'error element as a child of rss', body: rss(`${LIVE_TITLE}${LIVE_LINK}`, '<error>maintenance</error>') },
      { name: 'no item, no title', body: rss(LIVE_LINK) },
      { name: 'no item, blank title', body: rss(`<title>   </title>${LIVE_LINK}`) },
      {
        name: 'no item, link on bare bmkg.go.id',
        body: rss(`${LIVE_TITLE}<link>https://bmkg.go.id/alerts/nowcast/en/rss.xml</link>`)
      },
      {
        name: 'no item, http link on www.bmkg.go.id',
        body: rss(`${LIVE_TITLE}<link>http://www.bmkg.go.id/alerts/nowcast/en/rss.xml</link>`)
      },
      {
        name: 'no item, link with a port',
        body: rss(`${LIVE_TITLE}<link>https://www.bmkg.go.id:8443/alerts/nowcast/en/rss.xml</link>`)
      },
      { name: 'no item, no link', body: rss(LIVE_TITLE) }
    ];

    it.each(rows)('$name', async ({ body }) => {
      const run = await warningsOn(NATIONAL_CAP_FEEDS.id, body);
      expect(run.value).toBeUndefined();
      expect(run.error).toBeInstanceOf(Error);
      expect((run.error as Error).message).toBe(SHAPE_ERROR);
      expect(run.urls).toEqual([INDEX_URL]);
    });
  });

  describe('control: the same bodies without the flag read as empty (pre-change behaviour)', () => {
    const rows: Array<{ name: string; body: string }> = [
      { name: 'error element in the channel, no item', body: rss(`${LIVE_TITLE}${LIVE_LINK}<error>maintenance</error>`) },
      { name: 'no item, no title', body: rss(LIVE_LINK) }
    ];

    it.each(rows)('$name', async ({ body }) => {
      const run = await warningsOn(LOOSE, body);
      expect(run.error).toBeUndefined();
      const result = run.value as NationalCapResult;
      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
      expect(run.urls).toEqual([INDEX_URL]);
    });
  });

  describe('a non-element member is counted, not dropped', () => {
    const BODY = rss(`${LIVE_TITLE}${LIVE_LINK}<item/>${item(1)}`);

    it('strict getWarnings: the valid warning, and the empty item counted unavailable', async () => {
      const run = await warningsOn(NATIONAL_CAP_FEEDS.id, BODY);
      expect(run.error).toBeUndefined();
      const result = run.value as NationalCapResult;
      expect(result.warnings.map(w => w.identifier)).toEqual(['BMKG-1']);
      expect(result.unavailableCount).toBe(1);
      expect(run.indexGets).toBe(1);
      expect(run.docUrls).toEqual([docUrl(1)]);
    });

    it('strict getIndex: one entry, one dropped', async () => {
      const run = await indexOn(NATIONAL_CAP_FEEDS.id, BODY);
      expect(run.error).toBeUndefined();
      expect(run.value?.entries).toHaveLength(1);
      expect(run.value?.dropped).toBe(1);
      expect(run.urls).toEqual([INDEX_URL]);
    });

    it('control: without the flag the empty item is dropped silently', async () => {
      const run = await warningsOn(LOOSE, BODY);
      expect(run.error).toBeUndefined();
      const result = run.value as NationalCapResult;
      expect(result.warnings.map(w => w.identifier)).toEqual(['BMKG-1']);
      expect(result.unavailableCount).toBe(0);
    });
  });

  describe('an index with items reads as before', () => {
    const BODY = rss(`<title>BMKG</title>${item(1)}${item(2)}${item(3)}`);

    it('getIndex: strict and loose give equal results, one index GET each', async () => {
      const strict = await indexOn(NATIONAL_CAP_FEEDS.id, BODY);
      const loose = await indexOn(LOOSE, BODY);
      expect(strict.error).toBeUndefined();
      expect(strict.value?.entries).toHaveLength(3);
      expect(strict.value).toEqual(loose.value);
      expect(strict.urls).toEqual([INDEX_URL]);
      expect(loose.urls).toEqual([INDEX_URL]);
    });

    it('getWarnings: strict and loose fetch the same documents and return the same warnings', async () => {
      const strict = await warningsOn(NATIONAL_CAP_FEEDS.id, BODY);
      const loose = await warningsOn(LOOSE, BODY);
      expect(strict.error).toBeUndefined();
      expect(loose.error).toBeUndefined();
      expect(strict.indexGets).toBe(1);
      expect(loose.indexGets).toBe(1);
      expect(strict.docUrls).toEqual([docUrl(1), docUrl(2), docUrl(3)]);
      expect(strict.docUrls).toEqual(loose.docUrls);
      expect(strict.value).toEqual(loose.value);
      expect((strict.value as NationalCapResult).warnings).toHaveLength(3);
      expect((strict.value as NationalCapResult).unavailableCount).toBe(0);
    });
  });
});
