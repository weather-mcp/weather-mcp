import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The seam the service calls is the axios instance's `get` (G70), so the mocked
// module exposes only `default.create`, in the national-cap-service.test.ts style.
const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { NationalCapService } from '../../src/services/nationalCap.js';
import { isAllowedFeedUrl, upgradeFeedLink } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

/**
 * `NationalCapFeed.upgradeHttpLinks` and `upgradeFeedLink`: an opt-in `http:` → `https:` rewrite
 * for a feed's own links, ahead of the unchanged `isAllowedFeedUrl`. Every URL and host here is a
 * literal (G160), and the test feed is local, so no row depends on a shipped feed entry.
 */

const UPGRADE_FEED = {
  allowedHosts: ['ssl.example.ar', 'www3.example.ar'],
  allowedPathPrefixes: ['/CAP/', '/feeds/CAP/'],
  upgradeHttpLinks: true
};

const NO_OPTION_FEED = {
  allowedHosts: ['ssl.example.ar', 'www3.example.ar'],
  allowedPathPrefixes: ['/CAP/', '/feeds/CAP/']
};

const OPTION_FALSE_FEED = { ...NO_OPTION_FEED, upgradeHttpLinks: false };

describe('upgradeFeedLink', () => {
  describe('rewritten and allowed', () => {
    it('rewrites an http link on an allowed host to https, nothing else changed', () => {
      const out = upgradeFeedLink('http://www3.example.ar/feeds/CAP/a.xml', UPGRADE_FEED);
      expect(out).toBe('https://www3.example.ar/feeds/CAP/a.xml');
      expect(isAllowedFeedUrl(out, UPGRADE_FEED)).toBe(true);
    });

    it('rewrites an uppercase HTTP scheme the same way', () => {
      const out = upgradeFeedLink('HTTP://www3.example.ar/feeds/CAP/a.xml', UPGRADE_FEED);
      expect(out).toBe('https://www3.example.ar/feeds/CAP/a.xml');
      expect(isAllowedFeedUrl(out, UPGRADE_FEED)).toBe(true);
    });

    it('keeps the query string and fragment byte for byte', () => {
      const out = upgradeFeedLink('http://ssl.example.ar/CAP/AR.php?id=1&x=%20#f', UPGRADE_FEED);
      expect(out).toBe('https://ssl.example.ar/CAP/AR.php?id=1&x=%20#f');
    });
  });

  describe('refused after the helper', () => {
    it('an off-host http link is not rewritten and is refused', () => {
      const url = 'http://evil.example/feeds/CAP/a.xml';
      const out = upgradeFeedLink(url, UPGRADE_FEED);
      expect(out).toBe(url);
      expect(isAllowedFeedUrl(out, UPGRADE_FEED)).toBe(false);
    });

    it('a host that only starts with an allowed host is not rewritten and is refused', () => {
      const url = 'http://www3.example.ar.evil.example/feeds/CAP/a.xml';
      const out = upgradeFeedLink(url, UPGRADE_FEED);
      expect(out).toBe(url);
      expect(isAllowedFeedUrl(out, UPGRADE_FEED)).toBe(false);
    });

    it('a userinfo link is rewritten and refused for the userinfo', () => {
      const out = upgradeFeedLink('http://user@www3.example.ar/feeds/CAP/a.xml', UPGRADE_FEED);
      expect(out).toBe('https://user@www3.example.ar/feeds/CAP/a.xml');
      expect(isAllowedFeedUrl(out, UPGRADE_FEED)).toBe(false);
    });

    it('a user:password link is rewritten and refused for the userinfo', () => {
      const out = upgradeFeedLink('http://user:pw@www3.example.ar/feeds/CAP/a.xml', UPGRADE_FEED);
      expect(out).toBe('https://user:pw@www3.example.ar/feeds/CAP/a.xml');
      expect(isAllowedFeedUrl(out, UPGRADE_FEED)).toBe(false);
    });

    it('an explicit :8080 is not rewritten and is refused', () => {
      const url = 'http://www3.example.ar:8080/feeds/CAP/a.xml';
      const out = upgradeFeedLink(url, UPGRADE_FEED);
      expect(out).toBe(url);
      expect(isAllowedFeedUrl(out, UPGRADE_FEED)).toBe(false);
    });

    it('an explicit :443 is not rewritten and is refused (codex-R3)', () => {
      const url = 'http://www3.example.ar:443/feeds/CAP/a.xml';
      const out = upgradeFeedLink(url, UPGRADE_FEED);
      expect(out).toBe(url);
      expect(isAllowedFeedUrl(out, UPGRADE_FEED)).toBe(false);
    });

    it('an explicit :80 is rewritten as a string edit, keeps its port and is refused', () => {
      // The URL parser drops :80 under http:, so this one passes the explicit-port guard. A
      // `parsed.protocol` rewrite would lose it too and pass the port ban; the string edit keeps it.
      const out = upgradeFeedLink('http://www3.example.ar:80/feeds/CAP/a.xml', UPGRADE_FEED);
      expect(out).toBe('https://www3.example.ar:80/feeds/CAP/a.xml');
      expect(isAllowedFeedUrl(out, UPGRADE_FEED)).toBe(false);
    });

    it('a path outside the prefixes is rewritten and refused by path', () => {
      const out = upgradeFeedLink('http://www3.example.ar/other/a.xml', UPGRADE_FEED);
      expect(out).toBe('https://www3.example.ar/other/a.xml');
      expect(isAllowedFeedUrl(out, UPGRADE_FEED)).toBe(false);
    });
  });

  describe('returned unchanged', () => {
    it('an https link is returned as given', () => {
      const url = 'https://www3.example.ar/feeds/CAP/a.xml';
      expect(upgradeFeedLink(url, UPGRADE_FEED)).toBe(url);
    });

    it('an ftp link is returned as given', () => {
      const url = 'ftp://www3.example.ar/feeds/CAP/a.xml';
      expect(upgradeFeedLink(url, UPGRADE_FEED)).toBe(url);
    });

    it('a backslash http form is returned as given', () => {
      const url = 'http:\\\\www3.example.ar/feeds/CAP/a.xml';
      expect(upgradeFeedLink(url, UPGRADE_FEED)).toBe(url);
    });

    it('a malformed http string is returned as given and does not throw', () => {
      const url = 'http://[www3.example.ar/feeds/CAP/a.xml';
      expect(() => upgradeFeedLink(url, UPGRADE_FEED)).not.toThrow();
      expect(upgradeFeedLink(url, UPGRADE_FEED)).toBe(url);
    });

    it('an IPv6 literal is never on the list, so it is returned as given', () => {
      const url = 'http://[::1]/feeds/CAP/a.xml';
      expect(upgradeFeedLink(url, { ...UPGRADE_FEED, allowedHosts: ['::1'] })).toBe(url);
    });

    it('without the option, an http link on an allowed host is returned as given and refused', () => {
      const url = 'http://www3.example.ar/feeds/CAP/a.xml';
      expect(upgradeFeedLink(url, NO_OPTION_FEED)).toBe(url);
      expect(isAllowedFeedUrl(upgradeFeedLink(url, NO_OPTION_FEED), NO_OPTION_FEED)).toBe(false);
    });

    it('with the option false, an http link on an allowed host is returned as given and refused', () => {
      const url = 'http://www3.example.ar/feeds/CAP/a.xml';
      expect(upgradeFeedLink(url, OPTION_FALSE_FEED)).toBe(url);
      expect(isAllowedFeedUrl(upgradeFeedLink(url, OPTION_FALSE_FEED), OPTION_FALSE_FEED)).toBe(false);
    });
  });
});

