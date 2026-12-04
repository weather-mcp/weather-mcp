import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The axios mock of national-cap-service.test.ts: a hoisted `mockGet` behind `default.create`, so
// the service's own client `get` is the seam (G70).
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
import { MAX_DOCUMENT_BYTES } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

/**
 * The T1 fixture: a five-entry trim of SACHET's live HTML index (2026-12-04 02:30Z capture). Its
 * stamps run from Thu, 03 Dec 2026 19:42:43 GMT to Fri, 04 Dec 2026 01:28:15 GMT.
 */
const FIXTURE = readFileSync(join(process.cwd(), 'tests/fixtures/sachet-index-html.html'), 'utf-8');

/**
 * The frozen clock, anchored just after the fixture's newest stamp (01:28:15Z). The documents
 * below expire at `ACTIVE_EXPIRES` (after it) or `EXPIRED_EXPIRES` (before it), so the read view
 * is fixed by this instant (G67).
 */
const NOW = '2026-12-04T02:00:00Z';
const ACTIVE_EXPIRES = '2026-12-04T05:00:00+00:00';
const EXPIRED_EXPIRES = '2026-12-04T01:00:00+00:00';

const INDEX_URL = 'https://sachet.ndma.gov.in/cap_public_website/rss/rss_india.xml';
const DOC_PREFIX = 'https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=';

/** The fixture's five (identifier, stamp) pairs, as literals (G160). */
const ENTRIES: ReadonlyArray<{ id: string; stamp: string }> = [
  { id: '1796347304308036', stamp: 'Fri, 04 Dec 2026 01:28:15 GMT' },
  { id: '1796347303187036', stamp: 'Fri, 04 Dec 2026 01:25:22 GMT' },
  { id: '1796333863507008', stamp: 'Thu, 03 Dec 2026 21:38:32 GMT' },
  { id: '1796326962456041', stamp: 'Thu, 03 Dec 2026 19:54:11 GMT' },
  { id: '1796326957432007', stamp: 'Thu, 03 Dec 2026 19:42:43 GMT' }
];
/** The last fixture entry's document is expired at `NOW`; the other four are active. */
const EXPIRED_ID = '1796326957432007';

const docUrl = (id: string): string => `${DOC_PREFIX}${id}`;
const polyUrl = (id: string): string => `https://sachet.ndma.gov.in/cap_public_website/poly-${id}`;

const RING1 = '10,10 10,20 20,20 10,10';

/** SACHET-shaped document (`cap:` prefix, linked polygon), as in national-cap-service.test.ts. */
function sachetDoc(opts: { identifier: string; expires: string; polygonUrl: string }): string {
  return `<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">
<cap:identifier>${opts.identifier}</cap:identifier>
<cap:sender>Test-SDMA</cap:sender>
<cap:sent>2026-12-03T19:00:00+00:00</cap:sent>
<cap:status>Actual</cap:status>
<cap:msgType>Alert</cap:msgType>
<cap:scope>Public</cap:scope>
<cap:info>
<cap:language>en</cap:language>
<cap:event>Thunderstorm</cap:event>
<cap:urgency>Expected</cap:urgency>
<cap:severity>Moderate</cap:severity>
<cap:certainty>Possible</cap:certainty>
<cap:expires>${opts.expires}</cap:expires>
<cap:headline>Test headline</cap:headline>
<cap:parameter><cap:valueName>Polygon URL</cap:valueName><cap:value>${opts.polygonUrl}</cap:value></cap:parameter>
<cap:area>
<cap:areaDesc>Test District</cap:areaDesc>
</cap:area>
</cap:info>
</cap:alert>`;
}

/** A linked SACHET polygon document. */
function polygonDoc(rings: string[]): string {
  return `<alert><identifier>poly-doc</identifier>${rings.map(r => `<polygon>${r}</polygon>`).join('')}</alert>`;
}