const NOW_ISO = '2026-12-03T11:00:00Z';
const INDEX_URL = 'https://ssl.example.ar/CAP/AR.php';

const BASE_FEED: NationalCapFeed = {
  name: 'Argentina (test)',
  indexUrl: INDEX_URL,
  indexKind: 'rss',
  polygonSource: 'inline',
  preferLanguage: 'es',
  publisher: 'SMN (test)',
  attribution: 'SMN (test)',
  allowedHosts: ['ssl.example.ar', 'www3.example.ar'],
  allowedPathPrefixes: ['/CAP/', '/feeds/CAP/'],
  strictIndexShape: true
};

const FEEDS: Record<string, NationalCapFeed> = {
  up: { ...BASE_FEED, upgradeHttpLinks: true },
  no: BASE_FEED
};

function rssIndex(link: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>' +
    '<title>SMN CAP</title><link>https://ssl.example.ar/CAP/AR.php</link>' +
    `<item><guid>${link}</guid><pubDate>Thu, 03 Dec 2026 08:00:00 GMT</pubDate><link>${link}</link></item>` +
    '</channel></rss>'
  );
}

const CAP_DOC =
  '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
  '<identifier>ar-1</identifier><sender>test@example.org</sender>' +
  '<sent>2026-12-03T08:00:00-03:00</sent><status>Actual</status><msgType>Alert</msgType>' +
  '<scope>Public</scope><info><language>es</language><category>Met</category>' +
  '<event>Calor extremo</event><urgency>Expected</urgency><severity>Moderate</severity>' +
  '<certainty>Likely</certainty><expires>2026-12-05T00:00:00-03:00</expires>' +
  '<headline>Aviso</headline><description>Texto</description>' +
  '<area><areaDesc>Zona</areaDesc><polygon>-34,-59 -34,-58 -35,-58 -34,-59</polygon></area>' +
  '</info></alert>';

function serve(indexXml: string): void {
  mockGet.mockImplementation((url: string) => {
    if (url === INDEX_URL) return Promise.resolve({ data: indexXml, status: 200 });
    if (url === 'https://www3.example.ar/feeds/CAP/a.xml') return Promise.resolve({ data: CAP_DOC, status: 200 });
    return Promise.reject(new Error(`unexpected URL in test: ${url}`));
  });
}

function requestedUrls(): string[] {
  return mockGet.mock.calls.map(call => String(call[0]));
}

describe('NationalCapService with upgradeHttpLinks', () => {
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

  function makeService(): NationalCapService {
    return new NationalCapService({ feeds: FEEDS, now: () => new Date(NOW_ISO), backoffJitter: () => 0.5 });
  }

  it('with the option, an http link on an allowed host is fetched over https and loads', async () => {
    serve(rssIndex('http://www3.example.ar/feeds/CAP/a.xml'));
    const result = await makeService().getWarnings('up');
    expect(requestedUrls()).toEqual([INDEX_URL, 'https://www3.example.ar/feeds/CAP/a.xml']);
    expect(requestedUrls().some(url => url.startsWith('http:'))).toBe(false);
    expect(result.unavailableCount).toBe(0);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].event).toBe('Calor extremo');
  });

  it('without the option, the same http link is never requested and is counted unavailable', async () => {
    serve(rssIndex('http://www3.example.ar/feeds/CAP/a.xml'));
    const result = await makeService().getWarnings('no');
    expect(requestedUrls()).toEqual([INDEX_URL]);
    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(1);
  });

  it('with the option, an off-host http link is never requested and is counted unavailable', async () => {
    serve(rssIndex('http://evil.example/feeds/CAP/a.xml'));
    const result = await makeService().getWarnings('up');
    expect(requestedUrls()).toEqual([INDEX_URL]);
    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(1);
  });
});