/** An RSS index carrying the same (guid, link, pubDate) values the HTML page renders. */
function rssIndex(items: ReadonlyArray<{ id: string; stamp: string }>): string {
  const itemsXml = items
    .map(
      i =>
        `<item><guid isPermaLink="false">${i.id}</guid><link>${docUrl(i.id)}</link><pubDate>${i.stamp}</pubDate></item>`
    )
    .join('');
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>CAP Integrated Alert System Warning Updates</title>${itemsXml}</channel></rss>`;
}

const LIST_OPEN = '<dl style="padding-right:1em">\n';
const LIST_CLOSE = '</dl>';

/** One entry in the fixture's own markup; `stamp: undefined` writes no stamp span. */
function entryMarkup(href: string, stamp: string | undefined): string {
  return `<dd>\n<a href="${href}">Test alert</a>\n</dd>\n<dt>\n<br>\n${
    stamp === undefined ? '' : `<span class="comments">${stamp}</span>\n`
  }</dt>\n`;
}

/** The fixture with extra entry markup appended inside its list. */
function withExtraEntries(extra: string): string {
  const at = FIXTURE.indexOf(LIST_CLOSE);
  return FIXTURE.slice(0, at) + extra + FIXTURE.slice(at);
}

/** The fixture's page with its list replaced by `entries`. */
function withEntries(entries: string): string {
  const open = FIXTURE.indexOf(LIST_OPEN) + LIST_OPEN.length;
  const close = FIXTURE.indexOf(LIST_CLOSE);
  return FIXTURE.slice(0, open) + entries + FIXTURE.slice(close);
}

function textResponse(data: string) {
  return Promise.resolve({ data, status: 200 });
}

type MockCall = [string, unknown?];

function calledUrls(): string[] {
  return (mockGet.mock.calls as unknown as MockCall[]).map(c => c[0]);
}

describe('NationalCapService — SACHET HTML index through the real `in` feed', () => {
  let currentTime: Date;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  /** The index body the mock serves; each test sets it. */
  let indexBody: string;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    currentTime = new Date(NOW);
    mockGet.mockReset();
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    indexBody = FIXTURE;
    mockGet.mockImplementation((url: string) => {
      if (url === INDEX_URL) return textResponse(indexBody);
      const doc = ENTRIES.find(e => url === docUrl(e.id));
      if (doc) {
        return textResponse(
          sachetDoc({
            identifier: `doc-${doc.id}`,
            expires: doc.id === EXPIRED_ID ? EXPIRED_EXPIRES : ACTIVE_EXPIRES,
            polygonUrl: polyUrl(doc.id)
          })
        );
      }
      if (ENTRIES.some(e => url === polyUrl(e.id))) return textResponse(polygonDoc([RING1]));
      return Promise.reject({ response: { status: 404 } });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeService(feed: NationalCapFeed = NATIONAL_CAP_FEEDS.in): NationalCapService {
    return new NationalCapService({
      feeds: { in: feed },
      now: () => currentTime,
      backoffJitter: () => 0.5
    });
  }

  /** Advance both clocks past the alerts list TTL (5 min, literal), so the next call refreshes. */
  function expireListCache(): void {
    currentTime = new Date(currentTime.getTime() + 300_001);
    vi.setSystemTime(currentTime);
  }

  function unpairedWarns(): Array<[string, Record<string, unknown>?]> {
    return (warnSpy.mock.calls as Array<[string, Record<string, unknown>?]>).filter(
      c => c[0] === 'National CAP HTML index entries not read'
    );
  }

  it('the shipped `in` entry sets the HTML fallback', () => {
    expect(NATIONAL_CAP_FEEDS.in.htmlIndexFallback).toBe('sachet');
  });

  it('HTML read: the fixture index yields the active warnings, every entry read, no other request', async () => {
    const result = await makeService().getWarnings('in');

    expect(result.warnings.map(w => w.identifier).sort()).toEqual([
      'doc-1796326962456041',
      'doc-1796333863507008',
      'doc-1796347303187036',
      'doc-1796347304308036'
    ]);
    expect(result.unavailableCount).toBe(0);
    expect(result.indexTrimmed).toBe(false);
    expect(result.polygonUnavailableCount).toBe(0);

    expect(calledUrls().sort()).toEqual(
      [
        INDEX_URL,
        `${DOC_PREFIX}1796347304308036`,
        `${DOC_PREFIX}1796347303187036`,
        `${DOC_PREFIX}1796333863507008`,
        `${DOC_PREFIX}1796326962456041`,
        `${DOC_PREFIX}1796326957432007`,
        polyUrl('1796347304308036'),
        polyUrl('1796347303187036'),
        polyUrl('1796333863507008'),
        polyUrl('1796326962456041')
      ].sort()
    );
    expect(unpairedWarns()).toHaveLength(0);
  });

  it('same cache key as RSS (G5): an HTML refresh after an RSS one fetches no document; a changed stamp refetches exactly that one', async () => {
    const service = makeService();

    indexBody = rssIndex(ENTRIES);
    const fromRss = await service.getWarnings('in');
    expect(fromRss.warnings).toHaveLength(4);
    const docGets = (): string[] => calledUrls().filter(url => url.startsWith(DOC_PREFIX));
    expect(docGets()).toHaveLength(5);

    mockGet.mockClear();
    expireListCache();
    indexBody = FIXTURE;
    const fromHtml = await service.getWarnings('in');
    expect(calledUrls()).toEqual([INDEX_URL]);
    expect(fromHtml.warnings.map(w => w.identifier).sort()).toEqual(
      fromRss.warnings.map(w => w.identifier).sort()
    );
    expect(fromHtml.unavailableCount).toBe(0);

    mockGet.mockClear();
    expireListCache();
    indexBody = FIXTURE.replace(
      '<span class="comments">Thu, 03 Dec 2026 21:38:32 GMT</span>',
      '<span class="comments">Thu, 03 Dec 2026 21:45:00 GMT</span>'
    );
    expect(indexBody).not.toBe(FIXTURE);
    await service.getWarnings('in');
    expect(docGets()).toEqual([`${DOC_PREFIX}1796333863507008`]);
  });

  it('unpaired counted: an off-allowlist, a relative and a stamp-less link are unavailable, never requested, one count-only warn', async () => {
    const offAllowlist = 'https://evil.example/cap_public_website/FetchXMLFile?identifier=9001';
    const relative = 'FetchXMLFile?identifier=9002';
    const stampless = `${DOC_PREFIX}9003`;
    indexBody = withExtraEntries(
      entryMarkup(offAllowlist, 'Thu, 03 Dec 2026 19:00:00 GMT') +
        entryMarkup(relative, 'Thu, 03 Dec 2026 19:00:00 GMT') +
        entryMarkup(stampless, undefined)
    );

    const result = await makeService().getWarnings('in');

    expect(result.unavailableCount).toBe(3);
    expect(result.warnings).toHaveLength(4);
    const requested = calledUrls();
    for (const id of ['9001', '9002', '9003']) {
      expect(requested.some(url => url.includes(id))).toBe(false);
    }

    const warns = unpairedWarns();
    expect(warns).toHaveLength(1);
    expect(warns[0][1]).toEqual({
      country: 'in',
      count: 3,
      reason: 'html-index-unpaired',
      securityEvent: true
    });
    const serialized = JSON.stringify(warns[0]);
    expect(serialized).not.toContain('://');
    expect(serialized.toLowerCase()).not.toContain('fetchxmlfile');
    // No allowlist warn: the reader never handed the off-allowlist link to the document stage.
    const notAllowed = (warnSpy.mock.calls as Array<[string, Record<string, unknown>?]>).filter(
      c => c[1]?.reason === 'url-not-allowed'
    );
    expect(notAllowed).toHaveLength(0);
  });

  describe('fail closed: no document request', () => {
    it('a non-SACHET HTML page rejects with the index shape error', async () => {
      indexBody = '<!DOCTYPE html><html><head><title>Maintenance</title></head><body><a href="/x">x</a></body></html>';
      await expect(makeService().getWarnings('in')).rejects.toThrow('NDMA SACHET alert feed index has an unexpected shape');
      expect(calledUrls()).toEqual([INDEX_URL]);
    });

    it('the SACHET page with zero entries rejects with the index shape error', async () => {
      indexBody = withEntries('');
      expect(indexBody).toContain('CAP Integrated Alert System Warning Updates');
      expect(indexBody).not.toContain('FetchXMLFile');
      await expect(makeService().getWarnings('in')).rejects.toThrow('NDMA SACHET alert feed index has an unexpected shape');
      expect(calledUrls()).toEqual([INDEX_URL]);
    });

    it('a maintenance page whose feed is commented out rejects with the index shape error, index-only trace', async () => {
      indexBody =
        '<html><body><h1>Scheduled maintenance</h1><!--' +
        FIXTURE.slice(FIXTURE.indexOf('<div id="logo">'), FIXTURE.indexOf('</body>')) +
        '--></body></html>';
      expect(indexBody).toContain('CAP Integrated Alert System Warning Updates');
      expect(indexBody).toContain(`${DOC_PREFIX}1796347304308036`);
      await expect(makeService().getWarnings('in')).rejects.toThrow('NDMA SACHET alert feed index has an unexpected shape');
      expect(calledUrls()).toEqual([INDEX_URL]);
    });

    it("an empty body ('', G111) goes the RSS way and rejects with today's XML message", async () => {
      indexBody = '';
      await expect(makeService().getWarnings('in')).rejects.toThrow('NDMA SACHET alert feed index has an unexpected shape');
      expect(calledUrls()).toEqual([INDEX_URL]);
    });

    it('an HTML body over the byte bound (2,000,001 bytes) rejects with the size message', async () => {
      // The default bound, as a literal (G160).
      expect(MAX_DOCUMENT_BYTES).toBe(2_000_000);
      const padding = ' '.repeat(2_000_001 - Buffer.byteLength(FIXTURE));
      indexBody = FIXTURE + padding;
      expect(Buffer.byteLength(indexBody)).toBe(2_000_001);
      await expect(makeService().getWarnings('in')).rejects.toThrow('NDMA SACHET alert feed response too large');
      expect(calledUrls()).toEqual([INDEX_URL]);
    });
  });

  it("without the field: the same feed fed the HTML fixture rejects with today's message", async () => {
    const withoutField: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.in, htmlIndexFallback: undefined };
    await expect(makeService(withoutField).getWarnings('in')).rejects.toThrow(
      'NDMA SACHET alert feed index has an unexpected shape'
    );
    expect(calledUrls()).toEqual([INDEX_URL]);
  });

  it('RSS through the real `in`: the same warnings, counts and requests as a copy without the field', async () => {
    indexBody = rssIndex(ENTRIES);

    const real = await makeService().getWarnings('in');
    const realUrls = calledUrls();

    mockGet.mockClear();
    const withoutField: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.in };
    delete withoutField.htmlIndexFallback;
    const copy = await makeService(withoutField).getWarnings('in');

    expect(real).toEqual(copy);
    expect(real.warnings).toHaveLength(4);
    expect(real.unavailableCount).toBe(0);
    expect(calledUrls()).toEqual(realUrls);
    expect(realUrls).toHaveLength(10);
    expect(unpairedWarns()).toHaveLength(0);
  });

  describe('getIndex', () => {
    it("HTML: indexFormat is 'html' and dropped includes the unpaired links", async () => {
      indexBody = withExtraEntries(
        entryMarkup('https://evil.example/cap_public_website/FetchXMLFile?identifier=9001', 'Thu, 03 Dec 2026 19:00:00 GMT') +
          entryMarkup(`${DOC_PREFIX}9003`, undefined)
      );
      const result = await makeService().getIndex('in');
      expect(result.indexFormat).toBe('html');
      expect(result.dropped).toBe(2);
      expect(result.trimmed).toBe(false);
      expect(result.entries.map(e => [e.identifier, e.documentUrl, e.published])).toEqual([
        ['1796347304308036', `${DOC_PREFIX}1796347304308036`, 'Fri, 04 Dec 2026 01:28:15 GMT'],
        ['1796347303187036', `${DOC_PREFIX}1796347303187036`, 'Fri, 04 Dec 2026 01:25:22 GMT'],
        ['1796333863507008', `${DOC_PREFIX}1796333863507008`, 'Thu, 03 Dec 2026 21:38:32 GMT'],
        ['1796326962456041', `${DOC_PREFIX}1796326962456041`, 'Thu, 03 Dec 2026 19:54:11 GMT'],
        ['1796326957432007', `${DOC_PREFIX}1796326957432007`, 'Thu, 03 Dec 2026 19:42:43 GMT']
      ]);
    });

    it('RSS: the result has exactly entries, trimmed and dropped (no indexFormat key)', async () => {
      indexBody = rssIndex(ENTRIES);
      const result = await makeService().getIndex('in');
      expect(Object.keys(result)).toEqual(['entries', 'trimmed', 'dropped']);
      expect(result.entries).toHaveLength(5);
      expect(result.dropped).toBe(0);
    });
  });

  it('trim: a 201-entry HTML index fires the trim warn once and the read view carries indexTrimmed', async () => {
    const entries = Array.from({ length: 201 }, (_unused, i) =>
      entryMarkup(`${DOC_PREFIX}${700_000 + i}`, 'Thu, 03 Dec 2026 19:00:00 GMT')
    ).join('');
    indexBody = withEntries(entries);

    const result = await makeService().getWarnings('in');

    expect(result.indexTrimmed).toBe(true);
    // 200 read entries, every document a 404.
    expect(result.unavailableCount).toBe(200);
    const trimWarnings = (warnSpy.mock.calls as Array<[string, Record<string, unknown>?]>).filter(
      c => c[0] === 'National CAP index trimmed to the item cap'
    );
    expect(trimWarnings).toHaveLength(1);
    expect(trimWarnings[0][1]).toMatchObject({ country: 'in', securityEvent: true });
    expect(calledUrls()).not.toContain(`${DOC_PREFIX}700200`);
    expect(unpairedWarns()).toHaveLength(0);
  });
});
